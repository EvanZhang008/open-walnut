/**
 * When the memory ledger's forced full collection may run (memory-ledger.ts, "A collection when
 * the process is big"): only when it stalls nobody.
 *
 * A full collection is synchronous: it holds the event loop for as long as it marks. On the Mac
 * (2026-12-15 00:00Z to 06:34Z) the 65 asks held it 23 s in all, median 129 ms, 18 over 300 ms,
 * up to 3,069 ms; right after the 02:02:05Z wake the rise probe asked three times in a minute
 * (2,137, 676 and 507 ms) while the person who had just opened the lid waited on their first
 * answers. The budget for a click or a switch is 300 ms. So an ask the ledger wants is skipped:
 *
 *  - while a request from the app or a page is in flight (background-turns.ts noteAppRequest, the
 *    requests request-logger.ts's isAppRequest counts; never a session's, a host's or an MCP
 *    tool's call), or one started or ended in the last GC_NUDGE_PERSON_TAIL_MS: the pause would
 *    land inside an answer someone waits on. Not a longer quiet: the UI's own polls (the session
 *    status read, several a minute while any page or the Mac app is open) count too, so a quiet
 *    window of seconds would stop every ask on the Mac, and the pause rule below already keeps
 *    each ask inside the 300 ms a click has;
 *  - in the first GC_NUDGE_WAKE_QUIET_MS after the machine woke (the sleep ledger's lastWokeAt):
 *    the person is back and every job that was due while it slept runs then;
 *  - when the pause it would take is predicted over GC_NUDGE_PAUSE_BUDGET_MS (predictGcPauseMs).
 *
 * Except near a danger line (emergencyOf): a footprint of GC_NUDGE_EMERGENCY_MB or more, or the
 * kernel's memory pressure level at critical. There one pause is better than paging the
 * server's heap out, so the ask goes ahead past every rule above, a person's request in flight
 * included (paging would stall that request longer), at most one per GC_NUDGE_EMERGENCY_GAP_MS.
 *
 * Every ask the ledger wanted is counted by what decided it, and the counts since the last
 * `memory sample` line ride on it as `gcNudge` (takeGcNudgeCounts), not one line per skip.
 */

import { appRequestQuietMs } from '../background-turns.js';
import { lastWokeAt } from '../../lib/sleep-ledger.js';
import { memoryPressureLevel } from '../memory-pressure.js';

/**
 * No ask this long after an app request started or ended: a click's follow-up reads (the page
 * fetching what the first answer named) start within it, so they are not stalled either.
 */
export const GC_NUDGE_PERSON_TAIL_MS = 1_000;
/**
 * No ask this long after a wake. After a wake background jobs take turns for up to
 * WAKE_WINDOW_MAX_MS (3 min, background-turns.ts) and the late ones start after it; 5 min
 * covers that rush with room for the last of them to end.
 */
export const GC_NUDGE_WAKE_QUIET_MS = 5 * 60_000;
/** The longest pause an ask may be predicted to take: the 300 ms a click or a switch has. */
export const GC_NUDGE_PAUSE_BUDGET_MS = 300;
/**
 * The pause predicted for a footprint no measurement speaks for, per GB of footprint: 300 ms at
 * 3 GB. On the Mac's log of 12-14 08:00Z to 12-15 06:50Z (192 asks), 31 of the 34 pauses over 300 ms
 * came at a footprint of 3 GB or more, and none of the 84 under 2.5 GB took over 319 ms.
 */
export const GC_PAUSE_PRIOR_MS_PER_GB = 100;
/**
 * A measured pause speaks for this long. Production restarts about hourly, so in practice a
 * measurement lasts the process. Replayed against that same log with the wake rule (42 wakes) and
 * the measurements forgotten every hour, 121 of the 192 asks still run, 12.5 s of the loop in all
 * instead of 41.2 s, and 3 of the 34 slow ones get through (319, 308 and 487 ms). The log does not
 * say which asks fell inside an app request, so the in-flight rule is not in that count.
 */
export const GC_PAUSE_MEMORY_MS = 6 * 60 * 60_000;
/** The most measured pauses kept. */
export const GC_PAUSE_KEEP = 32;
/**
 * The footprint that asks even while the person is here. The Mac's peaks ran 3 to 5 GB in the
 * week before (5.1 GB the highest on 12-14 and 12-15), so 6 GB is past every ordinary peak: a
 * climb like 2026-11-23's (3.4 to 12.8 GB) that one pause stops is better than one the kernel pages.
 */
export const GC_NUDGE_EMERGENCY_MB = 6144;
/** Emergency asks at most this often: each one can hold the loop seconds at that size. */
export const GC_NUDGE_EMERGENCY_GAP_MS = 30_000;

export type GcSkipReason = 'person' | 'wake' | 'pause' | 'emergencyGap';
export type GcEmergency = 'footprint' | 'critical';
export type GcVerdict =
  | { ask: true; predictedMs: number; emergency: GcEmergency | null }
  | { ask: false; predictedMs: number; reason: GcSkipReason };

interface MeasuredPause { at: number; footprintMb: number; ms: number }
const pauses: MeasuredPause[] = [];
let priorMsPerGb = GC_PAUSE_PRIOR_MS_PER_GB;
let lastEmergencyAt = -Infinity;
const asked = { tick: 0, rise: 0, emergency: 0 };
const skipped: Record<GcSkipReason, number> = { person: 0, wake: 0, pause: 0, emergencyGap: 0 };

/**
 * The pause a full collection at this footprint is predicted to take, in ms: the prior, or more
 * when a pause measured in the last GC_PAUSE_MEMORY_MS at this footprint or under it, scaled up
 * to this one, says so. A pause measured at a bigger footprint says nothing about a smaller one.
 * Scaled by the footprint, not the heap: on that log the live heap left did not tell slow pauses
 * from fast ones (1.2 to 1.5 GB live: median 101 ms, the 3,069 ms one among them).
 */
export function predictGcPauseMs(now: number, footprintMb: number): number {
  let ms = (footprintMb / 1024) * priorMsPerGb;
  for (const p of pauses) {
    if (now - p.at > GC_PAUSE_MEMORY_MS || p.footprintMb <= 0 || p.footprintMb > footprintMb) continue;
    ms = Math.max(ms, (p.ms * footprintMb) / p.footprintMb);
  }
  return Math.round(ms);
}

/** Keep what an ask's collection took. */
export function noteGcPause(now: number, footprintMb: number, ms: number): void {
  if (!Number.isFinite(ms) || !(footprintMb > 0)) return;
  pauses.push({ at: now, footprintMb, ms });
  while (pauses.length > GC_PAUSE_KEEP || (pauses.length > 0 && now - pauses[0]!.at > GC_PAUSE_MEMORY_MS)) pauses.shift();
}

/** Whether this footprint is near a danger line, and which. */
export function emergencyOf(footprintMb: number): GcEmergency | null {
  if (footprintMb >= GC_NUDGE_EMERGENCY_MB) return 'footprint';
  return memoryPressureLevel() === 'critical' ? 'critical' : null;
}

/**
 * The ledger wants a collection now (its own rules said so): may it ask? Counted either way.
 * `now` is the wall clock (Date.now), as the sleep ledger and the app's requests are placed.
 */
export function judgeGcAsk(now: number, footprintMb: number, via: 'tick' | 'rise'): GcVerdict {
  const predictedMs = predictGcPauseMs(now, footprintMb);
  const skip = (reason: GcSkipReason): GcVerdict => { skipped[reason]++; return { ask: false, predictedMs, reason }; };
  const emergency = emergencyOf(footprintMb);
  if (emergency) {
    if (now - lastEmergencyAt < GC_NUDGE_EMERGENCY_GAP_MS) return skip('emergencyGap');
    lastEmergencyAt = now;
    asked.emergency++;
    return { ask: true, predictedMs, emergency };
  }
  if (appRequestQuietMs(now) < GC_NUDGE_PERSON_TAIL_MS) return skip('person');
  const woke = lastWokeAt();
  if (woke !== undefined && now - woke < GC_NUDGE_WAKE_QUIET_MS) return skip('wake');
  if (predictedMs > GC_NUDGE_PAUSE_BUDGET_MS) return skip('pause');
  asked[via]++;
  return { ask: true, predictedMs, emergency: null };
}

/** The counts since the last call (the `memory sample` line's `gcNudge`), then zero. */
export function takeGcNudgeCounts(): string {
  const text = `asked tick=${asked.tick} rise=${asked.rise} emergency=${asked.emergency}`
    + ` skipped person=${skipped.person} wake=${skipped.wake} pause=${skipped.pause} emergencyGap=${skipped.emergencyGap}`;
  asked.tick = 0; asked.rise = 0; asked.emergency = 0;
  for (const k of Object.keys(skipped) as GcSkipReason[]) skipped[k] = 0;
  return text;
}

/** Tests only: the prior per GB (null: GC_PAUSE_PRIOR_MS_PER_GB). Not reset by _resetGcNudgeGateForTesting. */
export function _setGcPausePriorForTesting(msPerGb: number | null): void {
  priorMsPerGb = msPerGb ?? GC_PAUSE_PRIOR_MS_PER_GB;
}

/** Tests only: forget the measured pauses, the last emergency ask and the counts. */
export function _resetGcNudgeGateForTesting(): void {
  pauses.length = 0;
  lastEmergencyAt = -Infinity;
  takeGcNudgeCounts();
}
