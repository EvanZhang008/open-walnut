/**
 * One turn writes a thread through one path, and the node's own op (thread_update, thread_create) is
 * its fuller word, which a short line must not replace: a card line of the turn that called the op takes
 * no state, no summary, no question and no choices on that thread (but for a question the op gave
 * none of, under the same choices: reply-card-decision.ts giveLineQuestion). A state line is held to it by
 * reply-card.ts cardLines, a decision line by reply-card-decision.ts applyNeedsCard (both at the
 * check before the turn's end and at its end); a line that says what stands is quiet (`opWon`), any
 * other is refused (`refusal.yielded`) and told to its session.
 *
 * What a decision is held to (every pair of the two doors: tests/e2e/ask-said-twice.test.ts):
 *   - the op asked nothing: a decision line goes up as any other, beside what the op said;
 *   - the op asked: its question, words and choices stand. A decision line that asks it again only draws the card, and
 *     what its words add goes into it (reply-card-decision.ts asksStanding); one that asks another decision
 *     takes its place, as in any later turn (asksAnother); a state line
 *     leaves it up, writes its latest alone, and the session is told once how to take it back (opAskedThisTurn).
 *
 * A line's short words must not replace a summary the op wrote in the same turn, also after a
 * restart or a thread_create: a bound held only in memory is lost at a restart, and a summary
 * thread_create writes leaves `lineReplyAt` unset. So the bound falls back to the stored report, and a
 * summary is a line's only while `lineReplyAt` equals its `replyAt` (as thread-ended.ts reads it).
 */
import type { OrgThread } from './threads-model.js';
import type { Described } from './thread-reply-view.js';
import { descriptionOf } from './thread-reply-view.js';
import { validReplies } from './thread-requests.js';
import { cardSays } from './thread-said.js';
import { firstSentenceLatest } from '../../lib/thread-latest.js';
import type { SessionRecord } from '../types.js';
import { latestEnd, turnBegan } from '../sessions/turn-ends.js';

/** The session whose lines are read, and when its turn before this one ended, with background work still open or not (sessions/turn-ends.ts noteEndRead; none known: undefined). */
export interface TurnBound { sid: string; since?: string }

/**
 * The bound of the turn of `sid` that runs or just ended: when its turn before ended
 * (`prevEndedAt`: the server's memory, else the session record's `turnEnds`, which only a turn's
 * end writes: session-hooks/builtins.ts). None known: the op stands. Pure.
 */
export function turnBound(sid: string, prevEndedAt?: string): TurnBound {
  return { sid, ...(prevEndedAt ? { since: prevEndedAt } : {}) };
}

/**
 * The bound of the turn a status answer is about, so that the status answer of the
 * op's own turn does not replace the op's summary with a line's words. The answer is a turn of
 * its own after that turn, so "the turn before this one" is not its bound: the bound is when the
 * turn it is about began (turn-ends.ts turnBegan: that turn is the one whose end is the latest end
 * known at or before `endedMs`, which a caller may hand a moment late, as a status change, a
 * reconnect time or "now"). A question asked mid-turn (`midTurn`) is about the
 * running turn, which began at the latest end. The ends are this server's memory and the session
 * record's (`rec`, written only at a turn's end, so a task_report_set or a watch answer mid-turn
 * never moves them); none known: no bound, and the op stands. Pure but for the memory.
 */
export function answerBound(sid: string, rec: Pick<SessionRecord, 'turnEnds'> | null | undefined, endedMs: number, midTurn = false): TurnBound {
  const ms = midTurn ? latestEnd(sid, rec) : turnBegan(sid, rec, endedMs);
  return { sid, ...(ms !== undefined ? { since: new Date(ms).toISOString() } : {}) };
}

/** A line that says what the op left standing: its state, and its words if it gives any (`waiting` is pending). Pure. */
export function saysWhatStands(t: Pick<OrgThread, 'state'> & Described, state: string, words: string | undefined): boolean {
  // A long reply's part reads as the same words as the whole it stands as (thread-said.ts descriptionOf).
  return (state === 'waiting' ? 'pending' : state) === t.state && (!words || words === descriptionOf(t));
}

/**
 * The session's own op wrote this thread's summary during the turn whose line is read (`op`). Read
 * from stored fields only: a summary no line wrote (`lineReplyAt` other than its `replyAt`: a
 * thread_update leaves NO_LINE_REPLY, a thread_create none) by this session's verified call
 * (`reply_sid`) after the bound. A session calls ops only while its turn runs, so a known bound is
 * exact. No bound known (a session's first turn, or a restart with no report of its own): the op
 * stands, since then the line could only lose the op's summary, while a line that yields is told
 * (refusal.yielded) and loses nothing. Never over words of the user that came after it, whatever the
 * bound: the line answers those. An op may open a card after the last turn's end (a session goes on
 * between its turns) and the user may ask on it: the reply that answers and asks again must keep its
 * decision and its buttons. A line that has not read them is held where it
 * is written (movedSince, reply-queued.ts). No `op` at all (a caller that reads no turn): false. Pure.
 */
export function opWroteThisTurn(t: Pick<OrgThread, 'id' | 'reply' | 'replyAt' | 'lineReplyAt' | 'reply_sid'> & Partial<Pick<OrgThread, 'messages'>>, op?: TurnBound): boolean {
  const says = op && cardSays(t);
  if (!op || !says?.at || says.sid !== op.sid || t.lineReplyAt === says.at || lineWrote.has(`${t.id}@${says.at}`)) return false;
  if (op.since && says.at <= op.since) return false;
  // The user's own words on it since (never an agent's): the line answers those, so the op's older words do not stand over it.
  return !t.messages?.some((m) => (!m.delivery?.by || m.delivery.by === 'human') && m.at > says.at);
}

/**
 * This turn put the decision `t` asks before the user by an op, no line of a reply did: the turn's own line on that thread
 * leaves it up, since a done line under it would take it off before the user sees it. A decision an earlier turn asked is
 * the line's to take off (a node may move its own card in a later turn), and so is one a report asked: it is put up
 * after its turn's end, so by its time alone it would read as the next turn's (ask-on-reply.ts). With no bound known,
 * only the op's own summary tells whose turn it was. Pure but for the memory of the lines' writes.
 */
export function opAskedThisTurn(t: Pick<OrgThread, 'id' | 'state' | 'needsAt' | 'reply' | 'replyAt' | 'lineReplyAt' | 'reply_sid'> & Partial<Pick<OrgThread, 'messages' | 'reportAskedAt'>>, op?: TurnBound): boolean {
  if (!op || t.state !== 'needs' || !t.needsAt || t.reportAskedAt === t.needsAt || lineWrote.has(`${t.id}@${t.replyAt}`)) return false;
  return op.since ? t.needsAt > op.since : opWroteThisTurn(t, op) && t.needsAt >= t.replyAt!;
}

/**
 * The words that stand on `t` were put there in the turn whose line is read (`op`), by its op, whoever's call it was, or by an
 * earlier line of it. Then the line's words join them; words of an earlier turn give way to the line's (reply-card-decision.ts
 * standingNews). Told by the turn alone, never by the texts. A turn's end writes its lines after the turn's
 * recorded end, so by their time they would read as the next turn's: this server's memory says which turn's they are, and after
 * a restart the mark of the very write that asked, which holds its turn's end (turn-wrote.ts). Pure but for the memory.
 */
export function saidThisTurn(t: Pick<OrgThread, 'id' | 'reply' | 'replyAt' | 'reply_sid'> & Partial<Pick<OrgThread, 'turnWrites' | 'opener' | 'messages'>>, op?: TurnBound): boolean {
  const says = op && cardSays(t);
  if (!op || !says?.at) return false;
  const line = lineWrote.get(`${t.id}@${says.at}`);
  if (line) return line === turnOf(op);
  // No turn before it known: the session's first turn, or all it holds is one turn's, as opWroteThisTurn reads it.
  if (!op.since) return says.sid === op.sid;
  if (says.at <= op.since) return false;
  const asks = [t.opener, ...(t.messages ?? [])].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies)).filter((r) => r.kind === 'ask' && !r.acted);
  const write = asks.at(-1)?.write, mark = write ? t.turnWrites?.find((w) => (w.row ?? w.call) === write) : undefined;
  return !mark || mark.at > op.since;
}

/** A decision a state line of its own turn leaves up, and the line's latest. */
export interface StaysUp { thread: string; latest?: string }

/** Write the latest line of each that has one; answers those threads. One the user settled or closed meanwhile keeps what it has. */
export async function writeStaysUp(taskId: string, stays: readonly StaysUp[]): Promise<string[]> {
  const said = stays.filter((s) => s.latest);
  if (!said.length) return [];
  const { patchThread } = await import('./threads-store.js');
  for (const { thread, latest } of said) await patchThread(taskId, thread, { latest }, `task:${taskId}`, undefined, { openOnly: true }).catch((err: { code?: string }) => { if (err?.code !== 'thread_closed') throw err; });
  return said.map((s) => s.thread);
}

/**
 * The summary the session's own thread_update wrote this turn, as the short line beside the reply's
 * part: its first sentence, cut to the latest line's
 * width (lib/thread-latest.ts). Pure.
 */
export function opSummaryAsLatest(t: Pick<OrgThread, 'reply'>): string | undefined {
  return firstSentenceLatest(cardSays(t)?.text) || undefined;
}

/**
 * The summaries a decision line wrote (reply-card-decision.ts applyNeedsCard), by thread and
 * `replyAt`, in memory. That write goes through the op's own store write, so it leaves no line mark
 * (`lineReplyAt`), and the turn's end writes it after the turn's recorded end: read from stored
 * fields alone, the next turn's line would take it for an op of its own turn when a decision is asked
 * again. Kept here instead of a stored mark, which every reader of `lineReplyAt` would
 * read as a status line's (a line may not write there once the user acknowledged it). After a restart it
 * is gone: such a summary then reads as the op's for one turn, and that line is told it yielded.
 * Each with the turn whose line put those words (saidThisTurn); '' where a line wrote the card and left its words as they were.
 */
const lineWrote = new Map<string, string>();
const LINE_WROTE_MAX = 2000;
/** One turn of a session, by when the one before it ended. */
const turnOf = (op: TurnBound): string => `${op.sid}@${op.since ?? ''}`;

/** A decision line wrote these threads (their `replyAt` as stored). `op`: its turn; `was`: the `replyAt` of the words before, which stand where it is the same. */
export function noteLineWrote(threads: ReadonlyArray<Pick<OrgThread, 'id' | 'replyAt'> | null | undefined>, op?: TurnBound, was?: string): void {
  for (const t of threads) {
    if (!t?.replyAt) continue;
    const key = `${t.id}@${t.replyAt}`;
    lineWrote.set(key, op && t.replyAt !== was ? turnOf(op) : lineWrote.get(key) ?? '');
  }
  while (lineWrote.size > LINE_WROTE_MAX) lineWrote.delete(lineWrote.keys().next().value!);
}

/** Tests only. */
export function resetLineWrote(): void {
  lineWrote.clear();
}
