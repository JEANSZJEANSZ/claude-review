/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// The only module that talks to Monaco: every call goes through the public API (editor.api.d.ts), so a Monaco
// upgrade touches this file alone. Bundled for the browser into dist/review.js by esbuild.
import * as monaco from 'monaco-editor/editor/editor.api';
// The icon font (collapse bars, chevrons), bundled into dist/review.css as a data: URL. 'monaco-codicon.css' is
// resolved by esbuild.mjs to the codicon.css of the Monaco copy imported above.
import 'monaco-codicon.css';
import { shikiToMonaco } from '@shikijs/monaco';
import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import type { parseKey } from './keys';
import type { PageFile, PageHunk } from './protocol';

export interface FileEditor {
  /** Put new texts in; the current side gets one minimal replace, so the cursor and scroll stay. */
  setTexts(baseText: string, text: string): void;
  getText(): string;
  setReadOnly(ro: boolean): void;
  /** The editor's actual read-only option. */
  isReadOnly(): boolean;
  /** Insert `text` at the start of 1-based `line` as typing would (nothing while read-only). Test hook. */
  typeAt(line: number, text: string): void;
  /** One row per hunk after its last current line (for a pure deletion, after the line it was deleted after). */
  setPills(hunks: PageHunk[], render: (h: PageHunk) => HTMLElement): void;
  markCurrent(hunkId: string | undefined): void;
  /** Top of the hunk's pill row in px from the editor element's top; undefined when not drawn. */
  pillTop(hunkId: string): number | undefined;
  /**
   * Each pill row in order with the 1-based line it follows, measured from where Monaco drew it (0: above line 1,
   * -1: not drawn yet).
   */
  measurePills(): { id: string; line: number }[];
  /** Called after Monaco recomputed the diff. */
  onDiff(cb: () => void): void;
  onDidType(cb: () => void): void;
  /** Called with the editor's content height now and whenever it changes. */
  onHeight(cb: (px: number) => void): void;
  /** Bind `k` in this editor; `label` names the action in Monaco's command palette (F1). */
  addKey(k: ReturnType<typeof parseKey>, label: string, run: () => void): void;
  /**
   * Focus the editor and press `k` in it as a keyboard would (`mac`: `ctrlCmd` is Cmd). True when one of the
   * editor's key bindings took it. The press never reaches the page's own key handler. Test hook.
   */
  pressKey(k: NonNullable<ReturnType<typeof parseKey>>, mac: boolean): boolean;
  dispose(): void;
}

/** Languages shiki colors (registered with Monaco); anything else is plain text. */
const languages = new Set<string>();
/** Pill rows sit after Monaco's own removed-line blocks on the same line (those use the default 10000). */
const PILL_ORDINAL = 20000;
let actionSeq = 0;
/** Overlay widget ids for pill rows: fixed per row, so the row can always be removed again. */
let pillSeq = 0;

/** Start Monaco: its worker, the theme and the grammars, colored by shiki's JavaScript regex engine. */
export async function initMonaco(opts: { theme: object; langs: unknown[]; worker: string }): Promise<void> {
  // A webview cannot start a worker from its resource URL directly: start it from a blob that imports it.
  const source = `importScripts(${JSON.stringify(opts.worker)});`;
  (self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
    getWorker: () => new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))),
  };
  const theme = opts.theme as { name: string; type?: string };
  try {
    const hl = await createHighlighterCore({
      themes: [theme as never],
      langs: opts.langs as never[],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    });
    for (const id of hl.getLoadedLanguages()) {
      monaco.languages.register({ id });
      languages.add(id);
    }
    shikiToMonaco(hl, monaco as never);
    monaco.editor.setTheme(theme.name);
  } catch (e) {
    console.error('claude-review: highlighting unavailable', e);
    monaco.editor.setTheme(theme.type === 'light' ? 'vs' : 'vs-dark');
  }
  void document.fonts.load('16px codicon');
}

const cssVar = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** A read-only or editable inline diff of one file: original = baseline, modified = current text. */
export function createFileEditor(el: HTMLElement, file: PageFile, readOnly: boolean): FileEditor {
  const diff = monaco.editor.createDiffEditor(el, {
    renderSideBySide: false,
    ignoreTrimWhitespace: false,
    hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 3, revealLineCount: 20 },
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    scrollbar: { vertical: 'hidden', alwaysConsumeMouseWheel: false },
    fontFamily: cssVar('--vscode-editor-font-family') || undefined,
    fontSize: parseFloat(cssVar('--vscode-editor-font-size')) || 14,
    readOnly,
    originalEditable: false,
    automaticLayout: true,
    renderOverviewRuler: false,
  });
  const lang = languages.has(file.lang) ? file.lang : 'plaintext';
  const original = monaco.editor.createModel(file.baseText, lang);
  const modified = monaco.editor.createModel(file.text, lang);
  diff.setModel({ original, modified });
  const ed = diff.getModifiedEditor();
  const subs: monaco.IDisposable[] = [];
  /** Set while text from the extension is put in, so it does not count as typing. */
  let applying = false;
  /**
   * One per hunk. `spacer` is the view zone Monaco places between lines (it only makes room: Monaco draws its line
   * layer over view zones, so nothing inside one can be clicked). `node` is the pill row, an overlay widget kept
   * on top of its spacer, where clicks and hover work.
   */
  let zones: { id: string; hunk: PageHunk; node: HTMLElement; spacer: HTMLElement; widget: monaco.editor.IOverlayWidget; at: { top: number; left: number } }[] = [];
  /** Put each pill row over its spacer; hide it when its spacer is not drawn (inside a hidden region). */
  const placePills = (): void => {
    const dom = ed.getDomNode();
    if (!dom) return;
    const box = dom.getBoundingClientRect();
    for (const z of zones) {
      const r = z.spacer.getBoundingClientRect();
      const shown = z.spacer.isConnected && z.spacer.style.display !== 'none' && r.height > 0;
      z.node.style.display = shown ? '' : 'none';
      if (!shown) continue;
      const top = r.top - box.top;
      const left = r.left - box.left;
      z.node.style.width = `${r.width}px`;
      z.node.style.height = `${r.height}px`;
      if (top !== z.at.top || left !== z.at.left) {
        z.at = { top, left };
        ed.layoutOverlayWidget(z.widget);
      }
    }
  };
  subs.push(ed.onDidScrollChange(placePills), ed.onDidLayoutChange(placePills), ed.onDidContentSizeChange(placePills), diff.onDidUpdateDiff(placePills));
  const current = ed.createDecorationsCollection();

  const afterLine = (h: PageHunk) => h.curStart + h.curCount;

  return {
    setTexts(baseText, text) {
      if (original.getValue() !== baseText) original.setValue(baseText);
      const old = modified.getValue();
      if (old === text) return;
      let p = 0;
      const max = Math.min(old.length, text.length);
      while (p < max && old.charCodeAt(p) === text.charCodeAt(p)) p++;
      let s = 0;
      while (s < max - p && old.charCodeAt(old.length - 1 - s) === text.charCodeAt(text.length - 1 - s)) s++;
      const range = monaco.Range.fromPositions(modified.getPositionAt(p), modified.getPositionAt(old.length - s));
      applying = true;
      try {
        modified.pushEditOperations([], [{ range, text: text.slice(p, text.length - s) }], () => null);
      } finally {
        applying = false;
      }
    },
    getText: () => modified.getValue(),
    setReadOnly(ro) {
      diff.updateOptions({ readOnly: ro });
    },
    isReadOnly: () => ed.getOption(monaco.editor.EditorOption.readOnly),
    typeAt(line, text) {
      ed.executeEdits('claudeReview.drive', [{ range: new monaco.Range(line, 1, line, 1), text }]);
    },
    setPills(hunks, render) {
      const height = ed.getOption(monaco.editor.EditorOption.lineHeight) + 10;
      for (const z of zones) ed.removeOverlayWidget(z.widget);
      ed.changeViewZones((acc) => {
        for (const z of zones) acc.removeZone(z.id);
        zones = hunks.map((hunk) => {
          const spacer = document.createElement('div');
          const node = document.createElement('div');
          node.className = 'cr-zone';
          node.dataset.hunk = hunk.id;
          node.style.display = 'none';
          node.appendChild(render(hunk));
          const wid = `claudeReview.pills.${++pillSeq}`;
          const at = { top: -1, left: -1 };
          const widget: monaco.editor.IOverlayWidget = {
            getId: () => wid,
            getDomNode: () => node,
            // placePills measures where the spacer is and asks Monaco to lay the row out there.
            getPosition: () => ({ preference: { top: Math.max(0, zone.at.top), left: Math.max(0, zone.at.left) } }),
          };
          const id = acc.addZone({
            afterLineNumber: afterLine(hunk),
            heightInPx: height,
            domNode: spacer,
            ordinal: PILL_ORDINAL,
            onDomNodeTop: () => queueMicrotask(placePills),
          });
          const zone = { id, hunk, node, spacer, widget, at };
          return zone;
        });
      });
      for (const z of zones) ed.addOverlayWidget(z.widget);
      requestAnimationFrame(placePills);
    },
    markCurrent(hunkId) {
      const z = zones.find((x) => x.hunk.id === hunkId);
      for (const x of zones) x.node.classList.toggle('current', x === z);
      current.set(
        z && z.hunk.curCount > 0
          ? [{ range: new monaco.Range(z.hunk.curStart + 1, 1, afterLine(z.hunk), 1), options: { isWholeLine: true, marginClassName: 'cr-current-margin' } }]
          : [],
      );
    },
    pillTop(hunkId) {
      const z = zones.find((x) => x.hunk.id === hunkId);
      if (!z) return undefined;
      const r = z.spacer.getBoundingClientRect();
      if (r.height > 0) return r.top - el.getBoundingClientRect().top;
      const line = afterLine(z.hunk);
      return line > 0 ? ed.getTopForLineNumber(line + 1, false) : 0;
    },
    measurePills() {
      const dom = ed.getDomNode();
      if (!dom) return zones.map((z) => ({ id: z.hunk.id, line: -1 }));
      const lh = ed.getOption(monaco.editor.EditorOption.lineHeight);
      const count = modified.getLineCount();
      const origin = dom.getBoundingClientRect().top - ed.getScrollTop();
      return zones.map((z) => {
        const r = z.spacer.getBoundingClientRect();
        if (!z.spacer.isConnected || r.height === 0) return { id: z.hunk.id, line: -1 };
        const top = r.top - origin;
        // The last line whose bottom is at or above the row's top (line tops grow with the line number).
        let lo = 0;
        let hi = count;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (ed.getTopForLineNumber(mid) + lh <= top + 1) lo = mid;
          else hi = mid - 1;
        }
        return { id: z.hunk.id, line: lo };
      });
    },
    onDiff(cb) {
      subs.push(diff.onDidUpdateDiff(cb));
    },
    onDidType(cb) {
      subs.push(modified.onDidChangeContent(() => {
        if (!applying) cb();
      }));
    },
    onHeight(cb) {
      subs.push(ed.onDidContentSizeChange((e) => {
        if (e.contentHeightChanged) cb(e.contentHeight);
      }));
      cb(ed.getContentHeight());
    },
    addKey(k, label, run) {
      if (!k) return;
      const code = (monaco.KeyCode as unknown as Record<string, number | undefined>)[/^[A-Z]$/.test(k.key) ? `Key${k.key}` : /^[0-9]$/.test(k.key) ? `Digit${k.key}` : k.key];
      if (code === undefined) return;
      const mods =
        (k.ctrlCmd ? monaco.KeyMod.CtrlCmd : 0) | (k.winCtrl ? monaco.KeyMod.WinCtrl : 0) | (k.alt ? monaco.KeyMod.Alt : 0) | (k.shift ? monaco.KeyMod.Shift : 0);
      subs.push(ed.addAction({ id: `claudeReview.key${++actionSeq}`, label, keybindings: [mods | code], run: () => run() }));
    },
    pressKey(k, mac) {
      // The browser's keyCode, which Monaco reads: letters and digits are their character code, F1 is 112.
      const fn = /^F([1-9]|1[0-9])$/.exec(k.key);
      const keyCode = /^[A-Z0-9]$/.test(k.key) ? k.key.charCodeAt(0) : fn ? 111 + Number(fn[1]) : 0;
      if (!keyCode) return false;
      ed.focus();
      const target = document.activeElement instanceof HTMLElement && el.contains(document.activeElement) ? document.activeElement : el;
      const ev = new KeyboardEvent('keydown', {
        key: k.key.length === 1 ? k.key.toLowerCase() : k.key,
        ctrlKey: mac ? k.winCtrl : k.ctrlCmd,
        metaKey: mac && k.ctrlCmd,
        altKey: k.alt,
        shiftKey: k.shift,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(ev, 'keyCode', { get: () => keyCode });
      // Only the editor's own bindings may take it: stop it before it bubbles out to the page.
      const stop = (e: Event) => e.stopPropagation();
      el.addEventListener('keydown', stop);
      try {
        target.dispatchEvent(ev);
      } finally {
        el.removeEventListener('keydown', stop);
      }
      return ev.defaultPrevented;
    },
    dispose() {
      for (const s of subs) s.dispose();
      diff.dispose();
      original.dispose();
      modified.dispose();
    },
  };
}

/** What mounted editors under `root` look like (diagnostics and tests): background color, any colored token. */
export function editorLooks(root: HTMLElement): { background: string; colored: boolean } {
  const editor = root.querySelector<HTMLElement>('.monaco-editor');
  if (!editor) return { background: '', colored: false };
  const bg = editor.querySelector<HTMLElement>('.monaco-editor-background') ?? editor;
  const plain = getComputedStyle(editor).color;
  let colored = false;
  for (const span of root.querySelectorAll<HTMLElement>('.view-line span[class*="mtk"]')) {
    if (getComputedStyle(span).color !== plain) {
      colored = true;
      break;
    }
  }
  return { background: getComputedStyle(bg).backgroundColor, colored };
}
