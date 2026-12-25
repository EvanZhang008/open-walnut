/**
 * Sessions whose record says a permission mode that no CLI of theirs has answered for: someone
 * picked it and saved it while the session was not running, while its start was on its way, or
 * moments before its CLI was told (2026-12-25: a side chat set to Plan as it started ran in
 * Default and did not ask; its record read Default again a moment later).
 *
 * Only the mark is kept, never the mode: the record is the session's mode, so whoever tells a CLI
 * reads it there, and a newer pick is never replaced by an older one remembered here. While a
 * session is marked:
 *  - its own record writes leave the record's mode alone (ClaudeCodeSession.modeForRow), and a
 *    mode line of its CLI does not overwrite it;
 *  - every moment a CLI of it can be told (its start lands, it is attached to, its CLI names a
 *    mode, a change is sent to it) tells that CLI the record's mode (settleUntoldMode).
 *
 * The mark goes only when a CLI answered with the record's mode, when a running CLI did not take
 * it and the record was put back to the mode that CLI runs in, or when a caller that confirms
 * before it saves got its own mode confirmed. It is set BEFORE the record is written
 * (session-lifecycle.ts changeSessionMode): a record write of the session's own in between would
 * undo the pick. In memory only: after a server restart the record is trusted as it is.
 *
 * Dependency-free: the saver (session-lifecycle.ts) and the teller (claude-code-session.ts) both
 * import it, and a test that replaces the provider module still marks.
 */
const untold = new Set<string>();
const UNTOLD_MAX = 1000;

export function markModeUntold(sessionId: string): void {
  if (untold.has(sessionId)) return;
  // Full: the mark kept longest goes. Its pick stays on its record, which its next start reads.
  if (untold.size >= UNTOLD_MAX) {
    const oldest = untold.values().next();
    if (!oldest.done) untold.delete(oldest.value);
  }
  untold.add(sessionId);
}

export function modeIsUntold(sessionId: string | null | undefined): boolean {
  return !!sessionId && untold.has(sessionId);
}

export function clearModeUntold(sessionId: string): void {
  untold.delete(sessionId);
}

/** Test-only: a clean table between cases. */
export function resetUntoldModesForTesting(): void {
  untold.clear();
}
