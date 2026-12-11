/**
 * The turn end's synchronous question "does a drain of this session's own host run or wait now?"
 * (offline-handover.ts hostHandOffWait), kept in a module with no imports so the turn end
 * (org/reply-card.ts turnEndedWith) asks it with no module load and no await: the common turn end,
 * with no drain of its host due or running, costs no step at all (review r2 B M1: a dynamic import
 * there moved the filing behind a second reply sweep).
 *
 * offline-handover.ts registers the answer when it loads. Before it loads, nothing can be due or
 * running (only it notes a nudge or starts a drain), so the answer is "nothing to wait for".
 */
type HandOffWait = (sessionId: string) => Promise<void> | undefined;

let waitOf: HandOffWait | undefined;

/** offline-handover.ts only. */
export function registerHostHandOffWait(fn: HandOffWait): void {
  waitOf = fn;
}

/**
 * A wait (bounded) for the drain of the session's own host when one is due or running; undefined,
 * synchronously, when none is: never another host's drain, never a session of this machine. Never throws.
 */
export function hostHandOffWait(sessionId: string): Promise<void> | undefined {
  try {
    return waitOf?.(sessionId);
  } catch {
    return undefined;
  }
}
