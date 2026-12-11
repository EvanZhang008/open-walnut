/**
 * A host network link that goes silent while walnut-net keeps the connection it rides is held,
 * not closed (src/providers/net-link-hold.ts), and closed at once when walnut-net dials another
 * connection or holds none.
 *
 * 2026-12-11 on a shuttle's Wi-Fi (the Mac's walnut-net log and the dev box's): at 17:59:04Z and
 * 18:01:32Z a 3 s read probe closed the link to clouddev in 19 to 20 s outages that walnut-net's
 * connection rode out on both machines. The redial rode that same connection and waited out the
 * outage, then a handshake: the link came back 11 s and 9 s after the network did.
 *
 * Real pieces: DaemonConnection over a loopback WebSocket to a MockDaemon, through a proxy that can
 * go silent and come back; walnut-net's answer (which connection it holds) is the test's.
 *
 * MACHINE SAFETY: loopback sockets only; the mock daemon and the proxy are this test's own.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-net-hold'))

const walnutNet = vi.hoisted(() => ({ conn: 7 as number | null | undefined, asked: 0 }))
vi.mock('../../src/core/hosts/net-link.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/hosts/net-link.js')>()),
  netPeerConnection: async () => { walnutNet.asked += 1; return walnutNet.conn },
}))

import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { startSilentLinkProxy } from '../helpers/silent-link-proxy.js'
import { NET_HOLD_POLL_MS } from '../../src/providers/net-link-hold.js'

let daemon: MockDaemon
beforeAll(async () => { daemon = await createMockDaemon() })
afterAll(async () => { await daemon.stop() })
afterEach(() => { walnutNet.conn = 7; walnutNet.asked = 0 })

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A host network machine's link that rode walnut-net's connection 7 when it came up. */
async function netLink(host: string) {
  const conn = new DaemonConnection(host, { hostname: '127.0.0.1', via: 'net' } as never)
  const proxy = await startSilentLinkProxy(daemon.port)
  await conn.connectDirect(`ws://127.0.0.1:${proxy.port}`)
  const priv = conn as unknown as { _netDialled: string | null; _netRodeConn: number | null }
  priv._netDialled = 'peer-endpoint-id'
  priv._netRodeConn = 7
  return { conn, proxy, done: async () => { conn.disconnect(); await proxy.close() } }
}

/** Until nothing came on the link for 600 ms: the replies to the pushes after a connect would answer the probe. */
async function wireQuiet(conn: DaemonConnection): Promise<void> {
  let last = conn.heardBytes
  let quietSince = Date.now()
  for (const until = Date.now() + 15_000; Date.now() < until;) {
    await sleep(50)
    if (conn.heardBytes !== last) { last = conn.heardBytes; quietSince = Date.now() } else if (Date.now() - quietSince >= 600) return
  }
  throw new Error('the link never went quiet')
}

/** Until `cond` holds, looked at every 50 ms; false when `polls` looks pass without it. */
async function until(cond: () => boolean, polls: number): Promise<boolean> {
  for (let i = 0; i < polls; i++) { if (cond()) return true; await sleep(50) }
  return cond()
}

describe('a silent host network link while walnut-net keeps its connection', () => {
  it('is held through an outage, its callers hear "no answer" at once, and it carries work again when the network is back', async () => {
    const { conn, proxy, done } = await netLink('netbox')
    try {
      await wireQuiet(conn)
      // An outage the connection rides out: what is sent meanwhile arrives once it ends (QUIC sends it
      // again), as the proxy's slow path delivers every chunk 6 s late, in order, closing nothing.
      proxy.setMode('slow', { delayMs: 6_000, bytesPerSec: 1e9, latencyOnly: true })
      expect(await conn.probeLiveness(300)).toBe(false)
      // Two looks at walnut-net while the outage lasts: still connection 7, so the link stays.
      expect(await until(() => walnutNet.asked >= 2, 200)).toBe(true)
      expect(conn.connected).toBe(true)
      proxy.setMode('pass')
      proxy.drain()
      expect(await conn.send('fs.ls', { path: '/' }, 15_000).then(() => 'answered', (e: Error) => e.message)).toBe('answered')
      expect(conn.connected).toBe(true)
    } finally { await done() }
  }, 30_000)

  it('is closed at the next look once walnut-net holds another connection (it dialled fresh after a sleep)', async () => {
    const { conn, proxy, done } = await netLink('netbox2')
    try {
      await wireQuiet(conn)
      proxy.setMode('blackhole')
      await sleep(300)
      expect(await conn.probeLiveness(300)).toBe(false)
      expect(await until(() => walnutNet.asked >= 1, 200)).toBe(true)
      expect(conn.connected).toBe(true)
      walnutNet.conn = 9
      // The next look (one poll away) sees connection 9: the redial rides it.
      expect(await until(() => !conn.connected, Math.ceil((NET_HOLD_POLL_MS * 3) / 50))).toBe(true)
    } finally { await done() }
  }, 30_000)

  it('is closed at once when walnut-net holds no connection to the machine, or cannot say', async () => {
    for (const [host, answer] of [['netbox3', null], ['netbox4', undefined]] as const) {
      walnutNet.conn = answer
      const { conn, proxy, done } = await netLink(host)
      try {
        await wireQuiet(conn)
        proxy.setMode('blackhole')
        await sleep(300)
        expect(await conn.probeLiveness(300)).toBe(false)
        expect(await until(() => !conn.connected, 100)).toBe(true)
      } finally { await done() }
    }
  }, 30_000)
})
