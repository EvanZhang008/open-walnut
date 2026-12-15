/**
 * How the one-row top of a chat (TopThreadRow.tsx) fits the column it is given. A Home column has
 * no floor of its own once the row cannot hold every column at 280 px (globals.css, "Floors": past
 * it the columns split what is left evenly), so the row must fit any width: at 1180 px wide, with
 * the Ask Walnut slot and three chats, each column is 187 px, and the row ran 66 px past it with
 * Show all out of sight (2026-12-15, a walk on the deployed build).
 *
 * What gives way, in order, each level keeping what the one before it kept minus one thing:
 *   0 `full`       every part; the title's words cut with an ellipsis, never under TITLE_WORDS_FLOOR
 *   1 `key-short`  the decision key keeps its dot and arrow, its words its name
 *   2 `no-count`   "N more" goes: the pager's "1 / N" says it already
 *   3 `no-words`   the title keeps its dot and chevron, its words its name
 *   4 `one-pager`  the arrows and "1 / N" fold into one key that steps on to the next thread
 *   5 `no-key`     the decision key goes: that one key steps to its thread too
 *   6 `no-title`   the title goes: the folded pager and Show all still reach every thread
 * The pager (or its one key) and Show all never shrink, and nothing runs past the row: no level
 * scrolls it sideways.
 */

export const ROW_LEVELS = ['full', 'key-short', 'no-count', 'no-words', 'one-pager', 'no-key', 'no-title'] as const;
export type RowLevel = (typeof ROW_LEVELS)[number];

/** The least of the title's words a level that shows them keeps: about six letters, never two. */
export const TITLE_WORDS_FLOOR = 40;

/** What each part of the row takes at its whole width, in px (measured with nothing cut). */
export interface RowParts {
  /** The row's own padding and border, both sides. */
  pad: number;
  /** The row's gap between two parts. */
  gap: number;
  /** The arrows and "1 / N". */
  pager: number;
  /** The one key they fold into. */
  pagerOne: number;
  /** The title key without its words (its dot, its chevron, its padding). */
  chrome: number;
  /** The title's words, whole. */
  words: number;
  /** "N more" and the working count; 0 when the row has none. */
  counts: number;
  /** The decision key with its words; 0 when the row has none. */
  key: number;
  /** The decision key short: its dot and arrow. */
  keyShort: number;
  /** Show all. */
  whole: number;
}

/** The room the row needs at `level`, with the title's words at their least. */
export function rowNeed(p: RowParts, level: number): number {
  const at = (name: RowLevel) => level >= ROW_LEVELS.indexOf(name);
  const parts: number[] = [at('one-pager') ? p.pagerOne : p.pager];
  if (!at('no-title')) parts.push(p.chrome + (at('no-words') ? 0 : Math.min(p.words, TITLE_WORDS_FLOOR)));
  if (!at('no-count') && p.counts > 0) parts.push(p.counts);
  if (!at('no-key') && p.key > 0) parts.push(at('key-short') ? p.keyShort : p.key);
  parts.push(p.whole);
  return p.pad + parts.reduce((sum, w) => sum + w, 0) + p.gap * (parts.length - 1);
}

/** The first level whose parts fit `width` (the row's own width), or the last one, which fits the least room. */
export function rowLevel(p: RowParts, width: number): number {
  for (let level = 0; level < ROW_LEVELS.length; level++) if (rowNeed(p, level) <= width + 0.5) return level;
  return ROW_LEVELS.length - 1;
}
