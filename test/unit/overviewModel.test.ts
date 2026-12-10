import { describe, expect, it } from 'vitest';
import { computeHunks } from '../../src/core/diff';
import type { PendingFile } from '../../src/shared/types';
import { languageFor } from '../../src/ui/highlight';
import { buildOverviewModel, buildPageFiles, currentFromHunks, renderOverviewHtml, renderOverviewParts, renderPills } from '../../src/ui/overviewModel';

const hunk = (id: string, base: string[], cur: string[]) => ({ id, baseStart: 0, baseLines: base, curStart: 0, curLines: cur });
const file = (relPath: string, over: Partial<PendingFile> = {}): PendingFile => ({
  relPath,
  absPath: `/ws/${relPath}`,
  status: 'modified',
  isBinary: false,
  hunks: [],
  ...over,
});
const entry = (f: PendingFile, folderKey = 'file:///ws', folderName = 'ws') => ({ folderKey, folderName, file: f });
const keys = { keep: 'Ctrl+Alt+Y', undo: 'Ctrl+Alt+N', next: 'Alt+F5', prev: 'Shift+Alt+F5' };

describe('overview model', () => {
  it('rows sorted by relPath with counts', () => {
    const m = buildOverviewModel(false, [
      entry(file('b.ts', { hunks: [hunk('1', ['x'], ['y', 'z']), hunk('2', [], [])] })),
      entry(file('a.ts')),
    ]);
    expect(m.groups).toHaveLength(1);
    expect(m.groups[0].rows.map((r) => r.relPath)).toEqual(['a.ts', 'b.ts']);
    expect(m.groups[0].rows[1]).toMatchObject({ status: 'modified', added: 2, removed: 1, isBinary: false });
    expect(m.fileCount).toBe(2);
    expect(m.changeCount).toBe(2);
  });
});

describe('page files', () => {
  it('binary file is kind binary, with "binary" in its header and no counts', () => {
    const [f] = buildPageFiles(false, [{ ...entry(file('logo.png', { isBinary: true })), baseText: 'x' }]);
    expect(f.kind).toBe('binary');
    expect(f.head).toContain('binary');
    expect(f.head).not.toMatch(/[+−]\d/);
    expect(f.text).toBe('');
  });

  it('unreadable baseline is kind unavailable', () => {
    const [f] = buildPageFiles(false, [entry(file('a.ts', { hunks: [hunk('h', ['x\n'], ['y\n'])] }))]);
    expect(f.kind).toBe('unavailable');
  });

  it('text file: language from the path, base and current text, hunks with counts', () => {
    const base = 'one\ntwo\nthree\n';
    const h = { id: 'h-2', baseStart: 1, baseLines: ['two\n'], curStart: 1, curLines: ['TWO\n', 'TOO\n'] };
    const [f] = buildPageFiles(false, [{ ...entry(file('x.py', { hunks: [h] })), baseText: base }], languageFor);
    expect(f).toMatchObject({ folderKey: 'file:///ws', relPath: 'x.py', status: 'modified', kind: 'text', lang: 'python', baseText: base });
    expect(f.text).toBe('one\nTWO\nTOO\nthree\n');
    expect(f.hunks).toEqual([{ id: 'h-2', curStart: 1, curCount: 2, baseCount: 1 }]);
    expect(f.hunks[0].curCount).toBe(h.curLines.length);
  });

  it('unknown language is plain', () => {
    const [f] = buildPageFiles(false, [{ ...entry(file('notes.unknownext')), baseText: '' }], languageFor);
    expect(f.lang).toBe('');
  });

  it('header offers Open in Editor / Undo File / Keep File with folder and path', () => {
    const [f] = buildPageFiles(false, [{ ...entry(file('a.ts')), baseText: '' }]);
    expect(f.head).toContain('class="fhead"');
    expect(f.head).toContain('Open in Editor');
    expect(f.head).toContain('Undo File');
    expect(f.head).toContain('Keep File');
    expect(f.head).toMatch(/data-action="accept" data-folder="file:\/\/\/ws" data-path="a\.ts"/);
    expect(f.head).not.toContain('disabled');
  });

  it('deleted file header offers Restore File / Delete File', () => {
    const [f] = buildPageFiles(false, [{ ...entry(file('old.txt', { status: 'deleted', hunks: [hunk('h', ['a\n'], [])] })), baseText: 'a\n' }]);
    expect(f.head).toContain('Restore File');
    expect(f.head).toContain('Delete File');
    expect(f.text).toBe('');
    expect(f.status).toBe('deleted');
  });

  it('running disables the file buttons but not Open', () => {
    const [f] = buildPageFiles(true, [{ ...entry(file('a.ts')), baseText: '' }]);
    const buttons = f.head.match(/<button[^>]*>/g) ?? [];
    for (const b of buttons.filter((x) => /data-action="(accept|reject)"/.test(x))) expect(b).toContain('disabled');
    for (const b of buttons.filter((x) => /data-action="open"/.test(x))) expect(b).not.toContain('disabled');
  });

  it('files come in page order; a folder label starts each folder only with two folders', () => {
    const one = buildPageFiles(false, [entry(file('b.ts')), entry(file('a.ts'))]);
    expect(one.map((f) => f.relPath)).toEqual(['a.ts', 'b.ts']);
    expect(one.every((f) => f.folder === undefined)).toBe(true);
    const two = buildPageFiles(false, [entry(file('a.ts')), entry(file('c.ts')), entry(file('b.ts'), 'file:///other', 'other')]);
    expect(two.map((f) => [f.relPath, f.folder])).toEqual([['a.ts', 'ws'], ['c.ts', undefined], ['b.ts', 'other']]);
  });

  it('html escapes paths', () => {
    const [f] = buildPageFiles(false, [entry(file('a<b>.ts'))]);
    expect(f.head).toContain('a&lt;b&gt;.ts');
    expect(f.head).not.toContain('a<b>.ts');
  });
});

describe('pills', () => {
  const buttons = (html: string) => html.match(/<button[^>]*>.*?<\/button>/g) ?? [];

  it('a modified file reads Undo / Keep with the hunk id and the shortcut hints', () => {
    const html = renderPills({ folderKey: 'file:///ws', relPath: 'a.ts', status: 'modified' }, 'h1', false, keys);
    const [undo, keep] = buttons(html);
    expect(undo).toMatch(/data-action="undoHunk"[^>]*data-hunk="h1"/);
    expect(undo).toContain('>Undo<');
    expect(undo).toContain('Ctrl+Alt+N');
    expect(keep).toMatch(/data-action="keepHunk"[^>]*data-hunk="h1"/);
    expect(keep).toContain('>Keep<');
    expect(keep).toContain('Ctrl+Alt+Y');
    expect(html).not.toContain('disabled');
  });

  it('a deleted file reads Restore / Delete', () => {
    const [undo, keep] = buttons(renderPills({ folderKey: 'file:///ws', relPath: 'old.txt', status: 'deleted' }, 'h', false, keys));
    expect(undo).toContain('>Restore<');
    expect(keep).toContain('>Delete<');
  });

  it('pills are disabled while running', () => {
    const all = buttons(renderPills({ folderKey: 'file:///ws', relPath: 'a.ts', status: 'modified' }, 'h', true, keys));
    expect(all).toHaveLength(2);
    for (const b of all) expect(b).toMatch(/<button[^>]* disabled>/);
  });
});

describe('a file kept on the page after the user typed it back to its original', () => {
  it('has no hunks, the typed text on both sides and a disabled header', () => {
    const [f] = buildPageFiles(false, [{ ...entry(file('a.ts')), baseText: 'old\n', text: 'typed\n', locked: true }]);
    expect(f.hunks).toEqual([]);
    expect(f.text).toBe('typed\n');
    expect(f.baseText).toBe('typed\n');
    const head = f.head.match(/<button[^>]*>/g) ?? [];
    for (const b of head.filter((x) => /data-action="(accept|reject)"/.test(x))) expect(b).toContain('disabled');
  });
});

describe('top and bar', () => {
  it('running disables every accept/reject button; navigation stays enabled', () => {
    const f = file('a.ts', { hunks: [hunk('h1', ['x\n'], ['y\n'])] });
    const { top, bar } = renderOverviewParts(buildOverviewModel(true, [{ ...entry(f), baseText: 'x\n' }]), keys);
    expect(top).toContain('Claude editing…');
    const buttons = (top + bar).match(/<button[^>]*>/g) ?? [];
    const acting = buttons.filter((b) => /data-action="(acceptAll|rejectAll)"/.test(b));
    expect(acting.length).toBe(4);
    for (const b of acting) expect(b).toContain('disabled');
    for (const b of buttons.filter((x) => /data-action="(next|prev)"/.test(x))) expect(b).not.toContain('disabled');
  });

  it('nav buttons use svg chevrons and carry the shortcut in their title', () => {
    const f = file('a.ts', { hunks: [hunk('h', ['a\n'], ['b\n'])] });
    const { bar } = renderOverviewParts(buildOverviewModel(false, [{ ...entry(f), baseText: 'a\n' }]), keys);
    expect(bar).toMatch(/data-action="prev"[^>]*title="Shift\+Alt\+F5"><svg/);
    expect(bar).toMatch(/data-action="next"[^>]*title="Alt\+F5"><svg/);
    expect(bar).toContain('class="pos"');
  });

  it('no changes: no bar, plain title', () => {
    const { top, bar } = renderOverviewParts(buildOverviewModel(false, []));
    expect(bar).toBe('');
    expect(top).toContain('Claude Review');
    expect(top).not.toContain('Keep All');
  });
});

describe('page skeleton', () => {
  const html = renderOverviewHtml('abc123', 'vscode-resource:', { script: 'https://r/review.js', css: 'https://r/review.css' });

  it('csp: no remote content, Monaco needs inline styles, data: fonts and blob workers', () => {
    expect(html).toContain(
      `content="default-src 'none'; style-src vscode-resource: 'unsafe-inline'; font-src vscode-resource: data:; script-src 'nonce-abc123' vscode-resource:; worker-src blob:;"`,
    );
  });

  it('loads the page script by nonce and the page css', () => {
    const scripts = html.match(/<script[^>]*>/g) ?? [];
    expect(scripts).toEqual(['<script nonce="abc123" src="https://r/review.js">']);
    expect(html).toContain('<link rel="stylesheet" href="https://r/review.css">');
    expect(html).toContain('id="top"');
    expect(html).toContain('id="files"');
    expect(html).toContain('id="bar"');
    expect(html).toContain('.pill.keep');
  });
});

describe('currentFromHunks', () => {
  it('rebuilds the current text from baseline and hunks', () => {
    const base = 'a\nb\nc\nd\n';
    const cur = 'a\nB\nc\nd\nE\n';
    expect(currentFromHunks(base, computeHunks(base, cur))).toBe(cur);
    expect(currentFromHunks('', computeHunks('', 'x\r\ny\r\n'))).toBe('x\r\ny\r\n');
  });
});
