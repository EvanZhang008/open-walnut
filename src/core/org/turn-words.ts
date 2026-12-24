/**
 * A turn's words, joined in ONE place (threads_reply_is_card; 2026-12-24). The card's words and his question's words
 * were joined by two rules (the lines a merge left behind, and the messages between two merges); wherever the two
 * came out different, both texts were stored and one answer stood in two replies. Now each line's words are one piece
 * with its place in the turn (turnLines), each piece lands on one thread (turnPieces), and every reader joins the
 * pieces it reads, sorted by place, by the turn's one rule (joined: lib/card-turn-join.ts joinTurnWords):
 *  - the card: every piece on its thread (cardsWithWords, for reply-card-merged.ts before and after the merges);
 *  - his question: the same pieces, all of them when the turn answers one question there; when it answers several,
 *    each piece goes with one of them (reply-part-answers.ts partByMessage), and none is left out.
 * A piece already said is known by its sentences (joinTurnWords), never by the letters of another text ("No" is not
 * said by "Note the frost"). Pure.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { closesNow, joinTurnWords, takesTurnWords } from '../../lib/card-turn.js';
import { plainStateLine } from '../../lib/card-merge-line.js';
import { cardsNow, lineSlot, mergeDoneAlready, saysTheDecision } from './reply-card-decision.js';
import { REPLY_PART_MAX, replyPartText } from './reply-part.js';
import { mergeLineRefused } from './thread-agent-files-switch.js';
import { threadIdNow, type ThreadsFile } from './threads-model.js';

/** One line of the turn, as the threads were before its merges: its message (`msg`) and its place in the turn (`at`). */
export interface TurnLine { c: CardTag; msg: number; at: number }
/** One line's words, and the thread they land on. */
export interface TurnPiece extends TurnLine { to: string; text: string }

/** Lines a message may hold: a place is its message, then its line. */
const LINE_SCALE = 10_000;
const placeOf = (msg: number, line: number): number => msg * LINE_SCALE + line;

/** Lines given with no messages, each at its place in the list. Pure. */
export const linesInOrder = (cards: readonly CardTag[]): TurnLine[] => cards.map((c, i) => ({ c, msg: 0, at: i }));
/** Lines given message by message, oldest first. Pure. */
export const linesByMessage = (blocks: readonly (readonly CardTag[])[]): TurnLine[] => blocks.flatMap((b, msg) => b.map((c, j) => ({ c, msg, at: placeOf(msg, j) })));

/** A decision a merge line carried, as `thread`'s own decision line. Pure. */
export const unridden = ({ rides: _r, ...c }: CardTag, thread: string): CardTag => ({ ...c, thread });

/** Which merge lines merge nothing here (mergeLineRefused, and not done already), and such a line as its own thread's words. */
const refusedHere = (file: ThreadsFile) => {
  const refused = (m: CardTag): boolean => mergeLineRefused(m) && !mergeDoneAlready(file, m);
  return { refused, asRead: (c: CardTag): CardTag => (refused(c) ? { thread: c.thread, part: c.part } : c) };
};

/**
 * The turn's lines (`reads`, its messages oldest first), named as the threads are in `file` (before the turn's merges are
 * written), one per thread a message as the reader keeps them (cardsNow, which tells the others). A merge line done
 * already stays, for its words. One that merges nothing (mergeLineRefused) is its own thread's words, and the decision it
 * carried its own thread's. Pure.
 */
export function turnLines(file: ThreadsFile, reads: ReadonlyArray<{ cards: readonly CardTag[] }>): TurnLine[] {
  const { refused, asRead } = refusedHere(file);
  return reads.flatMap((r, msg) => {
    const slots = r.cards.map((c) => { const [now] = cardsNow(file, [c]); return lineSlot(now ?? { thread: threadIdNow(file, c.thread), merge: c.merge }); });
    const off = new Set(r.cards.filter(refused).map((m) => m.thread));
    return [...cardsNow(file, r.cards), ...r.cards.filter((c) => mergeDoneAlready(file, c))]
      .map((c) => ({ c: c.rides && off.has(c.rides) ? unridden(c, c.rides) : asRead(c), msg, at: placeOf(msg, Math.max(0, slots.lastIndexOf(lineSlot(c)))) }))
      .sort((a, b) => a.at - b.at);
  });
}

/**
 * `lines` with the words a card of the turn was given that stand above no line of its own (reply-card-earlier.ts: the whole
 * text of a message with no line, or the text below the last one): a line of the turn's last message. Pure.
 */
export function withGivenWords(file: ThreadsFile, lines: readonly TurnLine[], cards: readonly CardTag[], messages: number): TurnLine[] {
  const on = new Set(turnPieces(file, lines, cards).map((p) => p.to));
  const worded = new Set(lines.filter((l) => replyPartText(l.c.part)).map((l) => lineSlot(l.c)));
  const given = cards.filter((c) => replyPartText(c.part) && !worded.has(lineSlot(c)) && (c.merge || !on.has(c.thread)));
  const msg = Math.max(0, messages - 1);
  const { asRead } = refusedHere(file);
  return [...lines, ...given.map((c, i) => ({ c: asRead(c), msg, at: placeOf(msg, LINE_SCALE / 2 + i) }))];
}

/**
 * Where a merge line's words land at the turn's end: the one rule every reader of them asks (landsOn here, and
 * reply-card-merged.ts writeMerges, which tells a refusal). `after`: the threads once the turn's merges are written (or,
 * for a merge done before, as they are).
 *  - its thread is on another thread now (merged by this line, or before the turn's end by the session's own
 *    thread_update or an earlier turn): there, the thread his message is on (`to`);
 *  - its thread went to another task's Threads (thread-tree-merge.ts mergeAcrossNodes, or a move before): where it
 *    lives there, the thread it was merged into (`to`; reply-part-answers.ts filePartAnswers files them on that node);
 *  - the merge was refused: on the target's own line of the turn's `lines` that takes them (takesTurnWords), if it has
 *    one (`to`); else filed nowhere, and the merge's refusal says so (`nowhere`: writeMerges), never silent.
 * Null for a line with no words, or no merge line. 2026-12-11, review answer-once r1 (A M2, B M1). Pure.
 */
export function mergeWordsLand(after: ThreadsFile, c: Pick<CardTag, 'thread' | 'merge' | 'part'>, lines: readonly CardTag[]): { to: string } | { told: 'nowhere' } | null {
  if (!c.merge || !replyPartText(c.part)) return null;
  const moved = after.threads.find((t) => t.id === c.thread)?.movedTo;
  if (moved) return { to: moved.merged ?? c.thread };
  const now = threadIdNow(after, c.thread);
  if (now !== c.thread) return { to: now };
  const target = threadIdNow(after, c.merge);
  return lines.some((y) => y.thread === target && !y.merge && !!y.state && takesTurnWords(y)) ? { to: target } : { told: 'nowhere' };
}

/** The thread line `c`'s words land on in `after`, or undefined for none. `merged`: the threads merged now, when the caller knows them (a line of any other keeps its own id). Pure. */
function landsOn(after: ThreadsFile, c: CardTag, cards: readonly CardTag[], merged?: ReadonlySet<string>): string | undefined {
  const land = (m: Pick<CardTag, 'thread' | 'merge' | 'part'>) => { const to = mergeWordsLand(after, m, cards); return to && 'to' in to ? to.to : undefined; };
  if (c.merge) return land(c);
  if (c.rides && threadIdNow(after, c.rides) !== threadIdNow(after, c.thread)) {
    // The merge its decision rode did not go through here: on another node the decision is written there with its words (writeMerges).
    return after.threads.find((t) => t.id === c.rides)?.movedTo ? undefined : land({ thread: c.rides, merge: c.thread, part: c.part });
  }
  return !merged || merged.has(c.thread) ? threadIdNow(after, c.thread) : c.thread;
}

/** The words of `lines`, each piece once with the thread it lands on in `after`, in the order of the turn. `cards`: the lines written. Pure. */
export function turnPieces(after: ThreadsFile, lines: readonly TurnLine[], cards: readonly CardTag[], merged?: ReadonlySet<string>): TurnPiece[] {
  return lines.flatMap((l) => {
    const text = replyPartText(l.c.part);
    const to = text ? landsOn(after, l.c, cards, merged) : undefined;
    return to ? [{ ...l, to, text }] : [];
  }).sort((a, b) => a.at - b.at);
}

/** The pieces as one text, by the turn's rule: THE join of a turn's words. One piece stays whole (its card's own cut tells it); several cut to the cap say how long they were (`turnTotal`). Pure. */
export function joined(pieces: readonly TurnPiece[]): Pick<CardTag, 'part' | 'turnTotal'> {
  if (pieces.length === 1) return { part: pieces[0]!.text };
  const { words, total } = joinTurnWords(pieces.map((p) => p.text), { max: REPLY_PART_MAX });
  return { part: words, ...(total !== undefined ? { turnTotal: total } : {}) };
}

/** The reply words of `c` alone, as a line of `to` with no state (card-line-below.ts: a merge written on another node). Pure. */
export const carrierOf = (c: CardTag, to: string): CardTag => ({ thread: to, part: c.part!, ...(c.turnTotal !== undefined ? { turnTotal: c.turnTotal } : {}) });

/** A piece a thread's own state line in the turn stands under: that line's own words. */
const ownPiece = (p: TurnPiece): boolean => !p.c.merge && !!p.c.state && p.c.thread === p.to;
/** The state of a close or decision line left behind by a merge: its words keep that reading (reply-part-answers.ts). */
const leftState = (p: TurnPiece): string | undefined => (!p.c.merge && p.c.state && p.c.thread !== p.to && !plainStateLine(p.c) ? p.c.state : undefined);

/**
 * Words that are news for him: an answer's, or an update's. A done line they join says nothing new only of its own
 * words, so the card is his to read.
 */
const isNews = (p: TurnPiece): boolean => !p.c.merge && (p.c.state === 'answered' || !!p.c.update);
/**
 * What a line says once it holds words an earlier line of the turn gave as news. A working or waiting line that ends the
 * turn after a result (a done line's too) or a decision's words is an update: news while the work goes on (2026-12-24:
 * "answered", then "working" in one turn, lost the answer as holding words).
 */
function saysOfAll(into: CardTag, on: readonly TurnPiece[]): Partial<CardTag> {
  if (into.state === 'done') return on.some(isNews) ? { state: 'answered' } : {};
  if (into.state !== 'working' && into.state !== 'waiting') return {};
  return on.some((p) => isNews(p) || (!p.c.merge && (p.c.state === 'done' || p.c.state === 'needs'))) ? { update: true } : {};
}

/**
 * `cards` (the lines to write, one per thread besides its merge lines) with the turn's words: each line has every piece
 * that lands on its thread, whatever its state. Pieces that land where no line takes them (takesTurnWords: a decision with
 * no words of its own keeps the description it has; no line at all) are one line of that thread with no state, his
 * question's answer and nothing else. A close on his words ends what the turn's earlier lines of its thread said: it is
 * made, and files those words with its own (CardTag `close` files). Words of another thread that meet a close file no
 * part: `dropped` names them. Pure.
 */
export function cardsWithWords(after: ThreadsFile, cards: readonly CardTag[], lines: readonly TurnLine[], merged?: ReadonlySet<string>): { cards: CardTag[]; dropped: Array<{ thread: string; under: string }> } {
  const out = [...cards];
  const dropped: Array<{ thread: string; under: string }> = [];
  const pieces = turnPieces(after, lines, cards, merged);
  for (const to of new Set(pieces.map((p) => p.to))) {
    const on = pieces.filter((p) => p.to === to);
    const own = on.filter(ownPiece);
    const others = on.filter((p) => !ownPiece(p));
    const line = (stated: boolean) => cards.findIndex((c) => !c.merge && c.thread === to && !!c.state === stated);
    const [k, bare] = line(true) >= 0 ? [line(true), line(false)] : [line(false), -1];
    const into = cards[k];
    if (into && closesNow(into)) {
      for (const thread of new Set(others.map((p) => p.c.thread))) dropped.push({ thread, under: to });
      if (own.some((p) => !closesNow(p.c))) out[k] = { ...into, ...joined(own), close: 'files' };
      continue;
    }
    const left = on.map(leftState).find(Boolean);
    const carried = left ? { carriedState: left } : {};
    const asks = into?.part?.trim() || own.find((p) => saysTheDecision(after.threads.find((t) => t.id === to), p.c))?.text;
    if (into && takesTurnWords({ ...into, part: asks })) {
      const { turnTotal: _t, ...rest } = into;
      out[k] = { ...rest, ...saysOfAll(into, on), ...joined(on), ...(into.state ? {} : carried) };
    } else if (into || others.length) {
      const words: CardTag = { thread: to, ...joined(on), ...carried };
      if (bare >= 0) out[bare] = words;
      else out.push(words);
    }
  }
  return { cards: out, dropped };
}
