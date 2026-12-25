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

/** The dark theme's tokens: the `:root[data-theme="dark"] { ... }` block. */
function darkTokens(css: string): Record<string, string> {
  const from = css.indexOf(':root[data-theme="dark"] {');
  const block = css.slice(from, css.indexOf('\n}', from));
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/^\s*(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/gm)) out[m[1]] = m[2];
  return out;
}

/**
 * The dark theme: a card is one step lighter than its ground (`--bg-tertiary`, #2C2C2E), where the
 * plain muted grey reads 4.27:1, so a page of cards lifts it to `--page-muted`. 2026-12-25: the
 * plugin page's "Build a plugin" box, a settings group outside Settings, kept the plain grey.
 */
describe('the dark theme\'s muted grey passes where it stands', () => {
  const dark = darkTokens(CSS);
  it('the plain grey on the page and its ground, the lifted grey on a card', () => {
    expect(contrast(dark['--fg-muted'], dark['--bg'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark['--fg-muted'], dark['--bg-secondary'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark['--fg-muted'], dark['--bg-tertiary'])).toBeLessThan(4.5);
    expect(contrast(dark['--page-muted'], dark['--bg-tertiary'])).toBeGreaterThanOrEqual(4.5);
  });
  it('every settings group carries the lifted grey, in Settings or out of it', () => {
    const shell = readFileSync(join(__dirname, '..', '..', 'web', 'src', 'styles', 'settings-shell.css'), 'utf8');
    const rule = shell.match(/([^{}]*)\{\s*--fg-muted:\s*var\(--settings-help-fg\);\s*\}/);
    expect(rule, 'the rule that sets --fg-muted to the settings help grey').not.toBeNull();
    const selectors = rule![1].replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim());
    expect(selectors).toEqual(expect.arrayContaining(['.settings-layout', '.settings-section', '.settings-detail-dialog', '.settings-group']));
  });
});

/**
 * A selected tab or chip is a capsule of `--accent-subtle`. On that tint over a secondary ground the
 * muted grey falls under 4.5:1 (2026-12-25: the Org rail's count on its selected tab read 4.38:1),
 * so a count on a selected tab or chip reads in the control's own colour.
 */
describe('a count on a selected tab or chip reads in the control\'s own colour', () => {
  const controls = readFileSync(join(__dirname, '..', '..', 'web', 'src', 'styles', 'choice-controls.css'), 'utf8');
  const tokens = lightTokens(CSS);

  it('the muted grey is under the line on the selected tint over a secondary ground', () => {
    const tint = CSS.match(/--accent-subtle:\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/);
    expect(tint, 'the light --accent-subtle is an rgba colour').not.toBeNull();
    const [r, g, b, a] = tint!.slice(1).map(Number);
    const under = [1, 3, 5].map((i) => parseInt(tokens['--bg-secondary'].slice(i, i + 2), 16));
    const mixed = [r, g, b].map((v, i) => Math.round(v * a + under[i] * (1 - a)));
    const ground = `#${mixed.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    expect(contrast(tokens['--fg-muted'], ground)).toBeLessThan(4.5);
    expect(contrast(tokens['--accent-text'], ground)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['tab', /\.wn-tab\[aria-selected='true'\] \.wn-tab-count\s*\{([^}]*)\}/],
    ['chip', /\.wn-chip\[aria-selected='true'\] \.wn-chip-count\s*\{([^}]*)\}/],
  ] as const)('the selected %s\'s count inherits', (_name, rule) => {
    const body = controls.match(rule);
    expect(body, 'the rule for the count on the selected control').not.toBeNull();
    expect(body![1].replace(/\/\*[\s\S]*?\*\//g, '')).toMatch(/color:\s*inherit;/);
  });
});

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
