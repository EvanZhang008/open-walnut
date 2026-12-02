/**
 * Where a host replica's away reads and writes take their rows: ONE source per server, named
 * here, so a read and the write it is followed by never see two different tasks.
 *
 *   copy   the copy stores the leader's rounds keep on this host (task store, Board store):
 *          what every host replica with a copy answers from, its routes and its write port alike.
 *   slice  a service that keeps no copy (slice-source.ts): the slice the leader pushed for this
 *          host's sessions, installed beneath the same stores (core/unstored-rows.ts), so it is
 *          read by the same code; a task outside it answers `no_copy`.
 *
 * The source gives rows as they are kept; the overlay (overlay.ts) folds this host's pending
 * journal records over them for every reader (away-wiring.ts shownTask, away-reads.ts).
 *
 * `missing` is the source's answer for a write on a task it does not hold: the copy holds every
 * task of the Walnut, so such a task does not exist (`not_found`); the slice holds only this
 * host's, so such a task needs the leader (`no_copy`).
 *
 * Except while the cloud companion leads (copyMayLackTasks): it makes tasks and edits of its own
 * (core/leader/backup-gateway.ts, kept in its journal until the Mac's drain), which no copy round
 * brings here before the Mac is back. A task the copy does not hold may then be the companion's,
 * so it is `needs_leader {why:'made_while_away'}`, final: the daemon asks the companion, which
 * holds it (follower-gateway-core.ts askElsewhere), never "not found" for a task that exists
 * (2026-12-02: a task the companion made answered "no such task" to task_get and task_start here).
 */
import { leaderPresence } from '../core/server-role.js'
import { needsLeaderAnswer, refusalAnswer, type PortAnswer, type TaskRow } from './write-port.js'

/** Its words, when nobody else answers the call (an older companion, no link to it): never a claim that the task exists. */
export const MADE_WHILE_AWAY_MESSAGE = 'That task is not in this host\'s copy, and nothing was done here. While your Mac is away the cloud companion leads: if the task was made while your Mac is away, it reaches this host once your Mac has taken it in, so try again then rather than creating it again. Check the id if you did not just make it.'
/** A bulk read's row this host does not hold while the companion leads (the rows it holds answer as they are). */
export const MADE_WHILE_AWAY_ROW_NOTE = 'Not in this host\'s copy: if it was made while your Mac is away, the cloud companion holds it (task_get reads it there).'

/**
 * Whether this host's copy may lack a task that exists: the cloud companion leads (presence.ts
 * `companion-leads`, as front.ts tells server-role.ts), so the tasks it makes are on it alone.
 */
export function copyMayLackTasks(): boolean {
  const p = leaderPresence()
  return !p.answers && p.why === 'companion-leads'
}

/** Whether the copy holds a task with this id, or one whose id starts with it (as task_get resolves it). */
export async function copyHoldsTask(id: string): Promise<boolean> {
  try {
    const { getTask } = await import('../core/task-manager.js')
    await getTask(id)
    return true
  } catch (err) {
    // An ambiguous prefix names tasks this copy holds.
    return /matches \d+ tasks/.test(err instanceof Error ? err.message : '')
  }
}

/** A copy's answer for a task it does not hold: not found, or the companion's while it leads. */
export function copyMissing(id: string): PortAnswer {
  return copyMayLackTasks() ? needsLeaderAnswer('made_while_away', MADE_WHILE_AWAY_MESSAGE) : refusalAnswer('not_found', `Task ${id} not found`)
}

/** A Board document as a source keeps it (the store's shape: the page and its parts, no overlay). */
export interface BoardDoc {
  html: string
  version: number
  updated_at?: string
  updated_by?: string
  updated_session_id?: string
  html_sources?: import('../providers/offline-board-core.js').OfflineHtmlSource[]
  threads?: Record<string, unknown>
  marks?: Record<string, unknown>
  projects?: Record<string, unknown>
  choices?: Record<string, unknown>
}

export interface RowSource {
  readonly kind: 'copy' | 'slice'
  /** Read the source again when its rows are older than `maxAgeMs` (the copy is always current). */
  refresh?(maxAgeMs?: number): Promise<void>
  /** A task as the source keeps it (exact id), or null. */
  task(id: string): Promise<TaskRow | null>
  /** The Board document kept for `taskId`, or null when it has none. */
  board(taskId: string): Promise<BoardDoc | null>
  /** A write's answer for a task this source does not hold. */
  missing(id: string): PortAnswer
  /** Stops reading it (the server stops). */
  stop?(): void
}

async function copyTask(id: string): Promise<TaskRow | null> {
  try {
    const { getTask } = await import('../core/task-manager.js')
    const t = await getTask(id)
    return t && t.id === id ? (t as unknown as TaskRow) : null
  } catch {
    return null
  }
}

async function copyBoard(taskId: string): Promise<BoardDoc | null> {
  try {
    const { getBoard } = await import('../core/boards/board-store.js')
    return (await getBoard(taskId)) as unknown as BoardDoc | null
  } catch {
    return null
  }
}

/** The copy stores of a host replica with a copy. */
export function copyRowSource(): RowSource {
  return {
    kind: 'copy',
    task: copyTask,
    board: copyBoard,
    missing: copyMissing,
  }
}
