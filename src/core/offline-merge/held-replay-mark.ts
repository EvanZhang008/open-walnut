/**
 * Which call is a replay of a record a host journaled while this server was away: the drain's own
 * mark (offline-handover.ts), never a word of the caller. The drain sets it around its executeOp
 * of the record, by the call id it replays under (recordCall) and the session that made the call;
 * a route reads it from its request's op id (`x-walnut-op-id`, which carries the call id) and its
 * verified caller session. A live call is never marked: no body field and no header alone names a
 * replay, as the call id must be the one the drain is replaying at that moment, for that session.
 *
 * What a replay does that a live call does not: a thread_create from chat takes none of his messages,
 * its turn being over (web/routes/org-threads-v1.ts openForHisChat).
 */
import { callOfOpId } from '../org/turn-wrote.js';

/** The call ids being replayed now, each with the session that made the call. */
const replaying = new Map<string, string>();

/** Run `fn` (the drain's executeOp of one record) as the replay of `callId`, made by session `sid`. */
export async function asHeldReplay<T>(callId: string | undefined, sid: string | undefined, fn: () => Promise<T>): Promise<T> {
  if (!callId || !sid || replaying.has(callId)) return fn();
  replaying.set(callId, sid);
  try { return await fn(); } finally { replaying.delete(callId); }
}

/** A request is the drain's replay of a held call: its op id names the call being replayed, by its own session. */
export function isHeldReplay(opId: unknown, sid: string | undefined): boolean {
  const call = callOfOpId(Array.isArray(opId) ? opId[0] : opId);
  return !!call && !!sid && replaying.get(call) === sid;
}
