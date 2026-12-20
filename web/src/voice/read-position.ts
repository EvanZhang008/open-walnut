/**
 * Where the voice is in the words it says (voice-speaker.ts): from a share of a piece's sound to
 * a place in its text. Pure. The place is an estimate (no voice here reports word times), so it
 * is made to err behind the voice: a word half said does not count.
 */

/** The piece being said and how many of its characters were said so far. */
export interface Reading {
  text: string;
  at: number;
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
