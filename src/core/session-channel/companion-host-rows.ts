/**
 * The cloud companion's reads and row actions of a session its host runs and judges, while the Mac
 * is away and the host is linked (companion-host-ops.ts hostOperated), each one answered in the
 * Mac's own shape through the host's own routes (call frames on the listener link, listener-wire.ts
 * LISTENER_CALLS, checked there by the host's route table: its own session, the row its own):
 *
 *   queue      the rows the host keeps parked (lifecycle `readParkedRows`), shown as the Mac's
 *              answer shows a host's rows (host-queue-rows.ts presentQueueRows, `onHost`)
 *   controls   a Claude session's mode select at the mode on the host's row, and its change
 *              (lifecycle `changeSessionModeOf`, the caller's ceiling applied by the route first).
 *              An ACP session's own controls are refused (409, read and change): no call on the
 *              list changes them
 *   withdraw   lifecycle `discardQueuedRow`, a person's row only on the person's word, with who
 *              asked for the ledger's step there
 *   send now   lifecycle `sendQueuedRowNow`, as the Mac's Send now of a host's row (send-now.ts)
 *   edit       refused as the Mac refuses one: the Mac edits only its own queue, never a host's row
 *
 * 2026-12-08: with the Mac away the queue and the controls answered 503, and a sent message read
 * Queued; then the rows showed with actions that all failed. A host older than a call answers
 * `not_callable`: each function then returns null and the route answers as it did before.
 */
import { callOperatedHost as call, hostError, NEEDS_UPDATE, hostOperated, type HostAnswer, type OperatedSession } from './companion-host-ops.js'
import { callArgsOut } from './host-calls.js'
import type { RowCaller } from '../sessions/person-row-guard.js'

const olderHost = (a: HostAnswer): boolean => (a.body.error as { code?: unknown } | undefined)?.code === NEEDS_UPDATE

/** How long a row action may wait for the host (host-queue-rows.ts HOST_ACT_MS on the Mac's side). */
const ROW_ACTION_MS = 15_000

/**
 * GET /sessions/:id/queue from the host's word. A line the host took is in its own queue and goes
 * to its CLI there, so the Mac's answer does not list it either. Null: a host older than the call.
 */
export async function queueViaHost(t: OperatedSession, timeoutMs?: number): Promise<{ ok: true; messages: Array<Record<string, unknown>> } | { ok: false; answer: HostAnswer } | null> {
  const sid = t.row.claudeSessionId
  const rows = await import('../sessions/host-queue-rows.js')
  const r = await call(t, '/host-api/sessions/call', { sid, target: 'lifecycle', member: 'readParkedRows', args: [] }, timeoutMs ?? rows.HOST_ROWS_MS)
  if (!r.ok) return olderHost(r.answer) ? null : r
  const { NO_LINE_WORDS } = await import('../sessions/queue-row-view.js')
  // A parked row was never written to a CLI: every line state reads waiting.
  return { ok: true, messages: await rows.presentQueueRows(rows.parkedRowsOf(r.body.value, sid).map((row) => ({ ...row, sessionId: sid, onHost: true as const })), sid, NO_LINE_WORDS) }
}

const acpControlsRefusal = (engine: string): HostAnswer => hostError(409, 'conflict', `${engine} controls change only while the Mac answers`)

/**
 * Can the host's word answer this session's controls? Not an ACP session's: only the Mac reads
 * them, so while the Mac is heard its controls are asked of it, however slow (the refusal below
 * says the Mac does not answer, which is true only while it is away).
 */
export async function hostAnswersControls(t: OperatedSession): Promise<boolean> {
  const { engineCaps } = await import('../agents/engine-registry.js')
  return engineCaps(t.row.engine).modeControl !== 'config-options'
}

/** GET /sessions/:id/controls from the host's word, as the Mac answers it (session-extras.ts getSessionControls). */
export async function controlsViaHost(t: OperatedSession): Promise<HostAnswer> {
  const { engineCaps } = await import('../agents/engine-registry.js')
  const caps = engineCaps(t.row.engine)
  // An ACP session's controls change only through the Mac (no call on the listener list sets
  // them): the read says so, as the Mac answers an ACP session it cannot reach, so the phone says
  // it cannot read the mode and offers a Retry (an empty list left its pill quiet with no reason).
  if (caps.modeControl === 'config-options') return acpControlsRefusal(caps.displayName)
  const { claudeModeControls } = await import('../sessions/session-extras.js')
  return { status: 200, body: { engine: caps.id, controls: claudeModeControls(t.row.mode || t.live?.mode || 'default') } }
}

/**
 * POST /sessions/:id/controls { id, value } on the host: a Claude session's mode only (the Mac's
 * own rule, session-extras.ts applySessionControl); the route applied the caller's ceiling first.
 */
export async function applyControlViaHost(t: OperatedSession, id: unknown, value: unknown): Promise<HostAnswer> {
  const { engineCaps } = await import('../agents/engine-registry.js')
  const caps = engineCaps(t.row.engine)
  if (caps.modeControl === 'config-options') return acpControlsRefusal(caps.displayName)
  const { CLAUDE_SESSION_MODES } = await import('../sessions/session-lifecycle.js')
  if (id !== 'mode' || typeof value !== 'string' || !(CLAUDE_SESSION_MODES as readonly string[]).includes(value)) return hostError(400, 'bad_request', 'Claude sessions only support the mode control')
  const { modeViaHost } = await import('./companion-host-ops.js')
  const applied = await modeViaHost(t, value)
  if (!applied.ok) return applied.answer
  const { claudeModeControls } = await import('../sessions/session-extras.js')
  return { status: 200, body: { engine: caps.id, controls: claudeModeControls(applied.mode as import('../types.js').SessionMode) } }
}

/**
 * A row action of `sid` on the companion: the operated session, or null when it is not one the
 * companion operates through a linked host now (the Mac answers, or the host's link is down): the
 * route goes on as before (its relay to the Mac, or its 501), since no direct path is taken there.
 */
async function operated(sid: string): Promise<{ t: OperatedSession } | null> {
  const t = await hostOperated(sid)
  return t ? { t } : null
}

/**
 * DELETE /sessions/:id/queue/:messageId: the host removes its row. A person's row stays when anyone
 * else asks (person-row-guard.ts keptFor, judged on the row as the host lists it), as on the Mac
 * (host-queue-rows.ts discardQueued). Null: not operated here, or a host older than the call.
 */
export async function discardViaHost(sid: string, messageId: string, caller: RowCaller): Promise<HostAnswer | null> {
  const o = await operated(sid)
  if (!o) return null
  const { callerIsPerson, keptFor, removalExit, PERSON_WORDS_KEPT } = await import('../sessions/person-row-guard.js')
  const notDeletable = hostError(409, 'conflict', 'Message not deletable (already processing or not found)')
  if (!callerIsPerson(caller)) {
    const listed = await queueViaHost(o.t)
    if (!listed) return null
    if (!listed.ok) return listed.answer
    const row = listed.messages.find((m) => m.id === messageId)
    if (!row) return notDeletable
    const kept = keptFor(row as { sentBy?: string }, caller, 'remove')
    if (kept) return hostError(409, PERSON_WORDS_KEPT, kept)
  }
  // Who asked and from where ride along, so the host's step in the ledger says so, as the Mac's own
  // Discard records it (host-queue-rows.ts discardQueued); an older host takes the row id alone.
  const r = await call(o.t, '/host-api/sessions/call', { sid, target: 'lifecycle', member: 'discardQueuedRow', ...callArgsOut([messageId, removalExit(caller)]) }, ROW_ACTION_MS)
  if (!r.ok) return olderHost(r.answer) ? null : r.answer
  if (r.body.value !== true) return notDeletable
  ;(await import('../sessions/host-queue-rows.js')).forgetRow(sid, messageId)
  return { status: 200, body: { ok: true } }
}

/** PATCH /sessions/:id/queue/:messageId: the Mac edits only its own queue, so a host's row is refused as there. Null: not operated here. */
export async function editViaHost(sid: string): Promise<HostAnswer | null> {
  const o = await operated(sid)
  if (!o) return null
  return hostError(409, 'conflict', 'Message not editable (already processing or not found)')
}

/**
 * POST /messages/:id/send-now of a row a host keeps for `sid` (the body named it, or the queue read
 * listed it): the host sends its own row, `unpark` a person's Retry, as the Mac's Send now of a
 * host's row does (send-now.ts; `interrupt` is not carried there either). Null: not operated here,
 * or a host older than the call (the route answers as before).
 */
export async function sendNowViaHost(sid: string, messageId: string, source: string, unpark: boolean): Promise<HostAnswer | null> {
  const o = await operated(sid)
  if (!o) return null
  const r = await call(o.t, '/host-api/sessions/call', { sid, target: 'lifecycle', member: 'sendQueuedRowNow', ...callArgsOut([messageId, source, unpark]) }, ROW_ACTION_MS)
  if (!r.ok) return olderHost(r.answer) ? null : r.answer
  const v = (r.body.value && typeof r.body.value === 'object' ? r.body.value : {}) as { sent?: unknown; why?: unknown; reason?: unknown }
  if (v.sent === true) {
    ;(await import('../sessions/host-queue-rows.js')).forgetRow(sid, messageId)
    return { status: 200, body: { sent: true, messageId, sessionId: sid } }
  }
  const reason = typeof v.reason === 'string' ? v.reason : undefined
  if (v.why === 'parked') return { status: 409, body: { error: { code: 'parked', message: `That message was set aside${reason ? ` (${reason})` : ''}, so it is not sent again from here: the user's Retry on it decides.` }, parkedReason: reason } }
  return hostError(409, 'not_queued', 'That message is no longer queued: it went in, or was deleted. Nothing was sent again.')
}
