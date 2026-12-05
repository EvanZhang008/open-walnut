/**
 * The host facts that take a line out of the leader's ledger of what a host still holds
 * (org/host-held-lines.ts), and that ledger's gone mark, written inside the channel's apply
 * transaction (session-tracker.ts applyHostChannelBatch) the way turn-ends.ts writes its mark: a
 * leader that stops between the batch's commit and the bus's handling of its facts keeps the mark,
 * and a row the host started stays gone after a restart, so the same row handed again (a send put
 * back, then sent once more) is never held again (review 2026-12-05, M2 round 2, P5).
 *
 * The facts, one rule for both readers: a line's start (`session:user-line`, its `rowIds`), a row
 * leaving the host's queue at one of LEFT_STEPS (`session:queue-left`), a cancel
 * (`session:queued-cancelled`). An ACP engine's delivery takes its rows too, but needs the session's
 * engine, so only the bus reader decides it (host-held-lines.ts). Pure but for the write.
 */
import type { Database as DatabaseType } from '../../lib/sqlite.js'
import { prepared } from '../../lib/sqlite-prepared.js'

/** Steps of session:queue-left after which the row is no longer waiting on the host. */
export const LEFT_STEPS: ReadonlySet<string> = new Set(['removed', 'dropped', 'read', 'written'])

const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : [])

/** The row ids the host fact `name` with `data` says it started or let go; none for any other fact. */
export function goneIdsOf(name: string, data: unknown): string[] {
  const d = (data ?? {}) as { rowIds?: unknown; messageIds?: unknown; exits?: Record<string, { step?: unknown } | undefined> }
  switch (name) {
    case 'session:user-line': return ids(d.rowIds)
    case 'session:queue-left': return ids(d.messageIds).filter((id) => LEFT_STEPS.has(String(d.exits?.[id]?.step ?? '')))
    case 'session:queued-cancelled': return ids(d.messageIds)
    default: return []
  }
}

/**
 * Inside the channel's apply transaction: the held rows `ids` of `sid` are gone, kept as gone marks
 * (their `gone` time) the sweep removes after a day. A row the store does not hold is left alone
 * (the ledger writes each row before its send, so a line the host starts is always there).
 */
export function noteHeldGoneIn(handle: DatabaseType, sid: string, gone: readonly string[], at: number): void {
  if (!gone.length) return
  const mark = prepared(handle, 'UPDATE session_host_held SET gone = ? WHERE id = ? AND sid = ? AND gone IS NULL')
  for (const id of gone) mark.run(at, id, sid)
}
