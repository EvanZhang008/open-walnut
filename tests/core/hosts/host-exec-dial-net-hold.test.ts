/**
 * A host_exec while a host network link that went silent after a network change is being judged:
 * first its confirm window, then held while walnut-net keeps the connection it rides
 * (net-link-hold.ts). The dial's check hears 'judging' (not 'silent'), so the call waits within its
 * own 15 s for the hold's end and goes through, on the same link when it answers again, or on the
 * redial when walnut-net holds another connection.
 *
 * 2026-12-17 03:09Z, 22 s after the Mac's full wake: a network change at 03:09:32, the link to the
 * dev box silent from 03:09:30, confirmed at :38 and held until :48, redialled by :50.6. host_exec
 * calls checked in that time were refused 503 host_offline 'silent' at once (03:09:39 and :47Z).
 *
 * Real pieces: dial() and link() with a config naming the host, the pooled DaemonConnection, its
 * check, its confirm window, its hold, its close and its reconnect loop, a MockDaemon over loopback
 * WebSockets through a proxy that goes silent. Stand-ins: walnut-net's answer (which connection it
 * holds), and the redial (straight to the MockDaemon, as walnut-net's new connection would carry it).
 *
 * MACHINE SAFETY: loopback sockets only; the mock daemon, the proxy and the config are this test's own.
 */
import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-dial-net-hold'))

/** walnut-net's connection to the machine: the one the link rode (7) until `switchAfter` looks, then `then`. */
const walnutNet = vi.hoisted(() => ({ asked: 0, switchAfter: Infinity, then: 9 as number | null }))
vi.mock('../../../src/core/hosts/net-link.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/hosts/net-link.js')>()),
  netPeerConnection: async () => { walnutNet.asked += 1; return walnutNet.asked > walnutNet.switchAfter ? walnutNet.then : 7 },
}))

import { CONFIG_FILE } from '../../../src/constants.js'
import { dial, type HostExecError } from '../../../src/core/hosts/host-exec.js'
import { resetLinkTargetsForTest } from '../../../src/core/hosts/link.js'
import { DaemonConnection, recheckQuietLinks, setPooledConnectionForTest } from '../../../src/providers/daemon-connection.js'
import { clearReconnectCause, noteHostSignal, resetHostSignalForTest } from '../../../src/providers/daemon-reconnect-cause.js'
import { createMockDaemon, type MockDaemon } from '../../helpers/mock-daemon.js'
import { startSilentLinkProxy } from '../../helpers/silent-link-proxy.js'

const HOSTS = ['pchold1', 'pchold2', 'pchold3', 'pchold4', 'pchold5']
let daemon: MockDaemon
const cleanups: Array<() => Promise<void> | void> = []

beforeAll(async () => {
  daemon = await createMockDaemon()
  fs.writeFileSync(CONFIG_FILE, `version: 1\nhosts:\n${HOSTS.map((h) => `  ${h}:\n    transport: net\n    hostname: 127.0.0.1\n`).join('')}`)
  resetLinkTargetsForTest()
})
afterAll(async () => { await daemon.stop() })
afterEach(async () => {
  for (const h of HOSTS) setPooledConnectionForTest(h, null)
  for (const c of cleanups.splice(0).reverse()) await c()
  for (const h of HOSTS) clearReconnectCause(h)
  resetHostSignalForTest()
  walnutNet.asked = 0
  walnutNet.switchAfter = Infinity
})

type Priv = Record<string, (...a: unknown[]) => unknown>
const outcome = (p: Promise<unknown>) => p.then(() => 'sent', (e: HostExecError) => `refused ${e.status} ${String(e.data?.quietLink)}`)

/** A host network machine's pooled link that rode walnut-net's connection 7, its redial counted. */
async function heldLink(host: string) {
  const conn = new DaemonConnection(host, { hostname: '127.0.0.1', via: 'net' } as never)
  const proxy = await startSilentLinkProxy(daemon.port)
  await conn.connectDirect(`ws://127.0.0.1:${proxy.port}`)
  ;(conn as unknown as { hasCapability: () => boolean }).hasCapability = () => true
  const priv = conn as unknown as Priv & { _netDialled: string | null; _netRodeConn: number | null }
  priv._netDialled = 'peer-endpoint-id'
  priv._netRodeConn = 7
  setPooledConnectionForTest(host, conn)
  cleanups.push(async () => { conn.disconnect(); await proxy.close() })
  const redials = { n: 0 }
  vi.spyOn(priv, 'reconnect').mockImplementation(async () => {
    redials.n += 1
    await priv.dialDirect(`ws://127.0.0.1:${daemon.port}`)
  })
  return { conn, proxy, redials }
}

describe('a host_exec while a silent host network link is confirmed and held after a network change', () => {
  it('waits for the hold, and goes through on the redial once walnut-net holds another connection', async () => {
    const { conn, proxy, redials } = await heldLink(HOSTS[0])
    // The hold's first look at walnut-net still sees the link's connection, the next one another.
    walnutNet.switchAfter = 1
    proxy.setMode('blackhole')
    // The network changes: the signal is noted and its recheck runs, as host-wake-signal.ts does.
    noteHostSignal(Date.now(), 'network')
    void recheckQuietLinks({ quietMs: 0, deadlineMs: 3_000, signalNoted: true })
    expect(await outcome(dial(HOSTS[0], 15_000))).toBe('sent')
    expect(redials.n).toBe(1)
    expect(conn.connected).toBe(true)
  }, 40_000)

  it('waits for the hold, and goes through on the same link once it answers again', async () => {
    const { conn, proxy, redials } = await heldLink(HOSTS[1])
    // An outage walnut-net's connection rides out: what is sent meanwhile arrives once it ends (QUIC
    // sends it again), as the slow path delivers every chunk late, in order, closing nothing.
    proxy.setMode('slow', { delayMs: 20_000, bytesPerSec: 1e9, latencyOnly: true })
    noteHostSignal(Date.now(), 'network')
    void recheckQuietLinks({ quietMs: 0, deadlineMs: 3_000, signalNoted: true })
    const call = outcome(dial(HOSTS[1], 15_000))
    // The network is back while the link is held (the dial still waits): its pong ends the hold.
    const held = vi.waitFor(() => { if (walnutNet.asked < 1) throw new Error('not held yet') }, { timeout: 10_000, interval: 50 })
    await held
    proxy.setMode('pass')
    proxy.drain()
    expect(await call).toBe('sent')
    expect(redials.n).toBe(0)
    expect(conn.connected).toBe(true)
  }, 40_000)

  it('a link that went quiet with no wake or network change (its host down while this machine is awake) is refused silent at once, not waited on', async () => {
    const { conn, proxy, redials } = await heldLink(HOSTS[2])
    // Quiet 30 s, as a host gone dark leaves it: the dial's check asks it.
    const recheck = conn.recheckQuiet.bind(conn)
    conn.recheckQuiet = (o) => {
      const old = Date.now() - 30_000
      Object.assign(conn as unknown as Record<string, number>, { lastPongAt: old, _lastFrameAt: old, _lastMainByteAt: old })
      return recheck(o)
    }
    proxy.setMode('blackhole')
    // Answered by its check's own time (3 s): the wrong path waits the dial's whole 15 s, past this
    // test's own time, and says 'holding' or 'judging'. The hold can run 45 s and is no wake's.
    expect(await outcome(dial(HOSTS[2], 15_000))).toBe('refused 503 silent')
    expect(redials.n).toBe(0)
  }, 13_000)

  it('after a wake, walnut-net still on the old connection: the dial waits through the hold to its wake bound and goes on the redial', async () => {
    // The hold ends at its wake bound (net-wake-silence.ts), not at a look of walnut-net: a dial
    // checked right at that bound waits for the close and the redial, never refused a moment before.
    const { conn, proxy, redials } = await heldLink(HOSTS[3])
    proxy.setMode('blackhole')
    noteHostSignal(Date.now(), 'wake')
    void recheckQuietLinks({ quietMs: 0, deadlineMs: 3_000, signalNoted: true })
    expect(await outcome(dial(HOSTS[3], 15_000))).toBe('sent')
    expect(redials.n).toBe(1)
    expect(conn.connected).toBe(true)
  }, 40_000)

  it('after a network change, a hold longer than the call may wait on it is refused silent at its cap', async () => {
    // walnut-net keeps the old connection and the network never comes back: the hold runs to its
    // 45 s of silence, and a read that may wait 25 s for the link stops waiting on it at the cap.
    const { proxy, redials } = await heldLink(HOSTS[4])
    proxy.setMode('blackhole')
    noteHostSignal(Date.now(), 'network')
    void recheckQuietLinks({ quietMs: 0, deadlineMs: 3_000, signalNoted: true })
    expect(await outcome(dial(HOSTS[4], 60_000, 'host-exec-v1', 'run commands', 25_000))).toBe('refused 503 silent')
    expect(redials.n).toBe(0)
  }, 40_000)
})
