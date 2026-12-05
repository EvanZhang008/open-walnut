/**
 * A turn's messages read as one reply for its opening lines (experiment threads_card_stream;
 * 2026-12-05 review, M1): a thread's words may start in one message and end, with its line, in a
 * later one of the same turn (text, a tool call, more text: the pair holds; the Stop check sending
 * the turn back for a missing line, then the line alone in the next message). Each message is read
 * by readCardTags with what the messages before it left open (card-pairs.ts PairCarry); only the
 * last one says which threads' words never got their line. A turn with no opening line reads each
 * message exactly as readCardTags alone does. Pure, shared with the web client.
 */
import { readCardTags, type CardRead, type CardReadOptions } from './card-tag.js';
import { emptyCarry, type PairCarry } from './card-pairs.js';

/** Each message of a turn (oldest first) read with the pairs the ones before it left open. Pure. */
export function readCardTurn(messages: ReadonlyArray<string | undefined>, opts: Omit<CardReadOptions, 'carry' | 'last'> = {}): CardRead[] {
  if (!opts.reply) return messages.map((m) => readCardTags(m, opts));
  let carry: PairCarry = emptyCarry();
  return messages.map((m, i) => {
    const read = readCardTags(m, { ...opts, carry, last: i === messages.length - 1 });
    carry = read.carry ?? carry;
    return read;
  });
}

/** Whether any message of the turn holds an opening line: then no reader files the whole reply on a card. Pure. */
export function turnOpensCards(reads: readonly CardRead[]): boolean {
  return reads.some((r) => !!r.opens?.length);
}
