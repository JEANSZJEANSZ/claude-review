# Claude Review Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A VS Code/Cursor extension that gives Claude Code a Cursor-style batch review panel: every file Claude changed, line-level highlights, Accept/Reject per hunk, per file, and for all.

**Architecture:** A Node hook script registered in Claude Code's `.claude/settings.local.json` saves each file's original content (the *baseline*) to `~/.claude-review/<projectId>/` just before Claude's first edit to it. The extension watches that folder, diffs baseline vs current content into hunks, and renders a review tree, file decorations, and an in-editor hunk view. Accept moves the baseline toward current; Reject moves the file back toward the baseline.

**Tech Stack:** TypeScript 5, esbuild, `diff` (jsdiff) npm package, vitest (unit), `@vscode/test-cli` + `@vscode/test-electron` + mocha (integration), `@vscode/vsce` (packaging). Node ≥ 18. VS Code engine `^1.90.0`.

**Spec:** `docs/superpowers/specs/2026-12-08-claude-review-panel-design.md`

## Global Constraints

- Never write anything inside the user's workspace except `.claude/settings.local.json` (hook entries only).
- Storage root: `~/.claude-review/` (override with env `CLAUDE_REVIEW_HOME`, used by tests).
- Hook script must always exit code 0, print nothing to stdout, and never block Claude. Errors go to `<storageDir>/hook.log`.
- Tracked tools: `Write`, `Edit`, `MultiEdit`, `NotebookEdit`. `Bash` only in optional Task 15.
- Project root comes from env `CLAUDE_PROJECT_DIR`, not `cwd`.
- Conflict rule: Claude wins. Diff is always baseline vs current content. No merge logic.
- Pending changes accumulate across prompts until reviewed.
- Accept/Reject actions are disabled while `state.json.running === true`.
- Reject writes through `WorkspaceEdit` (open docs) so Ctrl+Z works; byte-exact EOL and final-newline preservation.
- Non-UTF-8 and binary files: file-level Accept/Reject only, no hunks.
- Colors come from theme keys (`diffEditor.insertedLineBackground`, `diffEditor.removedLineBackground`, `gitDecoration.addedResourceForeground`, `gitDecoration.modifiedResourceForeground`, `gitDecoration.deletedResourceForeground`).
- Hook marker: every hook command we write contains the literal argument `--claude-review`. That marker is how we find and remove our entries.

## Review Focus

1. **Line-ending fidelity** — CRLF files, mixed CRLF/LF, and files without a final newline must round-trip byte-exact through Accept and Reject. Tests: Task 6, Task 8.
2. **Path identity on Windows** — `C:\Repo\a.ts`, `c:/repo/A.ts`, and paths with spaces must map to one baseline; paths outside the project are ignored. Tests: Task 2, Task 3.
3. **Stale hunks** — the file changes (user typing, Claude writing) between rendering and clicking Reject; the click must refuse, not corrupt. Tests: Task 8, Task 9.
4. **Existing user hooks / bad settings JSON** — Enable must keep unrelated hooks; malformed JSON must abort with an error and leave the file untouched. Tests: Task 5.
5. **Dirty editor buffer** — Reject on a file with unsaved edits must operate on the buffer text, not stale disk text. Test: Task 12.

---

## File Structure

```
package.json                 extension manifest, scripts, contributes
tsconfig.json
esbuild.mjs                  bundles dist/extension.js and dist/hook.js
vitest.config.ts
.vscode-test.mjs             integration test config
.vscodeignore
README.md
src/
  shared/
    paths.ts                 storage root, projectId, fileId, relPath normalization
    types.ts                 BaselineRecord, ReviewState, Hunk, PendingFile
  hook/
    capture.ts               captureBaseline(): exclusive-create baseline file
    state.ts                 writeState()/readState() for state.json
    hook.ts                  entrypoint: parse argv+stdin, dispatch, never throw
  install/
    settings.ts              mergeHooks()/removeHooks() pure JSON transforms
    installer.ts             Enable/Disable commands: read, preview, write settings file
  core/
    text.ts                  decodeContent(), splitLinesKeepEnds()
    diff.ts                  computeHunks()
    apply.ts                 applyAccept()/applyReject(), StaleHunkError
  store/
    io.ts                    CurrentFileIO interface + nodeFileIO
    store.ts                 ReviewStore: load baselines, pending files, all accept/reject ops
  ui/
    baselineProvider.ts      TextDocumentContentProvider for scheme `claude-review`
    tree.ts                  ReviewTreeProvider
    fileDecorations.ts       FileDecorationProvider (A / M / D badges)
    statusBar.ts             status bar item
    hunkView.ts              in-editor highlights (option chosen in Task 11)
    codeLens.ts              Accept | Reject lenses per hunk
    vscodeIO.ts              CurrentFileIO backed by WorkspaceEdit / open documents
    lifecycle.ts             running context key, Stop notification
    commands.ts              registers every claudeReview.* command
  extension.ts               activate(): wires store, watcher, UI
test/
  unit/*.test.ts             vitest
  integration/*.test.ts      mocha inside VS Code
  fixtures/                  sample files (crlf.txt, nofinalnl.txt, binary.bin)
```

Command IDs (used across tasks): `claudeReview.enable`, `claudeReview.disable`, `claudeReview.acceptAll`, `claudeReview.rejectAll`, `claudeReview.acceptFile`, `claudeReview.rejectFile`, `claudeReview.acceptHunk`, `claudeReview.rejectHunk`, `claudeReview.nextHunk`, `claudeReview.prevHunk`, `claudeReview.openFile`, `claudeReview.reveal`.

Context keys: `claudeReview.running` (bool), `claudeReview.hasPending` (bool), `claudeReview.fileHasHunks` (bool, active editor).

---

# Milestone M0 — Scaffold

### Task 1: Extension skeleton, build, test runners

**Files:**
- Create: `package.json`, `tsconfig.json`, `esbuild.mjs`, `vitest.config.ts`, `.vscode-test.mjs`, `.vscodeignore`, `.gitignore`, `src/extension.ts`, `test/unit/smoke.test.ts`, `test/integration/activate.test.ts`

**Interfaces:**
- Produces: `npm run build` → `dist/extension.js`, `dist/hook.js`; `npm test` (vitest); `npm run test:int` (VS Code integration). Extension id `local.claude-review`, display name `Claude Review`.

- [ ] **Step 1:** `git init` in the project root. Add `.gitignore` with `node_modules/`, `dist/`, `out/`, `.vscode-test/`, `*.vsix`.
- [ ] **Step 2:** Write `package.json`: `"engines": {"vscode": "^1.90.0"}`, `"main": "./dist/extension.js"`, `"activationEvents": ["onStartupFinished"]`, scripts `build` = `node esbuild.mjs`, `watch` = `node esbuild.mjs --watch`, `test` = `vitest run`, `test:int` = `npm run build && vscode-test`, `package` = `vsce package`. Dev deps: `typescript`, `esbuild`, `vitest`, `@types/vscode@1.90.0`, `@types/node@18`, `@types/mocha`, `@vscode/test-cli`, `@vscode/test-electron`, `@vscode/vsce`. Dep: `diff`, `@types/diff`.
- [ ] **Step 3:** `esbuild.mjs` builds two entry points: `src/extension.ts` → `dist/extension.js` (platform node, format cjs, external `vscode`) and `src/hook/hook.ts` → `dist/hook.js` (platform node, cjs, no externals, so the hook runs without `node_modules`).
- [ ] **Step 4: Write failing tests**

```ts
// test/unit/smoke.test.ts
import { expect, test } from 'vitest';
test('vitest runs', () => { expect(1 + 1).toBe(2); });

// test/integration/activate.test.ts
import * as assert from 'assert';
import * as vscode from 'vscode';
suite('activation', () => {
  test('extension activates', async () => {
    const ext = vscode.extensions.getExtension('local.claude-review')!;
    await ext.activate();
    assert.strictEqual(ext.isActive, true);
  });
});
```

- [ ] **Step 5:** Run `npm install`, then `npm test` → PASS; `npm run test:int` → FAIL (no `activate` export yet).
- [ ] **Step 6:** Implement `export function activate(ctx: vscode.ExtensionContext): void` and `export function deactivate(): void` (empty bodies) in `src/extension.ts`. Create empty `src/hook/hook.ts`.
- [ ] **Step 7:** Run `npm run test:int` → PASS. Press F5 in VS Code and in Cursor: "Claude Review" appears in the Extensions view of the dev host.
- [ ] **Step 8: Commit** `chore: scaffold claude-review extension`

**🔍 M0 checkpoint (user review):** extension loads in VS Code and Cursor; both test runners pass.

---

# Milestone M1 — Capture

### Task 2: Shared paths and types

**Files:**
- Create: `src/shared/paths.ts`, `src/shared/types.ts`, `test/unit/paths.test.ts`

**Interfaces:**
- Produces:
  - `storageRoot(env?: NodeJS.ProcessEnv): string` — `env.CLAUDE_REVIEW_HOME ?? path.join(os.homedir(), '.claude-review')`
  - `normalizeProjectDir(dir: string): string` — `path.resolve`, forward slashes, lowercased on `win32`, no trailing slash
  - `projectId(projectDir: string): string` — first 16 hex chars of sha1 of `normalizeProjectDir`
  - `storageDirFor(projectDir: string, env?): string` — `<root>/<projectId>`
  - `toRelPath(projectDir: string, filePath: string): string | undefined` — forward-slash path relative to project, `undefined` if outside it. Original case kept.
  - `fileId(relPath: string): string` — sha1 hex of relPath, lowercased first on `win32`
  - `baselinePath(storageDir: string, relPath: string): string` — `<storageDir>/baselines/<fileId>.json`
  - `statePath(storageDir: string): string` — `<storageDir>/state.json`
  - Types in `types.ts`:
    ```ts
    export interface BaselineRecord { version: 1; relPath: string; existed: boolean; isBinary: boolean;
      encoding: 'utf8' | 'base64'; content: string; capturedAt: string }
    export interface ReviewState { running: boolean; updatedAt: string }
    export interface Hunk { id: string; baseStart: number; baseLines: string[]; curStart: number; curLines: string[] }
    export type FileStatus = 'added' | 'modified' | 'deleted';
    export interface PendingFile { relPath: string; absPath: string; status: FileStatus; isBinary: boolean; hunks: Hunk[] }
    ```

- [ ] **Step 1: Write failing tests** (`describe.runIf(process.platform === 'win32')` for Windows-only cases)

```ts
test('same project, different spelling, same id (win32)', () => {
  expect(projectId('C:\\Repo\\App')).toBe(projectId('c:/repo/app/'));
});
test('relPath inside project', () => {
  expect(toRelPath('C:/Repo', 'C:\\Repo\\src\\my file.ts')).toBe('src/my file.ts');
});
test('relPath outside project is undefined', () => {
  expect(toRelPath('C:/Repo', 'C:/Other/x.ts')).toBeUndefined();
  expect(toRelPath('C:/Repo', 'C:/Repo2/x.ts')).toBeUndefined();
});
test('fileId is case-insensitive on win32', () => {
  expect(fileId('src/A.ts')).toBe(fileId('SRC/a.ts'));
});
test('CLAUDE_REVIEW_HOME overrides root', () => {
  expect(storageRoot({ CLAUDE_REVIEW_HOME: '/tmp/x' })).toBe('/tmp/x');
});
```

- [ ] **Step 2:** `npx vitest run test/unit/paths.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement the functions above in `src/shared/paths.ts` with `node:crypto`, `node:path`, `node:os`.
- [ ] **Step 4:** Run tests → PASS.
- [ ] **Step 5: Commit** `feat(shared): storage paths and types`

### Task 3: Baseline capture and state file

**Files:**
- Create: `src/hook/capture.ts`, `src/hook/state.ts`, `test/unit/capture.test.ts`

**Interfaces:**
- Consumes: Task 2 paths and `BaselineRecord`, `ReviewState`.
- Produces:
  - `captureBaseline(projectDir: string, filePath: string, env?): Promise<'created' | 'exists' | 'outside'>`
  - `encodeContent(buf: Buffer | undefined): Pick<BaselineRecord, 'existed' | 'isBinary' | 'encoding' | 'content'>` — binary if a NUL byte appears in the first 8000 bytes, or if `buf.toString('utf8')` does not round-trip to the same bytes. Binary/non-UTF-8 stored as base64. Missing file → `existed: false, content: ''`.
  - `writeState(storageDir: string, running: boolean): Promise<void>` — atomic: write `state.json.tmp`, then `rename`.
  - `readState(storageDir: string): Promise<ReviewState>` — missing/corrupt file → `{ running: false, updatedAt: '' }`.

- [ ] **Step 1: Write failing tests** (each uses a fresh `fs.mkdtemp` project dir and `CLAUDE_REVIEW_HOME` temp dir)

```ts
test('first capture stores original content', async () => {
  write(proj, 'a.txt', 'one\r\n');
  expect(await captureBaseline(proj, join(proj, 'a.txt'), env)).toBe('created');
  const rec = readBaseline(proj, 'a.txt');
  expect(rec).toMatchObject({ relPath: 'a.txt', existed: true, isBinary: false, encoding: 'utf8', content: 'one\r\n' });
});
test('second capture keeps the first baseline', async () => {
  write(proj, 'a.txt', 'v1'); await captureBaseline(proj, join(proj, 'a.txt'), env);
  write(proj, 'a.txt', 'v2');
  expect(await captureBaseline(proj, join(proj, 'a.txt'), env)).toBe('exists');
  expect(readBaseline(proj, 'a.txt').content).toBe('v1');
});
test('new file records existed=false', async () => {
  await captureBaseline(proj, join(proj, 'new.ts'), env);
  expect(readBaseline(proj, 'new.ts')).toMatchObject({ existed: false, content: '' });
});
test('binary stored as base64', async () => {
  writeBytes(proj, 'b.bin', Buffer.from([0, 1, 2, 255]));
  await captureBaseline(proj, join(proj, 'b.bin'), env);
  expect(readBaseline(proj, 'b.bin')).toMatchObject({ isBinary: true, encoding: 'base64', content: 'AAEC/w==' });
});
test('outside project is ignored', async () => {
  expect(await captureBaseline(proj, join(otherDir, 'x.ts'), env)).toBe('outside');
});
test('10 parallel captures of one file create exactly one baseline', async () => {
  write(proj, 'p.txt', 'orig');
  const r = await Promise.all(Array.from({ length: 10 }, () => captureBaseline(proj, join(proj, 'p.txt'), env)));
  expect(r.filter(x => x === 'created')).toHaveLength(1);
});
test('state round-trips and missing state reads as not running', async () => {
  expect((await readState(dir)).running).toBe(false);
  await writeState(dir, true);
  expect((await readState(dir)).running).toBe(true);
});
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Create the baseline with `fs.promises.writeFile(path, json, { flag: 'wx' })`; catch `EEXIST` → return `'exists'`. Write a `<storageDir>/project.json` `{ projectDir }` once (for debugging; ignore EEXIST).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(hook): baseline capture and state file`

### Task 4: Hook entrypoint

**Files:**
- Create: `src/hook/hook.ts`, `test/unit/hook.test.ts`

**Interfaces:**
- Consumes: `captureBaseline`, `writeState`, `storageDirFor`.
- Produces: `runHook(argv: string[], stdinText: string, env: NodeJS.ProcessEnv): Promise<void>` (never rejects). The bundled `dist/hook.js` calls it with `process.argv.slice(2)`, full stdin, `process.env`, then `process.exit(0)`.
- Invocation contract: `node "<ext>/dist/hook.js" --claude-review <Event>` where `<Event>` ∈ `UserPromptSubmit | PreToolUse | Stop`.

Behavior:
| Event | Action |
|---|---|
| `UserPromptSubmit` | `writeState(storageDir, true)` |
| `PreToolUse` | if `tool_name` ∈ tracked tools → `captureBaseline(projectDir, tool_input.file_path ?? tool_input.notebook_path)` |
| `Stop` | `writeState(storageDir, false)` |

Project dir = `env.CLAUDE_PROJECT_DIR ?? json.cwd`. Unknown event, missing project dir, or bad JSON → append one line to `hook.log` (when a storage dir is known) and return.

- [ ] **Step 1: Verify hook input fields** against current Claude Code hooks docs (`https://docs.anthropic.com/en/docs/claude-code/hooks`): confirm `tool_name`, `tool_input.file_path`, `tool_input.notebook_path`, `cwd`, env `CLAUDE_PROJECT_DIR`, and settings shape `hooks.<Event>[].matcher / .hooks[].type="command" / .command`. Record any difference at the top of `hook.ts` as a comment and adjust this task.
- [ ] **Step 2: Write failing tests**

```ts
test('PreToolUse Edit captures baseline', async () => {
  write(proj, 'a.ts', 'x');
  await runHook(['--claude-review', 'PreToolUse'],
    JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: join(proj, 'a.ts') } }),
    { ...env, CLAUDE_PROJECT_DIR: proj });
  expect(readBaseline(proj, 'a.ts').content).toBe('x');
});
test('PreToolUse NotebookEdit uses notebook_path', async () => { /* same, notebook_path */ });
test('PreToolUse Bash is ignored', async () => { /* no baselines dir entries */ });
test('UserPromptSubmit then Stop toggles running', async () => { /* readState true then false */ });
test('garbage stdin does not throw', async () => {
  await expect(runHook(['--claude-review', 'PreToolUse'], '{not json', env)).resolves.toBeUndefined();
});
test('bundled hook exits 0 and prints nothing on garbage input', () => {
  const r = spawnSync('node', ['dist/hook.js', '--claude-review', 'PreToolUse'], { input: 'nope', env });
  expect(r.status).toBe(0); expect(r.stdout.toString()).toBe('');
});
```

- [ ] **Step 3:** Run → FAIL.
- [ ] **Step 4:** Implement `runHook` and the bundled bottom-of-file runner (read stdin to end, call, exit 0; wrap everything in try/catch).
- [ ] **Step 5:** `npm run build && npx vitest run test/unit/hook.test.ts` → PASS.
- [ ] **Step 6: Commit** `feat(hook): entrypoint for Claude Code hooks`

### Task 5: Settings merge and Enable/Disable commands

**Files:**
- Create: `src/install/settings.ts`, `src/install/installer.ts`, `test/unit/settings.test.ts`
- Modify: `package.json` (contributes.commands), `src/extension.ts`

**Interfaces:**
- Produces:
  - `hookCommand(hookJsPath: string, event: HookEvent): string` → `node "<path with forward slashes>" --claude-review <event>`
  - `mergeHooks(settings: object, hookJsPath: string): object` — removes any existing entry whose command contains `--claude-review`, then adds:
    - `UserPromptSubmit: [{ hooks: [{ type: 'command', command }] }]`
    - `PreToolUse: [{ matcher: 'Write|Edit|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command }] }]`
    - `Stop: [{ hooks: [{ type: 'command', command }] }]`
    appended after existing entries. Pure: input not mutated.
  - `removeHooks(settings: object): object` — removes hook objects containing `--claude-review`; drops matcher groups left empty and event arrays left empty; drops `hooks` key if empty.
  - `isEnabled(settings: object): boolean`
  - `class SettingsParseError extends Error`
  - `parseSettings(text: string): object` — `''` → `{}`; invalid JSON → throws `SettingsParseError` (no JSONC support; refuse rather than guess).
  - Commands `claudeReview.enable` / `claudeReview.disable` in `installer.ts`: target `<workspaceFolder>/.claude/settings.local.json`. Enable opens `vscode.diff` of old vs new settings text, then a modal "Write these hook entries?" → write with 2-space indent. On parse error: show error, do not write.
  - On activation: if `isEnabled` and the stored hook path ≠ current `ctx.extensionPath`, silently re-run `mergeHooks` (extension upgrade moves the path).

- [ ] **Step 1: Write failing tests**

```ts
const P = 'C:/ext/dist/hook.js';
test('merge into empty settings adds 3 events', () => {
  const s = mergeHooks({}, P) as any;
  expect(Object.keys(s.hooks).sort()).toEqual(['PreToolUse', 'Stop', 'UserPromptSubmit']);
  expect(s.hooks.PreToolUse[0].matcher).toBe('Write|Edit|MultiEdit|NotebookEdit');
  expect(s.hooks.Stop[0].hooks[0].command).toBe('node "C:/ext/dist/hook.js" --claude-review Stop');
});
test('merge keeps unrelated hooks and other keys', () => {
  const user = { model: 'opus', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'lint.sh' }] }] } };
  const s = mergeHooks(user, P) as any;
  expect(s.model).toBe('opus');
  expect(s.hooks.PreToolUse[0].hooks[0].command).toBe('lint.sh');
  expect(s.hooks.PreToolUse).toHaveLength(2);
});
test('merge twice is idempotent', () => {
  expect(mergeHooks(mergeHooks({}, P), P)).toEqual(mergeHooks({}, P));
});
test('merge with new path replaces old path', () => { /* only new path present */ });
test('remove restores original', () => {
  const user = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
  expect(removeHooks(mergeHooks(user, P))).toEqual(user);
  expect(removeHooks(mergeHooks({}, P))).toEqual({});
});
test('invalid JSON throws SettingsParseError', () => {
  expect(() => parseSettings('{ // comment\n }')).toThrow(SettingsParseError);
});
test('input object is not mutated', () => { /* deep-freeze input, call merge */ });
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `settings.ts`, then `installer.ts`; register both commands in `package.json` (`"title": "Claude Review: Enable for this Workspace"` / `"Claude Review: Disable for this Workspace"`) and in `activate`.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5: Manual check:** F5 → run Enable in a sample folder → the settings preview shows only additions → confirm. In that folder's terminal run `claude` and ask "create hello.txt and add a comment to README.md". Then confirm `~/.claude-review/<id>/baselines/` holds 2 JSON files (`hello.txt` existed=false, `README.md` with original text) and `state.json` shows `running: false`.
- [ ] **Step 6: Commit** `feat(install): enable/disable hook registration`

**🔍 M1 checkpoint (user review):** baselines appear for a real Claude run; your existing settings stay intact; Disable removes only our entries.

---

# Milestone M2 — Diff engine

### Task 6: Text decoding and line splitting

**Files:**
- Create: `src/core/text.ts`, `test/unit/text.test.ts`, `test/fixtures/crlf.txt`, `test/fixtures/mixed.txt`, `test/fixtures/nofinalnl.txt`

**Interfaces:**
- Produces:
  - `splitLinesKeepEnds(text: string): string[]` — each element keeps its own terminator (`\r\n` or `\n`); the last element has none if the text lacks a final newline; `''` → `[]`. Invariant: `splitLinesKeepEnds(t).join('') === t`.
  - `decodeBaseline(rec: BaselineRecord): string | Buffer` — utf8 → string, base64 → Buffer.
  - `isTextBuffer(buf: Buffer): boolean` — same rule as `encodeContent` (Task 3); move the shared check into `text.ts` and have `capture.ts` import it.

- [ ] **Step 1: Write failing tests**

```ts
test.each(['a\r\nb\r\n', 'a\nb\r\nc', 'no newline', '', '\n\n', 'x\r\n\r\n'])('round-trip %j', t => {
  expect(splitLinesKeepEnds(t).join('')).toBe(t);
});
test('keeps terminators', () => {
  expect(splitLinesKeepEnds('a\r\nb\nc')).toEqual(['a\r\n', 'b\n', 'c']);
});
test('lone \\r is not a line break', () => {
  expect(splitLinesKeepEnds('a\rb\n')).toEqual(['a\rb\n']);
});
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement (split with regex `/(?<=\n)/`). **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(core): line splitting that preserves EOL`

### Task 7: Hunk computation

**Files:**
- Create: `src/core/diff.ts`, `test/unit/diff.test.ts`

**Interfaces:**
- Consumes: `splitLinesKeepEnds`, `Hunk`.
- Produces: `computeHunks(baseline: string, current: string): Hunk[]` — ordered by position. `baseStart` / `curStart` are 0-based line indexes. Adjacent removed+added runs form one hunk (a modification). `id = \`${baseStart}:${curStart}:${sha1(JSON.stringify([baseLines, curLines])).slice(0, 8)}\``.

Algorithm: `diffArrays(splitLinesKeepEnds(baseline), splitLinesKeepEnds(current))` from jsdiff. Walk the parts with two cursors; any maximal run of consecutive `removed`/`added` parts becomes one hunk; `common` parts advance both cursors.

- [ ] **Step 1: Write failing tests**

```ts
test('identical → no hunks', () => expect(computeHunks('a\nb\n', 'a\nb\n')).toEqual([]));
test('one modified line', () => {
  const [h, ...rest] = computeHunks('a\nb\nc\n', 'a\nB\nc\n');
  expect(rest).toEqual([]);
  expect(h).toMatchObject({ baseStart: 1, baseLines: ['b\n'], curStart: 1, curLines: ['B\n'] });
});
test('pure insertion', () => {
  expect(computeHunks('a\nc\n', 'a\nb\nc\n')[0]).toMatchObject({ baseStart: 1, baseLines: [], curStart: 1, curLines: ['b\n'] });
});
test('pure deletion', () => {
  expect(computeHunks('a\nb\nc\n', 'a\nc\n')[0]).toMatchObject({ baseStart: 1, baseLines: ['b\n'], curStart: 1, curLines: [] });
});
test('two separate hunks', () => expect(computeHunks('1\n2\n3\n4\n5\n', 'X\n2\n3\n4\nY\n')).toHaveLength(2));
test('new file is one all-added hunk', () => {
  expect(computeHunks('', 'a\nb')).toEqual([expect.objectContaining({ baseLines: [], curLines: ['a\n', 'b'] })]);
});
test('adding final newline is a hunk', () => expect(computeHunks('a', 'a\n')).toHaveLength(1));
test('ids are stable for same input', () => {
  expect(computeHunks('a\n', 'b\n')[0].id).toBe(computeHunks('a\n', 'b\n')[0].id);
});
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(core): compute hunks between baseline and current`

### Task 8: Applying accept / reject to text

**Files:**
- Create: `src/core/apply.ts`, `test/unit/apply.test.ts`

**Interfaces:**
- Consumes: `Hunk`, `splitLinesKeepEnds`, `computeHunks`.
- Produces:
  - `class StaleHunkError extends Error`
  - `applyAccept(baseline: string, hunk: Hunk): string` — in baseline, replace `baseLines` at `baseStart` with `curLines`. Throws `StaleHunkError` if the baseline lines at `baseStart` ≠ `hunk.baseLines`.
  - `applyReject(current: string, hunk: Hunk): string` — in current, replace `curLines` at `curStart` with `baseLines`. Throws `StaleHunkError` if the current lines at `curStart` ≠ `hunk.curLines`.

- [ ] **Step 1: Write failing tests**

```ts
const base = 'a\r\nb\r\nc\r\nd\r\n', cur = 'a\r\nB\r\nc\r\nD\r\n';
test('accept one hunk leaves the other pending', () => {
  const [h1] = computeHunks(base, cur);
  const nb = applyAccept(base, h1);
  expect(nb).toBe('a\r\nB\r\nc\r\nd\r\n');
  expect(computeHunks(nb, cur)).toHaveLength(1);
});
test('reject one hunk restores those lines byte-exact', () => {
  const [, h2] = computeHunks(base, cur);
  expect(applyReject(cur, h2)).toBe('a\r\nB\r\nc\r\nd\r\n');
});
test('accepting every hunk (re-computed each time) makes baseline === current', () => {
  let b = base; let hs; while ((hs = computeHunks(b, cur)).length) b = applyAccept(b, hs[0]);
  expect(b).toBe(cur);
});
test('rejecting every hunk (re-computed each time) restores baseline', () => {
  let c = cur; let hs; while ((hs = computeHunks(base, c)).length) c = applyReject(c, hs[0]);
  expect(c).toBe(base);
});
test('no-final-newline file round-trips', () => {
  const [h] = computeHunks('x', 'x\ny'); expect(applyReject('x\ny', h)).toBe('x');
});
test('mixed EOL file round-trips', () => { /* fixtures/mixed.txt, change one line, reject → identical bytes */ });
test('stale: current changed after hunks computed', () => {
  const [h] = computeHunks('a\n', 'b\n');
  expect(() => applyReject('user typed\n', h)).toThrow(StaleHunkError);
});
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement with `Array.prototype.splice` on split lines, then `join('')`. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(core): apply accept/reject with stale detection`

### Task 9: ReviewStore

**Files:**
- Create: `src/store/io.ts`, `src/store/store.ts`, `test/unit/store.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 3 (`readState`), 6, 7, 8.
- Produces:
  ```ts
  // io.ts
  export interface CurrentFileIO {
    read(absPath: string): Promise<Buffer | undefined>;   // undefined = file missing
    write(absPath: string, data: string | Buffer): Promise<void>;
    remove(absPath: string): Promise<void>;
  }
  export const nodeFileIO: CurrentFileIO;
  // store.ts
  export class ReviewStore {
    constructor(opts: { projectDir: string; storageDir: string; io: CurrentFileIO });
    refresh(): Promise<void>;                       // reload baselines + state, recompute files
    readonly files: readonly PendingFile[];         // sorted by relPath
    readonly running: boolean;
    onDidChange(listener: () => void): { dispose(): void };
    baselineText(relPath: string): string | undefined;  // undefined for binary / unknown
    acceptHunk(relPath: string, hunkId: string): Promise<void>;
    rejectHunk(relPath: string, hunkId: string): Promise<void>;
    acceptFile(relPath: string): Promise<void>;
    rejectFile(relPath: string): Promise<void>;
    acceptAll(): Promise<void>;
    rejectAll(): Promise<void>;
  }
  export class ReviewLockedError extends Error {}   // thrown by every mutating op while running
  ```

Rules:
- Status: `existed=false` & file present → `added`; `existed=true` & file missing → `deleted`; otherwise `modified`.
- A baseline whose content equals current (or `existed=false` and file missing) is **resolved**: `refresh()` deletes its baseline file and omits it.
- Binary or non-UTF-8 (either side): `isBinary: true`, `hunks: []`; status still set.
- `acceptHunk` recomputes hunks, finds `hunkId` (missing → `StaleHunkError`), writes the new baseline record (same `existed`, content = `applyAccept`), then `refresh()`.
- `rejectHunk` likewise, writing `applyReject` result through `io.write`.
- `acceptFile`: delete the baseline. `rejectFile`: `existed=false` → `io.remove`; else `io.write(decodeBaseline(rec))`; then delete the baseline.
- `acceptAll` / `rejectAll`: loop over a snapshot of `files`; collect per-file errors and throw one `AggregateError` at the end (one bad file must not stop the rest).
- All mutating ops call `refresh()` first and throw `ReviewLockedError` when `running`.

- [ ] **Step 1: Write failing tests** (temp project + `CLAUDE_REVIEW_HOME`; create baselines via `captureBaseline`, then mutate files to simulate Claude)

```ts
test('lists added, modified, deleted', async () => {
  // capture a.txt (exists), new.txt (missing), gone.txt (exists); then edit a, create new, delete gone
  await store.refresh();
  expect(store.files.map(f => [f.relPath, f.status])).toEqual([['a.txt', 'modified'], ['gone.txt', 'deleted'], ['new.txt', 'added']]);
});
test('accept all hunks of a file removes it from the list', async () => { /* acceptHunk until none */ });
test('reject hunk writes file via io', async () => { /* disk content changed back */ });
test('rejectFile on added file deletes it', async () => {});
test('rejectFile on deleted file restores it byte-exact', async () => {});
test('file edited back to original by hand is auto-resolved', async () => {});
test('stale hunk id throws StaleHunkError and changes nothing', async () => {
  await store.refresh(); const id = store.files[0].hunks[0].id;
  write(proj, 'a.txt', 'user typed\n');
  await expect(store.rejectHunk('a.txt', id)).rejects.toThrow(StaleHunkError);
  expect(read(proj, 'a.txt')).toBe('user typed\n');
});
test('locked while running', async () => {
  await writeState(storageDir, true);
  await expect(store.acceptAll()).rejects.toThrow(ReviewLockedError);
});
test('binary file has no hunks but can be rejected', async () => {});
test('accumulates: second Claude edit after partial accept shows only remaining + new hunks', async () => {
  // base 'a\nb\nc\n' → cur 'A\nb\nC\n'; accept hunk for line 0; then write 'A\nb\nC\nD\n'
  // expect hunks: [c→C, +D] (2 hunks or 1 merged), none for line 0
});
test('rejectAll continues past a failing file', async () => { /* io.write throws for one file */ });
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(store): review store with accept/reject operations`

**🔍 M2 checkpoint (user review):** read `test/unit/apply.test.ts` and `store.test.ts`; `npm test` is green. These are the data-safety guarantees.

---

# Milestone M3 — Review panel (file level)

### Task 10: Tree view, file decorations, status bar, file/global commands

**Files:**
- Create: `src/ui/tree.ts`, `src/ui/fileDecorations.ts`, `src/ui/statusBar.ts`, `src/ui/vscodeIO.ts`, `src/ui/baselineProvider.ts`, `src/ui/commands.ts`, `test/integration/panel.test.ts`
- Modify: `src/extension.ts`, `package.json`

**Interfaces:**
- Consumes: `ReviewStore`, `CurrentFileIO`, `storageDirFor`.
- Produces:
  - `vscodeIO: CurrentFileIO` — `read`: if an open `TextDocument` exists for the path, return its text (covers dirty buffers); else `workspace.fs.readFile`. `write`: if open → `WorkspaceEdit.replace(full range)` + `applyEdit` + `document.save()`; else `workspace.fs.writeFile`. `remove`: `workspace.fs.delete`.
  - `BaselineContentProvider` for scheme `claude-review`; URI = `claude-review:/<relPath>?<projectId>`; content = `store.baselineText(relPath) ?? ''`; fires `onDidChange` on store change.
  - `ReviewTreeProvider implements TreeDataProvider<string>` (elements = folder or relPath). Folders collapse single-child chains. File item: label = basename, description = `+N −M` (line counts across hunks) or `binary`, `resourceUri` = file URI (so decorations apply), `contextValue` = `pendingFile`, command = `claudeReview.openFile`.
  - `ReviewDecorationProvider` — `added` → badge `A`, color `gitDecoration.addedResourceForeground`; `modified` → `M`, `gitDecoration.modifiedResourceForeground`; `deleted` → `D`, `gitDecoration.deletedResourceForeground`; tooltip `Claude: added|modified|deleted`.
  - Status bar (left, priority 100): `$(diff) Claude Review: {files} files, {hunks} changes` when pending; `$(sync~spin) Claude editing…` when running; hidden when nothing pending and not running. Click → `claudeReview.reveal`.
  - `extension.ts`: one `ReviewStore` per workspace folder (multi-root: store map keyed by folder). Watch `storageDirFor(folder)` with `fs.watch` (recursive), debounce 150 ms → `store.refresh()`. Also refresh on `workspace.onDidSaveTextDocument` / `onDidChangeTextDocument` for pending files (debounced).
  - `package.json` contributes:
    - `viewsContainers.activitybar`: `{ id: 'claudeReview', title: 'Claude Review', icon: '$(diff)' }` (or a media SVG if `$(…)` is rejected for activity bar).
    - `views.claudeReview`: `{ id: 'claudeReview.files', name: 'Changes' }`, plus `viewsWelcome` "No pending Claude changes." and an "Enable for this Workspace" button when not enabled.
    - `menus.view/title`: acceptAll (`$(check-all)`), rejectAll (`$(discard)`), `when: view == claudeReview.files && claudeReview.hasPending && !claudeReview.running`.
    - `menus.view/item/context` inline: acceptFile (`$(check)`), rejectFile (`$(close)`), `when: viewItem == pendingFile && !claudeReview.running`.
  - `rejectAll` and `rejectFile` on an `added` file ask for confirmation in a modal ("Reject all changes in N files? Added files will be deleted."). Accept needs no confirmation.
  - `claudeReview.openFile` (M3 version): opens `vscode.diff(baselineUri, fileUri, '<name> (Claude changes)')`. Task 12 replaces this with the chosen hunk view.

- [ ] **Step 1: Write failing integration tests** (`test/integration/panel.test.ts`; set `CLAUDE_REVIEW_HOME` in `.vscode-test.mjs` `env` to a temp dir; workspace = a temp copy of `test/fixtures/ws`)

```ts
test('pending files appear in tree with A/M badges', async () => {
  await simulateClaude({ modify: 'a.txt', create: 'new.txt' });   // helper: captureBaseline + write
  await waitFor(() => treeLabels().includes('a.txt') && treeLabels().includes('new.txt'));
  assert.strictEqual(decorationFor('new.txt')?.badge, 'A');
  assert.strictEqual(decorationFor('a.txt')?.badge, 'M');
});
test('acceptAll clears the tree and keeps file contents', async () => {});
test('rejectAll restores a.txt and deletes new.txt', async () => { /* stub showWarningMessage to confirm */ });
test('status bar text shows counts', async () => {});
```

Expose `tree`, `decorations`, `statusBar` from `activate()`'s return value as a test-only API (`{ _test: {...} }`).

- [ ] **Step 2:** `npm run test:int` → FAIL.
- [ ] **Step 3:** Implement the providers, commands, contributions, and wiring.
- [ ] **Step 4:** `npm run test:int` → PASS.
- [ ] **Step 5: Manual check:** Enable in a sample repo, have Claude change 3 files and create 1. The Changes view lists 4 files; the new one is green `A`; Explorer shows the same badges; Accept All / Reject All behave.
- [ ] **Step 6: Commit** `feat(ui): review panel with file-level accept/reject`

**🔍 M3 checkpoint (user review):** full batch review at file level, in both VS Code and Cursor.

---

# Milestone M4 — Inline hunk review

### Task 11: Spike — 4a (decorations in normal editor) vs 4b (inline diff editor)

Throwaway. Branch `spike/hunk-view`. No tests. Delete the branch after the decision.

- [ ] **Step 1:** On a sample file with 1 modified line, 1 pure insertion, 1 pure deletion, build **4a**: open the real file; `setDecorations` with `isWholeLine` + `diffEditor.insertedLineBackground` on added/modified lines; for deletions, a red top border on the next line plus a hover (`HoverProvider`) showing the removed lines; CodeLens `Accept | Reject` above each hunk.
- [ ] **Step 2:** Build **4b**: `vscode.diff(claude-review baseline URI, file URI)`; switch to inline with `executeCommand('toggle.diff.renderSideBySide')` only if `diffEditor.renderSideBySide` is true (restore afterwards on close), or set it per-workspace if the toggle is unreliable. Register the same CodeLens provider for scheme `file` and check that lenses render in the modified side of the diff editor.
- [ ] **Step 3:** Record facts in `docs/superpowers/specs/2026-12-08-hunk-view-spike.md`: do CodeLenses render in the 4b diff editor (VS Code and Cursor)? Can the user type in the 4b modified side? Does Ctrl+Z after Reject work in each? Screenshot of each.
- [ ] **Step 4:** Show both to the user. **User picks 4a or 4b.** Write the choice at the top of the spike doc.

**🔍 Decision gate (user):** choose 4a or 4b before Task 12 starts.

### Task 12: Hunk view, per-hunk Accept/Reject, navigation, keybindings

**Files:**
- Create: `src/ui/hunkView.ts`, `src/ui/codeLens.ts`, `test/integration/hunks.test.ts`
- Modify: `src/ui/commands.ts` (`openFile`, hunk commands), `package.json`

**Interfaces:**
- Consumes: `ReviewStore`, `BaselineContentProvider`, `vscodeIO`.
- Produces:
  - `HunkCodeLensProvider` — for each hunk of the file in the editor: two lenses on line `curStart` (clamped to the last line): `✓ Accept` → `claudeReview.acceptHunk(relPath, hunkId)`, `✗ Reject` → `claudeReview.rejectHunk(relPath, hunkId)`. Hidden while `running`. Plus a lens at line 0: `Accept File | Reject File` with `{n} changes`.
  - `HunkView.show(relPath)` — opens per the Task 11 choice and applies highlights. Added files: every line green (4a) or a diff vs empty baseline (4b). Deleted files: open the baseline read-only with every line red and a single `Restore (Reject) | Delete (Accept)` lens.
  - `claudeReview.nextHunk` / `prevHunk` — move the cursor to the next/previous hunk in the active file; at the end, jump to the first hunk of the next pending file (Cursor-style flow).
  - After a hunk is resolved, the cursor moves to the next hunk automatically.
  - Editor title actions (`menus.editor/title`, `when: claudeReview.fileHasHunks && !claudeReview.running`): accept file, reject file, prev, next.
  - Keybindings (`when: claudeReview.fileHasHunks && !claudeReview.running`): `ctrl+alt+y` accept hunk at cursor, `ctrl+alt+n` reject hunk at cursor, `ctrl+alt+shift+y` accept file, `ctrl+alt+shift+n` reject file, `alt+f5` / `shift+alt+f5` next/prev hunk. With no args, the hunk commands act on the hunk containing the cursor, or the nearest one below it.

- [ ] **Step 1: Write failing integration tests**

```ts
test('one CodeLens pair per hunk plus file lens', async () => {
  await simulateClaude({ modify: 'a.txt', from: '1\n2\n3\n4\n', to: 'X\n2\n3\nY\n' });
  const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri('a.txt'));
  assert.strictEqual(lenses.length, 2 * 2 + 2);
});
test('rejectHunk at cursor restores only that hunk', async () => { /* content 'X\n2\n3\n4\n' */ });
test('acceptHunk then nextHunk moves cursor to remaining hunk', async () => {});
test('reject on dirty buffer uses buffer text and keeps user edit elsewhere', async () => {
  // open a.txt, type 'user\n' at end without saving, reject hunk 1
  // expect buffer = baseline line 1 restored + Claude's line 4 change + 'user\n'; no StaleHunkError
});
test('Ctrl+Z after reject restores Claude version', async () => { /* executeCommand('undo') */ });
test('hunk commands are no-ops with a warning while running', async () => {});
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement for the chosen option. **Step 4:** Run → PASS.
- [ ] **Step 5: Manual check** (VS Code and Cursor): Claude edits 2 files and creates 1. Step through every hunk with keyboard only; accept some, reject some; the final file contents are what you chose.
- [ ] **Step 6: Commit** `feat(ui): inline hunk review with per-hunk accept/reject`

**🔍 M4 checkpoint (user review):** the core Cursor-like experience.

---

# Milestone M5 — Turn lifecycle

### Task 13: Running lock, Stop notification, live refresh

**Files:**
- Create: `src/ui/lifecycle.ts`, `test/integration/lifecycle.test.ts`
- Modify: `src/extension.ts`

**Interfaces:**
- Consumes: `ReviewStore.running`, `onDidChange`.
- Produces:
  - Sets context keys `claudeReview.running`, `claudeReview.hasPending`, `claudeReview.fileHasHunks` on every store change and on `window.onDidChangeActiveTextEditor`.
  - **Superseded (2026-12-08):** the notification and `autoOpenOnStop` below are replaced by the review overview tab — see `docs/superpowers/plans/2026-12-08-review-overview-tab.md`. Skip these two bullets.
  - On the transition `running: true → false` with `files.length > 0`: info notification `Claude changed {n} files.` with buttons `Review` (reveal the view + open the first file with `HunkView.show`) and `Accept All`.
  - Setting `claudeReview.autoOpenOnStop` (boolean, default `false`): when true, skip the notification and open the review directly.
  - While running, open hunk views refresh live (debounced 150 ms) so the user can watch edits arrive.
  - Stale-running guard: if `running` has been true for more than 30 min with no baseline or state change (Claude crashed, so no `Stop` hook ran), the status bar shows `Claude Review: locked (stale)`, and clicking offers "Unlock" (`writeState(dir, false)`).

- [ ] **Step 1: Write failing integration tests**

```ts
test('actions disabled while running', async () => { /* writeState true → acceptAll throws/warns, context key true */ });
test('notification after Stop when pending', async () => { /* stub showInformationMessage, writeState true then false */ });
test('no notification after Stop when nothing pending', async () => {});
test('stale running offers unlock', async () => { /* fake timers or inject clock into lifecycle */ });
```

Inject `now: () => number` into `lifecycle.ts` so the 30-minute rule is testable.

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(ui): turn lifecycle, lock and stop notification`

**🔍 M5 checkpoint (user review):** behavior during and after a real Claude turn.

---

# Milestone M6 — Edge cases

### Task 14: Edge-case scenarios from spec §8

**Files:**
- Create: `test/unit/edge.test.ts`, `test/integration/edge.test.ts`
- Modify: whichever of `store.ts`, `vscodeIO.ts`, `hunkView.ts` a failing test points to.

Each row is one named test. Write all of them first, run, then fix only what fails.

| Test name | Scenario | Expected |
|---|---|---|
| `claude re-edits after partial accept` | covered in Task 9; re-run as integration through UI | only remaining + new hunks shown |
| `user deletes pending file` | modified file deleted by user during review | status `deleted`; Reject restores baseline |
| `claude creates then deletes file` | baseline existed=false, file missing | auto-resolved, not listed |
| `user edits pending file during review` | type into the file | hunks recompute within 300 ms; no error |
| `dirty buffer on rejectFile` | unsaved user edits, Reject File | buffer replaced by baseline and saved; Ctrl+Z restores |
| `large file` | 2 MB text file, 1 line changed | file listed; hunks computed in < 1 s, otherwise shown as file-level only (`isBinary`-style) with a "too large for line review" description |
| `non-utf8 file` | Latin-1 bytes | treated as binary; file-level only |
| `crlf file through UI` | CRLF file, reject 1 of 2 hunks via command | bytes on disk equal expected CRLF content |
| `path with spaces and unicode` | `src/my file ü.ts` | captured, listed, rejectable |
| `multi-root workspace` | 2 folders, Claude edits in both | both appear, grouped by folder at the tree root |
| `baseline file corrupt` | truncated JSON in baselines/ | file skipped, logged, other files still listed |

- [ ] **Step 1:** Write all tests. **Step 2:** Run → note failures. **Step 3:** Fix each failure at the narrowest layer. **Step 4:** All green.
- [ ] **Step 5: Commit** `test: edge-case coverage and fixes`

**🔍 M6 checkpoint (user review):** scenario table above, all green.

---

# Milestone M7 — (Optional) Bash coverage

### Task 15: Shadow-git snapshot for changes made by `Bash`

**Files:**
- Create: `src/hook/shadow.ts`, `test/unit/shadow.test.ts`
- Modify: `src/hook/hook.ts`, `src/install/settings.ts` (no new events needed)

**Interfaces:**
- Produces:
  - `snapshot(projectDir: string, storageDir: string): Promise<string | undefined>` — runs `git --git-dir=<storageDir>/shadow.git --work-tree=<projectDir> add -A` then `commit --allow-empty -m snap -q` (with `-c user.name=claude-review -c user.email=noreply@local`, `core.autocrlf=false`), returns the commit SHA. `init` on first use. Project `.gitignore` files are honored automatically. Returns `undefined` if `git` is missing (log once, feature off).
  - `fillBaselinesFromSnapshot(projectDir, storageDir, sha): Promise<number>` — `git diff --name-status -z <sha>` against the work tree; for each changed path **without** an existing baseline, create one (exclusive-create): `A` → `existed:false`; `M`/`D` → content from `git show <sha>:<path>`. Returns count created.
- Add optional `snapshot?: string` to `ReviewState` (Task 2 `types.ts`); `writeState` gains an optional third param `snapshot?: string`.
- Hook changes: `UserPromptSubmit` also calls `snapshot` and stores the SHA in `state.json.snapshot`. `Stop` calls `fillBaselinesFromSnapshot` before `writeState(false)`.
- Setting `claudeReview.trackBash` (default `true` once this task ships). The hook reads it from `<storageDir>/config.json`, which the extension writes on setting change.
- Skip when the project has more than 20 000 files (count from `git ls-files -o -c --exclude-standard | wc`), and log it.

- [ ] **Step 1: Write failing tests:** `sed`-style rewrite of a tracked file → baseline created from the snapshot; `rm` → status `deleted`; a file already captured by `PreToolUse` keeps its original baseline; `.gitignore`d `node_modules/` changes ignored; git missing → no throw.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Manual check:** ask Claude "use sed to rename foo to bar in all .ts files". All changed files appear in review.
- [ ] **Step 6: Commit** `feat(hook): track Bash-made changes via shadow snapshot`

### Task 15b: Jump to the next change after Accept/Reject (Cursor-style)

Added 2026-12-09 at the user's request (M6 checkpoint feedback). Runs before Task 15.

**Intent:** after the user accepts or rejects one change, the review moves on to the next change right
away, with no extra key press, like Cursor. Today `HunkView.advance` (`src/ui/hunkView.ts`) only moves
the cursor inside the same file, does nothing after the file's last change (the tab then closes), and
picks the next hunk by `curStart`, which is wrong after a Reject (lines below shift).

**Files:**
- Modify: `src/ui/hunkView.ts` (`advance`, maybe `step`), `src/ui/commands.ts` (hunk and file commands)
- Test: `test/integration/hunks.test.ts` (new tests; reuse the existing `focusDoc` / `waitFor` helpers)

**Behavior:**
- Applies to every way of resolving a change: CodeLens, hover link, keyboard shortcuts, and the
  per-file buttons (`acceptFile` / `rejectFile`) whether used from the tree, the overview tab or the editor.
- After resolving a hunk:
  1. Next remaining hunk **below** it in the same file → cursor on its first line, revealed centered,
     editor focused.
  2. None below → the first hunk of the **next pending file** (same order as `nextHunk`), opened in the
     same editor group as the closed/current review tab (not a new group).
  3. No other pending file but hunks remain **above** in this file → wrap to the first remaining hunk.
  4. Nothing pending anywhere → focus (or open) the overview tab, which shows "All changes reviewed."
- After resolving a whole file: the same as 2–4.
- Pick the next hunk by **order**, not by line: the index the resolved hunk had among the file's hunks,
  read from the refreshed hunk list (Reject shifts `curStart`; Accept does not).
- Binary or deleted files in the order: open their review as `nextHunk` does today; never skip them silently.
- No focus steal while the user is typing in another editor: advance only when the resolving command came
  from the review editor, the overview tab, or the tree.
- Must feel instant: no extra refresh beyond the one the store op already does; no modal, no toast.

- [ ] **Step 1: Write failing integration tests:**
  - accept middle hunk of 3 → cursor on the (old) third hunk;
  - reject middle hunk of 3 (reject changes the line count) → cursor on the (old) third hunk, not skipped;
  - accept the last hunk of `a.txt` with `b.txt` pending → `b.txt` review opens on its first hunk, in the same group;
  - accept the last hunk with hunks above and no other file → wraps to the first remaining hunk;
  - accept the last change anywhere → the overview tab is active and shows "All changes reviewed.";
  - `acceptFile` from the overview tab → next pending file opens.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS (`npm test`, `npm run test:int`).
- [ ] **Step 5: Manual check:** Claude edits 2 files with 3 changes each; press Accept repeatedly; every
  press lands on the next change, then the next file, then "All changes reviewed."
- [ ] **Step 6: Commit** `feat(ui): jump to the next change after accept/reject`

Routing: Sonnet implements, Opus reviews.

### Task 15c: Cursor-style Keep / Undo controls (spike first, user gate)

Added 2026-12-09 at the user's request. Target look (Cursor): small `Undo Ctrl+N` / `Keep Ctrl+Shift+Y`
pills at the end of each change, and a floating bar `⌃ 1/3 ⌄  Undo All  Keep All` at the bottom of the
editor. Today's CodeLens shows plain text links.

**What the extension API allows (research 2026-12-09):**
- No API puts custom HTML inside or over the code editor: no floating bar, no per-button colors.
  Decorations can be styled but receive no clicks. Patching Cursor's workbench JS would do it, but it is
  out of bounds (breaks on update, "installation corrupt" warning).
- **Inlay hints** (stable API) render as small chips inside the line, and each `InlayHintLabelPart`
  with a `command` is clickable. Two parts give two chips: `Undo ⌃⌥N` and `Keep ⌃⌥Y`. Colors come from the
  theme (`editorInlayHint.*`), the same for both chips.
- **Editor title toolbar** (`editor/title` menu, `navigation` group): real icon buttons at the top
  right of the review tab: previous, next, `Undo All`, `Keep All`, with tooltips. Shown only while the
  file has pending changes (`claudeReview.fileHasHunks`).
- **Status bar item**: `Claude 1/3` (current change / total) with previous/next on click.

**Step 1: Spike (throwaway branch `spike/keep-undo`, about 1 h):**
- Provide `InlayHintsProvider` for `file` URIs of pending files. One hint per hunk at the end of the
  hunk's last line (deleted-only hunk: the line after), `paddingLeft: true`, label parts `Undo ⌃⌥N` →
  `claudeReview.rejectHunk(ref, id)` and `Keep ⌃⌥Y` → `claudeReview.acceptHunk(ref, id)`.
- Add the 4 `editor/title` buttons and the `1/3` status item.
- Check, in **both VS Code and Cursor**, inside the 4b inline diff editor:
  1. hints render on the modified side;
  2. a single click runs the command (no Ctrl needed);
  3. they still render with `editor.inlayHints.enabled` = `on`, and what happens with `offUnlessPressed`;
  4. title buttons show on the diff tab.
- Screenshot each, write `docs/superpowers/specs/2026-12-09-keep-undo-spike.md`, and **stop for the
  user to pick:** (a) inlay chips + title buttons and CodeLens removed, (b) both chips and CodeLens,
  or (c) keep CodeLens.

**Step 2 (after the user picks): build**
- Setting `claudeReview.controls`: `"chips"` (default if picked) | `"codelens"`.
- Hints refresh on every store change (`onDidChangeInlayHints`), with no flicker while typing.
- Hunk labels use the real keybindings, read from the contributed defaults.
- Tests (integration): a provider returns one hint per hunk with the right commands and positions; no
  hints for non-pending files or while running; title-bar commands act on the active review; the counter
  updates after accept/reject (works with Task 15b's auto-advance).
- Commit `feat(ui): Cursor-style keep/undo chips and review toolbar`.

Routing: spike Sonnet; build Sonnet implements, Opus reviews.

**🔍 M7 checkpoint (user review).**

---

# Milestone M8 — Package

### Task 16: VSIX, README, clean install

**Files:**
- Create: `README.md`, `media/icon.png` (128×128), `CHANGELOG.md`
- Modify: `package.json` (`publisher: "local"`, `icon`, `repository` omitted, `license`), `.vscodeignore` (exclude `src/`, `test/`, `docs/`, `node_modules/` — everything is bundled into `dist/`)

- [ ] **Step 1:** README sections: what it does (one screenshot of the panel, one of the hunk view), Install (`code --install-extension claude-review-x.y.z.vsix`; for Cursor: Extensions view → `...` → Install from VSIX), Enable per workspace, Keybindings table, How it works (baselines in `~/.claude-review/`), Limitations (Bash tracking optional; JSONC settings files refused), Uninstall (run Disable first, then uninstall).
- [ ] **Step 2:** `npm run build && npm test && npm run test:int` → all PASS.
- [ ] **Step 3:** `npm run package` → `claude-review-0.1.0.vsix` with no `vsce` warnings about missing files. `npx vsce ls` shows only `dist/`, `media/`, `package.json`, `README.md`, `CHANGELOG.md`, `LICENSE`.
- [ ] **Step 4:** Clean install test in a fresh VS Code profile and in Cursor: install the VSIX → Enable → Claude task touching 2 files + 1 new file → review via hunks → Accept All / Reject All → Disable → `.claude/settings.local.json` is back to its original content.
- [ ] **Step 5: Commit** `chore: package v0.1.0` and tag `v0.1.0`.

**🔍 M8 checkpoint (user review):** final install from scratch.
