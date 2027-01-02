/**
 * A session's status changed in an answer of the real server, so the page believes it.
 *
 * The page keeps the newest revision of a status and drops a different one at the same revision
 * (web/src/stores/session-status-store.ts). A spec that only rewrites `process_status` passes while
 * the session never had a revision, and fails once an earlier spec on the same fixture server gave it
 * one: the real `stopped` came first by another read, and the rewritten `idle` was refused.
 */

/** A status a spec pushes itself stands this far past the server's revision, so no rewritten answer is newer. */
export const PUSHED_STATUS_AHEAD = 1_000_000

let answers = 0

export function fakeStatus(row: Record<string, unknown> | null | undefined, processStatus: string): void {
  if (!row) return
  const real = typeof row.statusRevision === 'number' ? row.statusRevision : 0
  row.process_status = processStatus
  // Past the revision the server gave, and each answer past the one before it.
  row.statusRevision = real + 1_000 + ++answers
  row.statusUpdatedAt = new Date().toISOString()
}
