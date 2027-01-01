/**
 * The cards Walnut closed over an answer nobody had read, counted (core/org/thread-closed-unread.ts). Read only: no card is opened, no
 * mark is set, no time moves.
 *
 *   GET /api/v1/thread-closed-unread[?totals=1][&skip=<id>,<id>]
 *       Ids and numbers only, never a title or a word of a card. `totals`: no list of threads or answers. `pick_unseen` is a count to be
 *       taken once (core/org/thread-pick-unseen.ts); `skip` leaves out of it the cards it names by their id or their task's,
 *       whole or by its start.
 *   POST /api/v1/thread-closed-unread/tell { question }
 *       The task that asked `question`, brought by a merge onto a card where the user answered it, is told that answer, once
 *       (sessions/card-answered.ts tellMergedAnswer). Called by hand alone: nothing tells an old answer by itself. 409 with the reason when
 *       there is nothing to tell.
 *
 * 503 primary_only on a replica. The count holds its answer COUNT_HOLD_MS, then 202 { running: true }: it goes on, and the next read
 * joins it or gets what it found.
 */
import { Router, type Request, type Response } from 'express'
import { isFollower } from '../../core/server-role.js'
import { TIMED_OUT, fail, primaryOnly, within } from './threads-read-hold.js'
import { sendV1Error } from './v1-control-relay.js'
import type { ClosedUnreadCount } from '../../core/org/thread-closed-unread.js'
import type { TellMerged } from '../../core/sessions/card-answered.js'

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
    const { threads, merged_untold, picks, ...counts } = out
    const skip = typeof req.query.skip === 'string' ? req.query.skip.split(',').map((id) => id.trim()).filter(Boolean) : []
    const { threads: picked, ...pick_unseen } = (await import('../../core/org/thread-pick-unseen.js')).pickUnseenOf(picks, skip)
    res.json(req.query.totals === '1' || req.query.totals === 'true' ? { ...counts, pick_unseen } : { ...counts, pick_unseen: { ...pick_unseen, threads: picked }, merged_untold, threads })
  } catch (err) { fail(req, res, err) }
})

const NOT_TOLD: Record<Exclude<TellMerged, 'sent'>, [number, string]> = {
  no_question: [404, 'No card holds a question of that id that a merge brought there from another task.'],
  not_answered: [409, 'The user has not answered that question on that card.'],
  told: [409, 'The task that asked it was told his answer, or has it by its own report.'],
  task_done: [409, 'The task that asked it is completed.'],
  no_session: [409, 'The task that asked it has no session to tell.'],
  not_sent: [502, 'The note was not sent. Nothing is marked: call again.'],
}

threadClosedUnreadV1Router.post('/thread-closed-unread/tell', async (req: Request, res: Response) => {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const question = (req.body as { question?: unknown } | undefined)?.question
    if (typeof question !== 'string' || !question.trim()) { sendV1Error(res, 400, 'invalid', 'question: the id of the question, as the list gives it.'); return }
    const how = await (await import('../../core/sessions/card-answered.js')).tellMergedAnswer(question.trim())
    if (how === 'sent') { res.json({ sent: true }); return }
    sendV1Error(res, NOT_TOLD[how][0], how, NOT_TOLD[how][1])
  } catch (err) { fail(req, res, err) }
})
