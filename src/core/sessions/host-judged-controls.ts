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
 */
import type { InPlaceRewindCut, SessionMode, SessionRecord } from '../types.js'
import type { RewindResult } from './session-rewind.js'
import type { TerminateResult } from './session-lifecycle.js'
import type { HOST_CALL_ALLOWLIST } from '../session-channel/host-calls.js'
import { hostTakesChecks } from './session-command-gate.js'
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
 * A stop of a host-run session: its host's answer. A stop the host answered as done (confirmed or
 * failed) is taken into the leader's row at once, as the host's own writer (writingAsHost): the row
 * record that says the same comes later over the channel, and until then the leader's copy still
 * read `pending`, so a send right after the stop met the stop fence (409). mergeHostFacts keeps it
 * against an older record of the same stop that still says `pending`.
 */
export async function terminateOnHost(sessionId: string, opts: { force?: boolean; by?: string }): Promise<TerminateResult> {
  const result = await onJudgingHost(sessionId, 'terminateSession', [opts]) as TerminateResult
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
  let answer: HostRewindAnswer | null
  try {
    answer = await onJudgingHost(sessionId, 'rewindSessionInPlace', [input], { timeoutMs: REWIND_ON_HOST_TIMEOUT_MS }) as HostRewindAnswer | null
  } catch (err) {
    if (err instanceof SessionControlError) throw err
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
 * A mode change of a host-run session. The leader's own fields of the same patch (a title, a
 * note) are written here; the mode goes to the host, which keeps it on its row (its next row
 * record brings it back here) and applies it to its live session. Answers the leader's row with
 * the mode the host took.
 */
export async function changeModeOnHost(existing: SessionRecord, sessionId: string, mode: SessionMode, updates: Partial<SessionRecord>): Promise<SessionRecord> {
  const p = await proxyOf(sessionId)
  const taken = await p.call('changeSessionModeOf', [mode], 'lifecycle') as Partial<SessionRecord> | null
  const { getSessionByClaudeId, updateSessionRecord } = await import('../session-tracker.js')
  const row = Object.keys(updates).length > 0 ? await updateSessionRecord(sessionId, updates) : (await getSessionByClaudeId(sessionId)) ?? existing
  const { reconcileModeSlots } = await import('./session-lifecycle.js')
  await reconcileModeSlots(row, sessionId, existing.mode, mode)
  return { ...row, mode: (taken?.mode as SessionMode | undefined) ?? mode }
}
