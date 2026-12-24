/**
 * The count of threads merged or closed while something in them was not finished
 * (core/org/thread-unfinished.ts), on the server that keeps the threads. It changes no thread.
 *
 *   POST /org/threads-unfinished  start a count, or join the one that runs
 *   GET  /org/threads-unfinished  the numbers so far (`running`), `rows=1` with each unfinished thread,
 *                                 100 at a time (`limit`, `offset`, `page`: threads-page-answer.ts rowsPage)
 */
import { Router, type Request, type Response } from 'express'
import { isFollower } from '../../core/server-role.js'
import { rowsPage } from './threads-page-answer.js'
import { fail, primaryOnly } from './threads-read-hold.js'

export const threadUnfinishedV1Router = Router()

async function answer(req: Request, res: Response, start: boolean): Promise<void> {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const m = await import('../../core/org/thread-unfinished.js')
    const c = start ? m.startUnfinishedCount() : m.unfinishedCount()
    if (!c) { res.json({ running: false, counted: false }); return }
    const { rows, ...numbers } = c
    res.status(c.endedAt ? 200 : 202).json({ running: !c.endedAt, counted: !!c.endedAt && !c.failed, ...numbers, ...(req.query.rows === '1' ? rowsPage(req, rows) : {}) })
  } catch (err) { fail(req, res, err) }
}

threadUnfinishedV1Router.post('/org/threads-unfinished', (req, res) => answer(req, res, true))
threadUnfinishedV1Router.get('/org/threads-unfinished', (req, res) => answer(req, res, false))
