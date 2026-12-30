/**
 * /api/v1 routines endpoints (additive, Wave 2) — list/detail/CRUD/toggle/
 * run-now plus the actions/status/executors reads. Semantics are identical to
 * the web routes (src/web/routes/cron.ts) because both call the SAME shared
 * core (src/core/routines/routines-core.ts).
 *
 *   GET    /routines?includeDisabled=true → { jobs }  (view=row: without the text a short row never shows)
 *   GET    /routines/actions             → { actions }
 *   GET    /routines/status              → engine status
 *   GET    /routines/executors           → { executors, options }
 *   GET    /routines/:id                 → { job }
 *   POST   /routines                     → 201 { job }
 *   PATCH  /routines/:id                 → { job }
 *   DELETE /routines/:id                 → 204
 *   POST   /routines/:id/toggle          → { job }
 *   POST   /routines/:id/run             → { result }  (body { catchUpMs } runs a missed slot)
 *   POST   /routines/:id/missed/dismiss  → { job }     (body { slotMs })
 *   POST   /routines/draft { text }      → { draft } (Wave 3 — one LLM call)
 *   POST   /routines/check-test { check } → { result } (walnut-trigger: run once)
 *   POST   /routines/trigger { run, every, prompt, description, … } → 201 { job, host, nextCheckAt }
 *
 * Cloud companion (REPLICA): Class B — the PRIMARY's cron engine is the
 * single writer of cron-jobs.json (a replica-local write would recreate the
 * dual-engine blind-write storm), so EVERY endpoint relays over the bridge
 * via `server.routines.*` actions on the existing `session.control` command.
 * Failure ladder identical to the Wave-1 relays (needs_upgrade /
 * bridge_offline / verbatim error passthrough).
 *
 * The NL draft (Wave 3) is one LLM call on the box holding the model
 * credentials: primary answers directly; a REPLICA relays
 * (`server.routines.draft`) so the draft uses the same model/config the
 * created routine will run under.
 *
 * Frozen-contract note: everything here is additive (docs/reference/api-v1.md).
 */

import { logRouteError } from './route-error-log.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { CLOUD_MODE } from '../../constants.js'
import { isCompanion } from '../../core/server-role.js'
import { log } from '../../logging/index.js'
import { relayControlAction, sendV1Error as sendError, v1ErrorCode } from './v1-control-relay.js'
import { requestOrigin } from '../middleware/request-origin.js'
import { handsToAppErrorHandler } from '../middleware/link-failure-answer.js'
import { leanForRow } from '../../ops/trigger-list-rows.js'
import { ANSWER_BY_HEADER, parseAnswerBy } from '../../lib/answer-by.js'

export const routinesV1Router = Router()

/** Placeholder sessionId for the box-level `server.*` relay actions. */
const SERVER_RELAY_SID = '__server__'

/**
 * The companion answers a routine read the Mac did not (the Mac is away, or the
 * forward went unanswered) from its copy of the Mac's routines
 * (docs/plan/walnut-companion-unified-replica.md, stage 2a), read only, with the
 * copy's age in `x-walnut-copy-as-of`. Without a copy it relays, as before.
 * `answer` returns the body, or null for a routine the copy does not hold.
 */
async function answeredFromCopy(res: Response, includeDisabled: boolean, answer: (jobs: unknown[]) => unknown | null): Promise<boolean> {
  const [{ companionRoutinesCopy }, { copyKindAsOf, COPY_AS_OF_HEADER }] = await Promise.all([
    import('../../core/replication/kinds/routines-follower.js'), import('../../core/replication/kinds/gate.js'),
  ])
  const copied = await companionRoutinesCopy({ includeDisabled })
  if (!copied) return false
  // As every routine answer does: the task, and so the project, each belongs to.
  const { withRoutineOwners } = await import('../../core/routines/routine-owner.js')
  const jobs = await withRoutineOwners(copied)
  res.setHeader(COPY_AS_OF_HEADER, String(await copyKindAsOf('routines') ?? 0))
  const body = answer(jobs)
  if (body === null) sendError(res, 404, 'not_found', 'No such routine in the copy of your Mac\'s routines')
  else res.json(body)
  return true
}

/** Routine ids ride relay params and URLs — restrict to the safe id alphabet. */
const RID_RE = /^[A-Za-z0-9_-]+$/

function validRid(req: Request, res: Response): string | null {
  const id = String(req.params.id ?? '')
  if (!RID_RE.test(id)) {
    sendError(res, 400, 'bad_request', 'Invalid routine id')
    return null
  }
  return id
}

/** Local-path runner: map SessionControlError onto the frozen v1 shape. */
async function runLocal(
  res: Response,
  next: NextFunction,
  successStatus: number,
  fn: () => Promise<unknown>,
): Promise<void> {
  const { SessionControlError } = await import('../../core/sessions/session-controls.js')
  try {
    const result = await fn()
    if (successStatus === 204) {
      res.status(204).end()
      return
    }
    res.status(successStatus).json(result)
  } catch (err) {
    if (err instanceof SessionControlError) {
      // 403 is a check this caller may not run there (check-host-policy.ts).
      sendError(res, err.statusCode, err.statusCode === 403 ? 'forbidden' : v1ErrorCode(err.statusCode), err.message)
      return
    }
    next(err)
  }
}

// GET /api/v1/routines?includeDisabled=true
routinesV1Router.get('/routines', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const includeDisabled = req.query.includeDisabled === 'true'
    const view = (jobs: unknown[]): unknown[] => (req.query.view === 'row' ? jobs.map((job) => leanForRow(job as object)) : jobs)
    if (CLOUD_MODE) {
      if (await answeredFromCopy(res, includeDisabled, (jobs) => ({ jobs: view(jobs) }))) return
      await relayControlAction(res, 'server.routines', SERVER_RELAY_SID, { includeDisabled }, 200)
      return
    }
    // Read without the store's lock (cron ops.listKept): behind a run of recorded trigger checks
    // the locked list waited 7 to 11 s, past trigger_list's 10 s self-call limit (2026-11-23).
    const { listRoutines } = await import('../../core/routines/routines-core.js')
    await runLocal(res, next, 200, async () => {
      const { jobs } = await listRoutines(includeDisabled, { kept: true })
      return { jobs: view(jobs) }
    })
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/routines/actions — registered action catalog (form dropdowns).
routinesV1Router.get('/routines/actions', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.routines.actions', SERVER_RELAY_SID, undefined, 200)
      return
    }
    const { listRoutineActions } = await import('../../core/routines/routines-core.js')
    await runLocal(res, next, 200, () => listRoutineActions())
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/routines/status — scheduler status.
routinesV1Router.get('/routines/status', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    if (CLOUD_MODE) {
      // As a host replica reports it (routines-core.ts getRoutinesStatus): the engine does not run here.
      if (await answeredFromCopy(res, true, (jobs) => ({ enabled: false, storePath: '', jobs: jobs.length, nextWakeAtMs: null }))) return
      await relayControlAction(res, 'server.routines.status', SERVER_RELAY_SID, undefined, 200)
      return
    }
    const { getRoutinesStatus } = await import('../../core/routines/routines-core.js')
    await runLocal(res, next, 200, () => getRoutinesStatus())
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/routines/executors — executor definitions + form options.
routinesV1Router.get('/routines/executors', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.routines.executors', SERVER_RELAY_SID, undefined, 200)
      return
    }
    const { listRoutineExecutors } = await import('../../core/routines/routines-core.js')
    await runLocal(res, next, 200, () => listRoutineExecutors())
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/routines/draft { text } — natural language → populated routine
// draft (one LLM call; the form is prefilled, never auto-created). Runs where
// the model credentials live: primary answers directly, a REPLICA relays.
// A failed draft is 422 — the client degrades to the manual form.
routinesV1Router.post('/routines/draft', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const text = typeof req.body?.text === 'string' ? req.body.text : ''
    if (!text.trim()) {
      sendError(res, 400, 'bad_request', 'text is required')
      return
    }
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.routines.draft', SERVER_RELAY_SID, { text }, 200)
      return
    }
    const { draftRoutineFromText } = await import('../../core/routines/routines-core.js')
    await runLocal(res, next, 200, () => draftRoutineFromText(text))
  } catch (err) {
    next(err)
  }
})

/** The caller's session id, as stamped by the ops executor from WALNUT_SESSION_ID. */
function callerSid(req: Request): string | undefined {
  const raw = req.headers['x-walnut-caller-sid']
  const sid = (Array.isArray(raw) ? raw[0] : raw ?? '').trim()
  return sid || undefined
}

// POST /api/v1/routines/check-test { check: {run, cwd?, host?, timeoutSeconds?}, id? }
// Run a check ONCE on its host, reading and writing no state — this is what
// `trigger_test` and the form's Test button call. The daemon RPC carries a
// mandatory deadline: a route waiting on a host must always answer. Every write
// below that can hand a daemon a command passes the caller's origin, so a check
// runs only where that caller may run one (check-host-policy.ts).
routinesV1Router.post('/routines/check-test', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.routines.check-test', SERVER_RELAY_SID, { body: req.body ?? {} }, 200)
      return
    }
    const { testRoutineCheck } = await import('../../core/routines/trigger-api.js')
    await runLocal(res, next, 200, () => testRoutineCheck(req.body, requestOrigin(req), callerSid(req), parseAnswerBy(req.headers[ANSWER_BY_HEADER])))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/routines/trigger — the one-call trigger create (`trigger_create`).
// `session` defaults to 'this', resolved from the calling session's task so the
// routine stores a task id a fork or rewind cannot lose.
routinesV1Router.post('/routines/trigger', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sid = callerSid(req)
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.routines.trigger', SERVER_RELAY_SID, {
        body: req.body ?? {}, ...(sid ? { callerSid: sid } : {}),
      }, 201)
      return
    }
    const { createTriggerRoutine } = await import('../../core/routines/trigger-api.js')
    await runLocal(res, next, 201, () => createTriggerRoutine(req.body, sid, requestOrigin(req)))
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/routines/:id — single routine.
routinesV1Router.get('/routines/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = validRid(req, res)
    if (!id) return
    if (CLOUD_MODE) {
      if (await answeredFromCopy(res, true, (jobs) => {
        const job = jobs.find((j) => (j as { id?: unknown }).id === id)
        return job ? { job } : null
      })) return
      await relayControlAction(res, 'server.routines.get', SERVER_RELAY_SID, { id }, 200)
      return
    }
    const { getRoutine } = await import('../../core/routines/routines-core.js')
    await runLocal(res, next, 200, () => getRoutine(id, { kept: true }))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/routines — create a routine. Body = the same normalized shape
// the web form posts (schedule + payload at minimum).
routinesV1Router.post('/routines', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (CLOUD_MODE) {
      const sid = callerSid(req)
      await relayControlAction(res, 'server.routines.create', SERVER_RELAY_SID, { body: req.body ?? {}, ...(sid ? { callerSid: sid } : {}) }, 201)
      return
    }
    const { createRoutine } = await import('../../core/routines/routines-core.js')
    const sid = callerSid(req)
    await runLocal(res, next, 201, () => createRoutine(req.body, requestOrigin(req), sid ? { callerSid: sid } : undefined))
  } catch (err) {
    next(err)
  }
})

// PATCH /api/v1/routines/:id — edit a routine.
routinesV1Router.patch('/routines/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = validRid(req, res)
    if (!id) return
    if (CLOUD_MODE) {
      // Who wrote a check is whose grants it uses (CronJob.checkActsFor), so the leader hears the caller.
      const sid = callerSid(req)
      await relayControlAction(res, 'server.routines.patch', SERVER_RELAY_SID, { id, body: req.body ?? {}, ...(sid ? { callerSid: sid } : {}) }, 200)
      return
    }
    const { patchRoutine } = await import('../../core/routines/routines-core.js')
    const sid = callerSid(req)
    await runLocal(res, next, 200, () => patchRoutine(id, req.body, requestOrigin(req), sid ? { callerSid: sid } : undefined))
  } catch (err) {
    next(err)
  }
})

// DELETE /api/v1/routines/:id — 204; 404 not_found for an unknown id (unlike
// the tolerant legacy web route, a phone delete should fail loudly).
routinesV1Router.delete('/routines/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = validRid(req, res)
    if (!id) return
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.routines.delete', SERVER_RELAY_SID, { id }, 200)
      return
    }
    const { deleteRoutine } = await import('../../core/routines/routines-core.js')
    await runLocal(res, next, 204, () => deleteRoutine(id))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/routines/:id/toggle — enable/disable (high-value mobile action).
routinesV1Router.post('/routines/:id/toggle', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = validRid(req, res)
    if (!id) return
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.routines.toggle', SERVER_RELAY_SID, { id }, 200)
      return
    }
    const { toggleRoutine } = await import('../../core/routines/routines-core.js')
    await runLocal(res, next, 200, () => toggleRoutine(id))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/routines/:id/run — run now (forced trigger).
routinesV1Router.post('/routines/:id/run', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = validRid(req, res)
    if (!id) return
    // `catchUpMs`: the missed slot this run is made for (core/cron/run-log.ts).
    const catchUpMs = typeof req.body?.catchUpMs === 'number' ? req.body.catchUpMs : undefined
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.routines.run', SERVER_RELAY_SID, { id, ...(catchUpMs !== undefined ? { catchUpMs } : {}) }, 200)
      return
    }
    const { runRoutineNow } = await import('../../core/routines/routines-core.js')
    await runLocal(res, next, 200, () => runRoutineNow(id, catchUpMs !== undefined ? { catchUpMs } : {}))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/routines/:id/missed/dismiss { slotMs } — set a missed run aside (core/cron/run-log.ts).
routinesV1Router.post('/routines/:id/missed/dismiss', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = validRid(req, res)
    if (!id) return
    const slotMs = Number(req.body?.slotMs)
    if (isCompanion()) {
      await relayControlAction(res, 'server.routines.dismiss-missed', SERVER_RELAY_SID, { id, slotMs }, 200)
      return
    }
    const { dismissMissedRun } = await import('../../core/routines/routines-core.js')
    await runLocal(res, next, 200, () => dismissMissedRun(id, slotMs))
  } catch (err) {
    next(err)
  }
})

// Router-level error funnel — keeps unexpected failures in the frozen shape.
routinesV1Router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  // A host replica's refusal of a store it only holds a copy of, or a host link that
  // failed: the app's error handler answers it 503 (needs_leader with its why, or
  // host_reconnecting), never a 500 card (middleware/link-failure-answer.ts).
  if (handsToAppErrorHandler(err) && !res.headersSent) { _next(err); return }
  logRouteError(err, 'api-v1 routines route error', res)
  if (res.headersSent) {
    res.end()
    return
  }
  sendError(res, 500, 'internal', 'Internal server error')
})
