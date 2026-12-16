/**
 * How many ClaudeCodeSession objects this heap still holds, and what their own fields keep.
 *
 * 2026-12-16: the Mac server's live heap grew 1 to 2 GB an hour and sometimes dropped back while
 * the ledger's holders stayed flat, and its growth followed session activity. A session object keeps
 * per-turn maps and sets (stream keys, queued lines, background tasks, permission requests) that
 * no holder counted, and an object no runner holds any more is only seen as one still alive here.
 *
 * Each object is noted when made (a weak reference: noting never keeps it alive) and drops out when
 * the collector takes it. The ledger reads every `memory sample`: `ccSessions` is the count alive, and
 * the holder `claude-code-session.instances` walks the own fields of up to SAMPLE of them (memory-shape.ts
 * shapeOf, at most VISITS cells each) and scales to all.
 */
import { registerMemoryHolder, registerSampleNote } from '../core/observability/memory-ledger.js'
import { addShape, shapeBytes, shapeOf, type HeapShape } from '../core/observability/memory-shape.js'

const live = new Set<WeakRef<object>>()
const gone = new FinalizationRegistry<WeakRef<object>>((ref) => { live.delete(ref) })

const SAMPLE = 48
const VISITS = 1500

/** Note a session object as it is made. */
export function noteLiveSession(session: object): void {
  const ref = new WeakRef(session)
  live.add(ref)
  gone.register(session, ref)
}

/** The session objects still alive in this heap. */
export function liveSessions(): object[] {
  const out: object[] = []
  for (const ref of live) {
    const s = ref.deref()
    if (s) out.push(s)
    else live.delete(ref)
  }
  return out
}

/** What the live session objects' own fields hold, sampled. */
export function liveSessionsReading(sessions: readonly object[] = liveSessions()): { entries: number; objects: number; bytes: number } {
  const n = sessions.length
  if (n === 0) return { entries: 0, objects: 0, bytes: 0 }
  const step = Math.max(1, Math.floor(n / SAMPLE))
  const part: HeapShape = { chars: 0, objects: 0, bytes: 0 }
  let walked = 0
  for (let i = 0; i < n; i += step) {
    const s = sessions[i] as Record<string, unknown>
    // A class instance is one cell to shapeOf: walk its own fields as a plain record would be.
    const fields: Record<string, unknown> = {}
    for (const k of Object.keys(s)) fields[k] = s[k]
    addShape(part, shapeOf(fields, 4, VISITS))
    walked++
  }
  const total = addShape({ chars: 0, objects: 0, bytes: 0 }, part, n / walked)
  return { entries: n, objects: Math.round(total.objects), bytes: shapeBytes(total) }
}

registerMemoryHolder({ name: 'claude-code-session.instances', budgetBytes: 96 * 1048576, read: () => liveSessionsReading() })
registerSampleNote('ccSessions', () => liveSessions().length)

/** Tests only: forget every noted session. */
export function _forgetLiveSessionsForTesting(): void { live.clear() }
