/**
 * What Walnut told a session, read in two places and joined by row id:
 * - every row whose store emitted `session:message-queued` (session-message-queue.ts
 *   sendMessageToSession), recorded as stored while this record runs, whether or when a CLI took it
 *   after;
 * - every row the session's queue holds at the time of the read (getQueue), which covers the raw
 *   enqueues that emit no event (sessions/session-send-core.ts and human-inbox/letter-ops.ts park a
 *   row behind a permission prompt that way).
 * A raw-enqueued row a CLI already took before the read is the one thing neither place shows.
 *
 * Never read what a session was told from its live queue alone: a row leaves it as soon as the
 * session's CLI takes and answers it, and an e2e session can run one (the CLI stand-in,
 * tests/setup/claude-stand-in.ts, since 2026-10-02). A count of rows told at different times then
 * depends on how fast the stand-in took the first (2026-12-21, tests/e2e/card-owed.test.ts:248: the
 * first card-check note was taken and gone before the second was counted).
 * Guard: tests/core/e2e-told-from-queue-guard.test.ts.
 *
 * One record per row id: a row put back after a CLI that died unread, or sent again by "send now",
 * keeps its id and is one telling. Recorded rows come first, in the order they were stored, then
 * queue rows no event named, in queue order.
 */
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'
import { getQueue } from '../../src/core/session-message-queue.js'

/** A row as the queue stored it, with the queue row's own field names. */
export interface ToldRow { id: string; sessionId: string; source?: string; message: string }

interface QueuedData { sessionId?: string; messageId?: string; message?: string; source?: string; queuedText?: string; rowText?: string }

let seq = 0

/**
 * Starts recording; `stop()` ends it. `rowsTo(sid)`: the rows told to `sid`; `told(sid, match)`: their
 * words (those `match` keeps).
 */
export function recordTold(): { rowsTo(sessionId: string): Promise<ToldRow[]>; told(sessionId: string, match?: (message: string) => boolean): Promise<string[]>; stop(): void } {
  const name = `session-told-${process.pid}-${++seq}`
  const byId = new Map<string, ToldRow>()
  bus.subscribe(name, (event: BusEvent) => {
    if (event.name !== EventNames.SESSION_MESSAGE_QUEUED) return
    const d = event.data as QueuedData
    if (!d.sessionId || !d.messageId || byId.has(d.messageId)) return
    // The row's text as the queue stored it: an agent's note enveloped there, or a person's row rewritten.
    byId.set(d.messageId, { id: d.messageId, sessionId: d.sessionId, source: d.source, message: d.queuedText ?? d.rowText ?? d.message ?? '' })
  }, { global: true })
  const rowsTo = async (sessionId: string): Promise<ToldRow[]> => {
    const recorded = [...byId.values()].filter((r) => r.sessionId === sessionId)
    const seen = new Set(recorded.map((r) => r.id))
    const held = (await getQueue(sessionId)).filter((m) => !seen.has(m.id))
      // A queue row keeps no source field: only a recorded row names one.
      .map((m) => ({ id: m.id, sessionId, message: m.message }))
    return [...recorded, ...held]
  }
  return {
    rowsTo,
    told: async (sessionId, match) => (await rowsTo(sessionId)).map((r) => r.message).filter((m) => !match || match(m)),
    stop: () => bus.unsubscribe(name),
  }
}
