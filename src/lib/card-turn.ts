/**
 * A turn's messages read as one reply for its opening lines (experiment threads_card_stream;
 * 2026-12-05 review, M1): a thread's words may start in one message and end, with its line, in a
 * later one of the same turn (text, a tool call, more text: the pair holds; the Stop check sending
 * the turn back for a missing line, then the line alone in the next message). Each message is read
 * by readCardTags with what the messages before it left open (card-pairs.ts PairCarry); only the
 * last one says which threads' words never got their line. A turn with no opening line reads each
 * message exactly as readCardTags alone does. Pure, shared with the web client.
 */
import { readCardTags, type CardRead, type CardReadOptions, type CardTag } from './card-tag.js';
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

/**
 * One turn, one thread, its words from several messages (threads_reply_is_card; 2026-12-06, real
 * use: 24 of 976 turns with lines, a Stop hook that is not Walnut's sent the turn on and a second
 * message added a few sentences under the same thread's line; the card kept only those and the
 * answer was on no card). The card is what the conversation shows for that thread in that turn:
 *  - a later message's words for a thread whose earlier words were a result (a line in answered,
 *    done or needs) are ADDED below them, in the order written;
 *  - they REPLACE the earlier words when those were holding words (a line in working, waiting or
 *    pending: the interim message before the tool calls), or when they rewrite them (REWRITE_SHARE
 *    of the earlier words found again in the later ones: rewriteShare);
 *  - a later line with no words changes no words (review r5, F2); across turns nothing joins.
 * The one rule for every reader of a turn's words for a card: the turn-end write (turnWordsOf, via
 * withTurnParts in core/org/reply-card.ts and reply-card-earlier.ts), with or without opening lines
 * (card-pairs.ts gives each message's pair its own words, as an end line gives a message's words),
 * and the live card (card-stream.ts), so the words a card shows while the later message is written
 * are the words it keeps. Guard: tests/lib/turn-words-readers-guard.test.ts.
 */
export type TurnJoin = 'first' | 'added' | 'replaced_holding' | 'rewrite';
/** One message's words for a thread: `held` when its line kept the work open (working, waiting, pending). */
export interface TurnPiece { words: string; held: boolean }

/** A line in these states keeps the work open: its words are holding words, which later words replace. */
export const HOLDING_STATES: ReadonlySet<string> = new Set(['working', 'waiting', 'pending']);
/**
 * The share of the earlier words found again in the later ones at or above which the later words
 * rewrite them (chosen on the 24 real turns, where the share ran 0 to 0.38, median 0.02, and on
 * built rewrites: a repeat with one sentence changed reads 0.8 and up). A wrong rewrite loses an
 * answer, a wrong addition says a thing twice: below it, an addition, as the chat shows both.
 */
export const REWRITE_SHARE = 0.7;
const GRAM = 8;

/** The pieces of 8 characters of `s`, its white space taken out (a CJK text reads the same). Pure. */
function grams(s: string): Set<string> {
  const flat = s.replace(/\s+/gu, '');
  const out = new Set<string>();
  for (let i = 0; i + GRAM <= flat.length; i++) out.add(flat.slice(i, i + GRAM));
  return out;
}

/** The share (0 to 1) of `earlier`'s 8-character pieces found again in `later`; 0 when `earlier` has none. Pure. */
export function rewriteShare(earlier: string, later: string): number {
  const a = grams(earlier);
  if (!a.size) return 0;
  const b = grams(later);
  let n = 0;
  for (const g of a) if (b.has(g)) n++;
  return n / a.size;
}

/** The words of one thread's pieces in a turn, oldest first, by the rule above, and how each piece after the first joined. Pure. */
export function joinTurnWords(pieces: readonly TurnPiece[]): { words: string; joins: TurnJoin[] } {
  const kept: TurnPiece[] = [];
  const joins: TurnJoin[] = [];
  for (const p of pieces) {
    const words = p.words.trim();
    if (!words) continue;
    const last = kept[kept.length - 1];
    if (!last) { kept.push({ words, held: p.held }); joins.push('first'); continue; }
    if (last.held) { kept.pop(); kept.push({ words, held: p.held }); joins.push('replaced_holding'); continue; }
    const whole = kept.map((k) => k.words).join('\n\n');
    if (rewriteShare(whole, words) >= REWRITE_SHARE) { kept.length = 0; kept.push({ words, held: p.held }); joins.push('rewrite'); continue; }
    if (kept.length > 1 && rewriteShare(last.words, words) >= REWRITE_SHARE) { kept.pop(); kept.push({ words, held: p.held }); joins.push('rewrite'); continue; }
    kept.push({ words, held: p.held });
    joins.push('added');
  }
  return { words: kept.map((k) => k.words).join('\n\n'), joins };
}

/** A line's piece: its words above it (its part) and whether its state keeps the work open. Pure. */
export const pieceOf = (c: Pick<CardTag, 'part' | 'state'>): TurnPiece => ({ words: (c.part ?? '').trim(), held: HOLDING_STATES.has(c.state ?? '') });

/**
 * Each message's line for `thread` with words, oldest first (a merge line speaks for none). A merge
 * into the thread between them changes nothing here: the card shows what the turn said on it, and each
 * of his questions keeps the words of the messages that answered it (core/org/reply-part-answers.ts
 * partByMessage, which joins by this rule within each merge's window). Pure.
 */
export function turnPiecesOf(reads: readonly Pick<CardRead, 'cards'>[], thread: string): TurnPiece[] {
  return reads.flatMap((r) => r.cards.filter((c) => c.thread === thread && !c.merge).map(pieceOf)).filter((p) => p.words);
}

/** `thread`'s words in the turn by the rule above ('' for none), and how they joined. Pure. */
export function turnWordsOf(reads: readonly Pick<CardRead, 'cards'>[], thread: string): { words: string; joins: TurnJoin[] } {
  return joinTurnWords(turnPiecesOf(reads, thread));
}

/**
 * `cards` (lines of the turn's messages, as read) with each part the turn's words for its thread
 * (turnWordsOf): a thread two messages speak for keeps both, a card with none of its own the
 * turn's. A merge line keeps its own (it speaks for no words). Pure.
 */
export function withTurnParts(cards: readonly CardTag[], reads: readonly Pick<CardRead, 'cards'>[]): CardTag[] {
  if (reads.length < 2) return [...cards];
  return cards.map((c) => {
    if (c.merge) return c;
    const { words } = turnWordsOf(reads, c.thread);
    return words && words !== (c.part ?? '').trim() ? { ...c, part: words } : c;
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
