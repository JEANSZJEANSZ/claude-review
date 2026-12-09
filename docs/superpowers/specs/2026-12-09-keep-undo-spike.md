# Decision (user, 2026-12-09): (a)

Inlay chips + editor title buttons + `Claude i/N` status item; CodeLens removed from the default.
Fallback (controller ruling): when `editor.inlayHints.enabled` is `off` or `offUnlessPressed` for the
file, or `claudeReview.controls` = `"codelens"`, show the old CodeLens instead, so there is always a
clickable control. "All" title buttons read `Undo All` / `Keep All`.

# Keep / Undo controls spike (Task 15c, Step 1)

Branch `spike/keep-undo`, commit 1852083 (throwaway, not merged). Files: `src/ui/inlayChips.ts`, `src/extension.ts`, `package.json`, `test/integration/chips.test.ts`.

## What the spike does

- `InlayHintsProvider` for `file` URIs. One hint per hunk at the end of the hunk's last line (pure deletion: the line at `curStart`, clamped), `paddingLeft: true`. Label parts: `Undo Ctrl+Alt+N` -> `claudeReview.rejectHunk(relPath, hunkId, folderUri)`, a plain space part, `Keep Ctrl+Alt+Y` -> `claudeReview.acceptHunk(...)` (same args as the CodeLens). No hints for binary or deleted files or while Claude runs. Refreshes on every store change.
- `editor/title` navigation buttons for `fileHasHunks && !running`: prevHunk, nextHunk, rejectAll, acceptAll (added to the existing acceptFile/rejectFile buttons; titles are still "Reject All"/"Accept All", not "Undo All"/"Keep All").
- Second status bar item `Claude i/N` (hunk at cursor / hunks in active file), click = next hunk. Hidden when no review editor is active.
- CodeLens and hover are untouched (spike runs alongside them).

## Automated checks (all pass, `npm run test:int`: 76 passing)

`test/integration/chips.test.ts`: opens a review diff via `claudeReview.openFile`, then `vscode.executeInlayHintProvider` returns 2 hints (lines 0 and 3) with parts Undo/Keep carrying the right command ids and identical args; status text is `Claude 1/2`; running the Keep command from the hint drops it to `Claude 1/1`; the four title-menu `when` clauses equal `claudeReview.fileHasHunks && !claudeReview.running`. Not covered (needs a real UI): rendering, click behavior.

## API notes (from `@types/vscode` 1.90 `index.d.ts`)

- `InlayHintLabelPart.command` (lines 5547-5552): "The editor renders parts with commands as clickable links." The docs do not say whether a plain click or Ctrl/Cmd+click triggers it. In VS Code's implementation, my recollection (unverified here) is that a plain left click on a part with a command runs it, while parts with a `location` use Ctrl/Cmd+click for go-to-definition. The spike uses `command` only, no `location`. Verify in the manual checklist.
- `InlayHintLabelPart.tooltip` (5521-5526) exists; could carry the full shortcut text.
- `InlayHint.paddingLeft` (5609) pads the chip from the code.
- The docs say nothing about inlay hints in diff editors. The modified side is a normal `file:` text editor, so the provider should be called for it (NOT confirmed: the test calls the provider directly; whether the diff editor renders the hints is checklist row 1). The original side is a `claude-review:` document and gets no hints (the provider is registered for `file` only).
- Hint colors come from theme keys `editorInlayHint.*`; both chips look the same.
- `editor.inlayHints.enabled` values `on | off | onUnlessPressed | offUnlessPressed`. With `off` or `offUnlessPressed` the chips are hidden (offUnlessPressed: shown only while Ctrl+Alt is held), so chips would not be a dependable default for those users. Keep CodeLens as a fallback or document this.

## Manual checklist (run with F5 "Run Claude Review", in VS Code AND Cursor)

Make Claude (or a hook simulation) change a file in 2+ places, open its review tab.

| Check | VS Code | Cursor |
|---|---|---|
| 1. Chips `Undo Ctrl+Alt+N` / `Keep Ctrl+Alt+Y` render at the end of each change on the modified side of the inline diff | | |
| 2. Single plain click on a chip runs the command (no Ctrl) | | |
| 3. `editor.inlayHints.enabled` = `on`: chips visible | | |
| 3b. `offUnlessPressed`: what shows, and does Ctrl+Alt reveal them | | |
| 3c. `off`: chips hidden (expected) | | |
| 4. Title buttons (prev, next, reject all, accept all, plus file buttons) visible on the diff tab | | |
| 5. Status item `Claude i/N` shows and follows the cursor | | |
| 6. Chips do not flicker or jump while typing in the file | | |
| 7. Chip legible next to long lines / with word wrap | | |

Screenshots: attach one per row.

## Decision for the user

(a) chips + title buttons, remove CodeLens; (b) chips and CodeLens both; (c) keep CodeLens only.
