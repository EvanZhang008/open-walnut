/**
 * The mark a thread keeps of each session turn that wrote it for him (OrgThread.turnWrites;
 * experiment reply_turn_threads, turn-wrote.ts). Pure and import-free, so the thread model reads it.
 */

/**
 * One turn's write of a thread: the session that wrote it, when (this server's clock), and where it
 * sits in the chat when the door knew: `op`, the thread op whose tool call row is in the turn; `row`,
 * the chat message of the turn (its reply, for card lines read at its end).
 */
export interface TurnWrite { sid: string; at: string; op?: string; row?: string }

/** The marks a thread keeps, newest last: older replies past it lose their line, never the thread its words. */
export const TURN_WRITES_MAX = 10;

/** A stored `turnWrites` as read back: valid marks only, or none. Pure. */
export function normalizeTurnWrites(v: unknown): TurnWrite[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: TurnWrite[] = [];
  for (const w of v) {
    if (!w || typeof w !== 'object') continue;
    const { sid, at, op, row } = w as Record<string, unknown>;
    if (typeof sid !== 'string' || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) continue;
    out.push({ sid, at, ...(typeof op === 'string' && op ? { op } : {}), ...(typeof row === 'string' && row ? { row } : {}) });
  }
  return out.length ? out.slice(-TURN_WRITES_MAX) : undefined;
}
