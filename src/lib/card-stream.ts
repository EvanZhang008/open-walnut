/**
 * The live card (experiment threads_card_stream): which thread's words a reply that may still
 * stream holds so far, read by the reader's own pair rule (card-pairs.ts), so the words a card shows
 * while they are written are the words it keeps. Pure, shared with the web client (the thread cards
 * beside a session's chat: web/src/components/org/card-stream.ts).
 */
import { cardSpans, stripCardTags, type CardSpan } from './card-tag.js';
import { cardPairs, openingOf } from './card-pairs.js';

const HEAD = '<walnut-card';
const bare = (l: string) => l.replace(/\r$/u, '');

/** One thread's words of a reply that may still stream: `closed` once its end line came (threads_card_stream). */
export interface CardStreamPart { thread: string; words: string; closed: boolean }

/**
 * The pairs of a reply so far (card-pairs.ts, the reader's own rule): each pair that closed, with
 * exactly the words its card's part will hold, then the one still open, its words so far with no
 * step of a tag showing. A tag that has started and not closed ends the text here. A second pair
 * of one thread, and words of a pair that went wrong, are no card's: never streamed. Pure.
 */
export function cardStreamParts(text: string): CardStreamPart[] {
  if (!text.includes(HEAD)) return [];
  let lines = text.split('\n');
  const cutAt = cardSpans(lines).find((s) => s.open);
  if (cutAt) lines = lines.slice(0, cutAt.start);
  const spans = cardSpans(lines);
  const tagOf = (s: CardSpan) => lines.slice(s.start, s.end + 1).map(bare).join('\n');
  const opening = spans.map((s) => (s.closed ? openingOf(tagOf(s)) : null));
  if (!opening.some((o) => o && 'thread' in o)) return [];
  const pairs = cardPairs(lines, spans, opening, tagOf);
  const out: CardStreamPart[] = pairs.closed.map((p) => ({ thread: p.thread, words: pairs.parts[p.end] ?? '', closed: true }));
  if (pairs.open) out.push({ thread: pairs.open.thread, words: stripCardTags(lines.slice(pairs.open.from).map(bare).join('\n'), true).trim(), closed: false });
  return out;
}
