/**
 * A subscriber's catch-up replay (daemon-session-tailer.ts addSubscriber): the lines of a session's
 * stream file it missed, sent to that one client before the attach is answered, a piece at a time.
 *
 * A piece goes only while the client's socket holds under REPLAY_BUFFERED_MAX bytes it has not
 * written yet (Bun's buffer and the daemon's own drain queue), so a replay never puts megabytes
 * ahead of the frames sent after it: the answers to the link's other commands, its events, its
 * pongs. The file is read in pieces too, off the event loop. 2026-12-10: after a reconnect a
 * session's replay (up to 8 MB) went into the session socket at once, and every command and pong
 * of that host waited behind all of it on a thin link.
 *
 * Order stays what the client relies on: every replayed line, then the attach's answer (its
 * `currentOffset` is where the replay ended, which the client takes as its cursor: a later line
 * that came before the answer would be dropped as already seen), then the session's live lines.
 * The live lines the tailer reads meanwhile are held for that client (`hold`) and sent on the
 * turn of the event loop after the replay resolved, so after the answer its caller sends at once.
 * A second attach of the same session on the same socket waits for the first one's replay.
 */
import fs from 'node:fs'
import type { DaemonLog } from './daemon-module-deps.js'

export interface SessionReplayDeps<W> {
  sendEvent: (ws: W, ev: string, data: Record<string, unknown>, local?: Record<string, unknown>) => void
  /** Bytes the socket has taken but not written yet (Bun's buffer, the drain queue); 0 when it cannot tell. */
  buffered: (ws: W) => number
  /** Close a client whose held lines grew past what is kept: it reconnects and attaches again from its cursor. */
  close: (ws: W) => void
  logMsg: DaemonLog
  wsId: (ws: W) => number
}

/** One replay to run: [from, to) of `path`, `to` a line boundary, while `still()` holds. */
export interface ReplayJob {
  sid: string
  path: string
  from: number
  /** Where the replay ends: the tailer's last complete line when the replay began. */
  to: () => number
  /** Over this many bytes, only the newest lines go, after `marker(skipped, resumeAt)`. */
  maxBytes: number
  marker: (skippedBytes: number, resumeAt: number) => string
  /** The client still subscribes to the session. */
  still: () => boolean
}

/** A piece of the file read, and sent, at once. */
const REPLAY_PIECE = 64 * 1024
/** A piece goes while the socket holds under this many unwritten bytes. */
const REPLAY_BUFFERED_MAX = 256 * 1024
/** Live lines held for one client during its replay before it is closed instead. */
const HOLD_MAX_BYTES = 32 * 1024 * 1024
/** How often a replay waiting for its socket to drain looks again. */
const DRAIN_POLL_MS = 10

interface Held { line: string; v: number; local?: Record<string, unknown> }
interface Hold { depth: number; lines: Held[]; bytes: number; overflow: boolean; chain: Promise<void> }

export function createSessionReplay<W extends { readyState: number }>(deps: SessionReplayDeps<W>) {
  const { sendEvent, buffered, close, logMsg, wsId } = deps
  /** Per client, per session: the replays running or waiting, and the live lines held meanwhile. */
  const holds = new WeakMap<W, Map<string, Hold>>()

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

  /** Until the socket has room for another piece (or the client is gone). */
  async function drained(ws: W, job: ReplayJob): Promise<void> {
    for (;;) {
      if (ws.readyState !== 1 || !job.still()) return
      let n = 0
      try { n = buffered(ws) } catch { n = 0 }
      if (!(n >= REPLAY_BUFFERED_MAX)) return
      await sleep(DRAIN_POLL_MS)
    }
  }

  /**
   * A live line of `sid` for `ws`: held while a replay of that session to that client runs
   * (true), else the caller sends it now (false).
   */
  function hold(ws: W, sid: string, line: string, v: number, local?: Record<string, unknown>): boolean {
    const h = holds.get(ws)?.get(sid)
    if (!h) return false
    if (h.overflow) return true
    h.lines.push({ line, v, ...(local ? { local } : {}) })
    h.bytes += line.length
    if (h.bytes > HOLD_MAX_BYTES) {
      h.overflow = true
      h.lines = []
      h.bytes = 0
      logMsg('error', 'replay: live lines held during a replay overflowed, closing the client', { sid, wsId: wsId(ws), cap: HOLD_MAX_BYTES })
    }
    return true
  }

  /** Send the lines of [from, to) to `ws`, a piece at a time, each once the socket has room. */
  async function send(ws: W, job: ReplayJob, to: number): Promise<void> {
    const { sid, from, maxBytes } = job
    const capped = to - from > maxBytes
    // Over the cap, read one byte before the window so the cut can land on a line start.
    let pos = capped ? to - maxBytes - 1 : from
    let fh: fs.promises.FileHandle | null = null
    try {
      fh = await fs.promises.open(job.path, 'r')
      let carry: Buffer = Buffer.alloc(0)
      /** File offset of carry[0]. */
      let base = pos
      let skipToLine = capped
      while (pos < to) {
        if (ws.readyState !== 1 || !job.still()) return
        const len = Math.min(REPLAY_PIECE, to - pos)
        const piece = Buffer.allocUnsafe(len)
        const { bytesRead } = await fh.read(piece, 0, len, pos)
        if (bytesRead <= 0) break
        pos += bytesRead
        const buf = carry.length ? Buffer.concat([carry, piece.subarray(0, bytesRead)]) : piece.subarray(0, bytesRead)
        let start = 0
        if (skipToLine) {
          const nl = buf.indexOf(10)
          if (nl === -1) { carry = Buffer.alloc(0); base = pos; continue }
          skipToLine = false
          start = nl + 1
          const resumeAt = base + start
          const skippedBytes = resumeAt - from
          logMsg('warn', 'addSubscriber: catch-up capped', { sid, fromOffset: from, currentOffset: to, skippedBytes, cap: maxBytes })
          // Same shape as appendSystemMarker's lines, but sent to this ws only and never written
          // to the file. Its v is where the replay resumes.
          if (ws.readyState === 1) { try { sendEvent(ws, 'jsonl', { sid, line: job.marker(skippedBytes, resumeAt), v: resumeAt }) } catch {} }
        }
        for (;;) {
          const nl = buf.indexOf(10, start)
          if (nl === -1) break
          // v: the end-of-line byte offset, stamped as the live tailer stamps it, so the client
          // dedupes a replayed line against the same v it may already have seen live.
          const v = base + nl + 1
          const line = buf.toString('utf-8', start, nl)
          start = nl + 1
          if (!line.trim() || ws.readyState !== 1) continue
          // Skip transient permission-protocol lines on replay. control_request/
          // control_response are RPC handshake lines, not session history; replaying
          // them resurrects stale permission prompts in the UI. A genuinely-pending
          // request is recovered out-of-band via `pendingCtrl` (returned on attach),
          // NOT via replay — so dropping all control lines here loses nothing.
          // Prefix match: '"control_request"' misses control_request_progress
          // (heartbeats for in-flight side_question requests, inc-1786165723472)
          // and any future control_* variant — the whole family is plumbing.
          if (line.includes('"type":"control_')) continue
          try { sendEvent(ws, 'jsonl', { sid, line, v }) } catch {}
        }
        carry = start < buf.length ? Buffer.from(buf.subarray(start)) : Buffer.alloc(0)
        base += start
        await drained(ws, job)
      }
    } finally {
      try { await fh?.close() } catch {}
    }
  }

  /**
   * Replay `job` to `ws`; resolves with where the replay ended, once its last line went. The caller
   * answers the attach right then (in the same tick): the live lines held meanwhile go on the next
   * turn of the event loop, after that answer.
   */
  function run(ws: W, job: ReplayJob): Promise<number> {
    let perWs = holds.get(ws)
    if (!perWs) { perWs = new Map(); holds.set(ws, perWs) }
    let h = perWs.get(job.sid)
    if (!h) { h = { depth: 0, lines: [], bytes: 0, overflow: false, chain: Promise.resolve() }; perWs.set(job.sid, h) }
    const mine = h
    const table = perWs
    mine.depth++
    const done = mine.chain.then(async () => {
      const to = job.to()
      try {
        if (job.from < to) {
          const bytesToRead = to - job.from
          // Catch-up replay > 256KB is suspicious — it usually means the client
          // passed an offset from a DIFFERENT file (canonical vs stream mismatch),
          // and we're about to spam them with a huge replay that looks like "UI is
          // replaying the whole conversation". Log before doing it so we can trace.
          logMsg(bytesToRead > 256 * 1024 ? 'warn' : 'info', bytesToRead > 256 * 1024 ? 'addSubscriber: large catch-up replay' : 'addSubscriber: replay', {
            sid: job.sid, fromOffset: job.from, currentOffset: to, bytesToRead,
          })
          try { await send(ws, job, to) } catch (err) {
            logMsg('warn', 'addSubscriber: replay failed', { sid: job.sid, wsId: wsId(ws), error: String(err) })
          }
        }
      } finally {
        mine.depth--
        if (mine.depth === 0) setImmediate(() => release(ws, job.sid, table, mine, to))
      }
      return to
    })
    mine.chain = done.then(() => {}, () => {})
    return done
  }

  /** The replays of `sid` to `ws` are done and answered: the live lines held meanwhile go now. */
  function release(ws: W, sid: string, table: Map<string, Hold>, mine: Hold, to: number): void {
    // Another attach began a replay meanwhile: its own end releases them.
    if (mine.depth > 0) return
    if (table.get(sid) === mine) table.delete(sid)
    const lines = mine.lines
    mine.lines = []
    mine.bytes = 0
    if (mine.overflow) { try { close(ws) } catch {} return }
    if (ws.readyState !== 1) return
    // Held lines the replay also carried (v at or before its end) are not sent twice.
    for (const l of lines) {
      if (l.v <= to) continue
      try { sendEvent(ws, 'jsonl', { sid, line: l.line, v: l.v }, l.local) } catch {}
    }
  }

  return { run, hold }
}

export type SessionReplay<W extends { readyState: number }> = ReturnType<typeof createSessionReplay<W>>
