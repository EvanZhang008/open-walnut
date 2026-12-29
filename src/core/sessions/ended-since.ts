/**
 * Did another writer end this session after a runner decided its write?
 *
 * A runner write whose fields are read after an await (the init line's record persist, rename and
 * status write, src/providers/claude-code-session.ts) carries what the runner knew when the awaits
 * ended: its own stream's news since the line, never a stop written outside its queue meanwhile
 * (the stop coordinator's confirm, the health monitor, the reconciler). Such a write must not put
 * 'running' or 'idle', or the pid of the process that stop ended, back over that end.
 *
 * The runner reads its row when it decides (the tracker's readStatusSync, at the init line):
 * `RowAtDecision` says whether the row was ended then. A row ended now that was not ended then was
 * ended after the decision, and keeps its end. A row that was already ended then is the runner's to
 * answer as before (a resume writes its turn running over yesterday's stop).
 *
 * Neither a clock nor the status revision decides it: both move on every change of the row's status
 * projection (mode, activity, errorMessage, a prompt), so an edit of a row ended long before (the
 * init's own persist writes its mode) would read as a new end, and two clocks can disagree.
 * Known gaps:
 * - A row ended at the decision, made live and ended again inside one write's wait reads as ended
 *   then (it needs a new process, whose own init decides again).
 * - The rule cannot tell who wrote the end. The runner's own end still waiting for the write lock
 *   when the decision is made (a start's spawn_outcome_unknown error, queued as a late buffered
 *   start's init line comes) reads as another writer's: the init's persist then drops the live
 *   CLI's pid and keeps the error, where the pid write used to reset the row to running. The window
 *   is one queued write; the recovery for spawn_outcome_unknown adopts the live CLI after it.
 *
 * Pure and import-free (type-only imports vanish): the tracker's createSessionRecord and
 * renameSessionId and the session runner's status commit all ask it.
 */
import type { SessionRecord, StatusTransition } from '../types.js'

/** What a runner read of its row when it decided a write. */
export interface RowAtDecision {
  /** The row was stopped or failed then. No row (a session's first init) is not ended. */
  readonly endedThen: boolean
  /**
   * A start's: the stop its spawn was sent under (the stop fence it read, sessions/session-stop.ts).
   * Only a stop request other than this one is an end made since: a machine verdict that the row has
   * no process (the health monitor's orphan drain while the daemon spawns) sets none, and the pid the
   * daemon confirmed outranks it. Unset: any end counts.
   */
  readonly stopFence?: string | null
}

/** A status that names no live process. */
export function isEndedStatus(status: SessionRecord['process_status'] | undefined): boolean {
  return status === 'stopped' || status === 'error'
}

export function endedSince(row: Pick<SessionRecord, 'process_status' | 'stopRequest'>, decision: RowAtDecision): boolean {
  return isEndedStatus(row.process_status) && !decision.endedThen
    && (decision.stopFence === undefined || (row.stopRequest?.id ?? null) !== decision.stopFence)
}

/**
 * The pid an end cleared, kept on the row (session-tracker.ts writes it; a payload key, not a
 * SessionRecord field). The runner still holds that pid after an outside writer ended the row (a
 * stop, a reconcile's dead verdict, an error, a task's completion) and persists it at its next turn
 * end: on a row that is still ended and holds no pid, that same pid is the ended process's echo, not
 * a new process. A pid it never cleared (a resume's new process) is a new one.
 */
export interface EndedPidRow { endedPid?: number }

export function isEndedProcessEcho(row: Pick<SessionRecord, 'process_status' | 'pid'>, pid: number | undefined): boolean {
  return pid != null && row.pid == null && isEndedStatus(row.process_status) && (row as EndedPidRow).endedPid === pid
}

/**
 * Was the row's current end a person's (a Stop the host confirmed, the runner's own Stop, a restart
 * they asked for)? A caller that has just found the process alive (a turn end's liveness check)
 * lifts the echo rule only for a machine's verdict, which can be wrong; a person's end is never
 * wrong that way: the live process is the one they ended, about to exit, so its pid is still the
 * echo of that end and the row keeps it.
 *
 * Read from the move into the row's current status (status_history's newest entry, which records
 * each write's own author), never from status_changed_by: a write that stamps no author keeps the
 * one before it, so after a person's Stop, a resume and an unstamped end it still said 'user'. A
 * status set after that move (a resume's new pid sets running and last_status_change, adding no
 * entry) makes the entry no longer this status's: then no person's end is read.
 */
export function endedByPerson(row: EndRow): boolean {
  return endMoveOf(row)?.changed_by === 'user'
}

type EndRow = Pick<SessionRecord, 'process_status' | 'status_history' | 'last_status_change'>

/** The move into the row's current end, or null: it runs, or its status was set after that move. */
function endMoveOf(row: EndRow): StatusTransition | null {
  const move = row.status_history?.[0]
  return move && isEndedStatus(row.process_status) && move.process_status === row.process_status
    && (!row.last_status_change || move.timestamp >= row.last_status_change) ? move : null
}

/**
 * Was the row's current end asked for and done: a person's, or a stop Walnut or another task asked
 * for that its host confirmed (the move's endCause, sessions/end-cause.ts)? What the process it ended
 * still reports, about to exit, is no news of the session, so no late write takes the end back.
 * Whether a PERSON meant it is endedByPerson.
 */
export function endedOnPurpose(row: EndRow): boolean {
  const move = endMoveOf(row)
  return !!move && (move.changed_by === 'user' || !!move.endCause)
}

/**
 * Is an ACP prompt new work over the person's end `endAt` (the time of their Stop), and not the
 * stopped turn's own? The object that sent it knows which end it went out over (`sentOver`: that
 * end's time, null for none): exactly then. Else (`sentOver` undefined: sent before a restart, by an
 * object since replaced, or the row's read at the send failed) the worker's journal says when it
 * took the prompt (`takenAt`, ms): after the Stop is a prompt sent over it, at or before is the
 * stopped turn's. The two times come from the clocks of the worker's machine and the Stop's writer,
 * so the caller gives `takenAt` only for a worker on its own machine (acp-session.ts: not `remote`).
 * Neither known: the stopped turn's.
 */
export function acpPromptOverPersonEnd(endAt: string, sentOver: string | null | undefined, takenAt: number | undefined): boolean {
  if (sentOver !== undefined) return sentOver === endAt
  const end = Date.parse(endAt)
  return takenAt !== undefined && Number.isFinite(end) && takenAt > end
}
