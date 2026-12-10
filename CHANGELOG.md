# Changelog

## 0.2.3

- Review tab: after Keep or Undo, old Undo / Keep buttons no longer stay behind on the page. Clicking one gave
  "The file changed since this view was computed".

## 0.2.2

- Review tab: the Undo / Keep buttons under each change can be clicked again (the editor covered them).
- Review tab: Keep File / Undo File moves to the next item below, binary files included, instead of jumping
  to the top of the page.
- Review tab: moving to a change in a long file now lands on its buttons instead of the middle of the code.

## 0.2.1

- Test release for the update checker; no other changes.

## 0.2.0

- Review tab: every file is now an editor you can type in. Your typing joins the pending diff (green, with its
  own Undo / Keep), and Undo File / Undo All revert it too.
- Review tab: typing is written to the file after a short pause, without save hooks. `Ctrl+S` in the tab formats
  the file (when `editor.formatOnSave` is on) and saves it.
- Review tab: syntax colors work on files of any size; the 150,000-character limit is gone.
- Updates: Claude Review now checks for new versions and offers to install them (**Claude Review: Check for
  Updates**, setting `claudeReview.update.mode`).
- The extension ID is now `MarqoChocolate.claude-review`. Uninstall the old `local.claude-review` once.

## 0.1.4

- Review tab: after Keep or Undo, the next change below is highlighted, top to bottom. This also applies to
  Keep File / Undo File, including on binary files, which before jumped back to an unrelated change.
- Review tab: a change taller than the window now scrolls to its Undo / Keep buttons instead of its middle.
- Review tab: the previous / next buttons in the bottom bar show arrow icons instead of text characters.
- Review tab: next on the last change goes back to the first, and previous on the first goes to the last.
  `Alt+F5` / `Shift+Alt+F5` wrap the same way.
- `npm run package` now builds the extension first, so a package never contains stale code.

## 0.1.0

First packaged release.

- Batch review of Claude Code edits in VS Code and Cursor. Pending changes accumulate across prompts until
  reviewed; Claude's edit always wins (no merge).
- Tracks Claude's file tools (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`) exactly, and files changed through
  the `Bash` tool or the `PowerShell` tool (Windows) via a private shadow-git snapshot taken before the first
  shell call of a turn (`claudeReview.trackBash`, default on). Deleted files can be restored with Undo.
- `Claude Review` tab, opened when Claude finishes a turn with pending changes
  (`claudeReview.openOverviewOnStop`): every change as a red / green diff, syntax-colored with your active
  theme, with Undo / Keep per change, Open in Editor / Undo File / Keep File per file, and a floating bar with
  previous / next, `i/N`, Undo All and Keep All. Keyboard inside the page: `Ctrl+Alt+Y`, `Ctrl+Alt+N`,
  `Alt+F5` / `Shift+Alt+F5`. Opens as a tab in the current editor group.
- `Claude Review` view inside Claude Code's sidebar, next to the chat, while changes are pending:
  `N Files · Undo All · Keep All · Review` and the changed files with `+added −removed` counts.
- Inline diff editor with per-change Accept / Reject CodeLens and hover links, editor-title Previous / Next
  Change, Undo All, Keep All, Accept File, Reject File, and a `Claude i/N` status item. After Accept / Reject
  the review jumps to the next change, then the next file. Inline mode is applied while review tabs are open
  and restored on close.
- Sidebar `Changes` tree with per-file and Accept All / Reject All actions, and Explorer file decorations.
- Enable / Disable per workspace, with a preview of the `.claude/settings.local.json` change before writing.
- Stale-review Unlock after 30 minutes without Claude activity.
- Baselines and state stored under `~/.claude-review/`; nothing is written into the repository.
