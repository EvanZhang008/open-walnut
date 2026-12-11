/**
 * The live card (experiment threads_card_stream): which thread's words a turn that may still
 * stream holds so far, read by the reader's own pair rule across the turn's messages (card-turn.ts,
 * card-pairs.ts), so the words a card shows while they are written are the words it keeps. Pure,
 * shared with the web client (the thread cards beside a session's chat:
 * web/src/components/org/card-stream.ts).
 */
import { cardSpans, stripCardTags, type CardReadOptions } from './card-tag.js';
import { segText } from './card-pairs.js';
import { openingsAlone } from './card-open-inline.js';
import { joinTurnWords, pieceOf, readCardTurn, turnPiecesOf } from './card-turn.js';

const HEAD = '<walnut-card';

/**
 * How the live card reads a turn's lines: by pairs, with every attribute a switch may allow
 * (card-tag.ts CARD_SHOW_READ: under, and the line's word on its reply, state="update", continues,
 * replaces), as the web's hidden lines read them. Only a page reads it (the web's cards beside a
 * session; the phone keeps its own port of the same cases): no write follows, so a line the turn's
 * end reads closes its thread's words while they stream, and one a switch refuses there is still
 * the end's to refuse (its card is the end's). Before stage 3d it read by pairs alone, and such a
 * line was no line there: its words were dropped, or streamed as still open.
 */
// CARD_SHOW_READ's attributes written out, so no spread sets `reply` (tests/core/org/reply-writers-guard.test.ts);
// tests/lib/card-tag-readers-guard.test.ts pins it equal to CARD_SHOW_READ by pairs, less `underApart`
// (threads_followup_joins): the phone's port reads the same cases (tests/fixtures/card-stream/cases.json),
// so the live card takes under with apart only together with that port.
export const CARD_STREAM_READ: Readonly<CardReadOptions> = { under: true, said: true, reply: true };

/** One thread's words of a turn that may still stream: `closed` once its end line came (threads_card_stream). */
export interface CardStreamPart { thread: string; words: string; closed: boolean }

/**
 * The threads' words of a turn so far, its messages oldest first (card-pairs.ts): each thread
 * opened, with exactly the words its card's part holds once its line comes (the turn's rule across
 * its messages: card-turn.ts joinTurnWords), and whether it came. A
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
  const reads = readCardTurn(msgs, CARD_STREAM_READ);
  const carry = reads[reads.length - 1]?.carry;
  if (!carry) return [];
  return carry.segs.map((seg, i) => {
    // Its words by the turn's rule (card-turn.ts joinTurnWords): every message's line for it so far,
    // then, while its line has not come, the words being written, below a result or in place of
    // holding words; an earlier message's words stay until new ones come.
    // A merge line that closed this thread's words (card-pairs.ts) holds them as its part: they stay on this card.
    const pieces = reads.some((r) => r.cards.some((c) => c.merge === seg.thread && c.part))
      ? reads.flatMap((r) => r.cards.filter((c) => (c.thread === seg.thread && !c.merge) || c.merge === seg.thread).map(pieceOf)).filter((p) => p.words)
      : turnPiecesOf(reads, seg.thread);
    if (!seg.taken) {
      // A pair of it an earlier message left open: holding words, kept until new ones come (card-pairs.ts `before`).
      if (seg.before) pieces.push({ words: seg.before, held: true });
      pieces.push({ words: i === carry.current ? soFar(segText(seg)) : segText(seg), held: false });
    }
    return { thread: seg.thread, words: joinTurnWords(pieces).words, closed: seg.taken };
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
