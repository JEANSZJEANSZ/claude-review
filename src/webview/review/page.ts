/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// The Review tab page: every pending file on one scrolling page, each text file as a Monaco inline diff with the
// store's Undo / Keep pills under every change, the file headers, the title row and the floating bar. Typing in
// an editor is sent to the extension after a short pause, which writes it to the file.
// Bundled for the browser into dist/review.js by esbuild. Monaco is reached only through monacoAdapter.
import { renderPills, type OverviewKeys } from '../../ui/overviewModel';
import { parseKey } from './keys';
import { createFileEditor, editorLooks, initMonaco, type FileEditor } from './monacoAdapter';
import { changeKey, keysAfter, nextIndex, wrapStep, type ChangeRef } from './nav';
import { fileKey, type EditMessage, type HostMessage, type PageFile, type PageHunk, type ProbeMessage, type ReviewBindings, type SaveMessage, type UpdateMessage } from './protocol';
import { FileSync } from './sync';

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void; getState(): unknown; setState(s: unknown): void };
const vscode = acquireVsCodeApi();

/** Editors are created when their file comes within this distance of the viewport. */
const MOUNT_MARGIN_PX = 1500;
/** Typing is sent to the extension after this pause. */
const TYPE_PAUSE_MS = 120;
/** Ctrl+S (Cmd+S on macOS) in an editor saves the file. */
const SAVE_KEY = { ctrlCmd: true, winCtrl: false, alt: false, shift: false, key: 'S' };

interface Section {
  file: PageFile;
  el: HTMLElement;
  /** Folder label shown before the section (multi-root). */
  folderEl: HTMLElement | undefined;
  body: HTMLElement;
  editor: FileEditor | undefined;
  readOnly: boolean;
  /** Typing sent / acknowledged for this file. */
  sync: FileSync;
  /** Pending send of the user's typing (unsent typing exists while set). */
  sendTimer: number | undefined;
}

const sections = new Map<string, Section>();
/** Every change on the page, in page order. */
let order: ChangeRef[] = [];
/**
 * Every stop on the page, top to bottom: each change, and each file that has none (binary, deleted), as an entry
 * with hunkId ''. Keep / Undo moves to the next stop below.
 */
let stops: ChangeRef[] = [];
/** Key of the stop the last Keep / Undo moved to (reported in the probe). */
let lastStop = '';
let running = false;
let keys: OverviewKeys = { keep: '', undo: '', next: '', prev: '' };
/** The review shortcuts as package.json keybindings, bound in every editor (Monaco takes keys while focused). */
let bindings: ReviewBindings = { keep: '', undo: '', next: '', prev: '' };
/** The extension host runs on macOS (how `bindings` read). */
let mac = false;
let monacoReady = false;
/** The page has drawn the host's content at least once (nothing to probe before). */
let drawn = false;
/** Kept by the webview across reloads of the page (a theme change rebuilds it): current change and scroll. */
const state = { current: 0, key: '', scrollY: 0, ...(vscode.getState() as { current?: number; key?: string; scrollY?: number } | undefined) };
/** The scroll position to restore once the first content is drawn (after a reload of the page). */
let restoreY: number | undefined = state.scrollY > 0 ? state.scrollY : undefined;
/**
 * Set when this page sent an action: the keys of the changes below the button that was pressed, in page order.
 * The next update makes the first of them that is still pending current and scrolls to it (top to bottom).
 */
let after: string[] | null = null;

const filesEl = () => document.getElementById('files')!;

const observer = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const sec = [...sections.values()].find((s) => s.body === e.target);
      if (sec) mount(sec);
    }
  },
  { rootMargin: `${MOUNT_MARGIN_PX}px 0px` },
);

/** Only a text file that still exists can be typed in, and nothing while Claude runs. */
function isReadOnly(f: PageFile): boolean {
  return running || frozen || f.kind !== 'text' || f.status === 'deleted';
}

/**
 * Set once the extension asked for the typing before rebuilding the page: every editor stays read-only until the
 * page is replaced, so nothing typed after the flush can be lost.
 */
let frozen = false;

/** A file's pills are disabled while Claude runs or while its typing is not yet applied to the file. */
function pillsDisabled(sec: Section): boolean {
  return running || sec.sync.busy;
}

/** Update the drawn pills' disabled state (the pills themselves stay). */
function refreshPills(sec: Section): void {
  const off = pillsDisabled(sec);
  for (const b of sec.el.querySelectorAll<HTMLButtonElement>('.cr-zone button')) b.disabled = off;
}

/** Send the file's typing now (the full text, numbered). */
function sendEdit(sec: Section): void {
  if (sec.sendTimer !== undefined) clearTimeout(sec.sendTimer);
  sec.sendTimer = undefined;
  if (!sec.editor) return;
  const msg: EditMessage = { type: 'edit', folderKey: sec.file.folderKey, relPath: sec.file.relPath, seq: sec.sync.takeSend(), text: sec.editor.getText() };
  vscode.postMessage(msg);
}

/** Send every file's unsent typing at once. */
function flushTyping(): void {
  for (const sec of sections.values()) if (sec.sendTimer !== undefined) sendEdit(sec);
}

function onTyped(sec: Section): void {
  sec.sync.localChange();
  refreshPills(sec);
  if (sec.sendTimer !== undefined) clearTimeout(sec.sendTimer);
  sec.sendTimer = window.setTimeout(() => sendEdit(sec), TYPE_PAUSE_MS);
}

function lineHeight(): number {
  const size = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--vscode-editor-font-size')) || 14;
  return Math.round(size * 1.5);
}

function renderPill(sec: Section, h: PageHunk): HTMLElement {
  const row = document.createElement('div');
  row.className = 'end';
  row.innerHTML = renderPills(sec.file, h.id, pillsDisabled(sec), keys);
  return row;
}

/** Turn a text file's placeholder into its editor. */
function mount(sec: Section): void {
  if (sec.editor || sec.file.kind !== 'text' || !monacoReady) return;
  observer.unobserve(sec.body);
  const box = sec.body;
  box.className = 'editor';
  box.replaceChildren();
  const ed = createFileEditor(box, sec.file, sec.readOnly);
  sec.editor = ed;
  ed.onHeight((px) => {
    box.style.height = `${px}px`;
    probeSoon();
  });
  ed.onDiff(probeSoon);
  ed.onDidType(() => onTyped(sec));
  ed.addKey(SAVE_KEY, 'Claude Review: Save', () => {
    flushTyping();
    const msg: SaveMessage = { type: 'save', folderKey: sec.file.folderKey, relPath: sec.file.relPath };
    vscode.postMessage(msg);
  });
  for (const [command, { label, run }] of Object.entries(REVIEW_KEYS) as [keyof ReviewBindings, (typeof REVIEW_KEYS)[keyof ReviewBindings]][]) {
    ed.addKey(parseKey(bindings[command], mac), label, run);
  }
  ed.setPills(sec.file.hunks, (h) => renderPill(sec, h));
  markCurrent();
  colorTries = 0;
  probeSoon();
}

/**
 * Mount the editors of files near the viewport, measured directly. The IntersectionObserver does this too, but
 * Chromium may hold its callbacks back while the window is hidden or occluded.
 */
function mountNear(): void {
  for (const sec of sections.values()) {
    if (sec.editor || sec.file.kind !== 'text') continue;
    const r = sec.body.getBoundingClientRect();
    if (r.bottom > -MOUNT_MARGIN_PX && r.top < window.innerHeight + MOUNT_MARGIN_PX) mount(sec);
  }
}

/** The body for a file without an editor: a placeholder of its estimated height, or a note. */
function fillBody(sec: Section): void {
  const f = sec.file;
  sec.body.replaceChildren();
  sec.body.style.height = '';
  if (f.kind === 'text') {
    sec.body.className = 'placeholder';
    const lines = f.text === '' ? 0 : f.text.split('\n').length;
    sec.body.style.height = `${Math.max(1, lines) * lineHeight()}px`;
    observer.observe(sec.body);
  } else {
    sec.body.className = 'note';
    sec.body.textContent = f.kind === 'binary' ? 'Binary file — use the file buttons above.' : 'No preview available — open it in the editor.';
  }
}

function createSection(f: PageFile): Section {
  const el = document.createElement('section');
  el.className = 'file';
  el.innerHTML = f.head;
  const body = document.createElement('div');
  el.appendChild(body);
  const sec: Section = { file: f, el, folderEl: undefined, body, editor: undefined, readOnly: isReadOnly(f), sync: new FileSync(), sendTimer: undefined };
  fillBody(sec);
  return sec;
}

/**
 * Bring a file's section up to date. `ack` is the last typing the extension applied to the file: while typing is
 * unsent or unapplied the editor keeps the user's text and the drawn pills (disabled), since the update's text and
 * hunks do not include that typing yet.
 */
function updateSection(sec: Section, f: PageFile, ack: number): void {
  const old = sec.file;
  const fresh = sec.sync.accept({ ack });
  sec.file = fresh ? f : { ...f, baseText: old.baseText, text: old.text, hunks: old.hunks };
  sec.el.querySelector('.fhead')!.outerHTML = f.head;
  sec.readOnly = isReadOnly(f);
  if (!fresh) {
    sec.editor?.setReadOnly(sec.readOnly);
    refreshPills(sec);
    return;
  }
  if (old.kind !== f.kind || old.lang !== f.lang) {
    sec.editor?.dispose();
    sec.editor = undefined;
    observer.unobserve(sec.body);
    fillBody(sec);
    return;
  }
  if (sec.editor) {
    sec.editor.setReadOnly(sec.readOnly);
    sec.editor.setTexts(f.baseText, f.text);
    sec.editor.setPills(f.hunks, (h) => renderPill(sec, h));
  } else if (f.kind === 'text') fillBody(sec);
}

function dropSection(sec: Section): void {
  if (sec.sendTimer !== undefined) sendEdit(sec); // never drop typing
  observer.unobserve(sec.body);
  sec.editor?.dispose();
  sec.folderEl?.remove();
  sec.el.remove();
}

/** Bring the page's files in line with `files`, keeping the editors of files still pending. */
function render(files: PageFile[], acks: Record<string, number>): void {
  const main = filesEl();
  const keep = new Set(files.map(fileKey));
  for (const [k, sec] of sections) {
    if (!keep.has(k)) {
      dropSection(sec);
      sections.delete(k);
    }
  }
  main.querySelector('.empty')?.remove();
  if (files.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'All changes reviewed.';
    main.appendChild(empty);
    return;
  }
  let prev: Element | null = null;
  for (const f of files) {
    const k = fileKey(f);
    let sec = sections.get(k);
    if (sec) updateSection(sec, f, acks[k] ?? 0);
    else sections.set(k, (sec = createSection(f)));
    if (f.folder !== undefined) {
      sec.folderEl ??= document.createElement('div');
      sec.folderEl.className = 'folder';
      sec.folderEl.textContent = f.folder;
    } else {
      sec.folderEl?.remove();
      sec.folderEl = undefined;
    }
    // Place in page order, moving nodes only when they are out of place.
    for (const node of [sec.folderEl, sec.el]) {
      if (!node) continue;
      const want: ChildNode | null = prev ? prev.nextSibling : main.firstChild;
      if (want !== node) main.insertBefore(node, want);
      prev = node;
    }
  }
}

function updatePos(): void {
  const pos = document.querySelector('.bar .pos');
  if (pos) pos.textContent = order.length ? `${state.current + 1}/${order.length}` : '0/0';
}

function markCurrent(): void {
  const cur = order[state.current];
  for (const [k, sec] of sections) sec.editor?.markCurrent(cur && fileKey(cur) === k ? cur.hunkId : undefined);
}

/** Bumped by every reveal and by the person scrolling, so an older reveal stops aiming. */
let revealSeq = 0;
for (const ev of ['wheel', 'touchmove', 'mousedown'] as const) window.addEventListener(ev, () => revealSeq++, { passive: true });

/**
 * Scroll so the page y that `where` measures sits in the middle of the window. Editors settle their heights after
 * their diff is computed, and editors above the target mount as the page scrolls, so it aims again every 100 ms
 * until the target holds still (or about 3 s pass, or the person scrolls).
 */
function scrollToMiddle(where: () => number | undefined): void {
  const seq = ++revealSeq;
  let last = Number.NaN;
  let still = 0;
  const aim = (tries: number): void => {
    if (seq !== revealSeq) return;
    const y = where();
    if (y === undefined) return;
    const target = Math.max(0, y - window.innerHeight / 2);
    still = Math.abs(target - last) < 2 ? still + 1 : 0;
    last = target;
    window.scrollTo({ top: target, behavior: tries === 0 ? 'smooth' : 'auto' });
    mountNear();
    if (still < 3 && tries < 30) setTimeout(() => aim(tries + 1), 100);
  };
  aim(0);
}

/** Scroll a change's pill row to the middle of the window (mounting its editor first). */
function reveal(c: ChangeRef): void {
  scrollToMiddle(() => {
    const sec = sections.get(fileKey(c));
    if (!sec) return undefined;
    mount(sec);
    const top = sec.editor?.pillTop(c.hunkId);
    return top === undefined
      ? sec.el.getBoundingClientRect().top + window.scrollY + sec.el.offsetHeight / 2
      : sec.body.getBoundingClientRect().top + window.scrollY + top;
  });
}

/** Go to a stop: a change becomes current and is revealed; a file without changes is scrolled to its header. */
function goToStop(stop: ChangeRef | undefined): void {
  lastStop = stop ? changeKey(stop) : '';
  if (!stop || stop.hunkId) {
    const i = stop ? order.findIndex((c) => changeKey(c) === changeKey(stop)) : 0;
    setCurrent(Math.max(0, i), true);
    return;
  }
  // The current change becomes the first one below this file (the bar's arrows continue from here).
  const at = stops.findIndex((c) => changeKey(c) === changeKey(stop));
  const below = stops.slice(at + 1).find((c) => c.hunkId);
  setCurrent(below ? order.findIndex((c) => changeKey(c) === changeKey(below)) : 0, false);
  scrollToMiddle(() => {
    const sec = sections.get(fileKey(stop));
    return sec ? sec.el.getBoundingClientRect().top + window.scrollY + Math.min(sec.el.offsetHeight, window.innerHeight) / 2 : undefined;
  });
}

function setCurrent(i: number, scroll: boolean): void {
  if (order.length === 0) {
    state.current = 0;
    state.key = '';
  } else {
    state.current = Math.max(0, Math.min(i, order.length - 1));
    state.key = changeKey(order[state.current]);
    if (scroll) reveal(order[state.current]);
  }
  markCurrent();
  vscode.setState(state);
  updatePos();
  probeSoon();
}

/** Index of the current change: found by its key, else (it was resolved) whatever now sits at its index. */
function currentIndex(): number {
  const at = state.key ? order.findIndex((c) => changeKey(c) === state.key) : -1;
  return at >= 0 ? at : state.current;
}

function step(d: 1 | -1): void {
  if (order.length) setCurrent(wrapStep(state.current, d, order.length), true);
}

function send(el: HTMLElement): void {
  // Unsent typing goes first: the host runs messages in order and every action waits for the file's (or, for
  // Undo All / Keep All, every file's) typing to be written, so a late edit cannot write undone changes back.
  flushTyping();
  const d = el.dataset;
  if (d.action !== 'open') {
    after = d.folder !== undefined && d.path !== undefined ? keysAfter(stops, { folderKey: d.folder, relPath: d.path, hunkId: d.hunk }) : [];
  }
  vscode.postMessage({ type: d.action, folderKey: d.folder, relPath: d.path, hunkId: d.hunk });
}

/** Press the current change's pill for `type` (keepHunk / undoHunk), if it is enabled. */
function act(type: string): void {
  if (frozen) return; // the page is about to be replaced: nothing may reach the extension after the flush
  const cur = order[state.current];
  const sec = cur && sections.get(fileKey(cur));
  if (!sec) return;
  const btn = [...sec.el.querySelectorAll<HTMLButtonElement>(`.cr-zone [data-action="${type}"]`)].find((b) => b.dataset.hunk === cur.hunkId);
  if (btn && !btn.disabled) send(btn);
}

/** What each review shortcut does inside an editor: the same as the page's own key handler outside editors. */
const REVIEW_KEYS: Record<keyof ReviewBindings, { label: string; run: () => void }> = {
  keep: { label: 'Claude Review: Keep Change', run: () => act('keepHunk') },
  undo: { label: 'Claude Review: Undo Change', run: () => act('undoHunk') },
  next: { label: 'Claude Review: Next Change', run: () => step(1) },
  prev: { label: 'Claude Review: Previous Change', run: () => step(-1) },
};

document.addEventListener('click', (e) => {
  const target = e.target as Element | null;
  const zone = target?.closest<HTMLElement>('.cr-zone');
  const sec = zone && [...sections.values()].find((s) => s.el.contains(zone));
  if (zone && sec) {
    const i = order.findIndex((c) => fileKey(c) === fileKey(sec.file) && c.hunkId === zone.dataset.hunk);
    if (i >= 0) setCurrent(i, false);
  }
  const el = target?.closest<HTMLElement>('[data-action]');
  if (!el || (el as HTMLButtonElement).disabled) return;
  const a = el.dataset.action;
  if (a === 'next') return step(1);
  if (a === 'prev') return step(-1);
  send(el);
});

document.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (e.ctrlKey && e.altKey && !e.shiftKey && k === 'y') {
    e.preventDefault();
    act('keepHunk');
  } else if (e.ctrlKey && e.altKey && !e.shiftKey && k === 'n') {
    e.preventDefault();
    act('undoHunk');
  } else if (e.altKey && !e.ctrlKey && e.key === 'F5') {
    e.preventDefault();
    step(e.shiftKey ? -1 : 1);
  }
});

function measureTop(): void {
  const top = document.getElementById('top');
  if (top) document.documentElement.style.setProperty('--top-h', `${top.offsetHeight}px`);
}
window.addEventListener('resize', measureTop);

function apply(m: { files: PageFile[]; top: string; bar: string; running: boolean; acks?: UpdateMessage['acks'] }): void {
  // Claude starts: send unsent typing before the editors turn read-only, so nothing typed is dropped.
  if (m.running && !running) flushTyping();
  running = m.running;
  document.getElementById('top')!.innerHTML = m.top;
  const bar = document.getElementById('bar')!;
  bar.innerHTML = m.bar;
  bar.hidden = !m.bar;
  measureTop();
  render(m.files, m.acks ?? {});
  // The hunks the page shows (a file with unapplied typing keeps its drawn ones).
  order = m.files.flatMap((f) => (sections.get(fileKey(f))?.file ?? f).hunks.map((h) => ({ folderKey: f.folderKey, relPath: f.relPath, hunkId: h.id })));
  // After an action from this page, go to the next pending change below it and scroll there. On Claude's or
  // other updates, keep the same change current and never scroll.
  stops = m.files.flatMap((f) => {
    const hunks = (sections.get(fileKey(f))?.file ?? f).hunks;
    return hunks.length ? hunks.map((h) => ({ folderKey: f.folderKey, relPath: f.relPath, hunkId: h.id })) : [{ folderKey: f.folderKey, relPath: f.relPath, hunkId: '' }];
  });
  if (after) goToStop(stops[nextIndex(stops, after)]);
  else setCurrent(currentIndex(), false);
  after = null;
  mountNear();
  drawn = true;
  if (restoreY !== undefined) restoreScroll(restoreY);
  restoreY = undefined;
  probeSoon();
}

/**
 * Scroll back to `y` after a reload. The page may still be too short (editors settle their heights after their
 * diff): aim again a few times unless the user scrolled meanwhile.
 */
function restoreScroll(y: number, tries = 0): void {
  window.scrollTo({ top: y, behavior: 'auto' });
  const at = window.scrollY;
  if (Math.abs(at - y) <= 1 || tries >= 5) return;
  setTimeout(() => {
    if (window.scrollY === at) restoreScroll(y, tries + 1);
  }, 200);
}

let scrollTimer: number | undefined;
window.addEventListener('scroll', () => {
  if (scrollTimer !== undefined) return;
  scrollTimer = window.setTimeout(() => {
    scrollTimer = undefined;
    state.scrollY = Math.round(window.scrollY);
    vscode.setState(state);
    mountNear();
  }, 100);
});

/** Tell the host what the page actually draws (diagnostics and tests). */
function probe(): void {
  try {
    sendProbe();
  } catch (e) {
    vscode.postMessage({ type: 'pageError', text: e instanceof Error ? e.stack ?? e.message : String(e) });
  }
}

function sendProbe(): void {
  if (!drawn) return;
  const files = [...sections.values()].map((s) => {
    const pills = s.editor?.measurePills() ?? [];
    return {
      relPath: s.file.relPath,
      editor: !!s.editor,
      readOnly: s.editor ? s.editor.isReadOnly() : s.readOnly,
      pills: pills.map((p) => p.id),
      pillLines: pills.map((p) => p.line),
      pillRows: s.el.querySelectorAll('.cr-zone').length,
      pillHits: pills.map((p) => {
        // What a mouse at the Keep button's middle would hit (null when the button is off screen).
        const btn = s.el.querySelector<HTMLElement>(`.cr-zone[data-hunk="${CSS.escape(p.id)}"] [data-action="keepHunk"]`);
        const r = btn?.getBoundingClientRect();
        if (!btn || !r || r.height === 0 || r.bottom < 0 || r.top > window.innerHeight) return null;
        return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('button') === btn;
      }),
    };
  });
  const codicon = document.fonts.check('16px codicon') && [...document.fonts].some((f) => f.family.replace(/["']/g, '') === 'codicon' && f.status === 'loaded');
  const folders = [...filesEl().querySelectorAll<HTMLElement>('.folder')].map((f) => f.textContent ?? '');
  const msg: ProbeMessage = { type: 'probe', files, folders, current: order.length ? state.key : '', stop: lastStop, ...editorLooks(filesEl()), codicon };
  const json = JSON.stringify(msg);
  if (json !== lastProbe) {
    lastProbe = json;
    vscode.postMessage(msg);
  }
  // Tokens are colored asynchronously (Monaco has no public event for it): look again a few times.
  if (!msg.colored && files.some((f) => f.editor) && colorTries < COLOR_TRIES) {
    colorTries++;
    probeSoon();
  }
}

/** Last probe sent (JSON): an unchanged page sends nothing. */
let lastProbe = '';
const COLOR_TRIES = 30;
let colorTries = 0;

let probeTimer: number | undefined;
function probeSoon(): void {
  if (probeTimer === undefined) {
    probeTimer = window.setTimeout(() => {
      probeTimer = undefined;
      probe();
    }, 200);
  }
}
// The probe is sent after each draw, editor height or diff change, resize, font load and current-change move.
window.addEventListener('resize', probeSoon);
document.fonts.addEventListener('loadingdone', probeSoon);

// Messages are handled one at a time: an update waits for Monaco to start.
let queue: Promise<void> = Promise.resolve();
window.addEventListener('message', (e) => {
  const m = e.data as HostMessage | undefined;
  if (m?.type === 'flush') {
    // Not queued: the typing goes out before the page is rebuilt, whatever else is pending.
    flushTyping();
    frozen = true;
    for (const sec of sections.values()) {
      sec.readOnly = true;
      sec.editor?.setReadOnly(true);
    }
    probeSoon();
    vscode.postMessage({ type: 'flushed' });
    return;
  }
  if (m?.type === 'init') {
    queue = queue.then(async () => {
      keys = m.keys;
      bindings = m.bindings ?? bindings;
      mac = m.mac === true;
      if (!monacoReady) await initMonaco({ theme: m.theme, langs: m.langs, worker: m.worker });
      monacoReady = true;
      apply(m);
    });
  } else if (m?.type === 'update') {
    queue = queue.then(() => apply(m));
  } else if (m?.type === 'drive') {
    queue = queue.then(() => {
      const sec = sections.get(fileKey(m));
      if (!sec) return;
      mount(sec);
      if (m.action === 'type') sec.editor?.typeAt(m.line, m.text);
      else if (m.action === 'key') {
        const k = parseKey(bindings[m.command] ?? '', mac);
        if (!k || !sec.editor?.pressKey(k, mac)) vscode.postMessage({ type: 'pageError', text: `drive: key ${m.command} not taken by the editor` });
      } else if (m.action === 'click') {
        const btn = [...sec.el.querySelectorAll<HTMLButtonElement>(`button[data-action="${m.button}"]`)].find((b) => !b.closest('.cr-zone'));
        if (btn) btn.click();
        else vscode.postMessage({ type: 'pageError', text: `drive: no ${m.button} button` });
      }
    });
  } else if (m?.type === 'next' || m?.type === 'prev') {
    queue = queue.then(() => step(m.type === 'next' ? 1 : -1));
  }
  queue = queue.catch((err) => {
    console.error('claude-review:', err);
    vscode.postMessage({ type: 'pageError', text: err instanceof Error ? err.stack ?? err.message : String(err) });
  });
});

// Errors are reported to the extension's output channel (a webview's console is out of sight).
window.addEventListener('error', (e) => vscode.postMessage({ type: 'pageError', text: e.error instanceof Error ? e.error.stack ?? e.message : e.message }));

measureTop();
// The host answers with the page's content (also after a reload of the page).
vscode.postMessage({ type: 'ready' });
