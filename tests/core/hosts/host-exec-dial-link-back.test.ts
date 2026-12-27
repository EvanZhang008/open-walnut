/**
 * dial (src/core/hosts/host-exec.ts dialOn, src/core/hosts/dial-wait.ts): a host op that meets the
 * host's link on its way back waits for the next reconnect within its own dial time, instead of
 * answering 503 host_offline the moment one reconnect attempt fails. A host away for long still
 * answers at once, and one that never comes back answers by the dial's deadline.
 *
 * 2026-12-14/15: host_exec calls from Mac sessions failed on the first failed reconnect after a wake
 * (17:34:15, 03:19:30, 03:19:59, 06:29:25Z), inside their own 15 s dial time; the link was up a
 * second or a few later.
 *
 * Real pieces: dial() and link() with a config naming the host, the pooled DaemonConnection and its
 * reconnect loop, a MockDaemon over a loopback WebSocket, the sleep ledger and the link's awake down
 * clock. Stand-ins: the reconnect's dial (it fails as an unreachable host does, then, when the test
 * says, dials the MockDaemon), a host's door (door-daemon-link.ts, when a test gives one), a sleep (the
 * wall clock jumps, the monotonic one does not), and a standing cause where a test says one.
 *
 * MACHINE SAFETY: loopback sockets only; the mock daemon and the config are this test's own (a temp home).
 */
import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-dial-link-back'))
const doorState = vi.hoisted(() => ({ door: null as null | object }))
// The host's door, when a test gives one: what door_daemon_calls finds while the daemon link is down.
vi.mock('../../../src/core/hosts/door-daemon-link.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/hosts/door-daemon-link.js')>()
  return {
    ...real,
    doorWhenNoDaemonLink: async (h: string) => doorState.door ?? real.doorWhenNoDaemonLink(h),
    linkOrDoor: async (h: string) => doorState.door ?? real.linkOrDoor(h),
  }
})

import { CONFIG_FILE } from '../../../src/constants.js'
import { DoorDaemonLink } from '../../../src/core/hosts/door-daemon-link.js'
import { dial, type HostExecError } from '../../../src/core/hosts/host-exec.js'
import { __resetSleepLedgerForTest } from '../../../src/lib/sleep-ledger.js'
import { resetLinkTargetsForTest } from '../../../src/core/hosts/link.js'
import { clearDaemonSwap, expectDaemonSwap } from '../../../src/providers/daemon-drain-resend.js'
import { UPDATE_REDIAL_FOR_MS, UPDATE_REDIAL_MS } from '../../../src/providers/daemon-reconnect-cause.js'
import { DaemonConnection, setPooledConnectionForTest } from '../../../src/providers/daemon-connection.js'
import { clearReconnectCause, getReconnectCause, noteHostSignal, recordReconnectCause, resetHostSignalForTest } from '../../../src/providers/daemon-reconnect-cause.js'
import { createMockDaemon, type MockDaemon } from '../../helpers/mock-daemon.js'

const HOST = 'pcback'
let daemon: MockDaemon
const cleanups: Array<() => Promise<void> | void> = []

beforeAll(async () => {
  daemon = await createMockDaemon()
  fs.writeFileSync(CONFIG_FILE, `version: 1\nhosts:\n  ${HOST}:\n    transport: net\n    hostname: 127.0.0.1\n`)
  resetLinkTargetsForTest()
})
afterAll(async () => { await daemon.stop() })
afterEach(async () => {
  setPooledConnectionForTest(HOST, null)
  for (const c of cleanups.splice(0).reverse()) await c()
  clearReconnectCause(HOST)
  resetHostSignalForTest()
  doorState.door = null
  vi.restoreAllMocks()
  __resetSleepLedgerForTest(null)
})

const HOUR = 3_600_000
/** This machine sleeps `ms` when asked: the wall clock (Date.now) jumps, the monotonic one does not, as under Bun on macOS. */
function sleeper(): (ms: number) => void {
  const realNow = Date.now.bind(Date)
  let off = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + off)
  __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => performance.now() })
  return (ms) => { off += ms }
}

type Priv = Record<string, (...a: unknown[]) => unknown> & { ws: unknown }

/**
 * A pooled host network link that was up and just dropped, its reconnect loop running. Each
 * reconnect fails as an unreachable machine does until `comeBack()`; then it dials the MockDaemon.
 */
async function droppedLink(o: { updating?: boolean } = {}): Promise<{ conn: DaemonConnection; attempts: () => number; comeBack: () => void }> {
  const conn = new DaemonConnection(HOST, { hostname: '127.0.0.1', via: 'net' } as never)
  await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
  ;(conn as unknown as { hasCapability: () => boolean }).hasCapability = () => true
  setPooledConnectionForTest(HOST, conn)
  cleanups.push(() => conn.disconnect())
  let attempts = 0
  let back = false
  const p = conn as unknown as Priv
  vi.spyOn(p, 'reconnect').mockImplementation(async () => {
    attempts += 1
    if (!back) throw new Error(`${HOST} is not online on the host network: this machine could not reach it`)
    await p.dialDirect(`ws://127.0.0.1:${daemon.port}`)
  })
  if (o.updating) {
    // The host's update was announced while the link was up (a link that comes up ends it).
    expectDaemonSwap(`daemon:${HOST}`)
    cleanups.push(() => clearDaemonSwap(`daemon:${HOST}`))
  }
  // The link drops (its socket closes): the loop schedules its first redial.
  p.dropSilentLink(p.ws)
  expect(conn.connected).toBe(false)
  return { conn, attempts: () => attempts, comeBack: () => { back = true } }
}

const outcome = (p: Promise<unknown>) => p.then(() => 'sent', (e: HostExecError) => `refused ${e.status} ${e.code}`)

describe('a host op whose link is on its way back', () => {
  it('waits for the loop\'s next attempt within its dial time and goes through; many waiting calls dial no more than the loop', async () => {
    const { conn, attempts, comeBack } = await droppedLink()
    // Five calls at once: the first reconnect (joined by all) fails, and the link comes back for the
    // attempt the loop schedules after it. No call dials on its own while it waits.
    const calls = Array.from({ length: 5 }, () => outcome(dial(HOST, 15_000)))
    await vi.waitFor(() => expect(attempts()).toBe(1), { timeout: 5_000, interval: 20 })
    comeBack()
    expect(await Promise.all(calls)).toEqual(Array(5).fill('sent'))
    expect(conn.connected).toBe(true)
    expect(attempts()).toBe(2)
  }, 30_000)

  it('a link whose next attempt is due after the call\'s time answers at once, with no dial of its own', async () => {
    const { attempts } = await droppedLink()
    // The first attempt (the one the call joins) fails; the loop's next one is due past 3 s.
    expect(await outcome(dial(HOST, 3_000))).toBe('refused 503 host_offline')
    expect(attempts()).toBe(1)
  }, 30_000)

  it('a host down for hours answers at once after a wake or network change too', async () => {
    const { conn, attempts } = await droppedLink()
    // Down three hours awake (the window reads awake time, DaemonConnection.disconnectedAwakeMs).
    const c = conn as unknown as { _disconnectedSince: number; _awakeDown: { downMs: number } }
    c._disconnectedSince = Date.now() - 3 * HOUR
    c._awakeDown.downMs = 3 * HOUR
    noteHostSignal(Date.now(), 'network')
    expect(await outcome(dial(HOST, 15_000))).toBe('refused 503 host_offline')
    // Answered on the first failure: no second try within the call's time.
    expect(attempts()).toBe(1)
  }, 30_000)

  it('a link dropped just before a sleep is waited for right after the wake', async () => {
    const sleep = sleeper()
    const { attempts, comeBack } = await droppedLink()
    // The machine sleeps an hour with the link down: on the wall clock it is long down, awake it is not.
    sleep(HOUR)
    const call = outcome(dial(HOST, 15_000))
    await vi.waitFor(() => expect(attempts()).toBe(1), { timeout: 5_000, interval: 20 })
    comeBack()
    expect(await call).toBe('sent')
    expect(attempts()).toBe(2)
  }, 30_000)

  it('a sleep while the call waits leaves it the rest of its awake time', async () => {
    const sleep = sleeper()
    const { attempts, comeBack } = await droppedLink()
    const call = outcome(dial(HOST, 15_000))
    await vi.waitFor(() => expect(attempts()).toBe(1), { timeout: 5_000, interval: 20 })
    sleep(HOUR)
    comeBack()
    expect(await call).toBe('sent')
  }, 30_000)

  it('a host away for its own update is dialled every half second, and one still away at the call\'s end says the call may go again', async () => {
    const { conn, attempts, comeBack } = await droppedLink({ updating: true })
    // The first redial is due in UPDATE_REDIAL_MS, not the loop's 2 s.
    expect(conn.reconnectAt! - Date.now()).toBeLessThanOrEqual(UPDATE_REDIAL_MS)
    // 3 s of a call hold several attempts (one, at 2 s, without the update).
    const e = await dial(HOST, 3_000).then(() => null, (err: HostExecError) => err)
    expect(e).toMatchObject({ status: 503, code: 'host_offline', data: { hostUpdating: true } })
    expect(e!.message).toContain('is updating its Walnut server')
    expect(attempts()).toBeGreaterThanOrEqual(3)
    const call = outcome(dial(HOST, 15_000))
    comeBack()
    expect(await call).toBe('sent')
    expect(conn.hostUpdating).toBe(false)
  }, 30_000)

  it('a host away for longer than an update takes is away: no call is told to go again', async () => {
    const { conn } = await droppedLink({ updating: true })
    ;(conn as unknown as { _awakeDown: { downMs: number } })._awakeDown.downMs = UPDATE_REDIAL_FOR_MS
    const e = await dial(HOST, 3_000).then(() => null, (err: HostExecError) => err)
    expect(e).toMatchObject({ status: 503, code: 'host_offline' })
    expect(e!.data.hostUpdating).toBeUndefined()
  }, 30_000)

  it('a host with a door answers there at once while its link comes back (door_daemon_calls)', async () => {
    await droppedLink()
    const door = Object.assign(Object.create(DoorDaemonLink.prototype) as object, { hasCapability: () => true })
    doorState.door = door
    expect(await dial(HOST, 15_000)).toBe(door)
  }, 30_000)

  it('a link back up that answers no check is refused as silent at once, not waited on', async () => {
    const { conn, attempts, comeBack } = await droppedLink()
    let checks = 0
    ;(conn as unknown as { recheckQuiet: () => Promise<string> }).recheckQuiet = async () => { checks += 1; return 'silent' }
    const call = dial(HOST, 15_000).then(() => 'sent', (e: HostExecError) => `refused ${e.status} ${String(e.data?.quietLink)}`)
    await vi.waitFor(() => expect(attempts()).toBe(1), { timeout: 5_000, interval: 20 })
    comeBack()
    expect(await call).toBe('refused 503 silent')
    expect(checks).toBe(1)
  }, 30_000)

  it('a link that stops coming back on a standing cause answers with that cause', async () => {
    const { attempts } = await droppedLink()
    const call = dial(HOST, 15_000).then(() => 'sent', (e: HostExecError) => e.message)
    // The attempt fails and its cause is recorded; it is a standing one (as a changed host key's is).
    await vi.waitFor(() => expect(attempts()).toBe(1), { timeout: 5_000, interval: 20 })
    await vi.waitFor(() => expect(getReconnectCause(HOST)).toBeDefined(), { timeout: 5_000, interval: 20 })
    recordReconnectCause(HOST, { ...getReconnectCause(HOST)!, summary: 'Host key verification failed.', kind: 'host_key', standing: true })
    expect(await call).toContain('its last connect failed: Host key verification failed.')
    expect(attempts()).toBe(1)
  }, 30_000)
})
