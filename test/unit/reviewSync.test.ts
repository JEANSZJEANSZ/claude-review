import { describe, expect, test } from 'vitest';
import { FileSync } from '../../src/webview/review/sync';

describe('FileSync', () => {
  test('fresh sync accepts an update with ack 0 and is not busy', () => {
    const s = new FileSync();
    expect(s.busy).toBe(false);
    expect(s.accept({ ack: 0 })).toBe(true);
    expect(s.busy).toBe(false);
  });

  test('unsent typing rejects updates and is busy', () => {
    const s = new FileSync();
    s.localChange();
    expect(s.busy).toBe(true);
    expect(s.accept({ ack: 0 })).toBe(false);
    expect(s.busy).toBe(true);
  });

  test('sent but not acknowledged typing rejects updates until acknowledged', () => {
    const s = new FileSync();
    s.localChange();
    expect(s.takeSend()).toBe(1);
    expect(s.busy).toBe(true);
    expect(s.accept({ ack: 0 })).toBe(false);
    expect(s.busy).toBe(true);
    expect(s.accept({ ack: 1 })).toBe(true);
    expect(s.busy).toBe(false);
  });

  test('typing after a send keeps rejecting until the next send is acknowledged', () => {
    const s = new FileSync();
    s.localChange();
    expect(s.takeSend()).toBe(1);
    s.localChange();
    expect(s.accept({ ack: 1 })).toBe(false);
    expect(s.busy).toBe(true);
    expect(s.takeSend()).toBe(2);
    expect(s.accept({ ack: 1 })).toBe(false);
    expect(s.busy).toBe(true);
    expect(s.accept({ ack: 2 })).toBe(true);
    expect(s.busy).toBe(false);
  });
});
