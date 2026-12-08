/**
 * A turn's result the leader hears late (BusEvent.late: a host's fact read back long after it
 * happened, session-channel/channel.ts) and the task's own turn-end steps in the server's result
 * handler (web/server.ts `session:result`: the phase, the error card, the chat's result note).
 *
 * Its reply is filed on its threads like any end (org/turn-end-late.ts). What it does to the task is
 * judged by what is known now: a turn of the session that ended after it was heard already (its end
 * noted, sessions/turn-ends.ts) moved the phase where it stands, so this older result never moves it
 * back nor clears its session slot (the phase's own stale-result gate, phase.ts `superseded-turn`,
 * reads only a session this server's runner holds: a host-run one is not there, so it does not stop
 * it). A late result never raises a notification: the error card or result note of a turn that ended
 * long ago tells him nothing he can act on now (review round 1 of Part A, S8).
 */
import type { BusEvent } from '../event-bus.js';
import { latestEnd, SAME_END_MS } from './turn-ends.js';

/**
 * What the result handler may do for `event`, a `session:result`: move the phase, notify, and clear
 * the session's slot after an error (`clear`: a late error result clears it only when the session's
 * record says its process ended, stopped or in error, since the host's next turn may already run: review round 2 of Part A, T3).
 */
export interface LateResultSteps { phase: boolean; notify: boolean; clear: boolean; why?: 'newer_end' }

/** For a result heard live: everything, as before. For a late one: no notice, no phase move behind a newer end, no slot cleared unless it stopped. */
export async function lateResultSteps(event: Pick<BusEvent, 'late' | 'timestamp'>, sessionId: string | undefined): Promise<LateResultSteps> {
  if (!event.late) return { phase: true, notify: true, clear: true };
  if (!sessionId) return { phase: true, notify: false, clear: false };
  const rec = await import('../session-tracker.js').then((m) => m.getSessionByClaudeId(sessionId)).catch(() => null);
  const newest = latestEnd(sessionId, rec);
  const behind = newest !== undefined && newest - event.timestamp >= SAME_END_MS;
  return behind ? { phase: false, notify: false, clear: false, why: 'newer_end' } : { phase: true, notify: false, clear: rec?.process_status === 'stopped' || rec?.process_status === 'error' };
}
