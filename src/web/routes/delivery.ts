/**
 * GET /api/delivery: where messages to sessions got to, from the delivery ledger
 * (core/sessions/delivery-ledger.ts). Read only. `id` (a message id), `task` (every session of the
 * task; its id or a prefix task_get takes), `session`, `state` (read, turn_failed, written, queued, parked, held, carried, dropped, failed, cancelled,
 * sent), `days` (1 to 14, default 3), `limit` (default 200, newest first). A lookup by `id`, and one by a
 * waiting state (held, parked, queued) or by `removed` (what a waiting one settles to), reads every kept day whatever `days` says: a message still waiting
 * began days ago, and a 3-day window hid one held 3.5 days (2026-12-06 audit). A message still waiting says
 * for how many minutes (`waitingMin`); one that reads as waiting but is no longer in this server's
 * queue or hold reads `removed` with `gone` (settleGone). The answer says how many
 * matched and counts them by state. A message still held also says why it waits (`why`) and whether
 * its sender was told, or why nobody is (`senderTold`). A message a test run sent under the user's name
 * says so in `test` (the run, who marked it, when). POST /:id/settle settles a held note by hand; POST /mark-test marks such messages.
 */
import { log } from '../../logging/index.js'
import { Router, type NextFunction, type Request, type Response } from 'express'
import { readDeliveryLines, settleGone, trailsOf, DELIVERY_KEEP_DAYS, type DeliveryTrail, type WaitingPlaces } from '../../core/sessions/delivery-ledger.js'
import { deliveryTrailOf } from '../../core/sessions/delivery-ledger-one.js'

export const deliveryRouter = Router()

/** The states of a message still on its way: its first step can be older than any short window. */
export const DELIVERY_WAITING_STATES: ReadonlySet<string> = new Set(['held', 'parked', 'queued'])

/** The states a query reads every kept day for: a waiting one, `turn_failed` (its session can stay stopped for days), and `removed`, which a waiting message
 *  settles to once it leaves this server's queue or hold (settleGone), its first step as old. */
export const DELIVERY_LONG_READ_STATES: ReadonlySet<string> = new Set([...DELIVERY_WAITING_STATES, 'turn_failed', 'removed'])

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
    const found = id ? await deliveryTrailOf(id, now) : null
    const all = id ? (found ? [found] : []) : trailsOf(await readDeliveryLines(days), now)
    const places = await waitingPlaces()
    const trails = (places ? settleGone(all, places, now) : all).filter((t) => (!id || t.id === id)
      && (!task || t.taskId === task || (t.sessionId !== undefined && sessions.has(t.sessionId)))
      && (!session || t.sessionId === session)
      && (!state || t.state === state))
    const byState: Record<string, number> = {}
    for (const t of trails) byState[t.state] = (byState[t.state] ?? 0) + 1
    const newest = trails.sort((a, b) => (b.steps[0]?.at ?? '').localeCompare(a.steps[0]?.at ?? '')).slice(0, limit)
    await explainHeld(newest)
    res.json({ count: trails.length, byState, days, messages: newest })
  } catch (err) {
    next(err)
  }
})

/**
 * GET /api/delivery/stuck: every message the `delivery.stuck` alarm counts now (sessions/delivery-stuck.ts
 * stuckMessages), oldest first, whatever its age, and in `spared` the rows as old that wait for a
 * person and are not counted, each with why. The ledger list above reads only its kept days, so a
 * row stuck longer than those (2026-12-11: one from August) was counted by the alarm and listed nowhere.
 */
deliveryRouter.get('/stuck', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { stuckAndSpared } = await import('../../core/sessions/delivery-stuck.js')
    const { stuck, spared } = await stuckAndSpared()
    res.json({ count: stuck.length, messages: stuck, spared })
  } catch (err) {
    next(err)
  }
})

/**
 * POST /api/delivery/:id/settle {action: "deliver" | "close", why}: settle a note still held for its
 * target's next message (sessions/delivery-stuck.ts settleHeldNote), what the `delivery.stuck`
 * alarm's fix task does with each stuck note. `deliver` sends what is held for that session now
 * (waking it); `close` drops the note unread, its sender told. 404 when it is not held here.
 */
deliveryRouter.post('/:id/settle', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const action = one(req.body?.action)
    const why = one(req.body?.why)
    if (action !== 'deliver' && action !== 'close') {
      res.status(400).json({ error: 'bad_request', message: 'action must be "deliver" or "close"' })
      return
    }
    const { settleHeldNote, SettleError } = await import('../../core/sessions/delivery-stuck.js')
    try {
      const out = await settleHeldNote(one(req.params.id), action, why)
      res.json({ id: one(req.params.id), action, ...out })
    } catch (err) {
      if (err instanceof SettleError) {
        res.status(err.status).json({ error: err.code, message: err.message })
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

/**
 * POST /api/delivery/mark-test {ids, run}: these messages were sent by the test run `run`, not by who the
 * ledger names (core/sessions/delivery-ledger-mark.ts). {ids, undo: true} takes a wrong mark back. Only the attribution changes: nothing is deleted,
 * and every step, state and session stays as it is. Answers the ids marked, the ones that already
 * read so, and the ones the kept days do not hold.
 */
deliveryRouter.post('/mark-test', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { MARK_MAX, markDeliveriesAsTest } = await import('../../core/sessions/delivery-ledger-mark.js')
    const { parseTestRunLabel } = await import('../../core/test-run.js')
    const raw: unknown = req.body?.ids
    const ids = Array.isArray(raw) ? raw.map(one).filter(Boolean) : []
    const undo = req.body?.undo === true
    const run = parseTestRunLabel(req.body?.run)
    if (!Array.isArray(raw) || !ids.length || ids.length !== raw.length || ids.length > MARK_MAX) {
      res.status(400).json({ error: 'bad_request', message: `ids must be a list of 1 to ${MARK_MAX} message ids (as GET /api/delivery names them)` })
      return
    }
    if (undo ? req.body?.run !== undefined : !run) {
      res.status(400).json({ error: 'bad_request', message: 'name one: run (the test run that sent them), or undo: true (take their mark back)' })
      return
    }
    const { changedBy } = await import('./changed-by.js')
    const by = await changedBy(req)
    const out = await markDeliveriesAsTest(ids, undo ? null : run!, by)
    log.web.info(undo ? 'delivery: test-run marks taken back' : 'delivery: messages marked as a test run\'s', { run, by, marked: out.marked, already: out.already.length, missing: out.missing })
    res.json({ ...(undo ? { undo } : { run }), ...out })
  } catch (err) {
    next(err)
  }
})

/**
 * Each message still held says why it waits and whether its sender was told, from the hold itself
 * (2026-12-09 audit: a note held 23 hours read as "held" with no told step, its sender Walnut's own
 * title check, and one held 182 hours read as never told although its sender was told on day one).
 */
async function explainHeld(trails: DeliveryTrail[]): Promise<void> {
  const held = trails.filter((t) => t.state === 'held')
  if (!held.length) return
  const { heldNoteState } = await import('../../core/sessions/held-notices.js')
  for (const t of held) {
    const s = await heldNoteState(t.id).catch((err: unknown) => {
      log.web.warn('delivery: a held note\'s state could not be read', { id: t.id, error: err instanceof Error ? err.message : String(err) })
      return null
    })
    if (!s || s.state !== 'waiting') continue
    if (s.why) t.why = s.why
    if (s.sender_told) t.senderTold = s.sender_told
  }
}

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
