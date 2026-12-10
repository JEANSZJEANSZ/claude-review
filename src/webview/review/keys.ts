// Parse a package.json keybinding string ("ctrl+alt+y", "shift+alt+f5") into the parts a page key handler checks.
// Pure: no DOM, no Monaco.

export interface ParsedKey {
  /** Ctrl off macOS, Cmd on macOS. */
  ctrlCmd: boolean;
  /** The Ctrl key on macOS. */
  winCtrl: boolean;
  alt: boolean;
  shift: boolean;
  /** Last segment upper-cased: 'Y', 'F5'. */
  key: string;
}

/** Parsed `key`, or undefined for chords (two presses), empty input, an empty last segment or an unknown modifier. */
export function parseKey(key: string, mac: boolean): ParsedKey | undefined {
  const k = key.trim().toLowerCase();
  if (!k || k.includes(' ')) return undefined;
  const parts = k.split('+');
  const last = parts[parts.length - 1];
  if (!last) return undefined;
  const out: ParsedKey = { ctrlCmd: false, winCtrl: false, alt: false, shift: false, key: last.toUpperCase() };
  for (const p of parts.slice(0, -1)) {
    if (p === 'ctrl') {
      if (mac) out.winCtrl = true;
      else out.ctrlCmd = true;
    } else if (p === 'cmd') out.ctrlCmd = true;
    else if (p === 'alt') out.alt = true;
    else if (p === 'shift') out.shift = true;
    // An unknown modifier would leave a bare key that swallows plain typing.
    else return undefined;
  }
  return out;
}
