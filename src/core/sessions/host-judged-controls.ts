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
 *          plan and exec slots follow here, on the leader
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
 * A stop, a mode change, a pick or a rewind of a session whose hand-over to its host is still
 * unanswered (a start or a resume on its way there) waits here for the hand-over first
 * (waitOutHandOver below): until then the host has no session of it to act on.
 */
import type { InPlaceRewindCut, SessionEffort, SessionMode, SessionRecord } from '../types.js'
import type { EffortChangeResult, ModelChangeResult } from './session-controls.js'
import type { ModelChoice } from './model-restore.js'
import type { RewindResult } from './session-rewind.js'
import type { TerminateResult } from './session-lifecycle.js'
import type { HOST_CALL_ALLOWLIST } from '../session-channel/host-calls.js'
import { hostTakesChecks } from './session-command-gate.js'
import { clearModeUntold, modeIsUntold } from './untold-mode.js'
import { log } from '../../logging/index.js'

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
 * How long a step on a host-run session waits here for an unanswered hand-over of that session to
 * end (providers/host-handover.ts: a start or a resume on its way to the host) before its host is
 * asked. Until the host answered the hand-over it holds no session of it, and refused the step as
 * "not its own session" (2026-12-25: a mode picked in a host-run session's first moments). The wait
 * is this server's, so a host of any version is asked only once it can answer. Each limit is under
 * the wait of whoever asks, so the asker hears the host's word and never its own timeout:
 *   mode    10 s of the 15 the page waits (web/src/api/client.ts): the host answers a mode change
 *           from its row write, without waiting for its CLI (session-lifecycle.ts changeSessionMode)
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
 * Wait out an unanswered hand-over of `sessionId`, `waitMs` at most (HAND_OVER_WAIT_MS). Answers
 * how long it waited and whether a host still runs the session after it: a hand-over its host
 * refused is taken back (host-handover.ts takeStartBack), and the session is this server's again.
 */
async function waitOutHandOver(sessionId: string, member: HostLifecycleMember, waitMs: number): Promise<{ waitedMs: number; hosts: boolean }> {
  const { handOverEnded, handOverPending } = await import('../../providers/host-handover.js')
  if (!handOverPending(sessionId)) return { waitedMs: 0, hosts: true }
  const from = Date.now()
  const ended = await handOverEnded(sessionId, waitMs)
  const waitedMs = Date.now() - from
  const { hostJudgedSession } = await import('../../providers/host-judged-runner.js')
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
async function hostNotReady(err: unknown, words = HOST_NOT_READY): Promise<Error | null> {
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
export async function terminateOnHost(sessionId: string, opts: { force?: boolean; by?: string }): Promise<TerminateResult> {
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

/** The mode changes of host-run sessions, one at a time a session (inModeOrder). */
const modeChains = new Map<string, Promise<unknown>>()

/** Run `run` after every mode change of `sessionId` before it (a failure of one never stops the next). */
function inModeOrder<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
  const next = (modeChains.get(sessionId) ?? Promise.resolve()).catch(() => {}).then(run)
  modeChains.set(sessionId, next)
  void next.catch(() => {}).finally(() => { if (modeChains.get(sessionId) === next) modeChains.delete(sessionId) })
  return next
}

/** The mode each session's host took last from this server (askHostForMode): where its task's slots stand. */
const hostTookMode = new Map<string, SessionMode>()
const HOST_TOOK_MAX = 2_000

/**
 * A mode saved on this server's row of a session before the session was its host's (untold-mode.ts
 * marks it), told to the host once it has the session (providers/host-saved-mode.ts). Only while it
 * is still the last pick: a mode changed since went to the host by itself, and took the mark with
 * it the moment it was asked (changeModeOnHost), so the saved mode is never told over a later one,
 * taken by the host or not. Null: not told.
 */
export async function tellSavedModeOnHost(existing: SessionRecord, sessionId: string, mode: SessionMode): Promise<SessionRecord | null> {
  return modeIsUntold(sessionId) ? changeModeOnHost(existing, sessionId, mode, {}) : null
}

/**
 * A mode change of a host-run session. The leader's own fields of the same patch (a title, a
 * note) are written here; the mode goes to the host, which keeps it on its row (its next row
 * record brings it back here) and applies it to its live session. Answers the leader's row with
 * the mode the host took. A host that does not hold the session yet changed nothing and is said so
 * (HOST_NOT_READY), with nothing written here.
 *
 * From the moment it is asked it is the session's last pick: a mode saved before the session was
 * its host's (untold-mode.ts) is no longer told to the host, whatever becomes of this one. Told
 * after a later pick the host refused or whose answer was lost, an older and looser saved mode
 * would be the mode the session runs in. The changes of one session go to its host one at a time,
 * in the order they were asked.
 */
export async function changeModeOnHost(existing: SessionRecord, sessionId: string, mode: SessionMode, updates: Partial<SessionRecord>): Promise<SessionRecord> {
  clearModeUntold(sessionId)
  const taken = await inModeOrder(sessionId, () => askHostForMode(existing, sessionId, mode, updates))
  if (taken) return taken
  // Its hand-over was taken back while the change waited: the session is this server's again, and
  // so is its row by now (host-handover.ts takeStartBack wakes the wait at its end), so the change
  // goes this server's own way: saved there, and told to the CLI of its next start.
  // Outside the session's order: that way may come back here for a session handed over again.
  return (await import('./session-lifecycle.js')).changeSessionMode(existing, sessionId, mode, updates)
}

/**
 * One mode change, asked of the session's host once its turn came. Null: no host runs the session
 * by then (its hand-over was taken back while this change waited, for it or behind the change
 * before it), so it is this server's to make.
 */
async function askHostForMode(existing: SessionRecord, sessionId: string, mode: SessionMode, updates: Partial<SessionRecord>): Promise<SessionRecord | null> {
  await waitOutHandOver(sessionId, 'changeSessionModeOf', HAND_OVER_WAIT_MS)
  const p = (await import('../../providers/host-judged-runner.js')).hostJudgedSession(sessionId)
  if (!p) return null
  let taken: Partial<SessionRecord> | null
  try {
    taken = await p.call('changeSessionModeOf', [mode], 'lifecycle') as Partial<SessionRecord> | null
  } catch (err) {
    throw (await hostNotReady(err)) ?? err
  }
  const now = (taken?.mode as SessionMode | undefined) ?? mode
  // The slots move from the mode the host took last from this server when that is another one,
  // else from the caller's read of this server's row. Either can be behind: the host's row record
  // of a change comes later over the channel (a second change right after the first read the mode
  // before both, and left the task in the first one's slot), and a session can change its mode by
  // itself. reconcileModeSlots moves by what the task's slots hold, so a move judged from an older
  // mode is still right; only "no change" would leave the slots where they are.
  const last = hostTookMode.get(sessionId)
  const from = last !== undefined && last !== now ? last : existing.mode
  if (!hostTookMode.has(sessionId) && hostTookMode.size >= HOST_TOOK_MAX) hostTookMode.delete(hostTookMode.keys().next().value!)
  hostTookMode.set(sessionId, now)
  // After the start's own link of the session to its task (session-channel/leader-tasks.ts): a
  // mode that waited for the hand-over is answered while that link is still being written, and a
  // link written after this move put the session back in the slot of the mode it started in.
  await (await import('../session-channel/leader-tasks.js')).hostSessionLinking(sessionId)
  const { getSessionByClaudeId, updateSessionRecord } = await import('../session-tracker.js')
  const row = Object.keys(updates).length > 0 ? await updateSessionRecord(sessionId, updates) : (await getSessionByClaudeId(sessionId)) ?? existing
  const { reconcileModeSlots } = await import('./session-lifecycle.js')
  await reconcileModeSlots(row, sessionId, from, now)
  return { ...row, mode: now }
}

/** Tests: no mode change is in order and no host's last mode is remembered. */
export function _resetHostJudgedControlsForTesting(): void {
  modeChains.clear()
  hostTookMode.clear()
}
