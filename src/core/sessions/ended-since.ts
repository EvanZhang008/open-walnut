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
 * Known gap: a row ended at the decision, made live and ended again inside one write's wait reads as
 * ended then (it needs a new process, whose own init decides again).
 *
 * Pure and import-free (type-only imports vanish): the tracker's createSessionRecord and
 * renameSessionId and the session runner's status commit all ask it.
 */
import type { SessionRecord } from '../types.js'

/** What a runner read of its row when it decided a write. */
export interface RowAtDecision {
  /** The row was stopped or failed then. No row (a session's first init) is not ended. */
  readonly endedThen: boolean
}

/** A status that names no live process. */
export function isEndedStatus(status: SessionRecord['process_status'] | undefined): boolean {
  return status === 'stopped' || status === 'error'
}

export function endedSince(row: Pick<SessionRecord, 'process_status'>, decision: RowAtDecision): boolean {
  return isEndedStatus(row.process_status) && !decision.endedThen
}
