/**
 * A read's request goes with its stream's open ('stream-early-data-v1').
 *
 * 2026-12-21, production: every call of a session on its host opened a stream, waited for the
 * host's server to accept it, and only then sent its request: two round trips. On a link of 65 to
 * 70 ms no history read's link time was under 129 ms (549 timed reads), and 3,685 reads a day of
 * one host took over 0.3 s.
 *
 * The class: a request that may be asked again whatever became of it (a read) crosses the link
 * once before the host's server has it. The daemon holds what its opener sends before the accept
 * (stream-relay-core.ts), the opener's endpoint answers `open` at once (link-stream.ts earlyData),
 * and a read asks for it (leader-links.ts `session-read`). Everything else waits for the accept,
 * as before: an open that got no accept may or may not have reached the host's server.
 *
 * The daemon's pair table and two real endpoints, in memory. Frames wait in four queues (leader to
 * daemon, daemon to leader, daemon to host server, host server to daemon) and move only when the
 * test says so, so a test counts how often the leader's link was crossed, never how long it took.
 */
import { describe, it, expect, vi } from 'vitest'
import http from 'node:http'
import type { Duplex } from 'node:stream'
import { createStreamRelay } from '../../src/providers/stream-relay-core.js'
import { createStreamEndpoint, streamOpenFailure, StreamOpenTimeoutError, type IncomingStreamInfo, type StreamEndpoint } from '../../src/lib/link-stream.js'
import { ADVERTISED_DAEMON_CAPABILITIES } from '../../src/providers/daemon-capabilities.js'
import { EARLY_DATA_STREAM_PURPOSES, IMMEDIATE_STREAM_PURPOSES, PACED_STREAM_PURPOSES } from '../../src/providers/ssh-upload-budget.js'
import { LINK_PIECE, STREAM_WINDOW } from '../../src/lib/link-window.js'
import { HOST_CALL_ALLOWLIST } from '../../src/core/session-channel/host-calls.js'
import { HostRequestNotSent, isSessionRead, requestOverStream } from '../../src/core/session-channel/leader-links.js'
import { HOST_SESSIONS_PATH } from '../../src/core/session-channel/host-api.js'

type Frame = Record<string, unknown>
type Link = { name: 'leader' | 'server'; ep: StreamEndpoint | null }
type Queue = 'leader>daemon' | 'daemon>leader' | 'daemon>server' | 'server>daemon'

function rig(opts: {
  /** The daemon holds early data (the capability the leader read in its hello). */
  early?: boolean
  accept?: (info: IncomingStreamInfo) => ((s: Duplex) => void) | null | Promise<((s: Duplex) => void) | null>
  openTimeoutMs?: number
} = {}) {
  const q: Record<Queue, Frame[]> = { 'leader>daemon': [], 'daemon>leader': [], 'daemon>server': [], 'server>daemon': [] }
  /** Every frame that crossed, by its queue: `leader>daemon stream.open`. */
  const crossed: string[] = []
  const leader: Link = { name: 'leader', ep: null }
  const server: Link = { name: 'server', ep: null }
  const relay = createStreamRelay<Link>({
    send: (link, ev, data) => { q[link === leader ? 'daemon>leader' : 'daemon>server'].push({ ev, ...data }) },
    log: () => {},
  })
  leader.ep = createStreamEndpoint({
    send: (frame) => { q['leader>daemon'].push(frame) },
    openTimeoutMs: opts.openTimeoutMs ?? 5_000,
    openWhileHearingMs: 0,
    ...(opts.early ? { earlyData: (purpose: string) => EARLY_DATA_STREAM_PURPOSES.has(purpose) } : {}),
  })
  server.ep = createStreamEndpoint({ send: (frame) => { q['server>daemon'].push(frame) }, accept: opts.accept ?? (() => null) })
  /** Everything waiting in `name` now is delivered; what that sets off waits in its own queue. */
  const deliver = (name: Queue): number => {
    const frames = q[name].splice(0)
    for (const frame of frames) {
      crossed.push(`${name} ${String(frame.cmd ?? frame.ev)}`)
      if (name === 'daemon>leader') leader.ep!.handle(frame)
      else if (name === 'daemon>server') server.ep!.handle(frame)
      else {
        const from = name === 'leader>daemon' ? leader : server
        const cmd = String(frame.cmd)
        if (cmd === 'stream.open') relay.open(from, frame.sid, from === leader ? server : null, { from: 'primary', ...(typeof frame.purpose === 'string' ? { purpose: frame.purpose } : {}) }, 'nobody there')
        else relay.frame(from, cmd.slice('stream.'.length), frame)
      }
    }
    return frames.length
  }
  /** Let streams and promises settle (a write's callback, an awaited open), without moving a frame. */
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r)) }
  /** Move frames until none waits anywhere. */
  const drain = async () => {
    for (let round = 0; round < 200; round++) {
      await settle()
      let moved = 0
      for (const name of Object.keys(q) as Queue[]) moved += deliver(name)
      if (moved === 0) return
    }
    throw new Error('frames never stopped moving')
  }
  /** Move frames until `work` ends (a request whose far end answers in its own time). */
  const run = async <T>(work: Promise<T>): Promise<T> => {
    let over = false
    work.then(() => { over = true }, () => { over = true })
    for (let round = 0; !over; round++) {
      if (round > 2_000) throw new Error('the work never ended')
      await settle()
      for (const name of Object.keys(q) as Queue[]) deliver(name)
    }
    return work
  }
  /** Where `line` first crossed, in the order of all crossings (-1: never). */
  const firstAt = (line: string, from = 0) => crossed.indexOf(line, from)
  return { q, crossed, relay, leader, server, deliver, settle, drain, run, firstAt }
}

/** A server end that collects what it is sent. */
function collector() {
  const got: Buffer[] = []
  let stream: Duplex | null = null
  return {
    plug: (s: Duplex) => { stream = s; s.on('data', (b: Buffer) => got.push(b)); s.on('error', () => {}) },
    text: () => Buffer.concat(got).toString('utf8'),
    bytes: () => Buffer.concat(got),
    stream: () => stream,
  }
}

const READ = 'session-read'
const CALL = 'session-call'

describe('a read goes with its open', () => {
  it('the host\'s server has the request after one crossing of the leader\'s link', async () => {
    const end = collector()
    const h = rig({ early: true, accept: () => end.plug })
    const s = await h.leader.ep!.open('follower', { purpose: READ })
    s.on('error', () => {})
    s.write('the request')
    await h.settle()
    // Both wait to cross together, and nothing has come back to the leader.
    expect(h.q['leader>daemon'].map((f) => f.cmd)).toEqual(['stream.open', 'stream.data'])
    expect(h.crossed).toEqual([])
    h.deliver('leader>daemon')
    // The daemon holds the request: the server sees the open alone.
    expect(h.q['daemon>server'].map((f) => f.ev)).toEqual(['stream-open'])
    h.deliver('daemon>server')
    h.deliver('server>daemon')
    // At the accept the daemon passes on what it held, behind the accept's own answer.
    expect(h.q['daemon>server'].map((f) => f.ev)).toEqual(['stream-data'])
    h.deliver('daemon>server')
    await h.settle()
    expect(end.text()).toBe('the request')
    // One crossing of the leader's link, and nothing has come back over it yet.
    expect(h.crossed.filter((line) => line.startsWith('leader>daemon') || line.startsWith('daemon>leader'))).toEqual(['leader>daemon stream.open', 'leader>daemon stream.data'])
    expect(streamOpenFailure(s)).toBeNull()
  })

  it('anything else waits for the accept: three crossings, as before', async () => {
    for (const [early, purpose] of [[true, CALL], [false, READ], [false, CALL]] as const) {
      const end = collector()
      const h = rig({ early, accept: () => end.plug })
      let s: Duplex | null = null
      void h.leader.ep!.open('follower', { purpose }).then((opened) => { s = opened; opened.on('error', () => {}); opened.write('the request') })
      const why = `${purpose}, daemon holds early data: ${early}`
      await h.settle()
      expect(s, why).toBeNull()
      // The open out ...
      expect(h.q['leader>daemon'].map((f) => f.cmd), why).toEqual(['stream.open'])
      h.deliver('leader>daemon')
      h.deliver('daemon>server')
      h.deliver('server>daemon')
      await h.settle()
      // ... the server accepted, and still has nothing: the leader has not written.
      expect(h.q['daemon>server'], why).toEqual([])
      expect(h.q['leader>daemon'], why).toEqual([])
      // ... its accept back ...
      expect(h.q['daemon>leader'].map((f) => f.ev), why).toEqual(['stream-accept'])
      h.deliver('daemon>leader')
      await h.settle()
      // ... the request out.
      expect(h.q['leader>daemon'].map((f) => f.cmd), why).toEqual(['stream.data'])
      h.deliver('leader>daemon')
      h.deliver('daemon>server')
      await h.settle()
      expect(end.text(), why).toBe('the request')
    }
  })

  it('bytes sent before a late accept arrive whole and in order, the end after them', async () => {
    const end = collector()
    let acceptNow: (plug: (s: Duplex) => void) => void = () => {}
    const h = rig({ early: true, accept: () => new Promise((resolve) => { acceptNow = resolve }) })
    const s = await h.leader.ep!.open('follower', { purpose: READ })
    s.on('error', () => {})
    const body = Buffer.alloc(150_000)
    for (let i = 0; i < body.length; i++) body[i] = (i * 7) & 0xff
    s.write(body)
    s.end('tail')
    await h.settle()
    h.deliver('leader>daemon')
    h.deliver('daemon>server')
    await h.settle()
    // The server has not decided: nothing but the open has reached it.
    expect(h.crossed.filter((line) => line.startsWith('daemon>server'))).toEqual(['daemon>server stream-open'])
    let ended = false
    acceptNow((stream) => { end.plug(stream); stream.on('end', () => { ended = true }) })
    await h.drain()
    expect(end.bytes().equals(Buffer.concat([body, Buffer.from('tail')]))).toBe(true)
    expect(ended).toBe(true)
    expect(h.crossed.filter((line) => line === 'daemon>server stream-end')).toHaveLength(1)
  })

  it('a refused open drops what was sent: the server never has it, and the stream says the open failed', async () => {
    const h = rig({ early: true, accept: () => null })
    const s = await h.leader.ep!.open('follower', { purpose: READ })
    const errors: Error[] = []
    s.on('error', (e: Error) => errors.push(e))
    s.write('the request')
    await h.drain()
    expect(h.crossed.filter((line) => line === 'daemon>server stream-data')).toEqual([])
    expect(s.destroyed).toBe(true)
    expect(streamOpenFailure(s)?.message).toBe('this server does not take that stream')
    expect(errors.map((e) => e.message)).toEqual(['this server does not take that stream'])
    expect(h.relay.count()).toBe(0)
    expect(h.leader.ep!.size()).toBe(0)
  })

  it('nobody linked there: the same, with the daemon\'s own refusal', async () => {
    const h = rig({ early: true })
    // The daemon finds no server to open to.
    const frames = h.q['leader>daemon']
    const s = await h.leader.ep!.open('follower', { purpose: READ })
    s.on('error', () => {})
    s.write('the request')
    await h.settle()
    for (const frame of frames.splice(0)) {
      if (frame.cmd === 'stream.open') h.relay.open(h.leader, frame.sid, null, { from: 'primary' }, 'nobody there')
      else h.relay.frame(h.leader, String(frame.cmd).slice('stream.'.length), frame)
    }
    await h.drain()
    expect(streamOpenFailure(s)?.message).toBe('nobody there')
    expect(h.relay.count()).toBe(0)
  })

  it('no accept in the open\'s time ends the stream, as an open that waited would have failed', async () => {
    const h = rig({ early: true, openTimeoutMs: 30 })
    const s = await h.leader.ep!.open('follower', { purpose: READ })
    const closed = new Promise<void>((resolve) => s.once('close', () => resolve()))
    s.on('error', () => {})
    s.write('the request')
    await closed
    expect(streamOpenFailure(s)).toBeInstanceOf(StreamOpenTimeoutError)
    expect(streamOpenFailure(s)?.message).toMatch(/^no answer from the follower within /)
  })

  it('the link gone before the accept: the open failed', async () => {
    const h = rig({ early: true })
    const s = await h.leader.ep!.open('follower', { purpose: READ })
    s.on('error', () => {})
    s.write('the request')
    await h.settle()
    h.leader.ep!.closeAll('the link to the host closed')
    await h.settle()
    expect(s.destroyed).toBe(true)
    expect(streamOpenFailure(s)?.message).toBe('the link to the host closed')
  })

  it('an accepted stream that fails later is not an open that failed', async () => {
    const end = collector()
    const h = rig({ early: true, accept: () => end.plug })
    const s = await h.leader.ep!.open('follower', { purpose: READ })
    s.on('error', () => {})
    s.write('the request')
    await h.drain()
    end.stream()!.destroy(new Error('the server ended it'))
    await h.drain()
    expect(s.destroyed).toBe(true)
    expect(streamOpenFailure(s)).toBeNull()
  })
})

describe('the daemon holds only the opener\'s bytes, and only a window of them', () => {
  const raw = () => {
    const sent: Array<[string, string, Frame]> = []
    const a = { name: 'a' }
    const b = { name: 'b' }
    const relay = createStreamRelay<{ name: string }>({ send: (link, ev, data) => { sent.push([link.name, ev, data]) }, log: () => {} })
    relay.open(a, 'o1', b, { from: 'primary' })
    const bSid = String(sent.find(([, ev]) => ev === 'stream-open')![2].sid)
    return { relay, a, b, sent, bSid }
  }

  it('more than 512 KiB before the accept ends the stream at both ends', () => {
    const r = raw()
    // 75,000 bytes a piece, as base64.
    const piece = 'x'.repeat(100_000)
    for (let i = 0; i < 6; i++) r.relay.frame(r.a, 'data', { sid: 'o1', d: piece })
    expect(r.sent.filter(([, ev]) => ev === 'stream-close')).toEqual([])
    r.relay.frame(r.a, 'data', { sid: 'o1', d: piece })
    expect(r.sent.filter(([, ev]) => ev === 'stream-close').map(([to, , d]) => [to, d.error])).toEqual([
      ['a', 'too much sent before the stream was open'], ['b', 'too much sent before the stream was open'],
    ])
    expect(r.relay.count()).toBe(0)
    // Nothing of it reached the other server.
    expect(r.sent.filter(([, ev]) => ev === 'stream-data')).toEqual([])
  })

  it('what an opener can have in flight before any ack fits, and so do many tiny writes', () => {
    // The stream window and a piece more, in 48 KiB pieces (link-window.ts), as link-stream.ts sends them.
    const r = raw()
    const piece = Buffer.alloc(LINK_PIECE, 7).toString('base64')
    for (let sentBytes = 0; sentBytes <= STREAM_WINDOW; sentBytes += LINK_PIECE) r.relay.frame(r.a, 'data', { sid: 'o1', d: piece })
    // And 2,000 one-byte writes: their base64 is four characters each, and a frame counts 64 bytes at least.
    for (let i = 0; i < 2_000; i++) r.relay.frame(r.a, 'data', { sid: 'o1', d: 'eA==' })
    expect(r.sent.filter(([, ev]) => ev === 'stream-close')).toEqual([])
    expect(r.relay.count()).toBe(1)
  })

  it('frames of no size are held by their count: 8,192 of them, then the stream ends', () => {
    const r = raw()
    for (let i = 0; i < 8_192; i++) r.relay.frame(r.a, 'data', { sid: 'o1', d: 'eA==' })
    expect(r.sent.filter(([, ev]) => ev === 'stream-close')).toEqual([])
    r.relay.frame(r.a, 'data', { sid: 'o1', d: 'eA==' })
    expect(r.sent.filter(([, ev]) => ev === 'stream-close').map(([, , d]) => d.error)).toEqual([
      'too much sent before the stream was open', 'too much sent before the stream was open',
    ])
    expect(r.relay.count()).toBe(0)
  })

  it('the other server\'s bytes before its own accept are a bad frame, as before', () => {
    const r = raw()
    r.relay.frame(r.b, 'data', { sid: r.bSid, d: 'eA==' })
    expect(r.sent.filter(([, ev]) => ev === 'stream-close').map(([, , d]) => d.error)).toEqual(['bad data frame', 'bad data frame'])
  })

  it('held bytes go once, at the accept, after the opener is told', () => {
    const r = raw()
    r.relay.frame(r.a, 'data', { sid: 'o1', d: 'b25l' })
    r.relay.frame(r.a, 'data', { sid: 'o1', d: 'dHdv' })
    expect(r.sent.map(([, ev]) => ev)).toEqual(['stream-open'])
    r.relay.frame(r.b, 'accept', { sid: r.bSid })
    expect(r.sent.slice(1).map(([to, ev, d]) => [to, ev, d.d])).toEqual([['a', 'stream-accept', undefined], ['b', 'stream-data', 'b25l'], ['b', 'stream-data', 'dHdv']])
    // A second accept passes nothing again; data now goes straight on.
    r.relay.frame(r.b, 'accept', { sid: r.bSid })
    r.relay.frame(r.a, 'data', { sid: 'o1', d: 'dGhyZWU=' })
    expect(r.sent.slice(4).map(([to, ev, d]) => [to, ev, d.d])).toEqual([['b', 'stream-data', 'dGhyZWU=']])
  })

  it('a refusal forgets what was held', () => {
    const r = raw()
    r.relay.frame(r.a, 'data', { sid: 'o1', d: 'b25l' })
    r.relay.frame(r.b, 'close', { sid: r.bSid, error: 'not taken' })
    expect(r.sent.slice(1).map(([to, ev, d]) => [to, ev, d.error])).toEqual([['a', 'stream-close', 'not taken']])
    expect(r.relay.count()).toBe(0)
  })
})

describe('which requests go with their open', () => {
  it('a read of a session on its host, and nothing that changes it', () => {
    const call = `${HOST_SESSIONS_PATH}/call`
    expect(isSessionRead(call, { sid: 's', target: 'history', member: 'readSessionHistoryTail', args: [] })).toBe(true)
    expect(isSessionRead(`${call}?x=1`, { target: 'history' })).toBe(true)
    // A control of the session, and the other commands: sent once, never twice.
    expect(isSessionRead(call, { sid: 's', target: 'runner', member: 'stop', args: [] })).toBe(false)
    expect(isSessionRead(call, null)).toBe(false)
    for (const op of ['start', 'send', 'interrupt', 'drop']) expect(isSessionRead(`${HOST_SESSIONS_PATH}/${op}`, { target: 'history' })).toBe(false)
  })

  // A read may reach the host while its leader believes it did not (an accept lost with the link).
  // Every member of the `history` target was read for that: it changes nothing on the host that a
  // second ask, or none, leaves wrong. A new member is read the same way before it joins this list.
  it('every member sent with its open was judged safe to arrive unknown to the leader', () => {
    expect([...HOST_CALL_ALLOWLIST.history].sort()).toEqual([
      // Readers of a transcript: they write nothing but the host's own caches.
      'extractPlanContent', 'readAcpSessionHistoryState', 'readActiveContext', 'readHistoryReachingAnchor', 'readPlanFromSession',
      'readSessionBody', 'readSessionHistory', 'readSessionHistoryRange', 'readSessionHistoryTail', 'readSessionHistoryTailWindow',
      'readSessionLedger', 'readSessionRowToolResult', 'readSingleSubagentHistory', 'reconstructWorkflowProgress',
      // A parked answer's next page (the last one frees it; its leader then asks the whole read
      // again), and the drop of a read the leader gave up on (dropping twice drops once).
      'cancelRead', 'readNextPage',
    ].sort())
  })

  it('the purposes are known to the pacing sets, and the daemon says it holds early data', () => {
    for (const purpose of EARLY_DATA_STREAM_PURPOSES) {
      expect(IMMEDIATE_STREAM_PURPOSES.has(purpose)).toBe(true)
      expect(PACED_STREAM_PURPOSES.has(purpose)).toBe(false)
    }
    expect([...EARLY_DATA_STREAM_PURPOSES]).toEqual(['session-read'])
    expect(ADVERTISED_DAEMON_CAPABILITIES).toContain('stream-early-data-v1')
  })

  /** The host's server on the far end of the rig: one HTTP server its accepted streams are handed to. */
  const hostServer = (seen: string[]) => {
    const server = http.createServer((req, res) => {
      const parts: Buffer[] = []
      req.on('data', (c: Buffer) => parts.push(c))
      req.on('end', () => {
        seen.push(`${req.method} ${req.url} ${Buffer.concat(parts).toString('utf8')}`)
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ ok: true, value: 'rows' }))
      })
    })
    return (stream: Duplex) => { server.emit('connection', stream) }
  }

  it('a history call asks for a session-read stream and is answered after one round trip; a send asks for session-call', async () => {
    const seen: string[] = []
    const purposes: string[] = []
    const h = rig({ early: true, accept: (info) => { purposes.push(info.purpose ?? ''); return hostServer(seen) } })
    const open = (_host: string, purpose: string) => h.leader.ep!.open('follower', { purpose })
    const read = requestOverStream(open, 'devbox', `${HOST_SESSIONS_PATH}/call`, { sid: 's1', target: 'history', member: 'readSessionHistoryTail', args: [] }, 5_000)
    // The request is written while no frame has moved at all: it waits to cross with its open,
    // and no accept can have come. (One that waited for the accept would never get here.)
    // A cold import under a loaded host takes seconds.
    await vi.waitFor(() => expect(h.q['leader>daemon'].map((f) => f.cmd)).toContain('stream.data'), { timeout: 10_000 })
    expect(h.q['leader>daemon'][0]!.cmd).toBe('stream.open')
    expect(h.crossed).toEqual([])
    expect(await h.run(read)).toEqual({ ok: true, value: 'rows' })
    expect(purposes).toEqual(['session-read'])
    expect(seen).toEqual([`POST ${HOST_SESSIONS_PATH}/call {"sid":"s1","target":"history","member":"readSessionHistoryTail","args":[]}`])

    const from = h.crossed.length
    expect(await h.run(requestOverStream(open, 'devbox', `${HOST_SESSIONS_PATH}/send`, { sid: 's1', text: 'hi' }, 5_000))).toEqual({ ok: true, value: 'rows' })
    expect(purposes).toEqual(['session-read', 'session-call'])
    expect(seen).toHaveLength(2)
    // A send waits for the accept: sent once it is known the host's server takes the stream.
    expect(h.firstAt('daemon>leader stream-accept', from)).toBeGreaterThan(-1)
    expect(h.firstAt('daemon>leader stream-accept', from)).toBeLessThan(h.firstAt('leader>daemon stream.data', from))
  })

  it('a caller that ends its own stream before the accept leaves no open waiting', async () => {
    // Only the open's own timer is faked: the frames move by hand as everywhere here.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const h = rig({ early: true, accept: () => () => {}, openTimeoutMs: 30 })
      const s = await h.leader.ep!.open('follower', { purpose: READ })
      s.on('error', () => {})
      s.destroy()
      expect(vi.getTimerCount()).toBe(0)
      await h.drain()
      expect(h.leader.ep!.size()).toBe(0)
      expect(h.relay.count()).toBe(0)
      // Past the open's time: a timer left behind would have called this a failed open.
      vi.advanceTimersByTime(1_000)
      expect(streamOpenFailure(s)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a read whose stream was refused was not sent', async () => {
    const h = rig({ early: true, accept: () => null })
    const open = (_host: string, purpose: string) => h.leader.ep!.open('follower', { purpose })
    const err = await h.run(requestOverStream(open, 'devbox', `${HOST_SESSIONS_PATH}/call`, { sid: 's1', target: 'history', member: 'readSessionHistoryTail', args: [] }, 5_000).catch((e: unknown) => e))
    expect(err).toBeInstanceOf(HostRequestNotSent)
    expect((err as Error).message).toContain('this server does not take that stream')
  })
})
