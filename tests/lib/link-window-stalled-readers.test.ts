/**
 * Streams whose far reader stopped do not take a link's whole window from the others.
 *
 * A link is one ordered connection: once a piece sent later is acked, the bytes of a stalled
 * stream sent before it have reached the far side and are off the wire, though nobody acked
 * them. Before (link-window.ts counted every unacked byte), five streams through the daemon
 * whose readers stopped held 5 x 256 KB, past the 1 MiB link window, and every other stream of
 * the link went one piece per round trip until they closed.
 *
 * The streams here go the way a host server's page does: one server's endpoint, the daemon's
 * stream relay (stream-relay-core.ts), the other server's endpoint, frames delivered later than
 * they were sent and in order.
 */
import { describe, expect, it, vi } from 'vitest'
import type { Duplex } from 'node:stream'
import { createStreamRelay } from '../../src/providers/stream-relay-core.js'
import { createStreamEndpoint, type StreamEndpoint } from '../../src/lib/link-stream.js'
import { LinkWindow } from '../../src/lib/link-window.js'

const KB = 1024
const PIECE = 48 * KB

type Link = { name: string; ep: StreamEndpoint | null }

/** Follower and primary, each linked to one daemon; what the follower sent and was acked, per stream. */
function relayed() {
  const sent = new Map<string, number>()
  const acked = new Map<string, number>()
  /** The most each stream ever had sent and not acked. */
  const most = new Map<string, number>()
  const follower: Link = { name: 'follower', ep: null }
  const primary: Link = { name: 'primary', ep: null }
  const relay = createStreamRelay<Link>({
    send: (link, ev, data) => {
      if (link === follower && ev === 'stream-ack') acked.set(String(data.sid), (acked.get(String(data.sid)) ?? 0) + Number(data.n))
      queueMicrotask(() => link.ep?.handle({ ev, ...data }))
    },
    log: () => {},
  })
  const daemonGets = (from: Link) => (frame: Record<string, unknown>) => {
    if (from === follower && frame.cmd === 'stream.data') {
      const sid = String(frame.sid)
      sent.set(sid, (sent.get(sid) ?? 0) + Buffer.from(String(frame.d), 'base64').length)
      most.set(sid, Math.max(most.get(sid) ?? 0, (sent.get(sid) ?? 0) - (acked.get(sid) ?? 0)))
    }
    queueMicrotask(() => {
      const cmd = String(frame.cmd)
      if (cmd === 'stream.open') relay.open(from, frame.sid, from === follower ? primary : follower, { from: from.name, home: '/h' })
      else relay.frame(from, cmd.slice('stream.'.length), frame)
    })
  }
  const accepted: Duplex[] = []
  follower.ep = createStreamEndpoint({ send: daemonGets(follower), openTimeoutMs: 2_000 })
  primary.ep = createStreamEndpoint({ send: daemonGets(primary), openTimeoutMs: 2_000, accept: () => (s) => { accepted.push(s) } })
  return {
    follower, accepted, most,
    /** Bytes of the follower's stream `sid` sent and not acked now. */
    unacked: (sid: string) => (sent.get(sid) ?? 0) - (acked.get(sid) ?? 0),
    async open(): Promise<{ near: Duplex; far: Duplex; sid: string }> {
      const near = await follower.ep!.open('primary')
      await vi.waitFor(() => expect(accepted.length).toBeGreaterThan(0))
      const sid = (near as unknown as { sid: string }).sid
      return { near, far: accepted.shift()!, sid }
    },
  }
}

describe('a link with stalled readers', () => {
  it('five stalled streams through the daemon leave the others their whole window', async () => {
    const h = relayed()
    // Five pages whose browser stopped reading: each holds its window unacked.
    const stalled = []
    for (let i = 0; i < 5; i++) {
      const s = await h.open()
      s.far.pause()
      s.near.on('error', () => {})
      s.near.write(Buffer.alloc(1024 * KB, i))
      stalled.push(s)
    }
    await vi.waitFor(() => expect(stalled.reduce((n, s) => n + h.unacked(s.sid), 0)).toBeGreaterThanOrEqual(1024 * KB))

    // A healthy stream: its reader takes every byte. Track the most it ever has in flight.
    const healthy = await h.open()
    const body = Buffer.alloc(2048 * KB, 9)
    let got = 0
    healthy.far.on('data', (c: Buffer) => { got += c.length })
    healthy.near.write(body)
    await vi.waitFor(() => expect(got).toBe(body.length), { timeout: 10_000, interval: 5 })
    // Before: one piece at a time (48 KB), a round trip each. Now: its own window.
    expect(h.most.get(healthy.sid) ?? 0).toBeGreaterThan(3 * PIECE)
    for (const s of stalled) s.near.destroy()
  })
})

describe('LinkWindow: bytes on the wire', () => {
  const stream = () => ({ unacked: 0, destroyed: false, woke: 0, wake() { this.woke++ } })

  it('a later ack takes the earlier bytes of a stalled stream off the wire, and they stay unacked', () => {
    const room = new LinkWindow(256 * KB, 1024 * KB, PIECE)
    const stuck = stream()
    for (let i = 0; i < 5; i++) room.added(stuck, PIECE)
    const live = stream()
    room.added(live, PIECE)
    expect(room.inFlight()).toBe(6 * PIECE)
    room.acked(live, PIECE)
    expect(room.inFlight()).toBe(0)
    expect(stuck.unacked).toBe(5 * PIECE)
    // The stalled stream's own window still holds it.
    for (let i = 0; i < 1; i++) room.added(stuck, PIECE)
    expect(room.mayAdd(stuck)).toBe(false)
    expect(room.inFlight()).toBe(PIECE)
  })

  it('bytes sent after the acked piece stay on the wire, and an ack of them later counts once', () => {
    const room = new LinkWindow(256 * KB, 100 * KB, PIECE)
    const a = stream()
    const b = stream()
    room.added(a, PIECE)
    room.added(b, PIECE)
    room.added(a, PIECE)
    room.acked(b, PIECE)
    // a's first piece is off the wire, its second (sent after b's) is not.
    expect(room.inFlight()).toBe(PIECE)
    room.acked(a, 2 * PIECE)
    expect(room.inFlight()).toBe(0)
    expect(a.unacked).toBe(0)
  })

  it('a partial ack counts the piece as arrived', () => {
    const room = new LinkWindow(256 * KB, 1024 * KB, PIECE)
    const a = stream()
    const b = stream()
    room.added(a, PIECE)
    room.added(b, PIECE)
    room.acked(b, 1)
    expect(room.inFlight()).toBe(0)
    expect(b.unacked).toBe(PIECE - 1)
    room.acked(b, PIECE - 1)
    room.acked(a, PIECE)
    expect(room.inFlight()).toBe(0)
  })

  it('a stream gone with bytes on the wire gives them back; with bytes already off it, nothing twice', () => {
    const room = new LinkWindow(256 * KB, 1024 * KB, PIECE)
    const a = stream()
    const b = stream()
    room.added(a, PIECE)
    room.added(b, PIECE)
    room.added(a, PIECE)
    room.acked(b, PIECE)
    room.gone(a)
    expect(room.inFlight()).toBe(0)
    expect(a.unacked).toBe(0)
  })
})
