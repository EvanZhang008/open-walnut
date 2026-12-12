/**
 * Whether an asker and an ask are the same asker's: the one rule of every place that matches the
 * two (store.ts: a newer single-use ask replacing its task's older one, the count of a task's asks
 * waiting, a consume; withdraw.ts: a withdrawal with no token; single-use-fence.ts: "this task
 * already has" and a step's own history; away-asks.ts: a kept step asked since).
 *
 * An ask is its task's: any session of the task speaks for it, as this box's own records place
 * that session (a new session replaces the ask of the one before it, the task's own session
 * withdraws a step Walnut asked about for it). `session`: a place that needs the very session, on
 * its host, whatever else (a consume spends the step of the session that asked).
 *
 * What a host alone names speaks for that one session on that one host, never for the task
 * (types.ts `hostWord`): a box that led the host took the session id and the task id from the
 * host's own frame, with no record of its own behind them. So when the asker or the ask carries
 * `hostWord`, the two match only as the same session on the same host, under the same task. Without
 * it a host could name another host's task for a session nobody knows and replace, withdraw or
 * read about the asks of that task's real sessions (2026-12-12 review: both ran).
 *
 * Neither side carries `hostWord`: the task alone, as before the mark existed.
 *
 * Guard: tests/core/approvals/same-asker-ratchet.test.ts lists every place in the approvals source
 * that compares a task id, each with its reason; a new one is red there until it calls this.
 */
import type { ApprovalRequester } from './types.js'

/** What is compared of an asker: a call's judged requester, or an ask's own. */
export type AskerNames = Partial<Pick<ApprovalRequester, 'host' | 'taskId' | 'sessionId' | 'hostWord'>>

/** `task`: the task speaks, but for a host's word. `session`: always the same session on the same host. */
export type AskerMatch = 'task' | 'session'

export function sameAsker(a: AskerNames, b: AskerNames, needs: AskerMatch = 'task'): boolean {
  if (!a.taskId || a.taskId !== b.taskId) return false
  if (needs === 'task' && !a.hostWord && !b.hostWord) return true
  return !!a.sessionId && a.sessionId === b.sessionId && a.host === b.host
}
