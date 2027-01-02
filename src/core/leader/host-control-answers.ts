/**
 * How a host's process manager's answer to a stop or an interrupt reads at the routes that asked for it
 * while the primary is away: the primary's own shapes and codes. One reading for the companion that leads
 * the host (host-session-control.ts) and the host's own server (replica/away-stops.ts).
 */
import { createHash, randomUUID } from 'node:crypto'

export interface HostControlAnswer { status: number; body: Record<string, unknown> }

export function controlAnswer(status: number, code: string, message: string): HostControlAnswer {
  return { status, body: { error: { code, message } } }
}

/**
 * The id the host knows a press by. A client that names its action (`x-walnut-op-id`) gives the same one
 * when it asks again after a lost answer, so the host makes it once; without one, each call is a press.
 */
export function actIdOf(opId: unknown, ...of: string[]): string {
  if (typeof opId !== 'string' || !opId) return randomUUID()
  const h = createHash('sha256').update([opId, ...of].join('\n')).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

/** How a host's refusal reads to the phone: the Mac's own codes where it has one. */
const REFUSAL_STATUS: Record<string, [number, string]> = {
  bad_request: [400, 'bad_request'],
  not_found: [404, 'not_found'],
  not_live: [404, 'not_found'],
  cron_owner: [409, 'cron_owner'],
  refused: [409, 'conflict'],
  // The host asked and has no answer yet: nobody is told it is done.
  not_confirmed: [503, 'stop_pending'],
  primary_too_old: [503, 'bridge_offline'],
  // Only the Mac can: said with why.
  needs_server: [503, 'needs_leader'],
}

/** A refusal by its kind (`errorKind`). */
export function controlRefusal(kind: string, message: string): HostControlAnswer {
  const [status, code] = REFUSAL_STATUS[kind] ?? [400, 'bad_request']
  return controlAnswer(status, code, message)
}

/** POST /sessions/:id/terminate, refused: the host's own stop errors ("stop: …") say that it has not confirmed the process ended. */
export function stopRefusal(refused: HostControlAnswer): HostControlAnswer {
  const message = String((refused.body.error as { message?: unknown } | undefined)?.message ?? '')
  return message.startsWith('stop:') ? controlAnswer(503, 'stop_pending', message) : refused
}

/** POST /sessions/:id/terminate, answered by the host. `request`: the stop as the asker made it, which the primary records. */
export function stopAnswer(o: { sid: string; hostName: string; request: { id: string; requestedAt: string }; tookMs: number }, reply: Record<string, unknown>): HostControlAnswer {
  if (reply.stopped === false) return controlAnswer(409, 'conflict', `${o.hostName} did not stop this session (${String(reply.reason ?? 'refused')})`)
  return {
    status: 200,
    body: { status: 'terminated', sessionId: o.sid, tookMs: o.tookMs, stopRequest: { id: o.request.id, requestedAt: o.request.requestedAt, state: 'confirmed' } },
  }
}

/** POST /sessions/:id/interrupt, answered by the host. `person`: his own Stop. */
export function interruptAnswer(o: { sid: string; hostName: string; person: boolean }, reply: Record<string, unknown>): HostControlAnswer {
  if (reply.wasRunning !== true && reply.leftRunning === true && o.person) {
    return controlAnswer(409, 'conflict', `The turn is over. What it left running on ${o.hostName} goes on; stop the session to end that too.`)
  }
  const cancelled = Array.isArray(reply.cancelled) ? reply.cancelled.filter((id): id is string => typeof id === 'string') : []
  return { status: 200, body: { status: 'interrupted', sessionId: o.sid, wasRunning: reply.wasRunning === true, ...(cancelled.length > 0 ? { cancelled } : {}) } }
}
