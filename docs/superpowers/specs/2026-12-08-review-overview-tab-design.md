# Review Overview Tab — Design (short)

Date: 2026-12-08
Status: Approved by user 2026-12-08
Amends: `2026-12-08-claude-review-panel-design.md` §7.4 and plan Task 13 (Stop notification)

## Intent

After a Claude turn ends, the user wants one place that shows everything Claude touched and lets them
review it in any order. Today they must find the sidebar tree or step hunk-by-hunk with the keyboard,
which does not feel like Cursor's batch review.

## What the user decided

- When Claude finishes (the `Stop` hook flips `running` from true to false) and there are pending files,
  a new **editor tab** opens by itself.
- The tab lists every pending file, whether Claude edited, created or deleted it.
- The user reviews freely: any file, any order.
- Approach **A (overview list)**: the tab is a list; clicking a file opens that file's inline diff
  (the Task 12 view). Rejected: B, the built-in multi-file diff tab (`vscode.changes`): per-hunk
  Accept/Reject lenses inside it, and Cursor support for it, are unproven.

## The tab (Claude's calls, correct as needed)

```
Claude Review — 4 files, 9 changes           [Accept All] [Reject All]
 M  src/a.ts          +3 −1     [✓ Accept] [✗ Reject]
 A  src/new.ts        +20       [✓ Accept] [✗ Reject]
 D  old.txt           −12       [✓ Accept] [✗ Reject]
 M  assets/logo.png   binary    [✓ Accept] [✗ Reject]
```

- A webview editor tab titled `Claude Review`. One tab at most: if it is already open, it is revealed
  and refreshed, not duplicated.
- Rows: status badge (A/M/D, same theme colors as the file decorations), relative path, `+N −M` line
  counts or `binary`, and per-file Accept / Reject buttons. Multi-root: rows grouped under folder names.
- Header: file and change counts, Accept All / Reject All.
- Clicking a row opens that file's inline diff (Task 12 `HunkView.show`) in the editor group **beside**
  the overview, so the list stays visible.
- Buttons call the existing commands (`claudeReview.acceptFile`, `rejectFile`, `acceptAll`,
  `rejectAll`), so confirmations, stale checks and the running lock behave exactly as in the tree.
- The list updates live as files are accepted, rejected or edited. When nothing is pending it shows
  "All changes reviewed." and closes itself after the last action.
- While Claude is running, buttons are disabled and the header says "Claude editing…".
- Colors and fonts from the VS Code theme (webview CSS variables).

## Triggers

- Auto-open on the running true→false transition with ≥1 pending file. Setting
  `claudeReview.openOverviewOnStop` (default `true`) turns it off.
- Also opened by a new command `claudeReview.openOverview` ("Claude Review: Open Review Tab"), the
  status bar item, and a button in the sidebar tree's title bar.
- This replaces Task 13's "Claude changed N files" notification and its `autoOpenOnStop` setting.
  The rest of Task 13 (context keys, live refresh, stale-running unlock) is unchanged.

## Fix bundled in

"No pending Claude hunk here" when using the hunk shortcuts: the Accept/Reject lenses sit on the line
below each hunk, so the cursor lands below it and no hunk is found. Treat that lens line (the first
unchanged line after a hunk) as belonging to the hunk above it, and add a test for it.

## Non-goals / anti-goals

- No new review logic: the tab is a view over the existing `ReviewStore`; no second source of truth.
- The sidebar tree stays as it is.
- Anti-goal: the tab popping up mid-turn, or repeatedly while the user works. It opens once per
  completed turn, and only when something is pending.

## Left to the builder

Webview message protocol, HTML/CSS details, sort order (by path, as the tree), tests (integration:
auto-open on Stop, no open when nothing pending, setting off, row click opens diff, buttons call
commands, live update, single instance).
