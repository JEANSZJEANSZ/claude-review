import * as crypto from 'node:crypto';
import { promises as fsp } from 'node:fs';
import * as vscode from 'vscode';
import * as path from 'node:path';
import { decodeTextBuffer, encodeText } from '../core/text';
import type { FileStatus } from '../shared/types';
import { retryTransient } from '../shared/retry';
import { BaselineUnavailableError } from '../store/store';
import type { ThemeSource } from './highlight';
import type { StoreSet } from './stores';
import { fileKey, type PageFile, type ProbeMessage, type ReviewBindings } from '../webview/review/protocol';
import { buildOverviewModel, buildPageFiles, renderOverviewHtml, renderOverviewParts, type OverviewKeys } from './overviewModel';

const CLOSE_DELAY_MS = 1500;
/** A file the user typed in stays on the page this long after the store stops listing it. */
const TYPED_LINGER_MS = 3000;
/** Tries for a write whose baseline is not readable yet (the hook may be mid-write). */
const WRITE_TRIES = 3;
/** How long a reload waits for the page to send its unsent typing. */
const FLUSH_WAIT_MS = 1000;

const COMMANDS = new Map<string, string>([
  ['accept', 'claudeReview.acceptFile'],
  ['reject', 'claudeReview.rejectFile'],
  ['acceptAll', 'claudeReview.acceptAll'],
  ['rejectAll', 'claudeReview.rejectAll'],
]);

const HUNK_COMMANDS = new Map<string, string>([
  ['keepHunk', 'claudeReview.acceptHunk'],
  ['undoHunk', 'claudeReview.rejectHunk'],
]);

const NO_KEYS: OverviewKeys = { keep: '', undo: '', next: '', prev: '' };

type Highlight = typeof import('./highlight');

/** The user's last typing in a file (it keeps the file on the page for a moment). */
interface Typed {
  at: number;
  folderKey: string;
  folderName: string;
  relPath: string;
  status: FileStatus;
  text: string;
}

/** What the page shows: its files, title row, floating bar and the lock. */
interface PageView {
  files: PageFile[];
  top: string;
  bar: string;
  running: boolean;
}

/**
 * The `Claude Review` editor tab: every pending file as a Monaco inline diff (drawn by the page, dist/review.js)
 * with Undo / Keep pills, file actions and a floating Undo All / Keep All bar. A view over the stores, no state of
 * its own. The page gets everything in an `init` message (after it reports `ready`) and then `update` messages.
 */
export class OverviewPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private closeTimer: NodeJS.Timeout | undefined;
  private fullHtml: string | undefined;
  private hadFiles = false;
  /** Bumped whenever the page is (re)loaded; an `init` prepared for an older page is dropped. */
  private pageGen = 0;
  /** The current page has been sent its `init`; later changes go as `update`. */
  private initialized = false;
  /** Languages whose grammars the current page has. */
  private sentLangs = new Set<string>();
  /** Last view sent to the page (JSON), so unchanged refreshes send nothing. */
  private lastSent = '';
  private highlightLoaded = false;
  private highlightModule: Highlight | undefined;
  /** Last typing sequence number applied per file (`fileKey`), for the current page; replaced when it reloads. */
  private acks = new Map<string, number>();
  /** Per file (`fileKey`): the typing being applied, in order. Keep / Undo on a file wait for it. */
  private readonly queues = new Map<string, Promise<void>>();
  /** Per file (`fileKey`): the user's last typing. */
  private readonly typed = new Map<string, Typed>();
  private lingerTimer: NodeJS.Timeout | undefined;
  /** A reload of the page is waiting for its typing to be written. */
  private reloading = false;
  /** Resolves the wait for the page's `flushed` reply. */
  private flushed: (() => void) | undefined;
  private readonly subs: vscode.Disposable[];

  constructor(
    private readonly set: StoreSet,
    private readonly keys: OverviewKeys = NO_KEYS,
    private readonly log: (line: string) => void = () => undefined,
    /** Raw keybindings of the review shortcuts, bound in the page's editors; `mac`: the host runs on macOS. */
    private readonly shortcuts: { bindings: ReviewBindings; mac: boolean } = { bindings: NO_KEYS, mac: false },
  ) {
    this.subs = [
      set.onDidChange(() => this.refresh()),
      // New colors: rebuild the page with the new theme.
      vscode.window.onDidChangeActiveColorTheme(() => {
        if (this.panel) void this.reloadPage(this.panel);
      }),
    ];
  }

  /** Current HTML of the open tab (test hook); undefined when closed. */
  get html(): string | undefined {
    return this.panel ? this.fullHtml : undefined;
  }

  /** What the page last reported drawing (test hook). */
  lastProbe: Omit<ProbeMessage, 'type'> | undefined;

  get isOpen(): boolean {
    return this.panel !== undefined;
  }

  /**
   * Open the tab, or reveal and refresh it when already open. It always opens as a tab in the active editor group
   * (no split); `background` (auto-open on Stop) leaves keyboard focus where it was.
   */
  show(background = false): void {
    if (this.panel) {
      this.panel.reveal(undefined, background);
    } else {
      const panel = vscode.window.createWebviewPanel(
        'claudeReview.overview',
        'Claude Review',
        { viewColumn: vscode.ViewColumn.Active, preserveFocus: background },
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [this.dist()] },
      );
      this.panel = panel;
      this.lastProbe = undefined;
      this.hadFiles = false;
      panel.webview.onDidReceiveMessage((m) => this.handle(m));
      panel.onDidDispose(() => {
        this.clearTimer();
        if (this.panel === panel) this.panel = undefined;
      });
      this.loadPage(panel);
    }
    this.refresh();
  }

  /** Handle a webview message (also the test entry point). */
  handle(msg: unknown): void {
    const m = msg as { type?: unknown; folderKey?: unknown; relPath?: unknown; hunkId?: unknown } | undefined;
    if (!m || typeof m.type !== 'string') return;
    if (m.type === 'probe') {
      const p = m as Partial<ProbeMessage>;
      if (!Array.isArray(p.files)) return;
      const probe = { files: p.files, folders: Array.isArray(p.folders) ? p.folders.map(String) : [], current: String(p.current ?? ''), stop: String(p.stop ?? ''), background: String(p.background ?? ''), codicon: p.codicon === true, colored: p.colored === true };
      const looks = (x: typeof probe | undefined) => x && `${x.background}/${x.codicon}/${x.colored}`;
      if (looks(probe) !== looks(this.lastProbe)) {
        this.log(`review tab: ${probe.files.filter((f) => f.editor).length} editors, background ${probe.background || '(none)'}, icons ${probe.codicon ? 'loaded' : 'missing'}, ${probe.colored ? 'colored' : 'not colored'}`);
      }
      this.lastProbe = probe;
      return;
    }
    if (m.type === 'pageError') {
      this.log(`review tab: page error: ${String((m as { text?: unknown }).text)}`);
      return;
    }
    if (m.type === 'ready') {
      // The page (re)loaded, e.g. after "Reload Webviews": send it everything.
      void this.sendInit();
      return;
    }
    if (m.type === 'edit') {
      this.onEdit(msg);
      return;
    }
    if (m.type === 'flushed') {
      this.flushed?.();
      return;
    }
    if (m.type === 'save') {
      if (typeof m.folderKey === 'string' && typeof m.relPath === 'string') this.save(m.folderKey, m.relPath);
      return;
    }
    if (m.type === 'drive' || m.type === 'next' || m.type === 'prev') {
      // Test hooks: passed on to the page.
      void this.panel?.webview.postMessage(m);
      return;
    }
    const hunkCommand = HUNK_COMMANDS.get(m.type);
    if (hunkCommand) {
      if (typeof m.folderKey !== 'string' || typeof m.relPath !== 'string' || typeof m.hunkId !== 'string') return;
      const { folderKey, relPath, hunkId } = m;
      // Keep / Undo act on hunks computed with the user's typing in: finish writing it first.
      void this.typingDone(fileKey({ folderKey, relPath })).then(() => vscode.commands.executeCommand(hunkCommand, relPath, hunkId, folderKey));
      return;
    }
    const command = m.type === 'open' ? 'claudeReview.openFile' : COMMANDS.get(m.type);
    if (!command) return;
    if (m.type === 'acceptAll' || m.type === 'rejectAll') {
      void Promise.all([...this.queues.values()]).then(() => vscode.commands.executeCommand(command));
      return;
    }
    if (typeof m.folderKey !== 'string' || typeof m.relPath !== 'string') return;
    const arg = { relPath: m.relPath, folderKey: m.folderKey };
    if (m.type === 'open') void vscode.commands.executeCommand(command, { ...arg, viewColumn: this.diffColumn() });
    else void this.typingDone(fileKey(arg)).then(() => vscode.commands.executeCommand(command, arg));
  }

  /** Resolves once every edit received so far for the file is applied. Never rejects. */
  private typingDone(key: string): Promise<void> {
    return this.queues.get(key) ?? Promise.resolve();
  }

  /** The page sent the user's text of a file: write it, in order per file, then acknowledge its number. */
  private onEdit(msg: unknown): void {
    const m = msg as { folderKey?: unknown; relPath?: unknown; seq?: unknown; text?: unknown };
    if (typeof m.folderKey !== 'string' || typeof m.relPath !== 'string' || typeof m.text !== 'string') return;
    if (typeof m.seq !== 'number' || !Number.isInteger(m.seq)) return;
    const { folderKey, relPath, text, seq } = { folderKey: m.folderKey, relPath: m.relPath, text: m.text, seq: m.seq };
    const folder = this.set.folders().find((f) => f.uri.toString() === folderKey);
    if (!folder) return;
    const key = fileKey({ folderKey, relPath });
    const ref = this.set.pending().find((p) => p.folder.uri.toString() === folderKey && p.file.relPath === relPath);
    this.typed.set(key, { at: Date.now(), folderKey, folderName: folder.name, relPath, status: ref?.file.status ?? this.typed.get(key)?.status ?? 'modified', text });
    // The acks of the page that sent it (a reloaded page starts its numbers again).
    const acks = this.acks;
    const run = this.typingDone(key).then(async () => {
      try {
        await this.writeTyping(folder, relPath, text);
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        this.log(`review tab: typing in ${relPath} not written: ${why}`);
        void vscode.window.showWarningMessage(`Claude Review: your typing in ${relPath} could not be written to the file: ${why}`);
      } finally {
        // Acknowledged once the file (and the store's view of it) has the text, so the page's next update shows it.
        if (seq > (acks.get(key) ?? 0)) acks.set(key, seq);
        this.refresh();
      }
    });
    this.queues.set(key, run);
    void run.then(() => {
      if (this.queues.get(key) === run) this.queues.delete(key);
    });
  }

  /**
   * Put the user's text into the file without running save participants. A file with unsaved edits in another
   * editor gets a minimal edit of that document instead (left unsaved); otherwise the store writes the file.
   */
  private async writeTyping(folder: vscode.WorkspaceFolder, relPath: string, text: string): Promise<void> {
    const uri = vscode.Uri.joinPath(folder.uri, ...relPath.split('/'));
    const store = this.set.storeFor(folder);
    const doc = openDocument(uri);
    if (doc?.isDirty) {
      await replaceMinimal(doc, text);
      await store?.refresh();
      return;
    }
    if (!store) return;
    for (let attempt = 1; ; attempt++) {
      try {
        await store.writeText(relPath, text);
        return;
      } catch (e) {
        if (!(e instanceof BaselineUnavailableError)) throw e;
        if (!store.files.some((f) => f.relPath === relPath)) {
          // No longer under review (the user typed it back to its original): a plain write.
          await writeKeepingEncoding(uri.fsPath, text);
          await store.refresh();
          return;
        }
        if (attempt >= WRITE_TRIES) throw e;
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }

  /** Ctrl+S in the page: a normal save of the document (save participants run), after the typing is written. */
  private save(folderKey: string, relPath: string): void {
    const folder = this.set.folders().find((f) => f.uri.toString() === folderKey);
    if (!folder) return;
    const uri = vscode.Uri.joinPath(folder.uri, ...relPath.split('/'));
    void this.typingDone(fileKey({ folderKey, relPath }))
      .then(async () => {
        const doc = openDocument(uri) ?? (await vscode.workspace.openTextDocument(uri));
        // Typing is written straight to disk, so the document is usually clean and save() alone would run no
        // format-on-save: format first when the user has it on for this file.
        if (vscode.workspace.getConfiguration('editor', doc).get<boolean>('formatOnSave')) await formatDocument(doc);
        await doc.save();
      })
      .catch((e) => this.log(`review tab: save of ${relPath} failed: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** Group for the inline diff: the review tab's own group, so it opens as another tab (no split). */
  private diffColumn(): vscode.ViewColumn {
    return this.panel?.viewColumn ?? vscode.ViewColumn.Active;
  }

  dispose(): void {
    for (const sub of this.subs) sub.dispose();
    this.clearTimer();
    if (this.lingerTimer) clearTimeout(this.lingerTimer);
    this.lingerTimer = undefined;
    const p = this.panel;
    this.panel = undefined;
    p?.dispose();
  }

  /** dist/, where this code runs from: the page script, its css and Monaco's worker. */
  private dist(): vscode.Uri {
    return vscode.Uri.file(__dirname);
  }

  /**
   * Rebuild an open page (theme change, new grammar) without losing typing: the page sends its unsent typing
   * first, every file's typing is written, then the page reloads and its `init` has the written text.
   */
  private async reloadPage(panel: vscode.WebviewPanel): Promise<void> {
    if (this.reloading) return;
    this.reloading = true;
    try {
      if (this.initialized) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, FLUSH_WAIT_MS);
          this.flushed = () => {
            clearTimeout(timer);
            resolve();
          };
          // The page turns read-only until it is replaced: always followed by loadPage (or the panel is gone).
          void panel.webview.postMessage({ type: 'flush' });
        });
        this.flushed = undefined;
      }
      // Edits arrive before the `flushed` reply, so their writes are queued by now.
      await Promise.all([...this.queues.values()]);
    } finally {
      this.reloading = false;
    }
    if (this.panel === panel) this.loadPage(panel);
  }

  /** (Re)load the page skeleton; it reports `ready` and is then sent `init`. */
  private loadPage(panel: vscode.WebviewPanel): void {
    this.pageGen++;
    this.initialized = false;
    this.acks = new Map();
    const nonce = crypto.randomBytes(16).toString('base64');
    const uri = (file: string) => panel.webview.asWebviewUri(vscode.Uri.joinPath(this.dist(), file)).toString();
    this.fullHtml = renderOverviewHtml(nonce, panel.webview.cspSource, { script: uri('review.js'), css: uri('review.css') });
    panel.webview.html = this.fullHtml;
  }

  /** Theme, grammars and Monaco's worker, then the current view. */
  private async sendInit(): Promise<void> {
    const panel = this.panel;
    if (!panel) return;
    const gen = ++this.pageGen;
    this.initialized = false;
    const langs = [...new Set(this.view().files.map((f) => f.lang).filter(Boolean))];
    const source = activeThemeSource();
    let assets: { langs: unknown[]; theme: object } = { langs: [], theme: { name: source.light ? 'light-plus' : 'dark-plus', type: source.light ? 'light' : 'dark' } };
    const hl = this.highlight;
    if (hl) {
      try {
        assets = await hl.pageAssets(langs, source);
      } catch (e) {
        this.log(`review tab: no colors: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (gen !== this.pageGen || panel !== this.panel) return;
    const view = this.view(); // fresh: the stores may have changed while the grammars loaded
    const worker = panel.webview.asWebviewUri(vscode.Uri.joinPath(this.dist(), 'editWorker.js')).toString();
    this.initialized = true;
    this.sentLangs = new Set(langs);
    this.lastSent = this.sentKey(view);
    void panel.webview.postMessage({ type: 'init', ...view, keys: this.keys, bindings: this.shortcuts.bindings, mac: this.shortcuts.mac, theme: assets.theme, langs: assets.langs, worker });
  }

  /** dist/highlight.js (shiki, loaded on first use): language ids and the page's theme and grammars. */
  private get highlight(): Highlight | undefined {
    if (!this.highlightLoaded) {
      this.highlightLoaded = true;
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        this.highlightModule = require(path.join(__dirname, 'highlight.js')) as Highlight;
        const source = activeThemeSource();
        this.log(`review tab: coloring with ${source.file ?? `the default ${source.light ? 'light' : 'dark'} theme (active theme file not found)`}`);
      } catch (e) {
        this.log(`review tab: highlighter failed to load, showing plain text: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return this.highlightModule;
  }

  private view(): PageView {
    const entries = this.set.pending().map((p) => ({
      folderKey: p.folder.uri.toString(),
      folderName: p.folder.name,
      file: p.file,
      baseText: p.store.baselineText(p.file.relPath),
    }));
    const listed = new Set(entries.map((e) => fileKey({ folderKey: e.folderKey, relPath: e.file.relPath })));
    const now = Date.now();
    const kept = [];
    for (const [key, t] of this.typed) {
      if (now - t.at >= TYPED_LINGER_MS) this.typed.delete(key);
      else if (!listed.has(key)) {
        const file = { relPath: t.relPath, absPath: '', status: t.status, isBinary: false, hunks: [] };
        kept.push({ folderKey: t.folderKey, folderName: t.folderName, file, text: t.text, locked: true });
      }
    }
    const hl = this.highlight;
    // Files the user just typed in stay on the page (no changes, file buttons disabled) but are not counted.
    const files = buildPageFiles(this.set.running, [...entries, ...kept], hl ? (rel) => hl.languageFor(rel) : undefined);
    const { top, bar } = renderOverviewParts(buildOverviewModel(this.set.running, entries), this.keys);
    return { files, top, bar, running: this.set.running };
  }

  /** What was sent to the page (view and acks), to skip unchanged refreshes. */
  private sentKey(view: PageView): string {
    return JSON.stringify([view, [...this.acks]]);
  }

  /** Look again when the oldest typing stops keeping its file on the page. */
  private scheduleLinger(): void {
    if (this.lingerTimer || this.typed.size === 0) return;
    const first = Math.min(...[...this.typed.values()].map((t) => t.at));
    this.lingerTimer = setTimeout(() => {
      this.lingerTimer = undefined;
      this.refresh();
    }, Math.max(0, first + TYPED_LINGER_MS - Date.now()) + 20);
  }

  private refresh(): void {
    const panel = this.panel;
    if (!panel) return;
    const view = this.view();
    this.scheduleLinger();
    if (view.files.length > 0) {
      this.hadFiles = true;
      this.clearTimer();
    } else if (this.hadFiles && !this.closeTimer) {
      this.closeTimer = setTimeout(() => {
        this.closeTimer = undefined;
        this.panel?.dispose();
      }, CLOSE_DELAY_MS);
    }
    if (!this.initialized) return; // the page gets the latest view with its init
    if (view.files.some((f) => f.lang && !this.sentLangs.has(f.lang))) {
      // A language the page has no grammar for: reload it with every grammar it needs.
      void this.reloadPage(panel);
      return;
    }
    const key = this.sentKey(view);
    if (key === this.lastSent) return;
    this.lastSent = key;
    void panel.webview.postMessage({ type: 'update', ...view, acks: Object.fromEntries(this.acks) });
  }

  private clearTimer(): void {
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = undefined;
  }
}

/** The open document of a `file:` URI, if any (paths compared case-insensitively on Windows). */
function openDocument(uri: vscode.Uri): vscode.TextDocument | undefined {
  const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const want = norm(uri.fsPath);
  return vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && norm(d.uri.fsPath) === want);
}

/** Replace only the part of `doc` that differs from `text` (in the document's line ending); no save. */
async function replaceMinimal(doc: vscode.TextDocument, text: string): Promise<void> {
  const want = text.replace(/\r?\n/g, doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n');
  const old = doc.getText();
  if (old === want) return;
  const max = Math.min(old.length, want.length);
  let p = 0;
  while (p < max && old.charCodeAt(p) === want.charCodeAt(p)) p++;
  let s = 0;
  while (s < max - p && old.charCodeAt(old.length - 1 - s) === want.charCodeAt(want.length - 1 - s)) s++;
  // Never split a CRLF.
  if (p > 0 && old[p - 1] === '\r') p--;
  if (s > 0 && old[old.length - s] === '\n' && old[old.length - s - 1] === '\r') s--;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(doc.uri, new vscode.Range(doc.positionAt(p), doc.positionAt(old.length - s)), want.slice(p, want.length - s));
  if (!(await vscode.workspace.applyEdit(edit))) throw new Error('the editor refused the edit');
}

/** Format a document with its formatter and the indentation of its editor (or its settings); no save. */
async function formatDocument(doc: vscode.TextDocument): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('editor', doc);
  const shown = vscode.window.visibleTextEditors.find((e) => e.document === doc)?.options;
  const options: vscode.FormattingOptions = {
    tabSize: typeof shown?.tabSize === 'number' ? shown.tabSize : cfg.get<number>('tabSize', 4),
    insertSpaces: typeof shown?.insertSpaces === 'boolean' ? shown.insertSpaces : cfg.get<boolean>('insertSpaces', true),
  };
  const edits = await vscode.commands.executeCommand<vscode.TextEdit[] | undefined>('vscode.executeFormatDocumentProvider', doc.uri, options);
  if (!edits?.length) return;
  const edit = new vscode.WorkspaceEdit();
  edit.set(doc.uri, edits);
  await vscode.workspace.applyEdit(edit);
}

/** Write `text` to a file in the encoding it has on disk (UTF-16 keeps its BOM). Missing or binary: nothing. */
async function writeKeepingEncoding(absPath: string, text: string): Promise<void> {
  const buf = await retryTransient(() => fsp.readFile(absPath)).catch(() => undefined);
  const dec = buf && decodeTextBuffer(buf);
  if (!dec) return;
  await retryTransient(() => fsp.writeFile(absPath, dec.encoding === 'utf8' ? text : encodeText(text, dec.encoding)));
}

/** The active color theme's file (from the extension contributing it) and whether it is light. */
export function activeThemeSource(): ThemeSource {
  const kind = vscode.window.activeColorTheme.kind;
  const light = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
  const id = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme');
  if (!id) return { light };
  for (const ext of vscode.extensions.all) {
    const themes = (ext.packageJSON?.contributes?.themes ?? []) as { id?: string; label?: string; path?: string }[];
    const t = themes.find((x) => (x.id ?? x.label) === id || x.label === id);
    if (t?.path) return { file: path.join(ext.extensionPath, t.path), light };
  }
  return { light };
}

/** Open the overview when Claude finishes a turn (running true -> false) with pending files. */
export function watchStop(set: StoreSet, panel: OverviewPanel): vscode.Disposable {
  let wasRunning = set.running;
  return set.onDidChange(() => {
    const running = set.running;
    const stopped = wasRunning && !running;
    wasRunning = running;
    if (!stopped || set.pending().length === 0) return;
    if (!vscode.workspace.getConfiguration('claudeReview').get<boolean>('openOverviewOnStop', true)) return;
    panel.show(true); // pop up visibly, but never take keyboard focus from what the user is doing
  });
}
