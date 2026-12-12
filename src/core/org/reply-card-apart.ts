/**
 * A tangent the reply marks apart gets its own card (experiment threads_apart_own_card). His chat
 * message sent right after his last one is filed on that one's card (threads-model.ts
 * SAME_CONVERSATION_MS, ThreadMessage.joined 'recent'), so the session can only name that card for
 * it. 2026-12-12, QA r23: the session ended with `thread=<that card> title="<the tangent>"
 * apart="<why>"` (under= a parent, or none), and the tangent stayed one more box on that card.
 *
 * The signal (apartAsks), all of it, so a line that restates the card's own placement never splits:
 * a real reason (apartOf), no merge, an open card the node titled, a title other than the card's, a
 * reason other than its stored one. What leaves (apartRunOf): his first message of this turn there,
 * when it was filed by timing and every message before it is an earlier turn's, and the messages
 * filed by timing right after it, all of this turn (never one still queued, nor one after its end).
 *
 * Where: at the turn's end, before any line is applied (reply-card.ts applyReplyCards), so every
 * line, key, mark and record of the turn names the new card once; the Stop check holds such a line
 * for the turn's end unwritten (reply-card-stop.ts). The card left keeps a record (OrgThread
 * apartOut): that session's line with that title names the new card, here (apartOutOf), in the chat
 * card (web hidden-card-lines-model.ts threadNow), and on a second application of the same lines
 * (an end heard twice, a restart), which splits nothing again.
 */
import { apartOf } from './thread-for-now.js';
import { inReplyTurn, type ReplyTurn } from './thread-question.js';
import { splitOutRun } from './thread-join-check.js';
import { apartOutTo } from './reply-thread.js';
import { experimentCache } from '../experimental-cache.js';
import type { OrgThread, ThreadApartOut, ThreadMessage, ThreadsFile, ThreadWriter } from './threads-model.js';
import type { LetterLang } from '../human-inbox/walnut-letters/languages.js';
import type { CardTag } from '../../lib/card-tag.js';
import { log } from '../../logging/index.js';

export const apartOwnCardFlag = experimentCache('threads_apart_own_card');
/** The records a card keeps, newest last. */
export const APART_OUT_MAX = 8;

type Line = Pick<CardTag, 'thread' | 'title' | 'apart' | 'merge'>;
const norm = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** The line asks his tangent on its card to leave (the module's signal): never a line that repeats the card's title or reason. Pure. */
export function apartAsks(t: OrgThread | undefined, c: Line): boolean {
  const why = apartOf(c);
  if (!t || c.merge || !why || !norm(c.title) || t.closed || t.mergedInto || t.movedTo) return false;
  if (!t.titled || norm(c.title) === norm(t.title)) return false;
  return !t.apart || norm(t.apart.reason) !== norm(why);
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
 * reply-thread.ts apartOutTo, the chat card's rule too): null for none, or one no longer kept. Any
 * session of the task: a resumed one restating the tangent's line names its card too. Pure.
 */
export function apartOutOf(file: Pick<ThreadsFile, 'threads'>, c: Line, _sid?: string): string | null {
  const to = apartOutTo(file.threads.find((t) => t.id === c.thread), c);
  return to && file.threads.some((t) => t.id === to) ? to : null;
}

/** The line would split its card now: it asks (apartAsks), no record names a card for it yet, and his tangent is there. Pure. */
export function apartDue(file: Pick<ThreadsFile, 'threads'>, c: Line, sid: string, turn: ReplyTurn): boolean {
  const t = file.threads.find((x) => x.id === c.thread);
  return apartAsks(t, c) && !apartOutOf(file, c, sid) && apartRunOf(t!, turn).length > 0;
}

/** The lines with each that a record names speaking for its card (apartOutOf). Pure. */
export function linesViaApart<C extends Line>(file: Pick<ThreadsFile, 'threads'>, cards: readonly C[], sid: string): C[] {
  return cards.map((c) => { const to = apartOutOf(file, c, sid); return to ? { ...c, thread: to } : c; });
}

/** The Stop check's lines: each a record names on its card, and the ones that would split their card now (held for the turn's end, unwritten). */
export async function apartAtStop<C extends Line>(file: Pick<ThreadsFile, 'threads'>, cards: readonly C[], sid: string, turn: ReplyTurn): Promise<{ now: C[]; due: ReadonlySet<C> }> {
  if (!cards.some((c) => apartOf(c)) || !(await apartOwnCardFlag.on())) return { now: [...cards], due: new Set() };
  const now = linesViaApart(file, cards, sid);
  return { now, due: new Set(now.filter((c) => apartDue(file, c, sid, turn))) };
}

const unjoined = (m: ThreadMessage): ThreadMessage => { const { joined: _j, ...rest } = m; return rest; };

/**
 * The file with his tangent out of `threadId` into a card of its own (splitOutRun), every message
 * moved losing its join mark (the line spoke for each), and the record on `threadId`; the file as it
 * is, with null, when the line does not ask or nothing leaves. Pure; throws the threads' ThreadError
 * when they refuse.
 */
export function splitApartFile(file: ThreadsFile, threadId: string, line: { title: string; apart: string; sid: string }, turn: ReplyTurn, by: ThreadWriter, at: string, lang?: LetterLang): { file: ThreadsFile; out: string | null } {
  if (!apartDue(file, { thread: threadId, title: line.title, apart: line.apart }, line.sid, turn)) return { file, out: null };
  const run = apartRunOf(file.threads.find((x) => x.id === threadId)!, turn);
  const r = splitOutRun(file, threadId, run, by, at, lang);
  const moved = new Set(run);
  const rec: ThreadApartOut = { to: r.id, title: line.title, sid: line.sid, at, by };
  return { out: r.id, file: { ...r.file, threads: r.file.threads.map((x) => (x.id === r.id ? { ...x, messages: x.messages.map((m) => (moved.has(m.id) ? unjoined(m) : m)) }
    : x.id === threadId ? { ...x, apartOut: [...(x.apartOut ?? []), rec].slice(-APART_OUT_MAX) } : x)) } };
}

/**
 * At the turn's end, before any line is applied: each due line's tangent leaves (splitApartOut, one
 * locked write each), then every line a record names speaks for its card, in the end's lines (one per
 * slot: a held line its record named at the Stop check and the reply's own line for it now name one
 * card, the reply's, the later, kept), each message's and the reads. Never for a line an older end
 * may not write (`newer`, turn-end-late.ts) nor one whose decision or close the Stop check wrote or
 * still writes (`mine`, `stillWriting`). Answers the turn's lines and the file after, or null when
 * no line moves. Never throws: a refused split leaves the line on its card, as before.
 */
export async function apartFirst<R extends { cards: CardTag[] }>(taskId: string, sid: string, x: { cards: CardTag[]; blocks: CardTag[][]; reads: R[] }, turn: ReplyTurn, held: { mine: { asked: ReadonlySet<string>; refused: ReadonlyMap<string, unknown> }; stillWriting: ReadonlySet<string>; newer?: ReadonlySet<string> }): Promise<{ cards: CardTag[]; blocks: CardTag[][]; reads: R[]; file: ThreadsFile } | null> {
  if (!x.cards.some((c) => apartOf(c)) || !(await apartOwnCardFlag.on())) return null;
  const { closeKey, lineSlot, needsKey } = await import('./reply-card-decision.js');
  const stopWrote = (c: CardTag): boolean => [needsKey(c), closeKey(c)].some((k) => held.mine.asked.has(k) || held.mine.refused.has(k) || held.stillWriting.has(k));
  const store = await import('./threads-store.js');
  let file = await store.readThreads(taskId);
  const by = `task:${taskId}` as const;
  for (const c of x.cards) {
    if (held.newer?.has(c.thread) || stopWrote(c) || !apartDue(file, c, sid, turn)) continue;
    try {
      const out = await store.splitApartOut(taskId, c.thread, { title: c.title!, apart: c.apart!, sid }, turn, by);
      if (!out) continue;
      log.task.info('reply card lines: his tangent marked apart has its own card', { taskId, sessionId: sid, from: c.thread, thread: out });
      file = await store.readThreads(taskId);
    } catch (err) {
      log.task.info('reply card lines: the apart split was refused, the line stays on its card', { taskId, sessionId: sid, threadId: c.thread, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (!x.cards.some((c) => apartOutOf(file, c))) return null;
  const cards = linesViaApart(file, x.cards, sid);
  return {
    cards: cards.filter((c, i) => !cards.slice(i + 1).some((d) => lineSlot(d) === lineSlot(c))),
    blocks: x.blocks.map((b) => linesViaApart(file, b, sid)),
    reads: x.reads.map((r) => ({ ...r, cards: linesViaApart(file, r.cards, sid) })),
    file,
  };
}
