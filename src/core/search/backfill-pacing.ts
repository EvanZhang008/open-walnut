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

import { BACKFILL_QUERY_QUIET_MS } from '../../lib/hybrid-search/index.js';

export const VEC_PERSON_AWAY_MS = 2 * 60_000;
export const VEC_PERSON_MAX_HOLD_MS = 3 * 60 * 60_000;
const SMALL_MACHINE_CORES = 4;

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

/**
 * The pause between two batches, by how busy the CPU was since the last one (`busy`, 0 to 1) and how
 * much memory is free (`free`, 0 to 1). Pure.
 *
 * A pause saves no work: the batches after it are the same, and the passage worker holds its 1 to 2 GB
 * through it. So it is short, enough for the loop and for others to get a turn (the worker runs two
 * threads, and only while the person is away). Until 2026-12-26 a busy CPU made it 10 s, and less than
 * 3 % free memory 15 s; on macOS that is every moment, since the kernel keeps free memory near zero and
 * counts its file cache as used (0.3 to 0.6 % read on a Mac under no pressure). Of the 9.5 h a day the
 * worker was up there, 3.3 h were these pauses. Pressure on macOS is the kernel's own level, which stops
 * the walk before this is asked (memory-pressure.ts); elsewhere little free memory still means little.
 *
 * On a machine of few cores those two threads are most of it, so there a busy CPU still gets the 10 s.
 * After a batch that gave way to a query (`forQuery`) the next would give way too until the search has
 * been quiet for BACKFILL_QUERY_QUIET_MS, reading its docs each time for nothing.
 */
export function batchPauseMs(o: { busy: number; free: number; cores: number; platform: NodeJS.Platform; forQuery?: boolean }): number {
  if (o.platform !== 'darwin' && o.free < 0.03) return 15_000;
  if (o.busy >= 0.75 && o.cores <= SMALL_MACHINE_CORES) return 10_000;
  const pause = o.busy < 0.35 ? 25 : o.busy < 0.55 ? 250 : 1_500;
  return o.forQuery ? Math.max(pause, BACKFILL_QUERY_QUIET_MS) : pause;
}
