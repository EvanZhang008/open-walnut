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
 * reconnect loop, a MockDaemon over a loopback WebSocket. Only the reconnect's dial is a stand-in:
 * it fails as an unreachable host does, then (when the test says) dials the MockDaemon.
 *
 * MACHINE SAFETY: loopback sockets only; the mock daemon and the config are this test's own (a temp home).
 */
import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-dial-link-back'))

import { CONFIG_FILE } from '../../../src/constants.js'
import { dial, type HostExecError } from '../../../src/core/hosts/host-exec.js'
import { resetLinkTargetsForTest } from '../../../src/core/hosts/link.js'
import { DaemonConnection, setPooledConnectionForTest } from '../../../src/providers/daemon-connection.js'
import { clearReconnectCause, noteHostSignal, resetHostSignalForTest } from '../../../src/providers/daemon-reconnect-cause.js'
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
})

type Priv = Record<string, (...a: unknown[]) => unknown> & { ws: unknown }

/**
 * A pooled host network link that was up and just dropped, its reconnect loop running. Each
 * reconnect fails as an unreachable machine does until `comeBack()`; then it dials the MockDaemon.
 */
async function droppedLink(): Promise<{ conn: DaemonConnection; attempts: () => number; comeBack: () => void }> {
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
    ;(conn as unknown as { _disconnectedSince: number })._disconnectedSince = Date.now() - 3 * 3_600_000
    noteHostSignal(Date.now(), 'network')
    expect(await outcome(dial(HOST, 15_000))).toBe('refused 503 host_offline')
    // Answered on the first failure: no second try within the call's time.
    expect(attempts()).toBe(1)
  }, 30_000)
})
