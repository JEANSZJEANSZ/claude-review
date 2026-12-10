// Page order and navigation for the Review tab: which change comes next after one is kept or undone.
// Pure: no DOM, no Monaco.

export type ChangeRef = { folderKey: string; relPath: string; hunkId: string };

/** Identity of a change across refreshes: folder, path and the hunk's content hash (not its line numbers). */
export function changeKey(c: ChangeRef): string {
  return JSON.stringify([c.folderKey, c.relPath, c.hunkId.split(':').pop()]);
}

/**
 * Keys of the changes after `from` in page order: after that change when `hunkId` is given,
 * after the whole file otherwise.
 */
export function keysAfter(order: ChangeRef[], from: { folderKey: string; relPath: string; hunkId?: string }): string[] {
  const sameFile = (c: ChangeRef): boolean => c.folderKey === from.folderKey && c.relPath === from.relPath;
  let last: number;
  if (from.hunkId !== undefined) {
    const key = changeKey({ folderKey: from.folderKey, relPath: from.relPath, hunkId: from.hunkId });
    last = order.findIndex((c) => changeKey(c) === key);
  } else {
    last = -1;
    order.forEach((c, i) => {
      if (sameFile(c)) last = i;
    });
  }
  return order.slice(last + 1).filter((c) => from.hunkId !== undefined || !sameFile(c)).map(changeKey);
}

/** Index in `order` of the first key of `after` still present; 0 when none is. */
export function nextIndex(order: ChangeRef[], after: string[]): number {
  const index = new Map(order.map((c, i) => [changeKey(c), i] as const));
  for (const k of after) {
    const i = index.get(k);
    if (i !== undefined) return i;
  }
  return 0;
}

/** Step `delta` from `current` with wrap-around over `count` items; 0 when there are none. */
export function wrapStep(current: number, delta: 1 | -1, count: number): number {
  if (count === 0) return 0;
  return (current + delta + count) % count;
}
