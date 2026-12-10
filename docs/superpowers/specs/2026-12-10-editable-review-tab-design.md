# Editable Review Tab — Design

Date: 2026-12-10
Status: Approved by user 2026-12-10 (user decided: approach 1, Monaco diff editor; own typing joins the pending diff, A)
Amends: `2026-12-08-review-overview-tab-design.md` (the tab's rendering; the tab's role and lifecycle stay)
Builds on: the "Editable Review (test)" spike (`src/webview/editPage.ts`, `src/ui/editPanel.ts`, 0.1.5–0.1.6)

## Intent

The user wants the Claude Review tab to feel near identical to Cursor's diff review: every file Claude changed,
on one scrolling page, as real code you can type into, in the user's own color theme, with Cursor-style
Undo / Keep buttons on every change. Today the tab is a read-only HTML rendering of the diff; editing means
opening another tab.

The spike showed that Monaco (VS Code's editor engine) inside the webview works: typing goes to the real file,
colors come from the user's theme (all 126 themes installed on the user's machine load), and our styled pills
render between lines. The user liked it and chose to make it the Review tab.

The user intends to publish the extension publicly (Open VSX and the VS Code Marketplace) for other Claude Code
users, so it must hold up on themes, files and editor versions the author has never seen.

## Goals

- Every pending file in the Review tab is an editable editor showing its diff inline: removed lines in red
  (syntax-colored), added lines in green, unchanged stretches collapsed behind Monaco's own
  `⌄ N hidden lines` bars.
- Typing in the tab edits the real file (saved shortly after), exactly as typing in a normal editor would.
- Everything the current tab offers keeps working: file headers with Open in Editor / Undo File / Keep File
  (Restore File / Delete File for deletions), Undo / Keep pills under every change with their shortcut hints,
  Undo All / Keep All, the floating bar with previous / next arrows and `i/N` (wrapping at the ends), the
  top-to-bottom jump after Keep / Undo, `Ctrl+Alt+Y` / `Ctrl+Alt+N` / `Alt+F5` / `Shift+Alt+F5`, the
  "Claude editing…" lock, auto-open on Stop, auto-close when everything is reviewed.
- Colors follow the active theme, including when the user switches themes while the tab is open.
- No size cutoff for coloring (the old 150,000-character limit goes away; Monaco colors only what is on
  screen, inside the page).
- Survives future Monaco upgrades (see Constraints).

## Non-goals

- IntelliSense, go-to-definition, error squiggles, semantic-token colors. Language extensions cannot reach a
  webview. Open in Editor stays for that.
- Side-by-side diff. Inline only, like Cursor.
- Merging conflicting edits. The extension's existing rule ("Claude wins", no merge) stands.
- Changes to the sidebar tree, the chat-sidebar view, the hook, or the inline diff opened by Open in Editor.

## Anti-goals (failure even if it technically works)

- Losing anything the user typed (an update from the extension overwriting unsent typing).
- A pill acting on a different change than the one it sits under.
- Freezing the extension host (it is shared by every extension in the window, Claude Code included).
- Depending on Monaco internals that a minor upgrade can silently break.
- The page feeling like a stack of separate scroll boxes: one page scroll, editors sized to their content.

## Constraints

- **Store stays the source of truth.** `ReviewStore` owns baselines, hunk ids and every Keep / Undo. The page
  never decides what a change is; it only draws and forwards.
- **Hunk ids must match the store.** The page receives, per file, the current text plus the store's hunks
  (computed by `computeHunks` on the same baseline and current text, which is now line-ending-insensitive).
- **Monaco, public API only.** Only what `monaco-editor`'s published type definitions (`editor.api.d.ts`)
  declare. All Monaco calls live in one module (an adapter), so an upgrade touches one file. The Monaco version
  is pinned exactly in `package.json` (no `^`); upgrading is a deliberate change that must pass the smoke test.
- **Webview CSP.** No remote content. Monaco needs `style-src 'unsafe-inline'`, `font-src data:` and
  `worker-src blob:` (as in the spike); scripts load by nonce from `dist/`.
- **Extension host stays light.** No tokenizing on the host. The host reads files, computes hunks (already
  done today), applies edits and saves.
- **Engines:** VS Code ≥ 1.90 and Cursor.

## Approaches

1. **Monaco diff editor per file (chosen).** Each file is a Monaco `DiffEditor` in inline mode: original model
   = baseline (read-only), modified model = current text (editable). Monaco draws removed lines (colored by
   the same grammar), added-line backgrounds, the gutter markers, and collapses unchanged regions with its
   public `hideUnchangedRegions` option. We add the pills as view zones in the modified editor.
   Trade-off: Monaco computes its own diff for the drawing; the pills come from the store's hunks. They
   usually line up one-to-one; when Monaco splits what the store sees as one change, both red/green regions
   sit above a single pill, and that pill keeps or undoes both. The user accepted this.
2. **Plain editor plus our own marks** (the spike). Pills always match exactly, but collapsing unchanged lines
   with the public folding API leaves the first line of each folded stretch visible (less like Cursor), and we
   would draw and color removed lines ourselves. Rejected for the look.
3. **Keep the read-only tab, swap in an editor per file on demand** (an Edit button), or **Monaco only in place
   of Open in Editor**. Rejected earlier by the user: option 1 (everything editable on one page) is the goal.

## The design

### Page layout

```
Claude Review — 3 files, 6 changes                              [Undo All] [Keep All]
┌ M  src/game.py   +12 −3        [Open in Editor] [Undo File] [Keep File] ┐   ← sticky header
│  ⌄ 40 hidden lines                                                       │   ← Monaco bar
│ 41      if board.winning_line:                                           │
│ 42  -       board3d.highlight(board.winning_line)        (red, colored)  │
│ 42  +       board3d.celebrate(board.winning_line)        (green)         │
│                                         [Undo Ctrl+Alt+N] [Keep Ctrl+Alt+Y]
│  ⌄ 27 hidden lines                                                       │
└──────────────────────────────────────────────────────────────────────────┘
┌ A  src/new.py    +20  ...                                                ┐
└ D  old.txt  −12   [Open in Editor] [Restore File] [Delete File]          ┘
                    [⌃ 2/6 ⌄ | Undo All | Keep All]                         ← floating bar
```

- One page scroll. Each file's editor is as tall as its content (Monaco reports content height; the container
  follows it as regions expand / collapse). Editors do not scroll internally and do not swallow the mouse
  wheel.
- Header, pills, bar and their styling carry over from the current tab (`overviewModel.ts` STYLE).
- Diff options: inline (`renderSideBySide: false`), `ignoreTrimWhitespace: false` (whitespace changes are real
  changes in the store), `hideUnchangedRegions` enabled with a few context lines, no minimap, no
  scroll-beyond-last-line, editor font and size from the VS Code CSS variables.

### File kinds

- **Modified:** as above.
- **Added:** original model empty; the whole file shows green with one pill (the store has one hunk).
- **Deleted:** shown read-only (there is no file to type into); the whole old file in red; Restore / Delete pills
  and header buttons as today.
- **Binary, or baseline not readable:** no editor; the header plus the existing note ("Binary file — use the
  file buttons above." / "No preview available — open it in the editor.").
- **Language unknown:** editor without coloring (plain text), everything else the same.

### Pills and the current change

- Pills are built from the store's hunks, one per hunk, in a view zone after the hunk's last current line
  (for a pure deletion, after the line where the deletion happened). Each carries folder, path and hunk id, as
  today, and posts `keepHunk` / `undoHunk`.
- The current change, `i/N`, previous / next (wrapping), and the jump after an action keep today's semantics
  (`overviewModel.ts` SCRIPT: change key = folder + path + content hash of the hunk id; after an action, the first
  still-pending change below it; if none, the first change). Scrolling targets the pill row of the change,
  centered, like today's long-change rule.
- The current change is marked (today: a focus-colored bar on the left); in the editor this becomes a
  decoration on the change's lines plus the pill row's highlight.

### The user's own typing joins the pending diff (user's decision: A)

The extension's existing rule, unchanged: the store diffs the file against the baseline taken before Claude's
first edit, so whatever the user types in the tab shows up as part of the pending diff, green, with Undo / Keep
pills, exactly like Claude's edits. Undo on such a region, Undo File and Undo All revert it too. The user chose
this because the extension reviews the file against its state before Claude, not Claude's edits alone, and that
fits how Claude Code works. No new store operation is needed.

- A file whose pending changes all disappear through the user's typing (it matches its baseline again) stays on
  the page while its editor has focus or was edited in the last few seconds (Claude's call), and the tab does not
  auto-close during that time.

### Editing and sync (per file, as in the spike)

- Page → host: after a short pause in typing (≈120 ms), the file's full text with a sequence number. Host
  applies it to the file (see Saving).
- Saving (Claude's call): the tab writes the file directly, like VS Code's auto-save after a delay: format-on-save,
  organize-imports and other save hooks do not run while typing, so code never reformats under the cursor.
  If the same file has unsaved edits in another editor tab, the tab does not overwrite them: it applies its edit
  to that document instead and leaves saving to the user. `Ctrl+S` inside the tab runs a normal save of the
  document (save hooks included).
- When Claude starts running (`running` turns true), the page sends any unsent typing at once and the host
  applies it before the editors turn read-only; nothing typed is dropped (Claude's call).
- Host → page: on any store change or document change, the file's text, hunks, the last applied sequence
  number, and `running`.
- The page ignores an update for a file while it has typing that is unsent or not yet applied (sequence number
  behind). Otherwise it puts the text into the editor as one minimal replace, so the cursor and scroll stay.
- Pills of a file are disabled while it has unapplied typing, so Keep / Undo always act on hunks computed from
  what the user sees. Before running Keep / Undo the host finishes pending edits and saves.
- While Claude runs, every editor is read-only (the store locks Keep / Undo already).
- Two editors on one file (this tab and a normal editor tab): last writer wins, consistent with the extension's
  no-merge rule.
- Monaco draws its own diff, the pills come from the store's hunks (Claude's call on the mismatch case): a pill
  always sits after the last current line of the store hunk it acts on, whatever Monaco draws around it. When
  the two differ (Monaco splits one hunk, or merges two), the pills still act on exactly the lines they sit
  under. The integration test checks alignment on common cases (one-line edit, insertion, deletion, adjacent
  edits, whole-file add).

### Keyboard

- Monaco takes key presses when an editor has focus. The page registers editor commands (public
  `addCommand` / `addAction`) for the four review shortcuts, read from the extension's own keybindings
  (as today's labels are), and runs the same page handlers. Outside editors the page's existing key handler
  applies.

### Theme

- The host sends the active theme (VS Code's theme file, `include` chains resolved; fallback Dark+ / Light+) and
  each needed grammar (from shiki's bundled grammars) to the page; the page colors with shiki's JavaScript regex
  engine through `@shikijs/monaco` (as in the spike).
- On a theme change, the host rebuilds the page; the page restores its scroll position and current change.

### Many or large files

- Editors are created when their file nears the viewport and kept afterwards; a file not yet created shows a
  placeholder of its estimated height, so the scrollbar is right from the start.
- Monaco's diff runs in its worker (`dist/editWorker.js`, started from a blob as in the spike).

### Monaco upgrade safety

- One adapter module wraps every Monaco call the page makes (create diff editor, set models, options, view
  zones, decorations, commands, layout, content height, theme). Nothing else imports Monaco.
- Exact version pin. An integration test (VS Code test runner, like the existing `test/integration/overview.test.ts`)
  opens the tab on fixture files and checks, through a page probe message like today's `probe`: the page loaded,
  N editors exist, the pills rendered with the right hunk ids, a Keep through the page resolves a hunk, typing
  through the page reaches the file, and the theme background was applied.
- The codicon icon font (collapse bars, chevrons) is bundled into the page CSS and checked by that test.

### What goes away

- The read-only HTML diff renderer in `overviewModel.ts` (diff rows) and the host-side highlighter use
  (`PageHighlighter`, the 150K limits) for the Review tab. `highlight.ts` keeps only what the page needs (theme
  and grammar loading).
- The test command and `editPanel.ts` (folded into the Review tab).

## Out of scope for this work

- Preparing the public release (publisher id, name, license file, third-party notices for Monaco and shiki,
  `vsce` flags). A separate job after this one, as the user decided.
- Test matrix: the integration test runs on the VS Code version the existing integration tests use; Cursor is
  checked by hand before release (Claude's call).

## What's left to the builder

- Module layout beyond "one Monaco adapter", message shapes, file and test names.
- Exact pause and save delays, context-line count, placeholder estimate, how near the viewport counts as near.
- Mapping VS Code keybinding strings to Monaco key codes, including macOS.
- How the current-change mark looks, within "focus-colored, like today".
- Whether the page keeps any of today's rendering code for headers and the bar (reuse is expected).
- Order of work, as long as the tab never ships half-converted.
