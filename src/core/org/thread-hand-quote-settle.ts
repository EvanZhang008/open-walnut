/**
 * A quoted hand-off is settled at its sender's turn end (experiment threads_hand_quoted,
 * thread-hand-quote.ts). The send only listed the task on the thread his quoted words are on and
 * marked it (OrgThread.handQuoted, kept in the thread's own record, so a restart keeps it; an older
 * version keeps it unread and never moves the thread by it). Once the sender's turn ended and its
 * reply's card lines are written (org/reply-card.ts turnEndedWith), each thread it marked in that
 * turn goes on as if the sender had named it (thread-handoff-run.ts handOne, the named path) when
 * quoteSettleDecision says the turn left it to the one task quoted to; otherwise it stays on the
 * sender with its chips. The marks are taken off under the lock first (takeHandQuoted), so a second
 * turn end, a redelivered send's settle or the pass below settles each once.
 *
 * A turn that ended with no turn-end hook (a restart, a crash, a sender that is no session any more)
 * is settled by the thread follow pass (thread-follow.ts runThreadFollowPass): a mark older than
 * QUOTE_SETTLE_AFTER_MS whose sender is not in a turn of its own. With the switch off, a mark left
 * from when it was on is taken off at the sender's turn end and nothing moves.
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

/** The turn of `sessionId` on `task` ended and its lines are written: settle what it marked (and marks of no session). */
export async function settleQuotedAtTurnEnd(task: Pick<Task, 'id'>, sessionId: string): Promise<number> {
  return settle(task.id, (_t, m) => !m.sid || m.sid === sessionId);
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
