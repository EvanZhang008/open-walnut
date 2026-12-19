/**
 * The vector backfill makes room for the person while he works in Walnut (wiring.ts drives the
 * batches, thread-index.ts the thread batches at the end of a pass).
 *
 * He is at work when he used Walnut within VEC_PERSON_ACTIVE_MS (self-update/idle-gate.ts
 * lastUserActivity: the signal a live update waits on, fed by the page's and the phone's attention
 * heartbeats and by a message he sends). Then a backfill call starts at least
 * VEC_PERSON_ACTIVE_GAP_MS after the last call that ran inference.
 *
 * Why (2026-12-19): the passage worker holds more than a core inside a batch, and the busiest CPU
 * tier (wiring.ts vecBatchPauseMs) still ran a 15 s batch with 10 s between, 60 % of the time,
 * while he worked; that was the server's own load on his machine. At work it runs 15 s in each
 * 135 s. A doc changed meanwhile waits that much longer for its vectors (keyword search finds it at
 * once). The gap stays under the passage worker's 5 min idle stop (embedder.ts
 * PASSAGE_IDLE_KILL_MS), so no batch pays a model load for him.
 */

export const VEC_PERSON_ACTIVE_MS = 60_000;
export const VEC_PERSON_ACTIVE_GAP_MS = 120_000;

/**
 * How long the next backfill call must still wait for the person (0: it may run now). Pure.
 *
 * Never more than what is left of the gap, and never past the moment he stops counting as at work
 * (the caller looks again then, and waits again if he is still there). A clock that went back
 * (an activity or a batch "in the future") neither counts him as at work nor holds the walk longer
 * than one gap.
 */
export function personActiveWaitMs(now: number, lastActivity: number | null, lastInferenceAt: number | null): number {
  if (lastActivity === null || lastInferenceAt === null) return 0;
  const since = now - lastActivity;
  if (since < 0 || since > VEC_PERSON_ACTIVE_MS) return 0;
  const gapLeft = Math.min(VEC_PERSON_ACTIVE_GAP_MS, lastInferenceAt + VEC_PERSON_ACTIVE_GAP_MS - now);
  const hereLeft = VEC_PERSON_ACTIVE_MS - since + 1;
  return Math.max(0, Math.min(gapLeft, hereLeft));
}
