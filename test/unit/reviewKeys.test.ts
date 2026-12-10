import { describe, expect, test } from 'vitest';
import { parseKey } from '../../src/webview/review/keys';

describe('parseKey', () => {
  test('ctrl maps to ctrlCmd off macOS', () => {
    expect(parseKey('ctrl+alt+y', false)).toEqual({ ctrlCmd: true, winCtrl: false, alt: true, shift: false, key: 'Y' });
  });
  test('ctrl maps to winCtrl on macOS', () => {
    expect(parseKey('ctrl+alt+y', true)).toEqual({ ctrlCmd: false, winCtrl: true, alt: true, shift: false, key: 'Y' });
  });
  test('cmd maps to ctrlCmd', () => {
    expect(parseKey('cmd+shift+y', true)).toEqual({ ctrlCmd: true, winCtrl: false, alt: false, shift: true, key: 'Y' });
  });
  test('key is the last segment upper-cased', () => {
    expect(parseKey('shift+alt+f5', false)?.key).toBe('F5');
    expect(parseKey('f7', false)).toEqual({ ctrlCmd: false, winCtrl: false, alt: false, shift: false, key: 'F7' });
  });
  test('chords and empty input are undefined', () => {
    expect(parseKey('ctrl+k ctrl+y', false)).toBeUndefined();
    expect(parseKey('', false)).toBeUndefined();
  });
  test('unknown modifiers are undefined, so a bare key never swallows typing', () => {
    expect(parseKey('meta+y', false)).toBeUndefined();
    expect(parseKey('win+y', false)).toBeUndefined();
    expect(parseKey('ctlr+y', false)).toBeUndefined();
  });
  test('empty last segment is undefined', () => {
    expect(parseKey('ctrl+', false)).toBeUndefined();
  });
  test('input is case-insensitive', () => {
    expect(parseKey('Ctrl+Alt+Y', false)?.key).toBe('Y');
  });
});
