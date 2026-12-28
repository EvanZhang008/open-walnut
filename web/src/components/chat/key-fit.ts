/**
 * What a key asks of the height of a composer's text box, worked out from the text before the page is asked.
 *
 * A full fit sets the height to auto, reads the text's height and writes it back, which lays the page out twice.
 * 2026-12-28: only a key at the very end of the text was spared it, so typing in the middle of a text, taking a
 * letter back and choosing a word of an input method each paid it, though such a key hardly ever takes a line
 * away; and a box at its most height, which more text cannot change, was read at every key.
 *
 * So the text says first whether it could take fewer lines (mayTakeFewerLines), and the box whether it could be
 * shorter at all (leastHeight). A full fit is left for a key that may have taken a line away.
 */
import type { FitMode } from '@/components/common/textarea-fit';

/** What the box's style says of its height, in pixels. */
export interface BoxStyle { max: number; min: number; line: number; pad: number }

/** Letters that only make the word they are typed in wider. */
const WIDENS = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Nd}]+$/u;
/** Letters a line may break between, and what ends a word. */
const HAN = /^\p{Script=Han}+$/u;
const GAP = /^[ \n]+$/;
const breaks = (c: string) => c === '' || GAP.test(c) || HAN.test(c);
/** The character `s` starts or ends with, a pair of code units whole. */
const firstOf = (s: string) => { const c = s.codePointAt(0); return c === undefined ? '' : String.fromCodePoint(c); };
const lastOf = (s: string) => Array.from(s.slice(-2)).pop() ?? '';

/**
 * Whether `next` could take fewer lines than `prev` in a box of the same width. Words are put on a line while they
 * fit, so words added, or wider ones, never take a line away. What may: anything taken out, and a new place for a
 * line to break inside a word (a space, a newline, a Han letter), as the first part of the word may then go up a line. Pure.
 */
export function mayTakeFewerLines(prev: string, next: string): boolean {
  if (next.startsWith(prev)) return false;
  if (next.length <= prev.length) return true;
  let at = 0;
  while (at < prev.length && prev[at] === next[at]) at++;
  const rest = prev.slice(at);
  if (!next.endsWith(rest)) return true;
  const added = next.slice(at, next.length - rest.length);
  if (WIDENS.test(added)) return false;
  return !((GAP.test(added) || HAN.test(added)) && (breaks(lastOf(prev.slice(0, at))) || breaks(firstOf(rest))));
}

/** The least height `text` takes: its own lines, none of them wrapped. NaN when the style gives no line height. Pure. */
export function leastHeight(text: string, s: BoxStyle): number {
  return Math.min(s.max, Math.max(s.min, text.split('\n').length * s.line + s.pad));
}

/**
 * What a box that held `prev`, fitted, needs for `next`: null, nothing. `style`: null while not read (the first key
 * of a run), and then only a key at the end is spared a full fit. A box at its most height that scrolls says its
 * text's true height as it stands: asked at the fit, with every other read.
 */
export function keyFit(el: HTMLTextAreaElement, prev: string | null, next: string, style: BoxStyle | null): FitMode | (() => FitMode) | null {
  if (prev === null) return 'fit';
  // An empty box may stand taller than a line for its hint, which goes with the first letter.
  if (prev === '') return style && parseFloat(el.style.height) <= leastHeight(next, style) + 0.5 ? 'grow' : 'fit';
  if (!style) return next.startsWith(prev) ? 'grow' : 'fit';
  const height = parseFloat(el.style.height);
  const full = el.style.overflowY === 'auto' && Math.abs(height - style.max) < 0.5;
  if (!mayTakeFewerLines(prev, next)) return full ? null : 'grow';
  if (full) return () => (el.scrollHeight > el.clientHeight ? 'grow' : 'fit');
  return height <= leastHeight(next, style) + 0.5 ? 'grow' : 'fit';
}

/** A key this long after the last one reads the box's style again: what changes it (a text size, a turned phone) comes between two runs of keys. */
export const KEY_RUN_MS = 1_000;

/** The style of one box, read once in a run of keys. `kept`: what is known of it at a key; `read`: known, or read now. */
export interface StyleKeeper { kept: () => BoxStyle | null; read: (el: HTMLTextAreaElement) => BoxStyle }
export function styleKeeper(now: () => number = () => performance.now()): StyleKeeper {
  let style: BoxStyle | null = null, at = -Infinity;
  const kept = () => { const t = now(); if (t - at > KEY_RUN_MS) style = null; at = t; return style; };
  return {
    kept,
    read: (el) => {
      if (style) return style;
      const cs = getComputedStyle(el), px = (v: string) => parseFloat(v) || 0;
      // 200: a box with no most height of its own (textarea-fit.ts maxHeightOf).
      style = { max: parseFloat(cs.maxHeight) || 200, min: px(cs.minHeight), line: parseFloat(cs.lineHeight), pad: px(cs.paddingTop) + px(cs.paddingBottom) };
      return style;
    },
  };
}
