/**
 * Which call is a replay of a record a host journaled while this server was away: the drain's own
 * mark (offline-handover.ts), never a word of the caller. The drain sets it around its executeOp
 * of the record, by the call id it replays under (recordCall) and the session that made the call;
 * a route reads it from its request's op id (`x-walnut-op-id`, which carries the call id) and its
 * verified caller session. A live call is never marked: no body field and no header alone names a
 * replay, as the call id must be the one the drain is replaying at that moment, for that session.
 *
 * What a replay does that a live call does not: a thread_create from chat takes none of his messages,
 * its turn being over (web/routes/org-threads-v1.ts openForHisChat), and a thread_create opens its
 * thread under the id its host gave it (heldThreadIdOf), so the writes its session made on that thread
 * meanwhile, held after it, land on it. That id is on the host's record, never in the call's arguments.
 */
import { callOfOpId } from '../org/turn-wrote.js';

/** The call ids being replayed now, each with the session that made the call and the id its host gave the thread it opens. */
const replaying = new Map<string, { sid: string; threadId?: string }>();

/** An id as a host gives one (offline-host-core.ts threadMarks), the store's own form. */
const HELD_THREAD_ID_RE = /^th-[a-f0-9]{12}$/;

/** Run `fn` (the drain's executeOp of one record) as the replay of `callId`, made by session `sid`. */
export async function asHeldReplay<T>(callId: string | undefined, sid: string | undefined, fn: () => Promise<T>, given: { threadId?: unknown } = {}): Promise<T> {
  if (!callId || !sid || replaying.has(callId)) return fn();
  const threadId = typeof given.threadId === 'string' && HELD_THREAD_ID_RE.test(given.threadId) ? given.threadId : undefined;
  replaying.set(callId, { sid, ...(threadId ? { threadId } : {}) });
  try { return await fn(); } finally { replaying.delete(callId); }
}

/** A request is the drain's replay of a held call: its op id names the call being replayed, by its own session. */
export function isHeldReplay(opId: unknown, sid: string | undefined): boolean {
  return markOf(opId, sid) !== undefined;
}

/** The id the host gave the thread this replay opens, or undefined: a live call, or a host that gives none. */
export function heldThreadIdOf(opId: unknown, sid: string | undefined): string | undefined {
  return markOf(opId, sid)?.threadId;
}

function markOf(opId: unknown, sid: string | undefined): { sid: string; threadId?: string } | undefined {
  const call = callOfOpId(Array.isArray(opId) ? opId[0] : opId);
  const mark = call && sid ? replaying.get(call) : undefined;
  return mark?.sid === sid ? mark : undefined;
}
