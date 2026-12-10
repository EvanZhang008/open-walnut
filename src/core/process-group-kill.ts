/**
 * The ONLY sanctioned way to signal a process GROUP (negative pid).
 *
 * Why this exists (2026-08-09 incident, six GUI-session massacres in one day)
 * --------------------------------------------------------------------------
 * `process.kill(-1, sig)` does NOT throw EPERM as one might assume. POSIX
 * defines pid -1 as a BROADCAST: the signal goes to every process the caller
 * may signal. A pid of 1 (or 0, or any garbage ≤ 1) reaching a group-kill —
 * from a corrupted registry entry, a stale .pgid file, or a test fixture —
 * therefore SIGKILLs the user's entire login session: every app, Dock,
 * Finder. That exact failure tore down the user's Mac session six times on
 * 2026-08-09 before it was traced.
 *
 * A real spawned child can never have pid ≤ 1 (0 = "current group", 1 =
 * launchd/init), so the floor guard rejects nothing legitimate. Callers get
 * `false` back and must treat it like "process already gone".
 *
 * The self-contained daemon (daemon-standalone.ts / acp-daemon.ts) does not import this file;
 * it carries the same inline guard. Keep them in sync.
 */
import { log } from '../logging/index.js'

/**
 * Signal the group of a child this process started (detached: it leads its own group). A child
 * started off the event loop (src/lib/spawn-off-thread.ts) is signalled by the pool's thread,
 * which knows its pid the moment it starts (this thread hears it a message later); one still
 * waiting its turn never starts.
 */
export function killChildGroup(
  child: { pid?: number; kill(signal?: NodeJS.Signals): boolean; killGroup?: (signal: NodeJS.Signals) => boolean },
  signal: NodeJS.Signals,
): boolean {
  if (typeof child.killGroup === 'function') {
    try { return child.killGroup(signal) } catch { return false }
  }
  if (child.pid === undefined) {
    try { return child.kill(signal) } catch { return false }
  }
  return safeKillProcessGroup(child.pid, signal)
}

/** True when the pid is plausibly a real spawned child (group leader). */
export function isSafeGroupPid(pid: unknown): pid is number {
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 1
}

/**
 * Signal an entire process group. Returns true if the signal was delivered.
 * Refuses (loudly) any pid that cannot be a real child — see file header.
 */
export function safeKillProcessGroup(pid: number | undefined, signal: NodeJS.Signals): boolean {
  if (!isSafeGroupPid(pid)) {
    log.session.error('REFUSED group kill: pid is not a real child pid — a kill(-pid) here would broadcast to the whole user session', {
      pid: String(pid),
      signal,
      stack: new Error().stack,
    })
    return false
  }
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    return false
  }
}
