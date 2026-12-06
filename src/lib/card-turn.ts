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
 *    pending: the interim message before the tool calls), or an earlier piece they rewrite, in its
 *    place, the others kept in order. A rewrite says everything of substance the earlier piece said:
 *    each of its sentences and lines is found again in the later words (rewrites); one that is not
 *    means an addition, and both stay (review 1206 r1, M2: a long head both messages shared, a quote,
 *    a code block or a table, outweighed the one line that was the answer);
 *  - a later line with no words changes no words (review r5, F2); across turns nothing joins;
 *  - over the card's cap (`max`), the newest words stay whole and the oldest lose their end (F3).
 * The one rule for every reader of a turn's words for a card: the turn-end write (turnWordsOf, via
 * withTurnParts in core/org/reply-card.ts and reply-card-earlier.ts, over lines named as the threads
 * are now: reply-card-decision.ts turnLinesNow), the per-question split after a merge
 * (reply-part-answers.ts), with or without opening lines (card-pairs.ts gives each message's pair its
 * own words), and the live card (card-stream.ts), so the words a card shows while the later message
 * is written are the words it keeps. Guard: tests/lib/turn-words-readers-guard.test.ts.
 */
export type TurnJoin = 'first' | 'added' | 'replaced_holding' | 'rewrite';
/** One message's words for a thread: `held` when its line kept the work open (working, waiting, pending). */
export interface TurnPiece { words: string; held: boolean }

/** A line in these states keeps the work open: its words are holding words, which later words replace. */
export const HOLDING_STATES: ReadonlySet<string> = new Set(['working', 'waiting', 'pending']);
/**
 * A sentence or line of the earlier words is found again in the later ones when at least this share
 * of its pieces is there (one changed number or word in a sentence still reads as the same sentence).
 * A piece is 8 characters, or 2 in a sentence mostly of CJK characters (each one carries about what
 * four letters do, so 8 of them span a clause and one changed word took most of them). Chosen on the
 * review's cases, ten kinds of rewrite and the 24 real turns: see tests/lib/card-turn-join.test.ts.
 */
export const UNIT_FOUND = 0.6;
const GRAM = 8;
const GRAM_CJK = 2;
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/gu;

/** The pieces of `n` characters of `s`, its white space taken out. Pure. */
function grams(s: string, n = GRAM): Set<string> {
  const flat = s.replace(/\s+/gu, '');
  const out = new Set<string>();
  for (let i = 0; i + n <= flat.length; i++) out.add(flat.slice(i, i + n));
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

/** The sentences and lines of `text`: each line, cut after a sentence's end (. ! ? ; and their CJK forms). Pure. */
export function unitsOf(text: string): string[] {
  return text.split('\n').flatMap((l) => l.split(/(?<=[.!?;])\s+|(?<=[\u3002\uff01\uff1f\uff1b])/u)).map((u) => u.trim()).filter(Boolean);
}

/**
 * The share (0 to 1) of `earlier`'s sentences and lines found again in `later` (UNIT_FOUND of each
 * one's pieces, or the whole of one too short to have any); 1 for nothing to find. Pure.
 */
export function rewriteCover(earlier: string, later: string): number {
  const units = unitsOf(earlier);
  if (!units.length) return 1;
  const flatLater = later.replace(/\s+/gu, '');
  const inLater = new Map<number, Set<string>>();
  let found = 0;
  for (const u of units) {
    const flat = u.replace(/\s+/gu, '');
    const n = (flat.match(CJK)?.length ?? 0) * 2 > flat.length ? GRAM_CJK : GRAM;
    const g = grams(flat, n);
    if (!inLater.has(n)) inLater.set(n, grams(later, n));
    const b = inLater.get(n)!;
    if (g.size ? [...g].filter((x) => b.has(x)).length / g.size >= UNIT_FOUND : flatLater.includes(flat)) found++;
  }
  return found / units.length;
}

/** `later` rewrites `earlier`: every sentence and line of it is found again (rewriteCover 1). Pure. */
export const rewrites = (earlier: string, later: string): boolean => rewriteCover(earlier, later) === 1;

/** `text` cut to at most `n` characters, back to a space near the end when there is one. Pure. */
function cutTo(text: string, n: number): string {
  if (text.length <= n) return text;
  const head = text.slice(0, Math.max(0, n));
  const space = head.search(/\s\S*$/u);
  return (space > n - 80 && space > 0 ? head.slice(0, space) : head).trimEnd();
}

/** The kept pieces within `max` characters, joined: the newest whole, the oldest losing their end first. Pure. */
function within(kept: readonly string[], max: number | undefined): { words: string; total?: number } {
  const words = kept.join('\n\n');
  if (max === undefined || words.length <= max) return { words };
  const out: string[] = [];
  let room = max;
  for (let i = kept.length - 1; i >= 0 && room > 0; i--) {
    const sep = out.length ? 2 : 0;
    const k = kept[i]!;
    if (k.length + sep <= room) { out.unshift(k); room -= k.length + sep; continue; }
    const cut = cutTo(k, room - sep);
    if (cut) out.unshift(cut);
    break;
  }
  return { words: out.join('\n\n'), total: words.length };
}

/**
 * The words of one thread's pieces in a turn, oldest first, by the rule above, how each piece after
 * the first joined, and, when they were over `max` and cut, how long they were whole (`total`). Pure.
 */
export function joinTurnWords(pieces: readonly TurnPiece[], opts: { max?: number } = {}): { words: string; joins: TurnJoin[]; total?: number } {
  const kept: TurnPiece[] = [];
  const joins: TurnJoin[] = [];
  for (const p of pieces) {
    const words = p.words.trim();
    if (!words) continue;
    const last = kept[kept.length - 1];
    if (!last) { kept.push({ words, held: p.held }); joins.push('first'); continue; }
    if (last.held) { kept.pop(); kept.push({ words, held: p.held }); joins.push('replaced_holding'); continue; }
    // The earlier pieces it rewrites: it takes the first one's place, the others it covers go, the rest stay in order.
    const covered = kept.flatMap((k, i) => (rewrites(k.words, words) ? [i] : []));
    if (covered.length) {
      kept[covered[0]!] = { words, held: p.held };
      for (const i of covered.slice(1).reverse()) kept.splice(i, 1);
      joins.push('rewrite');
      continue;
    }
    kept.push({ words, held: p.held });
    joins.push('added');
  }
  const fit = within(kept.map((k) => k.words), opts.max);
  return { words: fit.words, joins, ...(fit.total !== undefined ? { total: fit.total } : {}) };
}

/** A line's piece: its words above it (its part) and whether its state keeps the work open. Pure. */
export const pieceOf = (c: Pick<CardTag, 'part' | 'state'>): TurnPiece => ({ words: (c.part ?? '').trim(), held: HOLDING_STATES.has(c.state ?? '') });

/**
 * Each message's line for `thread` with words, oldest first (a merge line speaks for none). A merge
 * into the thread between them changes nothing here: the card shows what the turn said on it, and each
 * of his questions keeps the words of the messages that answered it (core/org/reply-part-answers.ts
 * partByMessage, which joins by this rule within each merge's window). The lines name threads as the
 * caller gives them: the server names each as the thread is now first (reply-card-decision.ts
 * turnLinesNow), so an id a merge put under another thread joins that one. Pure.
 */
export function turnPiecesOf(reads: readonly Pick<CardRead, 'cards'>[], thread: string): TurnPiece[] {
  return reads.flatMap((r) => r.cards.filter((c) => c.thread === thread && !c.merge).map(pieceOf)).filter((p) => p.words);
}

/** `thread`'s words in the turn by the rule above ('' for none), how they joined, and `total` when cut to `max`. Pure. */
export function turnWordsOf(reads: readonly Pick<CardRead, 'cards'>[], thread: string, opts: { max?: number } = {}): { words: string; joins: TurnJoin[]; total?: number } {
  return joinTurnWords(turnPiecesOf(reads, thread), opts);
}

/**
 * `cards` with each part the turn's words for its thread (turnWordsOf over `reads`, the turn's lines
 * named as `cards` name them): a thread two messages speak for keeps both, a card with none of its own
 * the turn's. Cut to `max`, a card says how long they were whole (`turnTotal`). A merge line keeps its
 * own (it speaks for no words). Pure.
 */
export function withTurnParts(cards: readonly CardTag[], reads: readonly Pick<CardRead, 'cards'>[], opts: { max?: number } = {}): CardTag[] {
  if (reads.length < 2) return [...cards];
  return cards.map((c) => {
    if (c.merge) return c;
    const { words, total } = turnWordsOf(reads, c.thread, opts);
    if (!words || (words === (c.part ?? '').trim() && total === undefined)) return c;
    return { ...c, part: words, ...(total !== undefined ? { turnTotal: total } : {}) };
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
