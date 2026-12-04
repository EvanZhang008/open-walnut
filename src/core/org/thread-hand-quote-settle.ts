/**
 * A quoted hand-off is settled after its sender's turn (experiment threads_hand_quoted,
 * thread-hand-quote.ts). The send only listed the task on the thread his quoted words are on and
 * marked it (OrgThread.handQuoted, kept in the thread's own record, so a restart keeps it; an older
 * version keeps it unread and never moves the thread by it). Each marked thread then goes on as if
 * the sender had named it (thread-handoff-run.ts handOne, the named path) when quoteSettleDecision
 * says the turn left it to the one task quoted to; otherwise it stays on the sender with its chips.
 * The marks are taken off under the lock first (takeHandQuoted), so a second turn end, a redelivered
 * send's settle or the pass below settles each once. When:
 *
 *  1. at the sender's turn end, once its reply's card lines are written (org/reply-card.ts
 *     turnEndedWith), a thread a line of the sender spoke for since the send (lines-spoken.ts: a
 *     state line, a merge line, a decision): the line is the sender's word on it;
 *  2. a thread no line spoke for waits for that turn's answered check (sessions/status-question.ts,
 *     after the turn's status answer is stored: org/thread-answered-check.ts reads a plain-words
 *     answer of the sender as his question's answer, the thread reads answered and stays). So the
 *     decision reads the turn's answer whether the sender wrote a line or only chat words;
 *  3. a turn that never got either (a restart, a crash, no status answer stored, a sender that is no
 *     session any more): the thread follow pass (thread-follow.ts runThreadFollowPass), for a mark
 *     older than QUOTE_SETTLE_AFTER_MS whose sender is not in a turn of its own.
 *
 * With the switch off, a mark left from when it was on stays as it is and nothing moves.
 */
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import type { HandQuoteMark, OrgThread } from './threads-model.js';
import type { HandOffResult } from './thread-handoff.js';

/** A mark the turn-end hook left this long is settled by the follow pass (the hook runs within seconds of a turn end). */
export const QUOTE_SETTLE_AFTER_MS = 5 * 60_000;

/** Settle the marks `pick` chooses on `taskId`'s threads. Returns how many threads moved. Never throws. */
async function settle(taskId: string, pick: (t: OrgThread, m: HandQuoteMark) => boolean): Promise<number> {
  try {
    const { isFollower } = await import('../server-role.js');
    if (isFollower()) return 0;
    const store = await import('./threads-store.js');
    const taken = await store.takeHandQuoted(taskId, pick);
    if (!taken.length) return 0;
    const { handQuotedOn, quoteSettleDecision } = await import('./thread-hand-quote.js');
    if (!(await handQuotedOn())) return 0;
    const follow = await import('./thread-follow.js');
    const { handOne } = await import('./thread-handoff-run.js');
    const { orgTasks } = await import('./org-store.js');
    const { oneIdOn } = await import('./thread-one-id.js');
    const p = follow.orgPlaces(await orgTasks());
    const from = p.byId.get(taskId);
    if (!from) return 0;
    const oneId = await oneIdOn();
    let n = 0;
    for (const { thread, marks } of taken) {
      const d = quoteSettleDecision(thread, marks);
      const target = d.move ? p.byId.get(d.task) : undefined;
      const out: HandOffResult = { moved: [], linked: [] };
      if (d.move && target) {
        await handOne({ from, target, p, to: follow.handOffTo(from, target, p), writer: `task:${from.id}`, oneId, named: true, tellFrom: true }, thread, out);
        n += out.moved.length;
      }
      // One row per thread settled: ids and the reason only, never his words.
      log.task.info('org threads: quoted hand-off settled', {
        taskId, thread: thread.id, quotedTo: [...new Set(marks.map((m) => m.task))], byQuote: true,
        ...(d.move ? { moved: out.moved.map((m) => m.to.task) } : { stay: d.stay }),
      });
    }
    return n;
  } catch (err) {
    log.task.warn('org threads: quoted hand-off not settled', { taskId, error: err instanceof Error ? err.message : String(err) });
    return 0;
  }
}

/** The mark was made by this session (or by none it can name). */
const madeBy = (m: HandQuoteMark, sessionId: string): boolean => !m.sid || m.sid === sessionId;

/**
 * The turn of `sessionId` on `task` ended and its lines are written: settle what it marked on the
 * threads a line of the sender spoke for since the mark (by any id the thread had: a merge line names
 * the thread merged away too). The rest waits for the turn's answered check (settleQuotedAfterAnswers).
 */
export async function settleQuotedAtTurnEnd(task: Pick<Task, 'id'>, sessionId: string): Promise<number> {
  const { linesSpokenSince } = await import('./lines-spoken.js');
  const spoke = (t: OrgThread, m: HandQuoteMark): boolean => {
    const ids = linesSpokenSince(task.id, Date.parse(m.at));
    return ids.has(t.id) || (t.was ?? []).some((id) => ids.has(id));
  };
  return settle(task.id, (t, m) => madeBy(m, sessionId) && spoke(t, m));
}

/**
 * The answered check of the turn of `sessionId` that ended at `turnEndedMs` has run (whatever it
 * found): settle every mark that turn made, a plain-words answer it filed now on the thread.
 */
export async function settleQuotedAfterAnswers(taskId: string, sessionId: string, turnEndedMs: number): Promise<number> {
  return settle(taskId, (_t, m) => madeBy(m, sessionId) && Date.parse(m.at) <= turnEndedMs);
}

/**
 * The follow pass: every node's marks the turn-end hook left (older than QUOTE_SETTLE_AFTER_MS,
 * their sender in no turn of its own). Switch off: none are read. Returns how many threads moved.
 */
export async function settleStaleQuoted(nowMs: number): Promise<number> {
  const { handQuotedOn } = await import('./thread-hand-quote.js');
  if (!(await handQuotedOn())) return 0;
  const store = await import('./threads-store.js');
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const stale = (m: HandQuoteMark): boolean => nowMs - Date.parse(m.at) >= QUOTE_SETTLE_AFTER_MS && !(m.sid && sessionRunner.isTurnRunning(m.sid));
  let n = 0;
  for (const node of await store.listThreadNodes()) {
    const file = await store.readThreads(node);
    if (!file.threads.some((t) => t.handQuoted?.some(stale))) continue;
    n += await settle(node, (_t, m) => stale(m));
  }
  return n;
}
