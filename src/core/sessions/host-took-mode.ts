/**
 * The permission mode the host of each host-run session took last from this server
 * (host-judged-mode.ts askHostForMode): the mode its task's plan and exec slots stand by.
 *
 * This server's own row of the session can be behind it (the host's row record of a change comes
 * later over the channel), so whoever sets or moves the task's slots reads it here first:
 *  - the next mode change (host-judged-mode.ts): a second change right after the first read
 *    the mode from before both, and left the task in the first one's slot;
 *  - the start's own link of the session to its task (session-channel/leader-tasks.ts): when the
 *    host's row of a new session beats the start's answer, a mode that waited for the hand-over
 *    goes to the host first, and a link made by the mode the start named put the session back in
 *    that mode's slot.
 *
 * In memory, the newest 2 000 sessions: after a restart the row is read, as before. It imports
 * only a type: both readers import it, whatever else they import.
 */
import type { SessionMode } from '../types.js'

const took = new Map<string, SessionMode>()
const TOOK_MAX = 2_000

/** The mode the host of `sessionId` took last from this server, or undefined when it took none yet. */
export function hostTookModeOf(sessionId: string): SessionMode | undefined {
  return took.get(sessionId)
}

export function noteHostTookMode(sessionId: string, mode: SessionMode): void {
  if (!took.has(sessionId) && took.size >= TOOK_MAX) took.delete(took.keys().next().value!)
  took.set(sessionId, mode)
}

/** The session is this server's again (taken back from its host): its slots follow its own row. */
export function forgetHostTookMode(sessionId: string): void {
  took.delete(sessionId)
}

export function _resetHostTookModeForTesting(): void {
  took.clear()
}
