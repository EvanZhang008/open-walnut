/**
 * Where the sentences of one line end: THE ONE READER of it for a card's head line and what stands under it. A full stop, a question or
 * an exclamation mark before a space, and their CJK marks. A full stop is none where the sentence goes on after it: before a number or
 * a small letter ("No. 5", "e.g. brass"), as Intl.Segmenter reads it, and after a short title before a name ("Mrs. Reed", "Dr. Hill"),
 * which the segmenter takes for an end (2026-12-28: a decision that opened "Hello Mrs. Reed," had "Hello Mrs." taken off it as its
 * head's line, and its box began at "Reed,"). Pure, browser-safe.
 */
const MARKS = /[.!?]+[*_`]*(?=\s|$)|[\u3002\uff01\uff1f]+[*_`]*/gu;
/** A title as it is written before a name, by its shape: a capital and small consonants alone, which no word of a sentence is. */
const TITLE = /(?:^|[^\p{L}\p{N}])\p{Lu}[^\P{Ll}aeiouy]{1,3}\.$/u;

let reader: Intl.Segmenter | null | undefined;
const segmenter = (): Intl.Segmenter | null => (reader === undefined ? (reader = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'sentence' }) : null) : reader);

/** The sentence that has a full stop at the end of `before` goes on with `after`. */
function goesOn(before: string, after: string): boolean {
  const next = after.replace(/^[\s*_`]+/, '');
  if (!next || !before.endsWith('.')) return false;
  if (/^\p{Lu}/u.test(next) && TITLE.test(before)) return true;
  // The word before it and the start of what follows are all the rule reads.
  const seg = segmenter(), word = /\S+$/.exec(before)![0].slice(-24);
  return !!seg && !seg.segment(`${word} ${next.slice(0, 48)}`).containing(word.length + 1)!.index;
}

/** Each place in `line` where a sentence ends, past its mark and the emphasis that closes on it; the end of a line with no mark is none. */
export function sentenceEnds(line: string): number[] {
  return [...line.matchAll(MARKS)].filter((m) => !goesOn(line.slice(0, m.index + m[0].replace(/[*_`]+$/, '').length), line.slice(m.index + m[0].length))).map((m) => m.index + m[0].length);
}

/** `line` up to its first sentence end; all of it where it has none. */
export const firstSentenceIn = (line: string): string => line.slice(0, sentenceEnds(line)[0] ?? line.length);
