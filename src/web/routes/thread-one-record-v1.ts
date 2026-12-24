/**
 * What reading older threads as one stored record per message does to them, in counts and ids only
 * (core/org/one-record-look-run.ts; made once by the server, some minutes after it starts):
 *
 *   GET /api/v1/org/threads-one-record[?all=1][&limit=N][&offset=N]   { report: null } before it was made, else
 *     { report: { at, seconds, workSeconds, longestMs, nodes, threads, failed, notable, ready,
 *                 totals (core/org/one-record-look.ts lookTotals), rows: LookRow[] } }: the threads worth a
 *     look, `all=1` every one, 100 at a time (`page`: threads-page-answer.ts rowsPage); `ready`: nothing lost, nothing back, no fault
 *
 * 503 primary_only on a replica (threads live on the leader).
 */
import { Router, type Request, type Response } from 'express'
import { isFollower } from '../../core/server-role.js'
import { lookAnswer, readLook } from '../../core/org/one-record-look-run.js'
import { rowsPage } from './threads-page-answer.js'
import { fail, primaryOnly, READ_DEADLINE_MS, TIMED_OUT, within } from './threads-read-hold.js'
import { sendV1Error } from './v1-control-relay.js'

export const threadOneRecordV1Router = Router()

threadOneRecordV1Router.get('/org/threads-one-record', async (req: Request, res: Response) => {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const report = await within(readLook(), READ_DEADLINE_MS)
    if (report === TIMED_OUT) { sendV1Error(res, 503, 'busy', 'The counts could not be read in time: try again.'); return }
    const answer = report && lookAnswer(report, req.query.all === '1')
    res.json({ report: answer && { ...answer, ...rowsPage(req, answer.rows) } })
  } catch (err) { fail(req, res, err) }
})
