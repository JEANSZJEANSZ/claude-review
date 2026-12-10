// Messages between the extension (src/ui/overview.ts) and the Review tab page (src/webview/review/page.ts).
// Types only: imported by both sides.
import type { OverviewKeys } from '../../ui/overviewModel';

/** One of the store's changes in a file, as the page places its pills. */
export interface PageHunk {
  id: string;
  /** 0-based first line of the change in the current text. */
  curStart: number;
  curCount: number;
  baseCount: number;
}

/** One pending file on the page. */
export interface PageFile {
  folderKey: string;
  relPath: string;
  status: 'added' | 'modified' | 'deleted';
  kind: 'text' | 'binary' | 'unavailable';
  /** shiki language id ('' when unknown: plain text). */
  lang: string;
  baseText: string;
  text: string;
  hunks: PageHunk[];
  /** Header HTML (path, counts, file buttons). */
  head: string;
  /** Folder name shown above the file when it starts a folder's files (multi-root only). */
  folder?: string;
}

/**
 * The extension's own default keybindings for the review shortcuts, as raw package.json strings (`ctrl+alt+y`,
 * `shift+alt+f5`; the `mac` variant on macOS when there is one; '' when none). The page binds them in every editor,
 * since Monaco takes key presses while an editor has focus. Not the display labels in `keys`: those are glyphs on
 * macOS.
 */
export interface ReviewBindings {
  keep: string;
  undo: string;
  next: string;
  prev: string;
}

export interface InitMessage {
  type: 'init';
  files: PageFile[];
  top: string;
  bar: string;
  running: boolean;
  /** Display labels of the shortcuts (pill and bar hints). */
  keys: OverviewKeys;
  /** Raw keybindings of the same shortcuts, bound in the editors. */
  bindings: ReviewBindings;
  /** The extension host runs on macOS (`bindings` are read with macOS modifiers: `cmd` is Cmd, `ctrl` is Ctrl). */
  mac: boolean;
  theme: object;
  langs: unknown[];
  worker: string;
}

export interface UpdateMessage {
  type: 'update';
  files: PageFile[];
  top: string;
  bar: string;
  running: boolean;
  /** Last applied typing sequence number per file, keyed by `fileKey`. */
  acks: Record<string, number>;
}

/**
 * Test-only, on a file's editor, as the user would: `type` inserts `text` at the start of 1-based `line`; `key`
 * focuses the editor and presses the review shortcut for `command` there (from `bindings`); `click` clicks the
 * file's header button whose `data-action` is `button` (e.g. `reject`: Undo File).
 */
export type DriveMessage =
  | { type: 'drive'; folderKey: string; relPath: string; action: 'type'; line: number; text: string }
  | { type: 'drive'; folderKey: string; relPath: string; action: 'key'; command: keyof ReviewBindings }
  | { type: 'drive'; folderKey: string; relPath: string; action: 'click'; button: string };

/** Move the current change (also sent by tests through the host). */
export interface StepMessage {
  type: 'next' | 'prev';
}

/**
 * The page is about to be rebuilt: send all unsent typing now, make every editor read-only until the page is
 * replaced, then reply `{ type: 'flushed' }`. The host always reloads the page after sending it.
 */
export interface FlushMessage {
  type: 'flush';
}

export type HostMessage = InitMessage | UpdateMessage | DriveMessage | StepMessage | FlushMessage;

/** Page → host: the user's text of a file after a pause in typing, numbered per file (1, 2, …). */
export interface EditMessage {
  type: 'edit';
  folderKey: string;
  relPath: string;
  seq: number;
  text: string;
}

/** Page → host: Ctrl+S in a file's editor. */
export interface SaveMessage {
  type: 'save';
  folderKey: string;
  relPath: string;
}

export interface ProbeFile {
  relPath: string;
  editor: boolean;
  /** The editor's own read-only option (the page's intent when no editor is mounted). */
  readOnly: boolean;
  pills: string[];
  /** 1-based line each pill row follows, measured where Monaco placed it (0: above line 1, -1: not drawn). */
  pillLines: number[];
  /** Pill rows in the page's DOM for this file (one per pill; more means leftovers). */
  pillRows: number;
  /** Per pill: whether a mouse at its Keep button would hit that button (null: off screen). */
  pillHits: (boolean | null)[];
}

/** What the page actually draws (diagnostics and tests). */
export interface ProbeMessage {
  type: 'probe';
  files: ProbeFile[];
  /** Folder labels shown on the page (multi-root), in page order. */
  folders: string[];
  /** Key of the current change (nav.ts changeKey); '' when there is none. */
  current: string;
  /** Key of the stop the last Keep / Undo moved to (a file without changes has hunkId ''); '' before any. */
  stop: string;
  /** Computed editor background color. */
  background: string;
  /** The codicon icon font is loaded. */
  codicon: boolean;
  /** A mounted editor shows at least one token in a non-default color. */
  colored: boolean;
}

/** A file's key on the page and in `acks`. */
export function fileKey(f: { folderKey: string; relPath: string }): string {
  return f.folderKey + '\u0000' + f.relPath;
}
