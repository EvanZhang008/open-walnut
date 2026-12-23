/**
 * A machine that woke for real (its display on) takes a host back from the cloud companion at once;
 * a dark wake waits until it turns full, TAKE_BACK_DARK_MS at most (src/core/leader/primary-leader.ts,
 * src/core/leader/machine-full-wake.ts).
 *
 * 2026-12-15: all six wakes of the day were lid openings (`Wake from ... [CDNVA]` in pmset's log), yet
 * the companion kept leading the dev host for 45 s after each, and that host's session calls only the
 * Mac answers (an inbox mark, a host command) were refused 26 s and 34 s after the wake while the Mac
 * was awake and linked. The dark wakes the wait is for (`DarkWake ... [CDNP]`) list no Graphics.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/constants.js', async () => {
  const { createMockConstants } = await import('../../helpers/mock-constants.js')
  return createMockConstants('walnut-leader-full-wake')
})
vi.mock('../../../src/core/leader/home-busy-health.js', () => ({
  noteHomeBusy: () => {}, noteHomeServed: () => {}, noteMoveNotTaken: () => {}, noteMoveTaken: () => {}, noteSwitchHeld: () => {}, noteSwitchConfirmed: () => {},
}))
vi.mock('../../../src/core/leader/switch/boot.js', () => ({ currentLeaderPermit: () => null }))

import { configureHostLeader, FULL_WAKE_LOOK_MS, TAKE_BACK_AWAKE_MS, TAKE_BACK_DARK_MS, _forgetTakeBackWaitsForTesting, _setMachineWakeForTesting } from '../../../src/core/leader/primary-leader.js'
import { parseLidSleeps, parseSystemState, wakeFrom, _setFullWakeForTesting, type FullWake } from '../../../src/core/leader/machine-full-wake.js'
import { __resetSleepLedgerForTest } from '../../../src/lib/sleep-ledger.js'
import { notifyOutwardDoorsOpened, setOutwardDoorChecker, _forgetDoorsOpenedListenersForTesting } from '../../../src/core/leader/switch/doors.js'
import { resetHomeMoveForTests } from '../../../src/core/home-move.js'

const FULL: FullWake = { full: true, capabilities: 'CPU Graphics Audio Network' }
const DARK: FullWake = { full: false, capabilities: 'CPU Network' }
/** A reading that failed this time (a timeout just after the wake): not full, asked again. */
const UNREAD: FullWake = { full: false, capabilities: '', unread: true }

/** Doors the test opens and closes (the write permission of a leader switch). */
function doors(initiallyOpen: boolean) {
  const d = { open: initiallyOpen }
  setOutwardDoorChecker((kind) => { if (!d.open) throw Object.assign(new Error('write permission not held'), { name: 'PermitNotHeld' }); void kind }, () => d.open)
  return d
}

afterEach(() => {
  vi.useRealTimers()
  setOutwardDoorChecker(null); _forgetDoorsOpenedListenersForTesting(); resetHomeMoveForTests()
  _forgetTakeBackWaitsForTesting(); _setMachineWakeForTesting(null); _setFullWakeForTesting(null); __resetSleepLedgerForTest(null)
  delete process.env.WALNUT_TAKE_BACK_AWAKE_MS
})

/** A host the companion leads (epoch 2) until a claim; `looks` counts the link's own way back in. */
function backupHost(opts: { ownWay?: boolean } = {}) {
  const sent: string[] = []
  let holder: 'backup' | 'primary' = 'backup'
  let epoch = 2
  const h = {
    sent,
    looks: 0,
    conn: {
      hostKey: 'devbox',
      send: async (cmd: string) => {
        sent.push(cmd)
        if (cmd === 'leader.claim') { holder = 'primary'; epoch++; return { ok: true, epoch } }
        return { ok: true, epoch, holder, since: Date.now() - 1_000 }
      },
    } as { hostKey: string; send: (cmd: string) => Promise<Record<string, unknown>>; retakeLead?: () => void },
  }
  if (opts.ownWay) h.conn.retakeLead = () => { h.looks++ }
  return h
}

/** Fake timers and a machine whose kernel says it woke `agoMs` ago; what macOS says of the wake is `says()`. */
function wokeAgo(agoMs: number, says: () => FullWake | undefined) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() })
  const woke = Date.now() - agoMs
  _setMachineWakeForTesting(async () => woke)
  let reads = 0
  _setFullWakeForTesting(async () => { reads++; return says() })
  return { reads: () => reads }
}

describe('what macOS says of the wake', () => {
  it('a full wake lists Graphics; a dark wake does not; a text with no capabilities line says nothing', () => {
    expect(parseSystemState('Current System Capabilities are: CPU Graphics Audio Network \nCurrent Power State: 4\n')).toEqual(FULL)
    expect(parseSystemState('Current System Capabilities are: CPU Network\nCurrent Power State: 4\n')).toEqual(DARK)
    expect(parseSystemState('Current System Capabilities are: CPU Disk Network GraphicsX\n')?.full).toBe(false)
    expect(parseSystemState('')).toBeUndefined()
    expect(parseSystemState('pmset: unknown option\n')).toBeUndefined()
  })

  it('a closed lid that sleeps the machine reads as about to sleep; an open lid, an outside display or no lid does not', () => {
    const ioreg = (closed: string, causesSleep: string) => `+-o IOPMrootDomain  <class IOPMrootDomain>\n    {\n      "AppleClamshellCausesSleep" = ${causesSleep}\n      "AppleClamshellState" = ${closed}\n    }\n`
    expect(parseLidSleeps(ioreg('Yes', 'Yes'))).toBe(true)
    expect(parseLidSleeps(ioreg('No', 'Yes'))).toBe(false)
    expect(parseLidSleeps(ioreg('Yes', 'No'))).toBe(false)
    expect(parseLidSleeps('')).toBe(false)
  })

  it('the display on with a closed lid that sleeps the machine (a dark wake an app lit up) is not full; a reading that failed this time is asked again; no pmset is for good', () => {
    const state = { ok: true as const, out: 'Current System Capabilities are: CPU Graphics Audio Network\n' }
    const lid = (closed: string) => ({ ok: true as const, out: `"AppleClamshellCausesSleep" = Yes\n"AppleClamshellState" = ${closed}\n` })
    expect(wakeFrom(state, lid('No'))).toEqual(FULL)
    expect(wakeFrom(state, lid('Yes'))).toMatchObject({ full: false, lidSleeps: true })
    expect(wakeFrom(state, { ok: false, never: false })).toMatchObject({ full: false, unread: true })
    expect(wakeFrom(state, { ok: false, never: true })).toEqual(FULL)
    expect(wakeFrom({ ok: false, never: false }, lid('No'))).toMatchObject({ full: false, unread: true })
    expect(wakeFrom({ ok: false, never: true }, lid('No'))).toBeUndefined()
    expect(wakeFrom({ ok: true, out: 'pmset: unknown option\n' }, lid('No'))).toBeUndefined()
  })
})

describe('a machine that woke for real takes a host back at once', () => {
  it('the lid opened 11 s ago (the display is on): the lead is claimed now, no wait', async () => {
    wokeAgo(11_000, () => FULL)
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'primary', epoch: 3, tookBackAt: expect.any(String) })
    expect(h.sent).toEqual(['leader.configure', 'leader.claim'])
  })

  it('a dark wake waits, and once the display comes on within the wait the link\'s own look goes before the wait ends', async () => {
    let says: FullWake = DARK
    wokeAgo(3_000, () => says)
    const h = backupHost({ ownWay: true })
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup', takeBackInMs: TAKE_BACK_DARK_MS - 3_000 })
    expect(h.sent).toEqual(['leader.configure'])
    await vi.advanceTimersByTimeAsync(TAKE_BACK_AWAKE_MS * 2)
    expect(h.looks).toBe(0)
    says = FULL
    await vi.advanceTimersByTimeAsync(FULL_WAKE_LOOK_MS + 10)
    expect(h.looks).toBe(1)
    // The link's round describes the Walnut again: the display is on, so the lead is claimed.
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'primary', epoch: 3 })
    // The end-of-wait look was dropped with it: no second look.
    await vi.advanceTimersByTimeAsync(TAKE_BACK_DARK_MS)
    expect(h.looks).toBe(1)
  })

  it('a link with no way of its own is described again by the look and claims once', async () => {
    let says: FullWake = DARK
    wokeAgo(3_000, () => says)
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup' })
    says = FULL
    await vi.advanceTimersByTimeAsync(FULL_WAKE_LOOK_MS + 10)
    await vi.waitFor(() => expect(h.sent).toEqual(['leader.configure', 'leader.configure', 'leader.claim']))
    await vi.advanceTimersByTimeAsync(TAKE_BACK_DARK_MS)
    expect(h.sent.filter((c) => c === 'leader.claim')).toHaveLength(1)
  })

  it('a machine that can never say (not macOS, no pmset) waits the whole wait and is asked no more', async () => {
    const m = wokeAgo(3_000, () => undefined)
    const h = backupHost({ ownWay: true })
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup' })
    await vi.advanceTimersByTimeAsync(FULL_WAKE_LOOK_MS * 5)
    expect(m.reads()).toBe(2)
    expect(h.looks).toBe(0)
    await vi.advanceTimersByTimeAsync(TAKE_BACK_AWAKE_MS)
    expect(h.looks).toBe(1)
  })

  it('a reading that failed (a timeout) is asked again, and a display that came on after it still takes the host back early', async () => {
    let says: FullWake = UNREAD
    const m = wokeAgo(3_000, () => says)
    const h = backupHost({ ownWay: true })
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup' })
    await vi.advanceTimersByTimeAsync(FULL_WAKE_LOOK_MS * 3)
    expect(m.reads()).toBe(4)
    expect(h.looks).toBe(0)
    says = FULL
    await vi.advanceTimersByTimeAsync(FULL_WAKE_LOOK_MS + 10)
    expect(h.looks).toBe(1)
  })

  it('a reading that keeps failing holds the host no longer than the plain wait', async () => {
    wokeAgo(3_000, () => UNREAD)
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup', takeBackInMs: TAKE_BACK_AWAKE_MS - 3_000 })
    await vi.advanceTimersByTimeAsync(TAKE_BACK_AWAKE_MS)
    await vi.waitFor(() => expect(h.sent).toEqual(['leader.configure', 'leader.configure', 'leader.claim']))
  })

  it('a wake that read as dark stays dark for a reading that fails later in it (the link came up again a minute on)', async () => {
    let says: FullWake = DARK
    wokeAgo(3_000, () => says)
    const h = backupHost({ ownWay: true })
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup' })
    await vi.advanceTimersByTimeAsync(60_000)
    says = UNREAD
    await vi.advanceTimersByTimeAsync(1_100)
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup' })
    expect(h.sent).not.toContain('leader.claim')
  })

  it('a display on while the write permission is closed claims nothing; the lead is taken back once the doors open', async () => {
    wokeAgo(3_000, () => FULL)
    const d = doors(false)
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup', epoch: 2 })
    expect(h.sent).toEqual(['leader.configure'])
    d.open = true
    notifyOutwardDoorsOpened()
    await vi.waitFor(() => expect(h.sent).toEqual(['leader.configure', 'leader.configure', 'leader.claim']))
  })

  it('doors that close while macOS is read (a switch began): no claim, taken back once they open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() })
    const woke = Date.now() - 3_000
    _setMachineWakeForTesting(async () => woke)
    const d = doors(true)
    _setFullWakeForTesting(async () => { d.open = false; return FULL })
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup', epoch: 2 })
    expect(h.sent).toEqual(['leader.configure'])
    _setFullWakeForTesting(async () => FULL)
    d.open = true
    notifyOutwardDoorsOpened()
    await vi.waitFor(() => expect(h.sent).toEqual(['leader.configure', 'leader.configure', 'leader.claim']))
  })

  it('a reader that throws counts as a failed reading: the wait stands', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() })
    const woke = Date.now() - 2_000
    _setMachineWakeForTesting(async () => woke)
    _setFullWakeForTesting(async () => { throw new Error('pmset failed') })
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup' })
    expect(h.sent).toEqual(['leader.configure'])
  })

  it('a dark wake polled by several hosts reads macOS once per second, not once per host', async () => {
    const m = wokeAgo(3_000, () => DARK)
    const hosts = ['a', 'b', 'c'].map((k) => { const h = backupHost({ ownWay: true }); h.conn.hostKey = k; return h })
    for (const h of hosts) await configureHostLeader(h.conn)
    expect(m.reads()).toBe(1)
    await vi.advanceTimersByTimeAsync(FULL_WAKE_LOOK_MS + 10)
    expect(m.reads()).toBe(2)
  })

  it('no wake known, or long ago: macOS is not asked at all', async () => {
    const m = wokeAgo(TAKE_BACK_DARK_MS + 60_000, () => DARK)
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'primary' })
    expect(m.reads()).toBe(0)
  })
})
