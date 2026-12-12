/**
 * Who may withdraw an approval still waiting (store.ts cancelApproval): the asker, never anyone
 * else, and a withdrawal is never an answer (it ends the ask as canceled: nothing approved, the
 * card leaves every device).
 *
 * Two kinds of asker:
 *  - the process that asked itself (`walnut approve`, approval_request, a password ask): it holds
 *    the wait token and names it;
 *  - the task whose step Walnut asked about (a browser click that buys, sends or deletes, a new
 *    sign-in, an upload): the agent gets only the request id, no token, so its task's own session
 *    withdraws it, seen inside that session (seen-inside.ts), when it went another way.
 * 2026-12-05: a task's two "pay" asks stayed on the person's devices after it finished the job
 * another way; it could not take them back ("no token").
 *
 * A session known by its host's word alone (types.ts `hostWord`) withdraws only its own ask, and
 * only it withdraws that one: the task it names is its host's word, never this box's record
 * (same-asker.ts).
 */
import { sameAsker } from './same-asker.js'
import { notSeenInsideWhy } from './seen-inside.js'
import type { ApprovalRecord, ApprovalRequester } from './types.js'

/** What the route proved about the caller (web/routes/approvals-v1.ts requesterOf). */
export type WithdrawCaller = Pick<ApprovalRequester, 'taskId' | 'sessionId' | 'identity' | 'check'> & Partial<Pick<ApprovalRequester, 'host' | 'hostWord'>>

/** Why this caller may not withdraw the approval without its token, or undefined when it may. */
export function notAskerWhy(rec: Pick<ApprovalRecord, 'requester'>, caller: WithdrawCaller | undefined): string | undefined {
  if (!rec.requester.taskId) return 'it was asked by a process outside any task, which alone holds its token'
  if (!caller?.taskId) return 'the call names no task session Walnut can check'
  if (!sameAsker(caller, rec.requester)) {
    // The words of before for another task; the same task named by a host alone is another asker too.
    return sameAsker({ taskId: caller.taskId }, { taskId: rec.requester.taskId }) ? 'another session asked it, and a session named by its host alone speaks only for itself' : 'another task asked it'
  }
  return notSeenInsideWhy(caller)
}

/** What an ask's waiting answer tells the asking task: how it takes the ask back when it no longer needs the step. */
export const WITHDRAW_WORDS = (id: string): string => `If you no longer need this step, withdraw the ask: approval_cancel {"id":"${id}"}.`
