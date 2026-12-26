/**
 * The mode change of a session its host runs (src/core/sessions/host-judged-mode.ts): one
 * `lifecycle` call to that host, while the leader writes only its own fields and moves the task's
 * slots. The changes of one session go to the host one at a time, in the order they were asked,
 * each within its own time from the moment it was asked; a session taken back meanwhile takes the
 * change this server's own way; and a mode saved before the session was its host's is told once
 * the host has it, never over a mode picked since and never as a guess (savedModeVerdict).
 *
 * The host, the row store, the hand-over and this server's own mode change are stand-ins: what is
 * real is the order, the clock and the saved mode's mark.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  proxy: null as null | { host?: string; call: ReturnType<typeof vi.fn> },
  rows: new Map<string, Record<string, unknown>>(),
  updates: [] as Array<[string, Record<string, unknown>]>,
  slots: [] as unknown[][],
  /** Sessions whose hand-over to their host has not ended, with what the wait for it answers (true: it ended). */
  pending: new Map<string, (waitMs: number) => Promise<boolean>>(),
  /** The waits for a hand-over that were asked: the session and the limit. */
  waits: [] as Array<[string, number]>,
  /** The link of a session to its task that is still being written. */
  linking: new Map<string, Promise<void>>(),
  /** Sessions whose host's own row has come to this server (answered-rows.ts storeState). */
  landed: new Set<string>(),
  /** This server's own mode change (session-lifecycle.ts changeSessionModeHere), for a session no host runs any more. */
  leaderMode: (..._args: unknown[]): unknown => { throw new Error('this server\'s own mode change was not expected') },
}))

vi.mock('../../../src/providers/host-judged-runner.js', () => ({ hostJudgedSession: () => m.proxy }))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async (sid: string) => m.rows.get(sid) ?? null,
  updateSessionRecord: async (sid: string, u: Record<string, unknown>) => {
    m.updates.push([sid, u])
    const row = { ...(m.rows.get(sid) ?? {}), ...u }
    m.rows.set(sid, row)
    return row
  },
}))
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({
  reconcileModeSlots: async (...args: unknown[]) => { m.slots.push(args) },
  changeSessionModeHere: async (...args: unknown[]) => m.leaderMode(...args),
}))
// The hand-over of a start or a resume to its host (providers/host-handover.ts): which sessions have one that has not ended.
vi.mock('../../../src/providers/host-handover.js', () => ({
  handOverUnsettled: (sid: string) => m.pending.has(sid),
  handOverEnded: async (sid: string, waitMs: number) => {
    m.waits.push([sid, waitMs])
    const ended = await m.pending.get(sid)!(waitMs)
    if (ended) m.pending.delete(sid)
    return ended
  },
}))
vi.mock('../../../src/core/session-channel/leader-tasks.js', () => ({ hostSessionLinking: (sid: string) => m.linking.get(sid) ?? Promise.resolve() }))
// Whether the host's own row of a session has come to this server: the store's word (answered-rows.ts).
vi.mock('../../../src/core/session-channel/answered-rows.js', () => ({ storeState: (_host: string, sid: string) => (m.landed.has(sid) ? 'landed' : 'owed') }))
// Only its reading of a request that never left this server, which is the real one's (leader-links.ts).
vi.mock('../../../src/core/session-channel/leader-side.js', async () => ({
  requestNotSent: (await import('../../../src/core/session-channel/leader-links.js')).requestNotSent,
}))

import {
  MODE_CHANGE_WAIT_MS, _resetHostJudgedModeForTesting, changeModeOnHost, modeChangedNothing, modeChangesSettled, modeNeverLeft, savedModeBehindPick,
  savedModeVerdict, tellSavedModeOnHost, type SavedModeFacts,
} from '../../../src/core/sessions/host-judged-mode.js'
import { SESSION_MODE_IDS, type SessionMode } from '../../../src/core/types.js'
import { HAND_OVER_WAIT_MS } from '../../../src/core/sessions/host-judged-controls.js'
import { SessionControlError } from '../../../src/core/sessions/session-controls.js'
import { HOST_SESSIONS_OFF, HostCallError, NOT_OWN_SESSION } from '../../../src/core/session-channel/host-api.js'
import { HostRequestNotSent } from '../../../src/core/session-channel/leader-links.js'
import { markModeUntold, modeIsUntold, resetUntoldModesForTesting } from '../../../src/core/sessions/untold-mode.js'

/** A promise and the hands that settle it. */
function gate<T>() {
  let open!: (v: T) => void
  let fail!: (e: unknown) => void
  const wait = new Promise<T>((resolve, reject) => { open = resolve; fail = reject })
  return { wait, open, fail }
}

/** The real clock's timer, kept before any test replaces the clock. */
const realSetTimeout = setTimeout
/**
 * Wait until `check` passes, on the real clock: the work set off by a step of the test's own clock
 * (a turn that begins, a call that goes out) is there a moment later, whatever the test's clock says.
 */
async function until(check: () => void, ms = 20_000): Promise<void> {
  const end = performance.now() + ms
  for (;;) {
    try { check(); return } catch (err) { if (performance.now() > end) throw err }
    await new Promise<void>((resolve) => { realSetTimeout(resolve, 5) })
  }
}

const notReady = () => new HostCallError('changeSessionModeOf', 'devbox', NOT_OWN_SESSION)
/** The modes the host was asked for, in the order the calls went out. */
const asked = (): unknown[] => m.proxy!.call.mock.calls.map((c) => (c[1] as unknown[])[0])

beforeEach(() => {
  m.proxy = { host: 'devbox', call: vi.fn() }
  m.rows.clear()
  m.updates = []
  m.slots = []
  m.pending.clear()
  m.waits = []
  m.linking.clear()
  m.landed.clear()
  m.leaderMode = () => { throw new Error('this server\'s own mode change was not expected') }
  _resetHostJudgedModeForTesting()
  resetUntoldModesForTesting()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('a mode change of a host-run session', () => {
  it('goes to the host; the leader writes its own fields and moves the slots', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', mode: 'bypass', title: 'Old' })
    m.proxy!.call.mockResolvedValue({ mode: 'plan' })
    const row = await changeModeOnHost({ claudeSessionId: 's1', mode: 'bypass' } as never, 's1', 'plan', { title: 'New' })
    expect(m.proxy!.call).toHaveBeenCalledTimes(1)
    expect(m.proxy!.call.mock.calls[0]!.slice(0, 3)).toEqual(['changeSessionModeOf', ['plan'], 'lifecycle'])
    // The mode is not written here: the host's row record brings it back.
    expect(m.updates).toEqual([['s1', { title: 'New' }]])
    expect(m.slots).toHaveLength(1)
    expect(m.slots[0]!.slice(1)).toEqual(['s1', 'bypass', 'plan'])
    expect(row).toMatchObject({ title: 'New', mode: 'plan' })
  })

  it('with no leader field writes nothing here', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', mode: 'bypass' })
    m.proxy!.call.mockResolvedValue({ mode: 'plan' })
    await changeModeOnHost({ claudeSessionId: 's1', mode: 'bypass' } as never, 's1', 'plan', {})
    expect(m.updates).toEqual([])
  })
})

describe('a mode change whose host does not hold the session yet', () => {
  it('changed nothing and says so in words a person reads: nothing is written here and no slot moves', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', mode: 'bypass', title: 'Old' })
    for (const error of [NOT_OWN_SESSION, HOST_SESSIONS_OFF]) {
      m.proxy!.call.mockRejectedValue(new HostCallError('changeSessionModeOf', 'devbox', error))
      const err = await changeModeOnHost({ claudeSessionId: 's1', mode: 'bypass' } as never, 's1', 'plan', { title: 'New' }).catch((e: unknown) => e) as SessionControlError
      expect(err).toBeInstanceOf(SessionControlError)
      expect(err).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
      expect(err.message).toMatch(/nothing was changed/)
      expect(modeChangedNothing(err)).toBe(true)
      // The host itself answered: this server reached it.
      expect(modeNeverLeft(err)).toBe(false)
      // The call's own words stay out of the sentence.
      expect(err.message).not.toMatch(/changeSessionModeOf|devbox|not_own_session|host_runs_sessions_off/)
    }
    expect(m.updates).toEqual([])
    expect(m.slots).toEqual([])
  })

  // 2026-12-25 (review 3): such a failure came back in the call's own words ("changeSessionModeOf on
  // devbox: ...", "the host server did not answer within 2s"), and the page said them under "failed".
  it('any other failure there is not read as "nothing changed": the host may have taken the change, and the person reads that in a sentence of its own', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', mode: 'bypass' })
    for (const failure of [new HostCallError('changeSessionModeOf', 'devbox', 'the session store is locked'), new Error('the host server did not answer within 2s')]) {
      m.proxy!.call.mockRejectedValue(failure)
      const err = await changeModeOnHost({ claudeSessionId: 's1', mode: 'bypass' } as never, 's1', 'plan', {}).catch((e: unknown) => e) as SessionControlError
      expect(err).toBeInstanceOf(SessionControlError)
      expect(err).toMatchObject({ statusCode: 409, extra: { code: 'host_mode_unconfirmed' } })
      expect(err.message).toBe('The host that runs this session did not confirm the change, so it may still take effect. Check the mode in a moment before picking again.')
      // Neither "failed" nor "nothing was changed", and none of the call's own words.
      expect(err.message).not.toMatch(/fail|nothing was changed|changeSessionModeOf|devbox|locked|within 2s/)
      expect(modeChangedNothing(err)).toBe(false)
      expect(modeNeverLeft(err)).toBe(false)
    }
    expect(m.updates).toEqual([])
    expect(m.slots).toEqual([])
  })

  it('a change that never left this server changed nothing, and says the host cannot be reached', async () => {
    m.proxy!.call.mockRejectedValue(new HostRequestNotSent('devbox', new Error('no link')))
    const err = await changeModeOnHost({ claudeSessionId: 's1', mode: 'bypass' } as never, 's1', 'plan', {}).catch((e: unknown) => e) as SessionControlError
    expect(err).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    expect(err.message).toMatch(/cannot be reached right now, so nothing was changed/)
    expect(err.message).not.toMatch(/devbox|no link/)
    // What the saved mode's tell reads it by: this server had no link to the host.
    expect(modeNeverLeft(err)).toBe(true)
    expect(m.slots).toEqual([])
  })
})

describe('a mode change of a session whose hand-over to its host has not ended', () => {
  const row = { claudeSessionId: 's1', mode: 'bypass' } as never

  it('a session with no hand-over on its way is asked of its host at once', async () => {
    m.proxy!.call.mockResolvedValue({ mode: 'plan' })
    await changeModeOnHost(row, 's1', 'plan', {})
    expect(m.waits).toEqual([])
    expect(m.proxy!.call).toHaveBeenCalledTimes(1)
  })

  it('waits here for the hand-over to be answered, then goes to the host', async () => {
    const answered = gate<boolean>()
    m.pending.set('s1', () => answered.wait)
    m.proxy!.call.mockResolvedValue({ mode: 'plan' })
    const change = changeModeOnHost(row, 's1', 'plan', {})
    await vi.waitFor(() => expect(m.waits).toHaveLength(1))
    expect(m.waits[0]![0]).toBe('s1')
    expect(m.waits[0]![1]).toBeLessThanOrEqual(HAND_OVER_WAIT_MS)
    // Asked now, the host has no session of it and refuses.
    expect(m.proxy!.call).not.toHaveBeenCalled()
    answered.open(true)
    expect(await change).toMatchObject({ mode: 'plan' })
    expect(asked()).toEqual(['plan'])
  })

  it('a hand-over still unanswered at the limit: the host is asked all the same, and one not ready is said so', async () => {
    m.pending.set('s1', async () => false)
    m.proxy!.call.mockResolvedValueOnce({ mode: 'plan' })
    expect(await changeModeOnHost(row, 's1', 'plan', {})).toMatchObject({ mode: 'plan' })
    m.proxy!.call.mockRejectedValueOnce(notReady())
    await expect(changeModeOnHost(row, 's1', 'default', {})).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    expect(m.proxy!.call).toHaveBeenCalledTimes(2)
  })

  it('a hand-over taken back while the change waited: the change goes this server\'s own way, never to the host', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', mode: 'bypass' })
    const answered = gate<boolean>()
    m.pending.set('s1', () => answered.wait)
    const own = vi.fn(async () => ({ claudeSessionId: 's1', mode: 'plan', title: 'New' }))
    m.leaderMode = own
    const proxy = m.proxy!
    const change = changeModeOnHost(row, 's1', 'plan', { title: 'New' })
    await vi.waitFor(() => expect(m.waits).toHaveLength(1))
    // The host refused the start: the session is this server's again.
    m.proxy = null
    answered.open(true)
    expect(await change).toMatchObject({ mode: 'plan', title: 'New' })
    expect(own).toHaveBeenCalledWith({ claudeSessionId: 's1', mode: 'bypass' }, 's1', 'plan', { title: 'New' })
    expect(proxy.call).not.toHaveBeenCalled()
    expect(m.slots).toEqual([])
  })

  // 2026-12-25 (review 2): both changes were judged by the row their callers read before the
  // take-back. From Default, Plan then Default again: the second read as no change, and the task
  // stayed in the plan slot.
  it('two changes behind a take-back go this server\'s own way in the order they were asked, each by the row as it stands at its turn', async () => {
    m.rows.set('s1', { claudeSessionId: 's1', mode: 'default' })
    const stale = { claudeSessionId: 's1', mode: 'default' } as never
    const answered = gate<boolean>()
    m.pending.set('s1', () => answered.wait)
    // This server's own change writes its row, as the real one does.
    const own = vi.fn(async (_row: unknown, sid: string, mode: string) => {
      const next = { ...m.rows.get(sid), mode }
      m.rows.set(sid, next)
      return next
    })
    m.leaderMode = own as never
    const proxy = m.proxy!
    const first = changeModeOnHost(stale, 's1', 'plan', {})
    const second = changeModeOnHost(stale, 's1', 'default', {})
    await vi.waitFor(() => expect(m.waits).toHaveLength(1))
    m.proxy = null
    answered.open(true)
    expect(await first).toMatchObject({ mode: 'plan' })
    // Its turn came with no hand-over left to wait for and no host to ask: never an error about the host.
    expect(await second).toMatchObject({ mode: 'default' })
    // In the order they were asked, the second from the row the first one wrote.
    expect(own.mock.calls.map((c) => [(c[0] as { mode: string }).mode, c[2]])).toEqual([['default', 'plan'], ['plan', 'default']])
    expect(proxy.call).not.toHaveBeenCalled()
  })
})

describe('the mode changes of one host-run session', () => {
  /** The row as both callers read it, before either change. */
  const before = { claudeSessionId: 's1', mode: 'bypass' } as never

  it('go to the host one at a time, in the order they were asked', async () => {
    const first = gate<unknown>()
    m.proxy!.call.mockImplementationOnce(() => first.wait)
    m.proxy!.call.mockResolvedValue({ mode: 'bypass' })
    const a = changeModeOnHost(before, 's1', 'plan', {})
    const b = changeModeOnHost(before, 's1', 'bypass', {})
    await vi.waitFor(() => expect(m.proxy!.call).toHaveBeenCalledTimes(1))
    // The second is not on its way while the first is unanswered: the host takes them in his order.
    expect(asked()).toEqual(['plan'])
    first.open({ mode: 'plan' })
    expect(await a).toMatchObject({ mode: 'plan' })
    expect(await b).toMatchObject({ mode: 'bypass' })
    expect(asked()).toEqual(['plan', 'bypass'])
  })

  it('a change the host refused does not hold the next one back', async () => {
    m.proxy!.call.mockRejectedValueOnce(notReady())
    m.proxy!.call.mockResolvedValue({ mode: 'default' })
    const a = changeModeOnHost(before, 's1', 'plan', {}).catch((e: unknown) => e)
    const b = changeModeOnHost(before, 's1', 'default', {})
    expect(await a).toMatchObject({ statusCode: 409 })
    expect(await b).toMatchObject({ mode: 'default' })
  })

  it('two changes right after each other move the slots from the mode the host took last, not from a row read before both', async () => {
    // The host's row record of the first change is not here yet: both callers read `bypass`.
    m.proxy!.call.mockResolvedValueOnce({ mode: 'plan' }).mockResolvedValueOnce({ mode: 'bypass' })
    const a = changeModeOnHost(before, 's1', 'plan', {})
    const b = changeModeOnHost(before, 's1', 'bypass', {})
    await Promise.all([a, b])
    // Judged from `bypass` twice, the second move was "no change" and left the task in the plan slot.
    expect(m.slots.map((s) => s.slice(1))).toEqual([['s1', 'bypass', 'plan'], ['s1', 'plan', 'bypass']])
  })

  it('a change to the mode the host took last still moves the slots when this server\'s row says another one', async () => {
    m.proxy!.call.mockResolvedValue({ mode: 'plan' })
    await changeModeOnHost(before, 's1', 'plan', {})
    // The session left Plan by itself since, and this server's row says so.
    await changeModeOnHost({ claudeSessionId: 's1', mode: 'default' } as never, 's1', 'plan', {})
    expect(m.slots.map((s) => s.slice(1))).toEqual([['s1', 'bypass', 'plan'], ['s1', 'default', 'plan']])
  })

  it('the slots move only after the session\'s link to its task was written', async () => {
    const link = gate<void>()
    m.linking.set('s1', link.wait)
    m.proxy!.call.mockResolvedValue({ mode: 'plan' })
    const change = changeModeOnHost(before, 's1', 'plan', {})
    await vi.waitFor(() => expect(m.proxy!.call).toHaveBeenCalledTimes(1))
    // A link written after the move put the session back in the slot of the mode it started in.
    expect(m.slots).toEqual([])
    link.open()
    await change
    expect(m.slots.map((s) => s.slice(1))).toEqual([['s1', 'bypass', 'plan']])
  })

  it('whoever waits for the line goes on once no change is in it', async () => {
    const first = gate<unknown>()
    m.proxy!.call.mockImplementationOnce(() => first.wait)
    const a = changeModeOnHost(before, 's1', 'plan', {})
    let settled = false
    const waiting = modeChangesSettled('s1').then(() => { settled = true })
    await vi.waitFor(() => expect(m.proxy!.call).toHaveBeenCalledTimes(1))
    expect(settled).toBe(false)
    first.open({ mode: 'plan' })
    await a
    await waiting
    expect(settled).toBe(true)
    // An empty line is no wait.
    await modeChangesSettled('s1')
  })
})

/**
 * 2026-12-25 (review 2). The page waits 15 s for a mode change (web/src/api/client.ts). A second
 * change asked a second after the first waited for the first to end and only then began a wait of
 * its own: the page gave up at 15 s, and the host took the change at about 20. With no deadline of
 * its own, one call that hung held every later change of the session for the link's whole minute.
 * The clock here is the test's own: each step of it is named, and what it sets off is waited for.
 */
describe('each mode change has its own time, from the moment it was asked', () => {
  const before = { claudeSessionId: 's1', mode: 'bypass' } as never

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 0 })
  })

  it('is under the page\'s own wait', () => {
    expect(MODE_CHANGE_WAIT_MS).toBeLessThan(15_000)
    expect(HAND_OVER_WAIT_MS).toBeLessThan(MODE_CHANGE_WAIT_MS)
  })

  it('a host is given what is left of that time to answer in', async () => {
    m.proxy!.call.mockResolvedValue({ mode: 'plan' })
    await changeModeOnHost(before, 's1', 'plan', {})
    expect(m.proxy!.call.mock.calls[0]![3]).toBe(MODE_CHANGE_WAIT_MS)
  })

  it('a change still in line when its time runs out is not sent, is said so, and is not sent later either', async () => {
    const first = gate<unknown>()
    m.proxy!.call.mockImplementationOnce(() => first.wait)
    m.proxy!.call.mockResolvedValue({ mode: 'bypass' })
    const a = changeModeOnHost(before, 's1', 'plan', {})
    await until(() => expect(m.proxy!.call).toHaveBeenCalledTimes(1))
    vi.advanceTimersByTime(1_000)
    const second = changeModeOnHost(before, 's1', 'bypass', {})
    const b = second.then(() => null, (e: unknown) => e as SessionControlError)
    // Its own 12 s are over, and the first is still unanswered.
    vi.advanceTimersByTime(MODE_CHANGE_WAIT_MS)
    const err = await b
    expect(err).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    expect(err!.message).toMatch(/was not sent and nothing was changed/)
    expect(Date.now()).toBe(1_000 + MODE_CHANGE_WAIT_MS)
    first.open({ mode: 'plan' })
    expect(await a).toMatchObject({ mode: 'plan' })
    await modeChangesSettled('s1')
    // The line is free now, and the change that was given up still never goes.
    expect(asked()).toEqual(['plan'])
  })

  it('a change whose turn comes with too little time left for an answer is not sent: never a second wait of its own', async () => {
    const first = gate<unknown>()
    m.proxy!.call.mockImplementationOnce(() => first.wait)
    const a = changeModeOnHost(before, 's1', 'plan', {}).catch((e: unknown) => e)
    await until(() => expect(m.proxy!.call).toHaveBeenCalledTimes(1))
    vi.advanceTimersByTime(1_000)
    const b = changeModeOnHost(before, 's1', 'bypass', {}).then(() => null, (e: unknown) => e as SessionControlError)
    // The first call hung for its whole time: the link gives up on it at 12 s.
    vi.advanceTimersByTime(11_000)
    const lost = new Error('request timed out after 12000 ms')
    first.fail(lost)
    // Sent and not answered: not confirmed, in the sentence a person reads.
    expect(await a).toMatchObject({ statusCode: 409, extra: { code: 'host_mode_unconfirmed' } })
    const err = await b
    expect(err).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    // Answered at 12 s, with a second of its own time left: it never began a wait of its own.
    expect(Date.now()).toBe(12_000)
    expect(asked()).toEqual(['plan'])
  })

  it('two changes in a hand-over that does not end are both answered inside their own time', async () => {
    // The real wait resolves false at its limit (host-handover.ts handOverEnded).
    m.pending.set('s1', (waitMs) => new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), waitMs) }))
    m.proxy!.call.mockRejectedValue(notReady())
    const a = changeModeOnHost(before, 's1', 'plan', {}).then(() => null, (e: unknown) => e)
    await until(() => expect(m.waits).toHaveLength(1))
    vi.advanceTimersByTime(1_000)
    const b = changeModeOnHost(before, 's1', 'bypass', {}).then(() => null, (e: unknown) => e)
    // The first one's wait for the hand-over ends at 10 s; its host is asked all the same and holds no session of it.
    vi.advanceTimersByTime(9_000)
    expect(await a).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    // The second has 3 s of its 12 left: 1 for the hand-over, 2 for its host to answer in.
    await until(() => expect(m.waits).toHaveLength(2))
    expect(m.waits).toEqual([['s1', HAND_OVER_WAIT_MS], ['s1', 1_000]])
    vi.advanceTimersByTime(1_000)
    expect(await b).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    expect(Date.now()).toBe(11_000)
    expect(m.proxy!.call.mock.calls.map((c) => c[3])).toEqual([2_000, 2_000])
  })
})

describe('a mode saved before the session was its host\'s, told to the host once it has the session', () => {
  /** The session as it started on its host: in Plan. */
  const started = { claudeSessionId: 's1', mode: 'plan' } as never
  /** The same, started in Bypass. */
  const startedLoose = { claudeSessionId: 's1', mode: 'bypass' } as never
  /**
   * The tell as its caller makes it (providers/host-saved-mode.ts tellHostSavedMode): the saved
   * mode, the mode the start named (undefined when it named none) and whether this server is sure
   * that nobody picked since on another way.
   */
  const tell = (saved: SessionMode, launch: SessionMode | undefined, sure = true) => tellSavedModeOnHost('s1', saved, { launch, host: 'devbox', sure })
  /** This server's row before the host's own row came: the seed's, which says the saved mode itself. */
  const seedRow = (saved: SessionMode): void => { m.rows.set('s1', { claudeSessionId: 's1', mode: saved }); m.landed.delete('s1') }
  /** The host's own row of the session came to this server, saying `mode`. */
  const hostRow = (mode: SessionMode): void => { m.rows.set('s1', { claudeSessionId: 's1', mode, judge: 'host' }); m.landed.add('s1') }

  it('goes to the host while it is still the last pick, and the mark goes with it', async () => {
    markModeUntold('s1')
    seedRow('bypass')
    m.proxy!.call.mockResolvedValue({ mode: 'bypass' })
    expect(await tell('bypass', 'plan')).toBe('told')
    expect(asked()).toEqual(['bypass'])
    // The task's slots move from the mode the session started in, not from this server's copy of the row.
    expect(m.slots).toHaveLength(1)
    expect(m.slots[0]!.slice(1)).toEqual(['s1', 'plan', 'bypass'])
    expect(modeIsUntold('s1')).toBe(false)
  })

  it('is not told when no mode was saved', async () => {
    seedRow('bypass')
    expect(await tell('bypass', 'plan')).toBe('superseded')
    expect(m.proxy!.call).not.toHaveBeenCalled()
  })

  it('a tell the host did not take leaves the mark standing, for its caller to try again', async () => {
    markModeUntold('s1')
    seedRow('bypass')
    m.proxy!.call.mockRejectedValueOnce(notReady()).mockResolvedValue({ mode: 'bypass' })
    await expect(tell('bypass', 'plan')).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    expect(modeIsUntold('s1')).toBe(true)
    expect(await tell('bypass', 'plan')).toBe('told')
    expect(modeIsUntold('s1')).toBe(false)
  })

  it('a session taken back from its host is not told: the mark stays for this server\'s own next start', async () => {
    markModeUntold('s1')
    seedRow('bypass')
    m.proxy = null
    expect(await tell('bypass', 'plan')).toBe('taken-back')
    expect(modeIsUntold('s1')).toBe(true)
  })

  it('a session this server has no row of any more is not told, and the mark goes', async () => {
    markModeUntold('s1')
    expect(await tell('bypass', 'plan')).toBe('changed')
    expect(m.proxy!.call).not.toHaveBeenCalled()
    expect(modeIsUntold('s1')).toBe(false)
  })

  it('a mode changed later is the last pick from the moment it is asked: the mark goes before its host answers, and for good once the host took it', async () => {
    markModeUntold('s1')
    seedRow('bypass')
    const answer = gate<unknown>()
    m.proxy!.call.mockImplementationOnce(() => answer.wait)
    const later = changeModeOnHost(started, 's1', 'default', {})
    expect(modeIsUntold('s1')).toBe(false)
    // Its claim waits on that pick: it would come back only if the pick changed nothing.
    expect(savedModeBehindPick('s1')).toBe(true)
    expect(await tell('bypass', 'plan')).toBe('superseded')
    answer.open({ mode: 'default' })
    expect(await later).toMatchObject({ mode: 'default' })
    // Only the later pick reached the host: the person's last word stands.
    expect(asked()).toEqual(['default'])
    expect(modeIsUntold('s1')).toBe(false)
    expect(savedModeBehindPick('s1')).toBe(false)
  })

  // 2026-12-25 (review 2): started in Bypass, Auto saved, then Plan picked in the hand-over and
  // answered "nothing was changed". The mark was gone for good, and the session ran on in Bypass.
  it('a later pick that surely changed nothing gives the mark back, and a saved mode stricter than the one the session started in is told after it', async () => {
    markModeUntold('s1')
    seedRow('auto')
    m.proxy!.call.mockRejectedValueOnce(notReady()).mockResolvedValue({ mode: 'auto' })
    await expect(changeModeOnHost(startedLoose, 's1', 'plan', {})).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    expect(modeIsUntold('s1')).toBe(true)
    expect(savedModeBehindPick('s1')).toBe(false)
    expect(await tell('auto', 'bypass')).toBe('told')
    expect(asked()).toEqual(['plan', 'auto'])
    expect(modeIsUntold('s1')).toBe(false)
  })

  // 2026-12-25 (review 1): told after a later pick that failed, the saved Bypass became the mode of
  // a session that started in Plan and whose person had last asked for a stricter one.
  it('but a saved mode looser than the one the session started in is dropped then: a mode picked before the person\'s last word never loosens the session', async () => {
    markModeUntold('s1')
    seedRow('bypass')
    m.proxy!.call.mockRejectedValueOnce(notReady())
    await expect(changeModeOnHost(started, 's1', 'default', {})).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    expect(modeIsUntold('s1')).toBe(true)
    expect(await tell('bypass', 'plan')).toBe('superseded')
    expect(asked()).toEqual(['default'])
    expect(modeIsUntold('s1')).toBe(false)
  })

  // 2026-12-25 (review 3). A start that named no mode: the caller once passed this server's own
  // copy of the row in its place, and that copy says the saved mode itself until the host's row
  // comes. Bypass saved, then Plan picked in the hand-over and answered "nothing was changed":
  // Bypass was judged against Bypass, found no looser, and told. The mode not named stays unknown.
  it('a start whose mode this server does not know: only a saved Plan, which loosens nothing, is told after a later pick that changed nothing', async () => {
    for (const [saved, told] of [['plan', 'told'], ['accept', 'superseded'], ['bypass', 'superseded']] as const) {
      _resetHostJudgedModeForTesting()
      resetUntoldModesForTesting()
      m.proxy = { host: 'devbox', call: vi.fn() }
      markModeUntold('s1')
      // As the real caller has it: this server's row says the saved mode, and the start named none.
      seedRow(saved)
      m.proxy.call.mockRejectedValueOnce(notReady()).mockResolvedValue({ mode: saved })
      await expect(changeModeOnHost({ claudeSessionId: 's1', mode: saved } as never, 's1', 'default', {})).rejects.toMatchObject({ statusCode: 409 })
      expect(modeIsUntold('s1')).toBe(true)
      expect(await tell(saved, undefined), saved).toBe(told)
      expect(asked(), saved).toEqual(told === 'told' ? ['default', saved] : ['default'])
      expect(modeIsUntold('s1')).toBe(false)
    }
  })

  it('is not told after a later pick whose answer was lost: the host may have carried that one out', async () => {
    markModeUntold('s1')
    seedRow('auto')
    m.proxy!.call.mockRejectedValueOnce(new Error('host call timed out after 12000ms'))
    await expect(changeModeOnHost(startedLoose, 's1', 'plan', {})).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_mode_unconfirmed' } })
    expect(modeIsUntold('s1')).toBe(false)
    expect(await tell('auto', 'bypass')).toBe('superseded')
    expect(asked()).toEqual(['plan'])
  })

  // 2026-12-25 (review 3). Started in Default with Bypass saved; the first tell did not get through
  // and this server went away; Plan was picked on the phone, which reached the host directly; back
  // again, this server told the host Bypass, since its own mark still stood. The mark knows only
  // of picks made through this server: the host's row is read too, in the tell's own turn.
  it('the host\'s row says a mode that is neither the one the session started in nor the saved one: someone picked since, and the saved mode is never told', async () => {
    for (const sure of [true, false]) {
      resetUntoldModesForTesting()
      markModeUntold('s1')
      hostRow('plan')
      expect(await tell('bypass', 'default', sure)).toBe('changed')
      expect(m.proxy!.call).not.toHaveBeenCalled()
      // Its claim is over: no later try tells it either.
      expect(modeIsUntold('s1')).toBe(false)
      expect(await tell('bypass', 'default', sure)).toBe('superseded')
    }
  })

  it('when this server cannot be sure that nobody picked since, a saved mode that would loosen the session is not told: it waits for the host\'s row, and is given up once that row says the mode the session started in', async () => {
    markModeUntold('s1')
    seedRow('bypass')
    expect(await tell('bypass', 'plan', false)).toBe('wait')
    hostRow('plan')
    expect(await tell('bypass', 'plan', false)).toBe('unsure')
    expect(m.proxy!.call).not.toHaveBeenCalled()
    // The mark stands until its caller gives the saved mode up and says so.
    expect(modeIsUntold('s1')).toBe(true)
  })

  it('but one that does not loosen it is told all the same, and so is the mode the host already runs', async () => {
    markModeUntold('s1')
    hostRow('bypass')
    m.proxy!.call.mockResolvedValue({ mode: 'auto' })
    expect(await tell('auto', 'bypass', false)).toBe('told')
    expect(asked()).toEqual(['auto'])
    // A try whose answer was lost and that the host had taken: its row says the saved mode.
    markModeUntold('s1')
    hostRow('bypass')
    m.proxy!.call.mockResolvedValue({ mode: 'bypass' })
    expect(await tell('bypass', 'plan', false)).toBe('told')
    expect(asked()).toEqual(['auto', 'bypass'])
    expect(modeIsUntold('s1')).toBe(false)
  })

  it('a start that named no mode is judged by the host\'s row once it came: sure, the saved mode is told; not sure, only one that does not loosen it', async () => {
    markModeUntold('s1')
    hostRow('default')
    m.proxy!.call.mockResolvedValue({ mode: 'accept' })
    expect(await tell('accept', undefined, false)).toBe('unsure')
    expect(m.proxy!.call).not.toHaveBeenCalled()
    expect(await tell('accept', undefined, true)).toBe('told')
    expect(asked()).toEqual(['accept'])
  })

  it('of two later picks that both changed nothing, the last one gives the mark back', async () => {
    markModeUntold('s1')
    const first = gate<unknown>()
    const second = gate<unknown>()
    m.proxy!.call.mockImplementationOnce(() => first.wait).mockImplementationOnce(() => second.wait)
    const a = changeModeOnHost(startedLoose, 's1', 'plan', {}).catch((e: unknown) => e)
    const b = changeModeOnHost(startedLoose, 's1', 'default', {}).catch((e: unknown) => e)
    await vi.waitFor(() => expect(m.proxy!.call).toHaveBeenCalledTimes(1))
    first.fail(notReady())
    expect(await a).toMatchObject({ statusCode: 409 })
    await vi.waitFor(() => expect(m.proxy!.call).toHaveBeenCalledTimes(2))
    // A newer pick is still on its way: the first one's failure decided nothing.
    expect(modeIsUntold('s1')).toBe(false)
    second.fail(notReady())
    expect(await b).toMatchObject({ statusCode: 409 })
    expect(modeIsUntold('s1')).toBe(true)
  })

  it('and a later pick the host took after one it refused ends the saved mode\'s claim', async () => {
    markModeUntold('s1')
    m.proxy!.call.mockRejectedValueOnce(notReady()).mockResolvedValueOnce({ mode: 'default' })
    const a = changeModeOnHost(startedLoose, 's1', 'plan', {}).catch((e: unknown) => e)
    const b = changeModeOnHost(startedLoose, 's1', 'default', {})
    expect(await a).toMatchObject({ statusCode: 409 })
    expect(await b).toMatchObject({ mode: 'default' })
    expect(modeIsUntold('s1')).toBe(false)
    expect(savedModeBehindPick('s1')).toBe(false)
  })

  it('a later pick given up in line gives the mark back in that moment, and an earlier one the host then takes ends the claim again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 0 })
    markModeUntold('s1')
    const first = gate<unknown>()
    m.proxy!.call.mockImplementationOnce(() => first.wait)
    const a = changeModeOnHost(startedLoose, 's1', 'plan', {})
    await until(() => expect(m.proxy!.call).toHaveBeenCalledTimes(1))
    const b = changeModeOnHost(startedLoose, 's1', 'default', {}).then(() => null, (e: unknown) => e)
    expect(modeIsUntold('s1')).toBe(false)
    vi.advanceTimersByTime(MODE_CHANGE_WAIT_MS)
    // Given up by the clock: the mark is back before anything else runs.
    expect(modeIsUntold('s1')).toBe(true)
    expect(await b).toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    // The pick before it reaches the host after all: the host runs Plan, and the saved mode is not told over it.
    first.open({ mode: 'plan' })
    expect(await a).toMatchObject({ mode: 'plan' })
    expect(modeIsUntold('s1')).toBe(false)
  })
})

/**
 * The rule itself (savedModeVerdict), over every mode: what is told, what is dropped, and what is
 * never guessed. A new way to tell a looser mode without being sure fails here.
 */
describe('the rule a saved mode is told by', () => {
  const looser = (a: SessionMode, b: SessionMode | undefined): boolean => SESSION_MODE_IDS.indexOf(a) > Math.max(SESSION_MODE_IDS.indexOf(b as SessionMode), 0)
  const every = (run: (f: SavedModeFacts) => void): void => {
    for (const saved of SESSION_MODE_IDS) {
      for (const launch of [undefined, ...SESSION_MODE_IDS]) {
        for (const row of [undefined, ...SESSION_MODE_IDS]) {
          for (const sure of [true, false]) for (const givenBack of [true, false]) run({ saved, launch, row, sure, givenBack })
        }
      }
    }
  }

  it('never tells a mode looser than the one the session is known to be in, unless this server is sure nobody picked since and no later pick gave the mark back', () => {
    let told = 0
    every((f) => {
      if (savedModeVerdict(f) !== 'tell') return
      told++
      const current = f.row ?? f.launch
      if (looser(f.saved, current)) expect(f.sure && !f.givenBack, JSON.stringify(f)).toBe(true)
    })
    expect(told).toBeGreaterThan(0)
  })

  it('never tells over a mode on the host\'s row that nobody on this server asked for', () => {
    every((f) => {
      if (f.row === undefined || f.launch === undefined || f.row === f.launch || f.row === f.saved) return
      expect(savedModeVerdict(f), JSON.stringify(f)).toBe('changed')
    })
  })

  it('a mode the start did not name stays unknown: before the host\'s row comes, only Plan is told without being sure', () => {
    for (const saved of SESSION_MODE_IDS) {
      const f: SavedModeFacts = { saved, launch: undefined, row: undefined, sure: false, givenBack: false }
      expect(savedModeVerdict(f), saved).toBe(saved === 'plan' ? 'tell' : 'wait')
      expect(savedModeVerdict({ ...f, givenBack: true }), saved).toBe(saved === 'plan' ? 'tell' : 'dropped')
    }
  })

  it('names each case', () => {
    const f: SavedModeFacts = { saved: 'bypass', launch: 'default', row: undefined, sure: true, givenBack: false }
    // Right after the host answered the start: the person's last word, told.
    expect(savedModeVerdict(f)).toBe('tell')
    // Not sure, and the host's row has not come: later.
    expect(savedModeVerdict({ ...f, sure: false })).toBe('wait')
    // Not sure, and the host's row says the mode the session started in: given up.
    expect(savedModeVerdict({ ...f, sure: false, row: 'default' })).toBe('unsure')
    // The host's row says Plan, which nobody on this server asked for.
    expect(savedModeVerdict({ ...f, row: 'plan' })).toBe('changed')
    // The host already runs it: told again changes nothing, and ends the mark.
    expect(savedModeVerdict({ ...f, sure: false, row: 'bypass' })).toBe('tell')
    // A later pick that changed nothing gave the mark back: a looser saved mode is dropped, a stricter one told.
    expect(savedModeVerdict({ ...f, givenBack: true })).toBe('dropped')
    expect(savedModeVerdict({ saved: 'auto', launch: 'bypass', row: undefined, sure: false, givenBack: true })).toBe('tell')
  })
})
