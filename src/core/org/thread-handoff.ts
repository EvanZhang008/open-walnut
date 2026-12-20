/**
 * The parties of a hand-off (thread-handoff-run.ts handOffThread; its outcome and the line it says:
 * thread-handoff-line.ts).
 *
 * Also the hand-off no thread was named for (awaitingThreads): a node that hands work on while one
 * message of his waits for its answer is handing that message's work on, so the thread it is on
 * lists the task by itself and his card carries the link to who has it (2026-11-23, the user asked
 * where the link was, on a card that said his words had gone to a team). Naming `thread` was a rule
 * in the prompt only: in five days of real use, 22 of 58 sends a node made while answering him
 * named none and left his card with no task on it. Only the plain case is listed by itself (one
 * thread waiting, a task that is no Org node, in the sender's own team when the sender is a lead);
 * anything else is named in the op's outcome with the call that does it (review 2026-11-28: with
 * two threads waiting each would list the other's task, and a node listed on a thread never
 * completes, so the thread would never end).
 */
import type { OrgThread, ThreadMessage } from './threads-model.js';
import type { FollowTask, OrgPlaces } from './thread-follow.js';
import { keepsThreads } from './keeps-threads.js';

/** A message of his with no answer counts as what the node is answering for this long. */
export const AWAITING_MAX_MS = 12 * 3600_000;
/**
 * How long a quoted hand-off's mark waits for its turn end before the follow pass drops it
 * (thread-hand-quote-settle.ts QUOTE_SETTLE_AFTER_MS), and how late a host's drained hand-off may
 * still be read for a guess or a quote (thread-handoff-run.ts HOST_HANDOFF_GUESS_MS): one window, so
 * a drained quote is never marked older than its settle allows.
 */
export const HAND_QUOTE_WINDOW_MS = 5 * 60_000;
/** How many waiting threads an outcome names (the last ones he wrote in). */
export const AWAITING_NAMED_MAX = 3;

/**
 * The threads a node is answering now: its open threads that hold a message of his with no answer
 * yet, sent after the node last answered him (an older one with none is not what this turn is
 * about) and within AWAITING_MAX_MS. His answer to a letter is left out: its answer is read on the
 * letter's own thread, so here it would wait for its whole time. The one he wrote in last comes
 * first. `threads`: every thread of the node, closed ones too (their answers say when it last
 * spoke). Pure.
 */
export function awaitingThreads(threads: readonly OrgThread[], nowMs: number): OrgThread[] {
  return awaitingMessages(threads, nowMs).map((x) => x.thread);
}

/**
 * The same reading as awaitingThreads, with the messages of his that wait on each thread (the
 * quote rule compares them: thread-hand-quote.ts). Pure.
 */
export function awaitingMessages(threads: readonly OrgThread[], nowMs: number): Array<{ thread: OrgThread; messages: ThreadMessage[] }> {
  let spoke = '';
  for (const t of threads) for (const m of t.messages) if (m.answer?.at && m.answer.at > spoke) spoke = m.answer.at;
  const waiting = (t: OrgThread): ThreadMessage[] => t.messages.filter((m) => {
    if (m.answer || m.letter || m.at <= spoke) return false;
    const ms = Date.parse(m.at);
    return Number.isFinite(ms) && nowMs - ms <= AWAITING_MAX_MS;
  });
  const latest = (ms: readonly ThreadMessage[]): string => ms.reduce((at, m) => (m.at > at ? m.at : at), '');
  return threads
    .filter((t) => !t.closed && !t.movedTo)
    .map((t) => { const messages = waiting(t); return { thread: t, messages, at: latest(messages) }; })
    .filter((x) => x.at)
    .sort((a, b) => b.at.localeCompare(a.at))
    .map(({ thread, messages }) => ({ thread, messages }));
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
