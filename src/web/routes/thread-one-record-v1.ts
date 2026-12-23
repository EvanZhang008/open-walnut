/**
 * What the coming conversion to one stored record per message would do, in counts and ids only
 * (core/org/one-record-look-run.ts; made once by the server, some minutes after it starts):
 *
 *   GET /api/v1/org/threads-one-record[?all=1]   { report: null } before it was made, else
 *     { report: { at, seconds, workSeconds, longestMs, nodes, threads, failed, notable,
 *                 totals: { messages, unread, decisions, twice, threadsTwice: [before, after], gone, back, joined, joinedUnread, added, lost, lostIn, extra },
 *                 rows: [core/org/one-record-look.ts LookRow] } }: the threads worth a look, `all=1` every one
 *
 * 503 primary_only on a replica (threads live on the leader). Goes with the conversion.
 */
import { Router, type Request, type Response } from 'express'
import { isFollower } from '../../core/server-role.js'
import { notable } from '../../core/org/one-record-look.js'
import { lookAnswer, readLook } from '../../core/org/one-record-look-run.js'
import { fail, primaryOnly, READ_DEADLINE_MS, TIMED_OUT, within } from './threads-read-hold.js'
import { sendV1Error } from './v1-control-relay.js'

export const threadOneRecordV1Router = Router()

threadOneRecordV1Router.get('/org/threads-one-record', async (req: Request, res: Response) => {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const report = await within(readLook(), READ_DEADLINE_MS)
    if (report === TIMED_OUT) { sendV1Error(res, 503, 'busy', 'The counts could not be read in time: try again.'); return }
    res.json({ report: report && lookAnswer(report, notable, req.query.all === '1') })
  } catch (err) { fail(req, res, err) }
})
