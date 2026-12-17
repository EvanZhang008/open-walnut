/**
 * A host network machine whose dial failed says why in words every surface can act on.
 *
 * 2026-11-04: an offline PC read "WebSocket connection failed: ECONNRESET (host=home-pc,
 * url=ws://127.0.0.1:59788)", which the classifier filed as "daemon", so Settings said "The
 * session daemon on home-pc did not start". walnut-net opens the forward port before it dials,
 * and drops the connection when the dial fails, so the socket only ever says "reset". The fix
 * asks walnut-net whether it holds a live link to the machine (net-link.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ status: null as unknown, throws: false, caps: [] as string[], sent: [] as string[], recheck: { sent: true, refreshed: 1 } as unknown }))
vi.mock('../../../src/core/hosts/link.js', () => ({
  link: async () => ({
    hasCapability: (c: string) => net.caps.includes(c),
    send: async (cmd: string) => {
      net.sent.push(cmd)
      if (net.throws) throw new Error('daemon not answering')
      if (cmd === 'net.recheck') return net.recheck
      if (cmd !== 'net.status') throw new Error(`unexpected ${cmd}`)
      return net.status
    },
  }),
}))

import { _resetNetSignalLooksForTest, explainNetDialFailure, netNetworkChanged, netPeerConnection, netPeerLinked, netWakeLook } from '../../../src/core/hosts/net-link.js'
import { netLinkUp } from '../../../src/core/net/net-link-up.js'
import { classifyHostConnectError } from '../../../src/core/sessions/host-connect-hint.js'

const ME = '9eff3d7c349c234826b2ac2449a0ba93335b2cfa'
const RESET = new Error('WebSocket connection failed: ECONNRESET (host=home-pc, url=ws://127.0.0.1:59788)')
const peer = (link?: Record<string, unknown>) => ({ node: { peers: [{ id: 'someone-else', link: { path: 'direct' } }, { id: ME, ...(link ? { link } : {}) }] } })

beforeEach(() => { net.status = null; net.throws = false; net.caps = []; net.sent = []; net.recheck = { sent: true, refreshed: 1 }; _resetNetSignalLooksForTest() })

describe('netPeerLinked', () => {
  it('a live link (direct or through a relay) is true; no link, path none or no peer row is false', async () => {
    net.status = peer({ path: 'direct' })
    expect(await netPeerLinked(ME)).toBe(true)
    net.status = peer({ path: 'relay' })
    expect(await netPeerLinked(ME)).toBe(true)
    net.status = peer()
    expect(await netPeerLinked(ME)).toBe(false)
    net.status = peer({ path: 'none' })
    expect(await netPeerLinked(ME)).toBe(false)
    net.status = { node: { peers: [] } }
    expect(await netPeerLinked(ME)).toBe(false)
  })

  // 2026-12-11, a shuttle's Wi-Fi: a link whose path had died read as linked for about 30 s (QUIC's
  // idle timeout), so a dial that failed over it was explained as "reachable, but the Walnut server
  // there did not answer". walnut-net 0.3.3 says `live: false` once the connection hears nothing.
  it('a link that went quiet (live: false) is not linked; an older walnut-net that says no live is judged by its path', async () => {
    net.status = peer({ path: 'relay', live: false, quietMs: 6100, quietBoundMs: 5350 })
    expect(await netPeerLinked(ME)).toBe(false)
    net.status = peer({ path: 'relay', live: true, quietMs: 300 })
    expect(await netPeerLinked(ME)).toBe(true)
    net.status = peer({ path: 'relay' })
    expect(await netPeerLinked(ME)).toBe(true)
  })

  // A silent Walnut link is held while walnut-net keeps the same connection (net-link-hold.ts):
  // a quiet connection is not closed, so through an outage the hold still sees its id, and only a
  // fresh connection (another id) or none ends the hold. Linked and held are two readings.
  it('a quiet connection is not linked, yet still names its connection for the hold', async () => {
    net.status = peer({ path: 'relay', live: false, conn: 7, quietMs: 9000, quietBoundMs: 6800 })
    expect(await netPeerLinked(ME)).toBe(false)
    expect(await netPeerConnection(ME)).toBe(7)
    net.status = peer({ path: 'none', conn: 7 })
    expect(await netPeerConnection(ME)).toBeNull()
  })

  it('every reader of a link uses the one rule (net-link-up.ts)', async () => {
    expect(netLinkUp({ path: 'direct' })).toBe(true)
    expect(netLinkUp({ path: 'relay', live: false })).toBe(false)
    expect(netLinkUp({ path: 'none' })).toBe(false)
    expect(netLinkUp({})).toBe(false)
    expect(netLinkUp(null)).toBe(false)
    const fs = await import('node:fs')
    const path = await import('node:path')
    const root = path.resolve(__dirname, '../../..')
    for (const f of ['src/core/hosts/net-link.ts', 'src/core/net/net-seen.ts', 'src/web/routes/hosts-net.ts']) {
      const src = fs.readFileSync(path.join(root, f), 'utf8')
      expect(src, f).toContain('netLinkUp(')
      expect(src, `${f} judges a link by its path by hand`).not.toMatch(/path !== 'none'/)
    }
  })

  it('walnut-net not running, or the daemon not answering, says nothing (null)', async () => {
    net.status = { node: null }
    expect(await netPeerLinked(ME)).toBeNull()
    net.throws = true
    expect(await netPeerLinked(ME)).toBeNull()
  })
})

describe('explainNetDialFailure', () => {
  it('no link to the machine: it is not online, which the classifier reads as unreachable, not the daemon', async () => {
    const err = await explainNetDialFailure(RESET, ME, 'home-pc', async () => false)
    expect(err.message).toBe('home-pc is not online on the host network: this machine could not reach it')
    expect(err.message).not.toContain('127.0.0.1')
    expect(classifyHostConnectError(err.message, '', ['home-pc']).kind).toBe('unreachable')
    // The socket's words alone were filed as the daemon's failure.
    expect(classifyHostConnectError(RESET.message, '', ['home-pc']).kind).toBe('daemon')
  })

  it('a live link and a reset on the same connection: its server did not take it (the daemon), never "is Walnut running"; a socket that ran out of time is a timeout', async () => {
    const err = await explainNetDialFailure(RESET, ME, 'home-pc', async () => true, { before: 4, connNow: async () => 4 })
    expect(err.message).toBe('Host network: home-pc is reachable, but its Walnut server did not take the connection (it may still be starting)')
    const c = classifyHostConnectError(err.message, '', ['home-pc'], { net: true })
    expect(c.kind).toBe('daemon')
    expect(`${err.message} ${c.hint}`).not.toMatch(/is Walnut running|Check that Walnut is running|not running/i)
    // 2026-12-11: a dial over a walnut-net connection that had died out of sight waited out its
    // 30 s, and a server running all along read "did not start" (tests/core/hosts/host-wake-words.test.ts).
    const slow = await explainNetDialFailure(new Error('Opening handshake has timed out'), ME, 'home-pc', async () => true)
    expect(slow.message).toBe('Host network: home-pc is reachable, but its Walnut server did not answer in time')
    expect(classifyHostConnectError(slow.message, '', ['home-pc']).kind).toBe('timeout')
  })

  it('says only what is shown: a connection that changed is the link\'s, a refusal is this machine\'s port, an HTTP answer is something running', async () => {
    const moved = await explainNetDialFailure(RESET, ME, 'home-pc', async () => true, { before: 4, connNow: async () => 5 })
    expect(moved.message).toBe('Host network: home-pc is reachable, but its connection changed while Walnut dialed; Walnut dials again')
    expect(classifyHostConnectError(moved.message, '', ['home-pc']).kind).toBe('unreachable')
    const refused = await explainNetDialFailure(new Error('connect ECONNREFUSED 127.0.0.1:59788'), ME, 'home-pc', async () => true)
    expect(refused.message).toBe('Host network: home-pc is reachable, but this machine\'s port to it was closed before the dial')
    expect(classifyHostConnectError(refused.message, '', ['home-pc']).kind).toBe('unreachable')
    const http = await explainNetDialFailure(new Error('Unexpected server response: 502'), ME, 'home-pc', async () => true)
    expect(http.message).toBe('Host network: home-pc is reachable, but what answered there was not its Walnut server (HTTP 502)')
    expect(classifyHostConnectError(http.message, '', ['home-pc']).kind).toBe('unknown')
    // No connection id before the dial (not read): a reset reads as the server not taking it, as before.
    const unread = await explainNetDialFailure(RESET, ME, 'home-pc', async () => true, { connNow: async () => 5 })
    expect(classifyHostConnectError(unread.message, '', ['home-pc']).kind).toBe('daemon')
    for (const e of [moved, refused, http, unread]) expect(e.message).not.toMatch(/is Walnut running|not running|did not start/i)
  })

  it('walnut-net cannot say: the error stays as it came, the same object', async () => {
    expect(await explainNetDialFailure(RESET, ME, 'home-pc', async () => null)).toBe(RESET)
    const err = await explainNetDialFailure('plain text', ME, 'home-pc', async () => null)
    expect(err.message).toBe('plain text')
  })

  it('a host named like a pattern word is no evidence: "daemon-box" offline is still unreachable', async () => {
    const err = await explainNetDialFailure(RESET, ME, 'daemon-box', async () => false)
    expect(classifyHostConnectError(err.message, '', ['daemon-box']).kind).toBe('unreachable')
  })
})

describe('netNetworkChanged', () => {
  it('tells this machine\'s walnut-net through its daemon when the daemon takes net.recheck', async () => {
    net.caps = ['net-v1', 'net-recheck-v1']
    expect(await netNetworkChanged()).toBe(true)
    expect(net.sent).toEqual(['net.recheck'])
    // An older walnut-net there is left alone by the daemon: not sent.
    _resetNetSignalLooksForTest()
    net.recheck = { sent: false, why: 'walnut-net is older than the network-change op' }
    expect(await netNetworkChanged()).toBe(false)
    expect(net.sent).toEqual(['net.recheck', 'net.recheck'])
  })

  // An address poll every 10 s, or loop stalls read as wakes, must not turn into a look at walnut-net
  // each time (each look that misses twice may end it).
  it('one look of a kind at a time, none within NET_SIGNAL_LOOK_MIN_MS of the last', async () => {
    net.caps = ['net-v1', 'net-recheck-v1', 'net-wake-check-v1']
    await netNetworkChanged()
    await netNetworkChanged()
    await netWakeLook()
    await netWakeLook()
    expect(net.sent).toEqual(['net.recheck', 'net.recheck'])
  })

  it('links redial on a new walnut-net only once it is up, and never for a look that ended nothing', async () => {
    net.caps = ['net-v1', 'net-wake-check-v1']
    let redials = 0
    net.recheck = { sent: false, restarted: true, ready: false }
    expect(await netWakeLook({ onRestarted: () => { redials++ } })).toEqual({ sent: false, restarted: true, ready: false })
    _resetNetSignalLooksForTest()
    net.recheck = { sent: false, why: 'walnut-net was replaced or is stopping, so it was not ended' }
    await netWakeLook({ onRestarted: () => { redials++ } })
    expect(redials).toBe(0)
    _resetNetSignalLooksForTest()
    net.recheck = { sent: false, restarted: true, ready: true }
    await netWakeLook({ onRestarted: () => { redials++ } })
    expect(redials).toBe(1)
    // An older daemon is never sent the wake's look (it would take it as a network change).
    _resetNetSignalLooksForTest()
    net.caps = ['net-v1', 'net-recheck-v1']
    expect(await netWakeLook()).toBeNull()
    expect(net.sent).toEqual(['net.recheck', 'net.recheck', 'net.recheck'])
  })

  it('an older daemon (no net-recheck-v1) is never sent a command it does not know, and a failure is no throw', async () => {
    net.caps = ['net-v1']
    expect(await netNetworkChanged()).toBe(false)
    expect(net.sent).toEqual([])
    net.caps = ['net-v1', 'net-recheck-v1']
    net.throws = true
    expect(await netNetworkChanged()).toBe(false)
  })
})
