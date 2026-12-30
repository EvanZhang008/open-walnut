/**
 * SessionRunner's routing for sessions a host runs and judges itself
 * (docs/plan/one-service-every-host.md, phase 2): the one place the leader's runner hands such a
 * session to its host, so claude-code-session.ts carries only a few calls into here.
 *
 *   start      a start whose host judges it (judge-of.ts judgeOfStart) is assembled on the leader
 *              (hints, the task, the session context: the start bundle) and POSTed to the host
 *   commands   a send, an interrupt of a host-judged session goes to its host
 *   turn end   the runner's result/error handling (queue drain, batch settle) is the host's: skipped
 *   lookups    findSessionByClaudeId and the other lookups answer a host-judged session with its
 *              RemoteJudgedSession, and the runner methods other modules call (the inventory's
 *              Table B) answer from its mirrored state or forward to the host
 *
 * With the switch off no row is a host's and no start is, so every wrapper calls the runner's own
 * method, after one memoized check (judge-of.ts).
 */
import fsp from 'node:fs/promises'
import { KEPT_WORK_ORIGIN } from '../lib/kept-work.js'
import { log } from '../logging/index.js'
import { EventNames, type BusEvent } from '../core/event-bus.js'
import { hostServiceKeyOf, judgeOfStart, judgingHostOf, noteHostJudged } from '../core/sessions/judge-of.js'
import { sessionPort } from '../core/sessions/session-port.js'
import { sessionTaskAndEngineInStore } from '../core/session-db.js'
import { isAcpEngine } from '../core/agents/engine-registry.js'
import { remoteJudgedSession, type RemoteJudgedSession } from './remote-judged-session.js'
import type { HostCallTarget } from '../core/session-channel/host-calls.js'
import type { StartBody } from '../core/session-channel/host-api.js'
import { startBundle, type StartData } from './host-start-bundle.js'
import { claimHostStarted, hostStartedSaid, noteHostSessionStarted } from '../core/session-channel/leader-tasks.js'
import { _resetHostJudgedSendForTesting, confirmHostDisowns, forwardSend, inOrder } from './host-judged-send.js'
import { keepsStopped, markPersonStop, type StoppedBy } from '../core/sessions/person-stop.js'
import { HostCallError, hostHoldsNone, hostHoldsNoneErr } from '../core/session-channel/host-api.js'
import { startOnHostCatchingUp } from '../core/session-channel/switch-catch-up.js'
import { CwdMissingError } from './cwd-check.js'
import { prepareFolderForHost, prepareHostSessionFolder } from './session-folder-prep.js'
import { newCopyRecord, shipForHostSession } from './outbound-attachments.js'
import { _resetHostHandOverForTesting, armLostStartCheck, handOverAnswered, handOverEnded, handOverPending, handOverUnsettled, handStartToHost, startLostHooks, takeStartBack } from './host-handover.js'
import { savedModeOfSeed, tellHostSavedMode, tellingSavedMode } from './host-saved-mode.js'
import { handSeedUnlessStopped, pickedSinceStartBegan, seedAsStartBegins, seedStoppedBeforeHandOver } from './host-start-seed.js'

type AnyFn = (...args: any[]) => any
type Proto = Record<string, unknown>

/** The engine kind of a host-judged session, read once from its row. */
const kinds = new Map<string, 'native' | 'acp'>()

function kindOf(sid: string): 'native' | 'acp' {
  const k = kinds.get(sid)
  if (k) return k
  const row = sessionTaskAndEngineInStore(sid)
  const kind = isAcpEngine((row?.engine ?? undefined) as import('../core/types.js').SessionEngine | undefined) ? 'acp' : 'native'
  if (row) kinds.set(sid, kind)
  return kind
}

/**
 * Whose cancelled lines a recovery of them takes (claude-code-session.ts recoverCancelledOf): with
 * `linkedHost`, the sessions that host judges, recovered when its channel links (their recovery is
 * a call to it); without, the sessions no host judges, which this server recovers itself.
 */
export function recoversCancelled(sid: string, linkedHost?: string): boolean {
  const judge = judgingHostOf(sid)
  return linkedHost === undefined ? !judge : judge === linkedHost
}

/** The proxy of a host-judged session, or undefined (a legacy session). */
export function hostJudgedSession(sid: string, want?: 'native' | 'acp'): RemoteJudgedSession | undefined {
  if (typeof sid !== 'string' || !sid) return undefined
  const host = judgingHostOf(sid)
  if (!host) return undefined
  const kind = kindOf(sid)
  if (want && kind !== want) return undefined
  return remoteJudgedSession(sid, host, kind, () => sessionTaskAndEngineInStore(sid)?.taskId ?? undefined)
}

async function leaderSide() {
  const { activeLeaderSide } = await import('../core/session-channel/leader-boot.js')
  const side = activeLeaderSide()
  if (!side) throw new Error('this server has no link to the hosts that run their sessions')
  return side
}

/**
 * A runner method of a host-judged session, on its host. `args` are the method's arguments after
 * the session id: the sid rides the call's body and the host puts it first (host-calls.ts
 * hostCallArgs). A callback cannot cross: such a call is refused here, never sent short.
 */
function callRunner(sid: string, member: string, args: unknown[]): Promise<unknown> {
  const p = hostJudgedSession(sid)
  if (!p) return Promise.reject(new Error(`session ${sid} is not run by a host`))
  if (args.some((a) => typeof a === 'function')) return Promise.reject(new Error(`${member} takes a callback, which cannot reach the host that runs session ${sid}`))
  return p.call(member, args, 'runner' as HostCallTarget)
}

function fire(sid: string, member: string, args: unknown[]): void {
  callRunner(sid, member, args).catch((err: unknown) => {
    log.session.warn('host-run session: a runner call to its host failed', { sessionId: sid, member, error: err instanceof Error ? err.message : String(err) })
  })
}

/**
 * The bus event the runner's subscriber must not handle itself: its handling, or null. Sync, so a
 * legacy session's event keeps its order (no await before the runner's own switch).
 */
export function routeHostJudgedEvent(event: BusEvent): Promise<void> | null {
  // A host's record said again here (leader-side.ts) is never a command to this runner.
  if (event.source === 'host-channel') return Promise.resolve()
  const sid = (event.data as { sessionId?: unknown } | null)?.sessionId
  if (typeof sid !== 'string' || !sid) return null
  switch (event.name) {
    case EventNames.SESSION_SEND:
    case EventNames.SESSION_INTERRUPT: {
      const host = judgingHostOf(sid)
      if (!host) return null
      // The provenance rides the envelope (phase.ts reads it): it goes with the command.
      const body = { ...(event.data as Record<string, unknown>), busSource: event.source }
      if (event.name === EventNames.SESSION_INTERRUPT) return interruptHostRun(sid, body)
      const { endsWait, sentAt } = event.data as { endsWait?: unknown; sentAt?: number }
      return forwardSend(sid, host, body, event.source, endsWait === true, sentAt)
    }
    // The host settles the turn, drains the queue and releases what waited on a prompt (its own
    // runner, on its own bus); what it did comes back as facts.
    case EventNames.SESSION_PERMISSION_RESOLVED:
    case EventNames.SESSION_RESULT:
    case EventNames.SESSION_ERROR:
      return judgingHostOf(sid) ? Promise.resolve() : null
    default:
      return null
  }
}

/**
 * How long an interrupt of a host-run session waits for a hand-over of it that has not ended
 * (host-handover.ts) before its host is asked. Under the wait of the person's Stop button
 * (sessions/host-judged-controls.ts STOP_TURN_WAIT_MS).
 */
const INTERRUPT_HAND_OVER_WAIT_MS = 10_000

/**
 * An interrupt of a host-run session, on its host. One whose hand-over has not ended waits for its
 * end first: until the host answered it holds no session of it, and refused the interrupt as not
 * its own, with the refusal only in the log (2026-12-25: a Stop pressed in a session's first
 * moments did nothing). Taken back meanwhile, the session is this server's again and no turn of
 * it runs anywhere: there is nothing to interrupt.
 */
async function interruptOnItsHost(sid: string, body: Record<string, unknown>): Promise<void> {
  if (handOverUnsettled(sid)) await handOverEnded(sid, INTERRUPT_HAND_OVER_WAIT_MS)
  const host = judgingHostOf(sid)
  if (!host) {
    log.session.info('host-run session: an interrupt waited for its hand-over, which was taken back; nothing runs to interrupt', { sessionId: sid })
    const by = body.stoppedBy as StoppedBy | undefined
    if (keepsStopped(by)) await markPersonStop(sid, by, 'turn')
    return
  }
  const a = await (await leaderSide()).interruptOnHost(host, body)
  if (a.ok !== true && hostHoldsNone(a.error)) void confirmHostDisowns(sid, host)
  if (a.ok !== true) throw new Error(`the host ${host} refused the interrupt: ${a.error ?? 'no reason given'}`)
}

/** A Stop of a host-run session, in order with its other commands: settles with the host's answer. */
export function interruptHostRun(sid: string, body: Record<string, unknown>): Promise<void> {
  return inOrder(sid, () => interruptOnItsHost(sid, body))
}

// The hand-over of a start (and its no-answer window): host-handover.ts.
export { armLostStartCheck, handStartToHost, hostStartsInFlight, noteHostStartBorn, takeStartBack } from './host-handover.js'

/**
 * The start's answer did not come (the leader's timeout, a link that dropped): the host may run it.
 * Thrown by the request (never an answer the host gave). Exported for tests.
 */
export class HostStartOutcomeUnknown extends Error {
  readonly why = 'host_start_outcome_unknown'
}

/** A start's work that runs on after its answer (its hints' commit, the task's link): kept, so a test awaits it. */
const detached = new Map<Promise<unknown>, string>()
function detach(p: Promise<unknown>): void {
  const kept = p.catch(() => {}).finally(() => detached.delete(kept))
  // Named by the test that set it off (tests/setup/kept-work-end.ts), for a wait that gives up.
  const origin = (globalThis as { [k: symbol]: unknown })[KEPT_WORK_ORIGIN]
  detached.set(kept, typeof origin === 'string' ? origin : 'unknown')
}
/**
 * Tests: every start's work after its answer has ended; true when there was any to wait for. One
 * still running after `maxMs` on `clock` fails the wait, naming the tests that set it off.
 */
export async function hostStartWorkIdle(
  maxMs = Infinity,
  clock: { now(): number; sleep(ms: number): Promise<void> } = { now: Date.now, sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)) },
): Promise<boolean> {
  let had = false
  const until = clock.now() + maxMs
  while (detached.size > 0) {
    had = true
    const left = until - clock.now()
    if (left <= 0) {
      const count = detached.size
      const from = [...new Set(detached.values())]
      // Forgotten here, so the next test's end does not wait on them again and fail too.
      detached.clear()
      throw new Error(`a start's work after its answer still ran ${maxMs} ms on: x${count} (set off by ${from.join(' | ')})`)
    }
    await Promise.race([Promise.all([...detached.keys()]), clock.sleep(Math.min(left, 50))])
  }
  return had
}

/**
 * The transfer attempts a start this leader handed a host carries (transferAttemptId): a host's
 * transfer:fork-init names only one of these (fact-keys.ts attemptId), for as long as a start is in flight.
 */
const attempts = new Map<string, { host: string; until: number }>()
/** As long as a start is in flight (host-handover.ts). */
const ATTEMPT_MS = 15 * 60_000
export function attemptStartedOn(host: string, attemptId: string): boolean {
  const a = attempts.get(attemptId)
  return !!a && a.host === host && a.until > Date.now()
}
function noteAttempt(host: string, attemptId: unknown): void {
  if (typeof attemptId !== 'string' || !attemptId) return
  const at = Date.now()
  for (const [k, v] of attempts) if (v.until <= at) attempts.delete(k)
  attempts.set(attemptId, { host, until: at + ATTEMPT_MS })
}

/** Would `host`'s own service run a start there? */
export function startGoesToHost(host: string | undefined): boolean {
  return judgeOfStart(host) === 'host'
}

/**
 * Start a session on the host whose service runs it. `data` already carries its start hints;
 * `commit` is their commit (hint-send.ts), run once the host named the session. `source`: the bus
 * source of the start, which frames its first message on the host as it would here.
 */
export async function startOnJudgingHost<T extends StartData>(
  data: T, commit: (sid: string, confirmed?: boolean) => Promise<void>, source?: string,
  /** A start whose answer was lost and whose born row never came: fail it as a start that never ran. */
  onLost?: (err: Error) => Promise<void>,
  /** What this server's start check read (assertStartRouting): it rides the bundle, never the start's data. */
  read: { sourceScope?: 'shared' } = {},
): Promise<{ claudeSessionId: string; title: string }> {
  // Another name of a machine whose one service goes by its own name starts there, under that
  // name (judge-of.ts hostServiceKeyOf): its seeded row moves to it with the hand-over
  // (session-tracker.ts handSeedToHost), so the start, its hand and the host's rows name one key.
  const asked = data.host!
  const host = hostServiceKeyOf(asked) ?? asked
  if (host !== asked) {
    log.session.info('host start: another name of this machine; it starts on the name its service goes by', { taskId: data.taskId, asked, host })
    data = { ...data, host }
  }
  // A row seeded for this start (task-start.ts makes one under the id it answers with), as the
  // start begins: a stop, a model or an effort asked from here until the hand-over went this
  // server's own way, and the start heeds it (host-start-seed.ts).
  const seeded = (data as { preassignedSessionId?: unknown }).preassignedSessionId
  const seededId = typeof seeded === 'string' && seeded ? seeded : null
  const seed = seededId ? await seedAsStartBegins(seededId) : null
  // What a stop before the hand-over sets aside: nothing else holds the start's words.
  const firstLine = data.message ? { text: data.message, ...(data.largePromptFile ? { spill: data.largePromptFile.localPath } : {}) } : undefined
  // A start of a new conversation, which continues no other session's transcript.
  const fresh = !(data as { forkedFromSessionId?: unknown }).forkedFromSessionId && !(data as { resumeFile?: unknown }).resumeFile
  if (seed === 'stopped') return seedStoppedBeforeHandOver(seededId!, host, data.taskId, fresh, firstLine)
  // Its folder made ready here first, as a spawn here would (a released workspace made again): the
  // host's service cannot. Still gone: the start fails as the spawn's folder check fails it.
  const folder = await prepareFolderForHost(null, { taskId: data.taskId, cwd: data.cwd, host: asked })
  if (!folder.ok) throw new CwdMissingError(folder.error ?? 'Working directory not available')
  noteAttempt(host, (data as { transferAttemptId?: unknown }).transferAttemptId)
  // The first message's pictures and files are this machine's: copied to the host before the start
  // goes, and the message names the host's copies (outbound-attachments.ts), as every later line does.
  const owner = { sessionId: seededId, taskId: data.taskId }
  // One record for both: a picture in the spilled text and in the message that points at it crosses once.
  const record = newCopyRecord()
  const forHost = (words: string) => shipForHostSession(host, words, owner, asked, record)
  const { largePromptFile, ...rest } = data
  const payload = { ...rest } as unknown as StartBody
  // The spilled message's file is this server's: its text goes instead, with the path the message
  // names, and the host spills it again and points the message at its own file.
  if (largePromptFile) {
    payload.largePrompt = await forHost(await fsp.readFile(largePromptFile.localPath, 'utf8'))
    payload.largePromptPath = largePromptFile.localPath
  }
  if (data.message) payload.message = await forHost(data.message)
  payload.startBundle = await startBundle(data, read)
  if (source) payload.busSource = source
  const side = await leaderSide()
  // The seeded row is the host's before the host speaks: its facts can beat the start's answer.
  // The host may bring this start's session here, and no other (handed-sessions.ts): its hand is on
  // disk before the start goes, so a born row that beats the answer, or comes after a restart,
  // applies. A seeded start's hand is kept with its hand-over (host-handover.ts handStartToHost);
  // an unseeded one is an open hand the host echoes on that start's born row.
  const hands = await import('../core/session-channel/handed-sessions.js')
  // Not begun when a stop was asked since the start began: the start is not sent (host-start-seed.ts).
  const handed = seededId && seed
    ? await handSeedUnlessStopped(seededId, seed, () => handStartToHost(seededId, host, 'start', { taskId: data.taskId }))
    : false
  if (handed === 'stopped') return seedStoppedBeforeHandOver(seededId!, host, data.taskId, fresh, firstLine)
  // This server's copy of a spilled message is read and its text goes with the start: nothing here
  // reads it again. (A start stopped above has it copied with the message it sets aside.)
  if (largePromptFile) await fsp.rm(largePromptFile.localPath, { force: true }).catch(() => {})
  const handId = seededId ? hands.handIdOf(host, seededId) : await hands.handStart(host, null, { taskId: data.taskId }).catch((err: unknown) => {
    log.session.warn('host start: the hand of this start was not kept; its born row is refused until its answer names it', { host, error: err instanceof Error ? err.message : String(err) })
    return ''
  })
  if (handId) payload.startHand = handId
  // A mode saved on the seed's row before it became the host's goes with the start (host-saved-mode.ts),
  // and so do a model and an effort picked since the start began (host-start-seed.ts).
  const saved = seededId ? await savedModeOfSeed(seededId, data.mode) : null
  if (saved?.goes === 'start') { data = { ...data, mode: saved.mode }; payload.mode = saved.mode }
  const picked: { model?: string; effort?: StartBody['effort'] } = seededId && seed ? await pickedSinceStartBegan(seededId, seed) : {}
  if (picked.model) { data = { ...data, model: picked.model }; payload.model = picked.model }
  if (picked.effort) { data = { ...data, effort: picked.effort }; payload.effort = picked.effort }
  log.session.info('session routing', { taskId: data.taskId, type: 'host', host })
  let a: Awaited<ReturnType<typeof side.startOnHost>>
  try {
    // A host whose copy of the switch still says off is caught up once and asked again (switch-catch-up.ts).
    a = await startOnHostCatchingUp(side, host, payload)
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err)
    // Never sent (no stream to the host): the host cannot have it, so it is a refusal: the seed is
    // the leader's again and the start fails here (round 3 MF1).
    const { requestNotSent } = await import('../core/session-channel/leader-side.js')
    if (requestNotSent(err)) {
      if (seededId) await takeStartBack(seededId, host, handed)
      else await hands.dropHand(handId).catch(() => {})
      throw new Error(`the host ${host} did not get the start: ${why}`)
    }
    // No answer (the leader's timeout, a link that dropped): the host may have taken it, so it is
    // the host's (one owner): never failed here as the leader's own, never run here. Its born row
    // says it started, the host's own row says how it ended (R2-H2). When no born row comes while
    // the start is in flight, the host never took it: the seed is taken back and fails then.
    if (typeof seeded === 'string' && seeded) {
      // Its row from the host says it started after all: a saved mode the start did not carry is told then.
      armLostStartCheck(seeded, host, handed, why, tellingSavedMode(startLostHooks(seeded, host, onLost), seeded, host, saved, data.mode, detach))
      log.session.warn('host start: no answer from the host; the session stays the host\'s and its channel tells what became of it', { sessionId: seeded, host, error: why })
      detach(commit(seeded, false))
      return { claudeSessionId: seeded, title: '' }
    }
    throw new HostStartOutcomeUnknown(`the host ${host} did not answer the start (${why}); if it took it, its channel brings the session`)
  }
  // An answer naming a session that is not the host's (another host's, a legacy one) is a refusal:
  // the host never takes a session this way (handed-sessions.ts settleAnswer). Its hand names the
  // answer's id now (a seeded hand of another id moves to it: one hand per start).
  const settled = a.ok === true && typeof a.sessionId === 'string' && !!a.sessionId && (a.sessionId !== seeded || !handId)
    ? await hands.settleAnswer(host, a.sessionId, handId, { taskId: data.taskId }).catch((err: unknown) => {
      // The store could not say: the start stands (its born row is held to the rule when it comes).
      log.session.warn('host start: the answer\'s session could not be checked against the store', { host, sessionId: a.sessionId, error: err instanceof Error ? err.message : String(err) })
      return { ok: true, row: true }
    })
    : null
  const foreign = settled?.ok === false
  // A born row of it refused before this answer (refused-sessions.ts holdRefusedSessions) was this start's.
  if (settled?.ok === true) (await import('../core/session-channel/refused-sessions.js')).startAnswerNamed(host, a.sessionId as string)
  if (foreign) {
    const { noteRefusedSessions } = await import('../core/session-channel/refused-sessions.js')
    noteRefusedSessions(host, [a.sessionId as string], 'answer')
    a = { ok: false, error: `the host answered with session ${String(a.sessionId)}, which is not its own`, why: 'not_its_session' }
  }
  if (a.ok !== true || typeof a.sessionId !== 'string' || !a.sessionId) {
    // The host said no: the seed is the leader's again, and the start's failure is written on it.
    if (seededId) await takeStartBack(seededId, host, handed)
    else await hands.dropHand(handId).catch(() => {})
    throw new Error(`the host ${host} did not start the session: ${a.error ?? 'no reason given'}${a.why ? ` (${String(a.why)})` : ''}`)
  }
  noteHostJudged(a.sessionId, host)
  // Its row not here yet (a born row refused before this answer, one lost on the way, a seed the
  // host has not filled): asked for whole now, and again until it lands (answered-rows.ts).
  try { await (await import('../core/session-channel/answered-rows.js')).watchAnsweredStart(host, a.sessionId) } catch (err) {
    log.session.warn('host start: the watch for a started session\'s row did not start', { host, sessionId: a.sessionId, error: err instanceof Error ? err.message : String(err) })
  }
  // The task is the leader's: its slot, link and phase are set here (leader-tasks.ts), once. Begun before the
  // hand-over's window ends: a mode change that waited for it moves the slots after this link (host-judged-mode.ts).
  const linked = noteHostSessionStarted(a.sessionId, data.taskId, data.mode, data.message?.trim() ? {} : { idle: true })
  if (typeof seeded === 'string' && seeded) handOverAnswered(seeded)
  kinds.set(a.sessionId, isAcpEngine(data.engine) ? 'acp' : 'native')
  detach(commit(a.sessionId, a.unconfirmed !== true))
  // The start is this leader's, so its session:started is too, as the runner says it for a start
  // it runs (handleStart), now with the id the host named; unless the channel said it first (the
  // host's born row of it, or its own fact, beat this answer): one per session (claimHostStarted).
  if (claimHostStarted(a.sessionId)) {
    const { bus } = await import('../core/event-bus.js')
    bus.emit(EventNames.SESSION_STARTED, {
      sessionId: a.sessionId, claudeSessionId: a.sessionId, taskId: data.taskId,
      project: (data as { project?: string }).project ?? payload.startBundle?.task?.project ?? '', host,
    }, ['main-ai'], { source: 'session-runner' })
  }
  // A saved mode the start did not carry is told to the host after the link, so the slots end where it says.
  const sid = a.sessionId
  detach(saved && seededId ? linked.then(() => tellHostSavedMode(seededId, sid, host, saved, data.mode, { answered: true })) : linked)
  return { claudeSessionId: a.sessionId, title: typeof a.title === 'string' ? a.title : '' }
}

/** Was `sid`'s session:started said on this leader already (its handed start, or the channel's first word)? */
export function startAnnouncedHere(sid: string): boolean {
  return hostStartedSaid(sid)
}

/**
 * The channel's re-emit asks this for each fact: a session:started said here already (the start
 * this leader handed on, or the one said from the host's born row) is not said again; one not said
 * yet is claimed, so the answer of a handed start that comes after it says none either.
 */
export function saidHereAlready(name: string, data: unknown): boolean {
  if (name !== EventNames.SESSION_STARTED) return false
  const d = data as { sessionId?: unknown; claudeSessionId?: unknown } | null
  const sid = d?.sessionId ?? d?.claudeSessionId
  return typeof sid === 'string' && !!sid && !claimHostStarted(sid)
}

/** Lookups: the runner's own object first, then a host-judged session's proxy. */
const SYNC_LOOKUPS: Record<string, 'native' | 'acp'> = { findByClaudeId: 'native', findSessionByClaudeId: 'native', findAcpSession: 'acp' }
const ASYNC_LOOKUPS: Record<string, 'native' | 'acp'> = { getOrAttachLiveSession: 'native', findOrAttachAcpSession: 'acp' }
/** Answered from the mirrored state (the rest of Table B goes through findSessionByClaudeId). */
const MIRRORED: Record<string, (p: RemoteJudgedSession, args: unknown[]) => unknown> = {
  isTurnRunning: (p) => p.turnRunning || p.activity === 'processing',
  onlyBackgroundRuns: (p) => p.onlyBackgroundRuns(),
  deliveryWait: (p) => p.deliveryWait,
}
/** Forwarded to the host's runner, its answer awaited. */
const FORWARD_ASYNC = [
  'isBackgroundWorkActive', 'reconcilePendingBackgroundTasks', 'requestTurnCompleteSelfReport', 'changePermissionMode',
  'reinitialize', 'recoverCancelledForSession',
] as const
/**
 * Forwarded members that start the session's CLI again on its host (a Restart): its folder is made
 * ready on this leader first (session-folder-prep.ts), as the runner's spawn does for its own.
 */
export const HOST_RESPAWNS: ReadonlySet<string> = new Set<(typeof FORWARD_ASYNC)[number]>(['reinitialize'])

async function respawnOnHost(sid: string, host: string, member: string, args: unknown[]): Promise<unknown> {
  const folder = await prepareHostSessionFolder(sid, host)
  if (!folder.ok) {
    const { noteFolderGone } = await sessionPort().recovery.loadFolderGone()
    await noteFolderGone(sid, { ...(folder.folder ?? {}) }).catch(() => null)
    throw new CwdMissingError(folder.error ?? 'Working directory not available')
  }
  return callRunner(sid, member, args)
}

/**
 * A respawn (a Restart) the host refused. One whose host does not hold the session, or runs no
 * session side at all (host-api.ts hostHoldsNoneErr: 2026-11-30, a host rolled back to a plain host
 * server answered every Restart 500), is the leader's again once confirmed (confirmHostDisowns), and
 * `here()` respawns it the leader's way; still the host's, or any other refusal of the host, is a
 * SessionControlError with the host's reason (409), never a 500.
 */
export async function respawnRefused(sid: string, host: string, member: string, err: unknown, here: () => Promise<unknown>): Promise<unknown> {
  if (!(err instanceof HostCallError) && !hostHoldsNoneErr(err)) throw err
  if (hostHoldsNoneErr(err) && ((await confirmHostDisowns(sid, host)) || judgingHostOf(sid) !== host)) {
    log.session.info('host-run session: its host holds no session of it; the restart runs here', { sessionId: sid, host, member })
    return here()
  }
  const { SessionControlError } = await import('../core/sessions/session-controls.js')
  const why = err instanceof HostCallError ? err.error : err instanceof Error ? err.message : String(err)
  const off = hostHoldsNoneErr(err)
  throw new SessionControlError(off
    ? `The host ${host} that runs this session has no Walnut session service now (${why}), and it did not confirm it holds none of this session, so the restart did not run; try it again in a moment.`
    : `The host ${host} that runs this session refused the restart: ${why}`, 409, { code: off ? 'host_sessions_off' : 'host_refused' })
}

/** Forwarded to the host's runner, not awaited (sync methods). */
const FORWARD_SYNC = ['settleInFlightTurn', 'syncTask', 'syncLane', 'adoptNewCwd'] as const
/**
 * Refused for a host-judged session, by name: a host runs these for its own sessions itself.
 * respawnOnCurrentPrompt takes a callback (host-calls.ts) and the host's own prompt refresh runs it.
 */
export class HostRunsItError extends Error {
  readonly why = 'host_runs_it'
  constructor(member: string, sid: string, host: string) {
    super(`${member} is not run here for session ${sid}: its host ${host} runs it itself`)
  }
}
const REFUSED = ['respawnOnCurrentPrompt'] as const
/** The leader's own delivery of a host-judged session, or of one whose hand-over is unanswered: never (the host drains its queue). */
const GATED: Record<string, () => unknown> = {
  processNext: () => Promise.resolve(),
  deliverRest: () => undefined,
  onLinesReclaimedFor: () => undefined,
}

/** Every runner method this module wraps (a test checks each still exists on SessionRunner). */
export const HOST_JUDGED_RUNNER_METHODS: readonly string[] = [
  ...Object.keys(SYNC_LOOKUPS), ...Object.keys(ASYNC_LOOKUPS), ...Object.keys(MIRRORED), ...FORWARD_ASYNC, ...FORWARD_SYNC, ...REFUSED, ...Object.keys(GATED),
]

/** The runner methods forwarded to a host-run session's host: each is in HOST_CALL_ALLOWLIST.runner (a test checks). */
export const HOST_FORWARDED_RUNNER_METHODS: readonly string[] = [...FORWARD_ASYNC, ...FORWARD_SYNC]

const INSTALLED = Symbol.for('walnut.hostJudgedRouting')

/** Wrap SessionRunner's methods (its prototype) once. */
export function installHostJudgedRouting(proto: object): void {
  const p = proto as Proto & { [INSTALLED]?: true }
  if (p[INSTALLED]) return
  p[INSTALLED] = true
  const wrap = (name: string, make: (orig: AnyFn) => AnyFn): void => {
    const orig = p[name]
    if (typeof orig !== 'function') throw new Error(`host-judged routing: SessionRunner has no ${name}`)
    p[name] = make(orig as AnyFn)
  }
  for (const [name, want] of Object.entries(SYNC_LOOKUPS)) {
    wrap(name, (orig) => function (this: unknown, sid: string, ...rest: unknown[]) {
      return orig.call(this, sid, ...rest) ?? hostJudgedSession(sid, want)
    })
  }
  for (const [name, want] of Object.entries(ASYNC_LOOKUPS)) {
    wrap(name, (orig) => function (this: unknown, sid: string, ...rest: unknown[]) {
      const proxy = hostJudgedSession(sid, want)
      return proxy ? Promise.resolve(proxy) : orig.call(this, sid, ...rest)
    })
  }
  for (const [name, answer] of Object.entries(MIRRORED)) {
    wrap(name, (orig) => function (this: unknown, sid: string, ...rest: unknown[]) {
      const proxy = hostJudgedSession(sid)
      return proxy ? answer(proxy, rest) : orig.call(this, sid, ...rest)
    })
  }
  for (const name of FORWARD_ASYNC) {
    wrap(name, (orig) => function (this: unknown, sid: string, ...rest: unknown[]) {
      const host = judgingHostOf(sid)
      if (!host) return orig.call(this, sid, ...rest)
      if (!HOST_RESPAWNS.has(name)) return callRunner(sid, name, rest)
      return respawnOnHost(sid, host, name, rest).catch((err: unknown) => respawnRefused(sid, host, name, err, () => orig.call(this, sid, ...rest) as Promise<unknown>))
    })
  }
  for (const name of FORWARD_SYNC) {
    wrap(name, (orig) => function (this: unknown, sid: string, ...rest: unknown[]) {
      if (judgingHostOf(sid)) { fire(sid, name, rest); return undefined }
      return orig.call(this, sid, ...rest)
    })
  }
  for (const name of REFUSED) {
    wrap(name, (orig) => function (this: unknown, sid: string, ...rest: unknown[]) {
      const host = judgingHostOf(sid)
      return host ? Promise.reject(new HostRunsItError(name, sid, host)) : orig.call(this, sid, ...rest)
    })
  }
  for (const [name, skip] of Object.entries(GATED)) {
    wrap(name, (orig) => function (this: unknown, sid: string, ...rest: unknown[]) {
      // Also while a hand-over of it waits for its host's answer (host-handover.ts), even before a
      // restarted leader armed it again: its lines wait, neither the host's nor run here.
      return judgingHostOf(sid) || handOverPending(sid) ? skip() : orig.call(this, sid, ...rest)
    })
  }
}

export function _resetHostJudgedRunnerForTesting(): void {
  kinds.clear()
  _resetHostHandOverForTesting()
  attempts.clear()
  _resetHostJudgedSendForTesting()
}
