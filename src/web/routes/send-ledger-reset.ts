/**
 * "I checked, start again" for a damaged solo send ledger (core/leader/switch/local-sends.ts), the one answer behind
 * POST /api/plugin-runtime/send-ledger/reset. That the Sent folders and the outside services were checked is a fact only the
 * person has, so:
 *
 *   the person      pressing the button of the Walnut Health item (a request of his own: changedBy reads `human`) is enough;
 *   an agent        passes `user_words`: one message the person wrote after the item appeared, checked against Walnut's own
 *                   record the way answering a task's ask in his place is (user-spoke.ts verifyUsersWords), in the caller's
 *                   own chat or a thread about its task. No words, or words that are not his, are refused (403).
 */
import type { Request } from 'express'

export interface ResetAnswer { status: number; json: Record<string, unknown> }

const NOT_BLOCKED = 'The record of sends from other machines is not damaged: there is nothing to start again'

/** When the blocked item appeared (ISO), or null: his words must be written after it. */
async function itemAppearedAt(): Promise<string | null> {
  try {
    const [{ listNotifications }, { BLOCKED_KEY }] = await Promise.all([import('../../core/notifications/store.js'), import('../../core/leader/switch/local-sends-notices.js')])
    const item = (await listNotifications()).feed.find((n) => n.dedupKey === BLOCKED_KEY && !n.resolved)
    // The latest occurrence: a block that came back after an earlier reset is a new ask, and words written between the two are not its answer.
    return item ? new Date(item.lastTimestamp ?? item.timestamp).toISOString() : null
  } catch {
    return null
  }
}

/** `body` is the request's own (the route) or the stored button's args with the request's `user_words` (the notification action route). */
export async function answerSendLedgerReset(req: Request, args: unknown = req.body): Promise<ResetAnswer> {
  const body = (args && typeof args === 'object' ? args : {}) as { checked?: unknown; user_words?: unknown }
  if (body.checked !== true) return { status: 400, json: { error: 'Say that you checked the sends from other machines: {"checked": true}', code: 'not_confirmed' } }
  const [{ changedBy, callerSidHeader }, boot, { SoloLedgerUnreadable }] = await Promise.all([
    import('./changed-by.js'), import('../../core/leader/switch/boot.js'), import('../../core/leader/switch/local-sends-file.js'),
  ])
  const by = await changedBy(req)
  if (by !== 'human') {
    const refused = await refusalForAgent(callerSidHeader(req), typeof body.user_words === 'string' ? body.user_words : undefined)
    if (refused) return { status: 403, json: { error: refused, code: 'user_words_required' } }
  }
  try {
    const how = await boot.resetSoloSendLedger(by)
    if (how === 'none') return { status: 409, json: { error: NOT_BLOCKED, code: 'send_ledger_not_blocked' } }
    return { status: 200, json: { ok: true, how } }
  } catch (err) {
    if (err instanceof SoloLedgerUnreadable) return { status: err.status, json: { error: err.message, code: err.code } }
    throw err
  }
}

/** Why an agent's call is refused, or null when the words it brought are the person's own, found in Walnut's record. */
async function refusalForAgent(callerSid: string | undefined, userWords: string | undefined): Promise<string | null> {
  const what = 'start-again of the record of sends from other machines'
  const [{ callerTaskOf, verifyUsersWords }, { getTask, listTasks }] = await Promise.all([import('../../core/sessions/user-spoke.js'), import('../../core/task-manager.js')])
  const callerTaskId = await callerTaskOf(callerSid)
  const caller = callerTaskId ? await getTask(callerTaskId).catch(() => null) : null
  if (!caller) return `Not done: only the person says that the Sent folders and the outside services were checked. Press "I checked, start again" on the Walnut Health item, or ask him and pass his own words back in user_words (a call from a session of a task, ${what}).`
  const verdict = await verifyUsersWords(caller, caller.id, userWords, await listTasks().catch(() => []), what, await itemAppearedAt())
  return verdict.ok ? null : verdict.refusal
}
