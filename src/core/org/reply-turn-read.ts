/**
 * Where a node session's turn starts, for the messages of his its reply answers (thread-question.ts
 * ReplyTurn): after what the last ended turn READ of them.
 *
 * Per session, when his newest message that a turn's end saw was filed: kept in memory (readUpTo) for
 * every reader. The check before the next turn's end owes no line for a message that old
 * (reply-card-stop.ts owedMessage), whether or not its answer is kept under it yet: an isolated server
 * keeps none and a busy one keeps it late, and the check then asked a line for every thread the
 * session had ever answered in (2026-11-25, a live session was sent back for a thread its turn never
 * touched).
 *
 * threads_reply_is_card (review round 3, M1): the mark is kept on the session record too
 * (`threadsReadAt`), so after a restart the turn still starts at what the last turn read, never at
 * when it ended: a message he typed while that turn ran, which it never saw, is the next turn's. With
 * no mark at all the start is unknown, and a part goes under his newest unanswered message at most
 * (reply-part.ts turnMessages). With the switch off the turn starts as it always did (M2): the memory,
 * else this session's stored report's turn end, and the record's mark is neither written nor read.
 */
import type { SessionRecord, Task } from '../types.js';
import type { StatusReport } from '../user-status.js';
import type { OrgThread, ThreadMessage, ThreadsFile } from './threads-model.js';
import type { ReplyTurn } from './thread-question.js';
import { replyIsCardNow } from './reply-is-card-switch.js';

const readUpTo = new Map<string, string>();
const READ_MAX = 500;

/** The session record's mark as the turn start reads it: an ISO time, or nothing. */
export type ReadMarkRecord = Pick<SessionRecord, 'threadsReadAt'>;
const ISO_MAX = 40;
const storedMark = (rec: ReadMarkRecord | null | undefined): string | undefined => {
  const v = rec?.threadsReadAt;
  return typeof v === 'string' && v.length <= ISO_MAX && Number.isFinite(Date.parse(v)) ? v : undefined;
};

/**
 * His messages to this session filed up to then were read by a turn that has ended. Kept in memory;
 * after a restart (nothing kept yet) the task's stored report says when this session's last turn
 * ended (`turn_ended_at`, written by its status answer), and what was filed before that was that
 * turn's (review 2026-11-25: after a restart every message of the last six hours with no answer
 * kept counted as owed, and the check sent a turn back for threads it never touched). One filed
 * before then that this turn read from its queue is owed no line here: the status question asks
 * its thread, as with the switch off. Undefined: nothing known, for a session with no report of its own.
 */
export function readBefore(sessionId: string, report?: Pick<StatusReport, 'session_id' | 'turn_ended_at'> | null): string | undefined {
  return readUpTo.get(sessionId) ?? (report?.session_id === sessionId ? report.turn_ended_at : undefined);
}

/**
 * The turn of `sessionId` whose reply ends now (thread-question.ts ReplyTurn): his messages to it
 * after what the last ended turn read, up to `upToMs`. Read before this turn's own reading is noted.
 * `rec`: the session's record, whose mark (`threadsReadAt`) stands in for the memory after a restart,
 * read only with threads_reply_is_card in force.
 */
export function replyTurnOf(sessionId: string, task: Pick<Task, 'status_report'>, upToMs: number, rec?: ReadMarkRecord | null): ReplyTurn {
  const mark = replyIsCardNow() ? readUpTo.get(sessionId) ?? storedMark(rec) : readBefore(sessionId, task.status_report);
  const upTo = new Date(upToMs).toISOString();
  // A mark at or past this end: a newer turn's end was read first (a late end, org/turn-end-late.ts),
  // so where this turn began is unknown, never after its own end.
  const after = mark && mark < upTo ? mark : undefined;
  return { sid: sessionId, upTo, ...(after ? { after } : {}) };
}

/**
 * This turn's end saw his messages `saw` says it saw: the newest of them to this session is what the
 * next turn starts after. Answers the mark when it moved (undefined when nothing did). Never throws.
 */
export function noteRead(sessionId: string, file: ThreadsFile, saw: (t: OrgThread, m: ThreadMessage) => boolean): string | undefined {
  const was = readUpTo.get(sessionId) ?? '';
  let at = was;
  for (const t of file.threads) for (const m of t.messages) if (m.sid === sessionId && m.at > at && saw(t, m)) at = m.at;
  if (!at) return undefined;
  // The newest last, so only the session silent the longest is forgotten.
  readUpTo.delete(sessionId);
  readUpTo.set(sessionId, at);
  if (readUpTo.size > READ_MAX) readUpTo.delete(readUpTo.keys().next().value!);
  return at !== was ? at : undefined;
}

/**
 * threads_reply_is_card: keep the mark that moved on the session's record, for the turn after a
 * restart. Off: nothing is written. Never throws (a session with no record keeps none: its first
 * turn after a restart starts unknown).
 */
export async function keepReadMark(sessionId: string, at: string | undefined): Promise<void> {
  if (!at || !replyIsCardNow()) return;
  try {
    const { updateSessionRecord } = await import('../session-tracker.js');
    await updateSessionRecord(sessionId, { threadsReadAt: at });
  } catch { /* unkept: the next turn after a restart starts unknown */ }
}

/** Tests only (and reply-card.ts resetHeldCards): forget every mark in memory, as a restart does. */
export function resetReadMarks(): void {
  readUpTo.clear();
  turnsRead.clear();
}

/** The turn each session's last end with words read (its start, '' for none, and its end, when its parts were filed). */
const turnsRead = new Map<string, { after: string; upTo: string }>();

/** A turn end with words read `turn` (org/reply-card.ts turnEndedWith). Never back: an older turn read after a newer one leaves the newer (a late end, org/turn-end-late.ts). */
export function noteTurnRead(sessionId: string, turn: ReplyTurn): void {
  const was = turnsRead.get(sessionId);
  if (was && was.upTo > turn.upTo) return;
  turnsRead.delete(sessionId);
  turnsRead.set(sessionId, { after: turn.after ?? '', upTo: turn.upTo });
  if (turnsRead.size > READ_MAX) turnsRead.delete(turnsRead.keys().next().value!);
}

/**
 * Other words of a turn an earlier end read (a fuller final text after a settle that read an older
 * message: session-hooks/derive/session.ts heardBefore) read that very turn again: from where it
 * started, up to this end (`fresh`'s upTo), and `filedAt`, when that read filed its parts (each one
 * this read takes the place of: reply-part-answers.ts; review round 1, S2). `fresh` when none was read.
 */
export function turnAgain(sessionId: string, fresh: ReplyTurn): { turn: ReplyTurn; filedAt?: string } {
  const was = turnsRead.get(sessionId);
  if (!was) return { turn: fresh };
  const { after: _later, ...rest } = fresh;
  return { turn: was.after ? { ...rest, after: was.after } : rest, filedAt: was.upTo };
}
