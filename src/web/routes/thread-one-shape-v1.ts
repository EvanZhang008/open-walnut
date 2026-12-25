/**
 * Every stored thread brought to today's shape, once, by hand (core/org/thread-one-shape-run.ts). Ids and numbers only.
 *
 *   POST /api/v1/org/threads-one-shape
 *     { dry_run: true }                          the numbers, nothing written
 *     { dry_run_at: "<its at>", nodes?: [id] }   the write: 409 dry_run_first without the `at` of a dry run of the last
 *                                                30 minutes, 409 counts_moved when an unchanged node counts otherwise
 *                                                only the nodes that dry run counted are written, the others are named (skipped)
 *     { restore: "all" | [id], dry_run: true }   the way back in numbers, then
 *     { restore: "all" | [id], dry_run_at }      what the last step did taken back; what was written since stays.
 *                                                `step` names one: it and those after it; needed (409 name_the_step)
 *                                                once a step was taken back and nothing written since
 *     each may name a `step`: a dry run and its write then make the steps up to it alone
 *     200 the report, or 202 { running: true } when it is not done within the wait; 409 running beside another
 *   GET  /api/v1/org/threads-one-shape           { running, report } of the last one
 *
 * 503 primary_only on a replica (threads live on the leader).
 */
import { Router, type Request, type Response } from 'express'
import { isFollower } from '../../core/server-role.js'
import { SHAPE_STEPS, type ShapeStep } from '../../core/org/thread-one-shape-steps.js'
import { findMergedReplies, oneShapeState, runOneShape, ShapeRefused, takeOneShapeBack, type BackReport, type ShapeReport } from '../../core/org/thread-one-shape-run.js'
import type { LostReport } from '../../core/org/thread-merged-lost.js'
import { callerOf } from './org-threads-v1.js'
import { fail, primaryOnly, runHoldMs, TIMED_OUT, within } from './threads-read-hold.js'
import { sendV1Error } from './v1-control-relay.js'

export const threadOneShapeV1Router = Router()
/** Counted alone so far: what a merge took from him (core/org/thread-merged-lost.ts). */
const LOST_STEP = 'merged_replies'

const ids = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= 5_000 && v.every((x) => typeof x === 'string' && !!x)

threadOneShapeV1Router.get('/org/threads-one-shape', (_req: Request, res: Response) => {
  if (isFollower()) { primaryOnly(res); return }
  res.json(oneShapeState())
})

threadOneShapeV1Router.post('/org/threads-one-shape', async (req: Request, res: Response) => {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const b = (req.body ?? {}) as Record<string, unknown>
    const bad = Object.keys(b).find((k) => !['dry_run', 'dry_run_at', 'nodes', 'restore', 'step'].includes(k))
      ?? (b.dry_run !== undefined && typeof b.dry_run !== 'boolean' ? 'dry_run' : b.dry_run_at !== undefined && typeof b.dry_run_at !== 'string' ? 'dry_run_at'
        : b.nodes !== undefined && !ids(b.nodes) ? 'nodes' : b.restore !== undefined && b.restore !== 'all' && !ids(b.restore) ? 'restore'
          : b.step !== undefined && b.step !== LOST_STEP && !(SHAPE_STEPS as readonly unknown[]).includes(b.step) ? 'step' : null)
    if (bad) { sendV1Error(res, 400, 'bad_input', `${bad}: send { dry_run: true }, then { dry_run_at, nodes? }, or { restore: "all" or ids } with the same dry_run or dry_run_at; each may name a step: ${SHAPE_STEPS.join(', ')}.`); return }
    const o = { dryRun: b.dry_run === true, dryRunAt: b.dry_run_at as string | undefined, by: String((await callerOf(req)).by) }
    if (b.step === LOST_STEP && (b.restore !== undefined || !o.dryRun)) { sendV1Error(res, 409, 'dry_run_only', `The step ${LOST_STEP} is only counted: send { dry_run: true, step: "${LOST_STEP}", nodes? }.`); return }
    const run: Promise<ShapeReport | BackReport | LostReport> = b.step === LOST_STEP ? findMergedReplies({ nodes: b.nodes as string[] | undefined, by: o.by }) : b.restore !== undefined ? takeOneShapeBack(b.restore as 'all' | string[], { ...o, step: b.step as ShapeStep | undefined }) : runOneShape({ ...o, nodes: b.nodes as string[] | undefined, step: b.step as ShapeStep | undefined })
    const report = await within(run, runHoldMs(req))
    if (report === TIMED_OUT) { run.catch(() => undefined); res.status(202).json({ running: true }); return }
    res.json(report)
  } catch (err) {
    if (err instanceof ShapeRefused) { sendV1Error(res, err.status, err.code, err.message); return }
    fail(req, res, err)
  }
})
