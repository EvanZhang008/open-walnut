/**
 * A host op's dial whose time the machine slept in keeps the grace after the wake in its wait for the
 * link (one deadline with its own timer, lib/awake-deadline.ts awakeBudgetLeftMs), and a job read
 * that waits (a resumable poll) waits for a link on its way back within its own wait_ms, past the
 * 15 s dial (host-exec-jobs.ts readOn).
 *
 * 2026-12-17 17:33:46Z: two GET .../exec/<job>?wait_ms=20000 reads began in a dark wake about
 * 17:31:06, the Mac slept, and after the wake they answered 503 with 919 and 578 ms of their dial's
 * awake time left, 3 s before the link to the dev box came back; the dial's inner timer had the
 * grace, its wait loop did not.
 *
 * Real pieces: dial() and link() with a config naming the host, the pooled DaemonConnection and its
 * reconnect loop, a MockDaemon over a loopback WebSocket, the sleep ledger. Stand-ins: the reconnect's
 * dial (it fails as an unreachable host does until the test says), and the clocks (awake time and a
 * sleep are moved by the test: the wall clock jumps, the monotonic one moves only for awake time).
 *
 * MACHINE SAFETY: loopback sockets only; the mock daemon and the config are this test's own (a temp home).
 */
import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-dial-after-wake'))

import { CONFIG_FILE } from '../../../src/constants.js'
import { dial, type HostExecError } from '../../../src/core/hosts/host-exec.js'
import { __resetSleepLedgerForTest } from '../../../src/lib/sleep-ledger.js'
import { resetLinkTargetsForTest } from '../../../src/core/hosts/link.js'
import { DaemonConnection, setPooledConnectionForTest } from '../../../src/providers/daemon-connection.js'
import { clearReconnectCause, resetHostSignalForTest } from '../../../src/providers/daemon-reconnect-cause.js'
import { createMockDaemon, type MockDaemon } from '../../helpers/mock-daemon.js'

const HOST = 'pcwake'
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
  vi.restoreAllMocks()
  __resetSleepLedgerForTest(null)
})

const HOUR = 3_600_000

/**
 * The clocks as under Bun on macOS: `awake(ms)` moves both (time passed awake), `sleep(ms)` only the
 * wall clock (the monotonic one stops while the machine sleeps).
 */
function clocks(): { awake: (ms: number) => void; sleep: (ms: number) => void } {
  const realNow = Date.now.bind(Date)
  let wall = 0
  let mono = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + wall)
  __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => performance.now() + mono })
  return { awake: (ms) => { wall += ms; mono += ms }, sleep: (ms) => { wall += ms } }
}

type Priv = Record<string, (...a: unknown[]) => unknown> & { ws: unknown }

/** A pooled host network link that just dropped; each reconnect fails until `comeBack()`. */
async function droppedLink(): Promise<{ attempts: () => number; comeBack: () => void }> {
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
  p.dropSilentLink(p.ws)
  expect(conn.connected).toBe(false)
  return { attempts: () => attempts, comeBack: () => { back = true } }
}

const outcome = (p: Promise<unknown>) => p.then(() => 'sent', (e: HostExecError) => `refused ${e.status} ${e.code}`)

describe('a host dial across a sleep, and a job read that waits', () => {
  it('a dial with under a second of its awake time left when the machine slept waits the grace after the wake', async () => {
    const t = clocks()
    const { attempts, comeBack } = await droppedLink()
    const call = outcome(dial(HOST, 15_000))
    await vi.waitFor(() => expect(attempts()).toBe(1), { timeout: 5_000, interval: 20 })
    // A dark wake spends 14.4 s of the dial's time awake, then the machine sleeps an hour.
    t.awake(14_400)
    t.sleep(HOUR)
    // The wait loop's next look (within a second) is after the wake; the link comes back only after
    // the loop's next attempt after the wake fails too, seconds later.
    await vi.waitFor(() => expect(attempts()).toBe(2), { timeout: 10_000, interval: 20 })
    comeBack()
    expect(await call).toBe('sent')
  }, 40_000)

  it('a read waiting 25 s waits for the link past the 15 s dial; a plain dial still answers by its own time', async () => {
    const t = clocks()
    const { attempts, comeBack } = await droppedLink()
    const read = outcome(dial(HOST, 60_000, 'host-exec-v1', 'run commands', 25_000))
    const plain = outcome(dial(HOST, 60_000))
    await vi.waitFor(() => expect(attempts()).toBe(1), { timeout: 5_000, interval: 20 })
    // 16 s pass awake with the link still down: past the dial's 15 s, inside the read's 25 s.
    t.awake(16_000)
    expect(await plain).toBe('refused 503 host_offline')
    comeBack()
    expect(await read).toBe('sent')
  }, 40_000)
})
