/**
 * The live card (experiment threads_card_stream): which thread's words a turn that may still
 * stream holds so far, read by the reader's own pair rule across the turn's messages (card-turn.ts,
 * card-pairs.ts), so the words a card shows while they are written are the words it keeps. Pure,
 * shared with the web client (the thread cards beside a session's chat:
 * web/src/components/org/card-stream.ts).
 */
import { cardSpans, stripCardTags } from './card-tag.js';
import { segText } from './card-pairs.js';
import { openingsAlone } from './card-open-inline.js';
import { readCardTurn } from './card-turn.js';

const HEAD = '<walnut-card';

/** One thread's words of a turn that may still stream: `closed` once its end line came (threads_card_stream). */
export interface CardStreamPart { thread: string; words: string; closed: boolean }

/**
 * The threads' words of a turn so far, its messages oldest first (card-pairs.ts): each thread
 * opened, with exactly the words its card's part holds once its line comes, and whether it came. A
 * tag that has started and not closed at the end ends the text there; the words still being written
 * show no step of a tag. A second opening of a thread, and words after an opening that went wrong,
 * are no card's: never streamed. Pure.
 */
export function cardStreamParts(texts: readonly string[]): CardStreamPart[] {
  if (!texts.some((t) => t.includes(HEAD))) return [];
  // An opening written inline goes on a line of its own first, as the reader reads it (card-open-inline.ts).
  const msgs = texts.map((t) => openingsAlone(t).text);
  const lines = (msgs[msgs.length - 1] ?? '').split('\n');
  const cutAt = cardSpans(lines).find((s) => s.open);
  if (cutAt) msgs[msgs.length - 1] = lines.slice(0, cutAt.start).join('\n');
  const reads = readCardTurn(msgs, { reply: true });
  const carry = reads[reads.length - 1]?.carry;
  if (!carry) return [];
  return carry.segs.map((seg, i) => {
    const words = i === carry.current ? soFar(segText(seg)) : segText(seg);
    // A thread a later message started over keeps the words it had until the new ones come (card-pairs.ts).
    return { thread: seg.thread, words: words || seg.before || '', closed: seg.taken };
  });
}

/**
 * The words still being written: no step of a tag, a line that so far is any start of one ("<",
 * "<walnut-") too, which the chat's other layers hold and the card has none of. Pure.
 */
function soFar(words: string): string {
  const shown = stripCardTags(words, true);
  const cut = shown.lastIndexOf('\n');
  const last = shown.slice(cut + 1).trim();
  return (last && HEAD.startsWith(last) ? shown.slice(0, Math.max(0, cut)) : shown).trim();
}
