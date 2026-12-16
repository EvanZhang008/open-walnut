/**
 * A tangent the reply marks apart gets its own card (experiment threads_apart_own_card). His chat
 * message sent right after his last one is filed on that one's card (threads-model.ts
 * SAME_CONVERSATION_MS, ThreadMessage.joined 'recent'), so the session can only name that card for
 * it. 2026-12-12, QA r23: the session ended with `thread=<that card> title="<the tangent>"
 * apart="<why>"` (under= a parent, or none), and the tangent stayed one more box on that card.
 *
 * The signal (apartAsks, apartStays), all of it, so a line that restates the card's own placement
 * never splits: a real reason (apartOf), no merge, an open card, a reason other than its stored one
 * (a line's under= with apart= stores it on the card it places), and either a title other than the
 * card's on a card the node titled, or no title on a card with no reason of its own (QA r27). What leaves (apartRunOf): his first message of this turn there,
 * when it was filed by timing and every message before it is an earlier turn's, and the messages
 * filed by timing right after it, all of this turn (never one still queued, nor one after its end).
 *
 * Where: at the turn's end, before any line is applied (reply-card.ts applyReplyCards), so every
 * line, key, mark and record of the turn names the new card once; the Stop check tries such a line
 * against the card it will make (its under= and place: a refusal still holds the turn, so the
 * session can fix it) and holds it for the turn's end unwritten (reply-card-stop.ts). The card left
 * keeps a record (OrgThread apartOut): a line with that title kept apart names the new card, from
 * any session of the task (an untitled line, its own session's turn only), here (apartOutOf), in the chat card (web hidden-card-lines-model.ts
 * threadNow), and on a second application of the same lines (an end heard twice, a restart), which
 * splits nothing again. Only the first message that leaves loses its join mark: the line spoke for
 * its subject, so the messages after it keep theirs and the status question still asks each, as the
 * status split does (status-thread-split.ts).
 */
import { apartOf } from './thread-for-now.js';
import { inReplyTurn, type ReplyTurn } from './thread-question.js';
import { splitOutRun } from './thread-join-check.js';
import { apartOutTo } from './reply-thread.js';
import { apartOwnCardFlag } from './reply-card-apart-switch.js';
import { ThreadError, withoutJoin, type OrgThread, type ThreadApartOut, type ThreadMessage, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import type { LetterLang } from '../human-inbox/walnut-letters/languages.js';
import type { CardTag } from '../../lib/card-tag.js';
import type { LineRefusal } from './reply-card-told.js';
import { log } from '../../logging/index.js';

/** The records a card keeps, newest last. */
export const APART_OUT_MAX = 8;
/** The row of a line kept apart that leaves his tangent where it was filed, with the code of why (apartWhyNot). */
export const APART_STAYS_LOG = 'reply card lines: a line kept apart leaves its card as it is';

type Line = Pick<CardTag, 'thread' | 'title' | 'apart' | 'merge'> & Partial<Pick<CardTag, 'named'>>;
const norm = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Why a line kept apart leaves its card as it is (the module's signal, B1), or null when it asks his
 * tangent there to leave: never a line that repeats the card's title or reason. A line with no title
 * (QA r27: the session wrote state, under= and apart= alone) asks on a card that has no reason of its
 * own, the reason then being his tangent's alone; on a card with one, a reworded reason may restate
 * its placement, so that line still needs a title. A title needs a card the node titled (the title
 * only names a card Walnut titled). Pure.
 */
export function apartStays(t: OrgThread | undefined, c: Line): 'no_reason' | 'merge' | 'merged' | 'gone' | 'not_open' | 'same_title' | 'same_reason' | 'needs_title' | 'untitled_card' | null {
  const why = apartOf(c);
  if (!why) return 'no_reason';
  if (c.merge) return 'merge';
  // Its thread reached this card through a merge (cardsNowRead `named`): the apart is about that merge (reply-card-named.ts), never his tangent here.
  if (c.named) return 'merged';
  if (!t) return 'gone';
  if (t.closed || t.mergedInto || t.movedTo) return 'not_open';
  if (t.apart && norm(t.apart.reason) === norm(why)) return 'same_reason';
  if (!norm(c.title)) return t.apart ? 'needs_title' : null;
  if (!t.titled) return 'untitled_card';
  return norm(c.title) === norm(t.title) ? 'same_title' : null;
}

/** The door's `apartWhy` for each under= line: the reason its apart= gives, stored on the card its branch places (threads_apart_own_card on), so the same line again restates that hang and never splits his messages off (review r27 M2). */
export async function hangWhy(unders: readonly Line[]): Promise<(c: Line) => { apartWhy?: string }> {
  const on = unders.some((y) => apartOf(y)) && (await apartOwnCardFlag.on());
  return (c) => { const why = on ? apartOf(c) : null; return why ? { apartWhy: why } : {}; };
}

/** The line asks his tangent on its card to leave (apartStays says why not). Pure. */
export function apartAsks(t: OrgThread | undefined, c: Line): boolean {
  return apartStays(t, c) === null;
}

/** Why a line kept apart splits nothing now, for the log row (ids and codes only): its signal, a record that names its card already, or no tangent of his there this turn. Null when it splits. Pure. */
export function apartWhyNot(file: Pick<ThreadsFile, 'threads'>, c: Line, _sid: string, turn: ReplyTurn): string | null {
  const t = file.threads.find((x) => x.id === c.thread);
  const stays = apartStays(t, c);
  if (stays) return stays;
  if (apartOutOf(file, c, turn)) return 'recorded';
  return apartRunOf(t!, turn).length ? null : 'no_joined_message';
}

/** His messages on `t` that leave: the first of this turn, filed by timing after an earlier turn's, and the run filed by timing right after it in this turn. Pure. */
export function apartRunOf(t: Pick<OrgThread, 'messages'>, turn: ReplyTurn): string[] {
  // His first message the turn read or still holds queued: one still queued first, and nothing leaves (the read one after it follows an unread one).
  const read = t.messages.map((m) => inReplyTurn(m, turn));
  const i = t.messages.findIndex((m, k) => read[k] || turn.queued?.includes(m.id));
  if (i <= 0 || !read[i] || t.messages[i]!.joined !== 'recent') return [];
  const run: string[] = [];
  for (let k = i; k < t.messages.length && t.messages[k]!.joined === 'recent' && read[k]; k++) run.push(t.messages[k]!.id);
  return run;
}

/**
 * The card a line names through its card's record (the split of an earlier application, or turn;
 * reply-thread.ts apartOutTo, the chat card's rule too): null for none, or one no longer kept. A
 * titled record, any session of the task: a resumed one restating the tangent's line names its card
 * too. An untitled one (its reason alone), only this session's `turn` that read the message that left
 * (an end heard twice, a restart), never a later turn or session (review r27 M3). Pure.
 */
export function apartOutOf(file: Pick<ThreadsFile, 'threads'>, c: Line, turn?: ReplyTurn): string | null {
  const own = turn ? (e: { sid?: string; msg?: string; to: string }): boolean => {
    const m = e.msg && e.sid === turn.sid ? file.threads.find((t) => t.id === e.to)?.messages.find((x) => x.id === e.msg) : undefined;
    return !!m && inReplyTurn(m, turn);
  } : undefined;
  const to = apartOutTo(file.threads.find((t) => t.id === c.thread), c, own);
  return to && file.threads.some((t) => t.id === to) ? to : null;
}

/** The line would split its card now: it asks (apartAsks), no record names a card for it yet, and his tangent is there. Pure. */
export function apartDue(file: Pick<ThreadsFile, 'threads'>, c: Line, _sid: string, turn: ReplyTurn): boolean {
  const t = file.threads.find((x) => x.id === c.thread);
  return apartAsks(t, c) && !apartOutOf(file, c, turn) && apartRunOf(t!, turn).length > 0;
}

/** The lines with each that a record names speaking for its card (apartOutOf, in this `turn`). Pure. */
export function linesViaApart<C extends Line>(file: Pick<ThreadsFile, 'threads'>, cards: readonly C[], turn: ReplyTurn): C[] {
  return cards.map((c) => { const to = apartOutOf(file, c, turn); return to ? { ...c, thread: to } : c; });
}

/** A line that would split its card now, as the Stop check tries it: the file with the split made (never written) and the line naming the new card (`card`). */
export interface ApartTrial<C> { file: ThreadsFile; card: C }

/**
 * The Stop check's lines: each a record names on its card, and the ones that would split their card
 * now (held for the turn's end, unwritten), each with its trial: the split made on a copy, so the
 * check tries its under= and place where the turn's end writes them (review r23-B3 M-b). A split the
 * threads refuse has no trial: tried on its card, as the turn's end then leaves it there.
 */
export async function apartAtStop<C extends Line>(file: ThreadsFile, cards: readonly C[], sid: string, turn: ReplyTurn, by: ThreadWriter, at: string): Promise<{ now: C[]; due: ReadonlyMap<C, ApartTrial<C> | null> }> {
  if (!cards.some((c) => apartOf(c)) || !(await apartOwnCardFlag.on())) return { now: [...cards], due: new Map() };
  const now = linesViaApart(file, cards, turn);
  const due = new Map<C, ApartTrial<C> | null>();
  for (const c of now) {
    if (!apartDue(file, c, sid, turn)) continue;
    try {
      const r = splitApartFile(file, c.thread, { title: c.title, apart: c.apart!, sid }, turn, by, at);
      due.set(c, r.out ? { file: r.file, card: { ...c, thread: r.out } } : null);
    } catch (err) {
      if (!(err instanceof ThreadError)) throw err;
      due.set(c, null);
    }
  }
  return { now, due };
}

const unjoined = (m: ThreadMessage): ThreadMessage => withoutJoin(m);

/**
 * The file with his tangent out of `threadId` into a card of its own (splitOutRun), its first message
 * losing its join mark (the line spoke for that one; the run after it keeps theirs, review r23-B3
 * M-a), and the record on `threadId`; the file as it is, with null, when the line does not ask or
 * nothing leaves. Pure; throws the threads' ThreadError when they refuse.
 */
export function splitApartFile(file: ThreadsFile, threadId: string, line: { title?: string | undefined; apart: string; sid: string }, turn: ReplyTurn, by: ThreadWriter, at: string, lang?: LetterLang): { file: ThreadsFile; out: string | null } {
  if (!apartDue(file, { thread: threadId, title: line.title, apart: line.apart }, line.sid, turn)) return { file, out: null };
  const run = apartRunOf(file.threads.find((x) => x.id === threadId)!, turn);
  const r = splitOutRun(file, threadId, run, by, at, lang);
  const moved = new Set(run.slice(0, 1));
  const title = line.title?.trim() ?? '';
  const rec: ThreadApartOut = { to: r.id, title, ...(title ? {} : { why: apartOf(line)!, msg: run[0]! }), sid: line.sid, at, by };
  return { out: r.id, file: { ...r.file, threads: r.file.threads.map((x) => (x.id === r.id ? { ...x, messages: x.messages.map((m) => (moved.has(m.id) ? unjoined(m) : m)) }
    : x.id === threadId ? { ...x, apartOut: [...(x.apartOut ?? []), rec].slice(-APART_OUT_MAX) } : x)) } };
}

const sameLine = (a: Line, b: Line): boolean => {
  const of = (c: Line): string => JSON.stringify(Object.entries({ ...c, thread: '', part: undefined }).filter(([, v]) => v !== undefined).sort(([k], [l]) => k.localeCompare(l)));
  return of(a) === of(b);
};

/**
 * The end's lines after the records named their cards (`now`, the same order as `before`): one per
 * slot, the later kept, and each dropped one that said something else named (the card it names now,
 * and the card his tangent left, the record's). Pure.
 */
export function oneLinePerSlot<C extends Line>(before: readonly C[], now: readonly C[], slot: (c: C) => string): { cards: C[]; dropped: Array<{ from: string; to: string }> } {
  const cards: C[] = [];
  const dropped: Array<{ from: string; to: string }> = [];
  now.forEach((c, i) => {
    const later = now.slice(i + 1).find((d) => slot(d) === slot(c));
    if (!later) cards.push(c);
    else if (!sameLine(c, later)) dropped.push({ from: before.find((b, k) => now[k]!.thread === c.thread && b.thread !== c.thread)?.thread ?? c.thread, to: c.thread });
  });
  return { cards, dropped };
}

/**
 * At the turn's end, before any line is applied: each due line's tangent leaves (splitApartOut, one
 * locked write each), then every line a record names speaks for its card, in the end's lines (one per
 * slot: a held line its record named at the Stop check and the reply's own line for it now name one
 * card, the reply's, the later, kept), each message's and the reads. Never for a line an older end
 * may not write (`newer`, turn-end-late.ts) nor one whose decision or close the Stop check wrote or
 * still writes (`mine`, `stillWriting`). Answers the turn's lines and the file after, or null when
 * no line moves. Never throws: a refused split leaves the line on its card, as before. A line the
 * one-per-slot rule drops is told (`refuse`), as cardsNowRead's drops are (review r23-B3 L-e).
 */
export async function apartFirst<R extends { cards: CardTag[] }>(taskId: string, sid: string, x: { cards: CardTag[]; blocks: CardTag[][]; reads: R[] }, turn: ReplyTurn, held: { mine: { asked: ReadonlySet<string>; refused: ReadonlyMap<string, unknown> }; stillWriting: ReadonlySet<string>; newer?: ReadonlySet<string> }, refuse: (...rs: LineRefusal[]) => void): Promise<{ cards: CardTag[]; blocks: CardTag[][]; reads: R[]; file: ThreadsFile } | null> {
  if (!x.cards.some((c) => apartOf(c)) || !(await apartOwnCardFlag.on())) return null;
  const { closeKey, lineSlot, needsKey } = await import('./reply-card-decision.js');
  const stopWrote = (c: CardTag): boolean => [needsKey(c), closeKey(c)].some((k) => held.mine.asked.has(k) || held.mine.refused.has(k) || held.stillWriting.has(k));
  const store = await import('./threads-store.js');
  let file = await store.readThreads(taskId);
  const by = `task:${taskId}` as const;
  for (const c of x.cards) {
    if (!apartOf(c)) continue;
    // Each line kept apart that splits nothing says why (QA r27: the log showed nothing of apart).
    const not = held.newer?.has(c.thread) ? 'newer_end' : stopWrote(c) ? 'stop_wrote' : apartWhyNot(file, c, sid, turn);
    if (not) {
      log.task.info(APART_STAYS_LOG, { taskId, sessionId: sid, threadId: c.thread, why: not });
      continue;
    }
    try {
      const out = await store.splitApartOut(taskId, c.thread, { title: c.title, apart: c.apart!, sid }, turn, by);
      if (!out) { log.task.info(APART_STAYS_LOG, { taskId, sessionId: sid, threadId: c.thread, why: 'changed_under_lock' }); continue; }
      log.task.info('reply card lines: his tangent marked apart has its own card', { taskId, sessionId: sid, from: c.thread, thread: out });
      file = await store.readThreads(taskId);
    } catch (err) {
      log.task.info('reply card lines: the apart split was refused, the line stays on its card', { taskId, sessionId: sid, threadId: c.thread, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (!x.cards.some((c) => apartOutOf(file, c, turn))) return null;
  const one = oneLinePerSlot(x.cards, linesViaApart(file, x.cards, turn), lineSlot);
  if (one.dropped.length) {
    const { refusal } = await import('./reply-card-told.js');
    refuse(...one.dropped.map((d) => refusal.unread(`Two lines of the reply name ${d.to} now (his tangent left ${d.from} for that card of its own): one line per thread, only the later one was written`, d.to)));
  }
  return {
    cards: one.cards,
    blocks: x.blocks.map((b) => linesViaApart(file, b, turn)),
    reads: x.reads.map((r) => ({ ...r, cards: linesViaApart(file, r.cards, turn) })),
    file,
  };
}
