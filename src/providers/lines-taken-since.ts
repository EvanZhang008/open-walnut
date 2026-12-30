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
const ends = new Map<string, { sid: string; at: number; turn?: number; mute?: true }>()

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
export function noteEndHeard(trace: string, sessionId: string, turn?: number, said = true): void {
  ends.set(trace, { sid: sessionId, at: ++order, ...(turn !== undefined ? { turn } : {}), ...(said ? {} : { mute: true as const }) })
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
  const last = lastEndOf(sessionId)
  return [...(taken.get(sessionId) ?? [])].filter(([, t]) => t.at < last).map(([id]) => id)
}

/** The ids of the rows it took since its last turn that said something ended: what the turn it is in now answers. */
export function takenSinceLastEnd(sessionId: string): Set<string> {
  const last = saidTurns(sessionId).at(-1)?.from ?? 0
  return new Set([...(taken.get(sessionId) ?? [])].filter(([, t]) => t.at > last).map(([id]) => id))
}

/** The place its newest turn's end was first heard in; 0 with none heard. */
function lastEndOf(sessionId: string): number {
  let last = 0
  const turns = new Set<number>()
  for (const e of ends.values()) {
    if (e.sid !== sessionId || (e.turn !== undefined && turns.has(e.turn))) continue
    if (e.turn !== undefined) turns.add(e.turn)
    last = e.at
  }
  return last
}

/**
 * The turns of `sessionId` heard to end, in order: where each was first heard (`from`), and its ends. One turn's end said again
 * (a settle after its result) is the same turn; a turn number met again after another turn's end is a new process's. One
 * whose ends said nothing (cut off, failed) answered none of his lines: the next turn that says something does.
 */
function turnsHeard(sessionId: string): Array<{ from: number; turn?: number; said: boolean; traces: Set<string> }> {
  const out: ReturnType<typeof turnsHeard> = []
  for (const [trace, e] of [...ends].filter(([, x]) => x.sid === sessionId).sort((a, b) => a[1].at - b[1].at)) {
    const last = out.at(-1)
    if (last && e.turn !== undefined && last.turn === e.turn) { last.traces.add(trace); last.said ||= !e.mute }
    else out.push({ from: e.at, ...(e.turn !== undefined ? { turn: e.turn } : {}), said: !e.mute, traces: new Set([trace]) })
  }
  return out
}
const saidTurns = (sessionId: string) => turnsHeard(sessionId).filter((t) => t.said)

/**
 * The ids of the rows `sessionId`'s CLI took for the turn whose end is `trace`: since the last turn before it that said
 * something ended, and before this one was first heard to. None for an end not known.
 */
export function takenByTurn(sessionId: string, trace: string | undefined): Set<string> {
  const mine = trace === undefined ? undefined : turnsHeard(sessionId).find((t) => t.traces.has(trace))
  if (!mine) return new Set()
  const before = saidTurns(sessionId).filter((t) => t.from < mine.from).at(-1)?.from ?? 0
  return new Set([...(taken.get(sessionId) ?? [])].filter(([, t]) => t.at > before && t.at < mine.from).map(([id]) => id))
}

/** Tests only: forget everything, as a restart does. */
export function resetLinesTakenForTesting(): void { taken.clear(); ends.clear() }
