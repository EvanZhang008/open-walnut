/**
 * A client of a daemon runtime inside the same process (DaemonRuntime.connect, daemon-standalone.ts):
 * the whole surface a socket client has (its commands, its replies, the events it subscribed to),
 * with no socket and no JSON between.
 *   - A command is handed to the runtime's command handler as the object it is, in the call.
 *   - A command the runtime answers by function (`direct`, daemon-standalone.ts callCommand) can
 *     be called instead (call()): its reply comes back from the call, never through onFrame, the
 *     queue or a later turn; the runtime runs the same gates for it as for a frame. So a direct
 *     reply can reach the caller before events the runtime queued for this client earlier (a
 *     triggers.run's trigger.fired, say): no caller may read a reply as "its events came first".
 *   - What the runtime sends this client (sendFrame) arrives as the object it built, in order, on
 *     a later turn of the loop (setImmediate): as off a socket, never inside the command that sent
 *     it, and never in the same turn as the runtime's own work. A backlog is handed over under the
 *     loop's shared budget (loop-budget.ts), so the loop's timers and requests run between.
 *   - A frame the runtime still has only as text (a relay that forwards bytes) is parsed once.
 * Frames are shared objects: neither side mutates one it was handed, and each is what JSON could
 * carry. With `checkFrames` (tests, WALNUT_IN_PROCESS_FRAME_CHECK=1 in the runtime's env) both hold
 * for every frame either way: it is frozen (a write throws) and one that JSON would change (a Date,
 * a Map, a Buffer, an undefined field) is reported.
 *
 * The runtime sees the client as one of its sockets (`ws`): it is in its client set, the keepalive
 * pings it (answered at once), and its close goes through the runtime's disconnect.
 */

import { sharedLoopBudget, type LoopBudget } from './loop-budget.js'
import type { RangeBytesAnswer } from './daemon-fs-read.js'

export type Frame = Record<string, unknown>

export interface InProcessClientDeps<Ws> {
  /** The runtime's command handler for one frame from `ws`. */
  handleCommandFrame(ws: Ws, frame: Frame): void
  /** The commands the runtime answers by function, and the call of one (its reply frame). */
  direct?: { has(cmd: unknown): boolean; call(ws: Ws, frame: Frame): Promise<Frame> | null }
  /**
   * An fs.readRange called for its bytes (DaemonClient.readRange): its answer, or null when the
   * runtime answers this one only as a frame.
   */
  rangeBytes?(ws: Ws, frame: Frame): Promise<RangeBytesAnswer> | null
  /** The client joined (the runtime's client set). */
  register(ws: Ws): void
  /** The client left: the runtime's disconnect (subscriptions, relays). */
  unregister(ws: Ws): void
  /** Proof of life (the runtime's keepalive). */
  heardFrom(ws: Ws, readThrough?: number): void
  warn(msg: string, data: Record<string, unknown>): void
  /** Freeze every frame and report one JSON would change (tests). */
  checkFrames?: boolean
  /** The clock a request's wait is measured on (tests); Date.now otherwise. */
  now?: () => number
}

/** A request that waited longer than this, not running (before it started, its reply in the queue), is warned about. */
export const IN_PROCESS_SLOW_REQUEST_MS = 250
/** At most one such warn per command per this long: a drain's pause holds every command at once. */
const SLOW_REQUEST_LINE_MS = 10_000
/** Requests timed at most at once (one that never answers leaves an entry). */
const MAX_PENDING = 1024

function deepFreeze(value: unknown): void {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return
  Object.freeze(value)
  for (const v of Object.values(value)) deepFreeze(v)
}

/** Whether `a` is exactly what JSON gives back for it (plain objects, arrays, strings, finite numbers, booleans, null). */
export function isPlainJson(a: unknown): boolean {
  if (a === null || typeof a === 'string' || typeof a === 'boolean') return true
  if (typeof a === 'number') return Number.isFinite(a)
  if (Array.isArray(a)) return a.every(isPlainJson)
  if (typeof a !== 'object') return false
  const proto = Object.getPrototypeOf(a)
  if (proto !== Object.prototype && proto !== null) return false
  return Object.values(a as Record<string, unknown>).every((v) => v !== undefined && isPlainJson(v))
}

export interface InProcessClient {
  send(frame: Frame): void
  /**
   * A command frame the runtime answers by function: its reply frame (null when the client closed
   * before it came). null at once for any other command: send() it.
   */
  call(frame: Frame): Promise<Frame | null> | null
  /** An fs.readRange frame called for its bytes, never a reply frame (DaemonClient.readRange); null as there. */
  readRange(frame: Frame): Promise<RangeBytesAnswer | null> | null
  request(cmd: string, params?: Record<string, unknown>): Promise<Frame>
  close(): void
}

/** The socket-shaped object the runtime holds for one in-process client. */
export interface InProcessWs {
  data: Record<string, unknown> & { deliverFrame: (frame: Frame) => void; noteStarted: (id: unknown) => void }
  readyState: number
  send(payload: string): number
  ping(): void
  terminate(): void
  close(): void
}

const OPEN = 1
const CLOSED = 3

export function createInProcessClient<Ws>(
  deps: InProcessClientDeps<Ws>,
  onFrame: (frame: Frame) => void,
  onClose?: () => void,
  budget: LoopBudget = sharedLoopBudget,
): { client: InProcessClient; ws: InProcessWs } {
  // request()'s own ids count down from -1: a caller's send() uses positive ones, as on a socket.
  let nextOwnId = 0
  let closedByClient = false
  const waiting = new Map<number, (frame: Frame) => void>()
  const queue: Frame[] = []
  let flushing = false
  let head = 0
  // How long a request waited before its command ran, and its reply before it was served (2026-12-13:
  // after a host's restart its first history reads waited 14 s and more before their window read
  // began, and nothing said where). By id: when handed over, when the runtime started it
  // (ws.data.noteStarted, daemon-standalone.ts), when its reply joined the queue.
  const now = deps.now ?? Date.now
  type Way = 'frame' | 'direct' | 'bytes'
  const pending = new Map<number, { cmd: unknown; way: Way; at: number; startedAt?: number; queuedAt?: number }>()
  // Per command: when its last line went out, and the waits since that were not logged (said on the next line).
  const slowLines = new Map<string, { at: number; quiet: number }>()
  const track = (frame: Frame, way: Way) => {
    if (typeof frame.id !== 'number' || pending.has(frame.id)) return
    // A command never answered leaves its entry: the oldest go past a bound.
    if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!)
    pending.set(frame.id, { cmd: frame.cmd, way, at: now() })
  }
  /**
   * The request numbered `id` is answered (its reply handed to the caller): a warn when the time it
   * did not spend running (its wait to start, its reply's wait in the queue) is over the line.
   * A command that only ran long is not this line's (a history read's own line names its steps).
   */
  const served = (id: unknown) => {
    if (typeof id !== 'number' || pending.size === 0) return
    const p = pending.get(id)
    if (!p) return
    pending.delete(id)
    const t = now()
    const startWaitMs = p.startedAt !== undefined ? p.startedAt - p.at : undefined
    const replyQueuedMs = p.queuedAt !== undefined ? t - p.queuedAt : undefined
    if ((startWaitMs ?? 0) + (replyQueuedMs ?? 0) <= IN_PROCESS_SLOW_REQUEST_MS) return
    const key = String(p.cmd)
    const last = slowLines.get(key)
    if (last && t - last.at < SLOW_REQUEST_LINE_MS) { last.quiet++; return }
    if (slowLines.size >= 256) slowLines.delete(slowLines.keys().next().value!)
    slowLines.delete(key)
    slowLines.set(key, { at: t, quiet: 0 })
    const ranUntil = p.queuedAt ?? t
    // `waitMs`: hand-over to served; `startWaitMs`: before the runtime started it (a drain's pause, a lane's queue); `runMs`: its run;
    // `replyQueuedMs`/`queueLength`: its reply's wait in the queue and what was still behind it;
    // `inFlight`: this client's other requests not yet answered.
    deps.warn('in-process client: request waited long for its answer', {
      cmd: p.cmd, way: p.way, waitMs: t - p.at,
      ...(startWaitMs !== undefined ? { startWaitMs, runMs: ranUntil - p.startedAt! } : {}),
      ...(replyQueuedMs !== undefined ? { replyQueuedMs, queueLength: queue.length - head } : {}),
      inFlight: pending.size, ...(last?.quiet ? { slowNotLogged: last.quiet } : {}),
    })
  }
  /** served(), never a throw at its caller: a flush it stopped would leave every later reply waiting. */
  const servedSafe = (id: unknown) => {
    try { served(id) } catch { /* timing only */ }
  }
  const flush = () => {
    while (head < queue.length) {
      if (budget.over()) { setImmediate(flush); return }
      const frame = queue[head]!
      queue[head++] = undefined as unknown as Frame
      if (pending.size > 0 && frame.ev === undefined) servedSafe(frame.id)
      // An answer carries its command's id; an event (`ev`) is never one, whatever its fields.
      const own = typeof frame.id === 'number' && frame.id < 0 && frame.ev === undefined ? waiting.get(frame.id) : undefined
      if (own) { waiting.delete(frame.id as number); own(frame); continue }
      try { onFrame(frame) } catch (err) { deps.warn('in-process client: frame handler threw', { error: err instanceof Error ? (err.stack ?? err.message) : String(err) }) }
    }
    queue.length = 0
    head = 0
    flushing = false
  }
  const checked = (frame: Frame, way: string): Frame => {
    if (!deps.checkFrames) return frame
    if (!isPlainJson(frame)) deps.warn('in-process frame is not plain JSON', { way, cmd: frame.cmd, ev: frame.ev, id: frame.id })
    deepFreeze(frame)
    return frame
  }
  const deliver = (frame: Frame) => {
    if (ws.readyState !== OPEN) return
    checked(frame, 'to the client')
    if (pending.size > 0 && typeof frame.id === 'number' && frame.ev === undefined) {
      const p = pending.get(frame.id)
      if (p && p.way === 'frame' && p.queuedAt === undefined) p.queuedAt = now()
    }
    queue.push(frame)
    if (!flushing) { flushing = true; setImmediate(flush) }
  }
  const noteStarted = (id: unknown) => {
    const p = typeof id === 'number' ? pending.get(id) : undefined
    if (p && p.startedAt === undefined) p.startedAt = now()
  }
  const ws: InProcessWs = {
    data: { deliverFrame: deliver, noteStarted },
    readyState: OPEN,
    // Text the runtime had as text only: parsed once, then handed over as above.
    send(payload: string): number {
      if (ws.readyState !== OPEN) return 0
      try {
        const frame = JSON.parse(payload) as unknown
        if (frame && typeof frame === 'object' && !Array.isArray(frame)) deliver(frame as Frame)
      } catch { /* not a frame */ }
      return payload.length || 1
    },
    // Nothing between: a ping is answered at once (the keepalive hears it).
    // Frames go over at once, so everything sent before the ping has been handed over (readThroughAt).
    ping(): void { deps.heardFrom(socket, Date.now()) },
    terminate(): void { ws.close() },
    close(): void {
      if (ws.readyState !== OPEN) return
      ws.readyState = CLOSED
      queue.length = 0
      head = 0
      pending.clear()
      deps.unregister(socket)
      for (const answer of waiting.values()) answer({ ok: false, error: 'client closed' })
      waiting.clear()
      if (!closedByClient && onClose) {
        try { onClose() } catch (err) { deps.warn('in-process client: close handler threw', { error: String(err) }) }
      }
    },
  }
  const socket = ws as unknown as Ws
  deps.heardFrom(socket)
  deps.register(socket)

  // The handler answers its own errors; one that escapes it is answered here, never thrown at the caller.
  const failed = (frame: Frame, err: unknown): Frame => {
    deps.warn('in-process client: command handler threw', { cmd: frame.cmd, error: err instanceof Error ? (err.stack ?? err.message) : String(err) })
    return { id: frame.id, ok: false, error: `command failed in the Walnut server: ${err instanceof Error ? err.message : String(err)}` }
  }
  const handOver = (frame: Frame) => {
    checked(frame, 'to the runtime')
    deps.heardFrom(socket)
    track(frame, 'frame')
    try { deps.handleCommandFrame(socket, frame) } catch (err) {
      const reply = failed(frame, err)
      if (typeof frame.id === 'number') deliver(reply)
    }
  }
  const call = (frame: Frame): Promise<Frame | null> | null => {
    if (ws.readyState !== OPEN) throw new Error('in-process client of the Walnut server is closed')
    if (!deps.direct?.has(frame.cmd)) return null
    checked(frame, 'to the runtime')
    deps.heardFrom(socket)
    track(frame, 'direct')
    let answered: Promise<Frame> | null
    try { answered = deps.direct.call(socket, frame) } catch (err) { answered = Promise.resolve(failed(frame, err)) }
    if (!answered) { if (typeof frame.id === 'number') pending.delete(frame.id); return null }
    const done = () => servedSafe(frame.id)
    // A reply to a client that closed meanwhile is dropped, as a frame to it would be.
    return answered.then((reply) => (ws.readyState === OPEN ? (done(), checked(reply, 'to the client')) : null), (err) => (ws.readyState === OPEN ? (done(), failed(frame, err)) : null))
  }
  // The command frame is checked as any other; its answer is bytes, never a frame, so it is not.
  const readRange = (frame: Frame): Promise<RangeBytesAnswer | null> | null => {
    if (ws.readyState !== OPEN) throw new Error('in-process client of the Walnut server is closed')
    if (!deps.rangeBytes) return null
    checked(frame, 'to the runtime')
    deps.heardFrom(socket)
    const threw = (err: unknown): RangeBytesAnswer => {
      const reply = failed(frame, err)
      return { ok: false, error: typeof reply.error === 'string' ? reply.error : String(err) }
    }
    track(frame, 'bytes')
    let answered: Promise<RangeBytesAnswer> | null
    try { answered = deps.rangeBytes(socket, frame) } catch (err) { answered = Promise.resolve(threw(err)) }
    if (!answered) { if (typeof frame.id === 'number') pending.delete(frame.id); return null }
    const done = () => servedSafe(frame.id)
    // An answer to a client that closed meanwhile is dropped, as a frame to it would be.
    return answered.then((got) => (ws.readyState === OPEN ? (done(), got) : null), (err) => (ws.readyState === OPEN ? (done(), threw(err)) : null))
  }
  const client: InProcessClient = {
    send(frame) {
      if (ws.readyState !== OPEN) throw new Error('in-process client of the Walnut server is closed')
      handOver(frame)
    },
    call,
    readRange,
    request(cmd, params = {}) {
      if (ws.readyState !== OPEN) return Promise.resolve({ ok: false, error: 'client closed' })
      const id = --nextOwnId
      return new Promise((resolve) => {
        waiting.set(id, resolve)
        const frame = { ...params, id, cmd }
        const answered = call(frame)
        if (!answered) { handOver(frame); return }
        void answered.then((reply) => {
          const own = waiting.get(id)
          if (own && reply) { waiting.delete(id); own(reply) }
        })
      })
    },
    close() { closedByClient = true; ws.close() },
  }
  return { client, ws }
}
