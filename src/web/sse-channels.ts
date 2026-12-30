import type { Request, Response } from 'express'
import { log } from '../logging/index.js'

// ─── Generic SSE channel: per-key ring buffer + replay ─────────────────────
//
// Extracted from the api-v1 conversation stream so session streams (and any
// future SSE surface) share one implementation: process-global monotonic seq,
// ring-capped replay window, Last-Event-ID replay, periodic comment pings,
// explicit flush past the compression middleware.

interface SseEvent { seq: number; event: string; data: unknown }
/** A test run's own connection (`x-walnut-test-run`, src/core/test-run.ts): it sees test objects. */
interface SseConn {
  res: Response; ping: NodeJS.Timeout; testViewer: boolean
  /** What this connection was already told (emitSse `once`), until an event clears it. */
  marks: Set<string>
}
/** Who an event goes to: everyone, people only (not a test run's connection), or test runs only. */
export type SseAudience = 'all' | 'people' | 'test-viewers'
interface Channel {
  events: SseEvent[]; conns: Set<SseConn>; lastActiveAt: number
  /** The newest seq the ring no longer holds: a client that has less than this missed something for good. */
  lostThrough: number
}

/** Ring cap per channel — a turn rarely exceeds a few hundred events. */
const RING_MAX = 512
/** Marks one connection keeps (emitSse `once`); past it they are dropped, which only repeats an event. */
const MARKS_MAX = 4096
const PING_INTERVAL_MS = 25_000
/** Drop a channel's replay window after this long with no subscribers AND no
 *  emits. Long enough for a page reload / brief tunnel blip to still replay;
 *  without it every session/conversation key ever streamed keeps up to 512
 *  events (unbounded bytes) for the life of the process. */
const IDLE_CHANNEL_TTL_MS = 10 * 60_000
const SWEEP_INTERVAL_MS = 60_000

const channels = new Map<string, Channel>()
// PROCESS-GLOBAL, not per-channel: the idle sweeper deletes and re-creates
// channels, and a per-channel counter restarting at 0 would collide with the
// browser's held Last-Event-ID — the reconnect would silently filter out every
// new event as "already seen". Global seq means a rebuilt channel's ids are
// always larger than anything a client has.
let nextSeq = 0

let sweepTimer: NodeJS.Timeout | null = null
function ensureSweeper(): void {
  if (sweepTimer) return
  sweepTimer = setInterval(() => {
    const cutoff = Date.now() - IDLE_CHANNEL_TTL_MS
    for (const [key, ch] of channels) {
      if (ch.conns.size === 0 && ch.lastActiveAt < cutoff) channels.delete(key)
    }
  }, SWEEP_INTERVAL_MS)
  sweepTimer.unref?.()
}

function getChannel(key: string): Channel {
  let ch = channels.get(key)
  if (!ch) {
    ch = { events: [], conns: new Set(), lastActiveAt: Date.now(), lostThrough: nextSeq - 1 }
    channels.set(key, ch)
    ensureSweeper()
  } else {
    ch.lastActiveAt = Date.now()
  }
  return ch
}

function writeSseEvent(res: Response, ev: SseEvent): void {
  res.write(`id: ${ev.seq}\nevent: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`)
  // compression() buffers responses — flush after every event or SSE stalls.
  ;(res as Response & { flush?: () => void }).flush?.()
}

/**
 * Emit an event into the channel's ring buffer + all live SSE conns.
 * `reset: true` starts a fresh replay window (turn boundary) — seq stays
 * monotonic across resets so a stale Last-Event-ID never replays old events.
 * `buffer: false` skips the ring entirely (live fan-out only) — for channels
 * whose subscribers get a fresh snapshot on attach (e.g. the mobile events
 * feed): replaying stale history there would OVERWRITE the newer snapshot.
 * `once: <mark>`: a connection already holding the mark skips the event, one it is written to takes
 * it; `clears: <mark>`: each connection the event is written to drops it. Per connection, so one
 * that attaches later is told on the next event. Live fan-out only: a replayed ring knows no marks,
 * so either needs `buffer: false`.
 */
export function emitSse(
  key: string, event: string, data: unknown,
  opts?: { reset?: boolean; buffer?: boolean; audience?: SseAudience; once?: string; clears?: string },
): void {
  if ((opts?.once !== undefined || opts?.clears !== undefined) && opts.buffer !== false) {
    throw new TypeError('emitSse: once and clears need buffer: false')
  }
  const ch = getChannel(key)
  if (opts?.reset) dropFromRing(ch, ch.events.length)
  const ev: SseEvent = { seq: nextSeq++, event, data }
  const audience = opts?.audience ?? 'all'
  // The ring replays to every later subscriber, so only an event for everyone goes in it.
  if (opts?.buffer !== false && audience === 'all') {
    ch.events.push(ev)
    dropFromRing(ch, ch.events.length - RING_MAX)
  }
  for (const conn of ch.conns) {
    if (audience === 'people' && conn.testViewer) continue
    if (audience === 'test-viewers' && !conn.testViewer) continue
    if (opts?.once !== undefined) {
      if (conn.marks.has(opts.once)) continue
      if (conn.marks.size >= MARKS_MAX) conn.marks.clear()
      conn.marks.add(opts.once)
    }
    if (opts?.clears !== undefined) conn.marks.delete(opts.clears)
    try { writeSseEvent(conn.res, ev) } catch { /* dead conn — close handler cleans up */ }
  }
}

function dropFromRing(ch: Channel, count: number): void {
  if (count <= 0) return
  const gone = ch.events.splice(0, count)
  ch.lostThrough = Math.max(ch.lostThrough, gone[gone.length - 1]!.seq)
}

/**
 * Events of this channel were lost before they reached it (its source was away for a moment): said to every
 * connection as `replay {gap: true}`, and to one that comes back later with an id from before.
 */
export function noteSseGap(key: string): void {
  const ch = channels.get(key)
  if (!ch) return
  // The seq of the frame itself: who got it knows, and anyone else is behind it.
  ch.lostThrough = nextSeq
  emitSse(key, 'replay', { gap: true }, { buffer: false })
}

/** Number of live SSE connections on a channel (interest-set bookkeeping). */
export function sseConnCount(key: string): number {
  return channels.get(key)?.conns.size ?? 0
}

/**
 * Attach an HTTP response as an SSE subscriber: writes headers, replays the
 * current window (after Last-Event-ID when provided), starts pings, and
 * cleans up on close. Caller does auth/existence checks BEFORE calling.
 *
 * `onAttach(write)` runs after headers but before replay — for one-off
 * per-connection events (e.g. a snapshot). Events written this way carry no
 * SSE id, so they never disturb Last-Event-ID replay bookkeeping.
 *
 * `saysReplay` writes one id-less `replay {through, gap?}` in front of the replay: events up to the id
 * `through` happened before this connection, and with `gap` some after the client's last one are gone.
 *
 * `replay: false` skips the ring replay entirely — pair it with
 * `emitSse(..., { buffer: false })` on channels whose attach snapshot already
 * carries the full state (replaying pre-snapshot history would regress it).
 */
export function attachSse(
  key: string,
  req: Request,
  res: Response,
  opts?: {
    onClose?: () => void
    onAttach?: (write: (event: string, data: unknown) => void) => void
    replay?: boolean
    saysReplay?: boolean
    /** A test run's own connection: it gets the events for test viewers, not those for people. */
    testViewer?: boolean
  },
): void {
  res.status(200)
  res.setHeader('Content-Type', 'text/event-stream')
  // no-transform keeps proxies AND the compression middleware from buffering.
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders?.()
  res.write(': connected\n\n')
  ;(res as Response & { flush?: () => void }).flush?.()

  const ch = getChannel(key)

  opts?.onAttach?.((event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    ;(res as Response & { flush?: () => void }).flush?.()
  })

  // Replay: with Last-Event-ID → events after it; without → the whole
  // current-turn window (late joiners see the in-flight turn from the top).
  // Skipped for replay:false channels — their attach snapshot is the truth.
  if (opts?.replay !== false) {
    const lastIdRaw = req.header('Last-Event-ID')
      ?? (typeof req.query.lastEventId === 'string' ? req.query.lastEventId : undefined)
    const lastSeq = lastIdRaw != null && lastIdRaw !== '' ? Number(lastIdRaw) : null
    if (opts?.saysReplay) {
      // An id this process never gave is from before its start: what came between is unknown.
      const gap = lastSeq != null && Number.isFinite(lastSeq) && (lastSeq < ch.lostThrough || lastSeq >= nextSeq)
      res.write(`event: replay\ndata: ${JSON.stringify({ through: nextSeq - 1, ...(gap ? { gap: true } : {}) })}\n\n`)
    }
    for (const ev of ch.events) {
      if (lastSeq != null && Number.isFinite(lastSeq) && ev.seq <= lastSeq) continue
      writeSseEvent(res, ev)
    }
  }

  const conn: SseConn = {
    res,
    testViewer: opts?.testViewer === true,
    marks: new Set(),
    ping: setInterval(() => {
      try {
        res.write(': ping\n\n')
        ;(res as Response & { flush?: () => void }).flush?.()
      } catch { /* close handler cleans up */ }
    }, PING_INTERVAL_MS),
  }
  ch.conns.add(conn)

  // The OPEN belongs in the log too, and only this function can say it. The
  // request logger can name a stream when it ends (its response is never
  // "finished", so that line arrives on the abort path), but a feed that is
  // healthy and open for hours would otherwise leave the server with no record
  // that anything is subscribed at all. Paired with `reqId`, the two lines
  // bracket one stream's whole life.
  log.web.info(`SSE open ${req.method} ${req.originalUrl}`, {
    reqId: req.reqId, channel: key, conns: ch.conns.size,
  })

  req.on('close', () => {
    clearInterval(conn.ping)
    ch.conns.delete(conn)
    ch.lastActiveAt = Date.now() // idle TTL counts from last disconnect
    opts?.onClose?.()
  })
}

/** Test-only: remove one idle channel without resetting the process sequence. */
export function _deleteSseChannelForTesting(key: string): void {
  const ch = channels.get(key)
  if (ch?.conns.size === 0) channels.delete(key)
}

/** Test-only: inspect the buffered IDs for one channel. */
export function _sseEventIdsForTesting(key: string): number[] {
  return channels.get(key)?.events.map(event => event.seq) ?? []
}

/** Close all live SSE connections (server shutdown / tests). */
export function closeAllSseChannels(): void {
  for (const ch of channels.values()) {
    for (const conn of ch.conns) {
      clearInterval(conn.ping)
      try { conn.res.end() } catch { /* already closed */ }
    }
    ch.conns.clear()
  }
  channels.clear()
  if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null }
}
