/**
 * /api/v1 session extras (additive, Wave 2) — provider controls, settings
 * snapshot, side questions, workflow/plan reads, subagent-lane history,
 * execute-compact, queued-message management, and the launcher's host
 * directory listing. Semantics identical to the web routes
 * (src/web/routes/sessions.ts) because both call the SAME core functions in
 * core/sessions/session-extras.ts.
 *
 *   GET    /sessions/list-dirs?prefix&host&depth → { dirs, parent, exists }
 *   GET    /sessions/recent?limit=10             → { sessions, syncedAt } (Wave 3)
 *   GET    /sessions/summaries?limit=10          → { summaries }          (Wave 3)
 *   GET    /sessions/:id/controls               → { engine, controls }
 *   POST   /sessions/:id/controls { id, value } → { engine, controls }
 *   GET    /sessions/:id/settings?details=1     → { live, requested, applied, effective, details? }
 *   GET    /sessions/:id/cost                   → { cost, budget } (budget null = none here)
 *   GET    /sessions/:id/side-questions         → { sideQuestions }
 *   POST   /sessions/:id/side-question { question } → { sideQuestion }
 *   POST   /sessions/:id/side-question/:qid/promote → { taskId, parentTaskId? }
 *   DELETE /sessions/:id/side-question/:qid     → { status: 'deleted' }
 *   GET    /sessions/:id/workflow               → workflow payload (204 = none)
 *   GET    /sessions/:id/plan                   → { content, planFile?, sourceSessionId? }
 *   GET    /sessions/:id/subagent/:agentId/history?workflow=1 → { messages }
 *   POST   /sessions/:id/execute-compact        → { status:'started', … }
 *   GET    /sessions/:id/queue                  → { messages }
 *   PATCH  /sessions/:id/queue/:messageId { text } → { ok }
 *   DELETE /sessions/:id/queue/:messageId       → { ok }
 *
 * Cloud companion (REPLICA): all Class B — session records + live CLIs live
 * on the primary, so every endpoint relays through the existing allowlisted
 * `session.control` daemon command with new action names (the daemon forwards
 * actions opaquely — no daemon protocol change; an old PRIMARY answers
 * "Unknown control action" → 400 session_control_needs_upgrade). list-dirs
 * rides the box-level `server.list-dirs` action ('__server__' placeholder).
 * Failure ladder identical to session-lifecycle-v1.ts. A session the companion
 * runs itself is answered here (relaysToPrimary). The companion's own chat
 * lane (core/sessions/cloud-chat-lane.ts) answers /controls here: one fixed mode.
 *
 * Frozen-contract note: everything here is additive (docs/reference/api-v1.md).
 */

import { logRouteError } from './route-error-log.js'
import { routeSource } from '../../core/sessions/send-sent-by.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { CLOUD_MODE } from '../../constants.js'
import { isCompanion } from '../../core/server-role.js'
import { log } from '../../logging/index.js'
import { relayControlAction, relaysToPrimary, sendRelayFailure, sendRelayReplyError, sendV1Error as sendError, tryControlRelay, v1ErrorCode } from './v1-control-relay.js'
import { markHandledFailure } from '../middleware/handled-failure.js'
import { handsToAppErrorHandler } from '../middleware/link-failure-answer.js'
import { callerUnprovenOf } from '../../lib/caller-unproven.js'
import { callerSidOrOutside, changedBy, wordsCallerSid } from './changed-by.js'
import { automatedRowCaller, PERSON_WORDS_KEPT, type RowCaller } from '../../core/sessions/person-row-guard.js'

export const sessionExtrasV1Router = Router()

/** Placeholder sessionId for the box-level `server.*` relay actions. */
const SERVER_RELAY_SID = '__server__'

/** Session ids land in daemon commands — restrict to the safe id alphabet. */
const SID_RE = /^[A-Za-z0-9_-]+$/

function validSid(req: Request, res: Response): string | null {
  const sessionId = String(req.params.id ?? '')
  if (!SID_RE.test(sessionId)) {
    sendError(res, 400, 'bad_request', 'Invalid session id')
    return null
  }
  return sessionId
}

/** Local-path runner: SessionControlError → the frozen v1 shape. */
async function runLocal(
  res: Response,
  next: NextFunction,
  successStatus: number,
  fn: () => Promise<unknown>,
): Promise<void> {
  const { SessionControlError } = await import('../../core/sessions/session-controls.js')
  try {
    res.status(successStatus).json(await fn())
  } catch (err) {
    if (err instanceof SessionControlError) {
      // The host is not answering now: the documented v1 code (api-v1.md), not a
      // generic one, and the designed answer, never an endpoint incident card.
      const named = err.extra?.code === 'host_reconnecting' || err.extra?.code === PERSON_WORDS_KEPT ? err.extra.code as string : undefined
      const code = named ?? (err.statusCode === 502 ? 'bad_gateway' : v1ErrorCode(err.statusCode))
      if (named) markHandledFailure(res)
      sendError(res, err.statusCode, code, err.message)
      return
    }
    next(err)
  }
}

// ── Launcher: host directory listing ─────────────────────────────────────────

// GET /api/v1/sessions/list-dirs?prefix=&host=&depth= — subdirectory listing
// for the session-creation path picker (auto-complete). Registered BEFORE the
// :id routes so "list-dirs" is never treated as a session id.
sessionExtrasV1Router.get('/sessions/list-dirs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const host = typeof req.query.host === 'string' && req.query.host ? req.query.host : undefined
    const input = {
      prefix: typeof req.query.prefix === 'string' ? req.query.prefix : '/',
      ...(host ? { host } : {}),
      depth: Number(req.query.depth) || undefined,
    }
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.list-dirs', SERVER_RELAY_SID, input, 200)
      return
    }
    const { listSessionDirs } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => listSessionDirs(input.prefix, host, input.depth))
  } catch (err) {
    next(err)
  }
})

// ── Recent sessions + summaries (Wave 3) ─────────────────────────────────────

// GET /api/v1/sessions/recent?limit=10 (Wave 3) — most-recently-active
// sessions in the SAME slim projection shape as the frozen GET /v1/sessions
// (one v1 session shape everywhere; the web's raw-record shape stays
// internal). Works on both boxes: the primary refreshes the projection
// inline, the companion serves its sessions copy (else the pushed file). Registered BEFORE the :id
// routes (and forwarded by session-lifecycle's RESERVED_SESSION_SUBPATHS).
sessionExtrasV1Router.get('/sessions/recent', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = Math.min(Math.max(parseInt(String(req.query.limit), 10) || 10, 1), 100)
    const { readSessionProjectionWithAsOf, exportSessionProjection } = await import('../../core/session-projection.js')
    // Every server but the companion builds the list from its own session store (a host
    // replica from its copy; only the leader pushes it on, projection-cache.ts). The
    // companion reads the pushed file instead, so a follower check here would leave a
    // host replica serving a stale file.
    if (!isCompanion()) {
      await exportSessionProjection().catch(() => { /* serve last good file below */ })
    }
    // The companion: from its copy of the Mac's sessions once held (stage 2c).
    const { projection, copyAsOf } = await readSessionProjectionWithAsOf()
    if (copyAsOf !== null) res.setHeader('x-walnut-copy-as-of', String(copyAsOf))
    if (!projection) {
      sendError(res, 503, 'unavailable', 'Session projection not synced yet')
      return
    }
    const sessions = [...projection.sessions]
      .sort((a, b) => (b.last_active_at ?? '').localeCompare(a.last_active_at ?? ''))
      .slice(0, limit)
    res.json({ sessions, syncedAt: projection.exportedAt })
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/sessions/summaries?limit=10 (Wave 3) — parsed session summary
// markdown files (memory/sessions). The companion reads them from its copy of the
// Mac's memory dir (stage 4d, core/companion-memory-files.ts), never its own disk.
sessionExtrasV1Router.get('/sessions/summaries', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = Math.min(Math.max(parseInt(String(req.query.limit), 10) || 10, 1), 100)
    const { getSessionSummaries } = await import('../../core/session-tracker.js')
    res.json({ summaries: await getSessionSummaries(limit) })
  } catch (err) {
    next(err)
  }
})

// ── Provider controls ────────────────────────────────────────────────────────

// GET /api/v1/sessions/:id/controls — provider-neutral selectable controls
// (mode select for Claude sessions; the native control set for Codex/ACP).
sessionExtrasV1Router.get('/sessions/:id/controls', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    // The companion's own chat lane runs here, on a mode it cannot leave.
    const { cloudChatLaneControls } = await import('../../core/sessions/cloud-chat-lane.js')
    const fixed = await cloudChatLaneControls(sessionId)
    if (fixed) {
      res.json(fixed)
      return
    }
    if (await relaysToPrimary(sessionId)) {
      // A session its host runs and judges, the host linked: the Mac's answer when it comes in time,
      // else the host's word (host-run-read.ts; companion-host-rows.ts controlsViaHost), never the
      // daemon's direct path around its judge.
      const hostRows = await import('../../core/session-channel/companion-host-rows.js')
      const read = await (await import('./host-run-read.js')).hostRunRead(sessionId, 'controls', { hostAnswers: hostRows.hostAnswersControls })
      if (read?.from === 'mac') {
        res.json(read.result)
        return
      }
      if (read?.from === 'mac-refused') {
        sendRelayFailure(res, read.failure)
        return
      }
      if (read) {
        const a = await hostRows.controlsViaHost(read.t)
        res.status(a.status).json(a.body)
        return
      }
      // While this companion leads the session's host: the mode it knows of.
      const lead = await (await import('./session-stop-v1.js')).leadHostOf(sessionId)
      if (lead) {
        const { claudeModeControls } = await import('../../core/sessions/session-extras.js')
        res.json({ engine: 'claude', controls: claudeModeControls(lead.control.currentMode(lead.target)) })
        return
      }
      await relayControlAction(res, 'controls', sessionId, undefined, 200)
      return
    }
    const { getSessionControls } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => getSessionControls(sessionId))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/sessions/:id/controls { id, value } — apply one control.
sessionExtrasV1Router.post('/sessions/:id/controls', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const body = (req.body ?? {}) as Record<string, unknown>
    // A session sets a mode at most as loose as its own (delegated-mode.ts), before any relay.
    const { modeChangeRefusal } = await import('../../core/sessions/delegated-mode.js')
    const refused = body.id === 'mode' ? await modeChangeRefusal(callerSidOrOutside(req), body.value, { unproven: callerUnprovenOf(req) }) : null
    if (refused) { sendError(res, 403, 'mode_above_caller', refused); return }
    if (await relaysToPrimary(sessionId)) {
      // A session its host runs and judges, the Mac away or silent and the host linked: the host takes the
      // mode (companion-host-rows.ts applyControlViaHost), as GET reads it.
      const route = await (await import('../../core/session-channel/companion-host-ops.js')).hostRoute(sessionId)
      if (route.kind === 'operated') {
        const a = await (await import('../../core/session-channel/companion-host-rows.js')).applyControlViaHost(route.t, body.id, body.value)
        res.status(a.status).json(a.body)
        return
      }
      // While this companion leads the session's host, that host takes the mode.
      const lead = await (await import('./session-stop-v1.js')).leadHostOf(sessionId)
      if (lead) {
        if (body.id !== 'mode' || typeof body.value !== 'string') {
          sendError(res, 400, 'bad_request', 'Claude sessions only support the mode control')
          return
        }
        const applied = await lead.control.mode(lead.target, body.value)
        if (!applied.ok) {
          res.status(applied.answer.status).json(applied.answer.body)
          return
        }
        const { claudeModeControls } = await import('../../core/sessions/session-extras.js')
        res.json({ engine: 'claude', controls: claudeModeControls(applied.mode) })
        return
      }
      await relayControlAction(res, 'controls.apply', sessionId, { id: body.id, value: body.value }, 200)
      return
    }
    const { applySessionControl } = await import('../../core/sessions/session-extras.js')
    // The companion's own chat lane refuses any mode but its own (assertModeFree), and answers its one option.
    const { cloudChatLaneControls } = await import('../../core/sessions/cloud-chat-lane.js')
    await runLocal(res, next, 200, async () => {
      const applied = await applySessionControl(sessionId, body.id, body.value)
      return await cloudChatLaneControls(sessionId) ?? applied
    })
  } catch (err) {
    next(err)
  }
})

// ── Settings snapshot ────────────────────────────────────────────────────────

// GET /api/v1/sessions/:id/settings?details=1 — requested vs applied settings
// (+ context usage / binary version when details=1 and the CLI is live).
sessionExtrasV1Router.get('/sessions/:id/settings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const details = req.query.details === '1' || req.query.details === 'true'
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'settings', sessionId, details ? { details: true } : undefined, 200)
      return
    }
    const { getSessionSettings } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => getSessionSettings(sessionId, details))
  } catch (err) {
    next(err)
  }
})

// ── Cost and budget ──────────────────────────────────────────────────────────

// GET /api/v1/sessions/:id/cost — what the session cost (the web's GET
// /api/sessions/:id/cost payload) and its budget, for the phone's model sheet.
// Degraded within its deadlines (cost 'unavailable', budget null), never hung.
// The companion relays it to the leader (not for a session it runs itself), which
// reads the session's usage on its host (an older leader: needs_upgrade); a
// host replica reads it through its own daemon, as the web cost route does.
sessionExtrasV1Router.get('/sessions/:id/cost', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'cost', sessionId, undefined, 200)
      return
    }
    const { getSessionCostFacts } = await import('../../core/usage/session-cost.js')
    await runLocal(res, next, 200, () => getSessionCostFacts(sessionId))
  } catch (err) {
    next(err)
  }
})

// ── Side questions ───────────────────────────────────────────────────────────

// GET /api/v1/sessions/:id/side-questions — Q&A history for the drawer.
sessionExtrasV1Router.get('/sessions/:id/side-questions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'side-questions', sessionId, undefined, 200)
      return
    }
    const { listSessionSideQuestions } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => listSessionSideQuestions(sessionId))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/sessions/:id/side-question { question } — ask the live CLI a
// question WITHOUT injecting into its main conversation; persists + broadcasts.
// Synchronous: the response carries the answer (can take tens of seconds).
sessionExtrasV1Router.post('/sessions/:id/side-question', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const question = (req.body ?? {}).question
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'side-question.ask', sessionId, { question }, 200)
      return
    }
    const { askSessionSideQuestion } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => askSessionSideQuestion(sessionId, question))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/sessions/:id/side-question/:qid/promote — Q&A → task.
sessionExtrasV1Router.post('/sessions/:id/side-question/:qid/promote', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const qid = String(req.params.qid ?? '')
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'side-question.promote', sessionId, { id: qid, recentSource: routeSource('mobile', req) }, 200)
      return
    }
    const { promoteSessionSideQuestion } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => promoteSessionSideQuestion(sessionId, qid, routeSource('mobile', req)))
  } catch (err) {
    next(err)
  }
})

// DELETE /api/v1/sessions/:id/side-question/:qid — remove a Q&A from history.
sessionExtrasV1Router.delete('/sessions/:id/side-question/:qid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const qid = String(req.params.qid ?? '')
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'side-question.delete', sessionId, { id: qid }, 200)
      return
    }
    const { removeSessionSideQuestion } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => removeSessionSideQuestion(sessionId, qid))
  } catch (err) {
    next(err)
  }
})

// ── Workflow / plan reads ────────────────────────────────────────────────────

// GET /api/v1/sessions/:id/workflow — dynamic-workflow progress payload.
// 200 with the payload, or 204 when no workflow ran (matches the web route).
// On a REPLICA the relay answers { workflow: null } for the none case (the
// relay envelope must be an object) — this route unwraps it back to 204.
sessionExtrasV1Router.get('/sessions/:id/workflow', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await relaysToPrimary(sessionId)) {
      const { driveControlRelay, sendRelayReplyError } = await import('./v1-control-relay.js')
      const reply = await driveControlRelay(res, 'workflow', sessionId, undefined)
      if (!reply) return // bridge offline — error already sent
      if (reply.ok === true && reply.result && typeof reply.result === 'object') {
        const workflow = (reply.result as Record<string, unknown>).workflow
        if (!workflow) {
          res.status(204).end()
          return
        }
        res.json(workflow)
        return
      }
      sendRelayReplyError(res, reply)
      return
    }
    const { getSessionWorkflowPayload } = await import('../../core/sessions/session-extras.js')
    const payload = await getSessionWorkflowPayload(sessionId)
    if (!payload) {
      res.status(204).end()
      return
    }
    res.json(payload)
  } catch (err) {
    // Its host cannot say yet: the documented code, and the designed answer (as runLocal's).
    const { HostReconnectingError } = await import('../../core/hosts/remote-read-bound.js')
    if (err instanceof HostReconnectingError) {
      markHandledFailure(res)
      sendError(res, err.statusCode, 'host_reconnecting', err.message)
      return
    }
    next(err)
  }
})

// GET /api/v1/sessions/:id/plan — plan content for a plan session (or its
// source plan session, one hop).
sessionExtrasV1Router.get('/sessions/:id/plan', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'plan', sessionId, undefined, 200)
      return
    }
    const { getSessionPlanPayload } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => getSessionPlanPayload(sessionId))
  } catch (err) {
    next(err)
  }
})

// ── Subagent lane history ────────────────────────────────────────────────────

// GET /api/v1/sessions/:id/subagent/:agentId/history?workflow=1 — one
// subagent lane's rich history (Task/Team layout; workflow=1 = the nested
// dynamic-workflow layout).
sessionExtrasV1Router.get('/sessions/:id/subagent/:agentId/history', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const agentId = String(req.params.agentId ?? '')
    const isWorkflow = req.query.workflow === '1' || req.query.workflow === 'true'
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'subagent-history', sessionId, { agentId, workflow: isWorkflow }, 200)
      return
    }
    const { getSubagentHistoryPayload } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => getSubagentHistoryPayload(sessionId, agentId, isWorkflow))
  } catch (err) {
    next(err)
  }
})

// ── Execute-compact ──────────────────────────────────────────────────────────

// POST /api/v1/sessions/:id/execute-compact — execute a completed plan by
// injecting a compact boundary into the SAME session (pairs with the Wave-1
// execute-continue; this is the "clear the plan chatter first" variant).
sessionExtrasV1Router.post('/sessions/:id/execute-compact', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const body = (req.body ?? {}) as Record<string, unknown>
    const input = {
      task_id: typeof body.task_id === 'string' ? body.task_id : undefined,
      working_directory: typeof body.working_directory === 'string' ? body.working_directory : undefined,
      instructions: typeof body.instructions === 'string' ? body.instructions : undefined,
      mode: typeof body.mode === 'string' ? body.mode : undefined,
    }
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'execute-compact', sessionId, { ...input, recentSource: routeSource('mobile', req) }, 200)
      return
    }
    const { executeCompactSession } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => executeCompactSession(sessionId, input, routeSource('web-api', req)))
  } catch (err) {
    next(err)
  }
})

// ── Queued-message management (WS RPC → REST twins) ──────────────────────────

// GET /api/v1/sessions/:id/queue — pending/processing queued messages.
// On the companion, the sends it holds for the session come too (status
// 'held'), so a phone that relaunched still sees them: they live here, not in
// the Mac's queue, and a list without them said "everything was delivered"
// while two were waiting (iOS gate r1, B1).
sessionExtrasV1Router.get('/sessions/:id/queue', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await relaysToPrimary(sessionId)) {
      const held = await companionHeldRows(sessionId)
      const ids = new Set(held.map((row) => row.id))
      // A session its host runs and judges, the Mac away and the host linked: the rows the host
      // keeps parked (companion-host-rows.ts queueViaHost), with what the companion holds. A host
      // older than that read answers as before; one that does not answer is no empty list.
      const ops = await import('../../core/session-channel/companion-host-ops.js')
      const operated = await ops.hostOperated(sessionId)
      const onHost = operated ? await (await import('../../core/session-channel/companion-host-rows.js')).queueViaHost(operated) : null
      if (onHost?.ok) {
        res.json({ messages: [...onHost.messages.filter((m) => !ids.has(String(m.id))), ...held] })
        return
      }
      if (onHost && held.length === 0) {
        res.status(onHost.answer.status).json(onHost.answer.body)
        return
      }
      if (onHost) {
        res.json({ messages: held, partial: true })
        return
      }
      // This companion leads the session's host: the Mac is away and is not asked. The session's machine
      // says what waits in it (core/leader/waiting-there.ts); what only the Mac has cannot be known, and
      // the list says so.
      const lead = operated ? null : await (await import('./session-stop-v1.js')).leadHostOf(sessionId)
      const ownMachine = !!lead && await (await import('../../core/leader/companion-own-server.js')).ownMachineSwitchOn()
      const there = lead && ownMachine ? await (await import('../../core/leader/waiting-there.js')).waitingThere(lead.target, held) : null
      if (there && there !== 'silent') {
        res.json(there)
        return
      }
      // A machine that does not read them (an older Walnut server, another engine). A session that started with
      // the Mac away has no message on the Mac: what this companion holds is the whole list. Where its machine
      // reads them and gave no answer, it is a part, and with nothing held there is no list to give.
      if (lead && await (await import('../../core/companion-sessions.js')).primaryNeverHeardOf(sessionId)) {
        const { MACHINE_DID_NOT_ANSWER } = await import('../../core/leader/waiting-there.js')
        if (there !== 'silent') res.json({ messages: held })
        else if (held.length > 0) res.json({ messages: held, partial: true, note: MACHINE_DID_NOT_ANSWER })
        else sendError(res, 503, 'bridge_offline', MACHINE_DID_NOT_ANSWER)
        return
      }
      if (ownMachine && lead?.control.takesActs(lead.target)) {
        if (held.length > 0) res.json({ messages: held, partial: true, note: MAC_AWAY_QUEUE })
        else sendError(res, 503, 'bridge_offline', MAC_AWAY_QUEUE)
        return
      }
      // The Mac's own queue, for every session: only it holds the rows on their way to a host, and
      // a list without them reads on the phone as "delivered" (ios-native SessionQueueModel, which
      // does not read `partial`), so no host answers in its place while it is up. A Mac that is
      // heard but does not answer (macSlow: a restart it announced, a cheap read of any session it
      // left unanswered; or this read, sent and unanswered) gets no list at all, held rows or not:
      // the phone is told at once, keeps the list it has and asks again. It is asked for
      // QUEUE_PRIMARY_TIMEOUT_MS, never the relay's 30 s (2026-12-10: 10 to 20 s per read after a
      // deploy restart).
      const slow = operated ? null : await ops.macSlow()
      const theirs = slow ? null : await tryControlRelay('queue', sessionId, undefined, QUEUE_PRIMARY_TIMEOUT_MS)
      const result = theirs?.ok && theirs.reply.ok === true && theirs.reply.result && typeof theirs.reply.result === 'object'
        ? theirs.reply.result as Record<string, unknown>
        : null
      if (result) {
        if (held.length === 0) {
          res.json(result)
          return
        }
        const macRows = Array.isArray(result.messages)
          ? (result.messages as Array<{ id?: unknown }>).filter((m) => !ids.has(String(m?.id)))
          : []
        res.json({ messages: [...macRows, ...held] })
        return
      }
      // Not asked, or asked and no reply came back.
      if (!theirs || (!theirs.ok && !theirs.notSent)) {
        sendError(res, 503, 'bridge_offline', MAC_SLOW_QUEUE)
        return
      }
      if (held.length === 0) {
        if (theirs.ok) sendRelayReplyError(res, theirs.reply)
        else theirs.answer(res)
        return
      }
      // The Mac was not reached at all (no bridge, no server behind it) or refused: the list still
      // shows what the companion holds, and says it is partial.
      res.json({ messages: held, partial: true })
      return
    }
    const { getSessionQueuePayload } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => getSessionQueuePayload(sessionId))
  } catch (err) {
    next(err)
  }
})

/** How long the companion's queue list waits for the Mac's half. */
const QUEUE_PRIMARY_TIMEOUT_MS = 8_000
/** The queue of a Mac that is heard but does not answer now: the code the phone retries on (bridge_offline). */
const MAC_SLOW_QUEUE = 'Your primary box (Mac) is restarting or busy; retrying automatically'
/** The same code, so the phone keeps the list it has: the Mac is away, and this companion leads the host. */
const MAC_AWAY_QUEUE = 'The messages waiting for this session are kept on your Mac, which is away, so the list cannot be read now. Removing or rewording one you already see works: your Mac is told when it is back.'

/**
 * The sends the companion holds for a session, as queue rows, oldest first, with what they wait on
 * (core/send-wait.ts). `status: 'held'` only when that is the Mac: every app before 2027 shows a held
 * row as "Waiting for your Mac", whatever it waits on. Any other row is `pending`: on its way, with
 * the name of its host when that does not take it.
 */
async function companionHeldRows(sessionId: string): Promise<Array<Record<string, unknown>>> {
  const { listBankedSends, heldFor } = await import('../../core/send-queue.js')
  const rows = (await listBankedSends()).filter((op) => op.sessionId === sessionId)
  if (rows.length === 0) return []
  const why = await heldFor(sessionId)
  // Never written to a CLI: every held row is `waiting`.
  const { queueRowView, NO_LINE_WORDS } = await import('../../core/sessions/queue-row-view.js')
  return rows.map((op) => queueRowView({
    id: op.messageId, sessionId, message: op.message, status: why?.waitingFor === '' ? 'held' : 'pending', enqueuedAt: op.at, held: true,
    ...(why ? { waitingForName: why.waitingForName, heldNote: why.heldNote } : {}),
  }, sessionId, NO_LINE_WORDS))
}

/**
 * Who asks to change a queued row (core/sessions/person-row-guard.ts): a browser under automation is
 * an agent; else the person when the request's words would be recorded as his (changed-by.ts
 * wordsCallerSid: the phone, his own CLI), else the caller as changedBy names it. Every caller may ask; a person's row is his alone to change.
 */
export async function rowCallerOf(req: Request): Promise<RowCaller> {
  return await automatedRowCaller('api') ?? { by: wordsCallerSid(req) === undefined ? 'human' : await changedBy(req), door: 'api' }
}

/**
 * The companion's own answer to a change of a queued message: one it holds, or one the Mac queues while
 * this box leads the session's host (core/send-queue-change.ts). Null: the Mac's, as before.
 */
async function queueChangeHere(sessionId: string, messageId: string, change: { remove: true } | { text: string }, caller: RowCaller, opId: unknown) {
  const { leadHostOf } = await import('./session-stop-v1.js')
  const { changeQueuedHere } = await import('../../core/send-queue-change.js')
  const lead = await leadHostOf(sessionId)
  return changeQueuedHere(sessionId, messageId, change, caller, lead && {
    target: lead.target, control: { takesActs: lead.control.takesActs, queue: (t, id, c, by) => lead.control.queue(t, id, c, by, opId) },
  })
}

// PATCH /api/v1/sessions/:id/queue/:messageId { text } — edit a queued message.
// 409 conflict when the message already started processing / is gone; 409 person_words_kept when
// it is words the user typed and the caller is not the user (it stays and goes as his message).
sessionExtrasV1Router.patch('/sessions/:id/queue/:messageId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const messageId = String(req.params.messageId ?? '')
    const text = (req.body ?? {}).text
    const caller = await rowCallerOf(req)
    if (await relaysToPrimary(sessionId)) {
      // A host-run session, the Mac away: refused as the Mac refuses an edit of a host's row (companion-host-rows.ts).
      const onHost = await (await import('../../core/session-channel/companion-host-rows.js')).editViaHost(sessionId)
      if (onHost) { res.status(onHost.status).json(onHost.body); return }
      if (typeof text === 'string' && text.trim()) {
        const here = await queueChangeHere(sessionId, messageId, { text }, caller, req.headers['x-walnut-op-id'])
        if (here) { res.status(here.status).json(here.body); return }
      }
      await relayControlAction(res, 'queue.edit', sessionId, { messageId, text, by: caller.by }, 200)
      return
    }
    const { editSessionQueuedMessage } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => editSessionQueuedMessage(sessionId, messageId, text, caller))
  } catch (err) {
    next(err)
  }
})

// DELETE /api/v1/sessions/:id/queue/:messageId — delete a queued message (409 as PATCH says).
sessionExtrasV1Router.delete('/sessions/:id/queue/:messageId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const messageId = String(req.params.messageId ?? '')
    const caller = await rowCallerOf(req)
    if (await relaysToPrimary(sessionId)) {
      // A host-run session, the Mac away: its host removes its row (companion-host-rows.ts discardViaHost).
      const onHost = await (await import('../../core/session-channel/companion-host-rows.js')).discardViaHost(sessionId, messageId, caller)
      if (onHost) { res.status(onHost.status).json(onHost.body); return }
      const here = await queueChangeHere(sessionId, messageId, { remove: true }, caller, req.headers['x-walnut-op-id'])
      if (here) { res.status(here.status).json(here.body); return }
      await relayControlAction(res, 'queue.delete', sessionId, { messageId, by: caller.by }, 200)
      return
    }
    const { deleteSessionQueuedMessage } = await import('../../core/sessions/session-extras.js')
    await runLocal(res, next, 200, () => deleteSessionQueuedMessage(sessionId, messageId, caller))
  } catch (err) {
    next(err)
  }
})

// Router-level error funnel — keeps unexpected failures in the frozen shape.
sessionExtrasV1Router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  // A host replica's refusal of a store it only holds a copy of, or a host link that
  // failed: the app's error handler answers it 503 (needs_leader with its why, or
  // host_reconnecting), never a 500 card (middleware/link-failure-answer.ts).
  if (handsToAppErrorHandler(err) && !res.headersSent) { _next(err); return }
  logRouteError(err, 'api-v1 session extras route error', res)
  if (res.headersSent) {
    res.end()
    return
  }
  sendError(res, 500, 'internal', 'Internal server error')
})
