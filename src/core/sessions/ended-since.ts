/**
 * Did another writer end this session after a runner decided its write?
 *
 * A runner write whose status is read after an await (the init line's record persist and model
 * write, src/providers/claude-code-session.ts) carries what the runner knew when the awaits ended:
 * its own stream's news since the line, never a stop written outside its queue meanwhile (the stop
 * coordinator's confirm, the health monitor, the reconciler). Such a write must not put 'running'
 * or 'idle', or the pid of the process that stop ended, back over that end. `decidedAt` is the time
 * of the event the write answers (the init line): an end at or after it is newer than the runner's
 * decision; an end before it was already there when the runner decided, and is the runner's to
 * answer as before.
 *
 * Pure and import-free (type-only imports vanish): the tracker's createSessionRecord (its
 * leaveEndedSince) and the session runner's status commit both ask it.
 */
import type { SessionRecord } from '../types.js'

export function endedSince(row: Pick<SessionRecord, 'process_status' | 'statusUpdatedAt'>, decidedAt: string): boolean {
  if (row.process_status !== 'stopped' && row.process_status !== 'error') return false
  // A row with no status time (an older raw write) gives no proof the end is newer: as before.
  return typeof row.statusUpdatedAt === 'string' && row.statusUpdatedAt >= decidedAt
}
