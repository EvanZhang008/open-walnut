/**
 * What came after his message reached the running turn, for the check before the turn's end
 * (reply-card-stop.ts): only a line or a write made after he was read answers him (review step 2b
 * r1: a write of an earlier turn, made while his message waited in the queue, and a line written
 * before his message was read mid-turn, read as his answer). Pure.
 */
import type { OrgThread, ThreadMessage } from './threads-model.js';
import type { TurnWindow } from '../session-hooks/turn-window.js';

/**
 * Where his message `m` reached the running turn (review step 2b r1, blocker and M2), from the
 * dispatcher's window (session-hooks/derive/turn-marks.ts), by his queue row (`m.key`, or a reply's
 * `delivery.queued`, as reply-queued.ts pairs them), never by a clock:
 *  - the line the CLI took carrying that row: its place in the turn's order and its time;
 *  - `start`: the row was written as the line that began the turn (before anything of it was seen),
 *    so the turn had it in hand from its start;
 *  - `unknown`: neither seen (a row paired by his words only, a CLI that tells no takes or a take with
 *    no row ids, a line written mid-turn, a take the window let go, a server restart mid-turn that
 *    emptied the window): it reached the turn at some point no one knows, so no earlier message and
 *    no write counts for it, and the line is asked as before 2b (review step 2b r2, M2 and minor 4).
 * Pure.
 */
export type Reached = { seq: number; at: number } | 'start' | 'unknown';
export function reachedTurn(win: TurnWindow, m: Pick<ThreadMessage, 'key' | 'delivery'>): Reached {
  const ids = [m.key, m.delivery?.queued].filter((x): x is string => !!x);
  if (!ids.length) return 'unknown';
  // The last take of its row: a line given again (a retry after a lost one) reached the model then.
  const take = [...win.takes].reverse().find((k) => k.rowIds.some((r) => ids.includes(r)));
  if (take) return { seq: take.seq, at: take.at };
  return win.opening.some((r) => ids.includes(r)) ? 'start' : 'unknown';
}

/** A message of the turn at place `seq` came after his message reached the turn. Pure. */
export const cameAfter = (reached: Reached, seq: number): boolean => (reached === 'start' ? true : reached === 'unknown' ? false : seq > reached.seq);

/**
 * This session wrote `t` after his message `m` reached it (decision B, 2026-12-11): a mark of its own
 * on the thread (turnWrites, reply_turn_threads: a thread_update, a thread_create, a decision line)
 * newer than the message, than the turn before this one's end (`after`: one an earlier turn made,
 * maybe while his message waited in the queue, is no word on it; review step 2b r1, blocker a), and
 * than the line that carried it to this turn (`reached`, reachedTurn; blocker b: a write before he was
 * read mid-turn). Its write is its word on the thread since he wrote, so no line is owed for it.
 * A merge brings the marks of the thread it took (threads-model.ts mergedTurnWrites): this session's
 * write on a thread merged into `t` since counts for his message on `t`, by the same times, as that
 * thread's matter is `t`'s now. Pure.
 */
export function wroteSince(t: Pick<OrgThread, 'turnWrites'>, sid: string, m: Pick<ThreadMessage, 'at'>, bound: { after?: string; reached?: Reached } = {}): boolean {
  const { after, reached = 'start' } = bound;
  if (reached === 'unknown') return false;
  const takenAt = typeof reached === 'object' ? reached.at : undefined;
  return (t.turnWrites ?? []).some((w) => w.sid === sid && w.at > m.at && (!after || w.at > after) && (takenAt === undefined || Date.parse(w.at) > takenAt));
}
