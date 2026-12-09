# Review Overview Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a Claude turn ends with pending changes, open one `Claude Review` editor tab listing every touched file (edited/created/deleted) with per-file and global Accept/Reject; clicking a file opens its inline diff beside the list. Also fix the hunk-at-cursor miss on the lens line.

**Architecture:** A `WebviewPanel` (`src/ui/overview.ts`) renders a view model built from `StoreSet.pending()` and re-renders on `StoreSet.onDidChange`. Webview buttons post messages that run the existing `claudeReview.*` commands, so locks, confirmations and stale checks stay in one place. A small watcher on `StoreSet.running` opens the panel on the true→false transition.

**Tech Stack:** TypeScript 5, VS Code API `^1.90.0` (`window.createWebviewPanel`), mocha integration tests via `@vscode/test-cli`, vitest for pure functions.

**Spec:** `docs/superpowers/specs/2026-12-08-review-overview-tab-design.md` (amends `2026-12-08-claude-review-panel-design.md` §7.4 and Task 13 of `2026-12-08-claude-review-panel.md`).

## Global Constraints

- Never write anything inside the user's workspace except `.claude/settings.local.json` (hook entries only).
- The overview is a view over `ReviewStore` via `StoreSet`; it holds no review state of its own.
- Every action goes through the existing commands `claudeReview.acceptFile`, `claudeReview.rejectFile`, `claudeReview.acceptAll`, `claudeReview.rejectAll`, `claudeReview.openFile`.
- At most one overview panel exists; opening again reveals and refreshes it.
- Auto-open only on the `running` true→false transition with ≥1 pending file, and only when setting `claudeReview.openOverviewOnStop` (boolean, default `true`) is true. Never mid-turn.
- Tab title `Claude Review`. Command `claudeReview.openOverview`, title `Claude Review: Open Review Tab`.
- Colors from theme: webview CSS variables (`--vscode-*`); badges use `gitDecoration.addedResourceForeground` / `modifiedResourceForeground` / `deletedResourceForeground` via `--vscode-gitDecoration-…`.
- Webview: `enableScripts: true`, a CSP with a nonce, no remote resources.

## Review Focus

1. **Running lock in the tab** — clicking a button while Claude is running must not mutate anything (buttons disabled, and commands already refuse). Test in Task 2.
2. **Reject on an added file from the tab** — must still show the "it will be deleted" confirmation (comes free via `claudeReview.rejectFile`). Test in Task 2.
3. **Multi-root same relPath** — two folders each with `a.txt`: a row action must hit the right folder. Test in Task 2.
4. **No re-open loop** — a store refresh with `running` staying false, or the user closing the tab, must not reopen it; only a fresh true→false transition does. Test in Task 2.
5. **Panel disposed while a refresh is pending** — no `Webview is disposed` error. Test in Task 2.

---

### Task 1: Lens line counts as part of the hunk above it

**Files:**
- Modify: `src/ui/hunkView.ts` (`hunkAtCursor`)
- Test: `test/integration/hunks.test.ts`

**Interfaces:**
- Consumes: `hunkStartLine` / lens placement from `src/ui/codeLens.ts` (lenses sit on the first unchanged line after a hunk; on the hunk's first line when it ends at EOF).
- Produces: `HunkView.hunkAtCursor(ref)` returns, in order: the hunk containing the cursor line; else the hunk whose lens line equals the cursor line (the line `curStart + curLines.length`, i.e. first line after the hunk); else the nearest hunk below; else `undefined`.

- [ ] **Step 1: Write failing tests** in `hunks.test.ts`:
  - `no-arg rejectHunk with the cursor on a hunk's lens line rejects that hunk` — baseline `'1\n2\n3\n4\n'`, current `'X\n2\n3\n4\n'`; cursor on line 1 (the lens line under hunk 0); run `claudeReview.rejectHunk` with no args; assert disk `'1\n2\n3\n4\n'`.
  - `pure deletion: cursor on the lens line rejects it` — baseline `'1\n2\n3\n'`, current `'1\n3\n'`; cursor on line 1; reject; assert disk `'1\n2\n3\n'`.
  - Existing `cursor below the last hunk does nothing` stays green (cursor two or more lines below).
- [ ] **Step 2:** `npm run test:int` → the two new tests FAIL ("No pending Claude hunk here.").
- [ ] **Step 3:** Implement the lookup order above in `hunkAtCursor`.
- [ ] **Step 4:** `npm run test:int` → PASS.
- [ ] **Step 5: Commit** `fix(ui): hunk shortcuts act on the hunk whose lens line has the cursor`

### Task 2: Overview tab, auto-open on Stop

**Files:**
- Create: `src/ui/overview.ts`, `src/ui/overviewModel.ts`, `test/unit/overviewModel.test.ts`, `test/integration/overview.test.ts`
- Modify: `src/extension.ts` (create panel controller + stop watcher, add to `_test`), `src/ui/commands.ts` (register `claudeReview.openOverview`), `src/ui/statusBar.ts` (click → `claudeReview.openOverview`), `package.json` (command, setting, `menus.view/title` button `$(list-flat)` on `claudeReview.files`, `when: view == claudeReview.files && claudeReview.hasPending`)

**Interfaces:**
- Consumes: `StoreSet` (`pending(): PendingRef[]`, `running: boolean`, `onDidChange`), `PendingRef { folder, store, file }`, commands above (file commands take the same argument the tree passes — check `resolveTarget` in `commands.ts`; pass `{ relPath, folderKey }` only if `resolveTarget` already accepts it, otherwise extend `resolveTarget` to accept `{ relPath: string; folderKey: string }`).
- Produces:
  - `overviewModel.ts` (pure, no `vscode` import):
    ```ts
    export interface OverviewRow { folderKey: string; folderName: string; relPath: string;
      status: 'added' | 'modified' | 'deleted'; added: number; removed: number; isBinary: boolean }
    export interface OverviewModel { running: boolean; fileCount: number; changeCount: number;
      groups: { folderName: string; rows: OverviewRow[] }[] }   // one group per folder, rows sorted by relPath
    export function buildOverviewModel(running: boolean,
      files: { folderKey: string; folderName: string; file: PendingFile }[]): OverviewModel
    export function renderOverviewHtml(model: OverviewModel, nonce: string, cspSource: string): string
    ```
    `added`/`removed` = sums of `curLines.length` / `baseLines.length` over hunks; `changeCount` = total hunks; folder name headers shown only when there is more than one group. Empty model renders `All changes reviewed.`; `running` renders `Claude editing…` and every button `disabled`.
  - `overview.ts`: `class OverviewPanel implements vscode.Disposable { constructor(set: StoreSet); show(): void; readonly isOpen: boolean; dispose(): void }` and `watchStop(set: StoreSet, panel: OverviewPanel): vscode.Disposable`.
  - Webview → extension messages: `{ type: 'open' | 'accept' | 'reject', folderKey, relPath }`, `{ type: 'acceptAll' | 'rejectAll' }` → `executeCommand` of the matching command. `open` runs `claudeReview.openFile` with the diff placed in `ViewColumn.Beside` (add an optional `{ viewColumn }` to `HunkView.show` opts if needed).
  - When the panel is open and the model goes from non-empty to empty, render `All changes reviewed.` and dispose the panel 1500 ms later (cancel if it becomes non-empty again).

- [ ] **Step 1: Write failing unit tests** (`overviewModel.test.ts`):
  - `rows sorted by relPath with counts` — modified file with hunks (2 added, 1 removed lines) → row `{ status: 'modified', added: 2, removed: 1 }`; `changeCount` = hunk count.
  - `binary row` — `isBinary: true` → rendered HTML contains `binary`, no `+`/`−` counts.
  - `single folder has no folder header; two folders do`.
  - `running disables buttons` — `renderOverviewHtml` output has `disabled` on every `<button` and contains `Claude editing…`.
  - `empty model renders All changes reviewed.`
  - `html escapes paths` — relPath `a<b>.ts` appears as `a&lt;b&gt;.ts`.
  - `csp uses nonce` — output contains `nonce-<nonce>` and every `<script` has `nonce="<nonce>"`.
- [ ] **Step 2: Write failing integration tests** (`overview.test.ts`; reuse `simulateClaude` / `waitFor` from `panel.test.ts`):
  - `opens on Stop when pending` — `writeState(true)`, simulate edit + create, `writeState(false)` → panel open, title `Claude Review`.
  - `does not open on Stop when nothing pending`.
  - `does not open when openOverviewOnStop is false`.
  - `does not reopen after user closes it without a new turn` — close, trigger a store refresh → still closed.
  - `single instance` — `openOverview` twice → one `Claude Review` tab.
  - `open message opens the inline diff beside` — post `{type:'open'}` via `_test` hook → a `claude-review:` diff tab exists in a different view column.
  - `accept message accepts the file`; `reject on added file asks to confirm` (stub `showWarningMessage`, assert called with the "will be deleted" text).
  - `multi-root: accept targets the right folder` (if the integration workspace is single-root, simulate with two `PendingRef`s via the `folderKey` path and assert only that folder's store changed).
  - `buttons do nothing while running` — `writeState(true)`, post `accept` → file unchanged.
  - `closes after last file resolved`; `dispose during pending refresh throws nothing`.
  Expose `_test.overview` = `{ panel, post(msg) }` from `activate()`.
- [ ] **Step 3:** `npm test` and `npm run test:int` → new tests FAIL.
- [ ] **Step 4:** Implement `overviewModel.ts`, then `overview.ts`, wiring, `package.json` contributions (setting `claudeReview.openOverviewOnStop`: `"type": "boolean", "default": true, "description": "Open the Claude Review tab when Claude finishes a turn with pending changes."`).
- [ ] **Step 5:** `npm test` and `npm run test:int` → PASS, output pristine.
- [ ] **Step 6: Commit** `feat(ui): review overview tab opens when Claude finishes`

---

**Effect on the original plan:** Task 13 drops its Stop notification and `claudeReview.autoOpenOnStop` setting; the rest of Task 13 is unchanged.
