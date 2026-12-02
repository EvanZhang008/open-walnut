/**
 * When each session's latest turn ended (its last onTurnComplete), in memory: the report's phase
 * write never goes over a move made after it (sessions/report-phase.ts), and a card line yields to a
 * thread_update its session called after it (org/reply-card-op.ts). Moved here out of
 * session-hooks/builtins.ts so the check before a turn's end (org/reply-card-stop.ts) reads the same
 * map. A restart empties it; the stored report's `turn_ended_at` is the fallback (reply-card-op.ts turnBound).
 */
const ended = new Map<string, number>();
const MAX = 500;

/** When the session's latest turn ended, if this server saw it. */
export function lastTurnEnd(sessionId: string): number | undefined {
  return ended.get(sessionId);
}

/** A turn of the session ended at `at`: answers when the one before it ended, if known. */
export function noteTurnEnd(sessionId: string, at: number): number | undefined {
  const prev = ended.get(sessionId);
  // The newest last, so only the session silent the longest is forgotten (a whole-map clear gave
  // every session one turn with no bound: review 2026-12-02).
  ended.delete(sessionId);
  ended.set(sessionId, at);
  while (ended.size > MAX) ended.delete(ended.keys().next().value!);
  return prev;
}

/** Tests only (and the triage reset): forget every turn end, as a restart does. */
export function resetTurnEnds(): void {
  ended.clear();
}
