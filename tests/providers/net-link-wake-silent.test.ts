/**
 * After this machine wakes, a host network link whose main socket answers no ping is closed within
 * NET_WAKE_SILENT_MAX_MS (src/providers/net-link-hold.ts, daemon-connection.ts startProbe), whatever
 * keeps it: bytes on its other sockets, or walnut-net still naming the connection it rode.
 *
 * 2026-12-15 03:19Z: after a wake the Mac's link to a dev box answered nothing for 30 s. Five checks
 * found it silent and kept it ("otherSocketHeard": a lane on walnut-net's fresh connection heard
 * bytes), until QUIC's idle timeout closed it at 03:19:58.9; the redial then took 0.6 s.
 *
 * Real pieces: a DaemonConnection to a MockDaemon over a loopback WebSocket, through a proxy that goes
 * silent, and the signal's own recheck. walnut-net is a stand-in: it always names connection 7, the
 * one the link rode (so a hold would keep it), and the lane is a stand-in that hears bytes all along.
 * Where a case says so, this Mac's own sending or its relay's silence is a stand-in too.
 *
 * MACHINE SAFETY: loopback sockets only; the mock daemon and the proxy are this test's own.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/core/hosts/net-link.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/hosts/net-link.js')>()),
  netPeerConnection: async () => 7,
}))

import { DaemonConnection, recheckQuietLinks, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'
import { noteHostSignal, resetHostSignalForTest } from '../../src/providers/daemon-reconnect-cause.js'
import { NET_WAKE_SILENT_MAX_MS } from '../../src/providers/net-link-hold.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { startSilentLinkProxy, type SilentLinkProxy } from '../helpers/silent-link-proxy.js'

let daemon: MockDaemon
const cleanups: Array<() => Promise<void> | void> = []
beforeAll(async () => { daemon = await createMockDaemon() })
afterAll(async () => { await daemon.stop() })
afterEach(async () => {
  setPooledConnectionForTest('pcwake', null)
  for (const c of cleanups.splice(0).reverse()) await c()
  resetHostSignalForTest()
})

/** A host network link up through a proxy, riding walnut-net's connection 7. */
async function netLink(): Promise<{ conn: DaemonConnection; proxy: SilentLinkProxy }> {
  const conn = new DaemonConnection('pcwake', { hostname: '127.0.0.1', via: 'net' } as never)
  const proxy = await startSilentLinkProxy(daemon.port)
  await conn.connectDirect(`ws://127.0.0.1:${proxy.port}`)
  Object.assign(conn as unknown as Record<string, unknown>, { _netDialled: 'e'.repeat(64), _netRodeConn: 7 })
  setPooledConnectionForTest('pcwake', conn)
  cleanups.push(async () => { conn.disconnect(); await proxy.close() })
  return { conn, proxy }
}

/** This machine wakes: the signal is noted and its recheck runs, as host-wake-signal.ts does. */
function wake(): number {
  const at = Date.now()
  noteHostSignal(at, 'wake')
  void recheckQuietLinks({ quietMs: 0, deadlineMs: 3_000, signalNoted: true })
  return at
}

/** How long a test watches for the close. Unfixed, the first link stays up until the ping loop's 45 s, the second until the hold's 45 s: both past it. */
const WATCH_MS = 25_000
/** Resolves with the time the link closed, or null if it is still up after `ms`. */
function closedWithin(conn: DaemonConnection, ms: number): Promise<number | null> {
  return new Promise((resolve) => {
    const until = Date.now() + ms
    const look = () => {
      if (!conn.connected) return resolve(Date.now())
      if (Date.now() >= until) return resolve(null)
      setTimeout(look, 50)
    }
    look()
  })
}

describe('a host network link silent after a wake', () => {
  it('kept only by its other sockets\' bytes, it is closed at the bound, not at QUIC\'s 30 s', async () => {
    const { conn, proxy } = await netLink()
    // A lane on walnut-net's fresh connection hears bytes all along.
    ;(conn as unknown as { laneHeardAt: () => number }).laneHeardAt = () => Date.now()
    proxy.setMode('blackhole')
    const at = wake()
    const closed = await closedWithin(conn, WATCH_MS)
    expect(closed).not.toBeNull()
    // Judged at the bound (one more ping first), not at the first verdict.
    expect(closed! - at).toBeGreaterThanOrEqual(NET_WAKE_SILENT_MAX_MS - 250)
  }, 40_000)

  it('held because walnut-net still names its connection, it is closed at the bound, not after 45 s', async () => {
    const { conn, proxy } = await netLink()
    proxy.setMode('blackhole')
    wake()
    expect(await closedWithin(conn, WATCH_MS)).not.toBeNull()
  }, 40_000)

  it('kept because this Mac is still sending on it, it is closed at the bound all the same', async () => {
    const { conn, proxy } = await netLink()
    // This Mac's own upload on the link (busySending): before the bound it keeps the link, past it nothing does.
    ;(conn as unknown as { busySending: () => boolean }).busySending = () => true
    proxy.setMode('blackhole')
    const at = wake()
    const closed = await closedWithin(conn, WATCH_MS)
    expect(closed).not.toBeNull()
    expect(closed! - at).toBeGreaterThanOrEqual(NET_WAKE_SILENT_MAX_MS - 250)
  }, 40_000)

  it('kept because its relay (this machine\'s own daemon) answers nothing either, it is closed at the bound all the same', async () => {
    const { conn, proxy } = await netLink()
    // The relay check never answers: no proof the far side is gone before the bound, none needed past it.
    ;(conn as unknown as { relayWatch: () => () => boolean }).relayWatch = () => () => false
    proxy.setMode('blackhole')
    wake()
    expect(await closedWithin(conn, WATCH_MS)).not.toBeNull()
  }, 40_000)
})
