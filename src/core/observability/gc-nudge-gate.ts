/**
 * When the forced full collection may run (gc-nudge.ts): only when it stalls nobody.
 *
 * A full collection is synchronous: it holds the event loop for as long as it marks. On the Mac
 * (2026-12-15 00:00Z to 06:34Z) the 65 asks held it 23 s in all, median 129 ms, 18 over 300 ms,
 * up to 3,069 ms; right after the 02:02:05Z wake the rise probe asked three times in a minute
 * (2,137, 676 and 507 ms) while the person who had just opened the lid waited on their first
 * answers. The budget for a click or a switch is 300 ms. So an ask the nudge wants is skipped:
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
 *    A prediction that keeps every ask out also keeps out the measurement that would correct it,
 *    so with no request from the app for GC_PAUSE_REFRESH_AWAY_MS one ask over the budget goes
 *    ahead to measure again (a `refresh`), at most one per GC_PAUSE_REFRESH_EVERY_MS. Only then:
 *    a refresh after so many skips would put that pause in front of a person who uses Walnut with
 *    no request in flight (on the Mac the UI polls, so it would be the one refresh there), which
 *    is what this gate exists to stop. Nothing locks for ever: a measurement speaks for
 *    GC_PAUSE_MEMORY_MS, then the prior decides again; at 3 GB and over that keeps the normal asks
 *    off. So from GC_NUDGE_HIGH_MB up this one rule gives way, at most once per GC_NUDGE_HIGH_GAP_MS
 *    (a `high` ask): the two rules above still hold, and its pause is measured like a normal one.
 *
 * Except near a danger line (emergencyOf): a footprint of GC_NUDGE_EMERGENCY_MB or more, or the
 * kernel's memory pressure level at critical. There one pause is better than paging the
 * server's heap out, so the ask goes ahead past every rule above, a person's request in flight
 * included (paging would stall that request longer), at most one per GC_NUDGE_EMERGENCY_GAP_MS;
 * inside that gap the rules above decide, unless the footprint has risen GC_NUDGE_EMERGENCY_RISE_MB
 * over the lowest reading since the last emergency ask (its after-value, noteGcReading): then it
 * asks again past the same rules, at most one per GC_NUDGE_EMERGENCY_RISE_GAP_MS. An emergency's
 * pause (often paging under pressure) is no measurement of a normal one: it never feeds the prediction.
 *
 * Each wanted ask is counted once by what decided it (the probe asks again every 2 s while it
 * wants one: one count, until the reason changes or it stops wanting for GC_WANT_EPISODE_GAP_MS),
 * and the counts since the last `memory sample` line ride on it as `gcNudge` (takeGcNudgeCounts).
 */

import { appRequestQuietMs } from '../background-turns.js';
import { lastUserActivity } from '../self-update/idle-gate.js';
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
 * The pause predicted for a footprint too few measurements speak for, per GB of footprint: 300 ms
 * at 3 GB. On the Mac's log of 12-14 08:00Z to 12-15 06:50Z (192 asks), 31 of the 34 pauses over
 * 300 ms came at a footprint of 3 GB or more, and none of the 84 under 2.5 GB took over 319 ms.
 */
export const GC_PAUSE_PRIOR_MS_PER_GB = 100;
/**
 * The measurements that speak for a footprint: those of the last GC_PAUSE_MEMORY_MS within
 * GC_PAUSE_BAND_MB of it, the latest GC_PAUSE_RECENT of them, at least GC_PAUSE_MIN_MEASURED
 * (else the prior), and their median, each scaled to this footprint. A median, so one slow pause
 * (a collection that met CPU contention) moves nothing; a band, because on that log a footprint's
 * pauses were not told by smaller ones (under 3 GB nearly all fast, over it half slow).
 *
 * Replayed on that log with these rules and the wake rule (42 wakes): 136 of the 192 asks run,
 * 14.4 s of the loop instead of 41.2 s, and 4 of the 34 slow ones get through (308, 318, 319 and
 * 487 ms). The log does not say which asks fell inside an app request or when the app was quiet,
 * so neither the in-flight rule nor the refresh is in that count.
 */
export const GC_PAUSE_MEMORY_MS = 60 * 60_000;
export const GC_PAUSE_BAND_MB = 512;
export const GC_PAUSE_RECENT = 8;
export const GC_PAUSE_MIN_MEASURED = 3;
/** The most measurements kept. */
export const GC_PAUSE_KEEP = 32;
/** A refresh only after this long with no request from the app (nobody waits on one then)... */
export const GC_PAUSE_REFRESH_AWAY_MS = 10 * 60_000;
/** ...at most this often: four an hour, enough for GC_PAUSE_MIN_MEASURED in GC_PAUSE_MEMORY_MS. */
export const GC_PAUSE_REFRESH_EVERY_MS = 15 * 60_000;
/**
 * The footprint that asks even while the person is here. The Mac's peaks ran 3 to 5 GB in the
 * week before (5.1 GB the highest on 12-14 and 12-15), so 6 GB is past every ordinary peak: a
 * climb like 2026-11-23's (3.4 to 12.8 GB) that one pause stops is better than one the kernel pages.
 */
export const GC_NUDGE_EMERGENCY_MB = 6144;
/**
 * From this footprint up an ask goes ahead whatever pause is predicted, while nobody waits. In the
 * 91 hours to 2026-12-23 03:00Z on the Mac 61 climbs passed 4.5 GB and no ask ran from 4 to 6 GB
 * (the prior there is over the budget), so 37 of them ran on to the emergency line, whose
 * collections held the loop a median of 901 ms (p90 2,581) and freed about 2 GB: garbage all along.
 */
export const GC_NUDGE_HIGH_MB = 4608;
/** Asks over the budget for that reason, at most this often. */
export const GC_NUDGE_HIGH_GAP_MS = 30_000;
/** Emergency asks at most this often: each one can hold the loop seconds at that size. */
export const GC_NUDGE_EMERGENCY_GAP_MS = 30_000;
/**
 * Inside that gap, a rise this big over the last emergency's after-value asks again, a person
 * waiting or a wake just past included. 2026-12-16 05:32Z on the Mac, a wake: the emergency ask at
 * 6452 MB (1878 ms) left 5830 MB, then the footprint climbed to 9125 MB in 9 s and 10083 MB in 15 s
 * while 11 asks were skipped for a person and 6 for the wake; the free memory read 404 to 788 MB and
 * the machine swapped out 125 MB a minute. The next ask, 66 s later, freed 1911 MB: it was garbage.
 * At that size a pause of two seconds costs the person less than the paging it saves (the same
 * trade as the first emergency ask), and 2 GB is past any one ordinary job's step (a burst's step
 * after a start was +528 MB a tick, memory-ledger.ts BURST_RISE_MB).
 */
export const GC_NUDGE_EMERGENCY_RISE_MB = 2048;
/**
 * Such a rise asks at most this long after the last emergency collection ENDED (the rise probe's own
 * gap, gc-nudge.ts GC_NUDGE_MIN_GAP_MS): a rise that keeps on can take at most pause/(pause + gap) of
 * the loop, never back-to-back pauses.
 */
export const GC_NUDGE_EMERGENCY_RISE_GAP_MS = 5_000;
/** Wanted asks this close together with the same answer are one (2.5 of the probe's 2 s readings). */
export const GC_WANT_EPISODE_GAP_MS = 5_000;

export type GcSkipReason = 'person' | 'wake' | 'pause';
export type GcEmergency = 'footprint' | 'critical';
export type GcVerdict =
  | { ask: true; predictedMs: number; emergency: GcEmergency | null; refresh: boolean; high: boolean }
  | { ask: false; predictedMs: number; reason: GcSkipReason };

interface MeasuredPause { at: number; footprintMb: number; ms: number }
const pauses: MeasuredPause[] = [];
let priorMsPerGb = GC_PAUSE_PRIOR_MS_PER_GB;
let lastEmergencyAt = -Infinity;
/** What the last emergency collection took (gc-nudge.ts tells it): the rise gap counts from its end. */
let lastEmergencyPauseMs = 0;
/** The lowest footprint read since the last emergency ask (its after-value once one is read). */
let sinceEmergencyLowMb = Infinity;
let lastRefreshAt = -Infinity;
let lastHighAt = -Infinity;
let lastWantAt = -Infinity;
let lastSkipReason: GcSkipReason | null = null;
const asked = { tick: 0, rise: 0, refresh: 0, high: 0, emergency: 0 };
const skipped: Record<GcSkipReason, number> = { person: 0, wake: 0, pause: 0 };

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** The pause a full collection at this footprint is predicted to take, in ms (see GC_PAUSE_MEMORY_MS). */
export function predictGcPauseMs(now: number, footprintMb: number): number {
  const near = pauses.filter((p) => now - p.at <= GC_PAUSE_MEMORY_MS && Math.abs(p.footprintMb - footprintMb) <= GC_PAUSE_BAND_MB)
    .slice(-GC_PAUSE_RECENT);
  if (near.length < GC_PAUSE_MIN_MEASURED) return Math.round((footprintMb / 1024) * priorMsPerGb);
  return Math.round(median(near.map((p) => (p.ms * footprintMb) / p.footprintMb)));
}

/** What an emergency ask's collection took: the next rise ask waits its gap after that pause ended. */
export function noteEmergencyGcPause(ms: number): void {
  if (Number.isFinite(ms) && ms >= 0) lastEmergencyPauseMs = ms;
}

/** Keep what a normal ask's collection took (never an emergency's: see the file comment). */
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
 * The nudge wants a collection now (its own rules said so): may it ask? Counted either way.
 * `now` is the wall clock (Date.now), as the sleep ledger and the app's requests are placed.
 */
export function judgeGcAsk(now: number, footprintMb: number, via: 'tick' | 'rise'): GcVerdict {
  const predictedMs = predictGcPauseMs(now, footprintMb);
  const skip = (reason: GcSkipReason): GcVerdict => {
    if (reason !== lastSkipReason || now - lastWantAt > GC_WANT_EPISODE_GAP_MS) {
      skipped[reason]++;
    }
    lastWantAt = now;
    lastSkipReason = reason;
    return { ask: false, predictedMs, reason };
  };
  const ask = (kind: keyof typeof asked, emergency: GcEmergency | null): GcVerdict => {
    asked[kind]++;
    lastWantAt = now;
    lastSkipReason = null;
    return { ask: true, predictedMs, emergency, refresh: kind === 'refresh', high: kind === 'high' };
  };
  noteGcReading(footprintMb);
  const emergency = emergencyOf(footprintMb);
  const sinceEmergencyMs = now - lastEmergencyAt;
  const risenAgain = sinceEmergencyMs >= lastEmergencyPauseMs + GC_NUDGE_EMERGENCY_RISE_GAP_MS && footprintMb - sinceEmergencyLowMb >= GC_NUDGE_EMERGENCY_RISE_MB;
  if (emergency && (sinceEmergencyMs >= GC_NUDGE_EMERGENCY_GAP_MS || risenAgain)) {
    lastEmergencyAt = now;
    sinceEmergencyLowMb = footprintMb;
    return ask('emergency', emergency);
  }
  // Under the lines, or inside the emergency gap: the normal rules.
  const quietMs = appRequestQuietMs(now);
  const waits = personWaitsOn(now, quietMs);
  if (waits) return skip(waits);
  if (predictedMs <= GC_NUDGE_PAUSE_BUDGET_MS) return ask(via, null);
  if (footprintMb >= GC_NUDGE_HIGH_MB && now - lastHighAt >= GC_NUDGE_HIGH_GAP_MS) {
    lastHighAt = now;
    return ask('high', null);
  }
  const refreshDue = quietMs >= GC_PAUSE_REFRESH_AWAY_MS && now - lastRefreshAt >= GC_PAUSE_REFRESH_EVERY_MS;
  if (!refreshDue) return skip('pause');
  lastRefreshAt = now;
  return ask('refresh', null);
}

/**
 * A footprint reading (the nudge's every reading, gc-nudge.ts): the lowest since the last emergency
 * ask is what an emergency's rise is measured from.
 */
export function noteGcReading(footprintMb: number): void {
  if (footprintMb > 0) sinceEmergencyLowMb = Math.min(sinceEmergencyLowMb, footprintMb);
}

/**
 * Whether a person waits on the loop now, so a pause nobody asked for (a forced collection, a heap
 * walk) must not run: 'person' while a request from the app or a page is in flight or ended under
 * GC_NUDGE_PERSON_TAIL_MS ago, 'wake' in the first GC_NUDGE_WAKE_QUIET_MS after the machine woke,
 * else null. The forced collection (judgeGcAsk) asks here; the heap walk asks heapWalkWaitsOn, which adds to it.
 */
export function personWaitsOn(now: number, quietMs: number = appRequestQuietMs(now)): 'person' | 'wake' | null {
  if (quietMs < GC_NUDGE_PERSON_TAIL_MS) return 'person';
  const woke = lastWokeAt();
  if (woke !== undefined && now - woke < GC_NUDGE_WAKE_QUIET_MS) return 'wake';
  return null;
}

/** The person has Walnut in front of them while their latest activity is this recent: a page or phone sends one heartbeat every 30 s (time-tracking), so two may be late. */
export const PERSON_PRESENT_MS = 75_000;

/**
 * Whether a heap walk (memory-ledger.ts) must wait now: as personWaitsOn, or 'person' while Walnut is
 * in front of the person. A walk gives no memory back, it only fills a diagnostic line, so unlike a
 * collection it never runs while they use Walnut: of the Mac's 21 walks of 2026-12-19 to 12-22 (279 to
 * 463 ms each where a CPU profile caught one), 6 did, between two requests of the page.
 */
export function heapWalkWaitsOn(now: number): 'person' | 'wake' | null {
  const waits = personWaitsOn(now);
  if (waits) return waits;
  const seen = lastUserActivity();
  return seen !== null && Math.abs(now - seen) < PERSON_PRESENT_MS ? 'person' : null;
}

/** The counts since the last call (the `memory sample` line's `gcNudge`), then zero. */
export function takeGcNudgeCounts(): string {
  const text = `asked tick=${asked.tick} rise=${asked.rise} refresh=${asked.refresh} high=${asked.high} emergency=${asked.emergency}`
    + ` skipped person=${skipped.person} wake=${skipped.wake} pause=${skipped.pause}`;
  for (const k of Object.keys(asked) as Array<keyof typeof asked>) asked[k] = 0;
  for (const k of Object.keys(skipped) as GcSkipReason[]) skipped[k] = 0;
  return text;
}

/** Tests only: the prior per GB (null: GC_PAUSE_PRIOR_MS_PER_GB). Not reset by _resetGcNudgeGateForTesting. */
export function _setGcPausePriorForTesting(msPerGb: number | null): void {
  priorMsPerGb = msPerGb ?? GC_PAUSE_PRIOR_MS_PER_GB;
}

/** Tests only: forget the measured pauses, the last emergency, refresh and high asks, and the counts. */
export function _resetGcNudgeGateForTesting(): void {
  pauses.length = 0;
  lastEmergencyAt = -Infinity;
  lastEmergencyPauseMs = 0;
  sinceEmergencyLowMb = Infinity;
  lastRefreshAt = -Infinity;
  lastHighAt = -Infinity;
  lastWantAt = -Infinity;
  lastSkipReason = null;
  takeGcNudgeCounts();
}
