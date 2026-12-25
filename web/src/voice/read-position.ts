/**
 * Where the voice is in the words it says (voice-speaker.ts): from a share of a piece's sound to
 * a place in its text, and from a place to where a held piece goes on from. Pure. The place is an
 * estimate (no voice here reports word times), so it is made to err behind the voice: a word half
 * said does not count.
 */

/** The piece being said and how many of its characters were said so far. */
export interface Reading {
  text: string;
  at: number;
}

/** A place a voice reported itself: when (any clock, in seconds) and how many characters were said by then. */
export type SaidAt = readonly [at: number, chars: number];

/** The last place reported at or before `then` (`marks` oldest first); 0, nothing said, before the first. */
export function saidBy(marks: readonly SaidAt[], then: number): number {
  let chars = 0;
  for (const [at, said] of marks) {
    if (at > then) break;
    chars = said;
  }
  return chars;
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;
/** A character of a word written with spaces around it (not Chinese or Japanese). */
const inWord = (ch: string) => /[\p{L}\p{N}'\u2019]/u.test(ch) && !CJK.test(ch);

/**
 * `at` moved back to the start of the word it falls strictly inside, so a word half said does not
 * count as said (Chinese and Japanese are counted by the character: left as is). A place at a
 * word's edge stays: unlike utils/dictation-landing.ts wordStart, which is about a caret and
 * gives the start of the word that ends there.
 */
export function saidUpTo(text: string, at: number): number {
  let i = Math.max(0, Math.min(text.length, at));
  while (i > 0 && i < text.length && inWord(text[i - 1]!) && inWord(text[i]!)) i--;
  return i;
}

/**
 * How many characters of `text` are said after `share` (0..1) of its sound. Sound is spread the
 * way the length is estimated (stream-reader.ts estimatedSeconds): a Chinese or Japanese character
 * is one beat, a word written with spaces a beat and a half whatever its length, marks none. So a
 * long English word inside a Chinese sentence does not pull the place ahead.
 */
export function charsSaid(text: string, share: number): number {
  const weights: number[] = [];
  let total = 0;
  for (let i = 0; i < text.length;) {
    const ch = text[i]!;
    if (CJK.test(ch)) { weights.push(0.25); total += 0.25; i++; continue; }
    if (!inWord(ch)) { weights.push(0); i++; continue; }
    let j = i;
    while (j < text.length && inWord(text[j]!)) j++;
    for (let k = i; k < j; k++) weights.push(0.4 / (j - i));
    total += 0.4;
    i = j;
  }
  if (total <= 0) return share >= 1 ? text.length : 0;
  if (share >= 1) return text.length;
  const want = Math.max(0, share) * total;
  let sum = 0;
  for (let i = 0; i < weights.length; i++) {
    sum += weights[i]!;
    if (sum > want + 1e-9) return i;
  }
  return text.length;
}

/**
 * Where a sentence or a clause ends, up to the first character of what follows. Written with
 * spaces: the mark, any closing quote or bracket, then white space or a Chinese or Japanese
 * character (so "3.5", "1,000" and "10:30" hold none). Chinese and Japanese marks need no space
 * after them. A line break is one too.
 */
const CLAUSE_END = /[.!?,;:]+["'\u2019\u201d)\]]*(?:\s+|(?=[\u3040-\u30ff\u3400-\u9fff]))|[\u3002\uff01\uff1f\uff0c\uff1b\uff1a\u2026]+[\u201d\u2019\u300d\u300f\uff09]*\s*|\n\s*/gu;
const HAS_WORD = /[\p{L}\p{N}]/u;

/**
 * Where a piece held with `at` of its characters said goes on from: the start of the sentence or
 * clause `at` is in (the last one that began at or before `at`), so it never goes on from the
 * middle of a word and never leaves out a word that was not said. 0, the piece's start, when no
 * sentence or clause ended before `at` (a hold in the first words, a piece with no mark in it).
 * Something is always left to say from there: a mark that ends the piece is no place to go on from.
 * `most`: at most this many of its sentences and clauses are taken to have ended.
 */
export function clauseStart(text: string, at: number, most = Infinity): number {
  const upTo = Math.max(0, Math.min(text.length, at));
  let start = 0;
  let ended = 0;
  for (const mark of text.matchAll(CLAUSE_END)) {
    const end = (mark.index ?? 0) + mark[0].length;
    if (end > upTo || ++ended > most) break;
    if (HAS_WORD.test(text.slice(end))) start = end;
  }
  return start;
}
