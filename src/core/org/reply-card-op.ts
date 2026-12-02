/**
 * One turn writes a thread through one path, and the node's own op (thread_update, thread_create) is
 * its fuller word (2026-11-30, his standing ask): a card line of the turn that called the op takes
 * no state, no summary, no question and no choices on that thread. A state line is held to it by
 * reply-card.ts cardLines, a decision line by reply-card-decision.ts applyNeedsCard (both at the
 * check before the turn's end and at its end); a line that says what stands is quiet (`opWon`), any
 * other is refused (`refusal.yielded`) and told to its session.
 *
 * 2026-12-02, production: a line's 240 characters replaced a summary the op had written in the same
 * turn, twice over a restart and a thread_create: the bound of the turn lived only in memory (a
 * restart forgot it and the rule answered "no"), and a summary thread_create wrote was not read as
 * the op's (it leaves `lineReplyAt` unset). So the bound falls back to the stored report, and a
 * summary is a line's only while `lineReplyAt` equals its `replyAt` (as thread-ended.ts reads it).
 */
import type { StatusReport } from '../user-status.js';
import type { OrgThread } from './threads-model.js';
import { endBefore, lastTurnEnd } from '../sessions/turn-ends.js';

/** The session whose lines are read, and when its turn before this one ended (none known: undefined). */
export interface TurnBound { sid: string; since?: string }

/**
 * The bound of the turn of `sid` that runs or just ended: when its turn before ended, as this server
 * saw it (`prevEndedAt`), else as the task's stored report says (`turn_ended_at`, when the report is
 * this session's: a restart forgets the first, never the second). Pure.
 */
export function turnBound(sid: string, report?: Pick<StatusReport, 'session_id' | 'turn_ended_at'> | null, prevEndedAt?: string): TurnBound {
  const since = prevEndedAt ?? (report?.session_id === sid ? report.turn_ended_at : undefined);
  return { sid, ...(since ? { since } : {}) };
}

const iso = (ms: number | undefined): string | undefined => (ms === undefined ? undefined : new Date(ms).toISOString());

/**
 * The bound of the turn a status answer is about (2026-12-02, production: the status answer of the
 * op's own turn replaced the op's 2,219-byte summary with a line's words). The answer is a turn of
 * its own after that turn, so "the turn before this one" is not its bound: the bound is when the
 * turn it is about began, the end noted before `endedMs` (turn-ends.ts endBefore). A question asked
 * mid-turn (`midTurn`) is about the running turn, which began at the latest end. After a restart, or
 * for an end this server did not note: the stored report, while it is this session's and older than
 * `endedMs` (the report before this answer, about the turn before); else none, and the op stands. Pure
 * but for the memory.
 */
export function answerBound(sid: string, report: Pick<StatusReport, 'session_id' | 'turn_ended_at'> | null | undefined, endedMs: number, midTurn = false): TurnBound {
  const mem = midTurn ? lastTurnEnd(sid) : endBefore(sid, endedMs);
  const stored = report?.session_id === sid && report.turn_ended_at && (midTurn || Date.parse(report.turn_ended_at) < endedMs) ? report.turn_ended_at : undefined;
  const since = iso(mem) ?? stored;
  return { sid, ...(since ? { since } : {}) };
}

/** A line that says what the op left standing: its state, and its words if it gives any (`waiting` is pending). Pure. */
export function saysWhatStands(t: Pick<OrgThread, 'state' | 'reply'>, state: string, words: string | undefined): boolean {
  return (state === 'waiting' ? 'pending' : state) === t.state && (!words || words === t.reply);
}

/**
 * The session's own op wrote this thread's summary during the turn whose line is read (`op`). Read
 * from stored fields only: a summary no line wrote (`lineReplyAt` other than its `replyAt`: a
 * thread_update leaves NO_LINE_REPLY, a thread_create none) by this session's verified call
 * (`reply_sid`) after the bound. A session calls ops only while its turn runs, so a known bound is
 * exact. No bound known (a session's first turn, or a restart with no report of its own): the op
 * stands, since then the line could only lose the op's summary, while a line that yields is told
 * (refusal.yielded) and loses nothing. No `op` at all (a caller that reads no turn): false. Pure.
 */
export function opWroteThisTurn(t: Pick<OrgThread, 'id' | 'reply' | 'replyAt' | 'lineReplyAt' | 'reply_sid'>, op?: TurnBound): boolean {
  if (!op || !t.reply || !t.replyAt || t.reply_sid !== op.sid || t.lineReplyAt === t.replyAt || lineWrote.has(`${t.id}@${t.replyAt}`)) return false;
  return !op.since || t.replyAt > op.since;
}

/**
 * The summaries a decision line wrote (reply-card-decision.ts applyNeedsCard), by thread and
 * `replyAt`, in memory. That write goes through the op's own store write, so it leaves no line mark
 * (`lineReplyAt`), and the turn's end writes it after the turn's recorded end: read from stored
 * fields alone, the next turn's line took it for an op of its own turn (the e2e of a decision asked
 * again, 2026-12-02). Kept here instead of a stored mark, which every reader of `lineReplyAt` would
 * read as a status line's (a line may not write there once he acknowledged it). After a restart it
 * is gone: such a summary then reads as the op's for one turn, and that line is told it yielded.
 */
const lineWrote = new Set<string>();
const LINE_WROTE_MAX = 2000;

/** A decision line wrote these threads' summaries (their `replyAt` as stored). */
export function noteLineWrote(threads: ReadonlyArray<Pick<OrgThread, 'id' | 'replyAt'> | null | undefined>): void {
  for (const t of threads) if (t?.replyAt) lineWrote.add(`${t.id}@${t.replyAt}`);
  while (lineWrote.size > LINE_WROTE_MAX) lineWrote.delete(lineWrote.values().next().value!);
}

/** Tests only. */
export function resetLineWrote(): void {
  lineWrote.clear();
}
