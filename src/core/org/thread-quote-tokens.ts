/**
 * A text as the quote rules read it (thread-hand-quote.ts: a hand-off quoting his words;
 * thread-matter-home.ts: his message quoting the node's): words, quote marks and line edges, and the
 * narrowest quote that counts. Pure, with no thread imports, so either rule loads it alone.
 */

/**
 * A message of his narrower than this never takes a thread (a wide character counts 2: CJK, kana,
 * Hangul, fullwidth forms). 12 leaves out the replies a hand-off may quote in passing ("ok",
 * "go ahead", "thanks!", "sounds good", a Chinese reply of up to five characters such as "fine, go
 * on"), and keeps his short one-sentence asks: six Chinese characters, or two or three English words.
 */
export const QUOTE_MIN_WIDTH = 12;

/**
 * One piece of a text as the quote rule reads it: a word (lower case, sentence marks off its two
 * ends), a quote mark, or a line edge. A quote mark keeps the mark (`c`), and an apostrophe-like one
 * where it stood (`edge`: at a word's start or its end), so a reader can pair marks
 * (thread-matter-home.ts quotedSpans: "growers'" is no quote).
 */
export type QuoteToken = { k: 'w'; t: string } | { k: 'q'; c?: string; edge?: 'head' | 'tail' } | { k: 'l' };

/** Quote marks that split a text wherever they stand: double, CJK corner, guillemet and fullwidth marks. */
const SPLIT_QUOTES = /(["\u201c\u201d\u201e\u201f\u00ab\u00bb\u300c-\u300f\u301d-\u301f\uff02])/u;
/** Quote marks that are also apostrophes ("don't"): a quote only at a word's two ends. */
const EDGE_QUOTE = /^['\u2018\u2019\u201a\u201b\u2039\u203a]$/u;
const MARK = /^[.,;:!?\u2026\u3001\u3002\uff0c\uff1b\uff1a\uff01\uff1f]$/u;
/** A fenced code block's fence line (Markdown): what stands inside is pasted text, never a quote. */
const FENCE = /^\s*(?:```|~~~)/u;
/** A line's own lead-in: Markdown quote prefixes (nested too), then one list marker. */
const LINE_LEAD = /^\s*(?:>\s?)*\s*(?:[-*+]\s+|\d+[.)]\s+)?/u;

/** One run of text between white space and split marks: its edge quotes and the word between them. */
function piece(raw: string, out: QuoteToken[]): void {
  const chars = [...raw];
  let a = 0;
  let b = chars.length;
  const head: QuoteToken[] = [];
  const tail: QuoteToken[] = [];
  for (;;) {
    while (a < b && MARK.test(chars[a])) a++;
    if (a < b && EDGE_QUOTE.test(chars[a])) { head.push({ k: 'q', c: chars[a], edge: 'head' }); a++; continue; }
    break;
  }
  for (;;) {
    while (b > a && MARK.test(chars[b - 1])) b--;
    if (b > a && EDGE_QUOTE.test(chars[b - 1])) { tail.unshift({ k: 'q', c: chars[b - 1], edge: 'tail' }); b--; continue; }
    break;
  }
  out.push(...head);
  if (b > a) out.push({ k: 'w', t: chars.slice(a, b).join('').toLowerCase() });
  out.push(...tail);
}

/**
 * A text as the quote rule reads it: words, quote marks and line edges, from the first line edge to
 * the last. Each line's `>` prefixes and list marker are off, and a fenced code block is one line
 * edge. Pure.
 */
export function quoteTokens(text: string): QuoteToken[] {
  const out: QuoteToken[] = [{ k: 'l' }];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (FENCE.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    for (const run of line.replace(LINE_LEAD, '').split(/\s+/u)) {
      for (const part of run.split(SPLIT_QUOTES)) {
        if (!part) continue;
        if (SPLIT_QUOTES.test(part)) out.push({ k: 'q', c: part });
        else piece(part, out);
      }
    }
    if (out[out.length - 1].k !== 'l') out.push({ k: 'l' });
  }
  if (out[out.length - 1].k !== 'l') out.push({ k: 'l' });
  return out;
}
