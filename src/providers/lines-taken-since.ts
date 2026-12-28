/**
 * Which of a session's lines its CLI took after a turn's end was heard. The end's answers are filed a
 * moment later (org/reply-card.ts turnEndedWith), when the CLI may already be on his next question:
 * by then that line reads as taken, yet the turn that ended never saw it (org/reply-queued.ts
 * queuedLines). Kept by order, never by time: a CLI takes its next line within the end's own
 * millisecond. A session its host judges has the host's copy instead (org/host-held-lines.ts).
 * Memory only: after a restart no end from before it is written.
 */
import type { QueuedMessage } from '../core/session-message-queue.js'

const ROWS_MAX = 64
const SESSIONS_MAX = 500
const ENDS_MAX = 1000

let order = 0
/** By session, by row id: the row, and its place in the order it was last taken in (a line sent again is taken again). */
const taken = new Map<string, Map<string, { row: QueuedMessage; at: number }>>()
/** By the end's event (BusEvent.traceId): its place in the same order. */
const ends = new Map<string, { sid: string; at: number }>()

/** The CLI took these rows' line (ClaudeCodeSession.settleTakenLine; session-message-queue.ts markProcessing for a CLI that never says so). */
export function noteLinesTaken(sessionId: string, rows: readonly QueuedMessage[]): void {
  if (!rows.length) return
  const mine = taken.get(sessionId) ?? new Map<string, { row: QueuedMessage; at: number }>()
  taken.delete(sessionId)
  taken.set(sessionId, mine)
  for (const row of rows) { mine.delete(row.id); mine.set(row.id, { row, at: ++order }) }
  while (mine.size > ROWS_MAX) mine.delete(mine.keys().next().value!)
  if (taken.size > SESSIONS_MAX) taken.delete(taken.keys().next().value!)
}

/** A turn's end is heard. Called while its event is emitted, before the CLI's next word is read. */
export function noteEndHeard(trace: string, sessionId: string): void {
  ends.set(trace, { sid: sessionId, at: ++order })
  if (ends.size > ENDS_MAX) ends.delete(ends.keys().next().value!)
}

/** The rows `sessionId`'s CLI took after the end `trace` was heard, oldest first (none for an end not known). */
export function takenSinceEnd(sessionId: string, trace: string | undefined): QueuedMessage[] {
  const end = trace === undefined ? undefined : ends.get(trace)
  if (!end || end.sid !== sessionId) return []
  return [...(taken.get(sessionId)?.values() ?? [])].filter((t) => t.at > end.at).map((t) => t.row)
}
