/**
 * The `lifecycle` members a host carries out whole for a session it runs and judges
 * (session-channel/host-calls.ts, answered by host-routes.ts `call`). The leader hands each one over
 * (host-judged-controls.ts onJudgingHost) instead of doing it itself or asking the host's daemon
 * (session-command-gate.ts); here each runs the same function the leader runs for its own sessions,
 * against this host's own daemon. Every member takes the session id first (host-calls.ts hostCallArgs).
 */
export { terminateSession, changeSessionModeOf } from './session-lifecycle.js'
export { readSessionSupervision } from './session-supervision.js'
/** The folder is there again (its leader made the workspace again): what this host parked on it goes. */
export { sendFolderWaiting } from './folder-gone.js'
/** A session of this host whose folder in its task's directory is gone: it goes on in the directory (its leader asks, task-dir-bring-back.ts). */
export { continueFolderHere } from './task-dir-bring-back.js'
/** Its task is complete: stop it now, or when its turn ends, or no more (a reopen); and the leader's word that its last turn is summarized (host-judged-complete.ts; only asked of a host naming SESSION_COMPLETE_STOP_CAP). */
export { takeCompletionStop, completionSummaryDone } from './host-judged-complete.js'

/** Did the line already run in this host's CLI of `sid` (resend-already-ran.ts)? */
export async function lineAlreadyRan(sid: string, lineUuid?: string, messageIds?: string[]): Promise<boolean> {
  const { resendAlreadyRan } = await import('./resend-already-ran.js')
  return resendAlreadyRan({ sessionId: sid, host: null, ...(typeof lineUuid === 'string' ? { lineUuid } : {}), messageIds: Array.isArray(messageIds) ? messageIds.map(String) : [] })
}

/** Cancel an unconfirmed start of `sid` on this host's daemon (cancel-pending-start.ts); `runtimeId` when the start named one. */
export async function cancelPendingStart(sid: string, runtimeId?: string): Promise<unknown> {
  const { cancelPendingStartOf } = await import('./cancel-pending-start.js')
  return cancelPendingStartOf({ sid: typeof runtimeId === 'string' && runtimeId ? runtimeId : sid, sessionId: sid, host: null })
}

/**
 * The rows this host keeps parked for `sid` in its own queue, which its leader's panel lists beside
 * its own (host-queue-rows.ts): a row parked on the host never reaches the leader's queue.
 */
export async function readParkedRows(sid: string): Promise<unknown[]> {
  const { getQueue } = await import('../session-message-queue.js')
  return (await getQueue(sid)).filter((m) => m.status === 'parked')
}

/**
 * Where row `messageId` is on this host, for its leader's thread reply sweep (org/thread-reply-rows.ts,
 * asked of a reply claimed a day ago): `queued` with its status (in a queue here, any status: held for
 * the end of a turn, back in line, in its CLI's hands; or on its way into one), `went` (it went out as
 * a line here), or `none`. readParkedRows cannot answer this: a held row it lists, a row back in line
 * or taken by the CLI it does not.
 */
export async function queuedRowOf(_sid: string, messageId: string): Promise<{ at: 'queued'; status: string } | { at: 'went' } | { at: 'none' }> {
  const id = String(messageId)
  const { findQueuedMessage } = await import('../session-message-queue.js')
  const row = await findQueuedMessage(id)
  if (row) return { at: 'queued', status: row.status }
  const { wentOutAsLine } = await import('../session-queue-lines.js')
  return (await wentOutAsLine(id)) ? { at: 'went' } : { at: 'none' }
}

/**
 * A Retry or Send now of a row this host keeps for `sid` (send-now.ts, as on the leader). `unpark`:
 * a person's, which puts a parked row back in line; an agent's leaves it parked.
 */
export async function sendQueuedRowNow(sid: string, messageId: string, source?: string, unpark?: boolean): Promise<unknown> {
  const { sendQueuedNow } = await import('./send-now.js')
  const asked = typeof source === 'string' ? source : ''
  return sendQueuedNow({ sessionId: sid, messageId: String(messageId), source: asked || 'leader-retry', unpark: unpark === true })
}

/** The held lines this host keeps for sessions its leader took back (handed-holds-back.ts); names no session. */
export async function heldLinesForLeader(_sid: string): Promise<unknown[]> {
  return (await import('./handed-holds-back.js')).heldLinesForLeader()
}

/** The leader holds these lines now (sid -> row ids): they leave this queue but for a session judged here again (handed-holds-back.ts); names no session. */
export async function dropLinesHandedBack(_sid: string, taken: unknown): Promise<{ removed: number; skipped: string[] }> {
  const t = taken && typeof taken === 'object' && !Array.isArray(taken) ? taken as Record<string, readonly string[]> : {}
  return (await import('./handed-holds-back.js')).dropLinesHandedBack(t)
}

/**
 * A person's Discard of a row this host keeps for `sid` (session-message-queue.ts deleteMessage).
 * `exit`: who asked and from where (person-row-guard.ts removalExit), when the asker names it (the
 * companion does): the ledger's step for the row says so, as the leader's own Discard records it.
 * Only a `removed` step with plain words is taken; anything else leaves the queue's own step.
 */
export async function discardQueuedRow(sid: string, messageId: string, exit?: unknown): Promise<boolean> {
  const { deleteMessage } = await import('../session-message-queue.js')
  const e = exit && typeof exit === 'object' ? exit as { step?: unknown; why?: unknown; via?: unknown } : null
  const named = e?.step === 'removed' && typeof e.why === 'string'
    ? { step: 'removed' as const, why: e.why, ...(typeof e.via === 'string' ? { via: e.via } : {}) }
    : undefined
  return deleteMessage(sid, String(messageId), { discarded: true, ...(named ? { exit: named } : {}) })
}
