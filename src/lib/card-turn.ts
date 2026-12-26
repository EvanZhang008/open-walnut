/**
 * A turn's messages read as one reply for its opening lines (experiment threads_card_stream;
 * 2026-12-05 review, M1): a thread's words may start in one message and end, with its line, in a
 * later one of the same turn (text, a tool call, more text: the pair holds; the Stop check sending
 * the turn back for a missing line, then the line alone in the next message). Each message is read
 * by readCardTags with what the messages before it left open (card-pairs.ts PairCarry); only the
 * last one says which threads' words never got their line. A turn with no opening line reads each
 * message exactly as readCardTags alone does. Pure, shared with the web client.
 */
import { cardSpans, readCardTags, type CardRead, type CardReadOptions, type CardTag } from './card-tag.js';
import { emptyCarry, type PairCarry } from './card-pairs.js';
import { joinTurnWords, unitsRepeated, type TurnJoin } from './card-turn-join.js';

export * from './card-turn-join.js';

/** Each message of a turn (oldest first) read with the pairs the ones before it left open. Pure. */
export function readCardTurn(messages: ReadonlyArray<string | undefined>, opts: Omit<CardReadOptions, 'carry' | 'last'> = {}): CardRead[] {
  if (!opts.reply) return messages.map((m) => readCardTags(m, opts));
  let carry: PairCarry = emptyCarry();
  const reads = messages.map((m, i) => {
    const read = readCardTags(m, { ...opts, carry: { ...carry, msg: i }, last: i === messages.length - 1 });
    carry = read.carry ?? carry;
    return read;
  });
  // A merge line's claim granted in a later message (card-pairs.ts, mergeCloses): its words are its part in its own message.
  for (const x of carry.claims ?? []) {
    const r = x.granted !== undefined ? reads[x.msg] : undefined;
    // A decision the merge line carried (card-merge-line.ts) takes the line's words, as in its own message.
    const takes = (c: CardTag) => (r?.cards.some((d) => d.rides === x.by && d.thread === x.into) ? c.rides === x.by && c.thread === x.into : c.thread === x.by && c.merge === x.into);
    if (r) r.cards = r.cards.map((c) => (takes(c) ? { ...c, part: x.granted! } : c));
  }
  return reads;
}

/** A line's piece: its words above it (its part). Pure. */
export const pieceOf = (c: Pick<CardTag, 'part'>): string => (c.part ?? '').trim();

/**
 * A line that closes its thread on his own words (state done with words): the close thread_update makes with user_words.
 * It files no part, so the turn's other words cannot join it. Pure.
 */
export const closesNow = (c: Pick<CardTag, 'state' | 'words' | 'merge'>): boolean => c.state === 'done' && !!c.words && !c.merge;

/** Whether a line names Requests for its words (continues, replaces), one of the thread's or not. Pure. */
export const namesRequest = (c: Pick<CardTag, 'continues' | 'replaces' | 'byId'>): boolean => !!c.continues?.length || !!c.replaces || !!c.byId?.continues || !!c.byId?.replaces;
/** A line whose words only tell how the work goes: they have no place of their own, and go with the words before them. Pure. */
export const onlyTells = (c: Pick<CardTag, 'state' | 'update'>): boolean => (c.state === 'working' || c.state === 'waiting') && !c.update;

/**
 * Whether a thread's line (`part`: its own words) takes the turn's other words for that thread: every line but a close
 * on his words, and a decision with no words of its own, which keeps the description it has (2026-12-24: "Joined this
 * with the bed question." became one, and the store refused the decision). One rule for what is stored
 * (core/org/turn-words.ts) and what the chat draws (card-chat-pieces.ts). Pure.
 */
export const takesTurnWords = (c: Pick<CardTag, 'state' | 'words' | 'merge' | 'part'>): boolean => !closesNow(c) && (c.state !== 'needs' || !!c.part?.trim());

/**
 * Each message's line for `thread` with words, oldest first (a merge line speaks for none). A merge
 * into the thread between them changes nothing here: the card shows what the turn said on it, and each
 * of his questions keeps the words of the messages that answered it (core/org/reply-part-answers.ts
 * partByMessage, which joins by this rule within each merge's window). The lines name threads as the
 * caller gives them: the server names each as the thread is now first (reply-card-decision.ts
 * turnLinesNow), so an id a merge put under another thread joins that one. Pure.
 */
export function turnPiecesOf(reads: readonly Pick<CardRead, 'cards'>[], thread: string): string[] {
  return reads.flatMap((r) => r.cards.filter((c) => c.thread === thread && !c.merge).map(pieceOf)).filter(Boolean);
}

/** `thread`'s words in the turn by the rule above ('' for none), how they joined, and `total` when cut to `max`. Pure. */
export function turnWordsOf(reads: readonly Pick<CardRead, 'cards'>[], thread: string, opts: { max?: number } = {}): { words: string; joins: TurnJoin[]; total?: number } {
  return joinTurnWords(turnPiecesOf(reads, thread), opts);
}

/**
 * The counts of a turn's joins for its log row (reply-card.ts `reply card lines applied`), numbers
 * only, never words: per thread two or more messages spoke for, its pieces, how each after the first
 * joined, and for each the units of the earlier piece it repeats most and how many of them it
 * repeats whole. Absent when no thread joined. Pure.
 */
export function turnJoinsRow(reads: readonly Pick<CardRead, 'cards'>[]): { joined?: Array<{ pieces: number; joins: TurnJoin[]; units: number[]; equal: number[] }> } {
  const threads = [...new Set(reads.flatMap((r) => r.cards.filter((c) => !c.merge).map((c) => c.thread)))];
  const joined = threads.flatMap((thread) => {
    const pieces = turnPiecesOf(reads, thread);
    if (pieces.length < 2) return [];
    const most = pieces.slice(1).map((p, i) => pieces.slice(0, i + 1).map((e) => unitsRepeated(e, p))
      .reduce((m, r) => (r.equal > m.equal || (r.equal === m.equal && r.units > m.units) ? r : m), { units: 0, equal: 0 }));
    return [{ pieces: pieces.length, joins: joinTurnWords(pieces).joins, units: most.map((r) => r.units), equal: most.map((r) => r.equal) }];
  });
  return joined.length ? { joined } : {};
}

/**
 * Whether an opening line of the turn opened a thread's words: then no reader files the whole reply on a card. One right
 * over its own thread's line opened nothing (card-pairs.ts withoutEmptyOpenings): a turn of such lines reads as one with none. Pure.
 */
export function turnOpensCards(reads: readonly CardRead[]): boolean {
  return reads.some((r) => !!r.opens?.length && !!r.carry?.segs.length);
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
 * lines left out; a message of plain lines (no opening: each line's part is the words above it), the
 * words after its last line (2026-12-16 review of the misanswer fix); a message with no line, its whole
 * text. In order, a blank line between messages, '' for none. Words of a pair that is not read (a
 * thread opened again, a malformed opening) are inside a pair, never outside. The only text of a turn
 * whose lines name threads that could be the answer to a thread no line names (read by the answered
 * check, removed 2026-12-19 with threads_each_question). `texts`: the messages `reads` were read from, in order. Pure.
 */
export function turnTextOutsidePairs(reads: readonly CardRead[], texts: ReadonlyArray<string | undefined>): string {
  return reads.map((r, i) => (r.outside ?? (r.tagged ? textAfterLastLine(texts[i]) : r.text)).trim()).filter(Boolean).join('\n\n');
}

/** A message's words after its last card line (the tag rule's spans, card-tag.ts cardSpans): no line's part. All of it with no line. Pure. */
export function textAfterLastLine(text: string | undefined): string {
  const lines = (text ?? '').split('\n');
  const last = cardSpans(lines).at(-1);
  return last ? lines.slice(last.end + 1).join('\n') : (text ?? '');
}

/**
 * Whether a message's lines name a thread (an opening line, a state or merge line, read or not): the
 * one test of the whole-reply rule (org/thread-answer-rows.ts turnNamesThreads) and of the text the
 * answered check may file (org/turn-unpaired.ts unpairedOf). A line that names no thread ("none") does
 * not. Pure.
 */
export function readNamesThread(r: Pick<CardRead, 'cards' | 'opens' | 'unread'>): boolean {
  return r.cards.length > 0 || !!r.opens?.length || r.unread.length > 0;
}

/**
 * The turn's messages its lines are read from, oldest first, the reply last: every one with
 * `everyMessage` (threads_reply_is_card), else the reply alone, as is a turn end read with no words
 * (`wordless`, `settledOnly`). Pure.
 */
export function turnReplyTexts(input: { reply: string | undefined; replies?: readonly string[]; wordless?: boolean; settledOnly?: boolean }, everyMessage: boolean): Array<string | undefined> {
  return everyMessage && !input.wordless && !input.settledOnly && (input.replies?.length ?? 0) > 1 ? [...input.replies!.slice(0, -1), input.reply] : [input.reply];
}
