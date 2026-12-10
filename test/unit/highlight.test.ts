import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { languageFor, loadVsCodeTheme, parseJsonc } from '../../src/ui/highlight';

describe('languageFor', () => {
  it('maps common extensions and special names', () => {
    expect(languageFor('src/a.ts')).toBe('typescript');
    expect(languageFor('donut.py')).toBe('python');
    expect(languageFor('x/Dockerfile')).toBe('docker');
    expect(languageFor('lib.mjs')).toBe('javascript');
    expect(languageFor('notes.unknownext')).toBe('');
    expect(languageFor('README')).toBe('');
  });
});

describe('parseJsonc', () => {
  it('drops comments and trailing commas but keeps strings', () => {
    expect(parseJsonc('{ // c\n "a": "http://x", /* b */ "b": [1,2,], }')).toEqual({ a: 'http://x', b: [1, 2] });
  });
});

describe('loadVsCodeTheme', () => {
  it('follows include chains: parent rules first, own colors win', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-theme-'));
    fs.writeFileSync(path.join(dir, 'base.json'), JSON.stringify({ colors: { 'editor.foreground': '#111111' }, tokenColors: [{ scope: 'comment', settings: { foreground: '#00ff00' } }] }));
    fs.writeFileSync(
      path.join(dir, 'child.json'),
      '{ "include": "./base.json", // comment\n "colors": { "editor.background": "#222222" }, "tokenColors": [{ "scope": "keyword", "settings": { "foreground": "#ff0000" } },], }',
    );
    const t = loadVsCodeTheme(path.join(dir, 'child.json'), false)!;
    expect(t.type).toBe('dark');
    expect(t.colors).toEqual({ 'editor.foreground': '#111111', 'editor.background': '#222222' });
    expect(t.settings.map((s) => s.scope)).toEqual(['comment', 'keyword']);
  });

  it('missing file gives undefined', () => {
    expect(loadVsCodeTheme(path.join(os.tmpdir(), 'nope-theme.json'), true)).toBeUndefined();
  });
});
