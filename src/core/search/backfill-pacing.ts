/**
 * The vector backfill leaves the machine to the person while he works in Walnut (wiring.ts drives the
 * batches, thread-index.ts the thread batches at the end of a pass).
 *
 * He is at work until VEC_PERSON_AWAY_MS after he last used Walnut (self-update/idle-gate.ts
 * lastUserActivity: the signal a live update waits on, fed by the page's and the phone's attention
 * heartbeats and by a message he sends). Until then no batch starts, and the passage worker is stopped
 * (wiring.ts personWaitMs), so its 1 to 2 GB are his. Once he is away the batches run back to back.
 * A doc changed meanwhile waits for its vectors; keyword search finds it at once.
 *
 * Why not a slow walk beside him (2026-12-19 to 12-24: a 15 s batch every 135 s): the gap was under the
 * worker's 5 min idle stop, so the worker stayed for it. On the maintainer's Mac that kept it up for
 * 8.8 h of 2026-12-23, and those batches embedded 215 of the day's 2,821 passages; the rest came from
 * 3.4 h of runs while he was away. With two minutes the same day has 2.8 h of runs and 37 model loads
 * of about 20 s, and 2,258 of the passages; with five minutes 1.4 h and 982.
 *
 * Someone who never leaves still gets a batch every VEC_PERSON_MAX_HOLD_MS.
 */

export const VEC_PERSON_AWAY_MS = 2 * 60_000;
export const VEC_PERSON_MAX_HOLD_MS = 3 * 60 * 60_000;

/**
 * How long the next backfill call must still wait for the person (0: it may run now): until he counts
 * as away, when the caller looks again. `lastInferenceAt`: when the last call that ran inference
 * ended (before the first one: when the walk started). Pure.
 *
 * A clock that went back (an activity or a batch "in the future") neither counts him as at work nor
 * holds the walk longer than one hold.
 */
export function personActiveWaitMs(now: number, lastActivity: number | null, lastInferenceAt: number): number {
  if (lastActivity === null) return 0;
  const since = now - lastActivity;
  if (since < 0 || since > VEC_PERSON_AWAY_MS) return 0;
  const holdLeft = Math.min(VEC_PERSON_MAX_HOLD_MS, lastInferenceAt + VEC_PERSON_MAX_HOLD_MS - now);
  return Math.max(0, Math.min(holdLeft, VEC_PERSON_AWAY_MS - since + 1));
}
