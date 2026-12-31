/**
 * The mark a thread keeps of each session turn that wrote it for him (OrgThread.turnWrites;
 * experiment reply_turn_threads, turn-wrote.ts). Pure and import-free, so the thread model reads it.
 */

/**
 * One turn's write of a thread: the session that wrote it, when (this server's clock), and where it
 * sits in the chat when the door knew: `op`, the thread op whose tool call row is in the turn; `row`,
 * the chat message of the turn (its reply, for card lines read at its end); `call`, the op call's own
 * id (lib/op-call-id.ts), which places it exactly where a tool row of the transcript shows that id.
 * `replies`: the ids of the replies its words were filed as there, by the write that filed them;
 * `beside`: of the turn's other answers there (thread-requests-also.ts). The chat's card is found by them.
 * `of`: what the same turn filed on threads merged into this one since, by the thread its cards name.
 */
export interface TurnWrite { sid: string; at: string; op?: string; row?: string; call?: string; replies?: string[]; beside?: string[]; of?: FiledOnMerged[] }
export interface FiledOnMerged { thread: string; replies?: string[]; beside?: string[] }

/** What one write filed on a thread for its turn: ids of replies (TurnWrite). */
export type FiledIds = Pick<TurnWrite, 'replies' | 'beside' | 'of'>;

/** Two of a turn's filings on one thread as one: each id once, one of its own words never beside them. Pure. */
export function joinedIds(a: FiledIds, b: FiledIds): FiledIds {
  const replies = [...new Set([...(a.replies ?? []), ...(b.replies ?? [])])];
  const beside = [...new Set([...(a.beside ?? []), ...(b.beside ?? [])])].filter((id) => !replies.includes(id));
  const of = new Map<string, FiledOnMerged>();
  for (const x of [...(a.of ?? []), ...(b.of ?? [])]) of.set(x.thread, { thread: x.thread, ...joinedIds(of.get(x.thread) ?? {}, { replies: x.replies ?? [], beside: x.beside ?? [] }) });
  return { ...(replies.length ? { replies } : {}), ...(beside.length ? { beside } : {}), ...(of.size ? { of: [...of.values()] } : {}) };
}

/** The thread `t` with `ids` on the mark `turn` left there; itself with no such mark, or where that holds them. Pure. */
export function withIds<T extends { turnWrites?: TurnWrite[] }>(t: T, turn: TurnWrite, ids: FiledIds | undefined): T {
  const w = ids && t.turnWrites?.find((x) => x.sid === turn.sid && x.at === turn.at && x.row === turn.row && x.call === turn.call);
  if (!w) return t;
  const { replies = [], beside = [], ...mark } = w, now = joinedIds(w, ids);
  if ((now.replies?.length ?? 0) === replies.length && (now.beside?.length ?? 0) === beside.length) return t;
  return { ...t, turnWrites: t.turnWrites!.map((x) => (x === w ? { ...mark, ...now } : x)) };
}

/**
 * The marks a thread keeps, newest last (turn-wrote.ts withMark). A turn can leave up to three marks on
 * a thread: an op's, the Stop check's and the end's (the end's replaces only a mark of its own reply
 * row), and the read side lists a thread once per row, so the cap bounds how far back in a chat a
 * thread's line still shows: at least the 10 newest turns that wrote or named it, up to 30 when each
 * left one mark; an older reply loses its line (never the thread its words). A mark is about 130 bytes
 * of JSON (a session id, a time, a row id), about 200 with an op and its call id, and 30 more for a
 * reply's id: 30 cost a thread at most about 7 KB.
 */
export const TURN_WRITES_MAX = 30;

/** One mark as its thread holds it once. Pure. */
export const turnWriteKey = (w: TurnWrite): string => JSON.stringify([w.sid, w.at, w.row ?? '', w.op ?? '', w.call ?? '']);

/**
 * The marks of the thread a merge keeps: its own with those of the thread merged into it, each once,
 * oldest first, the newest TURN_WRITES_MAX kept. The replies that listed the merged thread then list
 * the kept one for as long as it lives, whether or not the merge leaves a record (2026-12-10: a merge
 * dropped them and those replies lost their line). A turn that answered both has one mark on each: the one kept says
 * what it filed on the merged thread (`gone`, its id) apart, or two cards of one reply would name the same answer. Pure.
 */
export function mergedTurnWrites(into: readonly TurnWrite[] | undefined, from: readonly TurnWrite[] | undefined, gone?: string): TurnWrite[] | undefined {
  if (!from?.length) return into?.length ? [...into] : undefined;
  const all = new Map<string, TurnWrite>();
  for (const w of into ?? []) if (!all.has(turnWriteKey(w))) all.set(turnWriteKey(w), w);
  for (const w of from) {
    const key = turnWriteKey(w), kept = all.get(key), ids = [...(w.replies ?? []), ...(w.beside ?? [])];
    const apart = gone && ids.some((id) => !kept?.replies?.includes(id) && !kept?.beside?.includes(id));
    all.set(key, !kept ? w : { ...kept, ...joinedIds(kept, { of: [...(w.of ?? []), ...(apart ? [{ thread: gone, ...(w.replies ? { replies: w.replies } : {}), ...(w.beside ? { beside: w.beside } : {}) }] : [])] }) });
  }
  return [...all.values()].sort((a, b) => a.at.localeCompare(b.at)).slice(-TURN_WRITES_MAX);
}

/** A stored list of reply ids as read back: the well-formed ones, or none. */
const idsOf = (v: unknown): string[] | undefined => {
  const ids = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^rp-[\w-]{3,80}$/.test(x)) : [];
  return ids.length ? ids : undefined;
};

const mergedOf = (v: unknown): FiledOnMerged[] => (Array.isArray(v) ? v : []).flatMap((x: Partial<FiledOnMerged> | null) => (typeof x?.thread === 'string' && x.thread ? [{ thread: x.thread, ...joinedIds({ replies: idsOf(x.replies), beside: idsOf(x.beside) }, {}) }] : []));

/** A stored `turnWrites` as read back: valid marks only, or none. Pure. */
export function normalizeTurnWrites(v: unknown): TurnWrite[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: TurnWrite[] = [];
  for (const w of v) {
    if (!w || typeof w !== 'object') continue;
    const { sid, at, op, row, call, replies, beside, of } = w as Record<string, unknown>;
    if (typeof sid !== 'string' || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) continue;
    out.push({ sid, at, ...(typeof op === 'string' && op ? { op } : {}), ...(typeof row === 'string' && row ? { row } : {}), ...(typeof call === 'string' && call ? { call } : {}), ...joinedIds({ replies: idsOf(replies), beside: idsOf(beside), of: mergedOf(of) }, {}) });
  }
  return out.length ? out.slice(-TURN_WRITES_MAX) : undefined;
}
