/**
 * The mark a thread keeps of each session turn that wrote it for him (OrgThread.turnWrites;
 * experiment reply_turn_threads, turn-wrote.ts). Pure and import-free, so the thread model reads it.
 */

/**
 * One turn's write of a thread: the session that wrote it, when (this server's clock), and where it
 * sits in the chat when the door knew: `op`, the thread op whose tool call row is in the turn; `row`,
 * the chat message of the turn (its reply, for card lines read at its end); `call`, the op call's own
 * id (lib/op-call-id.ts), which places it exactly where a tool row of the transcript shows that id.
 */
export interface TurnWrite { sid: string; at: string; op?: string; row?: string; call?: string }

/**
 * The marks a thread keeps, newest last (turn-wrote.ts withMark). A turn can leave up to three marks on
 * a thread: an op's, the Stop check's and the end's (the end's replaces only a mark of its own reply
 * row), and the read side lists a thread once per row, so the cap bounds how far back in a chat a
 * thread's line still shows: at least the 10 newest turns that wrote or named it, up to 30 when each
 * left one mark; an older reply loses its line (never the thread its words). A mark is about 130 bytes
 * of JSON (a session id, a time, a row id), about 200 with an op and its call id: 30 cost a thread at
 * most about 6 KB.
 */
export const TURN_WRITES_MAX = 30;

/** One mark as its thread holds it once. Pure. */
export const turnWriteKey = (w: TurnWrite): string => JSON.stringify([w.sid, w.at, w.row ?? '', w.op ?? '', w.call ?? '']);

/**
 * The marks of the thread a merge keeps: its own with those of the thread merged into it, each once,
 * oldest first, the newest TURN_WRITES_MAX kept. The replies that listed the merged thread then list
 * the kept one for as long as it lives, whether or not the merge leaves a record (2026-12-10: a merge
 * dropped them and those replies lost their line). Pure.
 */
export function mergedTurnWrites(into: readonly TurnWrite[] | undefined, from: readonly TurnWrite[] | undefined): TurnWrite[] | undefined {
  if (!from?.length) return into?.length ? [...into] : undefined;
  const seen = new Set<string>();
  const all = [...(into ?? []), ...from].filter((w) => {
    const key = turnWriteKey(w);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return all.sort((a, b) => a.at.localeCompare(b.at)).slice(-TURN_WRITES_MAX);
}

/** A stored `turnWrites` as read back: valid marks only, or none. Pure. */
export function normalizeTurnWrites(v: unknown): TurnWrite[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: TurnWrite[] = [];
  for (const w of v) {
    if (!w || typeof w !== 'object') continue;
    const { sid, at, op, row, call } = w as Record<string, unknown>;
    if (typeof sid !== 'string' || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) continue;
    out.push({ sid, at, ...(typeof op === 'string' && op ? { op } : {}), ...(typeof row === 'string' && row ? { row } : {}), ...(typeof call === 'string' && call ? { call } : {}) });
  }
  return out.length ? out.slice(-TURN_WRITES_MAX) : undefined;
}
