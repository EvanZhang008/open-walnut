/**
 * A start this server hands to the host that runs the session, for tests of what a person does in
 * the session's first moments (tests/providers/host-start-saved-mode.test.ts,
 * tests/providers/host-start-seed.test.ts).
 *
 * Real: SessionRunner, the session and task stores, the hands, the hand-over, the session controls
 * (what the mode, model, effort and stop routes run). Faked: the leader side's requests to the
 * host (the start, an interrupt, and the calls of a session it runs). Every wait is on the work
 * itself, never on a clock. The importing test file mocks src/constants.js and the daemon link
 * before anything here loads.
 */
import { expect, vi } from 'vitest'
import { harness, probeSetup, probeTeardown } from './runner-probe-harness.js'
import { _resetHostJudgedRunnerForTesting, hostStartWorkIdle } from '../../src/providers/host-judged-runner.js'
import { _handOverWaitersForTesting } from '../../src/providers/host-handover.js'
import { _resetJudgeOfForTesting, setHostJudgeProbe } from '../../src/core/sessions/judge-of.js'
import { _setActiveLeaderSideForTesting } from '../../src/core/session-channel/leader-boot.js'
import { _resetHostSessionTasksForTesting } from '../../src/core/session-channel/leader-tasks.js'
import { _resetRemoteJudgedSessionsForTesting, setRemoteJudgedCaller, type HostCallBody } from '../../src/providers/remote-judged-session.js'
import type { LeaderSide } from '../../src/core/session-channel/leader-side.js'
import { applyHostChannelBatch, createSessionRecord, getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { _resetOwedRowsForTesting } from '../../src/core/session-channel/answered-rows.js'
import { changeSessionMode } from '../../src/core/sessions/session-lifecycle.js'
import { _resetHostJudgedModeForTesting } from '../../src/core/sessions/host-judged-mode.js'
import { resetUntoldModesForTesting } from '../../src/core/sessions/untold-mode.js'
import { keptWork } from '../../src/lib/kept-work.js'
import type { SessionMode } from '../../src/core/types.js'

export const HOST = 'devbox'
export const TASK = 'gate-task-b'

/** How long a wait on the work may take on a busy machine; it ends the moment the work is there. */
export const WAIT = { timeout: 20_000, interval: 10 }

/** What the fake host was sent, and how it answers: a test replaces an answer for its case. */
export const host = {
  /** The starts the host was handed, as the leader sent them. */
  starts: [] as Array<Record<string, unknown>>,
  /** The calls the host got for sessions it runs, in order. */
  calls: [] as HostCallBody[],
  /** The interrupts the host got, in order. */
  interrupts: [] as Array<Record<string, unknown>>,
  /** What the host answers a start with; the default takes it under the id the leader gave. */
  answerStart: async (_body: Record<string, unknown>): Promise<Record<string, unknown>> => ({}),
  /** What the host answers a call with; the default takes a mode change. */
  answerCall: async (_body: HostCallBody): Promise<unknown> => null,
}

/** The modes the host was told for `sid` after its start, in order. */
export const told = (sid: string): unknown[] => host.calls.filter((c) => c.sid === sid && c.member === 'changeSessionModeOf').map((c) => c.args[0])

/** Everything a mode change set off and nobody awaited (its live apply) has ended. */
export async function storeWorkDone(): Promise<void> {
  const w = keptWork('storeWork')
  while (w.running.size > 0) await Promise.allSettled([...w.running])
}

/** A promise and the hand that lets it go. */
export function gate() {
  let open!: () => void
  const wait = new Promise<void>((resolve) => { open = resolve })
  return { wait, open }
}

/** A seed as a start makes it (task-start.ts): a row under the id the start will name, no CLI yet. */
export async function seed(sid: string, launch?: SessionMode, extra: Record<string, unknown> = {}): Promise<void> {
  const { updateTask } = await import('../../src/core/task-manager.js')
  await updateTask(TASK, { phase: 'TODO' })
  await createSessionRecord(sid, TASK, 'p', '/w', { host: HOST, title: 'Seeded', ...(launch ? { mode: launch } : {}), initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn', ...extra })
}

/** The mode PATCH's own change, made while this server still judges the session. */
export async function pick(sid: string, mode: SessionMode): Promise<void> {
  await changeSessionMode((await getSessionByClaudeId(sid))!, sid, mode)
  await storeWorkDone()
}

/** The start of `sid` as the runner is asked for it. */
export function startOf(sid: string, launch?: SessionMode, extra: Record<string, unknown> = {}): Promise<{ claudeSessionId: string; title: string }> {
  return harness().runner.startSession({ taskId: TASK, message: 'go', host: HOST, preassignedSessionId: sid, ...(launch ? { mode: launch } : {}), ...extra } as never, 'test')
}

/** The leader hands the start of `sid` to its host, and everything it set off has ended. */
export async function start(sid: string, launch?: SessionMode, extra: Record<string, unknown> = {}): Promise<void> {
  const r = await startOf(sid, launch, extra)
  expect(r.claudeSessionId).toBe(sid)
  await hostStartWorkIdle()
}

/**
 * The start of `sid` handed to its host, which answers only when the test lets it: until then the
 * hand-over is unanswered. `answer`: what the host says then (it takes the start by default).
 */
export async function startHeld(sid: string, launch: SessionMode | undefined, answer?: Record<string, unknown>) {
  const held = gate()
  /** What the host had been told for the session when it answered the start. */
  let toldAtAnswer: unknown[] | null = null
  host.answerStart = async (body) => {
    await held.wait
    toldAtAnswer = told(sid)
    return answer ?? { ok: true, sessionId: body.preassignedSessionId, title: '' }
  }
  const going = startOf(sid, launch)
  await vi.waitFor(() => expect(host.starts).toHaveLength(1), WAIT)
  return { going, answer: held.open, toldAtAnswer: () => toldAtAnswer }
}

/**
 * A mode picked for `sid` while its start is out (the mode PATCH's own change): asked, and waiting
 * here for the hand-over to end. `answered`: what the pick answers; `failed`: what its asker saw
 * when it failed, null when it was taken.
 */
export async function pickInWindow(sid: string, mode: SessionMode) {
  const before = _handOverWaitersForTesting(sid)
  const answered = changeSessionMode((await getSessionByClaudeId(sid))!, sid, mode)
  const failed = answered.then(() => null, (err: unknown) => err)
  await vi.waitFor(() => expect(_handOverWaitersForTesting(sid)).toBe(before + 1), WAIT)
  return { answered, failed }
}

let rowSeq = 0
/**
 * The host's own row of `sid` comes to this server over its channel, saying `mode`: what the
 * leader's apply writes before it says the session was born (session-channel/leader-apply.ts). The
 * start's hand is used up by it, so the store answers that the row has landed (answered-rows.ts).
 */
export async function hostRowLands(sid: string, mode: SessionMode): Promise<void> {
  const seq = ++rowSeq
  const applied = await applyHostChannelBatch({
    hostId: HOST, renames: [], cursor: { logId: 'L-host-start', seq },
    rows: [{ sid, born: true, seq, patch: { claudeSessionId: sid, taskId: TASK, project: 'p', host: HOST, judge: 'host', process_status: 'running', mode, startedAt: 'x', lastActiveAt: 'x', messageCount: 0 } }],
  })
  expect(applied.written).toEqual([sid])
}

/** beforeEach: empty stores, the host judges its own sessions, and a host that takes what it is sent. */
export async function hostStartSetup(): Promise<void> {
  await probeSetup()
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  _resetHostJudgedRunnerForTesting()
  _resetHostSessionTasksForTesting()
  _resetHostJudgedModeForTesting()
  _resetOwedRowsForTesting()
  resetUntoldModesForTesting()
  setHostJudgeProbe((h) => h === HOST)
  host.starts = []
  host.calls = []
  host.interrupts = []
  host.answerStart = async (body) => ({ ok: true, sessionId: body.preassignedSessionId, title: 'Host title' })
  host.answerCall = async (body) => (body.member === 'changeSessionModeOf' ? { mode: body.args[0] } : null)
  _setActiveLeaderSideForTesting({
    resyncNow: () => {},
    startOnHost: async (_host: string, body: Record<string, unknown>) => { host.starts.push(body); return host.answerStart(body) },
    interruptOnHost: async (_host: string, body: Record<string, unknown>) => { host.interrupts.push(body); return { ok: true } },
  } as unknown as LeaderSide)
  setRemoteJudgedCaller(async (_host, body) => { host.calls.push(body); return host.answerCall(body) })
}

/** afterEach: every start's work has ended, and nothing of the test is left. */
export async function hostStartTeardown(): Promise<void> {
  await hostStartWorkIdle()
  await storeWorkDone()
  _resetOwedRowsForTesting()
  _setActiveLeaderSideForTesting(null)
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  resetUntoldModesForTesting()
  await probeTeardown()
}
