/**
 * The light theme's text colours clear 4.5:1 on the two grounds words stand on: the page
 * (`--bg`) and the secondary card (`--bg-secondary`).
 *
 * The fills (`--accent`, `--success`, `--priority-important`) are too light for small words, so
 * each has a text twin. 2026-12-25, the UI audit, a walk of the Settings panes for words under
 * 4.5:1: the family's state word ("Ready", the Health pane's "OK") read rgb(36, 138, 61) on
 * white, 4.4:1, and 4.0:1 on a secondary card: `--success-text` was the one twin under the line
 * (the accent's read 5.9 and 5.4, the amber 5.7 and 5.2, the muted grey 5.1 and 4.7).
 *
 * Read here: the tokens of the first `:root` block of globals.css, and the WCAG ratio of each
 * text colour on each ground. The dark theme is not read: there the twins equal the fills.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSS = readFileSync(join(__dirname, '..', '..', 'web', 'src', 'styles', 'globals.css'), 'utf8');

/** The light theme's tokens: the first `:root { ... }` block. */
function lightTokens(css: string): Record<string, string> {
  const from = css.indexOf(':root {');
  const block = css.slice(from, css.indexOf('\n}', from));
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/^\s*(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/gm)) out[m[1]] = m[2];
  return out;
}

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT = ['--fg', '--fg-secondary', '--fg-muted', '--accent-text', '--priority-important-text', '--success-text'];
const GROUNDS = ['--bg', '--bg-secondary'];

describe('the light theme\'s text colours clear 4.5:1', () => {
  const tokens = lightTokens(CSS);

  it('reads the tokens and the ratio', () => {
    expect(tokens['--bg']).toBe('#FFFFFF');
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 0);
    expect(contrast('#248A3D', '#FFFFFF')).toBeLessThan(4.5);
    expect(contrast('#007AFF', '#FFFFFF')).toBeLessThan(4.5);
  });

  it.each(TEXT.flatMap((t) => GROUNDS.map((g) => [t, g] as const)))('%s on %s', (text, ground) => {
    expect(tokens[text], `${text} is a hex colour in the light theme`).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(contrast(tokens[text], tokens[ground])).toBeGreaterThanOrEqual(4.5);
  });
});
