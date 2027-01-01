/**
 * A card line with an emoji and no state is a receipt: his message was taken in, and nothing is his to read or to answer
 * (card-react.ts). So words written right above one are the chat's alone, as those above a line with owed="yes" are
 * (card-merge-line.ts isReceipt): what reads a turn for its cards reads it without them, and the session is told once.
 *
 * Words with their own line right below the emoji are that line's, and so are the words of a pair that goes on below it. A pair
 * with nothing but the emoji to close it is a receipt too, its opening with it.
 * Told by the lines' shape, never by what the words say. Pure.
 */
import { cardSpans, type CardSpan } from './card-tag.js';
import { receiptWords } from './card-merge-line.js';
import { openingsAlone } from './card-open-inline.js';
import { openingOf, tagText } from './card-pairs.js';
import { reactsOf } from './card-react.js';
import { splitInternalLines } from './internal-lines.js';
import { readTurnMarker } from './turn-end-marker.js';

/** The words of `text` a person reads: no marker, no line for Walnut. Pure. */
export const readableWords = (text: string): string => readTurnMarker(splitInternalLines(text).text).text.trim();

/** One message read for its receipts. */
export interface ReceiptCut {
  /** The message without the words above its receipts; the receipts stay. */
  text: string;
  /** What the session is told of words taken off so, one for each receipt that had some. */
  notes: Array<{ thread?: string; error: string }>;
}

const NAMED = /\sthread="(th-[0-9a-f]+)"/u, OPEN = /\sopen="(th-[0-9a-f]+)"/u, REACT = /\sreact="/u, OWED = /\sowed="yes"/u;
/** What the agent is told, once after the turn. */
export const receiptOnlyWords = (thread: string | undefined): string =>
  `${thread ?? 'a card line'}: a line with an emoji and no state only says his message was received, so the words above it are in the chat only. If they answer him, write them again above a line with a state.`;

export function withoutReceiptWords(text: string): ReceiptCut {
  if (!text.includes('react="')) return { text, notes: [] };
  const lines = openingsAlone(text).text.split('\n'), blank = (from: number, to: number): boolean => !lines.slice(from, to).some((l) => l.trim());
  // An opening with an emoji and nothing of its own below it opens nothing: it is a receipt on that thread.
  const opened = cardSpans(lines);
  opened.forEach((s, n) => {
    const tag = s.closed ? tagText(lines, s) : '', id = OPEN.exec(tag)?.[1];
    if (!id || !REACT.test(tag) || NAMED.test(tag) || !blank(s.end + 1, opened[n + 1]?.start ?? lines.length)) return;
    if (opened[n + 1] && namedIn(lines, opened[n + 1]!) === id) return;
    lines.splice(s.start, s.end - s.start + 1, tag.trim().replace(OPEN, ` thread="${id}"`), ...new Array<string>(s.end - s.start).fill(''));
  });
  const spans = cardSpans(lines), only = new Set(reactsOf(spans, (s) => tagText(lines, s)).alone);
  const notes: ReceiptCut['notes'] = [];
  spans.forEach((s, n) => {
    if (!only.has(s)) return;
    // The next line that says more than an emoji, with no words between: those above both are its.
    let to = n + 1;
    while (spans[to] && only.has(spans[to]!) && blank(spans[to - 1]!.end + 1, spans[to]!.start)) to++;
    if (spans[to] && blank(spans[to - 1]!.end + 1, spans[to]!.start) && !openingOf(tagText(lines, spans[to]!))) return;
    const above = spans[n - 1], o = above?.closed ? openingOf(tagText(lines, above)) : null, pair = o && 'thread' in o ? o.thread : undefined;
    if (pair && spans.slice(n + 1).some((x) => !only.has(x) && namedIn(lines, x) === pair)) return;
    const from = above ? above.end + 1 : 0, words = lines.slice(from, s.start).join('\n');
    lines.fill('', pair ? above!.start : from, s.start);
    const tag = tagText(lines, s), thread = NAMED.exec(tag)?.[1] ?? pair;
    if (readableWords(words)) notes.push({ ...(thread ? { thread } : {}), error: OWED.test(tag) ? receiptWords(thread ?? 'a card line') : receiptOnlyWords(thread) });
  });
  return { text: lines.join('\n'), notes };
}

const namedIn = (lines: readonly string[], s: CardSpan): string | undefined => (s.closed ? NAMED.exec(tagText(lines, s))?.[1] : undefined);

/** `text` has words no card line takes: below its last one, or any where it has none. A receipt is no such line, nor are the words above it (withoutReceiptWords). Pure. */
export function looseWordsIn(text: string): boolean {
  const lines = withoutReceiptWords(text).text.split('\n'), spans = cardSpans(lines), only = new Set(reactsOf(spans, (s) => tagText(lines, s)).alone);
  for (const s of only) lines.fill('', s.start, s.end + 1);
  return !!readableWords(lines.slice((spans.filter((s) => !only.has(s)).at(-1)?.end ?? -1) + 1).join('\n'));
}
