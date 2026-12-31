/**
 * The cards Walnut closed over an answer nobody had read, counted (core/org/thread-closed-unread.ts). Read only: no card is opened, no
 * mark is set, no time moves.
 *
 *   GET /api/v1/thread-closed-unread[?totals=1]
 *       Ids and numbers only, never a title or a word of a card. `totals`: no list of threads.
 *
 * 503 primary_only on a replica. The count holds its answer COUNT_HOLD_MS, then 202 { running: true }: it goes on, and the next read
 * joins it or gets what it found.
 */
import { Router, type Request, type Response } from 'express'
import { isFollower } from '../../core/server-role.js'
import { TIMED_OUT, fail, primaryOnly, within } from './threads-read-hold.js'
import type { ClosedUnreadCount } from '../../core/org/thread-closed-unread.js'

export const threadClosedUnreadV1Router = Router()

/** How long a read waits for the count, which reads the Threads of every task. */
export const COUNT_HOLD_MS = 20_000
/** The count that runs now, or one that ended after its reader had left. */
let going: Promise<ClosedUnreadCount> | null = null

threadClosedUnreadV1Router.get('/thread-closed-unread', async (req: Request, res: Response) => {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const run = going ??= import('../../core/org/thread-closed-unread.js').then((m) => m.countClosedUnread())
    // One that fails after its reader has left is told to the next read.
    run.catch(() => undefined)
    let out: ClosedUnreadCount | typeof TIMED_OUT
    try { out = await within(run, COUNT_HOLD_MS) } catch (err) { if (going === run) going = null; throw err }
    if (out === TIMED_OUT) { res.status(202).json({ running: true }); return }
    if (going === run) going = null
    const { threads, ...counts } = out
    res.json(req.query.totals === '1' || req.query.totals === 'true' ? counts : { ...counts, threads })
  } catch (err) { fail(req, res, err) }
})
