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

/**
 * What the turn's row in the log says of its openings, ids and counts only (reply-card.ts `reply card
 * lines applied`): `pairs`, the threads whose words were read between an opening and its end line;
 * `inline`, how many openings were read off a line that also held words (card-open-inline.ts);
 * `unclosed`, the threads opened with no end line by the turn's end. Each absent when none. Pure.
 */
export function turnPairsRow(reads: readonly CardRead[]): { pairs?: string[]; inline?: number; unclosed?: string[] } {
  const segs = reads[reads.length - 1]?.carry?.segs ?? [];
  const pairs = segs.filter((s) => s.taken).map((s) => s.thread);
  const unclosed = segs.filter((s) => !s.taken).map((s) => s.thread);
  const inline = reads.reduce((n, r) => n + (r.inline?.length ?? 0), 0);
  return { ...(pairs.length ? { pairs } : {}), ...(inline ? { inline } : {}), ...(unclosed.length ? { unclosed } : {}) };
}

/**
 * The turn's text outside every thread's words (threads_card_stream; review round 3): a message read
 * by pairs gives what no pair holds, one read before the turn's first opening its whole text, card
 * lines left out; in order, a blank line between messages, '' for none. Words of a pair that is not
 * read (a thread opened again, a malformed opening) are inside a pair, never outside. The only text
 * of a turn that opened cards that can be the answer to a thread it never opened
 * (org/thread-answered-check.ts). Pure.
 */
export function turnTextOutsidePairs(reads: readonly CardRead[]): string {
  return reads.map((r) => (r.outside ?? r.text).trim()).filter(Boolean).join('\n\n');
}

/**
 * The turn's messages its lines are read from, oldest first, the reply last: every one with
 * `everyMessage` (threads_reply_is_card), else the reply alone, as is a turn end read with no words
 * (`wordless`, `settledOnly`). Pure.
 */
export function turnReplyTexts(input: { reply: string | undefined; replies?: readonly string[]; wordless?: boolean; settledOnly?: boolean }, everyMessage: boolean): Array<string | undefined> {
  return everyMessage && !input.wordless && !input.settledOnly && (input.replies?.length ?? 0) > 1 ? [...input.replies!.slice(0, -1), input.reply] : [input.reply];
}
