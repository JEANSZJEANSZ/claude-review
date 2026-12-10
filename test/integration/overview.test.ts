import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { captureBaseline } from '../../src/hook/capture';
import { writeState } from '../../src/hook/state';
import { storageDirFor } from '../../src/shared/paths';
import { retryTransient } from '../../src/shared/retry';

async function testApi(): Promise<any> {
  const ext = vscode.extensions.getExtension('MarqoChocolate.claude-review')!;
  return (await ext.activate())._test;
}

const wsDir = () => vscode.workspace.workspaceFolders![0].uri.fsPath;
const folderKey = () => vscode.workspace.workspaceFolders![0].uri.toString();
const storage = () => storageDirFor(wsDir(), process.env);
const read = (rel: string) => fs.readFileSync(path.join(wsDir(), rel), 'utf8');

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > end) throw new Error('waitFor: timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function simulateClaude(opts: { modify?: string; create?: string }): Promise<void> {
  const ws = wsDir();
  await writeState(storage(), true);
  // A real turn lasts long enough for the extension to observe running=true; wait for it.
  const api = await testApi();
  await waitFor(() => [...api.stores.values()].every((s: any) => s.running));
  try {
    for (const rel of [opts.modify, opts.create]) if (rel) await captureBaseline(ws, rel, process.env);
    if (opts.modify) fs.writeFileSync(path.join(ws, opts.modify), 'changed by claude\n');
    if (opts.create) fs.writeFileSync(path.join(ws, opts.create), 'brand new\n');
  } finally {
    await writeState(storage(), false);
  }
}

const overviewTabs = () =>
  vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputWebview && t.label === 'Claude Review');

const pendingCount = async () => {
  const api = await testApi();
  return [...api.stores.values()].reduce((n: number, s: any) => n + s.files.length, 0);
};

/** The store's pending entry for `rel`. */
const storeFile = async (rel: string): Promise<any> => {
  const api = await testApi();
  return [...api.stores.values()].flatMap((s: any) => s.files).find((f: any) => f.relPath === rel);
};

let api0: any;
/** What the page last reported for `rel` (editor mounted, read-only, pills and the lines they follow). */
const probed = (rel: string): { relPath: string; editor: boolean; readOnly: boolean; pills: string[]; pillLines: number[]; pillHits: (boolean | null)[]; pillRows: number } | undefined =>
  api0?.overview.probe()?.files?.find((f: any) => f.relPath === rel);

/** A Claude turn: baselines for `rels` are captured, then `edit` changes the files. */
async function claudeTurn(rels: string[], edit: (ws: string) => void): Promise<void> {
  const ws = wsDir();
  await writeState(storage(), true);
  const api = await testApi();
  await waitFor(() => [...api.stores.values()].every((s: any) => s.running));
  try {
    for (const rel of rels) await captureBaseline(ws, rel, process.env);
    edit(ws);
  } finally {
    await writeState(storage(), false);
  }
}

async function removeFiles(rels: string[]): Promise<void> {
  for (const rel of rels) await retryTransient(async () => fs.rmSync(path.join(wsDir(), rel), { force: true }));
}

/** JSONC as VS Code theme files use it: comments and trailing commas outside strings. */
function parseJsonc(text: string): any {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** The active color theme's editor.background (from its file, following includes) as the page computes it. */
function themeBackground(): string {
  const id = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme');
  let file: string | undefined;
  for (const ext of vscode.extensions.all) {
    const themes = (ext.packageJSON?.contributes?.themes ?? []) as { id?: string; label?: string; path?: string }[];
    const t = themes.find((x) => (x.id ?? x.label) === id || x.label === id);
    if (t?.path) file = path.join(ext.extensionPath, t.path);
  }
  assert.ok(file, `theme file for ${id}`);
  let bg: string | undefined;
  for (let f: string | undefined = file, depth = 0; f && !bg && depth < 6; depth++) {
    const raw = parseJsonc(fs.readFileSync(f, 'utf8'));
    bg = raw.colors?.['editor.background'];
    f = raw.include ? path.join(path.dirname(f), raw.include) : undefined;
  }
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(bg ?? '');
  assert.ok(m, `editor.background of ${id}: ${bg}`);
  return `rgb(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)})`;
}

suite('review overview tab', () => {
  const w = vscode.window as any;

  async function closeOverview(): Promise<void> {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await waitFor(() => overviewTabs().length === 0);
  }

  setup(async () => {
    api0 = await testApi();
    await vscode.workspace.getConfiguration('claudeReview').update('openOverviewOnStop', undefined, vscode.ConfigurationTarget.Global);
    await closeOverview();
    const baselines = path.join(storage(), 'baselines');
    for (const name of fs.existsSync(baselines) ? fs.readdirSync(baselines) : []) {
      await retryTransient(async () => fs.rmSync(path.join(baselines, name), { force: true }));
    }
    await writeState(storage(), false);
    fs.writeFileSync(path.join(wsDir(), 'a.txt'), 'original\n');
    fs.rmSync(path.join(wsDir(), 'new.txt'), { force: true });
    const api = await testApi();
    for (const s of api.stores.values()) await s.refresh();
    await waitFor(async () => (await pendingCount()) === 0);
    await closeOverview();
  });

  teardown(async () => {
    await vscode.workspace.getConfiguration('claudeReview').update('openOverviewOnStop', undefined, vscode.ConfigurationTarget.Global);
    await closeOverview();
  });

  test('opens on Stop when pending', async () => {
    await simulateClaude({ modify: 'a.txt', create: 'new.txt' });
    await waitFor(() => overviewTabs().length === 1);
    assert.strictEqual(overviewTabs()[0].label, 'Claude Review');
    assert.ok((await testApi()).overview.panel.isOpen);
  });

  test('does not open on Stop when nothing pending', async () => {
    await writeState(storage(), true);
    const api = await testApi();
    await waitFor(() => [...api.stores.values()].every((s: any) => s.running));
    await writeState(storage(), false);
    await new Promise((r) => setTimeout(r, 800));
    assert.strictEqual(overviewTabs().length, 0);
  });

  test('does not open when openOverviewOnStop is false', async () => {
    await vscode.workspace.getConfiguration('claudeReview').update('openOverviewOnStop', false, vscode.ConfigurationTarget.Global);
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(async () => (await pendingCount()) === 1);
    await new Promise((r) => setTimeout(r, 800));
    assert.strictEqual(overviewTabs().length, 0);
  });

  test('does not reopen after user closes it without a new turn', async () => {
    await simulateClaude({ modify: 'a.txt', create: 'new.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await closeOverview();
    const api = await testApi();
    for (const s of api.stores.values()) await s.refresh();
    await new Promise((r) => setTimeout(r, 600));
    assert.strictEqual(overviewTabs().length, 0);
  });

  test('single instance', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(async () => (await pendingCount()) === 1);
    await vscode.commands.executeCommand('claudeReview.openOverview');
    await vscode.commands.executeCommand('claudeReview.openOverview');
    await waitFor(() => overviewTabs().length >= 1);
    assert.strictEqual(overviewTabs().length, 1);
  });

  test('review tab and the diff it opens are tabs in the same group (no split)', async () => {
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(path.join(wsDir(), 'a.txt')), vscode.ViewColumn.One);
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    assert.strictEqual(vscode.window.tabGroups.all.length, 1, 'review tab opens in the existing group');
    const groupsBefore = vscode.window.tabGroups.all.length;
    const overviewGroup = vscode.window.tabGroups.all.find((g) => g.tabs.some((t) => t.label === 'Claude Review'))!;
    (await testApi()).overview.post({ type: 'open', folderKey: folderKey(), relPath: 'a.txt' });
    const diffTab = () =>
      vscode.window.tabGroups.all
        .flatMap((g) => g.tabs.map((t) => ({ g, t })))
        .find(({ t }) => t.input instanceof vscode.TabInputTextDiff && t.input.original.scheme === 'claude-review');
    await waitFor(() => !!diffTab());
    assert.strictEqual(diffTab()!.g.viewColumn, overviewGroup.viewColumn);
    assert.strictEqual(vscode.window.tabGroups.all.length, groupsBefore, 'no extra group created');
  });

  test('page shows the changes; keepHunk / undoHunk messages resolve one change', async () => {
    await simulateClaude({ modify: 'a.txt', create: 'new.txt' });
    await waitFor(() => overviewTabs().length === 1);
    const api = await testApi();
    await waitFor(() => probed('a.txt')?.pills.length === 1 && probed('new.txt')?.pills.length === 1, 15000);
    const a = probed('a.txt')!.pills[0];
    assert.strictEqual(a, (await storeFile('a.txt'))!.hunks[0].id, 'a.txt has a pill for its change');
    api.overview.post({ type: 'keepHunk', folderKey: folderKey(), relPath: 'a.txt', hunkId: a });
    await waitFor(async () => (await pendingCount()) === 1);
    assert.strictEqual(read('a.txt'), 'changed by claude\n');
    const n = probed('new.txt')!.pills[0];
    assert.ok(n, 'new.txt has a pill');
    api.overview.post({ type: 'undoHunk', folderKey: folderKey(), relPath: 'new.txt', hunkId: n });
    await waitFor(async () => (await pendingCount()) === 0);
    assert.ok(!fs.existsSync(path.join(wsDir(), 'new.txt')), 'rejecting every line of an added file removes it');
  });

  test('each pending text file mounts an editor with one pill per hunk', async () => {
    const rels = ['m1.ts', 'm2.ts'];
    for (const rel of rels) fs.writeFileSync(path.join(wsDir(), rel), 'const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nconst e = 5;\nconst f = 6;\nconst g = 7;\nconst h = 8;\nconst i = 9;\n');
    try {
      await claudeTurn(rels, (ws) => {
        for (const rel of rels) {
          const p = path.join(ws, rel);
          fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('const a = 1;', 'const a = 10;').replace('const i = 9;', 'const i = 90;'));
        }
      });
      await waitFor(() => overviewTabs().length === 1);
      for (const rel of rels) {
        const ids = (await storeFile(rel))!.hunks.map((h: any) => h.id);
        assert.strictEqual(ids.length, 2);
        await waitFor(() => probed(rel)?.editor === true && JSON.stringify(probed(rel)!.pills) === JSON.stringify(ids), 15000);
      }
    } finally {
      await removeFiles(rels);
    }
  });

  test("pills sit after each change's last line", async () => {
    const rel = 'align.txt';
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}\n`);
    fs.writeFileSync(path.join(wsDir(), rel), lines.join(''));
    try {
      await claudeTurn([rel], (ws) => {
        const cur = [...lines];
        cur[24] = 'line 25 edited\n'; // two adjacent edits (25 and 27, one unchanged line between)
        cur[26] = 'line 27 edited\n';
        cur.splice(17, 1); // pure deletion of line 18
        cur.splice(10, 0, 'inserted a\n', 'inserted b\n'); // pure insertion after line 10
        cur[2] = 'line 3 edited\n'; // one-line edit
        fs.writeFileSync(path.join(ws, rel), cur.join(''));
      });
      await waitFor(() => overviewTabs().length === 1);
      const hunks = (await storeFile(rel))!.hunks;
      assert.ok(hunks.length >= 4, `store hunks: ${hunks.length}`);
      assert.ok(hunks.some((h: any) => h.curLines.length === 0), 'one change is a pure deletion');
      await waitFor(() => probed(rel)?.pills.length === hunks.length, 15000);
      const p = probed(rel)!;
      assert.deepStrictEqual(p.pills, hunks.map((h: any) => h.id));
      assert.deepStrictEqual(p.pillLines, hunks.map((h: any) => h.curStart + h.curLines.length));
    } finally {
      await removeFiles([rel]);
    }
  });

  test('the mouse reaches the pill buttons (nothing of the editor covers them)', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true && probed('a.txt')!.pillHits.some((h) => h !== null), 15000);
    assert.deepStrictEqual(probed('a.txt')!.pillHits.filter((h) => h !== null), probed('a.txt')!.pillHits.filter((h) => h !== null).map(() => true));
  });

  test('keeping a change removes its pill row (no leftover rows to click)', async () => {
    // Two files: the other file's editor mounts after this one, as on a real page with many files.
    const rel = '0two.txt';
    const other = '1other.txt';
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}\n`);
    fs.writeFileSync(path.join(wsDir(), rel), lines.join(''));
    fs.writeFileSync(path.join(wsDir(), other), 'x\ny\n');
    try {
      await claudeTurn([rel, other], (ws) => {
        const cur = [...lines];
        cur[2] = 'line 3 edited\n';
        cur[25] = 'line 26 edited\n';
        fs.writeFileSync(path.join(ws, rel), cur.join(''));
        fs.writeFileSync(path.join(ws, other), 'x\nY\n');
      });
      await waitFor(() => overviewTabs().length === 1);
      await waitFor(() => probed(rel)?.editor === true && probed(rel)!.pills.length === 2 && probed(rel)!.readOnly === false, 15000);
      await waitFor(() => probed(other)?.editor === true, 15000);
      assert.strictEqual(probed(rel)!.pillRows, 2);
      api0.overview.post({ type: 'drive', folderKey: folderKey(), relPath: rel, action: 'key', command: 'keep' });
      await waitFor(async () => (await storeFile(rel))?.hunks.length === 1);
      await waitFor(() => probed(rel)?.pills.length === 1);
      await new Promise((r) => setTimeout(r, 300));
      assert.strictEqual(probed(rel)!.pillRows, 1, 'the kept change left no pill row behind');
      assert.deepStrictEqual(probed(rel)!.pills, (await storeFile(rel))!.hunks.map((h: any) => h.id));
    } finally {
      await removeFiles([rel, other]);
    }
  });

  test('added file is one green change with one pill', async () => {
    await simulateClaude({ create: 'new.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('new.txt')?.editor === true, 15000);
    assert.strictEqual(probed('new.txt')!.pills.length, 1);
    assert.deepStrictEqual(probed('new.txt')!.pills, (await storeFile('new.txt'))!.hunks.map((h: any) => h.id));
  });

  test('binary file shows no editor', async () => {
    const rel = 'blob.bin';
    try {
      await claudeTurn([rel], (ws) => fs.writeFileSync(path.join(ws, rel), Buffer.from([0, 1, 2, 0, 255, 0])));
      await waitFor(() => overviewTabs().length === 1);
      await waitFor(() => probed(rel) !== undefined, 15000);
      assert.strictEqual(probed(rel)!.editor, false);
      assert.deepStrictEqual(probed(rel)!.pills, []);
    } finally {
      await removeFiles([rel]);
    }
  });

  test('Keep File on a binary file goes to the next stop below it, even another binary file', async () => {
    const rels = ['b1.bin', 'b2.bin', 'c.txt'];
    const stopOf = () => JSON.parse(api0.overview.probe()?.stop || '[]') as string[];
    try {
      await claudeTurn(rels, (ws) => {
        fs.writeFileSync(path.join(ws, 'b1.bin'), Buffer.from([0, 1, 2, 0, 255, 0]));
        fs.writeFileSync(path.join(ws, 'b2.bin'), Buffer.from([0, 9, 8, 0, 255, 0]));
        fs.writeFileSync(path.join(ws, 'c.txt'), 'new\n');
      });
      await waitFor(() => overviewTabs().length === 1);
      await waitFor(() => probed('b1.bin') !== undefined && probed('b2.bin') !== undefined && probed('c.txt') !== undefined, 15000);
      api0.overview.post({ type: 'drive', folderKey: folderKey(), relPath: 'b1.bin', action: 'click', button: 'accept' });
      await waitFor(() => probed('b1.bin') === undefined && stopOf()[1] !== undefined);
      assert.deepStrictEqual(stopOf().slice(1), ['b2.bin', ''], 'the next binary file below is the next stop');
      api0.overview.post({ type: 'drive', folderKey: folderKey(), relPath: 'b2.bin', action: 'click', button: 'accept' });
      await waitFor(() => probed('b2.bin') === undefined && stopOf()[1] !== 'b2.bin');
      assert.strictEqual(stopOf()[1], 'c.txt', 'then the change in the next text file');
      assert.strictEqual(JSON.parse(api0.overview.probe().current)[1], 'c.txt');
    } finally {
      await removeFiles(rels);
    }
  });

  test('deleted file is read-only', async () => {
    const rel = 'gone.txt';
    fs.writeFileSync(path.join(wsDir(), rel), 'one\ntwo\n');
    try {
      await claudeTurn([rel], (ws) => fs.rmSync(path.join(ws, rel)));
      await waitFor(() => overviewTabs().length === 1);
      await waitFor(() => probed(rel)?.editor === true, 15000);
      assert.strictEqual(probed(rel)!.readOnly, true);
      assert.strictEqual(probed(rel)!.pills.length, 1);
    } finally {
      await removeFiles([rel]);
    }
  });

  test('theme colors and icons apply', async () => {
    const rel = 'hl.ts';
    fs.writeFileSync(path.join(wsDir(), rel), 'const a = 1;\nexport function f(x: number): string {\n  return String(x);\n}\n');
    try {
      await claudeTurn([rel], (ws) => fs.writeFileSync(path.join(ws, rel), fs.readFileSync(path.join(ws, rel), 'utf8').replace('const a = 1;', 'const a = 2;')));
      await waitFor(() => overviewTabs().length === 1);
      const api = await testApi();
      await waitFor(() => probed(rel)?.editor === true && api.overview.probe()?.colored === true, 15000);
      const p = api.overview.probe();
      assert.strictEqual(p.background, themeBackground());
      assert.strictEqual(p.codicon, true);
    } finally {
      await removeFiles([rel]);
    }
  });

  test('large file mounts and is colored', async () => {
    const rel = 'big.ts';
    const lines = Array.from({ length: 6000 }, (_, i) => `export const value${i}: number = ${i} * 2; // padding padding\n`);
    const text = lines.join('');
    assert.ok(text.length >= 240_000, `size ${text.length}`);
    fs.writeFileSync(path.join(wsDir(), rel), text);
    try {
      await claudeTurn([rel], (ws) => {
        const cur = [...lines];
        cur[3000] = 'export const changed: string = "by claude";\n';
        fs.writeFileSync(path.join(ws, rel), cur.join(''));
      });
      await waitFor(() => overviewTabs().length === 1);
      const api = await testApi();
      await waitFor(() => probed(rel)?.editor === true && api.overview.probe()?.colored === true, 15000);
    } finally {
      await removeFiles([rel]);
    }
  });

  test('a reloaded page is brought up to date', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    const api = await testApi();
    await waitFor(() => probed('a.txt')?.editor === true, 15000);
    const webview = (api.overview.panel as any).panel.webview;
    const posted: any[] = [];
    const orig = webview.postMessage;
    webview.postMessage = async (m: unknown) => (posted.push(m), true);
    const hasText = (m: any, t: string) => m.files.some((f: any) => f.text === t);
    try {
      fs.writeFileSync(path.join(wsDir(), 'a.txt'), 'changed again\n');
      for (const s of api.stores.values()) await s.refresh();
      await waitFor(() => posted.some((m) => m.type === 'update' && hasText(m, 'changed again\n')));
      posted.length = 0;
      api.overview.post({ type: 'ready' });
      await waitFor(() => posted.length === 1);
      assert.strictEqual(posted[0].type, 'init');
      assert.ok(hasText(posted[0], 'changed again\n'), 'the reloaded page gets the current changes');
    } finally {
      webview.postMessage = orig;
    }
  });

  /** Type `text` at the start of 1-based `line` of `rel` in the page's editor, as the user would. */
  const drive = (rel: string, line: number, text: string) =>
    api0.overview.post({ type: 'drive', folderKey: folderKey(), relPath: rel, action: 'type', line, text });

  test('typing reaches the file', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true, 15000);
    drive('a.txt', 1, '// hi\n');
    await waitFor(() => read('a.txt').startsWith('// hi\n'));
    await waitFor(async () => !!(await storeFile('a.txt'))?.hunks.some((h: any) => h.curLines.some((l: string) => l.startsWith('// hi'))));
  });

  test('keep through the page after typing uses the new hunks', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true, 15000);
    drive('a.txt', 1, '// hi\n');
    await waitFor(async () => {
      const f = await storeFile('a.txt');
      const p = probed('a.txt');
      return !!f && !!p && f.hunks.some((h: any) => h.curLines.some((l: string) => l.startsWith('// hi'))) && JSON.stringify(p.pills) === JSON.stringify(f.hunks.map((h: any) => h.id));
    }, 15000);
    api0.overview.post({ type: 'keepHunk', folderKey: folderKey(), relPath: 'a.txt', hunkId: probed('a.txt')!.pills[0] });
    await waitFor(async () => (await pendingCount()) === 0);
    assert.strictEqual(read('a.txt'), '// hi\nchanged by claude\n');
    assert.strictEqual(await storeFile('a.txt'), undefined, 'the baseline caught up: a.txt is no longer pending');
  });

  /** Press the review shortcut for `command` inside `rel`'s editor, as the user would with focus there. */
  const pressKey = (rel: string, command: 'keep' | 'undo' | 'next' | 'prev') =>
    api0.overview.post({ type: 'drive', folderKey: folderKey(), relPath: rel, action: 'key', command });

  test('next wraps from the last change to the first', async () => {
    await simulateClaude({ modify: 'a.txt', create: 'new.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true && probed('new.txt')?.editor === true && !!api0.overview.probe()?.current, 15000);
    const n = (await storeFile('a.txt'))!.hunks.length + (await storeFile('new.txt'))!.hunks.length;
    assert.ok(n >= 2, 'at least two changes');
    const first = api0.overview.probe().current;
    for (let i = 1; i < n; i++) pressKey('a.txt', 'next');
    // At N/N: the last change, not the first.
    await waitFor(() => !!api0.overview.probe()?.current && api0.overview.probe().current !== first);
    pressKey('a.txt', 'next');
    await waitFor(() => api0.overview.probe()?.current === first);
    pressKey('a.txt', 'prev');
    await waitFor(() => api0.overview.probe()?.current !== first);
  });

  test('keep key in an editor keeps the current change', async () => {
    await simulateClaude({ modify: 'a.txt', create: 'new.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true && probed('new.txt')?.editor === true && !!api0.overview.probe()?.current, 15000);
    const hunks = async () => ((await storeFile('a.txt'))?.hunks.length ?? 0) + ((await storeFile('new.txt'))?.hunks.length ?? 0);
    const before = await hunks();
    pressKey('a.txt', 'keep');
    await waitFor(async () => (await hunks()) === before - 1);
    assert.strictEqual(read('a.txt'), 'changed by claude\n', 'the current (first) change was kept');
  });

  test('typing survives a refresh of another file', async () => {
    await simulateClaude({ modify: 'a.txt', create: 'new.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true && probed('new.txt')?.pills.length === 1, 15000);
    const n = probed('new.txt')!.pills[0];
    drive('a.txt', 1, '// hi\n');
    api0.overview.post({ type: 'keepHunk', folderKey: folderKey(), relPath: 'new.txt', hunkId: n });
    await waitFor(async () => (await storeFile('new.txt')) === undefined);
    await waitFor(() => read('a.txt').startsWith('// hi\n'));
    await new Promise((r) => setTimeout(r, 800));
    assert.strictEqual(read('a.txt'), '// hi\nchanged by claude\n');
  });

  test('Undo File right after typing: the typing is sent first and does not come back', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true && probed('a.txt')?.readOnly === false, 15000);
    // In the same tick: type, then click Undo File before the typing pause has sent it.
    drive('a.txt', 1, '// hi\n');
    api0.overview.post({ type: 'drive', folderKey: folderKey(), relPath: 'a.txt', action: 'click', button: 'reject' });
    await waitFor(async () => (await pendingCount()) === 0);
    await new Promise((r) => setTimeout(r, 800));
    assert.strictEqual(read('a.txt'), 'original\n', 'the file is back to its baseline');
    assert.strictEqual(await pendingCount(), 0, 'the typing did not bring the file back under review');
  });

  test('typing in a CRLF file keeps CRLF', async () => {
    const rel = 'crlf.txt';
    fs.writeFileSync(path.join(wsDir(), rel), 'one\r\ntwo\r\nthree\r\n');
    try {
      await claudeTurn([rel], (ws) => fs.writeFileSync(path.join(ws, rel), 'one\r\nTWO\r\nthree\r\n'));
      await waitFor(() => overviewTabs().length === 1);
      await waitFor(() => probed(rel)?.editor === true, 15000);
      drive(rel, 2, '// hi\n');
      await waitFor(() => read(rel).includes('// hi'));
      const bytes = read(rel);
      assert.strictEqual(bytes, 'one\r\n// hi\r\nTWO\r\nthree\r\n');
      assert.ok(!/(^|[^\r])\n/.test(bytes), 'no bare \\n');
      await waitFor(async () => (await storeFile(rel))?.hunks.some((h: any) => h.curLines.length === 2));
      assert.strictEqual((await storeFile(rel))!.hunks.length, 1);
    } finally {
      await removeFiles([rel]);
    }
  });

  test('editors are read-only while Claude runs', async () => {
    await simulateClaude({ modify: 'a.txt', create: 'new.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true && probed('new.txt')?.editor === true, 15000);
    const all = (ro: boolean) => ['a.txt', 'new.txt'].every((rel) => probed(rel)?.readOnly === ro);
    await waitFor(() => all(false));
    await writeState(storage(), true);
    try {
      await waitFor(() => all(true));
    } finally {
      await writeState(storage(), false);
    }
    await waitFor(() => all(false));
  });

  test('theme change rebuilds the page and keeps the current change', async () => {
    const cfg = () => vscode.workspace.getConfiguration('workbench');
    const before = cfg().inspect<string>('colorTheme')?.globalValue;
    await simulateClaude({ modify: 'a.txt', create: 'new.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true && probed('new.txt')?.editor === true && !!api0.overview.probe()?.background, 15000);
    const first = api0.overview.probe().current;
    api0.overview.post({ type: 'next' });
    await waitFor(() => !!api0.overview.probe()?.current && api0.overview.probe().current !== first);
    const second = api0.overview.probe().current;
    const bg = api0.overview.probe().background;
    const light = 'Default Light Modern';
    try {
      await cfg().update('colorTheme', cfg().get('colorTheme') === light ? 'Default Dark Modern' : light, vscode.ConfigurationTarget.Global);
      await waitFor(() => api0.overview.probe()?.background && api0.overview.probe().background !== bg, 15000);
      await waitFor(() => api0.overview.probe()?.current === second, 5000);
    } finally {
      await cfg().update('colorTheme', before, vscode.ConfigurationTarget.Global);
    }
  });

  test('no format-on-save while typing', async () => {
    const rel = 'fmt.json';
    fs.writeFileSync(path.join(wsDir(), rel), '{\n  "a": 1\n}\n');
    const editorCfg = () => vscode.workspace.getConfiguration('editor');
    await editorCfg().update('formatOnSave', true, vscode.ConfigurationTarget.Workspace);
    try {
      await claudeTurn([rel], (ws) => fs.writeFileSync(path.join(ws, rel), '{\n  "a": 2\n}\n'));
      await waitFor(() => overviewTabs().length === 1);
      await waitFor(() => probed(rel)?.editor === true, 15000);
      drive(rel, 2, '      "zz":    3,\n');
      const want = '{\n      "zz":    3,\n  "a": 2\n}\n';
      await waitFor(() => read(rel) === want);
      await new Promise((r) => setTimeout(r, 800));
      assert.strictEqual(read(rel), want);
    } finally {
      await editorCfg().update('formatOnSave', undefined, vscode.ConfigurationTarget.Workspace);
      await removeFiles([rel]);
    }
  });

  test('save in the page runs format-on-save', async () => {
    const rel = 'fmt2.json';
    fs.writeFileSync(path.join(wsDir(), rel), '{\n  "a": 1\n}\n');
    const editorCfg = () => vscode.workspace.getConfiguration('editor');
    await editorCfg().update('formatOnSave', true, vscode.ConfigurationTarget.Workspace);
    try {
      await claudeTurn([rel], (ws) => fs.writeFileSync(path.join(ws, rel), '{\n  "a": 2\n}\n'));
      await waitFor(() => overviewTabs().length === 1);
      await waitFor(() => probed(rel)?.editor === true, 15000);
      drive(rel, 2, '      "zz":    3,\n');
      await waitFor(() => read(rel) === '{\n      "zz":    3,\n  "a": 2\n}\n');
      api0.overview.post({ type: 'save', folderKey: folderKey(), relPath: rel });
      await waitFor(() => /^\{\r?\n {2}"zz": 3,\r?\n {2}"a": 2\r?\n\}\r?\n?$/.test(read(rel)), 15000);
    } finally {
      await editorCfg().update('formatOnSave', undefined, vscode.ConfigurationTarget.Workspace);
      await removeFiles([rel]);
    }
  });

  test('typing just before a page rebuild is not lost', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true, 15000);
    const panel = api0.overview.panel as any;
    // What the file holds when the page is replaced: the new page's init is built from it.
    const atLoad: string[] = [];
    panel.loadPage = function (this: any, ...args: unknown[]) {
      atLoad.push(read('a.txt'));
      return Object.getPrototypeOf(this).loadPage.apply(this, args);
    };
    try {
      // In the same tick: type, then the rebuild a theme change or a new grammar starts.
      drive('a.txt', 1, '// hi\n');
      void panel.reloadPage(panel.panel);
      await waitFor(() => atLoad.length === 1, 5000);
    } finally {
      delete panel.loadPage;
    }
    assert.strictEqual(atLoad[0], '// hi\nchanged by claude\n', 'the typing is written before the page is replaced');
    await waitFor(() => probed('a.txt')?.editor === true, 15000);
    await new Promise((r) => setTimeout(r, 500));
    assert.strictEqual(read('a.txt'), '// hi\nchanged by claude\n');
  });

  test('after a flush the editors are read-only: a later keystroke is not taken', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true && probed('a.txt')?.readOnly === false, 15000);
    const panel = api0.overview.panel as any;
    // The flush a rebuild starts with, without the rebuild that follows it.
    void panel.panel.webview.postMessage({ type: 'flush' });
    await waitFor(() => probed('a.txt')?.readOnly === true);
    drive('a.txt', 1, '// late\n');
    await new Promise((r) => setTimeout(r, 800));
    assert.strictEqual(read('a.txt'), 'changed by claude\n');
  });

  test('after a flush the review keys do nothing: Keep in an editor does not reach the extension', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true && probed('a.txt')?.readOnly === false && !!api0.overview.probe()?.current, 15000);
    const panel = api0.overview.panel as any;
    void panel.panel.webview.postMessage({ type: 'flush' });
    await waitFor(() => probed('a.txt')?.readOnly === true);
    const before = (await storeFile('a.txt'))!.hunks.length;
    pressKey('a.txt', 'keep');
    await new Promise((r) => setTimeout(r, 800));
    assert.strictEqual((await storeFile('a.txt'))?.hunks.length, before, 'the change is still pending');
  });

  test('typing just before a theme change is not lost', async () => {
    const cfg = () => vscode.workspace.getConfiguration('workbench');
    const before = cfg().inspect<string>('colorTheme')?.globalValue;
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true && !!api0.overview.probe()?.background, 15000);
    const bg = api0.overview.probe().background;
    const light = 'Default Light Modern';
    try {
      drive('a.txt', 1, '// hi\n');
      await cfg().update('colorTheme', cfg().get('colorTheme') === light ? 'Default Dark Modern' : light, vscode.ConfigurationTarget.Global);
      await waitFor(() => api0.overview.probe()?.background && api0.overview.probe().background !== bg && probed('a.txt')?.editor === true, 15000);
      await waitFor(() => read('a.txt') === '// hi\nchanged by claude\n');
      await new Promise((r) => setTimeout(r, 500));
      assert.strictEqual(read('a.txt'), '// hi\nchanged by claude\n');
    } finally {
      await cfg().update('colorTheme', before, vscode.ConfigurationTarget.Global);
    }
  });

  test('a failed write of typing warns the user', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await waitFor(() => probed('a.txt')?.editor === true, 15000);
    const store: any = [...api0.stores.values()][0];
    const origWrite = store.writeText;
    const origWarn = w.showWarningMessage;
    const warnings: string[] = [];
    store.writeText = async () => {
      throw new Error('disk full');
    };
    w.showWarningMessage = async (m: string) => {
      warnings.push(m);
      return undefined;
    };
    try {
      drive('a.txt', 1, '// hi\n');
      await waitFor(() => warnings.length === 1);
    } finally {
      store.writeText = origWrite;
      w.showWarningMessage = origWarn;
    }
    assert.ok(warnings[0].includes('a.txt') && warnings[0].includes('disk full'), warnings[0]);
  });

  test('hunk messages with missing fields are ignored', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    const api = await testApi();
    api.overview.post({ type: 'keepHunk', folderKey: folderKey(), relPath: 'a.txt' });
    api.overview.post({ type: 'undoHunk', folderKey: folderKey(), hunkId: 'x' });
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(await pendingCount(), 1);
  });

  test('accept message accepts the file', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    (await testApi()).overview.post({ type: 'accept', folderKey: folderKey(), relPath: 'a.txt' });
    await waitFor(async () => (await pendingCount()) === 0);
    assert.strictEqual(read('a.txt'), 'changed by claude\n');
  });

  test('reject on added file asks to confirm', async () => {
    await simulateClaude({ create: 'new.txt' });
    await waitFor(() => overviewTabs().length === 1);
    const orig = w.showWarningMessage;
    const prompts: string[] = [];
    w.showWarningMessage = async (m: string) => {
      prompts.push(m);
      return undefined;
    };
    try {
      (await testApi()).overview.post({ type: 'reject', folderKey: folderKey(), relPath: 'new.txt' });
      await waitFor(() => prompts.length === 1);
    } finally {
      w.showWarningMessage = orig;
    }
    assert.ok(prompts[0].includes('will be deleted'));
    assert.ok(fs.existsSync(path.join(wsDir(), 'new.txt')));
  });

  test('accept targets the folder named by folderKey', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    const origInfo = w.showInformationMessage;
    w.showInformationMessage = async () => undefined;
    try {
      (await testApi()).overview.post({ type: 'accept', folderKey: 'file:///no/such/folder', relPath: 'a.txt' });
      await new Promise((r) => setTimeout(r, 500));
      assert.strictEqual(await pendingCount(), 1);
    } finally {
      w.showInformationMessage = origInfo;
    }
    (await testApi()).overview.post({ type: 'accept', folderKey: folderKey(), relPath: 'a.txt' });
    await waitFor(async () => (await pendingCount()) === 0);
  });

  test('Keep File on the page keeps the file without opening any editor', async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await simulateClaude({ modify: 'a.txt', create: 'new.txt' });
    await waitFor(async () => overviewTabs().length === 1 && (await pendingCount()) === 2);
    await waitFor(() => vscode.window.visibleTextEditors.length === 0);
    (await testApi()).overview.post({ type: 'accept', folderKey: folderKey(), relPath: 'a.txt' });
    await waitFor(async () => (await pendingCount()) === 1);
    await new Promise((r) => setTimeout(r, 500)); // the old jump-to-next opened new.txt here
    assert.deepStrictEqual(vscode.window.visibleTextEditors.map((e) => e.document.uri.fsPath), []);
    assert.strictEqual(overviewTabs().length, 1);
  });

  test('Keep File after Open in Editor: the diff tab closes, the plain file is not opened', async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await simulateClaude({ modify: 'a.txt', create: 'new.txt' });
    await waitFor(async () => overviewTabs().length === 1 && (await pendingCount()) === 2);
    const api = await testApi();
    const aPath = path.join(wsDir(), 'a.txt');
    const isA = (t: vscode.Tab) => t.input instanceof vscode.TabInputTextDiff && t.input.modified.fsPath === aPath;
    const allTabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs);
    api.overview.post({ type: 'open', folderKey: folderKey(), relPath: 'a.txt' });
    await waitFor(() => allTabs().some(isA));
    await vscode.commands.executeCommand('claudeReview.openOverview'); // back to the page; a.txt's diff stays the group's last text tab
    await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.label === 'Claude Review');
    api.overview.post({ type: 'accept', folderKey: folderKey(), relPath: 'a.txt' });
    await waitFor(async () => (await pendingCount()) === 1);
    await waitFor(() => !allTabs().some(isA)); // its review diff is closed
    await new Promise((r) => setTimeout(r, 500));
    const opened = allTabs().filter((t) => t.input instanceof vscode.TabInputText && t.input.uri.fsPath === aPath);
    assert.strictEqual(opened.length, 0, 'a.txt must not be reopened as a plain editor');
    assert.strictEqual(vscode.window.tabGroups.activeTabGroup.activeTab?.label, 'Claude Review');
  });

  test('buttons do nothing while running', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await writeState(storage(), true);
    const api = await testApi();
    await waitFor(() => [...api.stores.values()].every((s: any) => s.running));
    const origErr = w.showErrorMessage;
    const errors: string[] = [];
    w.showErrorMessage = async (m: string) => {
      errors.push(m);
      return undefined;
    };
    try {
      api.overview.post({ type: 'accept', folderKey: folderKey(), relPath: 'a.txt' });
      await waitFor(() => errors.length === 1);
    } finally {
      w.showErrorMessage = origErr;
      await writeState(storage(), false);
    }
    assert.strictEqual(await pendingCount(), 1);
    assert.strictEqual(read('a.txt'), 'changed by claude\n');
  });

  test('closes after last file resolved', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    await vscode.commands.executeCommand('claudeReview.acceptAll');
    await waitFor(() => overviewTabs().length === 0, 6000);
    assert.ok(!(await testApi()).overview.panel.isOpen);
  });

  test('dispose during pending refresh throws nothing', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    const api = await testApi();
    for (const s of api.stores.values()) void s.refresh();
    await closeOverview();
    for (const s of api.stores.values()) await s.refresh();
    assert.ok(!api.overview.panel.isOpen);
  });

  test('messages with prototype-ish types are ignored', async () => {
    await simulateClaude({ modify: 'a.txt' });
    await waitFor(() => overviewTabs().length === 1);
    const orig = vscode.commands.executeCommand;
    let calls = 0;
    (vscode.commands as any).executeCommand = (...a: unknown[]) => {
      if (String(a[0]).startsWith('claudeReview.')) calls++;
      return (orig as any)(...a);
    };
    const rejections: unknown[] = [];
    const onRej = (e: unknown) => rejections.push(e);
    process.on('unhandledRejection', onRej);
    try {
      const { overview } = await testApi();
      for (const type of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
        overview.post({ type, folderKey: folderKey(), relPath: 'a.txt' });
      }
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      process.off('unhandledRejection', onRej);
      (vscode.commands as any).executeCommand = orig;
    }
    assert.strictEqual(calls, 0);
    assert.deepStrictEqual(rejections, []);
    assert.strictEqual(await pendingCount(), 1);
  });

  test('auto-open keeps focus where it was; the command takes focus', async () => {
    // The API cannot tell which of two editors in one group has keyboard focus, so assert the
    // preserveFocus option the panel is created with (visible tab, focus left alone).
    const doc = await vscode.workspace.openTextDocument(path.join(wsDir(), 'a.txt'));
    await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
    const w2 = vscode.window as any;
    const orig = w2.createWebviewPanel;
    const seen: boolean[] = [];
    w2.createWebviewPanel = (type: string, title: string, show: any, opts: any) => {
      seen.push(!!show.preserveFocus);
      return orig.call(vscode.window, type, title, show, opts);
    };
    try {
      await simulateClaude({ modify: 'a.txt' });
      await waitFor(() => overviewTabs().length === 1);
      assert.deepStrictEqual(seen, [true]);
      assert.strictEqual(vscode.window.tabGroups.all.length, 1, 'same group, no split');
      await closeOverview();
      await vscode.commands.executeCommand('claudeReview.openOverview');
      await waitFor(() => overviewTabs().length === 1);
      assert.deepStrictEqual(seen, [true, false]);
    } finally {
      w2.createWebviewPanel = orig;
    }
  });
});
