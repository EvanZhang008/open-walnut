/**
 * Which call is a replay of a record a host journaled while this server was away: the drain's own
 * mark (offline-handover.ts), never a word of the caller. The drain sets it around its executeOp
 * of the record, by the call id it replays under (recordCall) and the session that made the call;
 * a route reads it from its request's op id (`x-walnut-op-id`, which carries the call id) and its
 * verified caller session. A live call is never marked: no body field and no header alone names a
 * replay, as the call id must be the one the drain is replaying at that moment, for that session.
 *
 * What a replay may do that a live call may not, and the words its session is told about it once
 * the drain applied it (`nothing_to_read` in the route's answer, kept with the call's first answer,
 * so a retry after a lost answer tells it too):
 *   thread_create, state answered with no reply   opens working (threads-store.ts openNodeThread)
 * 2026-12-12: an older host held such an open from before an answered open needed a reply; its
 * replay was refused 422, and the card the session made was gone.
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

/** The words a replay's answer carries for its session (`nothing_to_read`), or undefined. */
export function heldReplayNote(result: unknown): string | undefined {
  const v = result && typeof result === 'object' ? (result as { nothing_to_read?: unknown }).nothing_to_read : undefined;
  return typeof v === 'string' && v.trim() ? v : undefined;
}

/** Tell the session that made a held call what its replay did otherwise than asked. Best effort. */
export async function tellHeldReplayNote(callerSid: string, op: string, taskId: string, note: string): Promise<void> {
  const [{ tellCallers, callerItemLine }, { buildWalnutMessage }] = await Promise.all([
    import('../sessions/caller-notice.js'), import('../peers/walnut-message-tag.js'),
  ]);
  await tellCallers([{ callerSid, op, taskId, reason: note }], (items) => buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut', note: 'automated Walnut status notice' },
    body: [
      'While the Walnut server was away, this host saved a change you made. It is applied now, not quite as you made it:',
      ...items.map(callerItemLine),
    ].join('\n'),
  }), 'a held write applied otherwise (offline handover)');
}
