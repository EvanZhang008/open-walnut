/**
 * /api/v1 session lifecycle endpoints (additive) — detail, patch, terminate,
 * restart, retry, permission response, execute-continue, changed-files data,
 * and rich history. Semantics are identical to the web routes
 * (src/web/routes/sessions.ts) because both call the SAME core functions in
 * core/sessions/session-lifecycle.ts.
 *
 *   GET   /sessions/:id                    → { session, pendingPermissions }
 *   PATCH /sessions/:id { title? | archived? | mode? | human_note? } → { session }
 *   POST  /sessions/:id/terminate { force? } → { status:'terminated', sessionId, tookMs? }
 *                                            503 { error:{code:'stop_pending'} } when the
 *                                            host has not confirmed the stop yet
 *   POST  /sessions/:id/restart            → { status:'restarted', sessionId, pendingMessages }
 *   POST  /sessions/:id/retry              → { status:'reconnected'|'resumable'|'resuming'|'pending', … }
 *   POST  /sessions/:id/recheck            → { checked, reachable, alive?, processStatus, … }
 *   POST  /sessions/:id/interrupt          → { status:'interrupted', sessionId, wasRunning } (stops the
 *                                            running turn only: the process, the queue and the session stay)
 *   POST  /sessions/:id/permission { requestId, allow, message? } → { status:'resolved', requestId, allow }
 *   POST  /sessions/:id/execute-continue   → { status:'started', sessionId }
 *   GET   /sessions/:id/changes?base&scope&light&refresh → { groups, … }
 *   GET   /sessions/:id/history?tail=N     → { messages, total, forkedFromSessionId?, … }
 *
 * Cloud companion (REPLICA): all Class B — session records + live CLIs live on
 * the primary box, so every endpoint RELAYS through the existing allowlisted
 * `session.control` daemon command with new action names. The daemon forwards
 * the action string opaquely, so no daemon protocol change is needed; an old
 * PRIMARY that predates these actions answers "Unknown control action" → 400.
 * Failure ladder mirrors session-control-v1.ts (needs_upgrade / bridge_offline
 * / verbatim 4xx passthrough). A session the companion runs itself is answered here, as
 * the primary answers its own (relaysToPrimary).
 *
 * Frozen-contract note: everything here is additive (docs/reference/api-v1.md).
 */

import { logRouteError } from './route-error-log.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { cloudOwnedHostAlias } from '../../core/cloud-owned-session.js'
import { runsSessions } from '../../core/server-role.js'
import { log } from '../../logging/index.js'
import { computeContentHash } from '../../utils/file-ops.js'
import { relayControlAction, relaysToPrimary, sendV1Error as sendError, v1ErrorCode } from './v1-control-relay.js'
import { isImageAttachError } from './images.js'
import { markHandledFailure } from '../middleware/handled-failure.js'
import { handsToAppErrorHandler } from '../middleware/link-failure-answer.js'
import { callerUnprovenOf } from '../../lib/caller-unproven.js'
import { callerSidHeader, callerSidOrOutside, changedBy } from './changed-by.js'
import { isPersonWriting } from './person-caller.js'
import { routeIsPerson, routeSource, routeStopper } from '../../core/sessions/send-sent-by.js'
import { keepsStopped } from '../../core/sessions/person-stop.js'
import { standInWire } from '../../core/sessions/relayed-asker.js'

export const sessionLifecycleV1Router = Router()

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

async function sendLocalError(res: Response, next: NextFunction, err: unknown): Promise<void> {
  const { SessionControlError } = await import('../../core/sessions/session-controls.js')
  if (err instanceof SessionControlError) {
    const code = typeof err.extra?.code === 'string' ? err.extra.code : v1ErrorCode(err.statusCode)
    // A host that is not answering now is the designed degraded answer
    // (core/hosts/remote-read-bound.ts), never an endpoint incident card.
    if (code === 'host_reconnecting') markHandledFailure(res)
    // A note made from another one than the one there now: the writer needs that one to keep both.
    const { currentHash, serverContent } = err.extra ?? {}
    sendError(res, err.statusCode, code, err.message, typeof serverContent === 'string' ? { currentHash, serverContent } : undefined)
    return
  }
  next(err)
}

/**
 * A session stopping or restarting itself: 409 own_session with the reason
 * (core/sessions/session-control-guard.ts). It may stop or restart any other
 * session, its lead's and Main's included; that call is logged with the caller's
 * session and task. Humans send no caller id, so the panel's Stop and Restart
 * are never refused.
 */
async function refuseSessionControl(req: Request, res: Response, sessionId: string, action: 'stop' | 'restart'): Promise<boolean> {
  const raw = req.headers['x-walnut-caller-sid']
  const { sessionControlCheck } = await import('../../core/sessions/session-control-guard.js')
  const { refusal, actor } = await sessionControlCheck(Array.isArray(raw) ? raw[0] : raw, sessionId, action)
  if (refusal) {
    sendError(res, 409, refusal.code, refusal.message)
    return true
  }
  if (actor) log.session.info(`session ${action} asked by another session`, { sessionId, action, ...actor })
  return false
}

/** The answer's pictures for the Mac: this box's uploads cannot be read there, so all go inline. */
/** A session's row for an answer this box gives itself, from the synced projection when it has one. */
async function projectedSessionRecord(sessionId: string): Promise<Record<string, unknown>> {
  try {
    const { readSessionProjection } = await import('../../core/session-projection.js')
    const row = (await readSessionProjection())?.sessions.find((s) => s.id === sessionId)
    if (row) {
      return {
        claudeSessionId: sessionId,
        process_status: row.process_status,
        ...(row.title !== undefined ? { title: row.title } : {}),
        ...(row.mode !== undefined ? { mode: row.mode } : {}),
      }
    }
  } catch { /* minimal record */ }
  return { claudeSessionId: sessionId }
}

async function relayedPictures(body: Record<string, unknown>): Promise<{ images?: Array<{ data: string; mediaType: string }> }> {
  if (body.images === undefined && body.imageRefs === undefined) return {}
  const { inlineAnswerPictures } = await import('../../core/answer-pictures.js')
  const images = await inlineAnswerPictures(body)
  return images.length > 0 ? { images } : {}
}

/**
 * Local-path runner: call a session-lifecycle core function, translate
 * SessionControlError into the frozen v1 shape, funnel the rest to next().
 */
async function runLocal(
  res: Response,
  next: NextFunction,
  successStatus: number,
  fn: () => Promise<unknown>,
): Promise<void> {
  try {
    res.status(successStatus).json(await fn())
  } catch (err) {
    await sendLocalError(res, next, err)
  }
}

/**
 * A read that needs the session's host within a deadline: a host still
 * connecting answers 503 host_reconnecting at once (core/hosts/remote-read-bound.ts).
 */
async function boundSessionRead<T>(sessionId: string, read: () => Promise<T>): Promise<T> {
  const [{ getSessionByClaudeId }, { boundHostRead }] = await Promise.all([
    import('../../core/session-tracker.js'), import('../../core/hosts/remote-read-bound.js'),
  ])
  return boundHostRead((await getSessionByClaudeId(sessionId))?.host, read)
}

// ── Routes ───────────────────────────────────────────────────────────────────

/**
 * Collection-level subpaths served by LATER-mounted v1 routers. This router's
 * GET /sessions/:id is the first :id catch-all under /api/v1, so without this
 * forward it would swallow them as session ids (SID_RE happily matches
 * "list-dirs") and answer 404 "session not found".
 */
const RESERVED_SESSION_SUBPATHS = new Set(['list-dirs', 'recent', 'summaries'])

/**
 * The session's note for a detail this box answers itself (its own kept edits, else its copy of the Mac's
 * session). Left out when it does not know the note: a reader that took "no note" for an empty one showed
 * an empty box, and what was typed there went over the note.
 */
async function noteHere(sessionId: string): Promise<{ human_note?: string }> {
  const note = await (await import('../../core/control-queue.js')).sessionNoteHere(sessionId)
  return note === undefined ? {} : { human_note: note }
}

/**
 * The note there now, for a 409 the Mac gave over the relay: the relay carries a refusal's code and words
 * only, so the note is read after it. Nothing when it cannot be read: the 409 stands without it.
 */
async function noteOnMac(sessionId: string): Promise<{ currentHash: string; serverContent: string } | undefined> {
  const { callPrimaryControl } = await import('./v1-control-relay.js')
  const reply = await callPrimaryControl('detail', sessionId, undefined, 10_000)
  if (!reply.ok) return undefined
  const note = (reply.result.session as { human_note?: unknown } | undefined)?.human_note
  const serverContent = typeof note === 'string' ? note : ''
  return { currentHash: computeContentHash(serverContent), serverContent }
}

/**
 * Degraded read-only detail for when the PRIMARY can't answer: the git-synced
 * projection row, liveness-corrected by asking the SESSION HOST's own daemon
 * over its own bridge when that link is up.
 *
 * Why this exists (2026-08-20 field incident): the Mac lost DNS for ~108 min.
 * Its bridge to the cloud box dropped, but the clouddev bridge NEVER did — the
 * session kept streaming to the phone, and sends kept delivering through the
 * direct fallback. The only thing that failed was this detail poll (12s), and
 * its 503 painted a perfectly healthy clouddev session as unreachable. A
 * read-only status question must never be answered with a transport error when
 * a truthful (if partial) answer exists one hop away.
 *
 * pendingPermissions is honestly empty: prompts live on the primary, and an
 * empty list just means "none visible right now" — the same thing a pre-Wave-1
 * server said. `degraded:true` is additive for clients that care.
 */
async function degradedSessionDetail(sessionId: string): Promise<Record<string, unknown> | null> {
  try {
    const { readSessionProjection } = await import('../../core/session-projection.js')
    const row = (await readSessionProjection())?.sessions.find((s) => s.id === sessionId)
    if (!row) return null
    let processStatus = row.process_status
    const hostAlias = row.host === '' ? '__local__' : row.host
    let pendingPermissions: Array<Record<string, unknown>> = []
    try {
      const { bridgeRequest, bridgeForHost } = await import('../ws/bridge-registry.js')
      if (bridgeForHost(hostAlias).connected) {
        // `status` is already bridge-allowlisted (the direct send path uses it).
        // One of another engine is asked for as such only with its switch on (companion-own-server.ts).
        const engine = row.engine && await (await import('../../core/leader/companion-own-server.js')).engineDirectOn(hostAlias) ? { engineDirect: true } : {}
        const status = await bridgeRequest(hostAlias, 'status', { sid: sessionId, ...engine }, 5_000)
        if (status.exists === true) {
          // The daemon knows process liveness, not turn activity — so only
          // correct the projection where liveness contradicts it.
          if (status.alive !== true) processStatus = 'stopped'
          else if (processStatus === 'stopped') processStatus = 'idle'
          // The prompt the CLI waits on, as the daemon keeps it: answerable
          // here while this companion leads the host (POST …/permission).
          const pc = status.pendingCtrl as { reqId?: unknown; toolName?: unknown; request?: Record<string, unknown> } | null | undefined
          if (status.alive === true && pc && typeof pc.reqId === 'string' && pc.request?.subtype === 'can_use_tool') {
            pendingPermissions = [{
              requestId: pc.reqId,
              ...(typeof pc.toolName === 'string' ? { toolName: pc.toolName } : {}),
              ...(pc.request.input && typeof pc.request.input === 'object' ? { input: pc.request.input } : {}),
              ...(typeof pc.request.decision_reason === 'string' ? { reason: pc.request.decision_reason } : {}),
              // Another engine's own options (providers/engine-direct.ts), as the Mac lists them.
              ...(Array.isArray(pc.request.acpOptions) ? { acpOptions: pc.request.acpOptions } : {}),
            }]
          }
        }
      }
    } catch { /* host probe failed — the projection row is still the best truth */ }
    const lead = await (await import('./session-stop-v1.js')).leadHostOf(sessionId)
    const mode = lead ? lead.control.currentMode(lead.target) : row.mode
    return {
      session: {
        claudeSessionId: sessionId,
        process_status: processStatus,
        ...(row.host ? { host: row.host } : {}),
        ...(row.host_label ? { host_label: row.host_label } : {}),
        ...(row.title ? { title: row.title } : {}),
        ...(mode ? { mode } : {}),
        ...await noteHere(sessionId),
      },
      pendingPermissions,
      degraded: true,
      degradedReason: 'primary_offline',
    }
  } catch {
    return null
  }
}

/**
 * A session the companion runs itself is stored with no host, which the phone reads as "on the Mac":
 * an answer names the companion, as its row in the list does (core/cloud-exec.ts unionOwnedSessions).
 */
function namedHere<T extends { session: { host?: string } }>(detail: T): T {
  return runsSessions() || detail.session.host ? detail : { ...detail, session: { ...detail.session, host: cloudOwnedHostAlias } }
}

// GET /api/v1/sessions/:id — full session detail: the liveness-corrected
// record + live pending permission prompts (pair with POST …/permission).
sessionLifecycleV1Router.get('/sessions/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (RESERVED_SESSION_SUBPATHS.has(String(req.params.id))) { next(); return }
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await relaysToPrimary(sessionId)) {
      // A session its host judges, the host linked (host-run-read.ts): the Mac's detail when it
      // answers in time, else the host's own word, as its listener link told it.
      const read = await (await import('./host-run-read.js')).hostRunRead(sessionId, 'detail')
      if (read?.from === 'mac') {
        res.status(200).json(read.result)
        return
      }
      if (read?.from === 'mac-refused' && read.failure.kind === 'error') {
        // The primary RAN the lookup and refused (404 etc): verbatim truth.
        sendError(res, read.failure.status, read.failure.code, read.failure.message)
        return
      }
      if (read?.from === 'host') {
        const detail = (await import('../../core/session-channel/companion-host-ops.js')).listenedDetail(read.t)
        res.status(200).json({ ...detail, session: { ...detail.session as Record<string, unknown>, ...await noteHere(sessionId) } })
        return
      }
      // While this companion leads the session's host the Mac is away: the
      // host's answer at once, not after the relay's 10s.
      if (await (await import('./session-stop-v1.js')).leadHostOf(sessionId)) {
        const degraded = await degradedSessionDetail(sessionId)
        if (degraded) {
          res.status(200).json(degraded)
          return
        }
      }
      const { callPrimaryControl } = await import('./v1-control-relay.js')
      // 10s, not the 30s relay default: the phone polls this on a 12s cadence
      // and abandons requests at 30s — a stuck primary link must degrade well
      // inside both budgets.
      const reply = await callPrimaryControl('detail', sessionId, undefined, 10_000)
      if (reply.ok) {
        res.status(200).json(reply.result)
        return
      }
      if (reply.failure.kind === 'error') {
        // The primary RAN the lookup and refused (404 etc) — verbatim truth.
        sendError(res, reply.failure.status, reply.failure.code, reply.failure.message)
        return
      }
      // bridge_offline / needs_upgrade: the primary can't answer. Serve the
      // degraded read-only detail instead of painting the session unreachable.
      const degraded = await degradedSessionDetail(sessionId)
      if (degraded) {
        res.status(200).json(degraded)
        return
      }
      sendError(res, 503, 'bridge_offline', reply.failure.message)
      return
    }
    const { getSessionDetail } = await import('../../core/sessions/session-lifecycle.js')
    await runLocal(res, next, 200, async () => namedHere(await getSessionDetail(sessionId)))
  } catch (err) {
    next(err)
  }
})

// PATCH /api/v1/sessions/:id { title? | archived? | mode? | human_note? | output_mode? | thread_anchors? | thread_meta? } → { session }
sessionLifecycleV1Router.patch('/sessions/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const body = (req.body ?? {}) as Record<string, unknown>
    // A session sets a mode at most as loose as its own (delegated-mode.ts), before any relay.
    const { modeChangeRefusal } = await import('../../core/sessions/delegated-mode.js')
    const refused = await modeChangeRefusal(callerSidOrOutside(req), body.mode, { unproven: callerUnprovenOf(req) })
    if (refused) { sendError(res, 403, 'mode_above_caller', refused); return }
    const patch = {
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.archived !== undefined ? { archived: body.archived } : {}),
      ...(body.mode !== undefined ? { mode: body.mode } : {}),
      ...(body.human_note !== undefined ? { human_note: body.human_note } : {}),
      ...(body.output_mode !== undefined ? { output_mode: body.output_mode } : {}),
      // Thread navigation metadata, same core as PATCH /api/sessions/:id (the
      // web route passes the body through), so both routes validate alike.
      ...(body.thread_anchors !== undefined ? { thread_anchors: body.thread_anchors } : {}),
      ...(body.thread_meta !== undefined ? { thread_meta: body.thread_meta } : {}),
    }
    // The note's version goes to whoever writes it now. A patch kept for the Mac carries it beside the
    // patch (control-queue.ts): an older Mac refuses a kept patch with a field it does not know.
    const versioned = body.expectedHash !== undefined && body.human_note !== undefined ? { ...patch, expectedHash: body.expectedHash } : patch
    // The core tolerates an empty patch; the route requires at least one field
    // so a client bug (empty body) fails loudly instead of no-opping.
    if (Object.keys(patch).length === 0) {
      sendError(res, 400, 'bad_request', 'At least one of title, archived, mode, human_note, output_mode, thread_anchors, thread_meta is required')
      return
    }
    if (await relaysToPrimary(sessionId)) {
      // A note the Mac would refuse is refused here at once: kept for it, the refusal would come after a 200.
      if (body.human_note !== undefined) {
        const { assertSessionNote } = await import('../../core/sessions/session-lifecycle.js')
        try { assertSessionNote(body.human_note) } catch (err) { await sendLocalError(res, next, err); return }
      }
      // Metadata-only patches (title/archived/human_note/output_mode/thread_anchors/
      // thread_meta; meta is an upsert, so a late replay is safe) FAST-ACCEPT when the
      // bridge is down: persist the intent in the durable control queue and
      // answer 200 with the optimistic row — mirroring the durable
      // session.message relay. `mode` is EXCLUDED: it reconfigures the live
      // CLI (changeSessionMode), so only the primary can truthfully accept it.
      const metadataOnly = body.mode === undefined
      if (!metadataOnly) {
        // A session its host judges, the Mac away: its host takes the mode over its listener link,
        // after the caller's ceiling above (companion-host-ops.ts patchModeViaHost).
        const viaHost = await (await import('../../core/session-channel/companion-host-ops.js')).patchModeViaHost(sessionId, body.mode, patch, body.expectedHash)
        if (viaHost) { res.status(viaHost.status).json(viaHost.body); return }
        // While this companion leads the session's host, that host takes the
        // mode (it is the one that can truthfully accept it); the rest of the
        // patch is metadata and goes the metadata way below.
        const lead = await (await import('./session-stop-v1.js')).leadHostOf(sessionId)
        if (!lead) {
          await relayControlAction(res, 'patch', sessionId, versioned, 200)
          return
        }
        const applied = await lead.control.mode(lead.target, body.mode)
        if (!applied.ok) {
          res.status(applied.answer.status).json(applied.answer.body)
          return
        }
        const taken = await (await import('../../core/session-channel/companion-host-ops.js')).modeTakenAnswer(sessionId, lead.target.row, applied.mode, patch, 'viaCompanion', body.expectedHash)
        res.status(taken.status).json(taken.body)
        return
      }
      const queue = await import('../../core/control-queue.js')
      /** Kept for the Mac: the optimistic row in the frozen { session } shape (additive `queued`). */
      const kept = async (): Promise<boolean> => {
        if (!(await queue.keepSessionPatch(sessionId, patch, body.expectedHash))) return false
        res.status(200).json({ session: { ...(await projectedSessionRecord(sessionId)), ...patch }, queued: true })
        return true
      }
      // Behind a patch of this session still held for the Mac: kept after it, never relayed past
      // it (the Mac takes a session's patches by arrival, so the older one would win).
      if (await queue.sessionPatchHeld(sessionId)) {
        if (await kept()) return
        sendError(res, 503, 'bridge_offline', 'Not saved yet: an earlier change to this session is still on its way to your Mac. Try again in a moment.')
        return
      }
      const { callPrimaryControl } = await import('./v1-control-relay.js')
      const reply = await callPrimaryControl('patch', sessionId, versioned, 20_000)
      if (reply.ok) {
        res.status(200).json(reply.result)
        return
      }
      if (reply.failure.kind === 'bridge_offline' || reply.failure.kind === 'needs_upgrade') {
        if (await kept()) return
        // Queue write failed — the honest transport error is all that's left.
        sendError(res, 503, 'bridge_offline', reply.failure.message)
        return
      }
      // Domain error: the primary RAN the patch and refused — verbatim passthrough.
      sendError(res, reply.failure.status, reply.failure.code, reply.failure.message,
        versioned !== patch && reply.failure.status === 409 && reply.failure.code === 'conflict' ? await noteOnMac(sessionId) : undefined)
      return
    }
    const { patchSession } = await import('../../core/sessions/session-lifecycle.js')
    await runLocal(res, next, 200, async () => namedHere({ session: await patchSession(sessionId, versioned) }))
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/sessions/:id/thread-ai-calls → { calls: { <headId>: n } }. TEST-ONLY:
// exists only while WALNUT_THREAD_AI_STUB is set (browser specs assert the
// "at most two model calls per question" budget); 404 on every real install.
sessionLifecycleV1Router.get('/sessions/:id/thread-ai-calls', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { THREAD_AI_STUB_ENV, threadAiCallCounts } = await import('../../core/sessions/thread-ai-stub.js')
    if (!process.env[THREAD_AI_STUB_ENV]) { next(); return }
    const sessionId = validSid(req, res)
    if (!sessionId) return
    res.json({ calls: threadAiCallCounts(sessionId) })
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/sessions/:id/terminate { force? } — kill the CLI process.
// 409 { error:{code:'cron_owner'} } when the session owns armed crons and
// force is not set (see terminateSession for why that kill is a footgun).
// 503 { error:{code:'stop_pending'} } when the host has not confirmed the stop.
// 409 { error:{code:'stop_refused'} } when the host refused it: nothing was stopped.
sessionLifecycleV1Router.post('/sessions/:id/terminate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const force = (req.body ?? {}).force === true
    if (await refuseSessionControl(req, res, sessionId, 'stop')) return
    if (await relaysToPrimary(sessionId)) {
      const { cloudTerminate } = await import('./session-stop-v1.js')
      await cloudTerminate(res, sessionId, force, routeStopper(req) === 'person')
      return
    }
    const { terminateSession } = await import('../../core/sessions/session-lifecycle.js')
    const { sendStopNotDone } = await import('./session-stop-v1.js')
    try {
      const { stopperOf } = await import('../../core/sessions/host-lost.js')
      const result = await terminateSession(sessionId, { force, by: callerSidHeader(req) ? await stopperOf(callerSidHeader(req)) : await changedBy(req), why: 'asked' })
      if (await sendStopNotDone(res, sessionId, result)) return
      res.status(200).json(result)
    } catch (err) {
      await sendLocalError(res, next, err)
    }
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/sessions/:id/restart — respawn a fresh CLI so the session
// re-initializes (wakes an idle-reaped/dead session — the documented v1 gap).
sessionLifecycleV1Router.post('/sessions/:id/restart', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await refuseSessionControl(req, res, sessionId, 'restart')) return
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'restart', sessionId, undefined, 200)
      return
    }
    const { restartSession } = await import('../../core/sessions/session-lifecycle.js')
    await runLocal(res, next, 200, () => restartSession(sessionId))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/sessions/:id/retry — retry a failed/stopped session.
sessionLifecycleV1Router.post('/sessions/:id/retry', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'retry', sessionId, { person: routeIsPerson(req) }, 200)
      return
    }
    const { retrySession } = await import('../../core/sessions/session-lifecycle.js')
    await runLocal(res, next, 200, () => retrySession(sessionId, { person: routeIsPerson(req) }))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/sessions/:id/recheck — re-check the session against its host and
// reconcile the record from the daemon's snapshot. Read-only for the session
// itself: no message, no spawn, no --resume.
sessionLifecycleV1Router.post('/sessions/:id/recheck', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'recheck', sessionId, undefined, 200)
      return
    }
    const { recheckSession } = await import('../../core/sessions/session-lifecycle.js')
    await runLocal(res, next, 200, () => recheckSession(sessionId))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/sessions/:id/interrupt — stop the running turn, nothing else (the phone's
// Stop). The process stays alive; messages queued before it are not sent by it.
sessionLifecycleV1Router.post('/sessions/:id/interrupt', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Read before anything is waited for: a stand-in's mark ends with its connection.
    const stopper = routeStopper(req)
    const asked = standInWire()
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await refuseSessionControl(req, res, sessionId, 'stop')) return
    if (await relaysToPrimary(sessionId)) {
      // A session its host judges, the Mac away: the host stops its own turn (companion-host-ops.ts).
      const ops = await import('../../core/session-channel/companion-host-ops.js')
      const route = await ops.hostRoute(sessionId)
      if (route.kind === 'refuse') { sendError(res, route.status, route.code, route.message); return }
      if (route.kind === 'operated') {
        const a = await ops.interruptViaHost(route.t, stopper)
        res.status(a.status).json(a.body)
        return
      }
      // While this companion leads the session's host, that host ends the turn; one too old for it: the Mac, as before.
      const lead = await (await import('./session-stop-v1.js')).leadHostOf(sessionId)
      if (lead?.control.takesActs(lead.target)) {
        // That host keeps only "he stopped it", for the Mac to record: true for his own Stop alone.
        const a = await lead.control.interrupt(lead.target, stopper === 'person', req.headers['x-walnut-op-id'])
        if (a.status === 503 && (a.body.error as { code?: unknown } | undefined)?.code === 'stop_pending') {
          await (await import('./session-stop-v1.js')).sendInterruptPending(res, sessionId)
          return
        }
        res.status(a.status).json(a.body)
        return
      }
      if (await (await import('./session-stop-v1.js')).refuseOnlyMacStops(res, sessionId)) return
      await relayControlAction(res, 'interrupt', sessionId, { person: keepsStopped(stopper), ...asked }, 200)
      return
    }
    const { interruptSession } = await import('../../core/sessions/session-lifecycle.js')
    await runLocal(res, next, 200, () => interruptSession(sessionId, 'mobile', stopper))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/sessions/:id/permission { requestId, allow, message?, answers?, images? }
// Answer a live CLI tool-permission prompt from the phone. `images` (inline, as the phone sends
// a chat picture) ride the answers' tool result (core/answer-pictures.ts withAnswerPictures).
sessionLifecycleV1Router.post('/sessions/:id/permission', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Whose answer it is, judged here, where the caller is seen, before anything is waited for: only the user's own is kept as his words.
    const byPerson = isPersonWriting(req)
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const body = (req.body ?? {}) as Record<string, unknown>
    if (await relaysToPrimary(sessionId)) {
      // A session its host judges, the Mac away: the host proves the prompt is pending, then answers it.
      const ops = await import('../../core/session-channel/companion-host-ops.js')
      const route = await ops.hostRoute(sessionId)
      if (route.kind === 'refuse') { sendError(res, route.status, route.code, route.message); return }
      if (route.kind === 'operated') {
        const a = await ops.permissionViaHost(route.t, body)
        res.status(a.status).json(a.body)
        return
      }
      // While this companion leads the session's host, that host answers the prompt.
      const lead = await (await import('./session-stop-v1.js')).leadHostOf(sessionId)
      if (lead) {
        // The lead host cannot read this box's uploads either: its pictures go inline.
        const { images: _images, imageRefs: _imageRefs, ...words } = body
        const a = await lead.control.permission(lead.target, { ...words, ...(await relayedPictures(body)) })
        res.status(a.status).json(a.body)
        return
      }
      await relayControlAction(res, 'permission', sessionId, {
        requestId: body.requestId,
        allow: body.allow,
        ...(body.message !== undefined ? { message: body.message } : {}),
        ...(body.optionId !== undefined ? { optionId: body.optionId } : {}),
        ...(body.answers !== undefined ? { answers: body.answers } : {}),
        person: byPerson,
        ...(await relayedPictures(body)),
      }, 200)
      return
    }
    const { respondSessionPermission } = await import('../../core/sessions/session-lifecycle.js')
    await runLocal(res, next, 200, () => respondSessionPermission(
      sessionId, body.requestId, body.allow, body.message, body.optionId, body.answers,
      { images: body.images, imageRefs: body.imageRefs, person: byPerson },
    ))
  } catch (err) {
    // A picture that cannot go (answer-pictures.ts): the prompt stays open, the reason is said.
    if (isImageAttachError(err) && !res.headersSent) {
      sendError(res, err.status, err.code, err.message)
      return
    }
    next(err)
  }
})

// POST /api/v1/sessions/:id/execute-continue — resume a completed plan
// session with bypass permissions ("Continue" on a finished plan).
sessionLifecycleV1Router.post('/sessions/:id/execute-continue', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'execute-continue', sessionId, { recentSource: routeSource('mobile', req) }, 200)
      return
    }
    const { executeContinueSession } = await import('../../core/sessions/session-lifecycle.js')
    await runLocal(res, next, 200, () => executeContinueSession(sessionId, routeSource('web-api', req)))
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/sessions/:id/changes?base=&scope=&light=1&refresh=1
// The files a session changed (Changed-tab data). `light=1` strips
// before/after content — names/roots only, sized for a phone list.
sessionLifecycleV1Router.get('/sessions/:id/changes', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const input = {
      base: typeof req.query.base === 'string' ? req.query.base : undefined,
      scope: typeof req.query.scope === 'string' ? req.query.scope : undefined,
      ref: typeof req.query.ref === 'string' ? req.query.ref : undefined,
      commit: typeof req.query.commit === 'string' ? req.query.commit : undefined,
      light: req.query.light === '1' || req.query.light === 'true',
      refresh: req.query.refresh === '1' || req.query.refresh === 'true',
    }
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'changes', sessionId, input, 200)
      return
    }
    const { getSessionChanges } = await import('../../core/sessions/session-lifecycle.js')
    await runLocal(res, next, 200, () => boundSessionRead(sessionId, () => getSessionChanges(sessionId, input)))
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/sessions/:id/changes/file?path=<abs>[&base=uncommitted|remote|previous|branch|commit&ref=&commit=&repo=]
// One changed file with its full before/after: the pair of a light list. A git
// base reads that file of the git comparison (`repo` = the list's group root
// for it); no base reads the session's own edits.
sessionLifecycleV1Router.get('/sessions/:id/changes/file', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    const filePath = typeof req.query.path === 'string' ? req.query.path : ''
    if (!filePath) {
      sendError(res, 400, 'bad_request', 'path is required')
      return
    }
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    const input = {
      path: filePath,
      base: str(req.query.base),
      ref: str(req.query.ref),
      commit: str(req.query.commit),
      repo: str(req.query.repo),
    }
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'changes.file', sessionId, input, 200)
      return
    }
    const { getSessionFileChange, gitFileCompare } = await import('../../core/sessions/session-lifecycle.js')
    const gitCompare = gitFileCompare(input)
    await runLocal(res, next, 200, () => boundSessionRead(sessionId, () => getSessionFileChange(sessionId, filePath, gitCompare)))
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/sessions/:id/changes/refs — the branches and newest 100 commits
// of the session's main repo, for the Changed page's compare picker.
sessionLifecycleV1Router.get('/sessions/:id/changes/refs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'changes.refs', sessionId, undefined, 200)
      return
    }
    const { getSessionGitRefs } = await import('../../core/sessions/session-lifecycle.js')
    await runLocal(res, next, 200, () => boundSessionRead(sessionId, () => getSessionGitRefs(sessionId)))
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/sessions/:id/history?tail=N — full rich-block history (tool
// detail/results, subagent lanes, fork-ancestor prefix). Snapshot API: no
// delta cursors — live rendering rides the SSE stream. The frozen
// `transcript` endpoint (slim 100-row tail) is untouched.
const HISTORY_TAIL_MAX = 2000
sessionLifecycleV1Router.get('/sessions/:id/history', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = validSid(req, res)
    if (!sessionId) return
    let tail: number | undefined
    if (typeof req.query.tail === 'string' && req.query.tail !== '') {
      const n = Number(req.query.tail)
      if (!Number.isInteger(n) || n < 1) {
        sendError(res, 400, 'bad_request', 'tail must be a positive integer')
        return
      }
      tail = Math.min(n, HISTORY_TAIL_MAX)
    }
    if (await relaysToPrimary(sessionId)) {
      await relayControlAction(res, 'history', sessionId, tail !== undefined ? { tail } : undefined, 200)
      return
    }
    const { readSessionRichHistory } = await import('../../core/sessions/session-lifecycle.js')
    await runLocal(res, next, 200, () => boundSessionRead(sessionId, () => readSessionRichHistory(sessionId, tail)))
  } catch (err) {
    next(err)
  }
})

// Router-level error funnel — keeps unexpected failures in the frozen shape.
sessionLifecycleV1Router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  // A host replica's refusal of a store it only holds a copy of, or a host link that
  // failed: the app's error handler answers it 503 (needs_leader with its why, or
  // host_reconnecting), never a 500 card (middleware/link-failure-answer.ts).
  if (handsToAppErrorHandler(err) && !res.headersSent) { _next(err); return }
  logRouteError(err, 'api-v1 session lifecycle error', res)
  if (res.headersSent) {
    res.end()
    return
  }
  sendError(res, 500, 'internal', 'Internal server error')
})
