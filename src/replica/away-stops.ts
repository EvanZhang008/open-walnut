/**
 * A stop and an interrupt of a session that runs on this host, while the primary is away: the routes
 * POST /sessions/:id/terminate and /interrupt (and their v1 twins, which task_stop calls) of a host's own
 * server. The process is this machine's, so this machine ends it, whoever leads:
 *
 *   a session the primary judges  through this host's process manager (`follower.control`,
 *                                 'follower-control-v1'), by the same stop the companion sends it for the
 *                                 phone (`leader.control`): noted under the stop's own id, with who asked,
 *                                 and the primary records that same stop when it takes the journal
 *   a session this host judges    this server's own stop of it (session-lifecycle.ts), as the primary or the
 *                                 companion hands it over; the primary reads it from the host's row. Once by the
 *                                 call's id, as the process manager's is: the same call again gets the first answer
 *   any other session             needs the primary, as before
 *
 * Who may stop whose session is the primary's rule, read by the same function (session-control-guard.ts):
 * nobody gains a stop by asking here.
 */
import type { Request } from 'express'
import type { ReplicaWrite } from './dispatch.js'
import type { SessionRecord } from '../core/types.js'
import { sendOnce } from '../core/sessions/send-once.js'
import { needsLeaderAnswer, refusalAnswer, type PortAnswer } from './write-port.js'
import { controlRefusal, actIdOf, interruptAnswer, stopAnswer, stopRefusal, type HostControlAnswer } from '../core/leader/host-control-answers.js'

/** This host's process manager ends a session, or its turn, for its own server. */
export const FOLLOWER_CONTROL_CAP = 'follower-control-v1'
/** The process is asked to end, then told to: longer than a journal write. */
const CONTROL_TIMEOUT_MS = 25_000
const NEEDS_MAC = 'This session runs through your Mac; stopping it needs your Mac.'

export interface AwayStopsDeps {
  /** What the process manager said it can do; null or absent: not known. */
  capabilities(): readonly string[] | null | undefined
  /** Whether the session runs on this host. */
  sessionHere(sid: string): Promise<boolean>
  /** Whether this server runs and judges it (session-row-owner.ts rowOwnedHere). */
  judgedHere(sid: string): Promise<boolean>
  /** The newest stop on the row of a session it judges. */
  lastStop(sid: string): Promise<Pick<NonNullable<SessionRecord['stopRequest']>, 'id' | 'requestedAt' | 'state'> | undefined>
  /** Reads the sessions here once more: a read right after the act says what it left. */
  lookAgain(): Promise<unknown>
  /** This host's name, for a sentence. */
  hostName: string
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
}

const said = (a: HostControlAnswer): PortAnswer => ({ answered: false, ...a, body: a.status === 200 ? { ...a.body, offline: true } : a.body })

/**
 * This server's own control of a session it judges, once by `id` (the call's, actIdOf): a call that comes again after
 * the session was started again ends nothing. Only what was done is kept: a refusal is asked again.
 */
const ownControl = (deps: Pick<AwayStopsDeps, 'lookAgain'>, id: string, run: () => Promise<HostControlAnswer>): Promise<PortAnswer> =>
  sendOnce(`away-stop\n${id}`, () => controlNow(deps, run), { keep: (a) => 'status' in a && a.status === 200 })

/** Its refusals are in the v1 shape (session-lifecycle-v1.ts sendLocalError). */
async function controlNow(deps: Pick<AwayStopsDeps, 'lookAgain'>, run: () => Promise<HostControlAnswer>): Promise<PortAnswer> {
  const [{ SessionControlError }, { v1ErrorCode }] = await Promise.all([import('../core/sessions/session-controls.js'), import('../web/routes/v1-control-relay.js')])
  try {
    const answer = await run()
    await deps.lookAgain()
    return said(answer)
  } catch (err) {
    if (!(err instanceof SessionControlError)) throw err
    return said({ status: err.statusCode, body: { error: { code: typeof err.extra?.code === 'string' ? err.extra.code : v1ErrorCode(err.statusCode), message: err.message } } })
  }
}

export function awayStops(deps: AwayStopsDeps) {
  /** The refusal every caller meets before anything is asked, or null. */
  async function refused(req: Request, sid: string): Promise<PortAnswer | null> {
    if (!(await deps.sessionHere(sid))) return needsLeaderAnswer('session_on_mac', NEEDS_MAC)
    const { callerSidHeader } = await import('../web/routes/changed-by.js')
    const { sessionControlCheck } = await import('../core/sessions/session-control-guard.js')
    const { refusal, actor } = await sessionControlCheck(callerSidHeader(req), sid, 'stop')
    if (refusal) return refusalAnswer(refusal.code, refusal.message)
    if (actor) deps.log('info', 'replica: a session stop asked by another session while the Mac is away', { sessionId: sid, ...actor })
    return null
  }

  /** `follower.control`: the reply, or the answer that ends the request. */
  async function ask(w: ReplicaWrite, sid: string, params: Record<string, unknown>): Promise<{ reply: Record<string, unknown> } | { refusal: HostControlAnswer } | PortAnswer> {
    if (deps.capabilities()?.includes(FOLLOWER_CONTROL_CAP) !== true) return needsLeaderAnswer('session_writes_need_mac', NEEDS_MAC)
    const r = await w.call('follower.control', { sid, ...params }, { timeoutMs: CONTROL_TIMEOUT_MS })
    if (r.kind === 'answered') return { answered: true }
    // A stop that failed while it ran carries no kind of its own: its words say so (stopRefusal).
    if (r.kind === 'refused') return { refusal: controlRefusal(r.code, r.message) }
    await deps.lookAgain()
    return { reply: r.reply }
  }

  async function terminate(req: Request, w: ReplicaWrite, sid: string, force: boolean): Promise<PortAnswer> {
    const no = await refused(req, sid)
    if (no) return no
    const by = await (await import('../web/routes/changed-by.js')).stopAskerOf(req)
    // The same call asked again (a lost answer, a retry of the dispatcher's) is the same stop.
    const id = actIdOf(w.opId, 'stop', sid)
    const started = Date.now()
    if (await deps.judgedHere(sid)) {
      return ownControl(deps, id, async () => {
        // Done before this server last started: the row names it.
        const last = await deps.lastStop(sid)
        if (last?.id === id && last.state === 'confirmed') return stopAnswer({ sid, hostName: deps.hostName, request: last, tookMs: Date.now() - started }, { stopped: true })
        const { terminateSession } = await import('../core/sessions/session-lifecycle.js')
        const result = await terminateSession(sid, { force, by, why: 'asked', pressId: id })
        const { refusedStop } = await import('../core/sessions/stop-refusals.js')
        const why = refusedStop(result)
        if (why) return { status: 409, body: { error: { code: 'stop_refused', message: why } } }
        if (result.status === 'pending') return controlRefusal('not_confirmed', `Stop request saved, but ${deps.hostName} has not confirmed it yet. The session may still be running. Retry to check.`)
        return { status: 200, body: { ...result } }
      })
    }
    const request = { id, requestedAt: new Date(started).toISOString(), by }
    const r = await ask(w, sid, { action: 'stop', stopRequestId: request.id, requestedAt: request.requestedAt, by: request.by, ...(force ? { force: true } : {}) })
    if ('answered' in r) return r
    if ('refusal' in r) return said(stopRefusal(r.refusal))
    deps.log('info', 'replica: a session on this host was stopped while the Mac is away', { sessionId: sid, by, stopRequestId: request.id, opId: w.opId })
    return said(stopAnswer({ sid, hostName: deps.hostName, request, tookMs: Date.now() - started }, r.reply))
  }

  async function interrupt(req: Request, w: ReplicaWrite, sid: string): Promise<PortAnswer> {
    const { routeStopper } = await import('../core/sessions/send-sent-by.js')
    const stopper = routeStopper(req)
    const no = await refused(req, sid)
    if (no) return no
    const actId = actIdOf(w.opId, 'interrupt', sid)
    if (await deps.judgedHere(sid)) {
      return ownControl(deps, actId, async () => {
        const { interruptSession } = await import('../core/sessions/session-lifecycle.js')
        return { status: 200, body: { ...await interruptSession(sid, 'mobile', stopper) } }
      })
    }
    const person = stopper === 'person'
    const r = await ask(w, sid, { action: 'interrupt', actId, requestedAt: new Date().toISOString(), ...(person ? { person: true } : {}) })
    if ('answered' in r) return r
    if ('refusal' in r) return said(r.refusal)
    deps.log('info', 'replica: a turn on this host was ended while the Mac is away', { sessionId: sid, person, opId: w.opId })
    return said(interruptAnswer({ sid, hostName: deps.hostName, person }, r.reply))
  }

  return { terminate, interrupt }
}

export type AwayStops = ReturnType<typeof awayStops>
