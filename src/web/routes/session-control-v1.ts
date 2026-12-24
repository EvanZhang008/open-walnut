/**
 * /api/v1 session control endpoints (additive) — model switch, effort switch,
 * fork, and the mobile picker's model-options data. Semantics are identical to
 * the web routes (src/web/routes/sessions.ts) because both call the SAME core
 * functions in core/sessions/session-controls.ts.
 *
 *   GET  /sessions/:id/model-options → { models, current, currentEffort }
 *   POST /sessions/:id/model  { model, user_words? }  → { model, cliModel, appliedLive, effectiveModel }
 *        (a session's or script's pick holds for one turn unless user_words quotes the user's ask: model-restore.ts)
 *   POST /sessions/:id/effort { effort } → { effort, appliedLive, effectiveEffort, overridden }
 *   POST /sessions/:id/fork   { create_child_task?, task_id?, message?, title? }
 *        → 201 { sessionId, taskId, title, status, sourceSessionId, … }
 *
 * Cloud companion (REPLICA): session records + live CLIs live on the primary
 * box, so every endpoint RELAYS through the primary's daemon bridge — the
 * narrow `session.control` command (allowlisted in the daemon twins) forwards
 * the request as a `control-request` event to the daemon's connected walnut
 * server, which runs the exact same core functions and replies. Failure
 * ladder mirrors session-launch-v1.ts: pre-session.control daemon → 400
 * session_control_needs_upgrade (self-heals on the next primary reconnect);
 * no live bridge / primary down → 503 bridge_offline; validation errors from
 * the primary surface verbatim with their original 4xx code. The one exception
 * is a session the companion runs itself (cloud exec, its own chat lane):
 * model-options, model and effort answer here, from this box's own registry.
 *
 * Frozen-contract note: everything here is additive (docs/reference/api-v1.md).
 */

import { logRouteError } from './route-error-log.js'
import { routeSource } from '../../core/sessions/send-sent-by.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { CLOUD_MODE } from '../../constants.js'
import { log } from '../../logging/index.js'
import type { SessionControlAction } from '../../core/sessions/session-controls.js'
import { driveControlRelay } from './v1-control-relay.js'
import { handsToAppErrorHandler } from '../middleware/link-failure-answer.js'
import { isOnBehalfOfRemote } from '../middleware/request-origin.js'

export const sessionControlV1Router = Router()

// Same frozen error shape as api-v1.ts / session-launch-v1.ts.
function sendError(res: Response, status: number, code: string, message: string, extra?: Record<string, unknown>): void {
  res.status(status).json({ error: { code, message }, ...(extra ?? {}) })
}

/** Session ids land in daemon commands — restrict to the safe id alphabet. */
const SID_RE = /^[A-Za-z0-9_-]+$/

// ── Cloud relay: phone → cloud → bridge(__local__) → daemon → primary ───────
//
// The bridge hop always targets the PRIMARY's daemon ('__local__') regardless
// of which host the SESSION runs on — the primary's server owns the records
// and reaches every host's CLI exactly like a local request would. The hop
// itself is the shared driveControlRelay (v1-control-relay.ts); this file keeps
// only its own reply translation below.

// Fork does task-store writes + bus emits on the primary; model/effort may
// wait out a live CLI control_request round trip (15s apply timeout).
const CONTROL_RELAY_TIMEOUT_MS = 30_000

/** errorKind from the relay reply → frozen v1 HTTP status. */
function relayErrorStatus(errorKind: string): number {
  if (errorKind === 'not_found') return 404
  if (errorKind === 'conflict') return 409
  if (errorKind === 'internal') return 500
  // The primary answered, and its answer is that something past it is not
  // answering (the session's host: 503 host_reconnecting). Mapped to 400 before,
  // so the phone read a host outage as a bad request.
  if (errorKind === 'bad_gateway') return 502
  if (errorKind === 'unavailable') return 503
  if (errorKind === 'gateway_timeout') return 504
  return 400
}

/**
 * Drive one control-relay action over the bridge and translate the reply into
 * the frozen v1 response. Never throws — every failure is a precise HTTP error.
 *
 * Transport is driveControlRelay, which answers every bridge failure itself
 * (503 bridge_offline) and returns null. It rides out a fresh bridge redial
 * hole, and that is safe even for a fork (creates a task) or a model switch
 * (touches a live CLI), because of WHEN it waits: only after BridgeOfflineError,
 * which bridgeRequest raises when there is no socket to write to, so the primary
 * provably never saw the request. The send after the wait is the request's
 * first and only delivery; no action can run twice. A failure AFTER the send (a
 * timeout, a socket that dropped mid-request) is never retried, because the
 * primary may already have forked or switched, and a second send could do it
 * twice.
 */
async function relayControlAction(
  res: Response,
  action: SessionControlAction,
  sessionId: string,
  params: Record<string, unknown> | undefined,
  successStatus: number,
): Promise<void> {
  const reply = await driveControlRelay(res, action, sessionId, params, CONTROL_RELAY_TIMEOUT_MS)
  if (!reply) return
  if (reply.ok === true && reply.result && typeof reply.result === 'object') {
    // Successful fork: seed the id→host mapping NOW (same pattern as
    // session-launch-v1.ts). The other v1 session endpoints resolve hosts
    // from the git-synced projection, which lags a fork by 1–3 minutes —
    // without the seed the phone's next stream/transcript/send calls 404 on
    // the session we just created.
    if (action === 'fork') {
      const result = reply.result as { sessionId?: unknown; host?: unknown }
      if (typeof result.sessionId === 'string' && result.sessionId) {
        const { seedLaunchedSession } = await import('../../core/sessions/launch-seed.js')
        const host = typeof result.host === 'string' ? result.host : ''
        seedLaunchedSession(result.sessionId, {
          // Same alias mapping as the projection: '' = primary → '__local__'.
          host: host === '' ? '__local__' : host,
        })
      }
    }
    res.status(successStatus).json(reply.result)
    return
  }
  const reason = String(reply.error ?? 'unknown')
  // Pre-session.control daemon: the allowlist rejection and the unknown-command
  // error both mean "this daemon predates the control relay" — it upgrades
  // automatically on the next primary-box reconnect, so tell the app that.
  if (reason.startsWith('unknown command') || reason.includes('not permitted over bridge')) {
    sendError(res, 400, 'session_control_needs_upgrade',
      'The primary box\'s Walnut server predates mobile session control; it updates by itself on the next reconnect')
    return
  }
  // "no primary server connected" = daemon alive but its walnut server is
  // down; nothing can answer. Same user remedy as bridge-down.
  if (reason.includes('no primary server connected')) {
    sendError(res, 503, 'bridge_offline', 'Your primary box (Mac) is offline — the session\'s host is fine; retrying automatically')
    return
  }
  const errorKind = typeof reply.errorKind === 'string' ? reply.errorKind : 'bad_request'
  // The primary's own code when it sent one (host_reconnecting names the hop
  // that failed, and the phone keys its wording on it), else the kind.
  const code = typeof reply.errorCode === 'string' && reply.errorCode ? reply.errorCode : errorKind
  sendError(res, relayErrorStatus(errorKind), code, reason)
}

/**
 * On a REPLICA, should this request cross the bridge? Not for a session THIS box
 * runs (cloud exec, or the companion's own chat lane): the primary has no such
 * record or process, and the request is most often made exactly while it is out
 * of reach. Own registry first, the ordering rule in core/cloud-owned-session.ts.
 */
async function relaysToPrimary(sessionId: string): Promise<boolean> {
  if (!CLOUD_MODE) return false
  const { cloudOwnedSession } = await import('../../core/cloud-owned-session.js')
  return (await cloudOwnedSession(sessionId)) === null
}

/** The Mac is away by the companion's view (web/v1-forward/proxy.ts). Never throws. */
async function primaryAway(): Promise<boolean> {
  try {
    const { getV1Forward } = await import('../v1-forward/proxy.js')
    return await getV1Forward().primaryAway()
  } catch {
    return false
  }
}

/**
 * The model copy, when this companion leads the host the session runs on: a
 * model or effort change then goes to that host's daemon, not to the Mac
 * (core/sessions/model-options-copy.ts). Null otherwise: the relay as before.
 */
async function companionLeadsHostOf(sessionId: string) {
  try {
    const [{ readSessionProjection }, { getBackupLeader }] = await Promise.all([
      import('../../core/session-projection.js'),
      import('../../core/leader/backup-leader.js'),
    ])
    const row = (await readSessionProjection())?.sessions.find((s) => s.id === sessionId)
    if (!row || !row.host) return null
    if (!(await getBackupLeader())?.leadFor(row.host)) return null
    return (await import('../../core/sessions/model-options-copy.js')).getModelCopy()
  } catch {
    return null
  }
}

/** Shared shape gate: bad sid → 400 without touching the store/bridge. */
function validSid(req: Request, res: Response): string | null {
  const sessionId = String(req.params.id ?? '')
  if (!SID_RE.test(sessionId)) {
    sendError(res, 400, 'bad_request', 'Invalid session id')
    return null
  }
  return sessionId
}

// GET /api/v1/sessions/:id/model-options — picker data for the mobile model
// sheet: selectable rows (live CLI catalog → host catalog → static registry),
// the active row id, and the record's current effort.
sessionControlV1Router.get('/sessions/:id/model-options', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await relaysToPrimary(sessionId)) {
      // The Mac away: the picker from the copy it last pushed, at once.
      if (await primaryAway()) {
        const fromCopy = await (await import('../../core/sessions/model-options-copy.js')).getModelCopy().modelOptions(sessionId)
        if (fromCopy) { res.json(fromCopy); return }
      }
      await relayControlAction(res, 'model-options', sessionId, undefined, 200)
      return
    }
    const { computeModelOptions, SessionControlError } = await import('../../core/sessions/session-controls.js')
    try {
      res.json(await computeModelOptions(sessionId))
    } catch (err) {
      if (err instanceof SessionControlError) {
        sendControlError(res, err)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

/**
 * How long a pick waits for the host that runs its session, by who asks. A call the cloud
 * companion forwarded here for the phone (v1-forward/target.ts, marked by its origin header) has
 * that forward's deadline, shorter than the wait a pick made on this machine has: the shorter one,
 * so the phone hears the host's own answer rather than "your Mac did not answer in time" about a
 * Mac that was waiting for the host. Empty for every other caller (the control's own wait).
 */
async function pickWaitOf(req: Request): Promise<{ hostWaitMs?: number }> {
  if (!isOnBehalfOfRemote(req)) return {}
  return { hostWaitMs: (await import('../../core/sessions/host-judged-controls.js')).PICK_VIA_COMPANION_WAIT_MS }
}

// POST /api/v1/sessions/:id/model { model } — switch the session's model.
sessionControlV1Router.post('/sessions/:id/model', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const rawModel = (req.body ?? {}).model
    // An agent's pick holds for one turn; a person's (or one quoting their user_words) is the session's own.
    const { modelChoiceOf } = await import('../../core/sessions/model-restore.js')
    const choice = await modelChoiceOf(req, req.body, sessionId)
    if (await relaysToPrimary(sessionId)) {
      // While the companion leads the session's host, that host applies it.
      const viaHost = await companionLeadsHostOf(sessionId)
      if (viaHost) {
        const a = await viaHost.changeModel(sessionId, rawModel)
        res.status(a.status).json(a.body)
        return
      }
      await relayControlAction(res, 'model', sessionId, { model: rawModel, choice }, 200)
      return
    }
    const { applySessionModelChange, SessionControlError } = await import('../../core/sessions/session-controls.js')
    try {
      res.json(await applySessionModelChange(sessionId, rawModel, { choice, ...(await pickWaitOf(req)) }))
    } catch (err) {
      if (err instanceof SessionControlError) {
        sendControlError(res, err)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/sessions/:id/effort { effort } — switch reasoning effort.
sessionControlV1Router.post('/sessions/:id/effort', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const rawEffort = (req.body ?? {}).effort
    if (await relaysToPrimary(sessionId)) {
      const viaHost = await companionLeadsHostOf(sessionId)
      if (viaHost) {
        const a = await viaHost.changeEffort(sessionId, rawEffort)
        res.status(a.status).json(a.body)
        return
      }
      await relayControlAction(res, 'effort', sessionId, { effort: rawEffort }, 200)
      return
    }
    const { applySessionEffortChange, SessionControlError } = await import('../../core/sessions/session-controls.js')
    try {
      res.json(await applySessionEffortChange(sessionId, rawEffort, await pickWaitOf(req)))
    } catch (err) {
      if (err instanceof SessionControlError) {
        sendControlError(res, err)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/sessions/:id/fork { create_child_task?, task_id?, message?, title? }
// → 201 { sessionId, taskId, title, status:'pending', sourceSessionId, … }.
// 201 means ACCEPTED, not spawned (same contract as POST /sessions): the fork
// record is pre-seeded so the returned sessionId immediately resolves on the
// transcript/stream/messages endpoints; the CLI spawn is async.
sessionControlV1Router.post('/sessions/:id/fork', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const body = (req.body ?? {}) as Record<string, unknown>
    const params = {
      ...(typeof body.task_id === 'string' ? { task_id: body.task_id } : {}),
      ...(body.create_child_task === true ? { create_child_task: true } : {}),
      ...(typeof body.child_title === 'string' ? { child_title: body.child_title } : {}),
      ...(typeof body.message === 'string' ? { message: body.message } : {}),
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.model === 'string' ? { model: body.model } : {}),
    }
    if (CLOUD_MODE) {
      await relayControlAction(res, 'fork', sessionId, { ...params, recentSource: routeSource('mobile', req) }, 201)
      return
    }
    const { forkSessionToTask, SessionControlError } = await import('../../core/sessions/session-controls.js')
    try {
      res.status(201).json(await forkSessionToTask(sessionId, params, routeSource('api-v1', req)))
    } catch (err) {
      if (err instanceof SessionControlError) {
        sendControlError(res, err)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/sessions/:id/background-tasks/:taskId/stop → 200 { sessionId,
// taskId, stopped, status }. Stops ONE background agent / command / workflow;
// the turn keeps running. `stopped:false` = it had already ended. 404 when the
// session's ledger has no such task, 409 when the session is not running or the
// CLI refused. Core: core/sessions/background-task-stop.ts.
sessionControlV1Router.post('/sessions/:id/background-tasks/:taskId/stop', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const taskId = String(req.params.taskId ?? '')
    if (CLOUD_MODE) {
      await relayControlAction(res, 'background-task.stop', sessionId, { taskId }, 200)
      return
    }
    const { stopSessionBackgroundTask } = await import('../../core/sessions/background-task-stop.js')
    const { SessionControlError } = await import('../../core/sessions/session-controls.js')
    try {
      res.json(await stopSessionBackgroundTask(sessionId, taskId))
    } catch (err) {
      if (err instanceof SessionControlError) {
        sendControlError(res, err)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

/** HTTP status → frozen v1 error code (same vocabulary as session-launch-v1). */
function v1ErrorCode(status: number): string {
  if (status === 404) return 'not_found'
  if (status === 409) return 'conflict'
  if (status >= 500) return 'internal'
  return 'bad_request'
}

/**
 * A SessionControlError in the frozen v1 shape. The one error that carries its
 * own code is the session's host being unreachable (503 host_reconnecting, same
 * check as session-extras-v1): the phone keys its wording on that code, and the
 * message names the host. Every other error keeps the status-derived code and
 * its extra fields exactly as before (e.g. a fork's top-level ACP code).
 */
function sendControlError(res: Response, err: { statusCode: number; message: string; extra?: Record<string, unknown> }): void {
  if (err.extra?.code === 'host_reconnecting') {
    sendError(res, err.statusCode, 'host_reconnecting', err.message)
    return
  }
  sendError(res, err.statusCode, v1ErrorCode(err.statusCode), err.message, err.extra)
}

// Router-level error funnel — keeps unexpected failures in the frozen shape.
// Same form as apiV1Router's funnel: guard headersSent (a handler may fail
// after partially writing) and treat err as unknown.
sessionControlV1Router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  // A host replica's refusal of a store it only holds a copy of, or a host link that
  // failed: the app's error handler answers it 503 (needs_leader with its why, or
  // host_reconnecting), never a 500 card (middleware/link-failure-answer.ts).
  if (handsToAppErrorHandler(err) && !res.headersSent) { _next(err); return }
  logRouteError(err, 'api-v1 session control error', res)
  if (res.headersSent) {
    res.end()
    return
  }
  sendError(res, 500, 'internal', 'Internal server error')
})
