/**
 * GET /api/delivery: where messages to sessions got to, from the delivery ledger
 * (core/sessions/delivery-ledger.ts). Read only. `id` (a message id), `task` (every session of the
 * task; its id or a prefix task_get takes), `session`, `state` (read, written, queued, parked, held, carried, dropped, failed, cancelled,
 * sent), `days` (1 to 14, default 3), `limit` (default 200, newest first). A lookup by `id`, and one by a
 * waiting state (held, parked, queued) or by `removed` (what a waiting one settles to), reads every kept day whatever `days` says: a message still waiting
 * began days ago, and a 3-day window hid one held 3.5 days (2026-12-06 audit). A message still waiting says
 * for how many minutes (`waitingMin`); one that reads as waiting but is no longer in this server's
 * queue or hold reads `removed` with `gone` (settleGone). The answer says how many
 * matched and counts them by state.
 */
import { Router, type NextFunction, type Request, type Response } from 'express'
import { readDeliveryLines, settleGone, trailsOf, DELIVERY_KEEP_DAYS, type WaitingPlaces } from '../../core/sessions/delivery-ledger.js'

export const deliveryRouter = Router()

/** The states of a message still on its way: its first step can be older than any short window. */
export const DELIVERY_WAITING_STATES: ReadonlySet<string> = new Set(['held', 'parked', 'queued'])

/** The states a query reads every kept day for: a waiting one, and `removed`, which a waiting message
 *  settles to once it leaves this server's queue or hold (settleGone), its first step as old. */
export const DELIVERY_LONG_READ_STATES: ReadonlySet<string> = new Set([...DELIVERY_WAITING_STATES, 'removed'])

/** How many days of the ledger a query reads: all kept days for one message or a DELIVERY_LONG_READ_STATES state, else `days` (default 3). */
export function deliveryDaysToRead(q: { days?: unknown; id?: string; state?: string }): number {
  if (q.id || (q.state && DELIVERY_LONG_READ_STATES.has(q.state))) return DELIVERY_KEEP_DAYS
  return Math.min(DELIVERY_KEEP_DAYS, Math.max(1, Number(q.days) || 3))
}

const one = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

deliveryRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = one(req.query.id)
    // A task's short id (`mabc1234` for `mabc1234-5678`) names it too, as task_get takes it.
    let task = one(req.query.task)
    if (task) {
      const { getTask } = await import('../../core/task-manager.js')
      task = (await getTask(task).catch(() => null))?.id ?? task
    }
    const session = one(req.query.session)
    const state = one(req.query.state)
    const days = deliveryDaysToRead({ days: req.query.days, id, state })
    const limit = Math.min(1000, Math.max(1, Number(req.query.limit) || 200))
    let sessions = new Set<string>(session ? [session] : [])
    if (task) {
      const { getSessionsForTask } = await import('../../core/session-tracker.js')
      sessions = new Set([...sessions, ...(await getSessionsForTask(task).catch(() => [])).map((s) => s.claudeSessionId)])
    }
    const now = Date.now()
    const all = trailsOf(await readDeliveryLines(days), now)
    const places = await waitingPlaces()
    const trails = (places ? settleGone(all, places, now) : all).filter((t) => (!id || t.id === id)
      && (!task || t.taskId === task || (t.sessionId !== undefined && sessions.has(t.sessionId)))
      && (!session || t.sessionId === session)
      && (!state || t.state === state))
    const byState: Record<string, number> = {}
    for (const t of trails) byState[t.state] = (byState[t.state] ?? 0) + 1
    const newest = trails.sort((a, b) => (b.steps[0]?.at ?? '').localeCompare(a.steps[0]?.at ?? '')).slice(0, limit)
    res.json({ count: trails.length, byState, days, messages: newest })
  } catch (err) {
    next(err)
  }
})

/**
 * Where a waiting message could still be on this server: its queues and their transits (a fresh
 * read), its spool, and its held notes. Null when the queue file cannot be read now: no trail is
 * settled then.
 */
async function waitingPlaces(): Promise<WaitingPlaces | null> {
  const [{ readQueueFileFresh }, { placesOf }, { spooledRows }, { judgedHere }, held] = await Promise.all([
    import('../../core/session-queue-store.js'), import('../../core/session-queue-exits.js'), import('../../core/session-queue-spool.js'),
    import('../../core/sessions/judge-of.js'), import('../../core/sessions/held-notices-store.js'),
  ])
  let ids: Set<string>
  try {
    ids = new Set(placesOf(await readQueueFileFresh({ readErrors: 'throw' })).keys())
    for (const r of await spooledRows()) ids.add(r.id)
  } catch {
    return null
  }
  const heldRead = held.storeOpened() && !held.storeLoading()
  return {
    queueHere: (sid) => judgedHere(sid),
    inQueue: (mid) => ids.has(mid),
    heldNote: (mid) => (heldRead ? held.waitingNote(mid) !== null : null),
  }
}
