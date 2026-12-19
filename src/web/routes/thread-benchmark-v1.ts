/**
 * The Threads benchmark's rows and its run-now (experiment threads_benchmark,
 * core/org/thread-benchmark.ts; op thread_benchmark). Additive.
 *
 *   GET  /api/v1/thread-benchmark[?days=N][&task=<id>]   { on, days: [{ date, totals, nodes: { [taskId]: row } }], totals }
 *                                                         row = { at, counts, open?, audit?, complaints?, verdict, final?, backfilled? }
 *                                                         (core/org/thread-benchmark-store.ts BenchRow; a row written before
 *                                                         2026-12-18 may also carry `read`, an older model read counted in
 *                                                         nothing); totals = { counts, complaints, verdict }; newest day first,
 *                                                         N days (default 7, at most 90), one node with `task`
 *   POST /api/v1/thread-benchmark/run { task }            that node counted now: { taskId, ran, why?, rows: [{ date, row }] };
 *                                                         with the switch off { ran: false, why: "off" }
 *
 * Both answer 503 primary_only on a replica (threads live on the leader). The read answers within
 * READ_DEADLINE_MS or 503 busy; the run answers within its hold (threads-read-hold.ts runHoldMs) or
 * 202 { running: true }: the count goes on, its rows show on the read.
 */
import { Router, type Request, type Response } from 'express'
import { isFollower } from '../../core/server-role.js'
import { body, resolveTask, RouteError } from './board-v1.js'
import { sendV1Error } from './v1-control-relay.js'
import { log } from '../../logging/index.js'
import { READ_DEADLINE_MS, TIMED_OUT, fail, primaryOnly, runHoldMs, within } from './threads-read-hold.js'
import { DAYS_KEPT } from '../../core/org/thread-benchmark-store.js'

export const threadBenchmarkV1Router = Router()

threadBenchmarkV1Router.get('/thread-benchmark', async (req: Request, res: Response) => {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const n = Number(req.query.days ?? 7)
    if (!Number.isInteger(n) || n < 1 || n > DAYS_KEPT) throw new RouteError(400, 'bad_request', `\`days\` must be a whole number from 1 to ${DAYS_KEPT}`)
    const task = typeof req.query.task === 'string' && req.query.task.trim() ? (await resolveTask(req.query.task.trim())).id : undefined
    const read = (async () => {
      const [{ readBench, benchView }, { threadBenchmarkOn }] = await Promise.all([import('../../core/org/thread-benchmark-store.js'), import('../../core/org/thread-benchmark.js')])
      return { on: await threadBenchmarkOn(), ...benchView(await readBench(), { days: n, ...(task ? { task } : {}) }, Date.now()) }
    })()
    const out = await within(read, READ_DEADLINE_MS)
    if (out === TIMED_OUT) { sendV1Error(res, 503, 'busy', 'The Threads benchmark\'s rows could not be read in time: try again.'); return }
    res.json(out)
  } catch (err) { fail(req, res, err) }
})

threadBenchmarkV1Router.post('/thread-benchmark/run', async (req: Request, res: Response) => {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const raw = body(req).task
    if (typeof raw !== 'string' || !raw.trim()) throw new RouteError(400, 'bad_request', '`task` (a task that keeps Threads) is required')
    const task = await resolveTask(raw.trim())
    const { benchNode } = await import('../../core/org/thread-benchmark.js')
    const count = benchNode(task.id)
    const out = await within(count, runHoldMs(req))
    if (out === TIMED_OUT) {
      // The count goes on (it never throws); a failure from here on has nobody to answer, so it is logged.
      count.catch((err: unknown) => log.task.warn('thread benchmark: a run failed after its caller left', { taskId: task.id, error: err instanceof Error ? err.message : String(err) }))
      res.status(202).json({ running: true, task: task.id })
      return
    }
    res.json(out)
  } catch (err) { fail(req, res, err) }
})
