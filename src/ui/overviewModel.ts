import { splitLinesKeepEnds } from '../core/text';
import { plural } from '../shared/plural';
import type { Hunk, PendingFile } from '../shared/types';
import type { PageFile } from '../webview/review/protocol';

export interface OverviewRow {
  folderKey: string;
  folderName: string;
  relPath: string;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  isBinary: boolean;
}

export interface OverviewModel {
  running: boolean;
  fileCount: number;
  changeCount: number;
  groups: { folderName: string; rows: OverviewRow[] }[];
}

/** Shortcut texts shown on the controls ('' hides the hint). */
export interface OverviewKeys {
  keep: string;
  undo: string;
  next: string;
  prev: string;
}

const NO_KEYS: OverviewKeys = { keep: '', undo: '', next: '', prev: '' };

export function buildOverviewModel(
  running: boolean,
  files: { folderKey: string; folderName: string; file: PendingFile; baseText?: string }[],
): OverviewModel {
  const byFolder = new Map<string, { folderName: string; rows: OverviewRow[] }>();
  let changeCount = 0;
  for (const { folderKey, folderName, file } of files) {
    changeCount += file.hunks.length;
    let group = byFolder.get(folderKey);
    if (!group) byFolder.set(folderKey, (group = { folderName, rows: [] }));
    group.rows.push({
      folderKey,
      folderName,
      relPath: file.relPath,
      status: file.status,
      added: file.hunks.reduce((n, h) => n + h.curLines.length, 0),
      removed: file.hunks.reduce((n, h) => n + h.baseLines.length, 0),
      isBinary: file.isBinary,
    });
  }
  const groups = [...byFolder.values()];
  for (const g of groups) g.rows.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return { running, fileCount: files.length, changeCount, groups };
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const BADGE = { added: 'A', modified: 'M', deleted: 'D' } as const;

const STYLE = `
:root { --pill-radius: 5px; }
* { box-sizing: border-box; }
body { margin: 0; padding: 0 0 72px; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); }
header.top { display: flex; align-items: center; gap: 8px; padding: 10px 16px; position: sticky; top: 0; z-index: 3; background: var(--vscode-editor-background); border-bottom: 1px solid var(--vscode-panel-border); }
header.top h1 { font-size: 1.05em; font-weight: 600; margin: 0; flex: 1; }
.folder { margin: 16px 16px 4px; font-weight: 600; opacity: .8; }
.file { margin: 12px 16px; border: 1px solid var(--vscode-panel-border); border-radius: 6px; }
.fhead { display: flex; align-items: center; gap: 8px; padding: 6px 10px; position: sticky; top: var(--top-h, 44px); z-index: 2; border-radius: 6px 6px 0 0; background: var(--vscode-sideBarSectionHeader-background, var(--vscode-editor-background)); border-bottom: 1px solid var(--vscode-panel-border); }
.badge { width: 1.4em; text-align: center; font-weight: 700; }
.badge.added { color: var(--vscode-gitDecoration-addedResourceForeground); }
.badge.modified { color: var(--vscode-gitDecoration-modifiedResourceForeground); }
.badge.deleted { color: var(--vscode-gitDecoration-deletedResourceForeground); }
.path { flex: 1; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.path:hover { text-decoration: underline; }
.counts { opacity: .85; font-variant-numeric: tabular-nums; }
.plus { color: var(--vscode-gitDecoration-addedResourceForeground); }
.minus { color: var(--vscode-gitDecoration-deletedResourceForeground); }
.editor { position: relative; overflow: hidden; border-radius: 0 0 6px 6px; }
.cr-zone { position: relative; height: 100%; }
.cr-zone.current::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: var(--vscode-focusBorder); }
.cr-current-margin { box-shadow: inset 3px 0 0 var(--vscode-focusBorder); }
.end { display: flex; justify-content: flex-end; align-items: center; gap: 6px; height: 100%; padding: 0 16px; }
button { font-family: inherit; font-size: inherit; cursor: pointer; border: 1px solid transparent; }
button[disabled] { opacity: .45; cursor: default; }
.pill { pointer-events: auto; font-family: var(--vscode-font-family); border-radius: var(--pill-radius); padding: 2px 9px; font-size: .92em; display: inline-flex; gap: 6px; align-items: center; }
.pill .k { opacity: .65; font-size: .9em; }
.pill.undo { color: var(--vscode-foreground); background: var(--vscode-editorWidget-background, #1f2933); border-color: var(--vscode-widget-border, var(--vscode-panel-border)); }
.pill.undo:hover:not([disabled]) { background: var(--vscode-toolbar-hoverBackground); }
.pill.keep { color: #0b1f12; background: #5fb97a; font-weight: 600; }
.pill.keep:hover:not([disabled]) { background: #74c98d; }
body.vscode-light .pill.keep { color: #fff; background: #2e7d32; }
body.vscode-light .pill.keep:hover:not([disabled]) { background: #388e3c; }
.ghost { color: var(--vscode-foreground); background: transparent; border-radius: var(--pill-radius); padding: 2px 8px; }
.ghost:hover:not([disabled]) { background: var(--vscode-toolbar-hoverBackground); }
.note { padding: 10px 14px; color: var(--vscode-descriptionForeground); }
.empty { padding: 48px 16px; text-align: center; opacity: .8; font-size: 1.1em; }
.bar { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 5; display: flex; align-items: center; gap: 6px; padding: 5px 8px; border-radius: 9px; background: var(--vscode-editorWidget-background, #1f2933); border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); box-shadow: 0 4px 16px rgba(0,0,0,.35); }
.bar[hidden] { display: none; }
.bar .pos { min-width: 3.6em; text-align: center; font-variant-numeric: tabular-nums; }
.bar .sep { width: 1px; align-self: stretch; background: var(--vscode-panel-border); margin: 0 4px; }
.bar .nav { padding: 2px 7px; display: inline-flex; align-items: center; justify-content: center; }
.bar .nav svg { width: 16px; height: 16px; display: block; pointer-events: none; }
`;

const pill = (cls: string, action: string, label: string, key: string, data: string, dis: string, title: string) =>
  `<button class="pill ${cls}" data-action="${action}" ${data} title="${esc(title)}"${dis}>${esc(label)}${key ? `<span class="k">${esc(key)}</span>` : ''}</button>`;

function renderHead(r: OverviewRow, disabled: boolean): string {
  const data = `data-folder="${esc(r.folderKey)}" data-path="${esc(r.relPath)}"`;
  const dis = disabled ? ' disabled' : '';
  let counts = '';
  if (r.isBinary) counts = 'binary';
  else {
    if (r.added > 0) counts += `<span class="plus">+${r.added}</span> `;
    if (r.removed > 0) counts += `<span class="minus">−${r.removed}</span>`;
  }
  const isDeleted = r.status === 'deleted';
  return (
    `<div class="fhead"><span class="badge ${r.status}" title="${r.status}">${BADGE[r.status]}</span>` +
    `<span class="path" data-action="open" ${data} title="Open in editor: ${esc(r.relPath)}">${esc(r.relPath)}</span>` +
    `<span class="counts">${counts.trim()}</span>` +
    `<button class="ghost" data-action="open" ${data}>Open in Editor</button>` +
    `<button class="ghost" data-action="reject" ${data}${dis}>${isDeleted ? 'Restore File' : 'Undo File'}</button>` +
    `<button class="pill keep" data-action="accept" ${data}${dis}>${isDeleted ? 'Delete File' : 'Keep File'}</button></div>`
  );
}

/** The Undo / Keep pills under one change (Restore / Delete for a deleted file), with its shortcut hints. */
export function renderPills(
  file: { folderKey: string; relPath: string; status: OverviewRow['status'] },
  hunkId: string,
  disabled: boolean,
  keys: OverviewKeys,
): string {
  const isDeleted = file.status === 'deleted';
  const data = `data-folder="${esc(file.folderKey)}" data-path="${esc(file.relPath)}" data-hunk="${esc(hunkId)}"`;
  const dis = disabled ? ' disabled' : '';
  return (
    pill('undo', 'undoHunk', isDeleted ? 'Restore' : 'Undo', keys.undo, data, dis, isDeleted ? 'Restore this file' : 'Reject this change') +
    pill('keep', 'keepHunk', isDeleted ? 'Delete' : 'Keep', keys.keep, data, dis, isDeleted ? 'Accept the deletion' : 'Accept this change')
  );
}

/** The current text a set of hunks describes: `baseText` with every hunk's base lines replaced by its current lines. */
export function currentFromHunks(baseText: string, hunks: readonly Hunk[]): string {
  const base = splitLinesKeepEnds(baseText);
  const out: string[] = [];
  let bi = 0;
  for (const h of [...hunks].sort((a, b) => a.baseStart - b.baseStart)) {
    out.push(...base.slice(bi, h.baseStart), ...h.curLines);
    bi = h.baseStart + h.baseLines.length;
  }
  out.push(...base.slice(bi));
  return out.join('');
}

/**
 * The page's files in page order (folders, then paths): base and current text, the store's hunks and the header
 * HTML. `langOf` maps a path to its shiki language id ('' for plain text).
 *
 * An entry with `locked` is a file the user just typed in that the store no longer lists: it shows `text` on both
 * sides, no changes and disabled file buttons.
 */
export function buildPageFiles(
  running: boolean,
  files: { folderKey: string; folderName: string; file: PendingFile; baseText?: string; text?: string; locked?: boolean }[],
  langOf: (relPath: string) => string = () => '',
): PageFile[] {
  const model = buildOverviewModel(running, files);
  const byKey = new Map(files.map((f) => [`${f.folderKey}\u0000${f.file.relPath}`, f] as const));
  const showFolders = model.groups.length > 1;
  const out: PageFile[] = [];
  for (const g of model.groups) {
    g.rows.forEach((r, i) => {
      const { file, baseText, text: typed, locked } = byKey.get(`${r.folderKey}\u0000${r.relPath}`)!;
      if (locked && typed !== undefined) {
        out.push({
          folderKey: r.folderKey,
          relPath: r.relPath,
          status: r.status,
          kind: 'text',
          lang: langOf(r.relPath),
          baseText: typed,
          text: typed,
          hunks: [],
          head: renderHead(r, true),
          ...(showFolders && i === 0 ? { folder: g.folderName } : {}),
        });
        return;
      }
      const text = file.isBinary ? undefined : baseText;
      out.push({
        folderKey: r.folderKey,
        relPath: r.relPath,
        status: r.status,
        kind: file.isBinary ? 'binary' : text === undefined ? 'unavailable' : 'text',
        lang: text === undefined ? '' : langOf(r.relPath),
        baseText: text ?? '',
        text: text === undefined ? '' : currentFromHunks(text, file.hunks),
        hunks: file.hunks.map((h) => ({ id: h.id, curStart: h.curStart, curCount: h.curLines.length, baseCount: h.baseLines.length })),
        head: renderHead(r, running),
        ...(showFolders && i === 0 ? { folder: g.folderName } : {}),
      });
    });
  }
  return out;
}

/** The title row and the floating bar (both change on every store update). */
export function renderOverviewParts(model: OverviewModel, keys: OverviewKeys = NO_KEYS): { top: string; bar: string } {
  const dis = model.running ? ' disabled' : '';
  const title = model.running
    ? 'Claude editing…'
    : model.fileCount === 0
      ? 'Claude Review'
      : `Claude Review — ${plural(model.fileCount, 'file')}, ${plural(model.changeCount, 'change')}`;
  const actions =
    model.fileCount > 0
      ? `<button class="ghost" data-action="rejectAll"${dis}>Undo All</button><button class="pill keep" data-action="acceptAll"${dis}>Keep All</button>`
      : '';
  const top = `<h1>${esc(title)}</h1>${actions}`;
  const k = (s: string) => (s ? ` title="${esc(s)}"` : '');
  const bar =
    model.changeCount === 0
      ? ''
      : `<button class="ghost nav" data-action="prev" aria-label="Previous change"${k(keys.prev)}><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10l4-4 4 4"/></svg></button><span class="pos"></span>` +
        `<button class="ghost nav" data-action="next" aria-label="Next change"${k(keys.next)}><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg></button><span class="sep"></span>` +
        `<button class="ghost" data-action="rejectAll"${dis}>Undo All</button>` +
        `<button class="pill keep" data-action="acceptAll"${dis}>Keep All</button>`;
  return { top, bar };
}

/**
 * The page skeleton: the page script (dist/review.js) draws everything from the `init` / `update` messages.
 * Monaco sets inline styles and loads its icon font from a data: URL; its worker starts from a blob.
 */
export function renderOverviewHtml(nonce: string, cspSource: string, assets: { script: string; css: string }): string {
  const csp = [
    "default-src 'none'",
    `style-src ${cspSource} 'unsafe-inline'`,
    `font-src ${cspSource} data:`,
    `script-src 'nonce-${nonce}' ${cspSource}`,
    'worker-src blob:',
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp};">
<title>Claude Review</title>
<link rel="stylesheet" href="${esc(assets.css)}">
<style>${STYLE}</style></head>
<body><header class="top" id="top"></header><main id="files"></main><div class="bar" id="bar" hidden></div>
<script nonce="${nonce}" src="${esc(assets.script)}"></script></body></html>`;
}
