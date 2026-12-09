# Decision (user, 2026-12-08): 4b — inline diff editor

User-verified in Cursor: with `diffEditor.codeLens: true` the Accept/Reject CodeLens render in the inline diff editor and clicks work. Without that setting they do not render (only VS Code's native revert arrow shows).

Required changes for Task 12, from user feedback:
- Lens label `$(check) Accept   $(close) Reject` placed on the first unchanged line BELOW each hunk (above the hunk only when it ends at EOF); no `+N -M` count lens.
- Extension enables `diffEditor.codeLens` and inline mode only while review diff tabs are open; restores the user's previous values when the last one closes.
- When a file becomes resolved (no hunks left) its review tab closes and the normal editor opens; the baseline side must never silently render empty.
- 4a deletion ghost text must not appear in 4b.
- Extras: hover with clickable Accept/Reject command links; editor-title Accept File / Reject File / Prev / Next; keybindings.

# Spike: inline hunk view — 4a (decorations) vs 4b (inline diff editor)

**User choice:** _pending — write 4a or 4b here after trying both._

Throwaway spike for Task 11. Code lives only on branch `spike/hunk-view`
(`src/ui/spike.ts`, `test/integration/spike.test.ts`, a few `package.json` contributions).
Task 12 builds the chosen option properly; the spike branch is deleted after the decision.

## Setup

1. `git checkout spike/hunk-view`, `npm run build`, press F5 (Extension Development Host).
2. In the dev host, open any folder (your sandbox). Command Palette:
   **Claude Review Spike: Create sample**. It writes `spike-sample.ts` in the first workspace
   folder, captures its baseline (as the hook would), then rewrites it with 3 changes:
   - 1 modified line: `return 'Hello, ' + name;` becomes `` return `Hello, ${name}!`; ``
   - 1 pure insertion: `export const BUILD = 'spike';` after `VERSION`
   - 1 pure deletion: the `// TODO: remove this helper` + `export function legacy()` lines

   The toast offers **Open as 4a** / **Open as 4b**. Re-run the command to reset the sample.
3. Or use any pending file (made by Claude, or by hand: capture a baseline, then edit) and run:
   - **Claude Review Spike: Open as 4a (decorations)**
   - **Claude Review Spike: Open as 4b (inline diff)**

   Both act on the active editor's file, else the first pending modified file. Both are also on
   the right-click menu of a file in the Claude Review **Changes** panel.
4. Click **Accept** / **Reject** above a hunk. They call the real `ReviewStore.acceptHunk` /
   `rejectHunk`. The third lens (`+1 -1`) is only a label.

What each option shows:

- **4a**: the real file in a normal editor. Added/modified lines have a whole-line
  `diffEditor.insertedLineBackground` background. A pure deletion is a red top border on the
  next line with ghost text `⌫ N line(s) removed above (hover)`. A deletion at end of file is a
  bottom border on the last line. A HoverProvider shows the removed text on modified lines and
  on the deletion marker line. Overview-ruler marks are shown too.
- **4b**: `vscode.diff(claude-review:<baseline>, file)`, then switched to inline mode. The
  CodeLens provider (scheme `file`) is the same one as in 4a.

## Findings

Automated facts come from `test/integration/spike.test.ts` (`npm run test:int`, VS Code 1.149.0
test build, Windows). Anything visual is **USER TO CHECK**.

| Question | 4a (decorations) | 4b (inline diff) | How verified |
|---|---|---|---|
| CodeLens provider returns Accept/Reject per hunk | Yes: 6 lenses for 3 hunks | Yes: same provider, same 6 lenses | `vscode.executeCodeLensProvider`. On a file that is not open yet it throws `Illegal argument`; it works after `openTextDocument`. |
| CodeLens actually **renders** | Yes (normal editor) | **USER TO CHECK** in VS Code and in Cursor (inline diff editor's modified side) | Visual |
| Added lines green | Yes (our decoration) | Yes (built-in) | Visual / built-in |
| Removed lines visible inline as text | No: only a red border + hover + ghost text | Yes: built-in red removed lines | Hover test: `executeHoverProvider` on the deletion line returns text containing `legacy` |
| Modified side is a normal `TextEditor` | Yes | Yes: `visibleTextEditors` = `[claude-review:spike-sample.ts, file:spike-sample.ts]`; `activeTextEditor` is the `file:` side | Test |
| `setDecorations` on that editor | Yes | Does not throw; whether it renders over the diff colors is **USER TO CHECK** | Test |
| User can type in the modified side | Yes | Yes programmatically (`TextEditor.edit` succeeded; `undo` reverted it). Typing by hand: **USER TO CHECK** | Test |
| Reject hunk updates the file | Yes: line restored, store 3 hunks to 2, doc saved (not dirty) | Same | Test (`claudeReviewSpike.rejectHunk`) |
| Ctrl+Z after Reject | Yes: `undo` restores Claude's line (doc dirty); store shows 3 hunks again | Yes: same, with focus on the diff editor's modified side | Test (`executeCommand('undo')`). Real keyboard Ctrl+Z after clicking a lens: **USER TO CHECK** (focus may stay on the lens/editor) |
| How inline mode was reached | n/a | `toggle.diff.renderSideBySide` worked, **but it is not per-editor**: it writes the *global user setting* `diffEditor.renderSideBySide = false`. No per-editor API exists (`vscode.diff` options have no such flag). The `config.update(Global)` fallback was not needed. | Test: before `true` (global unset), after `false` (global `false`) |
| Setting restored on close | n/a | Yes: when the last `claude-review:` diff tab closes, global value goes back to unset (`true` effective) | Test (`tabGroups.onDidChangeTabs`) |
| Other diff editors affected while open | No | **Yes**: every diff editor (git, etc.) is inline while a spike diff tab is open | By design of the global setting |
| Hover with removed text | Yes (HoverProvider) | Not needed (removed lines are shown) | Test |
| Screenshots | **USER TO CHECK** (take one) | **USER TO CHECK** (take one) | Visual |

## Limitations

- **4a** cannot show removed lines as real lines: VS Code has no public API for virtual lines
  in a normal editor. Removed text is only in a hover (plus a one-line ghost hint). A long
  removed block is hard to read; you must hover each one.
- **4a** decorations only follow the store refresh (150 ms debounce after edits), so while
  typing the green ranges can lag briefly.
- **4b** inline mode is a *global* user setting. The spike flips it and restores it when its
  last diff tab closes. If VS Code quits (or crashes) with the tab open, the setting stays
  `false`. Users who set it themselves are respected (if already `false`, nothing changes).
  Language-specific overrides of the setting are not handled.
- **4b** opens a different editor tab (title `… (Claude changes, inline)`), not the file the
  user is working in. Opening the file normally shows no review marks.
- **4b** baseline side is read-only content from `claude-review:`; it refreshes when the store
  changes.
- `vscode.executeCodeLensProvider` fails with `Illegal argument` for a file whose document is not
  loaded; tests must open it first. Not a product issue.
- Cursor: nothing was verified in Cursor. Cursor's own inline diff and CodeLens behaviour in
  diff editors is **USER TO CHECK**.

## USER TO CHECK

1. 4b: do the Accept | Reject CodeLenses render in the inline diff editor in **VS Code**?
2. 4b: same in **Cursor**.
3. 4b: can you type by hand in the inline diff editor's modified side?
4. Both: after clicking **Reject** on a lens, does keyboard **Ctrl+Z** restore the hunk?
5. 4a: are the green lines, red deletion border, ghost text and hover readable in your theme?
6. Screenshot of each option.

## Recommendation

Pick **4b**, provided check 1 (and 2 for Cursor) passes. It is the only option that shows
removed lines as real red lines inline, which is the core of "Cursor-style review". It reuses
the built-in diff rendering, so there is no colour or range code to maintain. The automated
probes show that the modified side is an ordinary `TextEditor`: CodeLens, `setDecorations`,
editing and Ctrl+Z after Reject all behave as in 4a. Its cost is the global
`diffEditor.renderSideBySide` flip; it is contained by restoring on close and by skipping it when
the user already prefers inline. If the lenses do not render in the inline diff editor (in
VS Code or Cursor), fall back to **4a**: it works everywhere, but removed code is only visible
on hover.
