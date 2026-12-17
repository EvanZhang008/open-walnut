/**
 * The thread check's counts and its run-now (experiment threads_audit, core/org/thread-audit.ts;
 * op thread_audit). Additive.
 *
 *   GET  /api/v1/thread-audit[?days=N][&task=<id>]   { on, days: [{ date, totals, nodes: { [taskId]: counts } }], totals }
 *                                                     counts = { passes, found, reported, fixed (each { repeat, unasked, offcard, stale, thin }), calls, callMs };
 *                                                     newest day first, N days (default 7, at most 60), one node with `task`
 *   POST /api/v1/thread-audit/run { task }            one pass for that node now: { ran, why?, found, told: [{ kind, key, thread, other?, why }],
 *                                                     fixed, delivery, pairs, calls, callMs }; with the switch off { ran: false, why: "off" }
 *   GET  /api/v1/tasks/:id/threads/duplicates[?days=N][&all=1][&limit=N]
 *                                                     { task_id, on, auto_merge, total, dropped, rows: [{ key, cards: [a, b], nominatedBy?, nominated?, verdict,
 *                                                     reason?, judgedAt, second?, outcome: { how, at, by?, into?, code?, why? } }] }:
 *                                                     the node's pairs the check judged one matter, newest first, of the last N days
 *                                                     (default 7, at most 30), every verdict with `all`, at most `limit` (default 100,
 *                                                     at most JUDGED_MAX, what the store keeps a node); `total`: the pairs the window holds; `dropped`: the store's cap dropped pairs of the window; each card { id, title, state,
 *                                                     taskId, taskTitle?, now: open|closed|merged|moved|gone, into? } (core/org/thread-dup-record.ts)
 *
 * All answer 503 primary_only on a replica (threads live on the leader). The reads answer within
 * READ_DEADLINE_MS or 503 busy; the run answers within RUN_HOLD_MS (sooner when its caller stops
 * waiting sooner) or 202 { running: true }: the pass goes on, its counts show on the read.
 */
import { Router, type Request, type Response } from 'express'
import { followerName, isFollower } from '../../core/server-role.js'
import { body, param, resolveTask, RouteError } from './board-v1.js'
import { sendV1Error } from './v1-control-relay.js'
import { sendOwnAnswer } from '../middleware/coded-refusal-answer.js'
import { ANSWER_BY_HEADER, parseAnswerBy } from '../../lib/answer-by.js'
import { log } from '../../logging/index.js'
import { JUDGED_MAX } from '../../core/org/thread-audit-store.js'

export const threadAuditV1Router = Router()

export const READ_DEADLINE_MS = 5_000
/**
 * How long a run holds its answer. Under the bound of the op call that asks for it (ops/executor.ts
 * REQUEST_TIMEOUT_MS): the first run in real use made one model call of 11 s, the route held for 90 s,
 * and the op answered hub_timeout although the pass ended a second later (2026-11-25).
 */
export const RUN_HOLD_MS = 8_000
/** Left for the answer's way back to a caller that said when it stops waiting. */
const ANSWER_MARGIN_MS = 1_000

/** The hold of this request: RUN_HOLD_MS, cut to what its caller still waits (lib/answer-by.ts). */
export function runHoldMs(req: Request, now = Date.now()): number {
  const by = parseAnswerBy(req.get(ANSWER_BY_HEADER), now)
  return by === undefined ? RUN_HOLD_MS : Math.max(0, Math.min(RUN_HOLD_MS, by - now - ANSWER_MARGIN_MS))
}
export const TIMED_OUT = Symbol('timed-out')

export function within<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([p, new Promise<typeof TIMED_OUT>((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), ms); timer.unref?.() })])
    .finally(() => clearTimeout(timer))
}

export function fail(req: Request, res: Response, err: unknown): void {
  if (err instanceof RouteError) { sendV1Error(res, err.status, err.code, err.message); return }
  // A run tells the node, which can be a session on another host: a link that failed says so.
  if (sendOwnAnswer(req, res, err)) return
  sendV1Error(res, 500, 'internal', err instanceof Error ? err.message : String(err))
}

export const primaryOnly = (res: Response) => sendV1Error(res, 503, 'primary_only', `${followerName()} could not reach your Mac just now.`)

threadAuditV1Router.get('/thread-audit', async (req: Request, res: Response) => {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const n = Number(req.query.days ?? 7)
    if (!Number.isInteger(n) || n < 1 || n > 60) throw new RouteError(400, 'bad_request', '`days` must be a whole number from 1 to 60')
    const task = typeof req.query.task === 'string' && req.query.task.trim() ? (await resolveTask(req.query.task.trim())).id : undefined
    const read = (async () => {
      const [{ readAudit, countsView }, { threadAuditOn }] = await Promise.all([import('../../core/org/thread-audit-store.js'), import('../../core/org/thread-audit.js')])
      return { on: await threadAuditOn(), ...countsView(await readAudit(), { days: n, ...(task ? { task } : {}) }, Date.now()) }
    })()
    const out = await within(read, READ_DEADLINE_MS)
    if (out === TIMED_OUT) { sendV1Error(res, 503, 'busy', 'The thread check\'s counts could not be read in time: try again.'); return }
    res.json(out)
  } catch (err) { fail(req, res, err) }
})

threadAuditV1Router.post('/thread-audit/run', async (req: Request, res: Response) => {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const raw = body(req).task
    if (typeof raw !== 'string' || !raw.trim()) throw new RouteError(400, 'bad_request', '`task` (a task that keeps Threads) is required')
    const task = await resolveTask(raw.trim())
    const { auditNode } = await import('../../core/org/thread-audit.js')
    const pass = auditNode(task.id)
    const out = await within(pass, runHoldMs(req))
    if (out === TIMED_OUT) {
      // The pass goes on; a failure from here on has nobody to answer, so it is logged.
      pass.catch((err: unknown) => log.task.warn('thread audit: a run failed after its caller left', { taskId: task.id, error: err instanceof Error ? err.message : String(err) }))
      res.status(202).json({ running: true, task: task.id })
      return
    }
    res.json(out)
  } catch (err) { fail(req, res, err) }
})

threadAuditV1Router.get('/tasks/:id/threads/duplicates', async (req: Request, res: Response) => {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const days = Number(req.query.days ?? 7)
    if (!Number.isInteger(days) || days < 1 || days > 30) throw new RouteError(400, 'bad_request', '`days` must be a whole number from 1 to 30')
    const limit = Number(req.query.limit ?? 100)
    // At most what the store keeps a node (JUDGED_MAX): a read asking that much is the whole record.
    if (!Number.isInteger(limit) || limit < 1 || limit > JUDGED_MAX) throw new RouteError(400, 'bad_request', `\`limit\` must be a whole number from 1 to ${JUDGED_MAX}`)
    const all = req.query.all === '1' || req.query.all === 'true'
    const task = await resolveTask(param(req.params.id))
    const { duplicateRows } = await import('../../core/org/thread-dup-record.js')
    const out = await within(duplicateRows(task.id, { days, all, limit }), READ_DEADLINE_MS)
    if (out === TIMED_OUT) { sendV1Error(res, 503, 'busy', 'The thread check\'s record could not be read in time: try again.'); return }
    res.json({ task_id: task.id, on: out.on, auto_merge: out.autoMerge, rows: out.rows, total: out.total, dropped: out.dropped })
  } catch (err) { fail(req, res, err) }
})
