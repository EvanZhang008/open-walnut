/**
 * The size of a passage: the budgets, and how a text is measured against them (chunk.ts, and the two
 * splitters split-anchors.ts and split-from-start.ts).
 */

import { isCjkCodePoint } from './tokenizer.js';

/** Token budget per passage. Under the tokenizer's 512 cap with room for the
 *  special tokens and for estimator error. */
export const PASSAGE_TOKEN_BUDGET = 480;
/** Hard character ceiling per passage. 1400 keeps the Latin chunk boundaries
 *  this index already had, so session chunking barely moves. */
export const PASSAGE_MAX_CHARS = 1400;
/** CJK/Kana/Hangul: about one token per character. */
export const CHARS_PER_TOKEN_CJK = 1;
/** Everything else: prose is ~4 chars/token and dense code ~2.5, so 3 is the
 *  safe middle. Deliberately an OVER-estimate — breaching the tokenizer cap
 *  loses text invisibly, while over-estimating only makes a passage smaller. */
export const CHARS_PER_TOKEN_OTHER = 3;
/**
 * Conservative token count for the tokenizer's 512 cap. Never an exact
 * tokenizer call: this runs per paragraph during indexing, and the only
 * requirement is that it does not UNDER-estimate.
 */
export function estimateTokens(text: string): number {
  return tokensOf(charCounts(text, isAscii(text)));
}

/** The two counts estimateTokens reads: CJK code points and every other one. */
export interface CharCounts { cjk: number; other: number }

// eslint-disable-next-line no-control-regex
const ASCII_ONLY = /^[\x00-\x7f]*$/;
/** Most text is ASCII, and a scan by regex costs a tenth of the walk over its code points. */
export const isAscii = (text: string): boolean => ASCII_ONLY.test(text);

/** `ascii`: the caller knows the text is (a splitter asks once for all of its paragraphs). */
export function charCounts(text: string, ascii = false): CharCounts {
  if (ascii) return { cjk: 0, other: text.length };
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (isCjkCodePoint(ch.codePointAt(0)!)) cjk++;
    else other++;
  }
  return { cjk, other };
}

export function tokensOf(c: CharCounts): number {
  return c.cjk * CHARS_PER_TOKEN_CJK + Math.ceil(c.other / CHARS_PER_TOKEN_OTHER);
}

/**
 * End index (exclusive) of the longest prefix of `text` starting at `start`
 * that fits both budgets. Walks code points so an astral CJK character is
 * never split in half.
 */
export function budgetedEnd(
  text: string,
  start: number,
  tokenBudget: number,
  charBudget: number,
): number {
  let tokens = 0;
  let others = 0;
  let i = start;
  while (i < text.length) {
    const code = text.codePointAt(i)!;
    const width = code > 0xffff ? 2 : 1;
    if (i + width - start > charBudget) break;
    let nextTokens: number;
    if (isCjkCodePoint(code)) {
      tokens += CHARS_PER_TOKEN_CJK;
      nextTokens = tokens + Math.ceil(others / CHARS_PER_TOKEN_OTHER);
    } else {
      others++;
      nextTokens = tokens + Math.ceil(others / CHARS_PER_TOKEN_OTHER);
    }
    if (nextTokens > tokenBudget) break;
    i += width;
  }
  return i;
}
