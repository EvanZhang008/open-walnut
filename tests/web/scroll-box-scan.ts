/**
 * Every scroll box web/src makes (an element with `overflow`, `overflow-x` or `overflow-y` auto,
 * scroll or overlay), from the source, for scroll-box-ratchet.test.ts: stylesheet rules by selector,
 * and component code (inline styles, style writes, runtime stylesheets) counted per file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { walk, scanCss } from './css-scan';

export const WEB_SRC = path.join(__dirname, '../../web/src');
export const rel = (file: string) => path.relative(WEB_SRC, file).split(path.sep).join('/');

export interface ScrollBoxes {
  /** Stylesheet: file -> the selector lists of its rules that make a scroll box, sorted. */
  css: Record<string, string[]>;
  /** Component code: file -> how many places make one. */
  code: Record<string, number>;
}

const SCROLLS = /\b(auto|scroll|overlay)\b/;
const PROP = /^overflow(-x|-y)?$/;

/** Selector lists (one string each) of the rules in `raw` that make a scroll box. */
export function cssScrollBoxes(file: string, raw: string): string[] {
  const out = new Set<string>();
  for (const d of scanCss(file, raw)) {
    if (PROP.test(d.prop) && SCROLLS.test(d.value)) out.add(d.selectors.join(', '));
  }
  return [...out].sort();
}

/**
 * Places in component code that make a scroll box: `overflow: 'auto'`, `overflowY: 'scroll'`, a
 * style write (`el.style.overflowY = ... 'auto'`), or `overflow-y: auto` in a stylesheet held in
 * a string. A comparison (`=== 'auto'`), a regex test and a comment are not one.
 */
export function codeScrollBoxes(raw: string): number {
  const text = raw
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const writes = text.match(/\boverflow(?:X|Y|-x|-y)?['"]?\s*(?::|=(?!=))\s*[^;,\n}]*?['"`]?\b(?:auto|scroll|overlay)\b/g) ?? [];
  return writes.filter((w) => !/=\s*=|\.test\(/.test(w)).length;
}

/** Every scroll box web/src makes now. */
export function scanScrollBoxes(root: string = WEB_SRC): ScrollBoxes {
  const css: Record<string, string[]> = {};
  const code: Record<string, number> = {};
  for (const file of walk(root, ['.css']).sort()) {
    const found = cssScrollBoxes(file, fs.readFileSync(file, 'utf8'));
    if (found.length) css[rel(file)] = found;
  }
  for (const file of walk(root, ['.ts', '.tsx']).sort()) {
    if (/\.d\.ts$/.test(file)) continue;
    const n = codeScrollBoxes(fs.readFileSync(file, 'utf8'));
    if (n) code[rel(file)] = n;
  }
  return { css, code };
}
