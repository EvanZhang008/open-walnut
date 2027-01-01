/**
 * Start recovery: a session process that ended before it read its first line.
 *
 * 2026-11-05: under load 300 on the Mac, four sessions were killed while they
 * booted, and six tasks were started while clouddev's certificate had expired so
 * their start never reached the host. Each read as an error asking for a Retry,
 * its asker was told it errored, and the line it carried never ran. The runner
 * (claude-code-session.ts) knows, at the death and before it reports it, that the
 * process never read its line; restart recovery (session-auto-recover.ts
 * noteStartDied) takes the death on and starts the session again by itself. The
 * line itself stays a queue row (session-queue-park.ts START_RECOVERY_HELD_REASON),
 * so it keeps its id, its source and its words, and is never sent as a copy.
 *
 * Zero imports on purpose: the runner calls this synchronously from its exit
 * path, and the recovery registers the handler when it starts.
 */

export interface StartDeathHandler {
  /** Whether restart recovery takes the death on (it then starts the session again by itself). `sent`: see offerStartDeath. */
  take(sessionId: string, sent: boolean): boolean
  /** The process did read its line after all (its init landed after its exit): no new start. */
  withdraw(sessionId: string): void
  /** Recovery still owns this death (it will release or park the held rows itself). */
  owns(sessionId: string): boolean
  /** Whether restart recovery takes on a turn its process left unfinished (offerCutTurn). */
  takeCut(sessionId: string, readTo: number): boolean
}

let handler: StartDeathHandler | null = null
let unreadProbe: ((sessionId: string) => boolean) | null = null

/** The recovery's entry (startSessionAutoRecover); null when it stops. */
export function setStartDeathHandler(next: StartDeathHandler | null): void {
  handler = next
}

/**
 * Whether restart recovery took the death on. Never throws: false keeps the old error path.
 * `sent`: the start went to its machine and the link was lost before the answer, so nobody here knows
 * whether it runs. It is owed all the same: that machine is asked first, and given it again only if it has none.
 */
export function offerStartDeath(sessionId: string, sent = false): boolean {
  try {
    return handler?.take(sessionId, sent) ?? false
  } catch {
    return false
  }
}

/**
 * A process that ended in the middle of a turn, on a host that was out of contact just now: its machine
 * may have gone with it. Offered before the turn's end is reported, so no reader of that end hands the task
 * back first. `readTo`: how far the runner had read the stream (-1: not known); a stream shorter than that
 * is an earlier state of the machine and says nothing of this turn. Never throws: false keeps the plain end.
 */
export function offerCutTurn(sessionId: string, readTo: number): boolean {
  try {
    return handler?.takeCut(sessionId, readTo) ?? false
  } catch {
    return false
  }
}

/** A death offered above whose line was read after all. Never throws. */
export function withdrawStartDeath(sessionId: string): void {
  try { handler?.withdraw(sessionId) } catch { /* recovery then starts it again; the CLI skips a line it has (its uuid) */ }
}

/** Whether restart recovery still owns this session's start death. Never throws; false when no recovery runs. */
export function startRecoveryOwns(sessionId: string): boolean {
  try {
    return handler?.owns(sessionId) ?? false
  } catch {
    return false
  }
}

/**
 * The runner's view, for a death that reaches Walnut first as the daemon's dead
 * snapshot (before the runner's exit event): does this session's process still hold
 * a first line it never read, not yet offered? Hand-backs wait for the offer then.
 */
export function setUnreadFirstLineProbe(next: ((sessionId: string) => boolean) | null): void {
  unreadProbe = next
}

export function hasUnreadFirstLine(sessionId: string): boolean {
  try {
    return unreadProbe?.(sessionId) ?? false
  } catch {
    return false
  }
}
