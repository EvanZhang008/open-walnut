/**
 * The session controls a leader hands whole to the host that runs and judges the session
 * (docs/plan/one-service-every-host.md, phase 2): what the control writes of the session is the
 * host's (its process, its mode, its stop), so the host carries it out on its own row and its own
 * live session, and the leader keeps only its own part (a person's fields, the task's slots).
 * Each goes as one `lifecycle` call (session-channel/host-calls.ts) answered by the same function
 * of session-lifecycle.ts on the host.
 *
 *   stop   terminateSession on the host: its stop coordinator, its cron check, its ACP stop
 *   mode   changeSessionModeOf on the host: its row's mode and the live apply; the task's
 *          plan and exec slots follow here, on the leader (host-judged-mode.ts: the changes of
 *          one session go one at a time, each within its own time)
 *   checks readSessionSupervision, lineAlreadyRan, cancelPendingStart (host-lifecycle.ts): what the
 *          host's own daemon says of its own session, asked by the host (session-command-gate.ts)
 *   rewind rewindSessionInPlace on the host (session-rewind.ts): its files, its CLI's stop and
 *          return, the cut on its row; his words in the task and this server's history follow here
 *   pick   changeSessionModel, changeSessionEffort on the host (session-controls.ts): the model or
 *          effort on its row, the live apply, an agent pick's one-turn mark; the pick remembered
 *          for the next Ask Walnut follows here
 *   bind   bindSession on the host (session-binding.ts): the lane, the task and the project on
 *          its row and its live session; this server's copy is written first, as the host's
 *          writer, and taken back when the host did not confirm
 *
 * A stop, a mode change, a pick or a rewind of a session whose hand-over to its host has not ended
 * (a start or a resume on its way there, or one being taken back) waits here for its end first
 * (waitOutHandOver below): until the host answered it holds no session of it to act on, and until a
 * take-back wrote this server's row back that row takes no write of the session's own fields.
 */
import type { InPlaceRewindCut, SessionEffort, SessionRecord } from '../types.js'
import type { EffortChangeResult, ModelChangeResult } from './session-controls.js'
import type { ModelChoice } from './model-restore.js'
import type { RewindResult } from './session-rewind.js'
import type { TerminateResult } from './session-lifecycle.js'
import type { StoppedBy } from './person-stop.js'
import type { EndCause } from './end-cause.js'
import type { HOST_CALL_ALLOWLIST } from '../session-channel/host-calls.js'
import { hostTakesChecks } from './session-command-gate.js'
import { log } from '../../logging/index.js'
import { setAwakeTimeout, type AwakeTimer } from '../../lib/awake-deadline.js'

export type HostLifecycleMember = (typeof HOST_CALL_ALLOWLIST)['lifecycle'][number]

/** The members a host answers only once it names SESSION_HOST_CHECKS_CAP (switch.ts). */
const CHECKS: ReadonlySet<HostLifecycleMember> = new Set(['readSessionSupervision', 'lineAlreadyRan', 'cancelPendingStart'])

/** The host that runs the session is on a Walnut from before the check: it is not asked. */
export class HostNeedsUpdateError extends Error {
  readonly code = 'host_needs_update'
  constructor(readonly host: string, readonly member: string) {
    super(`the service on ${host} that runs this session needs a Walnut update before it can answer ${member}; it updates with its next deploy`)
    this.name = 'HostNeedsUpdateError'
  }
}

async function proxyOf(sessionId: string) {
  const { hostJudgedSession } = await import('../../providers/host-judged-runner.js')
  const p = hostJudgedSession(sessionId)
  if (!p) throw new Error(`session ${sessionId} is not run by a host`)
  return p
}

/**
 * One `lifecycle` member (host-calls.ts) carried out by the host that runs `sessionId`: its answer, or a
 * throw. `timeoutMs`: how long the link waits for the answer (its own default otherwise).
 */
export async function onJudgingHost(sessionId: string, member: HostLifecycleMember, args: unknown[] = [], opts: { timeoutMs?: number } = {}): Promise<unknown> {
  const p = await proxyOf(sessionId)
  if (CHECKS.has(member) && !hostTakesChecks(p.host)) throw new HostNeedsUpdateError(p.host, member)
  // No deadline named: the proxy's own default (the call keeps its three-argument shape).
  return opts.timeoutMs === undefined ? p.call(member, args, 'lifecycle') : p.call(member, args, 'lifecycle', opts.timeoutMs)
}

/**
 * How long a step on a host-run session waits here for a hand-over of that session that has not
 * ended (providers/host-handover.ts: a start or a resume on its way to the host, or one being taken
 * back) before its host is asked. Until the host answered the hand-over it holds no session of it,
 * and refused the step as "not its own session" (2026-12-25: a mode picked in a host-run session's
 * first moments). The wait is this server's, so a host of any version is asked only once it can
 * answer. Each limit is under the wait of whoever asks, so the asker hears the host's word and
 * never its own timeout:
 *   mode    10 s at most, out of the 12 s a mode change has all told (host-judged-mode.ts
 *           MODE_CHANGE_WAIT_MS), which are under the 15 the page waits (web/src/api/client.ts)
 *   rewind  10 s on top of the link's 180 (REWIND_ON_HOST_TIMEOUT_MS), under the page's 200
 *   pick    a third of the wait the pick is given, 10 s at most: 10 of the link's 60 s
 *           (PICK_ON_HOST_TIMEOUT_MS), 5 of the 15 a pick that came through the companion has
 *           (PICK_VIA_COMPANION_WAIT_MS); the link then waits for what is left of that wait
 *   stop    4 s (STOP_HAND_OVER_WAIT_MS): the page waits the same 15 s, and the host's own stop
 *           can take 10 (session-stop.ts), so the two stay under it
 * Past the limit the host is asked all the same: one that still holds no session of it changed
 * nothing and is said so (hostNotReady).
 */
export const HAND_OVER_WAIT_MS = 10_000
export const STOP_HAND_OVER_WAIT_MS = 4_000

/**
 * Wait out a hand-over of `sessionId` that has not ended, `waitMs` at most (HAND_OVER_WAIT_MS).
 * Answers how long it waited and whether a host still runs the session after it: a hand-over its
 * host refused is taken back (host-handover.ts takeStartBack), and the session is this server's
 * again, its row included, by the time the wait ends.
 */
export async function waitOutHandOver(sessionId: string, member: HostLifecycleMember, waitMs: number): Promise<{ waitedMs: number; hosts: boolean }> {
  const { handOverEnded, handOverUnsettled } = await import('../../providers/host-handover.js')
  const { hostJudgedSession } = await import('../../providers/host-judged-runner.js')
  if (!handOverUnsettled(sessionId)) return { waitedMs: 0, hosts: !!hostJudgedSession(sessionId) }
  const from = Date.now()
  const ended = await handOverEnded(sessionId, waitMs)
  const waitedMs = Date.now() - from
  const hosts = !!hostJudgedSession(sessionId)
  log.session.info(!ended ? 'host-run session: a step waited for its hand-over, which is still unanswered; its host is asked all the same'
    : hosts ? 'host-run session: a step waited for its hand-over to be answered, and goes to its host now'
      : 'host-run session: a step waited for its hand-over, which was taken back; the session is this server\'s again', { sessionId, member, waitedMs })
  return { waitedMs, hosts }
}

/**
 * What a step answers when its host said it does not hold the session (host-api.ts hostHoldsNoneErr):
 * the session is still on its way there past the wait above, or the host's session side is not up
 * for a few seconds (a start or stop of its service). Nothing changed.
 */
const HOST_NOT_READY = 'The host that runs this session is not ready to take the change yet, so nothing was changed. Pick again in a moment.'

/** `err` as the refusal of a host that holds no session of it (HOST_NOT_READY), or null for any other failure. */
export async function hostNotReady(err: unknown, words = HOST_NOT_READY): Promise<Error | null> {
  if (!(await import('../session-channel/host-api.js')).hostHoldsNoneErr(err)) return null
  const { SessionControlError } = await import('./session-controls.js')
  return new SessionControlError(words, 409, { code: 'host_not_ready' })
}

/** A stop whose host holds no session of it (hostNotReady). */
const STOP_NOT_READY = 'The host that runs this session is not ready to stop it yet, so nothing was stopped. Try again in a moment.'

/**
 * A stop of a host-run session: its host's answer. A stop the host answered as done (confirmed or
 * failed) is taken into the leader's row at once, as the host's own writer (writingAsHost): the row
 * record that says the same comes later over the channel, and until then the leader's copy still
 * read `pending`, so a send right after the stop met the stop fence (409). mergeHostFacts keeps it
 * against an older record of the same stop that still says `pending`. A hand-over taken back while
 * the stop waited for it (waitOutHandOver) left the session this server's: stopped here.
 */
export async function terminateOnHost(sessionId: string, opts: { force?: boolean } & EndCause): Promise<TerminateResult> {
  const { hosts } = await waitOutHandOver(sessionId, 'terminateSession', STOP_HAND_OVER_WAIT_MS)
  if (!hosts) return (await import('./session-lifecycle.js')).terminateSession(sessionId, opts)
  let result: TerminateResult
  try {
    result = await onJudgingHost(sessionId, 'terminateSession', [opts]) as TerminateResult
  } catch (err) {
    // The host answered before it stopped anything (hostNotReady): nothing was stopped, said in words a person reads.
    throw (await hostNotReady(err, STOP_NOT_READY)) ?? err
  }
  await takeAnsweredStop(sessionId, result)
  return result
}

/** How long a Stop of the running turn waits for its host's answer: under the phone's 20 s. */
const STOP_TURN_WAIT_MS = 12_000

/** A Stop that did not stop the turn, because the host is out of reach: said to whoever pressed it. */
export async function stopNotDone(host: string, words: string): Promise<Error> {
  const [{ SessionControlError }, { HOST_RECONNECTING }] = await Promise.all([import('./session-controls.js'), import('../hosts/remote-read-bound.js')])
  return new SessionControlError(words, 503, { code: HOST_RECONNECTING, host })
}
export const hostAwayStop = (host: string, rest = ''): string => `Walnut cannot reach ${host}, where this session runs, so the turn was not stopped. ${rest}Press Stop again when it is back.`

/**
 * A Stop of the running turn of a host-run session: done once its host took it. The button was
 * answered at once and a host that could not be reached was named only in the log
 * (found 2026-12-27), so the person believed a session stopped that ran on. Its
 * host writes who stopped it (person-stop.ts), so a Stop that did not get there holds nothing.
 */
export async function interruptOnHost(sessionId: string, source: string, stoppedBy: StoppedBy, waitMs = STOP_TURN_WAIT_MS): Promise<void> {
  const [{ interruptHostRun }, { judgingHostOf }, { requestNotSent }] = await Promise.all([
    import('../../providers/host-judged-runner.js'), import('./judge-of.js'), import('../session-channel/leader-links.js'),
  ])
  const host = judgingHostOf(sessionId) ?? 'its host'
  let timer: AwakeTimer | undefined
  const late = new Promise<never>((_, reject) => { timer = setAwakeTimeout(() => reject(new Error(`no answer in ${waitMs} ms`)), waitMs) })
  const asked = interruptHostRun(sessionId, { sessionId, stoppedBy, busSource: source })
  void asked.catch(() => {})
  try {
    await Promise.race([asked, late])
  } catch (err) {
    log.session.warn('host-run session: a Stop has no yes from its host', { sessionId, host, source, error: err instanceof Error ? err.message : String(err) })
    if (requestNotSent(err)) throw await stopNotDone(host, hostAwayStop(host))
    // A link cut under the request, or no answer in time: the host may have it.
    throw (await hostNotReady(err, STOP_NOT_READY))
      ?? await stopNotDone(host, `${host}, where this session runs, has not confirmed the Stop, so the turn may still be running. Press Stop again if it is.`)
  } finally { timer?.clear() }
}

async function takeAnsweredStop(sessionId: string, result: TerminateResult | null | undefined): Promise<void> {
  const stop = result?.stopRequest
  if (!stop || (stop.state !== 'confirmed' && stop.state !== 'failed')) return
  const { getSessionByClaudeId, updateSessionRecord } = await import('../session-tracker.js')
  const { judgedByHost, writingAsHost } = await import('./session-row-owner.js')
  const row = await getSessionByClaudeId(sessionId)
  if (!row || !judgedByHost(row)) return
  const kept = row.stopRequest
  // A later stop the channel already brought stays.
  if (kept && kept.id !== stop.id && kept.requestedAt > stop.requestedAt) return
  const stopRequest = { ...(kept?.id === stop.id ? kept : {}), ...stop } as NonNullable<SessionRecord['stopRequest']>
  await writingAsHost(() => updateSessionRecord(sessionId, { stopRequest }))
}

/** How long the link waits for a host's rewind: its file restore (30 s), its CLI's stop, two transcript reads and the respawn. */
const REWIND_ON_HOST_TIMEOUT_MS = 180_000
/** A rewind whose host holds no session of it (hostNotReady). */
const REWIND_NOT_READY = 'The host that runs this session is not ready to rewind it yet, so nothing went back. Try again in a moment.'

/** What rewindSessionInPlace answers (host-lifecycle.ts): the rewind's result and the row's cuts after it. */
interface HostRewindAnswer { result?: RewindResult; inPlaceRewinds?: InPlaceRewindCut[] }

/**
 * An in-place rewind of a host-run session, carried out by its host: the result. A host from before
 * the member cannot rewind a session it runs, and nothing else may (the cut is its row's): refused
 * as a host that needs its update, with nothing changed. The cut the host answered is taken into
 * the leader's row at once, as the host's own writer (takeAnsweredStop's reason: the row record that
 * says the same comes later over the channel, and a read between the two would be asked without it).
 */
export async function rewindInPlaceOnHost(sessionId: string, input: { messageUuid: string; restoreFiles?: boolean }): Promise<RewindResult> {
  const { SessionControlError } = await import('./session-controls.js')
  // A session still on its way to its host is rewound once the host has it (waitOutHandOver); one
  // taken back meanwhile is no longer this host's to rewind, and nothing went back.
  if (!(await waitOutHandOver(sessionId, 'rewindSessionInPlace', HAND_OVER_WAIT_MS)).hosts) throw new SessionControlError(REWIND_NOT_READY, 409, { code: 'host_not_ready' })
  let answer: HostRewindAnswer | null
  try {
    answer = await onJudgingHost(sessionId, 'rewindSessionInPlace', [input], { timeoutMs: REWIND_ON_HOST_TIMEOUT_MS }) as HostRewindAnswer | null
  } catch (err) {
    if (err instanceof SessionControlError) throw err
    // The host answered before it ran the rewind: nothing went back.
    const notReady = await hostNotReady(err, REWIND_NOT_READY)
    if (notReady) throw notReady
    const message = err instanceof Error ? err.message : String(err)
    if (/no_such_member|not_allowed/.test(message)) {
      throw new SessionControlError('The Walnut service on the host that runs this session needs an update before it can rewind it; it updates itself with its next deploy.', 409, { code: 'host_needs_update' })
    }
    // A lost answer or a failure there: either may have rewound it. Its row record says so when it did (session-tracker.ts).
    throw new SessionControlError(`The rewind did not finish on the host that runs this session (${message}). Open the session again to see whether it went back, before trying again.`, 503, { code: 'host_rewind_unconfirmed' })
  }
  if (!answer?.result || answer.result.status !== 'rewound') {
    throw new SessionControlError('The host that runs this session gave no result for the rewind. Open the session again to see whether it went back, before trying again.', 502, { code: 'host_rewind_unconfirmed' })
  }
  // The rewind is done on the host by now: a row write that failed here is not its failure (the
  // host's row record brings the same cut over the channel).
  await takeAnsweredCuts(sessionId, answer.inPlaceRewinds).catch((err) => {
    log.session.warn('rewind: the cut the host answered was not written to this server\'s row; its row record brings it', { sessionId, error: err instanceof Error ? err.message : String(err) })
  })
  return answer.result
}

/**
 * The cuts a host's rewind answered, into the leader's row: only a list longer than the one held
 * (cuts are only ever added, so a list as long is a later rewind's record, here already). Judged
 * in the write's own section (session-tracker.ts updateSessionRecordConditionally): the host's row
 * record of the same rewind may be on its way through the same lock.
 */
async function takeAnsweredCuts(sessionId: string, cuts: InPlaceRewindCut[] | undefined): Promise<void> {
  if (!Array.isArray(cuts) || cuts.length === 0) return
  const { updateSessionRecordConditionally } = await import('../session-tracker.js')
  const { judgedByHost, writingAsHost } = await import('./session-row-owner.js')
  await writingAsHost(() => updateSessionRecordConditionally(
    sessionId, { inPlaceRewinds: cuts },
    (row) => judgedByHost(row) && (row.inPlaceRewinds?.length ?? 0) < cuts.length,
    // The rewind is the host's fact, not activity seen here.
    { preserveLastActiveAt: true, judgeStub: true },
  ))
}

/**
 * How long the link waits for a host's model or effort pick. The host's own caps do not bound it
 * (its CLI is on its own machine, where cappedControlRead reads uncapped): a live pick is the
 * attach, the catalog read, the apply and the read-back, about 35 s at their own limits, and each
 * had a minute before the pick was the host's to carry out. An engine that starts a worker for the
 * pick can take longer: past this the answer is "not confirmed", never "done".
 */
const PICK_ON_HOST_TIMEOUT_MS = 60_000
/**
 * The same wait for a pick that reaches this server through the cloud companion (the phone): under
 * both deadlines the companion gives this server, a forwarded call's 20 s (web/v1-forward/policy.ts
 * FORWARD_TARGET_TIMEOUT_MS) and the relay's 30 s. Past it the phone hears "not confirmed by the
 * host", in the host's name; a wait as long as the companion's own had it say "your Mac did not
 * answer" about a Mac that was waiting for the host.
 */
export const PICK_VIA_COMPANION_WAIT_MS = 15_000
/** What a pick whose outcome its host did not confirm answers: the person reads the menu before trying again. */
const UNCONFIRMED = 'The change was not confirmed by the host that runs this session. Open its model menu again to see what it runs, before trying again.'
/** An apply that found no running CLI of the session: its host holds no live session of it (host-routes.ts), or that one has no process. */
const NO_CLI_RAN_IT = /\bno_live_session\b|\bsession not started\b/

/**
 * A model or effort pick of a host-run session, carried out by its host: the control's own result,
 * or null from a host from before the member (the caller goes on as before it: its own live apply
 * through the session's calls, and a refusal when its running CLI did not say it took the pick:
 * olderHostPickRefusal below). The pick is the host's row's (`cliModel`, `effort` and the one-turn mark
 * `modelTemporary`: host fields, session-row-owner.ts), and the host's own model restore reads the
 * mark there; its next row record brings them to this server's copy. 2026-12-23: the leader wrote
 * all three on its copy, where each write was left out as another server's (session-tracker.ts
 * ownedPartOf), so a pick made while the session was stopped was lost, and an agent's one-turn
 * switch was never moved back. A refusal there (an unknown model, an effort the model does not
 * take) comes back as it is; a host that cannot be asked says so, with nothing written here.
 */
async function pickOnHost<R>(sessionId: string, member: 'changeSessionModel' | 'changeSessionEffort', args: unknown[], waitMs = PICK_ON_HOST_TIMEOUT_MS): Promise<R | null> {
  const { SessionControlError } = await import('./session-controls.js')
  // A session still on its way to its host: the pick waits for it, out of the wait it was given
  // (HAND_OVER_WAIT_MS). Taken back meanwhile, it is not this host's to change: nothing changed.
  const { waitedMs, hosts } = await waitOutHandOver(sessionId, member, Math.min(HAND_OVER_WAIT_MS, Math.floor(waitMs / 3)))
  if (!hosts) throw new SessionControlError(HOST_NOT_READY, 409, { code: 'host_not_ready' })
  try {
    const answer = await onJudgingHost(sessionId, member, args, { timeoutMs: waitMs - waitedMs }) as R | null
    if (answer && typeof answer === 'object') return answer
  } catch (err) {
    if (err instanceof SessionControlError) throw err
    const message = err instanceof Error ? err.message : String(err)
    if (/no_such_member|not_allowed/.test(message)) return null
    // The host answered before it ran the member (HOST_NOT_READY). Nothing changed.
    const notReady = await hostNotReady(err)
    if (notReady) throw notReady
    // Its host cannot be asked now: said in the host's name, as every control of a session there says it.
    const host = await proxyOf(sessionId).then((p) => p.host, () => undefined)
    const away = await (await import('../hosts/remote-read-bound.js')).hostAwayAnswer(err, host)
    if (away) throw away
    // A lost answer or a failure there: the pick may have been kept. Its row record says so when it
    // was. The call's own words (a member name, a timeout) go to the log, not to the person.
    log.session.warn('pick: the host that runs the session did not confirm the change', { sessionId, member, host, error: message })
    throw new SessionControlError(UNCONFIRMED, 503, { code: 'host_pick_unconfirmed' })
  }
  throw new SessionControlError('The host that runs this session gave no result for the change. Open its model menu again to see what it runs, before trying again.', 502, { code: 'host_pick_unconfirmed' })
}

/** A model pick of a host-run session, on its host (pickOnHost). `choice`: who picked it, as this server judged the request. `waitMs`: how long the asker can wait (PICK_VIA_COMPANION_WAIT_MS for a pick that came through the companion). */
export function changeModelOnHost(sessionId: string, model: string, choice: ModelChoice | undefined, waitMs?: number): Promise<ModelChangeResult | null> {
  return pickOnHost<ModelChangeResult>(sessionId, 'changeSessionModel', [model, choice], waitMs)
}

/** An effort pick of a host-run session, on its host (pickOnHost). `waitMs`: as changeModelOnHost. */
export function changeEffortOnHost(sessionId: string, effort: SessionEffort, waitMs?: number): Promise<EffortChangeResult | null> {
  return pickOnHost<EffortChangeResult>(sessionId, 'changeSessionEffort', [effort], waitMs)
}

/**
 * What a pick answers when its host is from before the host kept picks (pickOnHost answered null)
 * and the live apply through this server's handle did not take it. `failure`: what that apply
 * threw, or why no handle could be asked; undefined when it answered that nothing took the pick.
 *
 *   no CLI ran it     409 host_needs_update: nothing took the pick, and that host keeps none
 *   its host is away  the host's own "reconnecting" answer: nothing was asked of it
 *   anything else     503 host_pick_unconfirmed: the session object on that host takes the value
 *                     before it asks its CLI (ClaudeCodeSession.applyModel, applyEffort) and writes
 *                     it to its row with its next turn end, so a late or lost answer may be a kept
 *                     pick. Answered as "needs an update, nothing changed", the pill went back
 *                     while the CLI ran the new model.
 */
export async function olderHostPickRefusal(failure: unknown, s: { sessionId: string; host?: string | null }): Promise<Error> {
  const { SessionControlError } = await import('./session-controls.js')
  const said = failure === undefined ? '' : failure instanceof Error ? failure.message : String(failure)
  if (failure === undefined || NO_CLI_RAN_IT.test(said)) {
    return new SessionControlError(
      'The Walnut service on the host that runs this session needs an update before it can keep this pick: no running Claude Code took it, so nothing was changed. It updates itself with its next deploy. Pick again then, or while the session runs.',
      409, { code: 'host_needs_update' },
    )
  }
  const away = await (await import('../hosts/remote-read-bound.js')).hostAwayAnswer(failure, s.host)
  if (away) return away
  if (failure instanceof SessionControlError) return failure
  log.session.warn('pick: the running CLI on a host from before it kept picks did not confirm the change', { sessionId: s.sessionId, host: s.host, error: said })
  return new SessionControlError(UNCONFIRMED, 503, { code: 'host_pick_unconfirmed' })
}
