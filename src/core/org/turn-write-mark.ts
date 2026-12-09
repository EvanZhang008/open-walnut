/**
 * The mark a thread keeps of each session turn that wrote it for him (OrgThread.turnWrites;
 * experiment reply_turn_threads, turn-wrote.ts). Pure and import-free, so the thread model reads it.
 */

/** One turn's write of a thread: the session that wrote it, and when (a turn's end time for its card lines). */
export interface TurnWrite { sid: string; at: string }

/** The marks a thread keeps, newest last: older replies past it lose their line, never the thread its words. */
export const TURN_WRITES_MAX = 10;

/** A stored `turnWrites` as read back: valid marks only, or none. Pure. */
export function normalizeTurnWrites(v: unknown): TurnWrite[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((w): w is TurnWrite => !!w && typeof w === 'object' && typeof (w as TurnWrite).sid === 'string' && typeof (w as TurnWrite).at === 'string' && Number.isFinite(Date.parse((w as TurnWrite).at)));
  return out.length ? out.slice(-TURN_WRITES_MAX) : undefined;
}
