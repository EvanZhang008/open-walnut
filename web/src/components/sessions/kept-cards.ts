/**
 * Which replies of a turn hold a card he reads (threads_chat_cards), so the turn's "Worked for" fold never takes
 * them: only his Acknowledge folds a card (2026-12-23, the user). A card written before the turn's last words was
 * short words on the way to the fold, and went in with the steps: one that asked him while the turn went on left
 * the chat a second after he chose on it (QA, same day). Bare holding words of a thread (a light card) still fold,
 * and so does a card the same turn writes again below (a reply sent back and rewritten): its newest one stays.
 */
import { memoByText } from '../../../../src/lib/bounded-cache';
import { CARD_STREAM_READ } from '../../../../src/lib/card-stream';
import { hasCardLine, readCardTags } from '../../../../src/lib/card-tag';
import { lightPartOf } from './chat-thread-card-model';

/** The threads the card lines in `lines` write a card of, those of bare holding words left out; joined by a space. */
const threadsOf = memoByText((key): string => {
  const at = key.indexOf('\u0000');
  const words = key.slice(0, at);
  const lines = key.slice(at + 1);
  if (!hasCardLine(lines)) return '';
  return [...new Set(readCardTags(lines, CARD_STREAM_READ).cards.filter((c) => !lightPartOf({ closed: true, tag: c }, words)).map((c) => c.thread))].join(' ');
});

/** A reply: its words as shown and the lines Walnut left out of them (a streaming one's text holds both). */
export interface CardReply { words: string; lines: string }

/**
 * Of a turn's replies in order, the ones that hold the turn's newest card of some thread (their keys). Pure.
 */
export function keptCardKeys<K>(replies: Iterable<readonly [K, CardReply]>): ReadonlySet<K> {
  const newest = new Map<string, K>();
  for (const [key, r] of replies) for (const id of threadsOf(`${r.words}\u0000${r.lines}`).split(' ')) if (id) newest.set(id, key);
  return new Set(newest.values());
}
