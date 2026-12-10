# Editable Review Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the Claude Review tab into one scrolling page of editable Monaco inline diff editors, one per pending file, keeping every existing review control.

**Architecture:** The host (`src/ui/overview.ts`) sends the page plain data per file (baseline text, current text, the store's hunks, header HTML) and applies the page's typing to the real file. The page (`src/webview/review/*`, bundled to `dist/review.js`) draws each file with a Monaco `DiffEditor` in inline mode; every Monaco call goes through one adapter module. Pills come from the store's hunks, never from Monaco's diff. Pure page logic (navigation, sync, key parsing) lives in Monaco-free modules that vitest can test in Node.

**Tech Stack:** TypeScript, VS Code webview API, `monaco-editor` 0.58.0 (pinned exactly), `shiki` 3.23 + `@shikijs/monaco` 3.23 with the JavaScript regex engine, esbuild, vitest, `@vscode/test-electron` (mocha tdd).

**Spec:** `docs/superpowers/specs/2026-12-10-editable-review-tab-design.md`

## Global Constraints

- Monaco: only APIs declared in `monaco-editor/esm/vs/editor/editor.api.d.ts`; only `src/webview/review/monacoAdapter.ts` imports `monaco-editor`; version pinned as `"monaco-editor": "0.58.0"` (no `^`).
- Store stays the source of truth: hunk ids the page uses are the store's (`computeHunks` on the same baseline and current text). The page never invents a change.
- No tokenizing on the extension host for the Review tab.
- Page CSP: `default-src 'none'; style-src <cspSource> 'unsafe-inline'; font-src <cspSource> data:; script-src 'nonce-<n>' <cspSource>; worker-src blob:`. No remote content.
- Diff editor options: `renderSideBySide: false`, `ignoreTrimWhitespace: false`, `hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 3, revealLineCount: 20 }`, `minimap: { enabled: false }`, `scrollBeyondLastLine: false`, `scrollbar: { vertical: 'hidden', alwaysConsumeMouseWheel: false }`, font family and size from `--vscode-editor-font-family` / `--vscode-editor-font-size`.
- User typing in the tab joins the pending diff (spec decision A). No store rebasing.
- Typing reaches the file ≈120 ms after a pause (page) and is written without save participants (host). `Ctrl+S` in the tab runs `TextDocument.save()`.
- While `running` is true every editor is read-only and every pill / file button / bar action is disabled.
- Engines: VS Code ≥ 1.90 and Cursor.
- Git: work on branch `feat/editable-review-tab`. Commit steps run only after the user has okayed committing for this work (ask once before Task 1); otherwise skip them.

## Review Focus

1. **An update arrives while the user has unsent typing** (Claude's Stop refresh, or Keep on another file): the typing must survive. Test: Task 3 `FileSync` ignores an update while dirty; Task 5 integration `typing survives a refresh of another file`.
2. **A CRLF file is typed into in the tab:** only the typed lines show as changed and the file keeps CRLF on disk. Test: Task 1 `writeText keeps CRLF`; Task 5 integration `typing in a CRLF file keeps CRLF`.
3. **A UTF-16 (BOM) file is typed into:** bytes stay UTF-16 with BOM. Test: Task 1 `writeText keeps UTF-16 LE with BOM`.
4. **Theme switched with the tab open:** colors change, scroll position and current change survive. Test: Task 5 integration `theme change rebuilds the page and keeps the current change`.
5. **A large file (6,000 lines, ≈250,000 characters):** the editor mounts and colors it; the host stays responsive. Test: Task 4 integration `large file mounts and is colored`.

---

### Task 1: Store writes the user's text without save hooks

**Files:**
- Modify: `src/store/store.ts` (new public method next to `acceptHunk`)
- Test: `test/unit/store.test.ts`

**Interfaces:**
- Produces: `ReviewStore.writeText(relPath: string, text: string): Promise<void>` — writes `text` to the file in the file's current encoding (utf8 as text, UTF-16 LE/BE with BOM via `toDisk(text, enc)`), with `retryTransient`, on the store's op chain (serialized with Keep / Undo), **not** refused while `running` (it is the user's own typing). Throws `BaselineUnavailableError` when the file has no baseline, and refuses (`Error('not a text file')`) for binary or deleted files. Refreshes the store afterwards.

- [ ] **Step 1: Write the failing tests** in `test/unit/store.test.ts`:
  - `writeText writes the text and the change shows as a hunk`: baseline `'a\nb\n'`, current `'a\nB\n'`; `await store.writeText('a.txt', 'a\nB\nc\n')`; expect `read(proj,'a.txt') === 'a\nB\nc\n'` and `file('a.txt')!.hunks` has length 1 with `curLines` `['B\n','c\n']`.
  - `writeText keeps CRLF`: baseline `'a\r\nb\r\n'`, current `'a\r\nB\r\n'`; `writeText('k.txt', 'a\r\nB\r\nx\r\n')`; expect bytes `'a\r\nB\r\nx\r\n'`.
  - `writeText keeps UTF-16 LE with BOM`: write `encodeText('a\nb\n','utf16le')`, capture, write `encodeText('a\nB\n','utf16le')`, refresh; `writeText('u.txt','a\nC\n')`; expect `readBuf(proj,'u.txt')` equals `encodeText('a\nC\n','utf16le')`.
  - `writeText works while Claude is running`: `await writeState(storageDir, true)`; `writeText` resolves and the file changes.
  - `writeText refuses a binary file`: binary baseline + binary current; expect rejection.

- [ ] **Step 2: Run** `npx vitest run test/unit/store.test.ts` — Expected: the five new tests FAIL (`store.writeText is not a function`).

- [ ] **Step 3: Implement `writeText`** in `src/store/store.ts`: on `this.opChain` like `mutate` but without the `ReviewLockedError` check; `loadLive(relPath)` for `a.enc`, `a.isBinary`, `a.status`; write with `fsp.writeFile(abs, toDisk(text, a.enc))` wrapped in `retryTransient` (direct file write: no `TextDocument.save`, so no save participants); then `refresh()`.

- [ ] **Step 4: Run** `npx vitest run test/unit/store.test.ts` — Expected: PASS.

- [ ] **Step 5: Commit** `feat(store): writeText for typing from the review tab`

---

### Task 2: Page navigation and key parsing (pure)

**Files:**
- Create: `src/webview/review/nav.ts`, `src/webview/review/keys.ts`
- Test: `test/unit/reviewNav.test.ts`, `test/unit/reviewKeys.test.ts`

**Interfaces:**
- Produces (`nav.ts`):
  - `type ChangeRef = { folderKey: string; relPath: string; hunkId: string }`
  - `changeKey(c: ChangeRef): string` — `JSON.stringify([folderKey, relPath, hunkId.split(':').pop()])` (same identity as today's page script: the content hash, not the line numbers).
  - `keysAfter(order: ChangeRef[], from: { folderKey: string; relPath: string; hunkId?: string }): string[]` — keys of the changes after `from` in page order: after that change when `hunkId` is given, after the whole file otherwise.
  - `nextIndex(order: ChangeRef[], after: string[]): number` — index of the first key of `after` still in `order`; `0` when none.
  - `wrapStep(current: number, delta: 1 | -1, count: number): number` — `(current + delta + count) % count`; `0` when `count === 0`.
- Produces (`keys.ts`): `parseKey(key: string, mac: boolean): { ctrlCmd: boolean; winCtrl: boolean; alt: boolean; shift: boolean; key: string } | undefined` — `ctrl` maps to `ctrlCmd` off macOS and to `winCtrl` on macOS; `cmd` maps to `ctrlCmd`; `key` is the last segment upper-cased (`'Y'`, `'F5'`); `undefined` for chords (a space) or empty input.

- [ ] **Step 1: Write the failing tests:**
  - `keysAfter` for a hunk returns only later changes, in order, across files; for a file (no `hunkId`) skips that file's own changes.
  - `nextIndex` returns the index of the first surviving key; `0` when every key is gone.
  - `wrapStep(15, 1, 16) === 0`, `wrapStep(0, -1, 16) === 15`, `wrapStep(0, 1, 0) === 0`.
  - `parseKey('ctrl+alt+y', false)` → `{ ctrlCmd: true, winCtrl: false, alt: true, shift: false, key: 'Y' }`; `parseKey('ctrl+alt+y', true)` → `winCtrl: true, ctrlCmd: false`; `parseKey('shift+alt+f5', false).key === 'F5'`; `parseKey('ctrl+k ctrl+y', false) === undefined`.

- [ ] **Step 2: Run** `npx vitest run test/unit/reviewNav.test.ts test/unit/reviewKeys.test.ts` — Expected: FAIL (modules missing).

- [ ] **Step 3: Implement** both modules. No DOM, no Monaco imports.

- [ ] **Step 4: Run** the same command — Expected: PASS.

- [ ] **Step 5: Commit** `feat(review): page navigation and key parsing`

---

### Task 3: Per-file typing sync (pure)

**Files:**
- Create: `src/webview/review/sync.ts`
- Test: `test/unit/reviewSync.test.ts`

**Interfaces:**
- Produces: `class FileSync` with
  - `localChange(): void` — the user typed (marks unsent).
  - `takeSend(): number` — the user's text is being sent now; returns the new sequence number (1, 2, …) and clears unsent.
  - `accept(update: { ack: number }): boolean` — records `ack`; returns `true` when the page may put the update's text into the editor (`!unsent && ack >= sent`), `false` otherwise.
  - `get busy(): boolean` — `unsent || ack < sent` (pills of this file are disabled while busy).

- [ ] **Step 1: Write the failing tests:** fresh `FileSync` accepts `{ack:0}`; after `localChange()` it rejects `{ack:0}` and is busy; after `takeSend()` returns `1` it still rejects `{ack:0}` and is busy; then accepts `{ack:1}` and is not busy; `localChange()` after `takeSend()` keeps rejecting `{ack:1}` until the next `takeSend()` (`2`) is acknowledged.

- [ ] **Step 2: Run** `npx vitest run test/unit/reviewSync.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement** `FileSync`.

- [ ] **Step 4: Run** — Expected: PASS.

- [ ] **Step 5: Commit** `feat(review): per-file typing sync`

---

### Task 4: The page draws every file with Monaco (read-only first)

**Files:**
- Create: `src/webview/review/monacoAdapter.ts`, `src/webview/review/page.ts`, `src/webview/review/protocol.ts`
- Modify: `src/ui/overviewModel.ts` (keep `buildOverviewModel`, header / top / bar rendering and STYLE; replace diff-row rendering with `buildPageFiles`; replace `renderOverviewHtml` with the page skeleton), `src/ui/overview.ts` (send `init` / `update` with page files; `pageAssets` per language; drop `PageHighlighter` use), `src/ui/highlight.ts` (`pageAssets(langs: string[], source)` returning one theme and the grammars for several languages), `esbuild.mjs` (entry `src/webview/review/page.ts` → `dist/review.js` + `dist/review.css`, `loader: { '.ttf': 'dataurl' }`; worker entry unchanged → `dist/editWorker.js`), `.vscodeignore` (`!dist/review.js`, `!dist/review.css`, `!dist/editWorker.js`), `package.json` (`"monaco-editor": "0.58.0"` exact)
- Test: `test/unit/overviewModel.test.ts`, `test/integration/overview.test.ts`

**Interfaces:**
- Produces (`protocol.ts`, imported by host and page):
  - `interface PageHunk { id: string; curStart: number; curCount: number; baseCount: number }` (0-based `curStart`)
  - `interface PageFile { folderKey: string; relPath: string; status: 'added' | 'modified' | 'deleted'; kind: 'text' | 'binary' | 'unavailable'; lang: string; baseText: string; text: string; hunks: PageHunk[]; head: string /* header HTML */ }`
  - Host → page: `{ type: 'init'; files: PageFile[]; top: string; bar: string; running: boolean; keys: OverviewKeys; theme: object; langs: unknown[]; worker: string }`, `{ type: 'update'; files: PageFile[]; top: string; bar: string; running: boolean; acks: Record<string, number> }` (acks keyed by `folderKey + '\u0000' + relPath`; Task 5 fills them)
  - Page → host: `ready`, `probe` (below), and today's `open` / `accept` / `reject` / `acceptAll` / `rejectAll` / `keepHunk` / `undoHunk` messages unchanged.
  - Probe: `{ type: 'probe'; files: { relPath: string; editor: boolean; readOnly: boolean; pills: string[]; pillLines: number[] /* 1-based line each pill row follows */ }[]; background: string; codicon: boolean; colored: boolean }` — `background` = computed editor background color, `codicon` = `document.fonts.check('16px codicon')`, `colored` = at least one token span with a non-default color in a mounted editor. Host keeps the last one as `lastProbe` (exposed to tests as today).
- Produces (`monacoAdapter.ts`), the only Monaco importer:
  - `initMonaco(opts: { theme: object; langs: unknown[]; worker: string }): Promise<void>` — worker via blob `importScripts`, shiki highlighter (JS regex engine, `forgiving: true`), `monaco.languages.register` for each loaded language, `shikiToMonaco`. Theme name is the theme object's `name`.
  - `createFileEditor(el: HTMLElement, file: PageFile, readOnly: boolean): FileEditor`
  - `interface FileEditor { setTexts(baseText: string, text: string): void /* minimal replace for text */; getText(): string; setReadOnly(ro: boolean): void; setPills(hunks: PageHunk[], render: (h: PageHunk) => HTMLElement): void; markCurrent(hunkId: string | undefined): void; pillTop(hunkId: string): number | undefined /* px from el top */; onDidType(cb: () => void): void; onHeight(cb: (px: number) => void): void; addKey(k: ReturnType<typeof parseKey>, run: () => void): void; dispose(): void }`
- Consumes: `buildOverviewModel` (existing), Task 2 `nav.ts`.

Page behavior in this task: sections keyed by `folderKey + '\u0000' + relPath`; header from `file.head`; `kind === 'text'` gets an editor (created when the section is within 1,500 px of the viewport, `IntersectionObserver`; before that a placeholder `max(1, lines) * lineHeight` tall); `binary` / `unavailable` show today's notes; `deleted` editors are read-only; pills after each hunk's last current line (`curStart + curCount`), built from today's pill markup; the floating bar, `i/N`, previous / next and the jump-after-action use Task 2. Editors are read-only in this task (editing comes in Task 5). Removed: diff-row rendering, `PageHighlighter` use in the tab.

- [ ] **Step 1: Write the failing unit tests** (`test/unit/overviewModel.test.ts`): `buildPageFiles` returns `kind: 'binary'` for a binary file, `kind: 'unavailable'` when `baseText` is undefined, `lang: 'python'` for `x.py`, `hunks[i].curCount` equal to `curLines.length`, and a `head` containing `Undo File` / `Keep File` (`Restore File` / `Delete File` for deletions). Replace tests that assert diff-row HTML.

- [ ] **Step 2: Write the failing integration tests** (`test/integration/overview.test.ts`):
  - `each pending text file mounts an editor with one pill per hunk`: two modified files; wait for `api.overview.probe()` to list both with `editor: true` and `pills` equal to the store's hunk ids.
  - `pills sit after each change's last line`: one file with a one-line edit, a pure insertion, a pure deletion and two adjacent edits; probe `pillLines[i] === hunk.curStart + hunk.curLines.length` for every store hunk (for the deletion: the line it was deleted after).
  - `added file is one green change with one pill`: probe `pills.length === 1`.
  - `binary file shows no editor`: probe entry `editor: false`.
  - `deleted file is read-only`: probe entry `readOnly: true`.
  - `theme colors and icons apply`: probe `background` equals the active theme's `editor.background` color (rgb form), `codicon === true`, `colored === true` for a `.ts` file.
  - `large file mounts and is colored`: a 6,000-line `.ts` file (≈250,000 chars) modified on one line; probe shows `editor: true`, `colored: true` within 15 s.
  Update the existing tests in that file that read `overview.html()` for diff content to use the probe instead.

- [ ] **Step 3: Run** `npx vitest run test/unit/overviewModel.test.ts` and `npm run test:int` (or `MOCHA_GREP="review overview tab" npm run test:int`) — Expected: new tests FAIL.

- [ ] **Step 4: Implement** the files above. Import `monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css` in the adapter so the icon font is bundled.

- [ ] **Step 5: Run** both commands — Expected: PASS. Also `npx tsc --noEmit -p tsconfig.json` clean.

- [ ] **Step 6: Commit** `feat(review): review tab draws each file with a Monaco inline diff`

---

### Task 5: Typing in the tab edits the file

**Files:**
- Modify: `src/webview/review/page.ts`, `src/webview/review/monacoAdapter.ts` (editable modified side), `src/ui/overview.ts`
- Test: `test/integration/overview.test.ts`

**Interfaces:**
- Consumes: Task 1 `ReviewStore.writeText`, Task 3 `FileSync`, Task 4 protocol.
- Produces: page → host `{ type: 'edit'; folderKey: string; relPath: string; seq: number; text: string }` and `{ type: 'save'; folderKey: string; relPath: string }`; host fills `update.acks`. Test-only page message (host → page) `{ type: 'drive'; folderKey: string; relPath: string; action: 'type'; line: number; text: string }` that inserts `text` at the start of 1-based `line` through the adapter, as typing would.

Behavior:
- Page: `onDidType` → `FileSync.localChange()`, 120 ms debounce → `takeSend()` → `edit`. `update` per file: `accept({ ack })` true → `setTexts`, `setPills`; false → keep the editor text, refresh pills' disabled state only. Pills disabled while `busy` or `running`. When `running` turns true: send unsent typing at once, then `setReadOnly(true)`. `Ctrl+S` in an editor → `save`.
- Host: `edit` → if the file's `TextDocument` is open and dirty, apply a minimal `WorkspaceEdit` to it (no save); else `store.writeText(relPath, text)`. Record `ack[file] = seq` before applying. Edits per file are applied in order (promise queue). `keepHunk` / `undoHunk` / `accept` / `reject` wait for that file's queue first. `save` → `TextDocument.save()`.
- Visibility: a file the user edited in the last 3 s stays on the page (empty pills, header disabled) even if the store no longer lists it, and the 1.5 s auto-close waits until no such file remains.
- Theme: on `onDidChangeActiveColorTheme` the host rebuilds the page HTML; the page restores `scrollY` and the current change key from `vscode.getState()`.

- [ ] **Step 1: Write the failing integration tests:**
  - `typing reaches the file`: drive `type` on line 1 with `'// hi\n'`; wait until `read(rel)` starts with `'// hi\n'`; the store lists a hunk containing that line.
  - `keep through the page after typing uses the new hunks`: type, then post `keepHunk` for the probe's first pill; baseline updated, file not pending if that was its only change.
  - `typing survives a refresh of another file`: drive `type` on file A, immediately post `keepHunk` on file B; after settle, file A contains the typed text.
  - `typing in a CRLF file keeps CRLF`: CRLF fixture; drive `type`; file bytes contain no bare `\n`; store lists exactly one hunk.
  - `editors are read-only while Claude runs`: `writeState(storage(), true)`; probe `readOnly: true` for every file; `writeState(false)` → `readOnly: false`.
  - `theme change rebuilds the page and keeps the current change`: set current change to the second one (post `next`), switch `workbench.colorTheme` to `Default Light Modern`; probe `background` changes; probe reports the same current change key (add `current: string` to the probe).
  - `no format-on-save while typing`: set `editor.formatOnSave: true` for the workspace with a `.json` file, drive `type` adding badly-indented text; the file on disk contains the text exactly as typed.

- [ ] **Step 2: Run** `MOCHA_GREP="review overview tab" npm run test:int` — Expected: new tests FAIL.

- [ ] **Step 3: Implement** the behavior above.

- [ ] **Step 4: Run** the same command — Expected: PASS. `npx vitest run` and `npx tsc --noEmit -p tsconfig.json` clean.

- [ ] **Step 5: Commit** `feat(review): type in the review tab; edits go to the file`

---

### Task 6: Review shortcuts inside the editors

**Files:**
- Modify: `src/webview/review/page.ts`, `src/webview/review/monacoAdapter.ts`
- Test: `test/integration/overview.test.ts`

**Interfaces:**
- Consumes: Task 2 `parseKey`, `FileEditor.addKey`. The host already sends `keys: OverviewKeys` (labels from `package.json` keybindings via `keyFor`); add `mac: boolean` to `init`.
- Produces: test-only `drive` action `'key'` with `{ command: 'keep' | 'undo' | 'next' | 'prev' }` that runs the handler bound to that key in the focused editor.

Behavior: each editor binds `keys.keep` → keep current change, `keys.undo` → undo current change, `keys.next` / `keys.prev` → wrap-step and reveal the current pill (scroll the page so the pill row is centered). Outside editors the page's existing document key handler stays.

- [ ] **Step 1: Write the failing integration tests:** `next wraps from the last change to the first` (drive `key next` N times from 1/N; probe `current` is the first change's key); `keep key in an editor keeps the current change` (store hunk count drops by one).

- [ ] **Step 2: Run** `MOCHA_GREP="review overview tab" npm run test:int` — Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run** — Expected: PASS.

- [ ] **Step 5: Commit** `feat(review): review shortcuts work inside editors`

---

### Task 7: Remove the old renderer and the spike; docs; package

**Files:**
- Delete: `src/ui/diffRows.ts`, `test/unit/diffRows.test.ts`, `src/ui/editPanel.ts`, `src/webview/editPage.ts`
- Modify: `src/ui/highlight.ts` (delete `PageHighlighter`, the cache and the 150K / 8,000-line / 1,000-char limits; keep `loadVsCodeTheme`, `languageFor`, `parseJsonc`, `pageAssets`), `test/unit/highlight.test.ts` (drop `PageHighlighter` tests), `src/extension.ts` (drop `EditPanel` and `claudeReview.editTest`), `package.json` (drop the `claudeReview.editTest` command; version `0.2.0`), `esbuild.mjs` (drop the `editPage` entry), `.vscodeignore` (drop `editPage.*`), `README.md` (Review tab section: editable editors, your typing joins the pending diff, no size limit for colors, Ctrl+S runs save hooks while auto-written typing does not; remove the 150,000-character note), `CHANGELOG.md` (`## 0.2.0` entry)

- [ ] **Step 1: Delete and edit** as listed.

- [ ] **Step 2: Run** `npx tsc --noEmit -p tsconfig.json`, `npx vitest run`, `npm run test:int` — Expected: all clean / PASS. `grep -rn "monaco-editor" src | grep -v "src/webview/review/monacoAdapter.ts"` — Expected: no output (only the adapter imports Monaco).

- [ ] **Step 3: Package** `npm run package` — Expected: `claude-review-0.2.0.vsix`; `unzip -l` lists `dist/review.js`, `dist/review.css`, `dist/editWorker.js` and no `dist/editPage.*`.

- [ ] **Step 4: Manual check in Cursor** (user): install the `.vsix`, have Claude edit two files, confirm colors, pills, typing, Keep / Undo, shortcuts in an editor, theme switch.

- [ ] **Step 5: Commit** `feat: 0.2.0 editable review tab; remove the read-only renderer`
