/**
 * A permission mode picked in the first moments of a session its host runs reaches that session,
 * whenever in the start it was picked (src/providers/host-judged-runner.ts startOnJudgingHost).
 *
 * The bug (2026-12-25), in the two moments of such a start:
 *
 *   before the hand-over  the start takes a moment before the session is the host's (its folder is
 *                         made ready, its pictures are copied over). A mode picked then went this
 *                         server's own way: saved on its row and answered as done. No CLI of the
 *                         session ever runs here to be told, and the host's own row of the session
 *                         put the start's mode back a moment later.
 *   in the hand-over      the start is on its way to the host, which has no session of it yet: the
 *                         host refused the pick as not its own session.
 *
 * Before the hand-over the session is marked (src/core/sessions/untold-mode.ts), and the start
 * reads the mark (src/providers/host-saved-mode.ts): a stricter saved mode is the mode the start
 * names, so the first turn runs in it; a looser one is told to the host once it has the session,
 * never after a mode picked later, taken by the host or not; a start that failed leaves the mark
 * for the next start. In the hand-over the pick waits on this server for the host's answer to the
 * start and goes to the host then (src/core/sessions/host-judged-controls.ts changeModeOnHost),
 * in the order the picks were made, and the task's slots move after the start's own link.
 *
 * Real: SessionRunner, the session and task stores, the hands, the hand-over, changeSessionMode
 * (what the mode PATCH runs). Faked: the leader side's requests to the host (the start, and the
 * calls of a session it runs). Every wait is on the work itself, never on a clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-start-saved-mode'))
vi.mock('../../src/providers/daemon-connection.js', () => ({ disconnectAllDaemons: vi.fn(), probeDaemonSession: vi.fn(async () => ({ alive: false })) }))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))

import { harness, probeSetup, probeTeardown } from '../helpers/runner-probe-harness.js'
import { _resetHostJudgedRunnerForTesting, hostStartWorkIdle, noteHostStartBorn } from '../../src/providers/host-judged-runner.js'
import { _handOverWaitersForTesting } from '../../src/providers/host-handover.js'
import { _resetJudgeOfForTesting, setHostJudgeProbe } from '../../src/core/sessions/judge-of.js'
import { _setActiveLeaderSideForTesting } from '../../src/core/session-channel/leader-boot.js'
import { _resetHostSessionTasksForTesting } from '../../src/core/session-channel/leader-tasks.js'
import { _resetRemoteJudgedSessionsForTesting, setRemoteJudgedCaller, type HostCallBody } from '../../src/providers/remote-judged-session.js'
import type { LeaderSide } from '../../src/core/session-channel/leader-side.js'
import { createSessionRecord, getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { _resetOwedRowsForTesting } from '../../src/core/session-channel/answered-rows.js'
import { changeSessionMode } from '../../src/core/sessions/session-lifecycle.js'
import { _resetHostJudgedControlsForTesting } from '../../src/core/sessions/host-judged-controls.js'
import { modeIsUntold, resetUntoldModesForTesting, savedModeToStartIn } from '../../src/core/sessions/untold-mode.js'
import { HostCallError, NOT_OWN_SESSION } from '../../src/core/session-channel/host-api.js'
import { getTask } from '../../src/core/task-manager.js'
import { keptWork } from '../../src/lib/kept-work.js'
import { SESSION_MODE_IDS, type SessionMode } from '../../src/core/types.js'

const HOST = 'devbox'
const TASK = 'gate-task-b'

/** The starts the host was handed, as the leader sent them. */
let starts: Array<Record<string, unknown>>
/** The calls the host got for sessions it runs, in order. */
let calls: HostCallBody[]
/** What the host answers a start with; the default takes it under the id the leader gave. */
let answerStart: (body: Record<string, unknown>) => Promise<Record<string, unknown>>
/** What the host answers a call with; the default takes a mode change. */
let answerCall: (body: HostCallBody) => Promise<unknown>

/** Everything a mode change set off and nobody awaited (its live apply) has ended. */
async function storeWorkDone(): Promise<void> {
  const w = keptWork('storeWork')
  while (w.running.size > 0) await Promise.allSettled([...w.running])
}

/** A seed as a start makes it (task-start.ts): a row under the id the start will name, no CLI yet. */
async function seed(sid: string, launch?: SessionMode): Promise<void> {
  const { updateTask } = await import('../../src/core/task-manager.js')
  await updateTask(TASK, { phase: 'TODO' })
  await createSessionRecord(sid, TASK, 'p', '/w', { host: HOST, title: 'Seeded', ...(launch ? { mode: launch } : {}), initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn' })
}

/** The mode PATCH's own change, made while this server still judges the session. */
async function pick(sid: string, mode: SessionMode): Promise<void> {
  await changeSessionMode((await getSessionByClaudeId(sid))!, sid, mode)
  await storeWorkDone()
}

/** The leader hands the start of `sid` to its host, and everything it set off has ended. */
async function start(sid: string, launch?: SessionMode): Promise<void> {
  const r = await harness().runner.startSession({ taskId: TASK, message: 'go', host: HOST, preassignedSessionId: sid, ...(launch ? { mode: launch } : {}) } as never, 'test')
  expect(r.claudeSessionId).toBe(sid)
  await hostStartWorkIdle()
}

/** The modes the host was told for `sid` after its start, in order. */
const told = (sid: string): unknown[] => calls.filter((c) => c.sid === sid && c.member === 'changeSessionModeOf').map((c) => c.args[0])

/** How long a wait on the work may take on a busy machine; it ends the moment the work is there. */
const WAIT = { timeout: 20_000, interval: 10 }

/** A promise and the hand that lets it go. */
function gate() {
  let open!: () => void
  const wait = new Promise<void>((resolve) => { open = resolve })
  return { wait, open }
}

/**
 * The start of `sid` handed to its host, which answers only when the test lets it: until then the
 * hand-over is unanswered. `answer`: what the host says then (it takes the start by default).
 */
async function startHeld(sid: string, launch: SessionMode, answer?: Record<string, unknown>) {
  const held = gate()
  /** What the host had been told for the session when it answered the start. */
  let toldAtAnswer: unknown[] | null = null
  answerStart = async (body) => {
    await held.wait
    toldAtAnswer = told(sid)
    return answer ?? { ok: true, sessionId: body.preassignedSessionId, title: '' }
  }
  const going = harness().runner.startSession({ taskId: TASK, message: 'go', host: HOST, preassignedSessionId: sid, mode: launch } as never, 'test')
  await vi.waitFor(() => expect(starts).toHaveLength(1), WAIT)
  return { going, answer: held.open, toldAtAnswer: () => toldAtAnswer }
}

/**
 * A mode picked for `sid` while its start is out (the mode PATCH's own change): asked, and waiting
 * here for the hand-over to end. `answered`: what the pick answers; `failed`: what its asker saw
 * when it failed, null when it was taken.
 */
async function pickInWindow(sid: string, mode: SessionMode) {
  const before = _handOverWaitersForTesting(sid)
  const answered = changeSessionMode((await getSessionByClaudeId(sid))!, sid, mode)
  const failed = answered.then(() => null, (err: unknown) => err)
  await vi.waitFor(() => expect(_handOverWaitersForTesting(sid)).toBe(before + 1), WAIT)
  return { answered, failed }
}

beforeEach(async () => {
  await probeSetup()
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  _resetHostJudgedRunnerForTesting()
  _resetHostSessionTasksForTesting()
  _resetHostJudgedControlsForTesting()
  _resetOwedRowsForTesting()
  resetUntoldModesForTesting()
  setHostJudgeProbe((host) => host === HOST)
  starts = []
  calls = []
  answerStart = async (body) => ({ ok: true, sessionId: body.preassignedSessionId, title: 'Host title' })
  answerCall = async (body) => (body.member === 'changeSessionModeOf' ? { mode: body.args[0] } : null)
  _setActiveLeaderSideForTesting({
    resyncNow: () => {},
    startOnHost: async (_host: string, body: Record<string, unknown>) => { starts.push(body); return answerStart(body) },
  } as unknown as LeaderSide)
  setRemoteJudgedCaller(async (_host, body) => { calls.push(body); return answerCall(body) })
})
afterEach(async () => {
  await hostStartWorkIdle()
  await storeWorkDone()
  _resetOwedRowsForTesting()
  _setActiveLeaderSideForTesting(null)
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  resetUntoldModesForTesting()
  await probeTeardown()
})

describe('a mode saved on a seed before its start went to the host', () => {
  it('a stricter one is the mode the start names, and the host is told nothing after', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d1'
    await seed(sid, 'bypass')
    await pick(sid, 'plan')
    expect(modeIsUntold(sid)).toBe(true)
    await start(sid, 'bypass')
    expect(starts).toHaveLength(1)
    expect(starts[0]!.mode).toBe('plan')
    expect(told(sid)).toEqual([])
    // The session is the host's now: no CLI of it is left to tell here.
    expect(modeIsUntold(sid)).toBe(false)
    // The task's slot is the one of the mode the session really started in.
    expect((await getTask(TASK)).plan_session_id).toBe(sid)
  })

  it('a looser one leaves the start as asked and is told to the host once, after its answer', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d2'
    await seed(sid, 'plan')
    await pick(sid, 'bypass')
    /** What the host had been told when it answered the start. */
    let toldAtAnswer: unknown[] | null = null
    answerStart = async (body) => { toldAtAnswer = told(sid); return { ok: true, sessionId: body.preassignedSessionId, title: '' } }
    await start(sid, 'plan')
    expect(starts[0]!.mode).toBe('plan')
    expect(toldAtAnswer).toEqual([])
    expect(calls.filter((c) => c.sid === sid && c.member === 'changeSessionModeOf')).toEqual([{ sid, target: 'lifecycle', member: 'changeSessionModeOf', args: ['bypass'] }])
    expect(modeIsUntold(sid)).toBe(false)
    // The slots end where the pick says: the session left the plan slot it started in.
    const task = await getTask(TASK)
    expect(task.exec_session_id).toBe(sid)
    expect(task.plan_session_id ?? null).toBeNull()
  })

  it('Auto is told after the answer too, never named by the start', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d3'
    await seed(sid, 'bypass')
    await pick(sid, 'auto')
    await start(sid, 'bypass')
    expect(starts[0]!.mode).toBe('bypass')
    expect(told(sid)).toEqual(['auto'])
  })

  it('the mode the start names already changes nothing, and the mark goes', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d4'
    await seed(sid, 'bypass')
    await pick(sid, 'plan')
    await pick(sid, 'bypass')
    await start(sid, 'bypass')
    expect(starts[0]!.mode).toBe('bypass')
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
  })

  it('no saved mode: the start goes as asked and the host is told nothing', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d5'
    await seed(sid, 'bypass')
    await start(sid, 'bypass')
    expect(starts[0]!.mode).toBe('bypass')
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
  })

  // A start that names no mode runs in the one its host's settings pick, which this server does not know.
  it('a start that names no mode names a saved Plan, which is no looser than any mode its host could pick', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d6'
    await seed(sid)
    await pick(sid, 'plan')
    await start(sid)
    expect(starts[0]!.mode).toBe('plan')
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
  })

  it('a start that names no mode leaves any other saved mode for after the answer', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d7'
    await seed(sid)
    await pick(sid, 'accept')
    await start(sid)
    expect(starts[0]!.mode).toBeUndefined()
    expect(told(sid)).toEqual(['accept'])
    expect(modeIsUntold(sid)).toBe(false)
  })
})

describe('a start the host did not take', () => {
  it('keeps the mark and the saved mode for the next start, and tells the host nothing', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d8'
    await seed(sid, 'bypass')
    await pick(sid, 'plan')
    answerStart = async () => ({ ok: false, error: 'no claude here', why: 'cli_missing' })
    await expect(start(sid, 'bypass')).rejects.toThrow(/did not start the session/)
    await hostStartWorkIdle()
    expect(starts[0]!.mode).toBe('plan')
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(true)
    expect((await getSessionByClaudeId(sid))?.mode).toBe('plan')
  })
})

describe('a saved mode the host does not take after its answer', () => {
  it('is not told again: the mark goes, and the host\'s row says what the session runs in', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d9'
    await seed(sid, 'plan')
    await pick(sid, 'bypass')
    answerCall = async (body) => { throw new HostCallError(body.member, HOST, NOT_OWN_SESSION) }
    await start(sid, 'plan')
    expect(told(sid)).toEqual(['bypass'])
    expect(modeIsUntold(sid)).toBe(false)
  })
})

describe('a mode picked while the start is on its way to the host', () => {
  it('waits here until the host answered the start, then goes to the host: never refused, never left on this server\'s row alone', async () => {
    const sid = '50000000-0000-4000-8000-0000000000e1'
    await seed(sid, 'bypass')
    const held = await startHeld(sid, 'bypass')
    const picked = await pickInWindow(sid, 'plan')
    // Asked now, the host has no session of it: nothing went there, and no CLI of this server's is owed it.
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
    held.answer()
    expect((await picked.answered).mode).toBe('plan')
    await held.going
    await hostStartWorkIdle()
    expect(held.toldAtAnswer()).toEqual([])
    expect(told(sid)).toEqual(['plan'])
    // The start went as asked: the pick came after it, as a change of the running session.
    expect(starts[0]!.mode).toBe('bypass')
    const task = await getTask(TASK)
    expect(task.plan_session_id).toBe(sid)
    expect(task.exec_session_id ?? null).toBeNull()
  })

  // 2026-12-25 (review): both picks read this server's row before the host's record of the first
  // came, so the second was judged "no change" and the task stayed in the plan slot.
  it('two picks in a row reach the host in the order they were made, and the task ends in the slot of the last one only', async () => {
    const sid = '50000000-0000-4000-8000-0000000000e2'
    await seed(sid, 'bypass')
    const held = await startHeld(sid, 'bypass')
    const first = await pickInWindow(sid, 'plan')
    const second = changeSessionMode((await getSessionByClaudeId(sid))!, sid, 'bypass')
    held.answer()
    expect((await first.answered).mode).toBe('plan')
    expect((await second).mode).toBe('bypass')
    await held.going
    await hostStartWorkIdle()
    expect(told(sid)).toEqual(['plan', 'bypass'])
    const task = await getTask(TASK)
    expect(task.exec_session_id).toBe(sid)
    expect(task.plan_session_id ?? null).toBeNull()
  })

  // 2026-12-25 (review): the host answered the pick while the start's link of the session to its
  // task was still being written; the link, written after the move, put the session in both slots.
  it('moves the task\'s slots after the start\'s own link, though the host answers the pick first', async () => {
    const sid = '50000000-0000-4000-8000-0000000000e3'
    await seed(sid, 'default')
    // The link is held at its slot write until the host has answered the pick.
    const link = gate()
    const tasks = await import('../../src/core/task-manager.js')
    const linkSlot = tasks.linkSessionSlot
    const heldLink = vi.spyOn(tasks, 'linkSessionSlot').mockImplementationOnce(async (...args) => { await link.wait; return linkSlot(...args) })
    try {
      const held = await startHeld(sid, 'default')
      const picked = await pickInWindow(sid, 'plan')
      held.answer()
      await vi.waitFor(() => expect(told(sid)).toEqual(['plan']), WAIT)
      // The host took the pick, and the session is in no slot yet: the move waits for the link.
      const before = await getTask(TASK)
      expect([before.plan_session_id ?? null, before.exec_session_id ?? null]).toEqual([null, null])
      link.open()
      expect((await picked.answered).mode).toBe('plan')
      await held.going
      await hostStartWorkIdle()
    } finally {
      link.open()
      heldLink.mockRestore()
    }
    const task = await getTask(TASK)
    expect(task.plan_session_id).toBe(sid)
    expect(task.exec_session_id ?? null).toBeNull()
  })

  it('a start the host refused meanwhile: the pick is saved on this server\'s row and marked for the next start, never lost', async () => {
    const sid = '50000000-0000-4000-8000-0000000000e4'
    await seed(sid, 'bypass')
    const held = await startHeld(sid, 'bypass', { ok: false, error: 'no claude here', why: 'cli_missing' })
    const picked = await pickInWindow(sid, 'plan')
    held.answer()
    await expect(held.going).rejects.toThrow(/did not start the session/)
    expect((await picked.answered).mode).toBe('plan')
    await storeWorkDone()
    expect(told(sid)).toEqual([])
    // The row is this server's again by the time the pick is written on it: a write before that
    // was left out as the host's, and the pick answered as saved was saved nowhere.
    const row = await getSessionByClaudeId(sid)
    expect(row?.judge).toBeUndefined()
    expect(row?.mode).toBe('plan')
    expect(modeIsUntold(sid)).toBe(true)
  })
})

describe('a mode saved before the hand-over, and another picked while the start was out', () => {
  /**
   * Bypass saved before the hand-over of a start in Plan, then Accept picked while the start is
   * out, which the host answers with `failure`: what the later pick's asker saw.
   */
  async function laterPickFails(sid: string, failure: Error): Promise<unknown> {
    await seed(sid, 'plan')
    await pick(sid, 'bypass')
    expect(modeIsUntold(sid)).toBe(true)
    // The host would take the saved Bypass; only the later pick is not answered as taken.
    answerCall = async (body) => { if (body.args[0] === 'accept') throw failure; return { mode: body.args[0] } }
    const held = await startHeld(sid, 'plan')
    const later = await pickInWindow(sid, 'accept')
    // The last pick from the moment it was asked: the saved one lost its mark before the host said a word.
    expect(modeIsUntold(sid)).toBe(false)
    held.answer()
    const seen = await later.failed
    await held.going
    await hostStartWorkIdle()
    // Bypass never reached the host: the session runs in no looser mode than the last pick.
    expect(told(sid)).toEqual(['accept'])
    expect(modeIsUntold(sid)).toBe(false)
    return seen
  }

  // 2026-12-25 (review): the mark stayed when the later pick failed, and the saved Bypass was told after it.
  it('the saved one is never told after a later pick the host refused', async () => {
    const seen = await laterPickFails('50000000-0000-4000-8000-0000000000e5', new HostCallError('changeSessionModeOf', HOST, NOT_OWN_SESSION))
    expect(seen).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
  })

  it('nor after a later pick whose answer was lost: the host may have carried that one out', async () => {
    const lost = new Error('request timed out after 60000 ms')
    expect(await laterPickFails('50000000-0000-4000-8000-0000000000e6', lost)).toBe(lost)
  })
})

describe('a start whose answer was lost', () => {
  beforeEach(() => {
    answerStart = async () => { throw new Error('request timed out after 120000 ms') }
  })

  // 2026-12-25 (review): only an answered start told a saved mode; one whose answer was lost and
  // whose session the host started all the same never did.
  it('tells the host a saved mode the start did not carry once the host\'s row says the session started, once', async () => {
    const sid = '50000000-0000-4000-8000-0000000000e7'
    await seed(sid, 'plan')
    await pick(sid, 'bypass')
    await start(sid, 'plan')
    // Whether the host took the start is not known yet: nothing is told, and the mark stays for when it is.
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(true)
    noteHostStartBorn(sid)
    await hostStartWorkIdle()
    expect(told(sid)).toEqual(['bypass'])
    expect(modeIsUntold(sid)).toBe(false)
    // Another row of the session tells nothing more.
    noteHostStartBorn(sid)
    await hostStartWorkIdle()
    expect(told(sid)).toEqual(['bypass'])
  })

  it('a saved mode the lost start named already is not told again, and its mark goes with the host\'s row', async () => {
    const sid = '50000000-0000-4000-8000-0000000000e8'
    await seed(sid, 'bypass')
    await pick(sid, 'plan')
    await start(sid, 'bypass')
    expect(starts[0]!.mode).toBe('plan')
    expect(modeIsUntold(sid)).toBe(true)
    noteHostStartBorn(sid)
    await hostStartWorkIdle()
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
  })
})

describe('the rule both kinds of start read a saved mode by (savedModeToStartIn)', () => {
  it('gives a stricter saved mode, never a looser one, Auto or a word that is no mode', () => {
    expect(savedModeToStartIn('plan', 'bypass', true)).toBe('plan')
    expect(savedModeToStartIn('default', 'accept', true)).toBe('default')
    expect(savedModeToStartIn('bypass', 'plan', true)).toBeNull()
    expect(savedModeToStartIn('accept', 'default', true)).toBeNull()
    // Auto sits before Bypass in the list, and is still never named by a start this way.
    expect(savedModeToStartIn('auto', 'bypass', true)).toBeNull()
    for (const none of ['', 'nope', null, undefined]) expect(savedModeToStartIn(none, 'bypass', true)).toBeNull()
  })

  it('gives the launch mode itself only to a start that names none', () => {
    for (const mode of SESSION_MODE_IDS.filter((m) => m !== 'auto')) {
      expect(savedModeToStartIn(mode, mode, true)).toBeNull()
      expect(savedModeToStartIn(mode, mode, false)).toBe(mode)
    }
  })

  it('reads strictness from the order of the mode list, strictest first', () => {
    const ids = SESSION_MODE_IDS.filter((m) => m !== 'auto')
    for (const [i, saved] of ids.entries()) {
      for (const [j, launch] of ids.entries()) {
        if (i !== j) expect(savedModeToStartIn(saved, launch, true), `${saved} saved, ${launch} launched`).toBe(i < j ? saved : null)
      }
    }
  })
})
