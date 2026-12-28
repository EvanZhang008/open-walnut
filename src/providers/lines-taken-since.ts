/**
 * Which of a session's lines its CLI took after a turn's end was heard. The end's answers are filed a
 * moment later (org/reply-card.ts turnEndedWith), when the CLI may already be on his next question:
 * by then that line reads as taken, yet the turn that ended never saw it (org/reply-queued.ts
 * queuedLines). Kept by order, never by time: a CLI takes its next line within the end's own
 * millisecond. What an end of a session its host judges had not read is the host's copy to say
 * (org/host-held-lines.ts); its lines are kept here by id, for an open that asks which turn read them
 * (takenBeforeLastEnd).
 * Memory only: after a restart no end from before it is written.
 */
import type { QueuedMessage } from '../core/session-message-queue.js'

/** A row as far as an end's readers need it. A host's row is known here by its id alone (org/host-held-lines.ts takeByHost). */
export type TakenRow = Pick<QueuedMessage, 'id' | 'message' | 'enqueuedAt' | 'sentBy'> & Partial<Pick<QueuedMessage, 'status' | 'lineTracked' | 'lineInDoubt'>>

const ROWS_MAX = 64
const SESSIONS_MAX = 500
const ENDS_MAX = 1000

let order = 0
/** By session, by row id: the row, and its place in the order it was last taken in (a line sent again is taken again). */
const taken = new Map<string, Map<string, { row: TakenRow; at: number }>>()
/** By the end's event (BusEvent.traceId): its place in the same order. */
const ends = new Map<string, { sid: string; at: number; turn?: number }>()

/** The CLI took these rows' line (ClaudeCodeSession.settleTakenLine; session-message-queue.ts markProcessing and markNextProcessing for one that never says so). */
export function noteLinesTaken(sessionId: string, rows: readonly TakenRow[]): void {
  if (!rows.length) return
  const mine = taken.get(sessionId) ?? new Map<string, { row: TakenRow; at: number }>()
  taken.delete(sessionId)
  taken.set(sessionId, mine)
  for (const row of rows) { mine.delete(row.id); mine.set(row.id, { row, at: ++order }) }
  while (mine.size > ROWS_MAX) mine.delete(mine.keys().next().value!)
  if (taken.size > SESSIONS_MAX) taken.delete(taken.keys().next().value!)
}

/** A turn's end is heard. Called while its event is emitted, before the CLI's next word is read. `turn`: its generation, when the event says it. */
export function noteEndHeard(trace: string, sessionId: string, turn?: number): void {
  ends.set(trace, { sid: sessionId, at: ++order, ...(turn !== undefined ? { turn } : {}) })
  if (ends.size > ENDS_MAX) ends.delete(ends.keys().next().value!)
}

/** The rows `sessionId`'s CLI took after the end `trace` was heard, oldest first (none for an end not known). */
export function takenSinceEnd(sessionId: string, trace: string | undefined): TakenRow[] {
  const end = trace === undefined ? undefined : ends.get(trace)
  if (!end || end.sid !== sessionId) return []
  return [...(taken.get(sessionId)?.values() ?? [])].filter((t) => t.at > end.at).map((t) => t.row)
}

/**
 * The ids of the rows `sessionId`'s CLI took before its newest turn ended: those a turn that ended had read. A turn's end
 * said again (a settle after its result) counts where it was first heard: the CLI may be on his next line by then.
 */
export function takenBeforeLastEnd(sessionId: string): string[] {
  let last = 0
  const turns = new Set<number>()
  for (const e of ends.values()) {
    if (e.sid !== sessionId || (e.turn !== undefined && turns.has(e.turn))) continue
    if (e.turn !== undefined) turns.add(e.turn)
    last = e.at
  }
  return [...(taken.get(sessionId) ?? [])].filter(([, t]) => t.at < last).map(([id]) => id)
}

/** Tests only: forget everything, as a restart does. */
export function resetLinesTakenForTesting(): void { taken.clear(); ends.clear() }
