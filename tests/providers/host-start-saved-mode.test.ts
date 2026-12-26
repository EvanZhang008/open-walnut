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
 * again when the host did not take it, and given up with a line in Walnut Health; never after a
 * mode picked later that the host took or may have, on whatever way it was picked, and never as a
 * guess (the last four groups here); a start that failed leaves the mark for the
 * next start. In the hand-over the pick waits on this server for the host's answer to the start
 * and goes to the host then (src/core/sessions/host-judged-mode.ts changeModeOnHost), in the
 * order the picks were made, and the task's slots move after the start's own link.
 *
 * The harness: tests/helpers/host-start-harness.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-start-saved-mode'))
vi.mock('../../src/providers/daemon-connection.js', () => ({ disconnectAllDaemons: vi.fn(), probeDaemonSession: vi.fn(async () => ({ alive: false })) }))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))

import { HOST, TASK, WAIT, gate, host, hostRowLands, hostStartSetup, hostStartTeardown, pick, pickInWindow, seed, start, startHeld, storeWorkDone, told } from '../helpers/host-start-harness.js'
import { hostStartWorkIdle, noteHostStartBorn } from '../../src/providers/host-judged-runner.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { changeSessionMode } from '../../src/core/sessions/session-lifecycle.js'
import { modeIsUntold, savedModeToStartIn } from '../../src/core/sessions/untold-mode.js'
import { HostCallError, NOT_OWN_SESSION } from '../../src/core/session-channel/host-api.js'
import { findNotification } from '../../src/core/notifications/store.js'
import { getTask } from '../../src/core/task-manager.js'
import { SESSION_MODE_IDS } from '../../src/core/types.js'

beforeEach(async () => {
  // The waits between the tries of telling a saved mode, shortened (host-saved-mode.ts).
  process.env.WALNUT_HOST_SAVED_MODE_RETRY_MS = '1'
  await hostStartSetup()
})
afterEach(async () => {
  await hostStartTeardown()
  delete process.env.WALNUT_HOST_SAVED_MODE_RETRY_MS
  delete process.env.WALNUT_HOST_SAVED_MODE_SURE_MS
})

/** The Walnut Health line that says a saved mode was given up, or null. */
const givenUp = (sid: string) => findNotification(`host-saved-mode-not-kept:${sid}`)

describe('a mode saved on a seed before its start went to the host', () => {
  it('a stricter one is the mode the start names, and the host is told nothing after', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d1'
    await seed(sid, 'bypass')
    await pick(sid, 'plan')
    expect(modeIsUntold(sid)).toBe(true)
    await start(sid, 'bypass')
    expect(host.starts).toHaveLength(1)
    expect(host.starts[0]!.mode).toBe('plan')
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
    host.answerStart = async (body) => { toldAtAnswer = told(sid); return { ok: true, sessionId: body.preassignedSessionId, title: '' } }
    await start(sid, 'plan')
    expect(host.starts[0]!.mode).toBe('plan')
    expect(toldAtAnswer).toEqual([])
    expect(host.calls.filter((c) => c.sid === sid && c.member === 'changeSessionModeOf')).toEqual([{ sid, target: 'lifecycle', member: 'changeSessionModeOf', args: ['bypass'] }])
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
    expect(host.starts[0]!.mode).toBe('bypass')
    expect(told(sid)).toEqual(['auto'])
  })

  it('the mode the start names already changes nothing, and the mark goes', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d4'
    await seed(sid, 'bypass')
    await pick(sid, 'plan')
    await pick(sid, 'bypass')
    await start(sid, 'bypass')
    expect(host.starts[0]!.mode).toBe('bypass')
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
  })

  it('no saved mode: the start goes as asked and the host is told nothing', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d5'
    await seed(sid, 'bypass')
    await start(sid, 'bypass')
    expect(host.starts[0]!.mode).toBe('bypass')
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
  })

  // A start that names no mode runs in the one its host's settings pick, which this server does not know.
  it('a start that names no mode names a saved Plan, which is no looser than any mode its host could pick', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d6'
    await seed(sid)
    await pick(sid, 'plan')
    await start(sid)
    expect(host.starts[0]!.mode).toBe('plan')
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
  })

  it('a start that names no mode leaves any other saved mode for after the answer', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d7'
    await seed(sid)
    await pick(sid, 'accept')
    await start(sid)
    expect(host.starts[0]!.mode).toBeUndefined()
    expect(told(sid)).toEqual(['accept'])
    expect(modeIsUntold(sid)).toBe(false)
  })
})

describe('a start the host did not take', () => {
  it('keeps the mark and the saved mode for the next start, and tells the host nothing', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d8'
    await seed(sid, 'bypass')
    await pick(sid, 'plan')
    host.answerStart = async () => ({ ok: false, error: 'no claude here', why: 'cli_missing' })
    await expect(start(sid, 'bypass')).rejects.toThrow(/did not start the session/)
    await hostStartWorkIdle()
    expect(host.starts[0]!.mode).toBe('plan')
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(true)
    expect((await getSessionByClaudeId(sid))?.mode).toBe('plan')
  })
})

// 2026-12-25 (review): told once, a tell the host did not take was dropped without a word: the
// person had been answered that the mode was saved, and the session ran on in the one it started in.
describe('a saved mode the host does not take after its answer', () => {
  it('is told again, and the next try that the host takes is the end of it', async () => {
    const sid = '50000000-0000-4000-8000-0000000000d9'
    await seed(sid, 'plan')
    await pick(sid, 'bypass')
    let tries = 0
    host.answerCall = async (body) => {
      if (body.member === 'changeSessionModeOf' && ++tries === 1) throw new HostCallError(body.member, HOST, NOT_OWN_SESSION)
      return { mode: body.args[0] }
    }
    await start(sid, 'plan')
    expect(told(sid)).toEqual(['bypass', 'bypass'])
    expect(modeIsUntold(sid)).toBe(false)
    expect(await findNotification(`host-saved-mode-not-kept:${sid}`)).toBeNull()
    // The slots end where the pick says.
    expect((await getTask(TASK)).exec_session_id).toBe(sid)
  })

  it('try after try: given up, said once in words a person reads, and this server\'s row is back on the mode the session started in', async () => {
    const sid = '50000000-0000-4000-8000-0000000000da'
    await seed(sid, 'plan')
    await pick(sid, 'bypass')
    // The pick was answered as saved: this server's row says it.
    expect((await getSessionByClaudeId(sid))?.mode).toBe('bypass')
    host.answerCall = async (body) => { throw new HostCallError(body.member, HOST, NOT_OWN_SESSION) }
    await start(sid, 'plan')
    expect(told(sid)).toEqual(['bypass', 'bypass', 'bypass', 'bypass'])
    expect(modeIsUntold(sid)).toBe(false)
    // Every try surely changed nothing on the host: the session runs in the mode it started in, and the row says so.
    expect((await getSessionByClaudeId(sid))?.mode).toBe('plan')
    const notice = await findNotification(`host-saved-mode-not-kept:${sid}`)
    expect(notice).toMatchObject({ kind: 'operation-error', severity: 'warning', sessionId: sid, host: HOST })
    expect(notice!.body).toMatch(/^Bypass was picked for this session while it was still starting/)
    expect(notice!.body).toMatch(/did not take the change in 4 tries, so the session runs in Plan, the mode it started in/)
    // The call's own words stay out of the sentence.
    expect(`${notice!.title} ${notice!.body}`).not.toMatch(/changeSessionModeOf|not_own_session/)
  })

  // 2026-12-25 (review 3): a try that was not answered says this server may have been cut off, so
  // it is no longer sure that nobody picked since: a looser saved mode is not sent again as a guess.
  it('a try whose answer did not come may have been taken: it is not sent again, the row is left to the host\'s own word, and the line says "may"', async () => {
    const sid = '50000000-0000-4000-8000-0000000000db'
    await seed(sid, 'plan')
    await pick(sid, 'bypass')
    host.answerCall = async () => { throw new Error('request timed out after 12000 ms') }
    await start(sid, 'plan')
    expect(told(sid)).toEqual(['bypass'])
    expect(modeIsUntold(sid)).toBe(false)
    // Not put back: the host may run Bypass, and its own row says which once it comes.
    expect((await getSessionByClaudeId(sid))?.mode).toBe('bypass')
    const notice = await givenUp(sid)
    expect(notice!.body).toMatch(/did not confirm the change, so the session may still run in Plan, the mode it started in\. Open the session to see its mode, and pick again if it is not the one you want\.$/)
    // The call's own words stay out of the sentence.
    expect(`${notice!.title} ${notice!.body}`).not.toMatch(/timed out|12000/)
  })

  it('and when the host had taken it, its row says so: the next try tells it the mode it runs, which ends the matter without a word', async () => {
    const sid = '50000000-0000-4000-8000-0000000000dd'
    await seed(sid, 'plan')
    await pick(sid, 'bypass')
    let tries = 0
    host.answerCall = async (body) => {
      if (body.member !== 'changeSessionModeOf') return null
      if (++tries > 1) return { mode: body.args[0] }
      // Taken by the host, whose row of the session says so here before the lost answer is known.
      await hostRowLands(sid, 'bypass')
      throw new Error('request timed out after 12000 ms')
    }
    await start(sid, 'plan')
    expect(told(sid)).toEqual(['bypass', 'bypass'])
    expect(modeIsUntold(sid)).toBe(false)
    expect(await givenUp(sid)).toBeNull()
    expect((await getTask(TASK)).exec_session_id).toBe(sid)
  })

  it('a host that cannot be reached is tried again too, and every try that never left this server changed nothing', async () => {
    const sid = '50000000-0000-4000-8000-0000000000dc'
    await seed(sid, 'bypass')
    await pick(sid, 'auto')
    const { HostRequestNotSent } = await import('../../src/core/session-channel/leader-side.js')
    host.answerCall = async () => { throw new HostRequestNotSent(HOST, new Error('no link')) }
    await start(sid, 'bypass')
    expect(told(sid)).toHaveLength(4)
    expect((await getSessionByClaudeId(sid))?.mode).toBe('bypass')
    const notice = await findNotification(`host-saved-mode-not-kept:${sid}`)
    expect(notice!.body).toMatch(/^Auto was picked .* so the session runs in Bypass, the mode it started in/)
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
    expect(host.starts[0]!.mode).toBe('bypass')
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
    host.answerCall = async (body) => { if (body.args[0] === 'accept') throw failure; return { mode: body.args[0] } }
    const held = await startHeld(sid, 'plan')
    const later = await pickInWindow(sid, 'accept')
    // The last pick from the moment it was asked: the saved one lost its mark before the host said a word.
    expect(modeIsUntold(sid)).toBe(false)
    held.answer()
    const seen = await later.failed
    await held.going
    await hostStartWorkIdle()
    // Bypass never reached the host: the session runs in no looser mode than it started in.
    expect(told(sid)).toEqual(['accept'])
    expect(modeIsUntold(sid)).toBe(false)
    return seen
  }

  // 2026-12-25 (review): the mark stayed when the later pick failed, and the saved Bypass was told
  // after it: a mode picked before the person's last word loosened the session.
  it('a saved mode looser than the one the session started in is never told after a later pick the host refused', async () => {
    const seen = await laterPickFails('50000000-0000-4000-8000-0000000000e5', new HostCallError('changeSessionModeOf', HOST, NOT_OWN_SESSION))
    expect(seen).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
  })

  it('nor after a later pick whose answer was lost: the host may have carried that one out, and its asker reads that it was not confirmed', async () => {
    const seen = await laterPickFails('50000000-0000-4000-8000-0000000000e6', new Error('request timed out after 60000 ms')) as Error
    expect(seen).toMatchObject({ statusCode: 409, extra: { code: 'host_mode_unconfirmed' } })
    expect(seen.message).toMatch(/did not confirm the change, so it may still take effect/)
    expect(seen.message).not.toMatch(/timed out|60000/)
  })

  // 2026-12-25 (review 2): started in Bypass, Auto saved, then Plan picked in the hand-over and
  // answered "nothing was changed": the refused pick took the saved Auto down with it, and the
  // session ran on in Bypass.
  it('a saved mode stricter than the one the session started in is told after a later pick that changed nothing', async () => {
    const sid = '50000000-0000-4000-8000-0000000000e9'
    await seed(sid, 'bypass')
    await pick(sid, 'auto')
    host.answerCall = async (body) => {
      if (body.args[0] === 'plan') throw new HostCallError(body.member, HOST, NOT_OWN_SESSION)
      return { mode: body.args[0] }
    }
    const held = await startHeld(sid, 'bypass')
    const later = await pickInWindow(sid, 'plan')
    expect(modeIsUntold(sid)).toBe(false)
    held.answer()
    expect(await later.failed).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    await held.going
    await hostStartWorkIdle()
    // The host refused Plan and then took the saved Auto: the session does not stay in Bypass.
    expect(told(sid)).toEqual(['plan', 'auto'])
    expect(modeIsUntold(sid)).toBe(false)
    expect(await findNotification(`host-saved-mode-not-kept:${sid}`)).toBeNull()
  })

  it('and a later pick the host took ends the saved mode\'s claim for good', async () => {
    const sid = '50000000-0000-4000-8000-0000000000ea'
    await seed(sid, 'bypass')
    await pick(sid, 'auto')
    const held = await startHeld(sid, 'bypass')
    const later = await pickInWindow(sid, 'plan')
    held.answer()
    expect((await later.answered).mode).toBe('plan')
    await held.going
    await hostStartWorkIdle()
    expect(told(sid)).toEqual(['plan'])
    expect(modeIsUntold(sid)).toBe(false)
  })
})

/**
 * 2026-12-25 (review 3). The saved mode's mark knows only of picks made through this server. A mode
 * picked while this server was away reaches the host directly (the phone through the cloud
 * companion), so a tell made later is made by what the host's own row says, and never loosens the
 * session as a guess: a person who picked a mode that asks before each step, whose session then
 * runs in one that does not ask, is the worst outcome a mode change has.
 */
describe('a start whose answer was lost', () => {
  beforeEach(() => {
    host.answerStart = async () => { throw new Error('request timed out after 120000 ms') }
  })

  // 2026-12-25 (review 1): only an answered start told a saved mode; one whose answer was lost and
  // whose session the host started all the same never did.
  it('tells the host a saved mode that does not loosen the session once the host\'s row says it started, once', async () => {
    const sid = '50000000-0000-4000-8000-0000000000e7'
    await seed(sid, 'bypass')
    await pick(sid, 'auto')
    await start(sid, 'bypass')
    // Whether the host took the start is not known yet: nothing is told, and the mark stays for when it is.
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(true)
    await hostRowLands(sid, 'bypass')
    noteHostStartBorn(sid)
    await hostStartWorkIdle()
    expect(told(sid)).toEqual(['auto'])
    expect(modeIsUntold(sid)).toBe(false)
    expect(await givenUp(sid)).toBeNull()
    // Another row of the session tells nothing more.
    noteHostStartBorn(sid)
    await hostStartWorkIdle()
    expect(told(sid)).toEqual(['auto'])
  })

  // The row can come any time later, and this server may have been away meanwhile.
  it('never tells one that would loosen it: the row says the mode the session started in, and the person is told to pick again', async () => {
    const sid = '50000000-0000-4000-8000-0000000000eb'
    await seed(sid, 'plan')
    await pick(sid, 'bypass')
    await start(sid, 'plan')
    expect(modeIsUntold(sid)).toBe(true)
    await hostRowLands(sid, 'plan')
    noteHostStartBorn(sid)
    await hostStartWorkIdle()
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
    expect((await getSessionByClaudeId(sid))?.mode).toBe('plan')
    const notice = await givenUp(sid)
    expect(notice).toMatchObject({ kind: 'operation-error', severity: 'warning', sessionId: sid, host: HOST })
    expect(notice!.body).toMatch(/^Bypass was picked for this session while it was still starting/)
    expect(notice!.body).toMatch(/Walnut did not switch the session to it, because it could not be sure that no other mode was picked for the session since\. Open the session to see its mode, and pick again if it is not the one you want\.$/)
  })

  // The first sequence of review 3: started in Default, Bypass saved, the start's answer lost; this
  // server away; Plan picked on the phone, which the host took directly; this server back, and the
  // host's row of the session comes. Bypass was told then, and the session ran in it.
  it('a mode picked on another way while this server was away stands: the host\'s row says it, and the saved mode is dropped without a word', async () => {
    const sid = '50000000-0000-4000-8000-0000000000ec'
    await seed(sid, 'default')
    await pick(sid, 'bypass')
    await start(sid, 'default')
    expect(modeIsUntold(sid)).toBe(true)
    await hostRowLands(sid, 'plan')
    noteHostStartBorn(sid)
    await hostStartWorkIdle()
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
    // The session is in the mode picked last, and nothing is said about the older pick.
    expect((await getSessionByClaudeId(sid))?.mode).toBe('plan')
    expect(await givenUp(sid)).toBeNull()
  })

  it('a row that never comes: nothing is told, and the person is told to pick again', async () => {
    const sid = '50000000-0000-4000-8000-0000000000ed'
    await seed(sid, 'plan')
    await pick(sid, 'bypass')
    await start(sid, 'plan')
    // The born fact came, the row itself did not (a row refused, or lost on the way).
    noteHostStartBorn(sid)
    await hostStartWorkIdle()
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
    expect((await givenUp(sid))!.body).toMatch(/could not be sure that no other mode was picked/)
  })

  it('a saved mode the lost start named already is not told again, and its mark goes with the host\'s row', async () => {
    const sid = '50000000-0000-4000-8000-0000000000e8'
    await seed(sid, 'bypass')
    await pick(sid, 'plan')
    await start(sid, 'bypass')
    expect(host.starts[0]!.mode).toBe('plan')
    expect(modeIsUntold(sid)).toBe(true)
    noteHostStartBorn(sid)
    await hostStartWorkIdle()
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
  })
})

describe('a saved mode whose first tell did not get through', () => {
  // The first sequence of review 3, its other way in: the start was answered, the first tell was
  // not; this server away; Plan picked on the phone; this server back, and the next try comes due.
  it('is not tried again over a mode picked on another way meanwhile: the host\'s row says Plan, and Bypass is never sent again', async () => {
    const sid = '50000000-0000-4000-8000-0000000000ee'
    await seed(sid, 'default')
    await pick(sid, 'bypass')
    let tries = 0
    host.answerCall = async (body) => {
      if (body.member !== 'changeSessionModeOf') return null
      tries++
      // Refused by a host that was not ready; before the next try, its row says the mode picked on the phone.
      await hostRowLands(sid, 'plan')
      throw new HostCallError(body.member, HOST, NOT_OWN_SESSION)
    }
    await start(sid, 'default')
    expect(tries).toBe(1)
    expect(told(sid)).toEqual(['bypass'])
    expect(modeIsUntold(sid)).toBe(false)
    expect((await getSessionByClaudeId(sid))?.mode).toBe('plan')
    expect(await givenUp(sid)).toBeNull()
  })

  it('nor once this server is no longer sure that nobody picked since, though the host\'s row still says the mode the session started in', async () => {
    const sid = '50000000-0000-4000-8000-0000000000ef'
    // The time this server stays sure after the start's answer is over at once.
    process.env.WALNUT_HOST_SAVED_MODE_SURE_MS = '-1'
    await seed(sid, 'default')
    await pick(sid, 'bypass')
    host.answerStart = async (body) => { await hostRowLands(sid, 'default'); return { ok: true, sessionId: body.preassignedSessionId, title: '' } }
    await start(sid, 'default')
    expect(told(sid)).toEqual([])
    expect(modeIsUntold(sid)).toBe(false)
    expect((await getSessionByClaudeId(sid))?.mode).toBe('default')
    expect((await givenUp(sid))!.body).toMatch(/^Bypass was picked .* Walnut did not switch the session to it, because it could not be sure/)
  })

  it('a host that could not be reached leaves this server unsure too: a looser saved mode waits for the host\'s row, and is given up when that says the mode the session started in', async () => {
    const sid = '50000000-0000-4000-8000-0000000000f0'
    await seed(sid, 'plan')
    await pick(sid, 'bypass')
    const { HostRequestNotSent } = await import('../../src/core/session-channel/leader-side.js')
    host.answerCall = async (body) => {
      if (body.member !== 'changeSessionModeOf') return null
      await hostRowLands(sid, 'plan')
      throw new HostRequestNotSent(HOST, new Error('no link'))
    }
    await start(sid, 'plan')
    expect(told(sid)).toEqual(['bypass'])
    expect(modeIsUntold(sid)).toBe(false)
    expect((await givenUp(sid))!.body).toMatch(/could not be sure that no other mode was picked/)
  })
})

describe('a start that names no mode, with a mode saved before its hand-over', () => {
  // The second sequence of review 3: Bypass saved, so this server's row says Bypass; Plan picked in
  // the hand-over and answered "nothing was changed", which gave the mark back. The start named no
  // mode, and this server's row stood in for it: Bypass against Bypass was no looser, and was told.
  it('a later pick that changed nothing never lets the saved mode loosen a session whose mode this server does not know', async () => {
    const sid = '50000000-0000-4000-8000-0000000000f1'
    await seed(sid)
    await pick(sid, 'bypass')
    expect((await getSessionByClaudeId(sid))?.mode).toBe('bypass')
    host.answerCall = async (body) => {
      if (body.args[0] === 'plan') throw new HostCallError(body.member, HOST, NOT_OWN_SESSION)
      return { mode: body.args[0] }
    }
    const held = await startHeld(sid, undefined)
    const later = await pickInWindow(sid, 'plan')
    held.answer()
    expect(await later.failed).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    await held.going
    await hostStartWorkIdle()
    expect(host.starts[0]!.mode).toBeUndefined()
    // Plan was refused, and Bypass never reached the host.
    expect(told(sid)).toEqual(['plan'])
    expect(modeIsUntold(sid)).toBe(false)
  })

  it('while a saved Plan, which loosens nothing, is named by the start itself', async () => {
    const sid = '50000000-0000-4000-8000-0000000000f2'
    await seed(sid)
    await pick(sid, 'plan')
    host.answerCall = async (body) => {
      if (body.args[0] === 'accept') throw new HostCallError(body.member, HOST, NOT_OWN_SESSION)
      return { mode: body.args[0] }
    }
    const held = await startHeld(sid, undefined)
    const later = await pickInWindow(sid, 'accept')
    held.answer()
    expect(await later.failed).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    await held.going
    await hostStartWorkIdle()
    expect(host.starts[0]!.mode).toBe('plan')
    expect(told(sid)).toEqual(['accept'])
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
