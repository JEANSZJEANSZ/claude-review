import { describe, expect, test } from 'vitest';
import { changeKey, keysAfter, nextIndex, wrapStep, type ChangeRef } from '../../src/webview/review/nav';

const order: ChangeRef[] = [
  { folderKey: 'f', relPath: 'a.ts', hunkId: '1:2:h1' },
  { folderKey: 'f', relPath: 'a.ts', hunkId: '5:6:h2' },
  { folderKey: 'f', relPath: 'b.ts', hunkId: '1:1:h3' },
  { folderKey: 'g', relPath: 'c.ts', hunkId: '3:4:h4' },
];
const keys = order.map(changeKey);

describe('changeKey', () => {
  test('uses folder, path and the content hash, not the line numbers', () => {
    expect(changeKey(order[0])).toBe(JSON.stringify(['f', 'a.ts', 'h1']));
    expect(changeKey({ folderKey: 'f', relPath: 'a.ts', hunkId: '9:9:h1' })).toBe(keys[0]);
  });
});

describe('keysAfter', () => {
  test('for a hunk returns only later changes, in order, across files', () => {
    expect(keysAfter(order, { folderKey: 'f', relPath: 'a.ts', hunkId: '1:2:h1' })).toEqual([keys[1], keys[2], keys[3]]);
    expect(keysAfter(order, { folderKey: 'f', relPath: 'b.ts', hunkId: '1:1:h3' })).toEqual([keys[3]]);
  });
  test('matches the hunk by content hash even when line numbers moved', () => {
    expect(keysAfter(order, { folderKey: 'f', relPath: 'a.ts', hunkId: '7:8:h2' })).toEqual([keys[2], keys[3]]);
  });
  test('for a file skips that file\'s own changes', () => {
    expect(keysAfter(order, { folderKey: 'f', relPath: 'a.ts' })).toEqual([keys[2], keys[3]]);
  });
  test('last change has nothing after it', () => {
    expect(keysAfter(order, { folderKey: 'g', relPath: 'c.ts', hunkId: '3:4:h4' })).toEqual([]);
    expect(keysAfter(order, { folderKey: 'g', relPath: 'c.ts' })).toEqual([]);
  });
});

describe('nextIndex', () => {
  test('returns the index of the first surviving key', () => {
    const remaining = [order[0], order[3]];
    expect(nextIndex(remaining, [keys[1], keys[2], keys[3]])).toBe(1);
  });
  test('returns 0 when every key is gone', () => {
    expect(nextIndex([order[0]], [keys[1], keys[2]])).toBe(0);
    expect(nextIndex(order, [])).toBe(0);
  });
});

describe('wrapStep', () => {
  test('wraps forward and backward', () => {
    expect(wrapStep(15, 1, 16)).toBe(0);
    expect(wrapStep(0, -1, 16)).toBe(15);
    expect(wrapStep(3, 1, 16)).toBe(4);
  });
  test('is 0 when there is nothing', () => {
    expect(wrapStep(0, 1, 0)).toBe(0);
    expect(wrapStep(0, -1, 0)).toBe(0);
  });
});
