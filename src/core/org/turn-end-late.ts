/**
 * A turn end the leader hears late, twice, or behind a newer one (docs/reference/threads.md, "Every
 * turn end is filed once"). Its reply is filed on its threads exactly once, through the one entry
 * (reply-card.ts turnEndedWith), whenever and however the leader learns of it: a host's fact read
 * back minutes later (BusEvent.late), several ends after a reconnect or a restart, an end no result
 * announced (sessions/turn-end-announcers.ts), the same end heard twice.
 *
 *   once    an end is known again by the chat messages it streamed (replyIds): the same words
 *           with a message in common are read as words already heard (no line, no part). With no
 *           message ids on either hearing it is a new end (as derive/session.ts heardBefore: no
 *           runner named, a new end; the runner's turn number restarts in every process, so it
 *           tells two ends apart, never makes them one). What keeps a true second hearing harmless is
 *           the store: one end's part already under another of his messages on the thread is not
 *           filed again (thread-answer-write.ts sameEndPart), the same part on the same message
 *           is kept (earlierTurnAnswer), and a state line that changes nothing writes nothing.
 *   order   an end older than one already WRITTEN for the session (`outrun`, endOutrun below: judged
 *           inside the session's write queue, reply-card.ts turnEndedWith, from what is written at
 *           that moment, never when the end arrived) never writes over what was written on a thread
 *           after it ended: its state, latest, title, decision, merge, under and close lines there are
 *           refused (`newer`, told), while its part is still filed under his message it answers
 *           (writtenSince below). The read mark never moves back (reply-turn-read.ts). Late ends of
 *           one session are handed to the queue in the order they ended (inEndOrder below), their
 *           reads side by side.
 */
import { wordsKey } from '../session-hooks/derive/session.js';
import { log } from '../../logging/index.js';
import { NO_LINE_REPLY } from './thread-known.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { SAME_END_MS } from '../sessions/turn-ends.js';
import type { CardTag } from '../../lib/card-tag.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import { closesNow } from './reply-card-decision.js';

/** What tells one turn end from another. */
export interface TurnEndIdentity {
  /** The words the end is read with (turnEndWords: the result's text, else its last message). */
  words: string;
  /** The turn's own chat messages (derive/session.ts replyIds). */
  ids?: readonly string[];
  /** The runner's turn (ClaudeCodeSession turnGen), when the end names it. */
  gen?: number;
  /** When it ended (ms). */
  endedMs: number;
}

interface Heard { key: string; ids: readonly string[]; gen?: number; endedMs: number }

/** Ends kept per session, and sessions kept. */
const KEPT = 8;
const SESSIONS_MAX = 500;
const heard = new Map<string, Heard[]>();

/**
 * The same end: the same words and a chat message in common. Two different runner turns are never
 * one (`gen` tells apart, it never joins); no message ids on either side: a new end. Pure.
 */
export function sameEnd(a: Heard, b: Heard): boolean {
  if (a.key !== b.key || !a.ids.length || !b.ids.length) return false;
  if (a.gen !== undefined && b.gen !== undefined && a.gen !== b.gen) return false;
  return a.ids.some((id) => b.ids.includes(id));
}

/**
 * Was this end of `sessionId` heard already? Answers true for a second hearing (one row, `taskId` on
 * it); a first one is kept. An end with no words is never kept (it reads no line).
 */
export function heardAgain(sessionId: string, id: TurnEndIdentity, taskId?: string): boolean {
  if (!id.words.trim()) return false;
  const me: Heard = { key: wordsKey(id.words), ids: [...(id.ids ?? [])], ...(id.gen !== undefined ? { gen: id.gen } : {}), endedMs: id.endedMs };
  const was = heard.get(sessionId) ?? [];
  if (was.some((h) => sameEnd(h, me))) {
    log.task.info('reply card lines: a turn end heard again, read once', { taskId, sessionId, chars: id.words.length });
    return true;
  }
  heard.delete(sessionId);
  heard.set(sessionId, [...was, me].slice(-KEPT));
  if (heard.size > SESSIONS_MAX) heard.delete(heard.keys().next().value!);
  return false;
}

/**
 * When a thread was last written by anyone but his messages: a summary, a latest line, a line's state
 * or words, a decision, a done; and its place: a split out, a merge into it, a move here, a parent
 * given or taken, a close (so an older merge or under line never undoes a newer split or move).
 */
function writeStamps(t: OrgThread): string[] {
  const merged = Object.values(t.wasBy ?? {}).map((w) => w.at);
  return [t.replyAt, t.latest_at, t.lineState, t.needsAt, t.doneAt, t.lineReplyAt === NO_LINE_REPLY ? undefined : t.lineReplyAt,
    t.splitOut, t.branchOf?.at, t.branchRefused?.at, t.movedFrom?.at, t.closed?.at, ...merged].filter((v): v is string => typeof v === 'string' && !!v);
}

/**
 * The threads of `file` written after `endedAt` (ISO): what a newer turn, an op or anyone else wrote
 * there since the end that is read now. Read before that end's own writes. Pure.
 */
export function writtenSince(file: ThreadsFile, endedAt: string): Set<string> {
  return new Set(file.threads.filter((t) => writeStamps(t).some((at) => at > endedAt)).map((t) => t.id));
}

/**
 * The lines of an end that a newer turn's write outran (`newer`: the threads written since it
 * ended, writtenSince), before any is written: a merge, a close and a decision line on such a thread
 * are not written and each is told (`newer`, a decision one saying it was NOT put to him: review round
 * 1 of Part A, S5 and S6), and a line's `under` there is dropped and told while its state goes on to
 * the state lines' own refusal (reply-card.ts cardLines). Answers the lines to write. The caller
 * still files every line's words (reply-part-answers.ts), so an older end's answer is never lost. Pure.
 */
export function olderEndLines(cards: readonly CardTag[], newer: ReadonlySet<string> | undefined): { cards: CardTag[]; refused: LineRefusal[] } {
  if (!newer?.size) return { cards: [...cards], refused: [] };
  const refused: LineRefusal[] = [];
  const out: CardTag[] = [];
  for (const c of cards) {
    if (!newer.has(c.thread)) { out.push(c); continue; }
    if (c.merge) { refused.push(refusal.newer(c.thread, { what: 'merge' })); continue; }
    if (c.state === 'needs') { refused.push(refusal.newer(c.thread, { ask: c.ask ?? '' })); continue; }
    if (closesNow(c)) { refused.push(refusal.newer(c.thread, { what: 'close' })); continue; }
    if (c.under) {
      refused.push(refusal.newer(c.thread, { what: 'under' }));
      const { under: _dropped, ...rest } = c;
      out.push(rest);
    } else out.push(c);
  }
  return { cards: out, refused };
}

/** The newest end written per session (ms), by the session's write queue (reply-card.ts turnEndedWith). */
const written = new Map<string, number>();

/**
 * Whether an end of `sessionId` that ended at `endedMs` is older than one already written for it
 * (`SAME_END_MS` apart: closer is one end heard twice, sessions/turn-ends.ts). Asked inside the
 * session's write queue, so two ends that arrive together are judged by what is written when each
 * one writes, whichever read finished first (review round 1 of Part A, M1). `given`: the caller knew
 * already (a newer end known when it arrived). Answers it for the end now writing.
 */
export function endOutrun(sessionId: string, endedMs: number, given?: boolean): boolean {
  const newest = written.get(sessionId);
  return !!given || (newest !== undefined && Number.isFinite(endedMs) && newest - endedMs >= SAME_END_MS);
}

/** An end of `sessionId` that ended at `endedMs` was written: the newest stays (an older one written after it never moves it back). */
export function noteEndWritten(sessionId: string, endedMs: number): void {
  if (!Number.isFinite(endedMs)) return;
  const was = written.get(sessionId);
  written.delete(sessionId);
  written.set(sessionId, Math.max(was ?? -Infinity, endedMs));
  if (written.size > SESSIONS_MAX) written.delete(written.keys().next().value!);
}

/** Late ends of a session whose messages are still being read, each with when it ended (ms) and when it was handed to its write. */
const reading = new Map<string, Array<{ endedMs: number; handed: Promise<void> }>>();

/**
 * Hands a late end's read (`read`, its messages from the transcript) to `write` (which puts its
 * write in the session's queue, reply-card.ts turnEndedWith) only after each late end of the session
 * that arrived before it and ended no later has been handed to its own: reads run side by side,
 * writes go in the order the ends happened, whichever read finishes first (review round 1 of Part A,
 * M1). A read has its own deadline (turn-lines-durable.ts TURN_READ_MS, from when it starts after its wait
 * among LATE_READS_AT_ONCE), so the wait is bounded; an
 * end heard live reads nothing and never waits here (its order is judged in the queue, endOutrun).
 */
export async function inEndOrder<T>(sessionId: string, endedMs: number, read: Promise<T>, write: (r: T) => Promise<unknown>): Promise<void> {
  const was = reading.get(sessionId) ?? [];
  const before = was.filter((x) => x.endedMs <= endedMs).map((x) => x.handed);
  let handed!: () => void;
  const me = { endedMs, handed: new Promise<void>((r) => { handed = r; }) };
  reading.set(sessionId, [...was, me]);
  let done: Promise<unknown> = Promise.resolve();
  try {
    const [r] = await Promise.all([read, Promise.all(before)]);
    done = write(r);
  } finally {
    handed();
    const rest = (reading.get(sessionId) ?? []).filter((x) => x !== me);
    if (rest.length) reading.set(sessionId, rest); else reading.delete(sessionId);
  }
  await done;
}

/** Late ends of `sessionId` are still being read: each has yet to file what its own turn answered. */
export const lateEndsReading = (sessionId: string): boolean => !!reading.get(sessionId)?.length;

/**
 * The words a turn end is read with (sessions/turn-end-announcers.ts). A result's own text, else the
 * last message the turn streamed (the same messages it hands as `replies`): a settle (`settledBy`, a
 * turn end no result announced: a snapshot, a reconcile, the CLI's own follow-up turn) has words
 * too, and only one with none at all is wordless (`settledOnly`). A turn that ended on the engine's
 * own error (`endedOnError`: its error mark, derive/session.ts, never its text) said nothing: it ends
 * as a wordless one, so no line is read off the error and no message of his reads seen by it
 * (engine-error-row.ts). So does the same end heard again after a settle handed its words
 * (`wordsHeard`): its lines are read once. Pure.
 */
export function turnEndWords<T extends { reply: string | undefined; replies?: readonly string[]; settledBy?: string; settledOnly?: boolean; endedOnError?: boolean; wordsHeard?: boolean }>(input: T): T {
  if (input.settledOnly) return input;
  if (input.endedOnError || input.wordsHeard) return { ...input, reply: undefined, settledOnly: true };
  if (input.reply?.trim()) return input;
  // The turn's last message (not a description written: the words the lines are read from).
  if (input.replies?.at(-1)?.trim()) return { ...input, reply: input.replies.at(-1) };
  return input.settledBy ? { ...input, reply: undefined, settledOnly: true } : input;
}

/** Tests only: forget every end heard and written, as a restart does. */
export function resetTurnEndsHeard(): void {
  heard.clear();
  written.clear();
}
