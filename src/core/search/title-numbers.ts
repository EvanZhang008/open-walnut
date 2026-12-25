/**
 * The numbers of a query, read against a title. The word list of a search keeps no term of one
 * character (contentQueryTerms), so the 4 and the 8 of "engine-x-4-8" are in none of its counts and
 * a title about engine x 5 read as naming the query in full, while the one about 4.8 lost.
 */
const tokensOf = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u);
const SINGLE_DIGIT = /(?<!\d)\d(?![\d\p{L}])/gu;

/** The one-digit numbers that stand alone in a query ("4-8", "v 2"), each once. */
export function singleDigits(query: string): string[] {
  return [...new Set(tokensOf(query).filter((t) => /^\d$/.test(t)))];
}

/** The one-digit numbers a title holds, each once ("4.8" holds two, "2026" none). */
export function singleDigitsIn(title: string): Set<string> {
  return new Set(title.match(SINGLE_DIGIT) ?? []);
}

/** Whether a title holds every number of the query, of any length: one that lacks a number names something else. */
export function numberChecker(query: string): (title: string) => boolean {
  const wanted = [...new Set(tokensOf(query).filter((t) => /^\d+$/.test(t)))];
  if (wanted.length === 0) return () => true;
  return (title) => {
    const held = new Set(title.match(/\d+/g) ?? []);
    return wanted.every((n) => held.has(n));
  };
}
