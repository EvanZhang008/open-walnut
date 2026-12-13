/**
 * Whether an asker and an ask are the same asker's: the one rule of every place that matches the
 * two. There are two kinds of place, and the rule differs between them only for a host's word.
 *
 * Places that ACT on an ask (`task`, the default; `session` where the very session is needed):
 * the match lets the caller replace the ask, withdraw it, spend it, learn its id, or stand in for it.
 *   - single-use-fence.ts ownPending: a newer single-use ask replaces its asker's older one;
 *   - single-use-fence.ts fenceRefusal: "this task already has" one pending, named by its id;
 *   - withdraw.ts: a withdrawal with no token;
 *   - store.ts consumeApproval (`session`): a consume spends the step of the session that asked;
 *   - store.ts taskCapMessage: the count of an asker's asks waiting (counted by the task, a host's
 *     word could fill another task's cap and shut its real sessions out);
 *   - away-asks.ts: a kept step asked since is dropped in favour of that ask, and a host's note
 *     of a call the cloud companion asked in favour of that ask (sameCall), so each must be its own;
 *     sameCall also needs the same session id for every asker (a call comes from one session, and
 *     another session of the task could name its call), and no host name beyond this rule;
 *   - supersedes.ts: an ask asked again withdraws the earlier ask of its own asker, and no other.
 *
 * Places that only REMEMBER what became of a step (`memory`): single-use-fence.ts stepHistory, the
 * step's denials and misses. Nothing is handed to the caller: the match can only refuse its ask.
 *
 * An ask is its task's: any session of the task speaks for it, as this box's own records place
 * that session (a new session replaces the ask of the one before it, the task's own session
 * withdraws a step Walnut asked about for it).
 *
 * What a host alone names speaks for that one session on that one host, never for the task
 * (types.ts `hostWord`): a box that led the host took the session id and the task id from the
 * host's own frame, with no record of its own behind them. So where a place acts, and the asker or
 * the ask carries `hostWord`, the two match only as the same session on the same host, under the
 * same task. Without it a host could name another host's task for a session nobody knows and
 * replace, withdraw or read about the asks of that task's real sessions (2026-12-12 review: both ran).
 *
 * A step's memory is the task's for every asker, a host's word or not. The person said no to that
 * step of that task (he read the task's name when he did), and remembering it only ever asks him
 * less: the most a host gets by naming a task is that its own step is refused. Matched strictly, a
 * step he denied was asked again by the task's next session, and by the leader after it (2026-12-12
 * review round 2). What the refusal says to a host's word is trimmed where it is written
 * (single-use-fence.ts): never the id of an ask that is not its own session's.
 *
 * Guard: tests/core/approvals/same-asker-ratchet.test.ts lists every place in the approvals source
 * that compares a task id, each with its reason; a new one is red there until it calls this, and a
 * new place that asks for `memory` is red until it is listed there as one that only remembers.
 */
import type { ApprovalRequester } from './types.js'

/** What is compared of an asker: a call's judged requester, or an ask's own. */
export type AskerNames = Partial<Pick<ApprovalRequester, 'host' | 'taskId' | 'sessionId' | 'hostWord'>>

/**
 * `task`: the task speaks, but for a host's word. `session`: always the same session on the same
 * host. `memory`: the task alone for every asker; only for a place that remembers and never acts.
 */
export type AskerMatch = 'task' | 'session' | 'memory'

export function sameAsker(a: AskerNames, b: AskerNames, needs: AskerMatch = 'task'): boolean {
  if (!a.taskId || a.taskId !== b.taskId) return false
  if (needs === 'memory') return true
  if (needs === 'task' && !a.hostWord && !b.hostWord) return true
  return !!a.sessionId && a.sessionId === b.sessionId && a.host === b.host
}
