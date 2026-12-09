# Claude Review Panel — Design

Date: 2026-12-08
Status: Draft, awaiting approval

## 1. Intent

Claude Code writes edits straight to disk. Its only review mode ("Ask before edits") approves one edit or one whole file at a time, which is hard to review. We want Cursor-style **batch review**: Claude finishes all its work, then the user reviews every change across every file in one place, and accepts or rejects per hunk, per file, or all at once.

Success = after a Claude task touching N files, the user can see exactly what changed, and keep or undo any part of it in a few clicks, without git.

## 2. Goals

- G1. Track every file Claude changes with its file tools (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`).
- G2. Review panel listing all pending files. New files shown green, modified files shown with a modified marker and hunk count.
- G3. In the editor, highlight only the lines that changed (added = green, removed = red). New files: all lines green.
- G4. Per-hunk **Accept** / **Reject**. Per-file **Accept File** / **Reject File**. Global **Accept All** / **Reject All**.
- G5. Pending changes **accumulate across prompts** until reviewed. The diff is always against the file state before Claude first touched it since the last review.
- G6. Works in VS Code and Cursor, with the Claude Code CLI in the integrated terminal and with the Claude Code IDE extension.
- G7. Works in folders that are not git repos.

## 3. Non-goals

- Not a replacement for git or Claude Code checkpoints (`/rewind`).
- No approval *before* edits are written. Edits always apply first; Reject reverts.
- No JetBrains or terminal-only (no editor) support.
- MVP does not track files changed by the `Bash` tool (`sed`, `rm`, `mv`, codegen). See M7.

## 4. Anti-goals (failure even if it "works")

- Losing user data: a Reject that restores the wrong content, or an Accept that silently drops a hunk.
- Polluting the user's repo (files in the workspace, git commits, modified `.gitignore`).
- Review that is slower to use than "Ask before edits".
- Breaking or overwriting the user's existing Claude Code hooks/settings.

## 5. Constraints and decisions already made

- **Conflict rule: Claude wins.** No merge logic. The diff is always `baseline` vs current disk content. If the user edits a pending file mid-turn, their edits simply appear as part of the pending diff.
- **Apply-then-review**, same as Cursor.
- **Accumulating batch** (G5), same as Cursor.
- UX target: Cursor's review panel and inline hunk view.

## 6. Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. VS Code extension + Claude Code hooks + private per-file baselines** | Native editor UX in VS Code and Cursor. Hooks give exact moment before each edit. Needs a small install step for hooks. | **Chosen** |
| B. Standalone web/TUI review app reading a shadow git repo | Editor-independent, but review happens outside the editor. Nothing like Cursor's inline hunks. | Rejected: fails the UX goal |
| C. Extension only, watching file-system changes, no hooks | No install step, but cannot tell Claude's writes from the user's, and cannot capture the "before" content reliably (the write already happened). | Rejected: unreliable baselines risk data loss |

## 7. Architecture

```
Claude Code ──(hooks, JSON on stdin)──> hook.js (node, shipped in extension)
                                            │ writes
                                            ▼
                     ~/.claude-review/<sha1(projectDir)>/
                       baselines/<sha1(relPath)>.json   (one per pending file)
                       state.json                       ({ running: bool, updatedAt })
                                            │ fs.watch
                                            ▼
                     VS Code extension: Store → Diff engine → UI
                       (tree view, editor decorations, CodeLens, status bar)
```

### 7.1 Hook script (`hook.js`)

Registered in `<workspace>/.claude/settings.local.json`:

| Event | Matcher | Action |
|---|---|---|
| `UserPromptSubmit` | — | `state.json.running = true` |
| `PreToolUse` | `Write\|Edit\|MultiEdit\|NotebookEdit` | Capture baseline for the target file if none exists |
| `Stop` | — | `state.json.running = false` |

- Project root: `CLAUDE_PROJECT_DIR` env var (not `cwd`, which can change).
- Target path: `tool_input.file_path` (or `notebook_path` for `NotebookEdit`). Ignore paths outside the project root.
- Baseline file is created with exclusive-create (`wx`). First writer wins, so parallel tool calls need no lock, and a later edit never overwrites the original baseline.
- Baseline record: `{ relPath, existed: bool, encoding, eol, isBinary, content (utf8 or base64) }`.
- Hook must always exit 0 and never block Claude. Errors go to `~/.claude-review/<id>/hook.log`.
- Field names in hook input must be verified against current Claude Code docs in M1.

### 7.2 Store (extension)

- Watches the storage dir. Exposes `pendingFiles`, `running`, change events.
- A file is **pending** while a baseline exists and baseline content ≠ current content. When they become equal (all hunks resolved), delete the baseline.

### 7.3 Diff engine (pure TypeScript, no VS Code API)

- `computeHunks(baseline, current) -> Hunk[]` using line diff (`diff` npm package). Hunk = `{ id, baseStart, baseLines[], curStart, curLines[] }`.
- `acceptHunk`: apply the hunk to the **baseline** (baseline moves toward current). Disk untouched.
- `rejectHunk`: apply the reverse hunk to the **current file** (disk moves toward baseline). Write through `WorkspaceEdit` when the doc is open, so undo (Ctrl+Z) works.
- `acceptFile` = baseline := current. `rejectFile` = current := baseline; if `existed=false`, delete the file.
- `acceptAll` / `rejectAll` = loop over files.
- Preserve EOL style (CRLF/LF) and trailing newline exactly.
- Binary files: no hunks, file-level Accept/Reject only.

### 7.4 UI

- **Review view** (Activity Bar container "Claude Review"): tree of pending files grouped by folder. Title buttons: Accept All, Reject All. Row inline buttons: Accept File, Reject File. Click opens the file in review mode.
- **File decorations** (`FileDecorationProvider`, also visible in Explorer): new = green + badge `A`; modified = yellow + badge `M`.
- **Editor hunk view**: added lines green background, removed lines red, CodeLens above each hunk: `Accept | Reject`. Editor title actions: Accept File, Reject File, Previous/Next hunk.
- **Status bar**: `Claude Review: 3 files, 7 changes` → click reveals view. Shows `Claude editing…` while `running`.
- **Keybindings** (our own, rebindable): accept hunk, reject hunk, next/prev hunk, accept file, reject file.
- While `running = true`: all Accept/Reject actions disabled (avoids racing Claude's writes). View still updates live.
- On `Stop`: notification "Claude changed N files" with **Review** button.

### 7.5 Open UX decision (settled by spike in M4, user picks)

VS Code has no public API to insert virtual "removed" lines into a normal editor (Cursor does this with private APIs). Two options:

- **4a. Normal editor + decorations.** Added lines green; removed lines shown as a red marker on the line below plus hover with removed text. Edits happen in the real file. Closest to Cursor for additions, weaker for deletions.
- **4b. Built-in diff editor in inline mode** (`renderSideBySide: false`) against a virtual `claude-review:` baseline document. Shows red and green lines inline like Cursor. CodeLens on the modified side. Slightly different chrome from a normal editor.

My pick going in: **4b** for fidelity of deletions. The spike shows both on the same sample so the user decides.

## 8. Edge cases (must be handled by M6)

- Claude edits a file again after some hunks were accepted: baseline already includes accepted hunks, so only remaining + new hunks show.
- File deleted by the user while pending: treat as current = empty / missing; Reject restores it.
- File created by Claude then deleted by Claude before review: no diff, drop baseline.
- User edits a pending file during review: diff recomputes; Claude-wins rule unchanged.
- Unsaved dirty editor: reject writes via `WorkspaceEdit` and saves; never clobber silently.
- Large files (>1 MB): diff off main thread or show file-level only.
- Non-UTF8 encodings: treat as binary for MVP.

## 9. Install and uninstall

- Command **Claude Review: Enable for this workspace**: merges our three hook entries into `.claude/settings.local.json`, keeping all existing hooks. Shows the diff of the settings file before writing.
- Command **Claude Review: Disable**: removes only our entries (identified by the `hook.js` path).
- Hook command: `node "<extensionPath>/dist/hook.js" <event>`, quoted for Windows paths with spaces.
- Requires `node` on PATH (Claude Code already requires it).

## 10. Tech

TypeScript, esbuild bundle, `diff` npm package. Unit tests: vitest for diff engine, store and hook script. Integration tests: `@vscode/test-electron`. Packaged as `.vsix`, installed in both VS Code and Cursor.

## 11. Milestones (each ends with a user review)

| # | Milestone | You review |
|---|---|---|
| M0 | Scaffold: extension skeleton, build, test runners | Extension loads in VS Code and Cursor, tests pass |
| M1 | Capture: `hook.js` + Enable/Disable commands | Run Claude on a sample task; baseline files appear; settings merged cleanly |
| M2 | Diff engine: hunks, accept/reject hunk/file/all, EOL handling | Unit test suite, including data-safety cases |
| M3 | Review view: tree, file decorations, status bar, Accept All/Reject All, file-level actions | Full batch review works at file level |
| M4 | Spike 4a vs 4b → you pick → hunk view with per-hunk Accept/Reject, navigation, keybindings | The core Cursor-like experience |
| M5 | Turn lifecycle: running lock, Stop notification, live refresh | Behavior during and after a Claude turn |
| M6 | Edge cases from §8 | Scripted scenario checklist |
| M7 | (Optional) Bash coverage: shadow git snapshot at `UserPromptSubmit`, diff whole workspace at `Stop` | Changes from `sed`/`rm` appear in review |
| M8 | Package `.vsix`, README, install in VS Code + Cursor | Final install from scratch |

## 12. Calls made by Claude (please check)

- Storage outside the workspace (`~/.claude-review/`) to satisfy "no repo pollution".
- Hooks written to `.claude/settings.local.json` (personal, usually git-ignored) not `settings.json`.
- Accept/Reject disabled while Claude is running.
- Reject goes through `WorkspaceEdit` so Ctrl+Z can undo a reject.
- Bash-tool changes out of MVP scope (M7 optional).
- Own keybindings, not copies of Cursor's.

## 13. Left to the builder

Folder layout, exact keybinding chords, icon choices, colors (use theme `diffEditor.*` colors), test fixture design.
