/**
 * What a press of Stop is about: what worked when it was pressed. It ends that, and never what was given
 * its work later. Each press counts for itself, by its own time, and the person pressing for something
 * that works now is never told "done already".
 *
 * A press sent at once is about what works now, so nothing is compared. One sent later (a retry, a host
 * that came back) is: a process may have been started since, or a journal of the time this server was
 * away may hold a start or a person's message after it. Ending new work is the worse fault, so a press
 * whose order cannot be told ends nothing, and its record says so.
 */
import type { SessionRecord } from '../types.js'

type StopRequest = NonNullable<SessionRecord['stopRequest']>

/** A moment on this server's clock, and how far it may be off; no `slackMs`: nobody can say. */
export interface Moment { atMs: number; slackMs?: number }

/** The host tells when a process started in whole seconds at worst (a start time of the OS, and its boot time). */
const START_SLACK_MS = 2_000

/** The work named by a pending stop (SessionRecord.stopRequest.work). */
export function workOf(request: StopRequest): Moment | undefined {
  const atMs = Date.parse(request.work?.at ?? '')
  return Number.isFinite(atMs) ? { atMs, slackMs: request.work!.slackMs } : undefined
}

/** When the process a host names was started: its answer says how long ago, so no clock of its own counts. `askedAt`: when it was asked. */
export function startOf(reply: Record<string, unknown>, askedAt: number, now = Date.now()): Moment | undefined {
  const ago = reply.startedMsAgo
  return typeof ago === 'number' && Number.isFinite(ago) ? { atMs: now - ago, slackMs: now - askedAt + START_SLACK_MS } : undefined
}

/** Whether `work` was given before the press at `pressMs` or after it; null: it cannot be told. */
function order(pressMs: number, work: Moment): 'before' | 'after' | null {
  if (work.slackMs === undefined || !Number.isFinite(pressMs)) return null
  if (work.atMs - work.slackMs > pressMs) return 'after'
  return work.atMs + work.slackMs < pressMs ? 'before' : null
}

/**
 * What the last press of `request` is about, against the work its session was given: 'sent' (nothing came
 * after it), 'over' (what it was about is over, or goes on with newer work), 'unclear'.
 * `process`: what runs now was started then, when its host says that it carried this stop out before.
 */
export function pressIsAbout(request: StopRequest, process?: Moment | 'untold'): 'sent' | 'over' | 'unclear' {
  const work = workOf(request)
  // Carried out on its host, and not asked again since: whatever its journals name came behind it.
  if (!request.again && request.doneAt) return (work && work.atMs >= Date.parse(request.doneAt)) || process ? 'over' : 'sent'
  if (!request.again && process) return 'over'
  const press = Date.parse(request.again?.at ?? request.requestedAt)
  const said = [work && order(press, work), process === 'untold' ? null : process && order(press, process)]
  if (said.includes('after')) return 'over'
  return said.includes(null) ? 'unclear' : 'sent'
}
