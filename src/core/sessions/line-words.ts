/**
 * The words of an instruction line, as the instruction diff compares two of them (instruction-diff.ts):
 * its content words and how much two lines share. Pure.
 */

/** Words that say nothing of what a rule is about: two different rules share them freely. */
const FILLER_WORDS = new Set(('a an the and or but of to in on at for from by with as is are be it its this that these those '
  + 'he she his her him they their them you your we our i me my so if then than when while do does every each any all').split(' '));
/**
 * The content words of a line as a set, for telling a rewording from another rule: filler left
 * out, and Chinese, written without spaces, one character a word.
 */
const wordsOf = (word: string): ReadonlySet<string> => new Set((word.toLowerCase().match(/\p{Script=Han}|[\p{L}\p{N}]+/gu) ?? [])
  .flatMap((t) => (/\p{Script=Han}/u.test(t) ? [...t] : [t])).filter((t) => !FILLER_WORDS.has(t)));
/**
 * wordsOf, kept for the lines in use: a comparison asks for every line beside every other one, so the
 * same few hundred lines were split again for each pair (2026-12-24 on the Mac: in 42 loop holds in
 * ten hours). Full, it starts over.
 */
const TOKENS_KEPT = 2_000;
const tokensKept = new Map<string, ReadonlySet<string>>();
let tokenSplits = 0;
export function tokens(word: string): ReadonlySet<string> {
  let kept = tokensKept.get(word);
  if (kept) return kept;
  if (tokensKept.size >= TOKENS_KEPT) tokensKept.clear();
  tokenSplits++;
  tokensKept.set(word, kept = wordsOf(word));
  return kept;
}
/** Tests only: how many lines were split into words so far. */
export const tokenSplitsForTest = (): number => tokenSplits;
/** How much two lines share: twice the common words over all words (1 the same words, 0 none). */
export function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const t of a) if (b.has(t)) common++;
  return (2 * common) / (a.size + b.size);
}
