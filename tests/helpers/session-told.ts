/**
 * What Walnut told a session: every row its queue stored for it, as stored, in order, read from the
 * queue's own `session:message-queued` event (session-message-queue.ts sendMessageToSession).
 *
 * Never read that from the session's live queue (getQueue): a row leaves it as soon as the session's
 * CLI takes and answers it, and every e2e session can run one (the CLI stand-in,
 * tests/setup/claude-stand-in.ts, since 2026-10-02). A count of rows told at different times then
 * depends on how fast the stand-in took the first (2026-12-21, tests/e2e/card-owed.test.ts:248: the
 * first card-check note was taken and gone before the second was counted).
 * Guard: tests/core/e2e-told-from-queue-guard.test.ts.
 *
 * One record per row id: a row put back after a CLI that died unread, or sent again by "send now",
 * keeps its id and is one telling.
 */
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'

/** A row as the queue stored it, with the queue row's own field names. */
export interface ToldRow { id: string; sessionId: string; source?: string; message: string }

interface QueuedData { sessionId?: string; messageId?: string; message?: string; source?: string; queuedText?: string; rowText?: string }

let seq = 0

/**
 * Starts recording; `stop()` ends it. `rowsTo(sid)`: the rows told to `sid`, in order; `told(sid, match)`:
 * their words (those `match` keeps).
 */
export function recordTold(): { rowsTo(sessionId: string): ToldRow[]; told(sessionId: string, match?: (message: string) => boolean): string[]; stop(): void } {
  const name = `session-told-${process.pid}-${++seq}`
  const byId = new Map<string, ToldRow>()
  bus.subscribe(name, (event: BusEvent) => {
    if (event.name !== EventNames.SESSION_MESSAGE_QUEUED) return
    const d = event.data as QueuedData
    if (!d.sessionId || !d.messageId || byId.has(d.messageId)) return
    // The row's text as the queue stored it: an agent's note enveloped there, or a person's row rewritten.
    byId.set(d.messageId, { id: d.messageId, sessionId: d.sessionId, source: d.source, message: d.queuedText ?? d.rowText ?? d.message ?? '' })
  }, { global: true })
  const rowsTo = (sessionId: string) => [...byId.values()].filter((r) => r.sessionId === sessionId)
  return {
    rowsTo,
    told: (sessionId, match) => rowsTo(sessionId).map((r) => r.message).filter((m) => !match || match(m)),
    stop: () => bus.unsubscribe(name),
  }
}
