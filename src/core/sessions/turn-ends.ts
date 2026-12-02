/**
 * When each session's latest turns ended (its last onTurnComplete), in memory: the report's phase
 * write never goes over a move made after it (sessions/report-phase.ts), and a line yields to a
 * thread_update its session called in the turn the line is about (org/reply-card-op.ts). The check
 * before a turn's end (org/reply-card-stop.ts) reads the same map. A few ends are kept per session,
 * so a status answer, which comes after the turn it is about, finds when that turn began
 * (endBefore). A restart empties it; the session record's `turnEnds`, which only a turn's end
 * writes (persistTurnEnd), is the fallback (recordedEndBefore). Never the stored report: a
 * task_report_set or a watch answer stores one mid-turn (review 2026-12-02).
 */
import type { SessionRecord } from '../types.js';

const ended = new Map<string, number[]>();
const MAX = 500;
/** Ends kept per session: the status answer asks only about the turn that just ended, or one before it. */
const KEPT = 4;

/** When the session's latest turn ended, if this server saw it. */
export function lastTurnEnd(sessionId: string): number | undefined {
  const all = ended.get(sessionId);
  return all?.[all.length - 1];
}

/** A turn of the session ended at `at`: answers when the one before it ended, if known. */
export function noteTurnEnd(sessionId: string, at: number): number | undefined {
  const all = ended.get(sessionId) ?? [];
  const prev = all[all.length - 1];
  // The newest last, so only the session silent the longest is forgotten (a whole-map clear gave
  // every session one turn with no bound: review 2026-12-02).
  ended.delete(sessionId);
  ended.set(sessionId, [...all, at].slice(-KEPT));
  while (ended.size > MAX) ended.delete(ended.keys().next().value!);
  return prev;
}

/**
 * When the turn that ended at `endedMs` began: the end noted just before it. Undefined when this
 * server did not note that end, or noted no end before it (the first turn it saw, after a restart).
 */
export function endBefore(sessionId: string, endedMs: number): number | undefined {
  const all = ended.get(sessionId) ?? [];
  const i = all.lastIndexOf(endedMs);
  return i > 0 ? all[i - 1] : undefined;
}

/**
 * The latest end the session record holds that is before `beforeMs` (Infinity: the latest), or
 * undefined. Pure.
 */
export function recordedEndBefore(rec: Pick<SessionRecord, 'turnEnds'> | null | undefined, beforeMs = Infinity): number | undefined {
  const ends = [rec?.turnEnds?.last, rec?.turnEnds?.prev].map((v) => Date.parse(v ?? '')).filter((v) => Number.isFinite(v) && v < beforeMs);
  return ends.length ? Math.max(...ends) : undefined;
}

/** Keep this turn's end (and the one before it) on the session record, for after a restart. Never throws. */
export async function persistTurnEnd(sessionId: string, at: number, prev: number | undefined): Promise<void> {
  try {
    const { updateSessionRecord } = await import('../session-tracker.js');
    await updateSessionRecord(sessionId, { turnEnds: { last: new Date(at).toISOString(), ...(prev !== undefined ? { prev: new Date(prev).toISOString() } : {}) } });
  } catch { /* a session with no record keeps none: the op stands for its first turn after a restart */ }
}

/** Tests only (and the triage reset): forget every turn end, as a restart does. */
export function resetTurnEnds(): void {
  ended.clear();
}
