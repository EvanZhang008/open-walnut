/**
 * A server's end of the byte streams its daemon links carry
 * (docs/plan/walnut-servers-everywhere.md, "One kind of link"; the daemon's
 * half is providers/stream-relay-core.ts).
 *
 * One endpoint per link. `open(to)` asks the daemon for a stream to another
 * server on that daemon and resolves to a Duplex once that server accepts;
 * `handle(frame)` takes the link's `stream-*` events; `accept` decides what an
 * incoming stream is plugged into (a connection to this server's own door).
 * The Duplex works anywhere a socket does: `pipe` it, or give it to
 * `http.request({createConnection})`.
 *
 * Flow control is end to end: a side keeps at most WINDOW bytes the other has
 * not acked on each stream, and LINK_WINDOW on all streams of the link together,
 * within a single large write too, and acks only what its reader took. So nothing
 * piles up in the daemon or in either server, whatever the speed of the slowest hop.
 */

import net from 'node:net'
import { Duplex } from 'node:stream'
import type { UploadPacer } from './upload-pacer.js'
import { LINK_PIECE, LINK_WINDOW, LinkWindow, STREAM_WINDOW } from './link-window.js'

export type StreamPeer = 'primary' | 'companion' | 'follower'

export interface IncomingStreamInfo {
  sid: string
  /** Who opened it, as the daemon saw the link. */
  from: string
  /** The Walnut it is for (the leader's data dir). */
  home?: string
  purpose?: string
  /** A hub stream's port on this server's loopback (`from: 'hub'`, hub-forward-v1). */
  port?: number
  /** An address the opener named; a hub stream that names one is refused (core/hosts/hub-ports.ts). */
  host?: string
}

/** What an incoming stream is plugged into; null refuses it. */
export type StreamPlug = ((stream: Duplex) => void) | null

export interface StreamEndpointOptions {
  /** Write one command frame to the daemon. Throws when the link is down. */
  send: (frame: Record<string, unknown>) => void
  /**
   * What to plug an incoming stream into; null refuses it, and so does a throw, with the
   * error's words. A promise decides later (a hub stream connects its port first): the opener
   * waits for the accept or the close until then, and a rejection refuses with its words.
   */
  accept?: (info: IncomingStreamInfo) => StreamPlug | Promise<StreamPlug>
  /** Bytes one stream may have in flight (sent, not acked). */
  window?: number
  /** Bytes all streams of this link together may have in flight (DEFAULT_LINK_WINDOW). */
  linkWindow?: number
  /** How long an open waits for its answer (a function: read at each open, e.g. scaled to the link's round trip). */
  openTimeoutMs?: number | (() => number)
  /**
   * The longest an open goes on waiting while the link is busy bringing other bytes (heardBytes
   * moved at least OPEN_BUSY_BYTES in the last window, more than pongs and keepalives): its answer
   * is in line behind them on a thin link, not lost. Absent, or without heardBytes: an open gives
   * up at openTimeoutMs, as before. 2026-12-09: after a wake onto a slow network every open to a dev
   * host gave up at 10 s with "the link was still hearing frames (last 0s ago)", and history reads
   * and task starts there failed while the link was up.
   */
  openWhileHearingMs?: number
  /** Bytes heard on this link so far (a counter that only grows): what tells a busy link from one that only keeps alive. */
  heardBytes?: () => number
  /**
   * How long ago anything last arrived on this link (ms), or null when nothing has. An open that
   * times out says it in its words: a link still hearing frames means the far side was silent, a
   * link that heard nothing means the transport stalled (2026-12-08: three hand-overs took 11 to
   * 19 s and the logs could not tell the two apart).
   */
  heardAgoMs?: () => number | null
  /**
   * The pacer for a stream of this purpose ('' when it has none), or null to send
   * at once (upload-pacer.ts): a piece goes out once the pacer allows its bytes.
   * Acks, opens and ends are a few bytes and always go at once.
   */
  pace?: (purpose: string) => UploadPacer | null
  /** Told the frame bytes each stream sent, by its purpose ('' when it had none). */
  sent?: (purpose: string, bytes: number) => void
  /**
   * Whether a stream of this purpose may be written before the far side accepted it: the daemon
   * of this link holds what is sent meanwhile ('stream-early-data-v1', stream-relay-core.ts) and
   * its opener can ask again whatever became of it (a read). Then `open` answers at once, and the
   * request goes with the open: one round trip, not two. Absent or false: `open` answers at the accept.
   */
  earlyData?: (purpose: string) => boolean
}

/**
 * Why a stream opened with early data ended before its accept (a refusal, no answer in the open's
 * time, the link gone), or null: one that was accepted, or one still open. Its opener's request
 * then counts as not sent, as an open that failed always did.
 */
export function streamOpenFailure(stream: Duplex): Error | null {
  return stream instanceof LinkStream ? stream.openFailure : null
}

/** How a terminal's process ended, as the daemon saw it ('pty-stream-v1'). */
export interface PtyStreamExit {
  /** Its exit code; null when a signal ended it. */
  code: number | null
  /** The signal's name (`SIGHUP`), or null. */
  signal: string | null
}

/**
 * A terminal on the host (pty-stream-core.ts): its bytes both ways as a Duplex,
 * its size, and how it ended once its stream ended.
 */
export interface PtyStream extends Duplex {
  /** The process on the host's pty (its pid there). */
  readonly remotePid: number
  /** Set once the stream ended with the process's exit, after its last output. */
  readonly exit: PtyStreamExit | null
  resize(cols: number, rows: number): void
}

export interface PtyOpenOptions {
  cols: number
  rows: number
  /** LANG / LC_* for the shell, as ssh's SendEnv passes them; the daemon keeps only those. */
  env?: Record<string, string>
}

export interface StreamEndpoint {
  open(to: StreamPeer, opts?: { purpose?: string }): Promise<Duplex>
  /**
   * A stream to a TCP port on the daemon's own loopback ('port-stream-v1',
   * stream-relay-core.ts): what an `ssh -L` gives, through the link. `host` is
   * 127.x, ::1 or localhost; the daemon refuses anything else.
   */
  openPort(port: number, host: string): Promise<Duplex>
  /**
   * A terminal on the daemon's host running `command` under the login shell
   * ('pty-stream-v1'): what `ssh -tt host CMD` gives, through the link.
   */
  openPty(command: string, opts: PtyOpenOptions): Promise<PtyStream>
  /** One frame from the link; true when it was a stream frame. */
  handle(msg: Record<string, unknown>): boolean
  /**
   * What an open stream is, for the wire meter: its purpose, else what it plugs into ('port:<n>',
   * 'pty', 'hub:<n>') or the peer it was opened to or by ('primary', 'companion', 'follower');
   * null when no stream has that id.
   */
  kindOf?(sid: string): string | null
  /** The link went down: every stream on it ends. */
  closeAll(reason: string): void
  size(): number
}

/**
 * A stream the far side never answered (no accept, no refusal) within the open's time. Its own
 * class so a caller can tell this silence from a refusal: on a link that went quiet it is the host
 * being away, not a fault of the stream (host-terminal.ts asks the link before it says which).
 */
export class StreamOpenTimeoutError extends Error {
  readonly code = 'stream_open_timeout'
  /** How long the link had been quiet when the open gave up; null when the endpoint cannot tell. */
  readonly heardAgoMs: number | null
  constructor(message: string, heardAgoMs: number | null = null) {
    super(message)
    this.name = 'StreamOpenTimeoutError'
    this.heardAgoMs = heardAgoMs
  }
}

/** The words an open's timeout adds about the link: it was quiet, or it was still hearing frames. */
export function heardNote(heardAgoMs: number | null): string {
  if (heardAgoMs === null) return ''
  const s = Math.round(heardAgoMs / 1000)
  return heardAgoMs >= HEARING_MS ? `; the link had heard nothing for ${s}s` : `; the link was still hearing frames (last ${s}s ago)`
}

const CHUNK = LINK_PIECE
const DEFAULT_WINDOW = STREAM_WINDOW
/**
 * At most this many bytes of all streams of one link are in flight (sent, not acked), plus one
 * piece per stream (link-window.ts), so a small answer waits behind about that much on a slow
 * hop, never behind every large answer at once. 2026-12-09: after
 * the Mac woke, twenty-odd history reads of about 900 KB each (1.2 MB as base64 frames) went out
 * whole into a link that carried 1.1 MB/s, the link's round trip read 5.3 s, every read gave up
 * at 10 s and a send into a live session on that host waited 45 s for its answer. A link of
 * 10 MB/s at 50 ms carries 512 KB per round trip, so this does not slow a fast link.
 */
const DEFAULT_LINK_WINDOW = LINK_WINDOW
const DEFAULT_OPEN_TIMEOUT_MS = 10_000
/** A link that heard a frame this recently is still hearing frames (heardNote says so in the same words). */
const HEARING_MS = 5_000
/** What one window must bring for the link to count as busy, not just keeping alive (a pong is a few bytes). */
const OPEN_BUSY_BYTES = 2_048
/** A data frame's bytes on the wire: the base64 of the piece and its JSON around it. */
const frameBytes = (n: number) => Math.ceil(n / 3) * 4 + 48

class LinkStream extends Duplex {
  unacked = 0
  heldAck = 0
  /** A write waiting for room on this stream or the link (link-window.ts). */
  waiting: (() => void) | null = null
  /** The error the stream was destroyed with: a write still waiting fails with it. */
  private closedWith: Error | null = null
  localEnded = false
  remoteEnded = false
  remoteClosed = false
  remotePid = 0
  exit: PtyStreamExit | null = null
  /** Opened with early data and ended before its accept: why (streamOpenFailure). */
  openFailure: Error | null = null

  constructor(private readonly ep: Endpoint, readonly sid: string, readonly purpose = '', readonly kind = purpose) {
    super({ allowHalfOpen: true })
  }

  /**
   * A write goes out a piece at a time, each only while this stream and the whole link have
   * room (link-window.ts): a large write waits for acks between its pieces, so an HTTP answer
   * of a megabyte never puts all of it on the link at once ahead of everything sent after it.
   */
  override _write(chunk: Buffer, _enc: BufferEncoding, cb: (err?: Error | null) => void): void {
    const pace = this.ep.paceFor(this.purpose)
    let off = 0
    try {
      // The common case (a small write with room) goes out at once, with no await.
      while (!pace && off < chunk.length && this.ep.room.mayAdd(this)) {
        this.sendPiece(chunk.subarray(off, off + CHUNK))
        off += CHUNK
      }
    } catch (err) {
      cb(err as Error)
      return
    }
    if (off >= chunk.length) { cb(); return }
    void this.writeRest(chunk, off, pace, cb)
  }

  private async writeRest(chunk: Buffer, from: number, pace: UploadPacer | null, cb: (err?: Error | null) => void): Promise<void> {
    try {
      for (let off = from; off < chunk.length; off += CHUNK) {
        const piece = chunk.subarray(off, off + CHUNK)
        await this.room()
        // The pacer's wait may outlast the room: ask again after it.
        if (pace) { await pace.take(frameBytes(piece.length)); await this.room() }
        if (this.destroyed) { cb(this.closedWith ?? new Error('stream closed')); return }
        this.sendPiece(piece)
      }
    } catch (err) {
      cb(err as Error)
      return
    }
    cb()
  }

  /** Until this stream may send its next piece (link-window.ts), or it is destroyed. */
  private async room(): Promise<void> {
    while (!this.destroyed && !this.ep.room.mayAdd(this)) await new Promise<void>((resolve) => { this.waiting = resolve })
  }

  private sendPiece(piece: Buffer): void {
    const d = piece.toString('base64')
    this.ep.send({ cmd: 'stream.data', sid: this.sid, d })
    this.ep.noteSent(this.purpose, d.length + 48)
    this.ep.room.added(this, piece.length)
  }

  /** Room again on this stream or the link: a write waiting for it goes on. */
  wake(): void {
    const w = this.waiting
    if (!w) return
    this.waiting = null
    w()
  }

  override _final(cb: (err?: Error | null) => void): void {
    this.localEnded = true
    try { this.ep.send({ cmd: 'stream.end', sid: this.sid }) } catch { /* the link is gone; close follows */ }
    if (this.remoteEnded) this.ep.forget(this.sid)
    cb()
  }

  override _read(): void {
    if (this.heldAck > 0) {
      const n = this.heldAck
      this.heldAck = 0
      try { this.ep.send({ cmd: 'stream.ack', sid: this.sid, n }) } catch { /* gone */ }
    }
  }

  override _destroy(err: Error | null, cb: (err: Error | null) => void): void {
    if (!this.remoteClosed && !(this.localEnded && this.remoteEnded)) {
      try { this.ep.send({ cmd: 'stream.close', sid: this.sid, ...(err ? { error: err.message.slice(0, 200) } : {}) }) } catch { /* gone */ }
    }
    this.closedWith = err
    // Its bytes in flight are never acked now (forget gives their room back), and a write
    // waiting for room sees the stream destroyed and fails.
    this.ep.forget(this.sid)
    this.wake()
    cb(err)
  }

  onData(d: unknown): void {
    if (typeof d !== 'string') return
    const buf = Buffer.from(d, 'base64')
    if (this.push(buf)) {
      try { this.ep.send({ cmd: 'stream.ack', sid: this.sid, n: buf.length }) } catch { /* gone */ }
    } else {
      this.heldAck += buf.length
    }
  }

  onAck(n: unknown): void {
    if (typeof n !== 'number' || !(n > 0)) return
    this.ep.room.acked(this, n)
  }

  /** A terminal's size ('pty-stream-v1'); dropped once the stream is gone. */
  resize(cols: number, rows: number): void {
    if (this.destroyed || this.remoteEnded) return
    try { this.ep.send({ cmd: 'stream.resize', sid: this.sid, cols, rows }) } catch { /* gone */ }
  }

  onEnd(exit?: unknown): void {
    if (exit && typeof exit === 'object') {
      const e = exit as { code?: unknown; signal?: unknown }
      this.exit = { code: typeof e.code === 'number' ? e.code : null, signal: typeof e.signal === 'string' ? e.signal : null }
    }
    this.remoteEnded = true
    this.push(null)
    if (this.localEnded) this.ep.forget(this.sid)
  }

  onClose(error: unknown): void {
    this.remoteClosed = true
    this.cut(typeof error === 'string' && error ? new Error(error) : undefined)
  }

  /**
   * Ended from the far side or with the link. The error goes to whoever still
   * listens; an HTTP client lets go of its socket once its answer is in, and
   * an error nobody listens for would throw in the whole server.
   */
  cut(err?: Error): void {
    this.destroy(err && this.listenerCount('error') > 0 ? err : undefined)
  }

  /** Opened with early data, and no accept came (a refusal, the open's time, the link gone): ended, saying why. */
  failOpen(err: Error): void {
    this.openFailure = err
    this.cut(err)
  }
}

class Endpoint implements StreamEndpoint {
  /** What each stream and the whole link have in flight (link-window.ts). */
  readonly room: LinkWindow
  private readonly openTimeoutMs: number | (() => number)
  private readonly streams = new Map<string, LinkStream>()
  private readonly opening = new Map<string, { resolve: (s: LinkStream) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; stream: LinkStream; early: boolean }>()
  private counter = 0
  /** Moves on at every closeAll (a link drop): an acceptor decided after it answers nothing. */
  private epoch = 0

  constructor(private readonly opts: StreamEndpointOptions) {
    this.room = new LinkWindow(opts.window ?? DEFAULT_WINDOW, opts.linkWindow ?? DEFAULT_LINK_WINDOW, CHUNK)
    this.openTimeoutMs = opts.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS
  }

  /** Bytes in flight on this link, all streams (tests and diagnostics). */
  inFlight(): number {
    return this.room.inFlight()
  }

  send(frame: Record<string, unknown>): void {
    this.opts.send(frame)
  }

  /** Bytes the link has heard so far, or null when the endpoint cannot tell. */
  private heardBytesNow(): number | null {
    try { const n = this.opts.heardBytes?.(); return typeof n === 'number' && Number.isFinite(n) ? n : null } catch { return null }
  }

  /** One window of an open's wait: the option as given, or read now when it is a function. */
  private openWindowMs(): number {
    const ms = typeof this.openTimeoutMs === 'function' ? this.openTimeoutMs() : this.openTimeoutMs
    return Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_OPEN_TIMEOUT_MS
  }

  paceFor(purpose: string): UploadPacer | null { return this.opts.pace?.(purpose) ?? null }

  noteSent(purpose: string, bytes: number): void {
    this.opts.sent?.(purpose, bytes)
  }

  /** The stream is done with this link: its id is free, and its bytes in flight give their room back. */
  forget(sid: string): void {
    const stream = this.streams.get(sid)
    this.streams.delete(sid)
    if (stream) this.room.gone(stream)
    // One written before its accept that its own caller ended: its open waits for nothing more.
    const pending = this.opening.get(sid)
    if (pending?.early && pending.stream === stream) {
      this.opening.delete(sid)
      clearTimeout(pending.timer)
    }
  }

  size(): number {
    return this.streams.size
  }

  kindOf(sid: string): string | null {
    return this.streams.get(sid)?.kind ?? null
  }

  open(to: StreamPeer, opts: { purpose?: string } = {}): Promise<Duplex> {
    // Written before its accept, where the daemon of this link holds it meanwhile (earlyData).
    let early = false
    try { early = !!opts.purpose && this.opts.earlyData?.(opts.purpose) === true } catch { /* asked as always */ }
    return this.openFrame({ to, ...(opts.purpose ? { purpose: opts.purpose } : {}) }, `the ${to}`, opts.purpose ?? '', true, early)
  }

  openPort(port: number, host: string): Promise<Duplex> {
    return this.openFrame({ to: 'port', port, host }, `port ${port} on the host`, '')
  }

  openPty(command: string, opts: PtyOpenOptions): Promise<PtyStream> {
    const fields = { to: 'pty', command, cols: opts.cols, rows: opts.rows, ...(opts.env ? { env: opts.env } : {}) }
    return this.openFrame(fields, 'the terminal on the host', '') as Promise<LinkStream>
  }

  /**
   * `whileBusy`: the open may wait past its window while the link is busy (openWhileHearingMs). A
   * stream to another server only: a terminal or a port on the host is opened by the daemon itself,
   * and one that is stuck there would hold its caller up to the ceiling while sessions print.
   */
  private openFrame(fields: Record<string, unknown>, what: string, purpose: string, whileBusy = false, early = false): Promise<LinkStream> {
    const sid = `o${++this.counter}`
    const kind = purpose || (fields.to === 'port' ? `port:${String(fields.port)}` : String(fields.to ?? ''))
    const stream = new LinkStream(this, sid, purpose, kind)
    this.streams.set(sid, stream)
    const windowMs = this.openWindowMs()
    const startedAt = Date.now()
    let bytesMark = this.heardBytesNow()
    return new Promise<LinkStream>((resolve, reject) => {
      // The one timer of this open: its first window, and each window more while the link is busy (below).
      const arm = (ms: number) => {
        const t = setTimeout(giveUp, ms)
        t.unref?.()
        return t
      }
      const giveUp = () => {
        const pending = this.opening.get(sid)
        if (!pending) return
        let heard: number | null = null
        try { heard = this.opts.heardAgoMs?.() ?? null } catch { /* a diagnostic never fails the open */ }
        // The link is busy bringing other bytes: the answer waits in line on a thin link. One more
        // window, up to the ceiling. A link that only keeps alive (pongs) gets no more.
        const waited = Date.now() - startedAt
        const ceiling = whileBusy ? this.opts.openWhileHearingMs ?? 0 : 0
        const bytesNow = this.heardBytesNow()
        const busy = bytesMark !== null && bytesNow !== null && bytesNow - bytesMark >= OPEN_BUSY_BYTES
        if (busy && heard !== null && heard < HEARING_MS && waited < ceiling) {
          bytesMark = bytesNow
          pending.timer = arm(Math.min(windowMs, ceiling - waited))
          return
        }
        this.opening.delete(sid)
        const silent = new StreamOpenTimeoutError(`no answer from ${what} within ${Math.round(Math.max(waited, windowMs) / 1000)}s${heardNote(heard)}`, heard)
        if (early) stream.failOpen(silent)
        else stream.destroy()
        reject(silent)
      }
      const timer = arm(windowMs)
      this.opening.set(sid, { resolve, reject, timer, stream, early })
      try {
        this.send({ cmd: 'stream.open', sid, ...fields })
        // Written from now on: the daemon holds it until the accept. The open's own wait goes on
        // above, and ends the stream (failOpen) when no accept comes.
        if (early) resolve(stream)
      } catch (err) {
        clearTimeout(timer)
        this.opening.delete(sid)
        this.streams.delete(sid)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  handle(msg: Record<string, unknown>): boolean {
    const ev = msg.ev
    if (typeof ev !== 'string' || !ev.startsWith('stream-')) return false
    const sid = typeof msg.sid === 'string' ? msg.sid : ''
    if (ev === 'stream-open') {
      this.incoming(msg, sid)
      return true
    }
    const pending = this.opening.get(sid)
    if (pending) {
      this.opening.delete(sid)
      clearTimeout(pending.timer)
      if (ev === 'stream-accept') {
        if (typeof msg.pid === 'number' && Number.isInteger(msg.pid)) pending.stream.remotePid = msg.pid
        pending.resolve(pending.stream)
        return true
      }
      const refused = new Error(typeof msg.error === 'string' && msg.error ? msg.error : 'the stream was refused')
      pending.stream.remoteClosed = true
      if (pending.early) pending.stream.failOpen(refused)
      else pending.stream.destroy()
      pending.reject(refused)
      return true
    }
    const stream = this.streams.get(sid)
    if (!stream) return true
    if (ev === 'stream-data') stream.onData(msg.d)
    else if (ev === 'stream-ack') stream.onAck(msg.n)
    else if (ev === 'stream-end') stream.onEnd(msg.exit)
    else if (ev === 'stream-close') stream.onClose(msg.error)
    return true
  }

  private incoming(msg: Record<string, unknown>, sid: string): void {
    if (!/^r[A-Za-z0-9_-]{1,63}$/.test(sid)) return
    const info: IncomingStreamInfo = {
      sid,
      from: typeof msg.from === 'string' ? msg.from : '',
      ...(typeof msg.home === 'string' ? { home: msg.home } : {}),
      ...(typeof msg.purpose === 'string' ? { purpose: msg.purpose } : {}),
      ...(typeof msg.port === 'number' ? { port: msg.port } : {}),
      // Any `host` the opener put in is passed on, so a hub stream that names one is refused.
      ...(msg.host !== undefined ? { host: typeof msg.host === 'string' ? msg.host.slice(0, 256) : `(${typeof msg.host})` } : {}),
    }
    let decided: StreamPlug | Promise<StreamPlug>
    try {
      decided = this.opts.accept?.(info) ?? null
    } catch (err) {
      this.refuse(sid, err)
      return
    }
    if (decided && typeof (decided as Promise<StreamPlug>).then === 'function') {
      // Decided later: by then the link may have closed or come back with the same id in use (a
      // daemon that restarted counts its ids anew). Then nothing is sent and the plug is never
      // called; the acceptor's own deadline lets go of what it holds.
      const epoch = this.epoch
      const stale = () => epoch !== this.epoch || this.streams.has(sid)
      ;(decided as Promise<StreamPlug>).then(
        (plug) => { if (!stale()) this.plugIncoming(sid, info, plug) },
        (err) => { if (!stale()) this.refuse(sid, err) },
      )
      return
    }
    this.plugIncoming(sid, info, decided as StreamPlug)
  }

  private refuse(sid: string, err?: unknown): void {
    const error = err instanceof Error && err.message ? err.message.slice(0, 200) : 'this server does not take that stream'
    try { this.send({ cmd: 'stream.close', sid, error }) } catch { /* gone */ }
  }

  private plugIncoming(sid: string, info: IncomingStreamInfo, plug: StreamPlug): void {
    if (!plug) {
      this.refuse(sid)
      return
    }
    const kind = info.purpose || (info.port !== undefined ? `${info.from}:${info.port}` : info.from)
    const stream = new LinkStream(this, sid, info.purpose ?? '', kind)
    // The owner may reject before a socket or HTTP consumer installs its listener.
    stream.on('error', () => {})
    this.streams.set(sid, stream)
    try {
      this.send({ cmd: 'stream.accept', sid })
    } catch {
      this.streams.delete(sid)
      return
    }
    plug(stream)
  }

  closeAll(reason: string): void {
    this.epoch += 1
    for (const [sid, p] of [...this.opening]) {
      this.opening.delete(sid)
      clearTimeout(p.timer)
      p.stream.remoteClosed = true
      if (p.early) p.stream.failOpen(new Error(reason))
      else p.stream.destroy()
      p.reject(new Error(reason))
    }
    for (const stream of [...this.streams.values()]) {
      stream.remoteClosed = true
      stream.cut(new Error(reason))
    }
    this.streams.clear()
    this.room.reset()
  }
}

export function createStreamEndpoint(opts: StreamEndpointOptions): StreamEndpoint {
  return new Endpoint(opts)
}

/**
 * Plug a stream into a socket, both ways. A side that ended passes its FIN on
 * and lets the other flush; one that was cut (an error, an abort) cuts the other.
 */
export function spliceStream(stream: Duplex, socket: Duplex): void {
  stream.on('error', () => socket.destroy())
  socket.on('error', () => stream.destroy())
  stream.on('close', () => { if (!socket.writableEnded) socket.destroy() })
  socket.on('close', () => { if (!stream.writableEnded) stream.destroy() })
  stream.pipe(socket)
  socket.pipe(stream)
}

export interface LoopbackForward {
  /** The 127.0.0.1 port that forwards. */
  readonly port: number
  readonly listening: boolean
  /** Connections plugged in now. */
  connections(): number
  /** Stop listening and cut every connection (what killing an `ssh -L` does). */
  close(): void
}

/**
 * Listen on 127.0.0.1 (a free port) and plug every connection into a stream of
 * its own from `open` (a port stream, say): a local forward with no ssh. A
 * connection whose stream cannot open (the link is down, nothing listens there)
 * is closed, and the next one tries again, so the same port works again once the
 * link is back.
 */
export function listenLoopback(
  open: () => Promise<Duplex>,
  onRefused?: (err: Error) => void,
): Promise<LoopbackForward> {
  const live = new Set<net.Socket>()
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    live.add(socket)
    socket.on('close', () => live.delete(socket))
    // Until the splice listens, an error here must not throw in the server.
    socket.on('error', () => {})
    open().then((stream) => {
      if (socket.destroyed) { stream.destroy(); return }
      spliceStream(stream, socket)
    }, (err: Error) => {
      onRefused?.(err)
      socket.destroy()
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      server.on('error', () => {})
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolve({
        port,
        get listening() { return server.listening },
        connections: () => live.size,
        close: () => {
          server.close()
          for (const s of [...live]) s.destroy()
        },
      })
    })
  })
}
