/**
 * When the forced full collection may run (gc-nudge.ts).
 *
 * A full collection is synchronous: it holds the event loop for as long as it marks (200 to 1,500 ms
 * on the Mac), and the engine collects by itself, sooner since 2026-12-24 (lib/server-engine-env.ts).
 * So outside an emergency none runs under GC_NUDGE_HIGH_MB. From there up one runs at most once per
 * GC_NUDGE_HIGH_GAP_MS, longer after one that held the loop long (highGapMs), and never:
 *
 *  - while a request from the app or a page is in flight (background-turns.ts noteAppRequest, the
 *    requests request-logger.ts's isAppRequest counts; never a session's, a host's or an MCP
 *    tool's call), or one started or ended in the last GC_NUDGE_PERSON_TAIL_MS: the pause would
 *    land inside an answer someone waits on. Not a longer quiet: the UI's own polls (several a
 *    minute while any page or the Mac app is open) count too, so it would stop every ask;
 *  - in the first GC_NUDGE_WAKE_QUIET_MS after the machine woke (the sleep ledger's lastWokeAt):
 *    the person is back and every job that was due while it slept runs then.
 *
 * The line is where a collection pays for its pause. On the Mac, the 40 hours before the engine's
 * setting: from 2.5 to 4.6 GB 161 asks held the loop 28.5 s and freed a median of 160, 206, 321 and
 * -135 MB per half gigabyte; past 4.6 GB 157 asks freed a median of 1,474 MB. Since the setting: 70
 * of 75 asks came under 3.5 GB, freed about 160 MB each and made 20 of the 25 holds of 200 ms and
 * more; the 5 past 4.6 GB freed a median of 985 MB.
 *
 * An emergency (emergencyOf) is a footprint of GC_NUDGE_EMERGENCY_MB or more, or the kernel's memory
 * pressure level at critical. There one pause is better than paging the server's heap out, so the
 * ask goes ahead past every rule above, a person's request in flight included (paging would stall
 * that request longer), at most one per GC_NUDGE_EMERGENCY_GAP_MS; inside that gap the rules above
 * decide, unless the footprint has risen GC_NUDGE_EMERGENCY_RISE_MB over the lowest reading since
 * the last emergency ask (its after-value, noteGcReading): then it asks again past the same rules,
 * at most one per GC_NUDGE_EMERGENCY_RISE_GAP_MS.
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
/** The footprint under which nothing but an emergency asks (the numbers are in the file comment). */
export const GC_NUDGE_HIGH_MB = 4608;
/**
 * From that line up an ask at most this often, counted from the last ask of either kind. Six asks
 * with none shortly before them freed a median of 1,140 MB in 650 ms; the one that came 99 s after
 * another freed 373 MB in 1,306 ms, reading a compressed heap back twice (2026-12-26 to 12-30). The
 * emergency line holds a climb that does not wait this long.
 */
export const GC_NUDGE_HIGH_GAP_MS = 3 * 60_000;
/**
 * After a long pause that gap is this many times the pause, GC_NUDGE_HIGH_GAP_MAX_MS at most: 600 ms
 * keeps the 3 minutes, 3 s waits 15. So up to a 6 s pause these asks hold the loop for a third of a
 * percent of the time. A pause is long while the machine reads the heap back from swap, and then a
 * collection also gives the least back: on the Mac (2026-12-31, 100 minutes of it) 20 asks about 4
 * minutes apart held the loop 54 s, up to 6 s each, and 9 of them left the footprint within 250 MB of
 * where it was or above it. A climb that cannot wait is the emergency line's.
 */
export const GC_NUDGE_GAP_PER_PAUSE = 300;
export const GC_NUDGE_HIGH_GAP_MAX_MS = 30 * 60_000;
/**
 * The footprint that asks even while the person is here. The Mac's peaks ran 3 to 5 GB in the
 * week before (5.1 GB the highest on 12-14 and 12-15), so 6 GB is past every ordinary peak: a
 * climb like 2026-11-23's (3.4 to 12.8 GB) that one pause stops is better than one the kernel pages.
 */
export const GC_NUDGE_EMERGENCY_MB = 6144;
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

/** `gap`: an ask ran a moment ago (highGapMs; under GC_NUDGE_HIGH_MB, the critical level's GC_NUDGE_EMERGENCY_GAP_MS). */
export type GcSkipReason = 'person' | 'wake' | 'gap';
export type GcEmergency = 'footprint' | 'critical';
export type GcVerdict =
  | { ask: true; emergency: GcEmergency | null }
  | { ask: false; reason: GcSkipReason };

let lastEmergencyAt = -Infinity;
/** What the last emergency collection took (gc-nudge.ts tells it): the rise gap counts from its end. */
let lastEmergencyPauseMs = 0;
/** What the last collection of either kind took. */
let lastPauseMs = 0;
/** The lowest footprint read since the last emergency ask (its after-value once one is read). */
let sinceEmergencyLowMb = Infinity;
/** The last ask of either kind. */
let lastAskAt = -Infinity;
let lastWantAt = -Infinity;
let lastSkipReason: GcSkipReason | null = null;
const asked = { high: 0, emergency: 0 };
const skipped: Record<GcSkipReason, number> = { person: 0, wake: 0, gap: 0 };

/** What an ask's collection took: the next ask waits by it (highGapMs; after an emergency the rise gap too). */
export function noteGcPause(ms: number, emergency: GcEmergency | null): void {
  if (!Number.isFinite(ms) || ms < 0) return;
  lastPauseMs = ms;
  if (emergency) lastEmergencyPauseMs = ms;
}

/** How long after the last ask the next ordinary one may run. */
function highGapMs(): number {
  return Math.min(GC_NUDGE_HIGH_GAP_MAX_MS, Math.max(GC_NUDGE_HIGH_GAP_MS, lastPauseMs * GC_NUDGE_GAP_PER_PAUSE));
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
export function judgeGcAsk(now: number, footprintMb: number): GcVerdict {
  const skip = (reason: GcSkipReason): GcVerdict => {
    if (reason !== lastSkipReason || now - lastWantAt > GC_WANT_EPISODE_GAP_MS) {
      skipped[reason]++;
    }
    lastWantAt = now;
    lastSkipReason = reason;
    return { ask: false, reason };
  };
  const ask = (emergency: GcEmergency | null): GcVerdict => {
    asked[emergency ? 'emergency' : 'high']++;
    lastAskAt = now;
    lastWantAt = now;
    lastSkipReason = null;
    return { ask: true, emergency };
  };
  noteGcReading(footprintMb);
  const emergency = emergencyOf(footprintMb);
  const sinceEmergencyMs = now - lastEmergencyAt;
  const risenAgain = sinceEmergencyMs >= lastEmergencyPauseMs + GC_NUDGE_EMERGENCY_RISE_GAP_MS && footprintMb - sinceEmergencyLowMb >= GC_NUDGE_EMERGENCY_RISE_MB;
  if (emergency && (sinceEmergencyMs >= GC_NUDGE_EMERGENCY_GAP_MS || risenAgain)) {
    lastEmergencyAt = now;
    sinceEmergencyLowMb = footprintMb;
    return ask(emergency);
  }
  // No emergency, or inside its gap: the ordinary rule. gc-nudge.ts wants none under GC_NUDGE_HIGH_MB
  // but at the critical level, so a lower footprint here is inside that level's gap.
  const waits = personWaitsOn(now);
  if (waits) return skip(waits);
  return footprintMb >= GC_NUDGE_HIGH_MB && now - lastAskAt >= highGapMs() ? ask(null) : skip('gap');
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
export function personWaitsOn(now: number): 'person' | 'wake' | null {
  if (appRequestQuietMs(now) < GC_NUDGE_PERSON_TAIL_MS) return 'person';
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
  const text = `asked high=${asked.high} emergency=${asked.emergency}`
    + ` skipped person=${skipped.person} wake=${skipped.wake} gap=${skipped.gap}`;
  for (const k of Object.keys(asked) as Array<keyof typeof asked>) asked[k] = 0;
  for (const k of Object.keys(skipped) as GcSkipReason[]) skipped[k] = 0;
  return text;
}

/** Tests only: forget the last asks and the counts. */
export function _resetGcNudgeGateForTesting(): void {
  lastEmergencyAt = -Infinity;
  lastEmergencyPauseMs = 0;
  lastPauseMs = 0;
  sinceEmergencyLowMb = Infinity;
  lastAskAt = -Infinity;
  lastWantAt = -Infinity;
  lastSkipReason = null;
  takeGcNudgeCounts();
}
