/**
 * Under the leader switch's write permission a host is taken back from the cloud companion's backup
 * lead only once this server may act (src/core/leader/primary-leader.ts configureHostLeader): a
 * restart that boots waiting (its earlier handover still runs out at the witnesses) describes the
 * Walnut to the host but sends no `leader.claim`, so the host never follows a leader whose permit
 * record does not stand; the claim goes the moment the doors open. With no permit it claims at once,
 * as before. And no host link can reach configureHostLeader before the permit's checker is there:
 * the server's boot awaits the permit (which registers the checker before it asks the witnesses)
 * before it opens any daemon link.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

vi.mock('../../../src/constants.js', async () => {
  const { createMockConstants } = await import('../../helpers/mock-constants.js')
  return createMockConstants('walnut-leader-claim-permit')
})
vi.mock('../../../src/core/leader/home-busy-health.js', () => ({
  noteHomeBusy: () => {}, noteHomeServed: () => {}, noteMoveNotTaken: () => {}, noteMoveTaken: () => {}, noteSwitchHeld: () => {}, noteSwitchConfirmed: () => {},
}))
vi.mock('../../../src/core/leader/switch/boot.js', () => ({ currentLeaderPermit: () => null }))

import { configureHostLeader, takeBackAwakeMs, takeBackWaitMs, TAKE_BACK_AWAKE_MS, TAKE_BACK_DARK_MS, _forgetTakeBackWaitsForTesting, _setMachineWakeForTesting } from '../../../src/core/leader/primary-leader.js'
import { __resetSleepLedgerForTest, noteSleepSinceLastLook } from '../../../src/lib/sleep-ledger.js'
import { notifyOutwardDoorsOpened, setOutwardDoorChecker, _forgetDoorsOpenedListenersForTesting } from '../../../src/core/leader/switch/doors.js'
import { resetHomeMoveForTests } from '../../../src/core/home-move.js'
import { _setFullWakeForTesting } from '../../../src/core/leader/machine-full-wake.js'

/** A dark wake, whatever machine runs the test (a macOS runner with its display on would read full). */
const darkWake = () => _setFullWakeForTesting(async () => ({ full: false, capabilities: 'CPU Network' }))

afterEach(() => {
  setOutwardDoorChecker(null); _forgetDoorsOpenedListenersForTesting(); resetHomeMoveForTests()
  _forgetTakeBackWaitsForTesting(); _setMachineWakeForTesting(null); _setFullWakeForTesting(null); __resetSleepLedgerForTest(null); delete process.env.WALNUT_TAKE_BACK_AWAKE_MS
})

/** A host whose leader book says the companion's backup leads it (epoch 2), until a claim. */
function backupHost() {
  const sent: string[] = []
  let holder: 'backup' | 'primary' = 'backup'
  let epoch = 2
  return {
    sent,
    conn: {
      hostKey: 'devbox',
      send: async (cmd: string) => {
        sent.push(cmd)
        if (cmd === 'leader.claim') { holder = 'primary'; epoch++; return { ok: true, epoch } }
        return { ok: true, epoch, holder, since: Date.now() - 1_000 }
      },
    },
  }
}

describe('taking a host back from the companion\'s backup lead', () => {
  it('with no permit: claims at once, as before', async () => {
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'primary', epoch: 3 })
    expect(h.sent).toEqual(['leader.configure', 'leader.claim'])
  })

  it('while this server may not act: no claim; the host stays with the backup until the doors open, then it is taken back once', async () => {
    let open = false
    setOutwardDoorChecker((kind) => { if (!open) throw Object.assign(new Error('write permission not held'), { name: 'PermitNotHeld' }); void kind }, () => open)
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup', epoch: 2 })
    expect(h.sent).toEqual(['leader.configure'])
    // A second connect while still waiting subscribes once (one key per host).
    await configureHostLeader(h.conn)
    expect(h.sent).toEqual(['leader.configure', 'leader.configure'])
    // The permission stands: the doors open, and the lead is taken back.
    open = true
    notifyOutwardDoorsOpened()
    await vi.waitFor(() => expect(h.sent).toEqual(['leader.configure', 'leader.configure', 'leader.configure', 'leader.claim']))
    notifyOutwardDoorsOpened()
    expect(h.sent.filter((c) => c === 'leader.claim')).toHaveLength(1)
  })
})

// 2026-12-08: a closed laptop on battery woke for 4 to 22 s about every minute. In one such dark
// wake the server took a host back from the companion (01:35:18Z) and the machine slept again 8 s
// later: that host's calls went to a sleeping leader until the companion took over at 01:36:33Z.
describe('a machine that just woke takes a host back only once it stayed awake', () => {
  /** This machine's two clocks: `sleep` moves the wall clock only, `run` both, with a look at them each second as the server's own probe takes. */
  const clock = { wall: 1_796_700_000_000, mono: 9_000 }
  const run = (ms: number) => { for (let left = ms; left > 0; left -= 1_000) { const step = Math.min(left, 1_000); clock.wall += step; clock.mono += step; noteSleepSinceLastLook() } }
  const sleep = (ms: number) => { clock.wall += ms }
  const fakeClocks = () => { clock.wall = 1_796_700_000_000; clock.mono = 9_000; __resetSleepLedgerForTest({ now: () => clock.wall, monoNow: () => clock.mono }); _setMachineWakeForTesting(async () => undefined); darkWake() }

  it('a dark wake of 10 s: the Walnut is described, the lead is not claimed, and the next dark wake does not claim either', async () => {
    fakeClocks()
    const h = backupHost()
    run(60_000)
    sleep(70_000)
    run(10_000)
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup', epoch: 2 })
    expect(h.sent).toEqual(['leader.configure'])
    // Asleep again, and another short wake a minute later.
    sleep(65_000)
    run(8_000)
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup', epoch: 2 })
    expect(h.sent.filter((c) => c === 'leader.claim')).toEqual([])
  })

  // Each pair is seconds asleep, then seconds awake for maintenance: short and long wakes, after short and long sleeps.
  it('a Mac left idle: none of its maintenance wakes takes the host back, however long one lasts', async () => {
    fakeClocks()
    const h = backupHost()
    run(60_000)
    for (const [slept, awake] of [[2, 45], [180, 45], [600, 45], [300, 160], [240, 45], [420, 45], [360, 45], [900, 150], [900, 80]]) {
      sleep(slept! * 1_000)
      // The kernel tells every wake; the ledger leaves out a sleep under 5 s (the first one).
      const woke = clock.wall
      _setMachineWakeForTesting(async () => woke)
      for (let left = awake!; left > 0; left -= 15) { run(Math.min(left, 15) * 1_000); await configureHostLeader(h.conn) }
    }
    expect(h.sent.filter((c) => c === 'leader.claim')).toEqual([])
  })

  it('a Mac that works on with its display off is no maintenance wake: it leads again after the longer wait', async () => {
    fakeClocks()
    const h = backupHost()
    run(60_000)
    sleep(600_000)
    run(TAKE_BACK_DARK_MS - 5_000)
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup', takeBackInMs: expect.any(Number) })
    run(6_000)
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'primary', epoch: 3 })
  })

  it('a machine whose wake cannot be told: once it stayed awake for the wait, the lead is taken back', async () => {
    fakeClocks()
    _setFullWakeForTesting(async () => undefined)
    const h = backupHost()
    run(60_000)
    sleep(600_000)
    run(10_000)
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup' })
    run(TAKE_BACK_AWAKE_MS - 15_000)
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup' })
    run(6_000)
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'primary', epoch: 3 })
    expect(h.sent).toEqual(['leader.configure', 'leader.configure', 'leader.configure', 'leader.claim'])
  })

  /** Real clocks with a sleep of 70 s that just ended, and a wait of `ms`. */
  const justWoke = (ms: number) => {
    process.env.WALNUT_TAKE_BACK_AWAKE_MS = String(ms)
    darkWake()
    const real = Date.now.bind(Date)
    let slept = 0
    __resetSleepLedgerForTest({ now: () => real() + slept, monoNow: () => real() })
    noteSleepSinceLastLook()
    slept += 70_000
  }
  /** Resolves once `ms` of real time passed. */
  const past = async (ms: number) => { const at = Date.now() + ms; await vi.waitFor(() => expect(Date.now()).toBeGreaterThanOrEqual(at), { timeout: ms + 3_000, interval: 25 }) }

  it('the look planned for the end of the wait goes the link\'s own way, once per wake, however often the host connects meanwhile', async () => {
    justWoke(300)
    const h = backupHost()
    let looks = 0
    const conn = { ...h.conn, retakeLead: () => { looks++ } }
    expect(await configureHostLeader(conn)).toMatchObject({ holder: 'backup', takeBackInMs: expect.any(Number) })
    await configureHostLeader(conn)
    await configureHostLeader(conn)
    await past(700)
    expect(looks).toBe(1)
    // The link's round then describes the Walnut again: awake long enough now, the lead is claimed.
    expect(await configureHostLeader(conn)).toMatchObject({ holder: 'primary', epoch: 3 })
    expect(h.sent).toEqual(['leader.configure', 'leader.configure', 'leader.configure', 'leader.configure', 'leader.claim'])
    await past(400)
    expect(looks).toBe(1)
  })

  it('a link with no way of its own (a test double) is described again by the look, and claims once', async () => {
    justWoke(300)
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup' })
    await past(900)
    expect(h.sent).toEqual(['leader.configure', 'leader.configure', 'leader.claim'])
  })

  it('a server started in a dark wake saw no sleep itself: the kernel\'s wake time still holds the claim', async () => {
    fakeClocks()
    run(5_000)
    const woke = clock.wall - 8_000
    _setMachineWakeForTesting(async () => woke)
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup', takeBackInMs: TAKE_BACK_DARK_MS - 8_000 })
    expect(h.sent).toEqual(['leader.configure'])
    run(TAKE_BACK_DARK_MS)
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'primary' })
  })

  it('the later of the two wakes counts, and a wake time that cannot be read changes nothing', async () => {
    fakeClocks()
    run(60_000)
    sleep(70_000)
    run(10_000)
    // The kernel's reading is older than the ledger's: the ledger's holds.
    const longAgo = clock.wall - 500_000
    _setMachineWakeForTesting(async () => longAgo)
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup' })
    _setMachineWakeForTesting(async () => { throw new Error('sysctl failed') })
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup' })
    expect(h.sent.filter((c) => c === 'leader.claim')).toEqual([])
  })

  it('a machine that knows of no wake (a server on a dev box) claims at once, as before; the wait can be turned off and is never longer than itself', async () => {
    fakeClocks()
    run(5_000)
    _setMachineWakeForTesting(async () => undefined)
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'primary', epoch: 3 })
    expect(takeBackWaitMs(1_000, undefined, 30_000)).toBe(0)
    expect(takeBackWaitMs(10_000, 4_000, 30_000)).toBe(24_000)
    expect(takeBackWaitMs(34_000, 4_000, 30_000)).toBe(0)
    // The clock was set back as the machine woke: the wake reads as in the future.
    expect(takeBackWaitMs(4_000, 60_000, 30_000)).toBe(30_000)
    expect(takeBackAwakeMs(undefined)).toBe(TAKE_BACK_AWAKE_MS)
    expect(takeBackAwakeMs('0')).toBe(0)
    expect(takeBackAwakeMs('nonsense')).toBe(TAKE_BACK_AWAKE_MS)
  })

  it('just woke and not allowed to act yet (the write permission): no claim; allowed while still inside the wait: still no claim', async () => {
    fakeClocks()
    run(60_000)
    sleep(70_000)
    run(5_000)
    let open = false
    setOutwardDoorChecker(() => { if (!open) throw Object.assign(new Error('write permission not held'), { name: 'PermitNotHeld' }) }, () => open)
    const h = backupHost()
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'backup' })
    open = true
    notifyOutwardDoorsOpened()
    await vi.waitFor(() => expect(h.sent).toEqual(['leader.configure', 'leader.configure']))
    expect(h.sent.filter((c) => c === 'leader.claim')).toEqual([])
    run(TAKE_BACK_DARK_MS)
    expect(await configureHostLeader(h.conn)).toMatchObject({ holder: 'primary' })
  })
})

// The link's half: the host nudges (`leader-lost`) every few seconds while the companion leads.
describe('the link while this machine waits out its wake (read from the source)', () => {
  const link = fs.readFileSync(path.resolve(__dirname, '../../../src/providers/daemon-connection.ts'), 'utf8')

  it('a nudge inside the wait starts nothing, and the planned look and a nudge after it go the same way: the journal first', () => {
    const handler = link.slice(link.indexOf("if (event.ev === 'leader-lost') {"))
    const body = handler.slice(0, handler.indexOf('\n      }\n'))
    expect(body.indexOf('if (Date.now() < this.leadWaitsUntil) return')).toBeGreaterThan(-1)
    expect(body.indexOf('if (Date.now() < this.leadWaitsUntil) return')).toBeLessThan(body.indexOf('this.retakeLead()'))
    const retake = link.slice(link.indexOf('private retakeLead(): void {'))
    expect(retake.slice(0, retake.indexOf('\n  }\n'))).toMatch(/this\.offlineDrainDue = true\s+this\.refreshLeader\(\)/)
    expect(link).toMatch(/retakeLead: \(\) => this\.retakeLead\(\),/)
    expect(link).toMatch(/this\.leadWaitsUntil = lead\?\.takeBackInMs \? Date\.now\(\) \+ lead\.takeBackInMs : 0/)
  })
})

describe('the boot order: the permit\'s checker is there before any daemon link', () => {
  const src = (rel: string) => fs.readFileSync(path.resolve(__dirname, '../../../src', rel), 'utf8')

  it('startServer awaits the permit boot before it loads the daemon links or starts its own daemon\'s lane', () => {
    const server = src('web/server.ts')
    const boot = server.slice(server.indexOf('export async function startServer('))
    const permit = boot.indexOf('leaderPermitHandle = await leaderPermitAtBoot(')
    expect(permit).toBeGreaterThan(0)
    for (const opens of ["import('../providers/daemon-connection.js')", "import('../core/hosts/link.js')", 'bootPrimaryLocalDaemonLane(', "import('../core/hosts/host-warmup.js')"]) {
      const at = boot.indexOf(opens)
      expect(at, opens).toBeGreaterThan(permit)
    }
  })

  it('the permit runtime registers the checker before it first asks the witnesses', () => {
    const rt = src('core/leader/switch/runtime.ts')
    const start = rt.indexOf('export async function startPermitRuntime(')
    const checker = rt.indexOf('setOutwardDoorChecker(', start)
    expect(checker).toBeGreaterThan(start)
    expect(rt.indexOf('await acquire(', start)).toBeGreaterThan(checker)
    expect(rt.indexOf('await acquireInstanceLock(', start)).toBeGreaterThan(checker)
  })
})
