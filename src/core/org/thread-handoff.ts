/**
 * The parties of a hand-off (thread-handoff-run.ts handOffThread; its outcome and the line it says:
 * thread-handoff-line.ts).
 *
 * Also the hand-off no thread was named for (awaitingThreads): a node that hands work on while a
 * message of the user waits for its answer may be handing that message's work on, and a send that
 * names no thread leaves the message's card without a link to the task. The op's outcome names the
 * waiting threads with the call that lists the task, and the sender decides. A single waiting thread
 * does not list the task by itself: that is a guess by time, which can put unrelated work on the
 * card for good.
 */
import type { OrgThread, ThreadMessage } from './threads-model.js';
import type { FollowTask, OrgPlaces } from './thread-follow.js';
import { keepsThreads } from './keeps-threads.js';

/** A message of the user with no answer counts as what the node is answering for this long. */
export const AWAITING_MAX_MS = 12 * 3600_000;
/** How many waiting threads an outcome names (the last ones the user wrote in). */
export const AWAITING_NAMED_MAX = 3;

/**
 * The threads a node is answering now: its open threads that hold a message of the user with no
 * answer yet, sent after the node last answered (an older one with none is not what this turn is
 * about) and within AWAITING_MAX_MS. The user's answer to a letter is left out: its answer is read
 * on the letter's own thread, so here it would wait for its whole time. The thread with the latest
 * waiting message comes first. `threads`: every thread of the node, closed ones too (their answers say when it last
 * spoke). Pure.
 */
export function awaitingThreads(threads: readonly OrgThread[], nowMs: number): OrgThread[] {
  let spoke = '';
  for (const t of threads) for (const m of t.messages) if (m.answer?.at && m.answer.at > spoke) spoke = m.answer.at;
  const waiting = (t: OrgThread): ThreadMessage[] => t.messages.filter((m) => {
    if (m.answer || m.letter || m.at <= spoke) return false;
    const ms = Date.parse(m.at);
    return Number.isFinite(ms) && ms <= nowMs && nowMs - ms <= AWAITING_MAX_MS;
  });
  const latest = (ms: readonly ThreadMessage[]): string => ms.reduce((at, m) => (m.at > at ? m.at : at), '');
  return threads
    .filter((t) => !t.closed && !t.movedTo)
    .map((thread) => ({ thread, at: latest(waiting(thread)) }))
    .filter((x) => x.at)
    .sort((a, b) => b.at.localeCompare(a.at))
    .map((x) => x.thread);
}

const NO_THREADS = 'Only Main, a lead or a task with Threads on keeps Threads: no thread was handed on.';

/** Who hands work on and to which task, or why no thread goes with it. */
export async function handOffParties(callerSid: string | undefined, targetRef: string): Promise<{ from: FollowTask; target: FollowTask; p: OrgPlaces } | { refused: string }> {
  const { resolveBoardCaller } = await import('../boards/board-team.js');
  const caller = await resolveBoardCaller(callerSid);
  if (caller.kind !== 'task') return { refused: NO_THREADS };
  const { orgTasks } = await import('./org-store.js');
  const p = (await import('./thread-follow.js')).orgPlaces(await orgTasks());
  const from = p.byId.get(caller.taskId);
  const target = p.byId.get(targetRef);
  if (!from || !keepsThreads(from)) return { refused: NO_THREADS };
  if (!target) return { refused: `No task ${targetRef}: no thread was handed on.` };
  return { from, target, p };
}
