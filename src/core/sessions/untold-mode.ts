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
 * A session handed to the host that runs it has no CLI here to answer: its start carries the saved
 * mode to that host (providers/host-saved-mode.ts), and the mark goes once the host took it or
 * telling it was given up, or the moment a mode changed later is asked of the host
 * (host-judged-mode.ts changeModeOnHost): that one is the last pick. Only when it surely
 * changed nothing on the host does the mark stand again, for the saved mode to be told after all.
 *
 * It imports only the list of modes: the saver (session-lifecycle.ts) and the tellers
 * (claude-code-session.ts, host-saved-mode.ts, host-judged-mode.ts) all import it, and a
 * test that replaces the provider module still marks.
 */
import { SESSION_MODE_IDS, VALID_SESSION_MODE_IDS, type SessionMode } from '../types.js';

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

/**
 * The saved mode a start begins in instead of the mode it was asked for (`launch`), or null when the
 * start goes as asked and the saved mode waits for the session's CLI to answer for it once it is up.
 * Only a stricter one (SESSION_MODE_IDS runs from the strictest to the loosest): told after the
 * start, the session would run its first seconds in the looser launch mode. Never a looser one, which
 * the CLI itself must answer for, nor Auto, which a start names only after its own version check. A
 * mode equal to `launch` changes nothing in a start that names its mode (`named`); a start that names
 * none names it, where the engine's settings would have picked.
 */
export function savedModeToStartIn(picked: string | null | undefined, launch: SessionMode, named: boolean): SessionMode | null {
  if (!picked || !VALID_SESSION_MODE_IDS.has(picked) || picked === 'auto') return null;
  const looser = SESSION_MODE_IDS.indexOf(picked as SessionMode) - SESSION_MODE_IDS.indexOf(launch);
  return looser > 0 || (looser === 0 && named) ? null : picked as SessionMode;
}

/** Test-only: a clean table between cases. */
export function resetUntoldModesForTesting(): void {
  untold.clear();
}
