/**
 * The daemon's port and terminal streams of one link share one room (src/lib/link-window.ts,
 * handed to stream-relay-core.ts and pty-stream-core.ts as `rooms`): together they keep at most
 * about 1 MiB on the wire, so a busy service preview never puts megabytes ahead of a terminal's
 * echo or a command's answer on the same link.
 *
 * Before, each stream kept only its own 256 KB window: six busy previews put about 1.9 MB on a
 * link at once, and a terminal on it was never held back for them.
 */
import { describe, expect, it } from 'vitest'
import { createStreamRelay, type PortSocket } from '../../src/providers/stream-relay-core.js'
import { createPtyStreams, type PtyChild, type PtyTerminal } from '../../src/providers/pty-stream-core.js'
import { LinkWindow, type LinkRooms } from '../../src/lib/link-window.js'
import { guardedPath } from '../setup/exec-guard.js'

const KB = 1024

/** A loopback connection the test drives: it gives a chunk whenever it is read and not paused. */
function fakeSocket() {
  const on: Record<string, Array<(...a: unknown[]) => void>> = {}
  const sock = {
    paused: false,
    pauses: 0,
    resumes: 0,
    on(ev: string, fn: (...a: unknown[]) => void) { (on[ev] ??= []).push(fn); return sock },
    write(_c: Uint8Array, cb: (err?: Error | null) => void) { cb(); return true },
    end() {},
    destroy() {},
    pause() { sock.paused = true; sock.pauses++ },
    resume() { sock.paused = false; sock.resumes++ },
    emit(ev: string, ...a: unknown[]) { for (const fn of on[ev] ?? []) fn(...a) },
  }
  return sock
}

function harness() {
  const sent: Array<{ link: string; ev: string; data: Record<string, unknown> }> = []
  const rooms = new Map<string, LinkWindow>()
  const linkRooms: LinkRooms<string> = {
    of: (link) => { let r = rooms.get(link); if (!r) { r = new LinkWindow(256 * KB, 1024 * KB, 48 * KB); rooms.set(link, r) } return r },
    drop: (link) => { rooms.get(link)?.reset(); rooms.delete(link) },
  }
  const sockets: Array<ReturnType<typeof fakeSocket>> = []
  const signals: string[] = []
  const outs: Array<(b: Buffer) => void> = []
  const ptys = createPtyStreams<string>({
    send: (link, ev, data) => sent.push({ link, ev, data }),
    log: () => {},
    rooms: linkRooms,
    user: () => ({ shell: '/bin/sh', home: '/home/u', name: 'u' }),
    env: { PATH: guardedPath() },
    spawn: (_argv, opts) => {
      const terminal: PtyTerminal = { write: (d) => d.length, resize: () => {}, close: () => {} }
      outs.push((b) => opts.terminal.data(terminal, b))
      return { pid: 4242, exited: new Promise<number>(() => {}), exitCode: null, signalCode: null, terminal, kill: (sig?: string) => { signals.push(sig ?? 'SIGTERM') } } as unknown as PtyChild
    },
  })
  const relay = createStreamRelay<string>({
    send: (link, ev, data) => sent.push({ link, ev, data }),
    log: () => {},
    rooms: linkRooms,
    ptys,
    connect: () => { const s = fakeSocket(); sockets.push(s); return s as unknown as PortSocket },
  })
  /** Open a port stream on `link` and connect it. */
  const openPort = (link: string, sid: string) => {
    relay.openPort(link, sid, 8080, '127.0.0.1')
    const s = sockets[sockets.length - 1]!
    s.emit('connect')
    return s
  }
  /** Bytes of data frames sent on `link` (of one stream, or all). */
  const dataOn = (link: string, sid?: string) => sent
    .filter((f) => f.link === link && f.ev === 'stream-data' && (sid === undefined || f.data.sid === sid))
    .reduce((n, f) => n + Buffer.from(String(f.data.d), 'base64').length, 0)
  return { relay, ptys, sockets, sent, signals, outs, openPort, dataOn, rooms }
}

/** Feed a socket 64 KB chunks while it is not paused, at most `max` bytes. */
function pump(s: ReturnType<typeof fakeSocket>, max: number): void {
  let given = 0
  while (!s.paused && given < max) { s.emit('data', Buffer.alloc(64 * KB, 1)); given += 64 * KB }
}

describe('a link\'s port streams on the daemon', () => {
  it('together keep about 1 MiB on the wire, each stream past its first piece paused', () => {
    const h = harness()
    const socks = Array.from({ length: 6 }, (_, i) => h.openPort('lane', `o${i + 1}`))
    for (const s of socks) pump(s, 4096 * KB)
    // Before: 6 x (256 KB + a chunk) on the link. Now: the link's 1 MiB, plus one chunk per stream at most.
    expect(h.dataOn('lane')).toBeLessThanOrEqual(1024 * KB + 6 * 64 * KB)
    expect(socks.every((s) => s.paused)).toBe(true)
    // A stream with nothing in flight may still send: a new one's first chunk goes.
    const late = h.openPort('lane', 'o7')
    late.emit('data', Buffer.from('hi'))
    expect(h.dataOn('lane', 'o7')).toBe(2)
  })

  it('an ack on one stream frees the link for the others, and they read their sockets again', () => {
    const h = harness()
    const socks = Array.from({ length: 6 }, (_, i) => h.openPort('lane', `o${i + 1}`))
    for (const s of socks) pump(s, 4096 * KB)
    const stuck = socks.slice(4)
    expect(stuck.every((s) => s.paused)).toBe(true)
    h.relay.frame('lane', 'ack', { sid: 'o1', n: h.dataOn('lane', 'o1') })
    expect(stuck.some((s) => !s.paused)).toBe(true)
  })

  it('another link has its own room', () => {
    const h = harness()
    for (let i = 0; i < 6; i++) pump(h.openPort('lane', `o${i + 1}`), 4096 * KB)
    const other = h.openPort('session', 'o1')
    pump(other, 256 * KB)
    expect(h.dataOn('session')).toBe(256 * KB)
  })

  it('a dropped link gives back its room', () => {
    const h = harness()
    for (let i = 0; i < 6; i++) pump(h.openPort('lane', `o${i + 1}`), 4096 * KB)
    expect(h.rooms.get('lane')!.inFlight()).toBeGreaterThan(0)
    h.relay.dropLink('lane')
    expect(h.rooms.has('lane')).toBe(false)
  })
})

describe('a terminal on the same link', () => {
  it('is stopped while previews fill the link and it has a piece in flight, and continued once the link is half empty', () => {
    const h = harness()
    h.relay.openPty('lane', 'o9', { sid: 'o9', to: 'pty', command: 'exec sh', cols: 80, rows: 24 })
    const out = h.outs[0]!
    for (let i = 0; i < 5; i++) pump(h.openPort('lane', `o${i + 1}`), 4096 * KB)
    // Its first piece goes (nothing of its own in flight), then it is held for the link.
    out(Buffer.alloc(60 * KB, 2))
    expect(h.dataOn('lane', 'o9')).toBe(60 * KB)
    expect(h.signals).toEqual(['SIGSTOP'])
    // One preview's ack leaves the link still more than half full: no continue and stop again at every ack.
    h.relay.frame('lane', 'ack', { sid: 'o1', n: h.dataOn('lane', 'o1') })
    h.relay.frame('lane', 'ack', { sid: 'o2', n: h.dataOn('lane', 'o2') })
    expect(h.signals).toEqual(['SIGSTOP'])
    h.relay.frame('lane', 'ack', { sid: 'o3', n: h.dataOn('lane', 'o3') })
    expect(h.signals).toEqual(['SIGSTOP', 'SIGCONT'])
  })
})
