/**
 * What the session daemon's runtime holds, for the memory ledger of a server that runs it in its
 * own process (in-process-daemon.ts): there it shares the server's heap, and on 2026-12-16 the
 * Mac's live heap grew 1 to 2 GB an hour with nothing registered naming it, while the growth
 * followed session activity. Read at each `memory sample` (DaemonRuntime.memory), on the event loop:
 * sampled, never a full walk (memory-shape.ts shapeOf).
 *
 * Rows, by what they count:
 *   sessions    each CLI session's record: its fold and task state, last snapshot, cron marks, args
 *               (subscribers counted, never walked: they are the clients)
 *   sendQueues  the frames each client socket holds back while it cannot take them (backpressure)
 *   agentSubs   the agent transcript tails each client follows, and the line carries they hold
 *   pending     relays, gateway calls and lane opens waiting for an answer
 */
import { addShape, shapeBytes, shapeOf, type HeapShape } from '../core/observability/memory-shape.js'

export interface DaemonMemoryRow { name: string; entries: number; objects: number; bytes: number }
export interface DaemonMemoryReading {
  /** CLI sessions this runtime manages, and how many of them run now. */
  cliSessions: number
  cliRunning: number
  rows: DaemonMemoryRow[]
}

/** What the reading is taken from: the runtime's own maps, as they are. */
export interface DaemonMemoryState {
  sessions: ReadonlyMap<string, { state?: string; subscribers?: { size: number } }>
  clients: Iterable<{ data?: { sendQueue?: readonly string[]; sendQueueBytes?: number } | undefined }>
  agentSubs: ReadonlyMap<string, { files?: ReadonlyMap<string, { carry?: { byteLength: number } }> }>
  /** Each waiting set's size (relays, gateway calls, lane opens). */
  pending: readonly number[]
}

const SAMPLE_SESSIONS = 32
const VISITS = 2000

/** Session fields that are processes, timers or clients: counted as one cell, never walked. */
const NOT_WALKED = new Set(['proc', 'watcher', 'orphanPollTimer', 'snapshotTimer', 'turnRetryTimer', 'startTimeRead', 'subscribers'])

function sessionsRow(sessions: DaemonMemoryState['sessions']): DaemonMemoryRow {
  const n = sessions.size
  if (n === 0) return { name: 'daemon.sessions', entries: 0, objects: 0, bytes: 0 }
  const step = Math.max(1, Math.floor(n / SAMPLE_SESSIONS))
  const part: HeapShape = { chars: 0, objects: 0, bytes: 0 }
  let walked = 0
  let i = 0
  let subscribers = 0
  for (const s of sessions.values()) {
    subscribers += s.subscribers?.size ?? 0
    if (i++ % step !== 0) continue
    const fields: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(s)) if (!NOT_WALKED.has(k)) fields[k] = v
    addShape(part, shapeOf(fields, 5, VISITS))
    part.objects += NOT_WALKED.size
    walked++
  }
  const total = addShape({ chars: 0, objects: subscribers, bytes: 0 }, part, n / walked)
  return { name: 'daemon.sessions', entries: n, objects: Math.round(total.objects), bytes: shapeBytes(total) }
}

/** The runtime's memory now. */
export function daemonMemoryReading(state: DaemonMemoryState): DaemonMemoryReading {
  let cliRunning = 0
  for (const s of state.sessions.values()) if (s.state === 'running') cliRunning++
  let frames = 0
  let frameBytes = 0
  let clients = 0
  for (const c of state.clients) {
    clients++
    frames += c.data?.sendQueue?.length ?? 0
    frameBytes += c.data?.sendQueueBytes ?? 0
  }
  let files = 0
  let carryBytes = 0
  for (const sub of state.agentSubs.values()) {
    for (const f of sub.files?.values() ?? []) { files++; carryBytes += f.carry?.byteLength ?? 0 }
  }
  const pending = state.pending.reduce((n, k) => n + k, 0)
  return {
    cliSessions: state.sessions.size,
    cliRunning,
    rows: [
      sessionsRow(state.sessions),
      // A held frame is a JSON string: its bytes as two a char at most, and one cell.
      { name: 'daemon.sendQueues', entries: frames, objects: frames, bytes: shapeBytes({ chars: frameBytes, objects: frames + clients, bytes: 0 }) },
      { name: 'daemon.agentSubs', entries: state.agentSubs.size, objects: files * 3, bytes: shapeBytes({ chars: 0, objects: state.agentSubs.size + files * 3, bytes: carryBytes }) },
      // A waiting call: its entry, its timer and its answer function (a closure), about four cells.
      { name: 'daemon.pending', entries: pending, objects: pending * 4, bytes: shapeBytes({ chars: 0, objects: pending * 4, bytes: 0 }) },
    ],
  }
}
