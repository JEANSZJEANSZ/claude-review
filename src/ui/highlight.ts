import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ThemeRegistrationRaw } from 'shiki/core';
import { bundledLanguages, bundledLanguagesInfo } from 'shiki/langs';
import { bundledThemes } from 'shiki/themes';

/** Theme as VS Code describes it: the active theme's file (if found) and whether it is light. */
export interface ThemeSource {
  file?: string;
  light: boolean;
}

/** Strip `//` and `/* *\/` comments and trailing commas from JSONC, leaving strings intact. */
export function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

interface RawTheme {
  include?: string;
  colors?: Record<string, string>;
  tokenColors?: unknown;
  semanticTokenColors?: unknown;
  type?: string;
}

/** Load a VS Code theme file, following `include` chains (included rules first, then the theme's own). */
export function loadVsCodeTheme(file: string, light: boolean, depth = 0): ThemeRegistrationRaw | undefined {
  if (depth > 5) return undefined;
  let raw: RawTheme;
  try {
    raw = parseJsonc(fs.readFileSync(file, 'utf8')) as RawTheme;
  } catch {
    return undefined;
  }
  const parent = raw.include ? loadVsCodeTheme(path.join(path.dirname(file), raw.include), light, depth + 1) : undefined;
  const own = Array.isArray(raw.tokenColors) ? (raw.tokenColors as ThemeRegistrationRaw['settings']) : [];
  if (!Array.isArray(raw.tokenColors) && raw.tokenColors !== undefined && !parent) return undefined; // tmTheme path: unsupported
  return {
    // Letters, digits and '-' only: Monaco (the editable review page) rejects any other theme name.
    name: `claude-review-${path.basename(file).replace(/[^a-z0-9-]/gi, '-')}`,
    type: light ? 'light' : 'dark',
    colors: { ...(parent?.colors ?? {}), ...(raw.colors ?? {}) },
    settings: [...(parent?.settings ?? []), ...own],
  } as ThemeRegistrationRaw;
}

/** shiki language id for a file path ('' when unknown). */
export function languageFor(relPath: string): string {
  const base = path.basename(relPath).toLowerCase();
  const special: Record<string, string> = { dockerfile: 'docker', makefile: 'make', 'cmakelists.txt': 'cmake' };
  if (special[base]) return special[base];
  const ext = path.extname(base).slice(1);
  if (!ext) return '';
  const extra: Record<string, string> = { mjs: 'js', cjs: 'js', mts: 'ts', cts: 'ts', h: 'c', hpp: 'cpp', cc: 'cpp', htm: 'html', ps1: 'powershell', psm1: 'powershell' };
  const want = extra[ext] ?? ext;
  const info = bundledLanguagesInfo.find((l) => l.id === want || (l.aliases ?? []).includes(want));
  return info?.id ?? '';
}

/**
 * What the Review tab page needs to color files itself: the active theme (VS Code's file, else Dark+ / Light+) and
 * the grammars of `langs` (shiki ids) with the grammars they embed. Plain objects, so they can be posted to a webview.
 */
export async function pageAssets(
  langs: string[],
  source: ThemeSource,
): Promise<{ langs: unknown[]; theme: { name: string; type: 'light' | 'dark' } & Record<string, unknown> }> {
  const custom = source.file ? loadVsCodeTheme(source.file, source.light) : undefined;
  const fallback = source.light ? 'light-plus' : 'dark-plus';
  const theme = (custom ?? (await bundledThemes[fallback]()).default) as unknown as { name: string; type: 'light' | 'dark' } & Record<string, unknown>;
  const grammars = new Map<string, unknown>();
  for (const lang of new Set(langs)) {
    const loader = bundledLanguages[lang as keyof typeof bundledLanguages];
    if (!loader) continue;
    for (const g of (await loader()).default) grammars.set((g as { name: string }).name, g);
  }
  return { langs: [...grammars.values()], theme: { ...theme, type: source.light ? 'light' : 'dark' } };
}
