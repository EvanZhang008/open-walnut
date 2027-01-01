/**
 * What the sender of a message, or the asker of a start, reads when it waits for room on a host:
 * since when, why, how many go before it, and what to do when the work is the overload itself.
 */
export interface RoomWait { since?: string; host?: string; reason?: string; ahead?: number }

/** Waits on a host that has room: each in its turn, so that a wave does not fill it again. */
export const BACKLOG_REASON = 'Walnut just restarted, and the sessions that waited go on one by one';
export const SPACED_REASON = 'the sessions before it are still starting';
/** Is this a wait for a turn, not for room? Then no text calls the host overloaded. */
export const waitsItsTurn = (reason: string | undefined): boolean => reason === BACKLOG_REASON || reason === SPACED_REASON;

/** For work on the overload itself. The start refuses anyone who may not use it. */
export const FIXES_HOST_HINT = 'Only if the task is to relieve that very host: task_start it with fixes_host naming the host (a person, Main, a VP or a lead may), and it starts at once.';

/** "since 2026-01-02T10:00:00.000Z, 3 ahead of it"; '' when neither is known. */
export function roomWaitFacts(w: RoomWait): string {
  const ahead = typeof w.ahead !== 'number' ? '' : w.ahead === 0 ? 'none ahead of it' : `${w.ahead} ahead of it`;
  return [w.since ? `since ${w.since}` : '', ahead].filter(Boolean).join(', ');
}

/** A message that waits to resume its session: `host` as the reader knows it. */
export function heldMessageLine(w: RoomWait, host: string): string {
  const facts = roomWaitFacts(w);
  if (waitsItsTurn(w.reason)) return `It waits${facts ? ` (${facts})` : ''}: its session is stopped and ${w.reason} on ${host}. It goes on by itself, oldest message first.`;
  return `It waits${facts ? ` (${facts})` : ''}: its session is stopped and ${host} has no room${w.reason ? ` (${w.reason.replace(/[.\s]+$/, '')})` : ''}. It goes on by itself, oldest message first.`;
}
