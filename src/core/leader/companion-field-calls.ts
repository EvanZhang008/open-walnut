/**
 * A task_watch or brief_write from a session on a host the cloud companion leads
 * (core/leader/backup-gateway.ts answers it on this box's copy), checked before the route runs:
 *
 *   the primary merges it   it said so in its last drain (offline-merge/companion-task-fields.ts):
 *                           else nothing is taken here, and the host holds the call for it as before
 *   the caller's own task   the task the call falls back on when it names none (a watch's watcher, a
 *                           Brief's owner) is named here, from what the host's daemon said of the
 *                           caller, else this box's copy of the sessions, so the route never takes
 *                           another for it. A session caller whose task this box cannot tell takes
 *                           nothing: its route would read the caller as a person and guess
 *   no kept task            a call naming a task kept off every host's copies (replication/host-private.ts)
 *                           takes nothing here: its words never come back to a host from this box.
 *                           The host holds such a call itself first (replica/kept-local-calls.ts); this
 *                           catches what it could not see (a short prefix, a task named by default)
 *
 * The same checks the primary's routes make then run in the route itself, on this box's exact copy.
 */
import { isExternalCallerSid } from '../../providers/gateway-core.js'
import { log } from '../../logging/index.js'
import type { BackupGatewayDeps, GatewayRequestFrame } from './backup-gateway.js'

/**
 * Of each op, the arguments that name a task the call is about; `own` is the one that falls back
 * on the caller's own task when the call names none (the route's rule).
 */
const FIELD_OP_TASKS: Readonly<Record<string, { named: readonly string[]; own: string }>> = {
  task_watch: { named: ['id', 'for'], own: 'for' },
  brief_write: { named: ['task'], own: 'task' },
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
}

/** The args the route runs with, or what the call is when nothing is taken (the gateway's needsPrimary words). */
export async function planCompanionFieldCall(
  deps: Pick<BackupGatewayDeps, 'macMergesFields' | 'keptFromHosts' | 'sessions' | 'findTask'>,
  name: string, args: Record<string, unknown>, frame: GatewayRequestFrame, host: string,
): Promise<{ args: Record<string, unknown> } | { notTaken: string }> {
  const spec = FIELD_OP_TASKS[name]
  if (!spec || !deps.macMergesFields || !(await deps.macMergesFields())) return { notTaken: `"${name}"` }
  const out = { ...args }
  const callerSid = typeof frame.callerSid === 'string' ? frame.callerSid : ''
  const given = typeof out[spec.own] === 'string' && (out[spec.own] as string).trim() !== ''
  // A watch ended (`off`) names no watcher; a caller outside any session falls back as on the primary.
  if (!given && !(name === 'task_watch' && out.off === true) && callerSid && !isExternalCallerSid(callerSid)) {
    const named = asRecord(frame.caller).taskId
    const own = typeof named === 'string' && named ? named : (await deps.sessions()).find((s) => s.id === callerSid)?.task_id
    if (!own) return { notTaken: `"${name}" from a session whose own task this box cannot tell` }
    out[spec.own] = own
  }
  const ids: string[] = []
  for (const key of spec.named) {
    const ref = typeof out[key] === 'string' ? (out[key] as string).trim() : ''
    if (!ref) continue
    // One the copy does not resolve is the route's to refuse (not found, ambiguous), as on the primary.
    const found = await deps.findTask(ref)
    ids.push(found && 'id' in found ? found.id : ref)
  }
  if (ids.length && (!deps.keptFromHosts || await deps.keptFromHosts(ids, host))) {
    log.leader.info('backup leader: a call about a task kept off the hosts is not taken here', { op: name })
    return { notTaken: `"${name}" about a task kept on the Walnut server alone` }
  }
  return { args: out }
}
