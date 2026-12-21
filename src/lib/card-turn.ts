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
    if (r) r.cards = r.cards.map((c) => (takes(c) ? { ...c, part: x.granted!, ...(x.held ? { partHeld: true as const } : {}) } : c));
  }
  return reads;
}

/**
 * One turn, one thread, its words from several messages (threads_reply_is_card; 2026-12-06, real
 * use: 24 of 976 turns with lines, a Stop hook that is not Walnut's sent the turn on and a second
 * message added a few sentences under the same thread's line; the card kept only those and the
 * answer was on no card). The card is what the conversation shows for that thread in that turn:
 *  - a later message's words for a thread whose earlier words were a result (a line in answered,
 *    done or needs) are ADDED below them, in the order written;
 *  - they REPLACE the earlier words when those were holding words (a line in working, waiting or
 *    pending: the interim message before the tool calls), or an earlier piece they repeat, in its
 *    place, the others kept in order. They repeat it when each of its sentences and lines is, whole,
 *    one of theirs (rewrites); anything else is an addition, and both stay (review 1206 r1, M2: a
 *    long head both messages shared outweighed the one line that was the answer; r2, M3: a short
 *    answer read as like a parallel addition);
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
/** The sentences and lines of `text`: each line, cut after a sentence's end (. ! ? ; and their CJK forms). Pure. */
export function unitsOf(text: string): string[] {
  return text.split('\n').flatMap((l) => l.split(/(?<=[.!?;])\s+|(?<=[\u3002\uff01\uff1f\uff1b])/u)).map((u) => u.trim()).filter(Boolean);
}

/**
 * A unit as two are compared: white space collapsed, case folded, leading list or quote marks
 * ("- ", "* ", "1. ", ">") and trailing punctuation dropped. Pure.
 */
export function unitKey(unit: string): string {
  return unit.replace(/\s+/gu, ' ').trim().toLowerCase()
    .replace(/^(?:>\s*|[*+\-\u2022]\s+|\d+[.)]\s+)+/u, '')
    .replace(/[\s.,!?;:\u3002\uff01\uff1f\uff1b\uff0c\u3001\uff1a]+$/u, '');
}

/** How many of `earlier`'s units are, whole, also units of `later` (unitKey): counts only, for the log. Pure. */
export function unitsRepeated(earlier: string, later: string): { units: number; equal: number } {
  const keys = unitsOf(earlier).map(unitKey).filter(Boolean);
  const said = new Set(unitsOf(later).map(unitKey));
  return { units: keys.length, equal: keys.filter((k) => said.has(k)).length };
}

/**
 * `later` repeats `earlier`: every unit of it is, whole, a unit of `later` (review 1206 r2, M3: any
 * measure of likeness dropped an answer, a short one against a parallel addition, "No" inside "Note").
 * No share, no substring: unit equals unit. So a reply said again with one sentence changed, a
 * sentence split in two, or a long line partly repeated is an addition: said twice, nothing lost. Pure.
 */
export function rewrites(earlier: string, later: string): boolean {
  const r = unitsRepeated(earlier, later);
  return r.units > 0 && r.equal === r.units;
}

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
export const pieceOf = (c: Pick<CardTag, 'part' | 'state' | 'partHeld'>): TurnPiece => ({ words: (c.part ?? '').trim(), held: HOLDING_STATES.has(c.state ?? '') || !!c.partHeld });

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
 * The counts of a turn's joins for its log row (reply-card.ts `reply card lines applied`), numbers
 * only, never words: per thread two or more messages spoke for, its pieces, how each after the first
 * joined, and for each the units of the earlier result piece it repeats most and how many of them it
 * repeats whole. Absent when no thread joined. Pure.
 */
export function turnJoinsRow(reads: readonly Pick<CardRead, 'cards'>[]): { joined?: Array<{ pieces: number; joins: TurnJoin[]; units: number[]; equal: number[] }> } {
  const threads = [...new Set(reads.flatMap((r) => r.cards.filter((c) => !c.merge).map((c) => c.thread)))];
  const joined = threads.flatMap((thread) => {
    const pieces = turnPiecesOf(reads, thread);
    if (pieces.length < 2) return [];
    const most = pieces.slice(1).map((p, i) => pieces.slice(0, i + 1).filter((e) => !e.held).map((e) => unitsRepeated(e.words, p.words))
      .reduce((m, r) => (r.equal > m.equal || (r.equal === m.equal && r.units > m.units) ? r : m), { units: 0, equal: 0 }));
    return [{ pieces: pieces.length, joins: joinTurnWords(pieces).joins, units: most.map((r) => r.units), equal: most.map((r) => r.equal) }];
  });
  return joined.length ? { joined } : {};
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
