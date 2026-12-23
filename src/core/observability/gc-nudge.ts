/**
 * A forced full collection when the process is big, and only when it stalls nobody (the gate,
 * gc-nudge-gate.ts). Moved out of memory-ledger.ts, which runs it from its health-tick hook
 * (nudgeGcUnderPressure, re-exported there) and its fast burst probe (nudgeGcOnRise).
 */

import { log } from '../../logging/index.js';
import { sleepLedgerMonoNow, sleepLedgerNow } from '../../lib/sleep-ledger.js';
import { memoryReadingMb } from './footprint.js';
import { loadJsc, loadedJsc } from './jsc.js';
import { memoryPressureLevel } from '../memory-pressure.js';
import { timeRuntimeCall } from '../runtime-calls.js';
import { judgeGcAsk, noteEmergencyGcPause, noteGcPause, noteGcReading, _resetGcNudgeGateForTesting, type GcEmergency, type GcVerdict } from './gc-nudge-gate.js';

const MB = 1048576;

// ── When the nudge wants one ─────────────────────────────────────────────
//
// Most of what the live server holds at its peaks is garbage the engine has not
// collected yet: big list answers, voice drafts (up to 4 MB of base64 each), history
// tails. On a copy of the maintainer's data RSS stayed at 1.3 GB for 80 s after a burst
// of list calls and fell to 0.85 GB once a collection ran (2026-11-20). The engine sizes
// its next full collection from the machine's RAM, so on a 48 GB Mac it waits long. When RSS
// is over GC_NUDGE_RSS_MB and the JS heap holds GC_NUDGE_GARBAGE_MB more than the last full
// collection left, the health tick asks for a full collection, at most every GC_NUDGE_EVERY_MS.
// WALNUT_GC_NUDGE=0 turns it off.
//
// A full one, from bun:jsc (fullGC): Bun.gc(false), asked until 2026-12-06, is a synchronous
// collection of the young generation only. Measured on the Mac: 224 ms of the loop and nothing
// freed from a 416 MB heap that a full collection took to 231 MB in 189 ms; and on the live
// server the heap stood at 2.6 GB with 1.07 GB reachable (a heap snapshot, which collects
// first), while the nudges of the half hour before freed nothing. Bun.gc(true) is full too, but
// it also throws away every compiled function, which the server then compiles again.
//
// A footprint still climbing a gigabyte past the last nudge's reading is asked again at the
// next tick, without waiting out the interval (2026-11-23: a nudge at 3.4 GB, then 8.0 GB
// half a minute later and 11.3 GB at the next allowed nudge three minutes on, 12.8 GB at the
// peak; back to 4.2 GB once the work eased).
//
// It never stalls a person (2026-12-15): each ask is a synchronous full collection on the loop, and
// on the Mac from 00:00Z to 06:34Z the 65 asks (53 by the rise probe) held it 23,011 ms in all:
// median 129 ms, 18 over 300 ms, up to 3,069 ms; on a 1.4 to 3.0 GB heap one held it 0.85 to 2.9 s,
// and right after the 02:02:05Z wake the rise probe asked three times in a minute (2,137, 676 and
// 507 ms). A click or a switch has 300 ms. So once the rules here want an ask, gc-nudge-gate.ts
// decides: none while a request from the person's app or page is in flight (or in the second
// after one), none in the 5 min after a wake, none whose predicted pause is over 300 ms (but one
// refresh after 10 min with no request from the app, so the prediction can learn it was wrong, and one per 30 s from 4.5 GB up); except past 6 GB or at the
// kernel's critical pressure level, where one pause beats paging, even with a request in flight.
// Replayed on that log, 136 of 192 asks still run, 4 of them over 300 ms (gc-nudge-gate.ts,
// GC_PAUSE_MEMORY_MS). The skips are counted on the `memory sample` line (`gcNudge`); the nudge
// line says the predicted pause, and whether a refresh, a high footprint or an emergency asked.
//
// 2.5 GB since 2026-12-22 (1.5 GB before). The Mac's 227 asks of 12-19 08:00Z to 12-22 16:30Z, the
// emergency ones aside: under 2 GB, 81 asks freed a median of -1 MB (the footprint a start settles at
// is live objects and pages the allocator keeps); 2 to 2.5 GB, 63 asks, 81 MB; past 2.5 GB, 83 asks,
// about 300 MB. Replayed on that log this line keeps 79 of the 227 asks and 16.7 of their 33.1 s of
// the loop, and still takes 26 of the 41 GB they gave back. Every ask over 250 ms (39) came while no
// page or phone had Walnut in front of the person, so a rule on their presence would have cut none.
export const GC_NUDGE_RSS_MB = 2560;
/** The line while the kernel reads critical: one pause beats paging, as before (gc-nudge-gate.ts emergencyOf). */
export const GC_NUDGE_CRITICAL_RSS_MB = 1536;
const underLine = (rssMb: number): boolean => rssMb < (memoryPressureLevel() === 'critical' ? GC_NUDGE_CRITICAL_RSS_MB : GC_NUDGE_RSS_MB);
export const GC_NUDGE_EVERY_MS = 3 * 60_000;
// 2026-11-24, after the caches that cut the steady footprint to 1.3 to 2.3 GB: the bursts left
// still climbed 2 to 3 GB in 4 to 6 s (2.3 to 5.0 GB, 13:53), and one ask brought each back to
// about 2.2 GB, so the ask comes at half a gigabyte of rise and may come again after 5 s.
export const GC_NUDGE_RISE_MB = 512;
/** The fast probe asks again at most this often. */
export const GC_NUDGE_MIN_GAP_MS = 5_000;
/**
 * A full collection stops the loop about as long as it takes to mark what is reachable (a few
 * hundred ms at a gigabyte), so it is asked only when it has this much garbage to take: a
 * footprint that climbs without the heap (pages the allocator keeps, native buffers) gets none.
 */
export const GC_NUDGE_GARBAGE_MB = 512;
let lastNudgeAt = -Infinity;
/** The lowest reading since the last ask (or since start): a rise is measured from here. */
let troughMb = Infinity;
/**
 * The heap reading now, and the lowest footprint it has been read at. Bun's
 * process.memoryUsage().heapUsed is the heap after the engine's last collection: it does not move
 * until the engine collects again. On the Mac (2026-12-07 17:55 to 12-08 00:47) 24 of the 27 climbs
 * past 3.5 GB read the same heapUsed at every line of the climb (1671 MB from 4.4 to 5.9 GB in 12 s,
 * 00:28), so the garbage check said none and no collection was asked; the engine took it back by
 * itself a minute later (5.9 to 2.5 GB). A heap reading that stood still while the footprint rose
 * GC_NUDGE_RISE_MB says only that nothing collected, so the rise asks.
 */
let heapReadingMb: number | null = null;
let heapReadingFromMb = Infinity;
/**
 * A still reading is no proof of garbage: a footprint that grows outside the heap reads the same.
 * An ask on a still reading whose footprint fell less than GC_NUDGE_RISE_MB / 2 after it holds
 * further such asks for GC_NUDGE_EVERY_MS (the garbage check still asks meanwhile).
 */
let stillAsk = false;
let stillHeldUntil = -Infinity;
let nudgedFromMb: number | null = null;
/** What the last full collection left reachable, in MB (0 before the first, which then comes at the first ask). */
let liveAfterFullMb = 0;
let lastGcMs: number | null = null;

/** A full collection; answers the bytes it left, when it says. */
export type GcFn = () => number | void;
/** bun:jsc's full collection, or null until bun:jsc has loaded (or where there is none). */
export function bunGc(): GcFn | null {
  const j = loadedJsc();
  if (j && typeof j.fullGC === 'function') return () => j.fullGC!();
  // bun:jsc loads on the first call here; until it has, no nudge (never a young-only one).
  if (j === undefined) void loadJsc();
  return null;
}
/**
 * The JS heap now, garbage included, in MB: process.memoryUsage().heapUsed, which on the live
 * server read 2.6 GB with 1.07 GB reachable. Not bun:jsc heapSize(): it counts only what the last
 * collection marked, so it stays flat through a burst (and costs a walk of the mark bits).
 */
function heapNowMb(): number {
  return process.memoryUsage().heapUsed / MB;
}
/** Keep the heap reading and the lowest footprint it was read at; a new reading starts over. */
function noteHeapReading(rssMb: number, heapMb: number): void {
  if (heapMb !== heapReadingMb) { heapReadingMb = heapMb; heapReadingFromMb = rssMb; return; }
  heapReadingFromMb = Math.min(heapReadingFromMb, rssMb);
}
/** Whether the heap reading stood still while the footprint rose GC_NUDGE_RISE_MB: nothing collected. */
function heapStoodStill(rssMb: number): boolean {
  return rssMb - heapReadingFromMb >= GC_NUDGE_RISE_MB;
}
/** Whether a full collection now has GC_NUDGE_GARBAGE_MB to take. Each reading also lowers what
 *  the last one left to the heap now: the heap never reads under what is reachable, so the engine's
 *  own full collections bring it down, and an ask in the middle of a burst does not hold it high. */
function garbageToTake(heapMb: number | undefined): boolean {
  const heap = heapMb ?? heapNowMb();
  liveAfterFullMb = Math.min(liveAfterFullMb, heap);
  return heap - liveAfterFullMb >= GC_NUDGE_GARBAGE_MB;
}

/**
 * Health-tick hook (every 30 s): ask the engine for a full collection when the process is
 * over GC_NUDGE_RSS_MB with garbage to take, and log what the last one gave back at the next tick.
 */
export function nudgeGcUnderPressure(now = Date.now(), gc: GcFn | null = bunGc(), rssMb = memoryReadingMb(), heapMb?: number): void {
  if (process.env.WALNUT_GC_NUDGE === '0' || !gc) return;
  settleNudge(rssMb);
  const heap = heapMb ?? heapNowMb();
  troughMb = Math.min(troughMb, rssMb);
  noteGcReading(rssMb);
  noteHeapReading(rssMb, heap);
  if (underLine(rssMb)) return;
  if (now - lastNudgeAt < GC_NUDGE_EVERY_MS && rssMb - troughMb < GC_NUDGE_RISE_MB) return;
  if (!garbageToTake(heap)) return;
  const verdict = judgeGcAsk(now, rssMb, 'tick');
  if (!verdict.ask) return;
  askGc(now, gc, rssMb, heap, 'tick', verdict);
  stillAsk = false;
}

/**
 * Fast-probe hook (every BURST_PROBE_EVERY_MS): ask for a collection as soon as the footprint is
 * GC_NUDGE_RISE_MB over its lowest reading since the last ask, at most every GC_NUDGE_MIN_GAP_MS.
 * The engine lets garbage reach about twice the live heap before it collects on its own: a heap
 * snapshot of the live server at 3.9 GB (2026-11-23 19:48) held 0.9 GB reachable and 2.2 GB
 * unreachable, 2.0 GB of it strings; a burst climbs 1 to 2 GB in 4 s, so the 30 s tick asked
 * after the peak. On a 2 GB live heap a burst of parsing peaked at 4.2 to 4.6 GB without the
 * ask and 3.5 to 3.8 GB with it, at the same throughput.
 */
export function nudgeGcOnRise(now = Date.now(), gc: GcFn | null = bunGc(), rssMb = memoryReadingMb(), heapMb?: number): boolean {
  if (process.env.WALNUT_GC_NUDGE === '0' || !gc) return false;
  const heap = heapMb ?? heapNowMb();
  troughMb = Math.min(troughMb, rssMb);
  noteGcReading(rssMb);
  noteHeapReading(rssMb, heap);
  if (underLine(rssMb) || rssMb - troughMb < GC_NUDGE_RISE_MB || now - lastNudgeAt < GC_NUDGE_MIN_GAP_MS) return false;
  // Both are read: garbageToTake also lowers what the last full collection left.
  const garbage = garbageToTake(heap);
  if (!garbage && (!heapStoodStill(rssMb) || now < stillHeldUntil)) return false;
  settleNudge(rssMb);
  if (!garbage && now < stillHeldUntil) return false;
  const verdict = judgeGcAsk(now, rssMb, 'rise');
  if (!verdict.ask) return false;
  askGc(now, gc, rssMb, heap, 'rise', verdict);
  stillAsk = !garbage;
  return true;
}

function askGc(now: number, gc: GcFn, rssMb: number, heapMb: number, via: 'tick' | 'rise', verdict: GcVerdict & { ask: true }): void {
  lastNudgeAt = now;
  troughMb = rssMb;
  nudgedFromMb = rssMb;
  nudgedVia = via;
  nudgedHeapMb = Math.round(heapMb);
  nudgedPredictedMs = verdict.predictedMs;
  nudgedEmergency = verdict.emergency;
  nudgedRefresh = verdict.refresh;
  nudgedHigh = verdict.high;
  // Timed on the monotonic clock the sleep ledger reads: it stops while the machine sleeps (Bun on
  // macOS and Linux), so a sleep inside the collection is never counted as its pause; where it does
  // not stop, the ledger sees no sleep either (lib/sleep-ledger.ts).
  const t0 = sleepLedgerMonoNow();
  // Timed for the blocking-call ledger too: a stall it made is named (runtime-calls.ts).
  const left = timeRuntimeCall('fullGC', gc);
  lastGcMs = Math.round(sleepLedgerMonoNow() - t0);
  // An emergency's pause (often paging under pressure) says nothing of a normal one.
  if (!verdict.emergency) noteGcPause(now, rssMb, lastGcMs);
  else noteEmergencyGcPause(lastGcMs);
  if (typeof left === 'number' && left > 0) liveAfterFullMb = left / MB;
  // The heap reading after a collection starts over from the next reading.
  heapReadingMb = null;
  heapReadingFromMb = Infinity;
  followGc(rssMb, lastGcMs ?? 0, via);
}

/**
 * Footprint readings right after an ask ends and GC_FOLLOW_AT_MS after it, logged as one
 * `memory gc after` line. The nudge line's afterMb is read at the next probe or tick, at no fixed
 * time, so it cannot say what the collection itself did: on the Mac (12-19/20) 3 of the 4 fast
 * climbs seen while the server ran (not at start) came right after an ask (02:51:08Z: 1,670 to
 * 2,130 MB within 2 s, the loop nearly idle; 03:31:20Z: 6 MB freed, then 723 MB more in 16 s),
 * while 47 of its 63 asks lowered the footprint. These readings tell the two apart.
 */
export const GC_FOLLOW_AT_MS = [1_000, 2_000, 5_000] as const;
let followRead: () => number = memoryReadingMb;
function followGc(beforeMb: number, gcMs: number, via: 'tick' | 'rise'): void {
  const read = followRead;
  const endMb = Math.round(read());
  const askedAt = lastNudgeAt;
  const wall0 = sleepLedgerNow();
  const mono0 = sleepLedgerMonoNow();
  const at: number[] = [];
  // One timer a reading, all armed now: none arms another (the leader switch's clock table).
  for (const ms of GC_FOLLOW_AT_MS) {
    const t = setTimeout(() => {
      at.push(Math.round(read()));
      if (at.length < GC_FOLLOW_AT_MS.length) return;
      // A sleep inside the follow-up (the monotonic clock stops in it) makes a climb read as seconds long.
      if ((sleepLedgerNow() - wall0) - (sleepLedgerMonoNow() - mono0) > 1_000) return;
      log.obs.info('memory gc after', {
        beforeMb: Math.round(beforeMb), endMb, ...Object.fromEntries(GC_FOLLOW_AT_MS.map((s, k) => [`at${s / 1000}sMb`, at[k]])),
        roseMb: Math.max(...at) - endMb, gcMs, ...(via === 'rise' ? { via } : {}),
        // Another ask within the follow-up (GC_NUDGE_MIN_GAP_MS is 5 s): later readings include it.
        ...(lastNudgeAt !== askedAt ? { askedAgainAfterMs: lastNudgeAt - askedAt } : {}),
      });
    }, ms);
    t.unref?.();
  }
}
/** Tests only: the reading the follow-up takes (default the process footprint). */
export function _setGcFollowReadForTesting(read: (() => number) | null): void {
  followRead = read ?? memoryReadingMb;
}

let nudgedVia: 'tick' | 'rise' = 'tick';
let nudgedHeapMb = 0;
let nudgedPredictedMs = 0;
let nudgedEmergency: GcEmergency | null = null;
let nudgedRefresh = false;
let nudgedHigh = false;
/** Log what the last ask gave back, read at the next reading after it. */
function settleNudge(rssMb: number): void {
  if (nudgedFromMb === null) return;
  // What it gave back is read at the lowest reading since it, not at a climb that came after.
  if (stillAsk && nudgedFromMb - Math.min(troughMb, rssMb) < GC_NUDGE_RISE_MB / 2) stillHeldUntil = lastNudgeAt + GC_NUDGE_EVERY_MS;
  stillAsk = false;
  log.obs.info('memory gc nudge', {
    beforeMb: nudgedFromMb, afterMb: rssMb, freedMb: nudgedFromMb - rssMb, ...(nudgedVia === 'rise' ? { via: 'rise' } : {}),
    ...(liveAfterFullMb > 0 ? { liveMb: Math.round(liveAfterFullMb) } : {}), ...(lastGcMs !== null ? { gcMs: lastGcMs } : {}),
    heapMb: nudgedHeapMb, predictedMs: nudgedPredictedMs, ...(nudgedEmergency ? { emergency: nudgedEmergency } : {}),
    ...(nudgedRefresh ? { refresh: true } : {}),
    ...(nudgedHigh ? { high: true } : {}),
  });
  nudgedFromMb = null;
  lastGcMs = null;
}

/** Tests only: forget every ask, reading and measurement. */
export function _resetGcNudgeForTesting(): void {
  lastNudgeAt = -Infinity;
  nudgedFromMb = null;
  liveAfterFullMb = 0;
  lastGcMs = null;
  troughMb = Infinity;
  heapReadingMb = null;
  heapReadingFromMb = Infinity;
  stillAsk = false;
  stillHeldUntil = -Infinity;
  nudgedVia = 'tick';
  nudgedHeapMb = 0;
  nudgedPredictedMs = 0;
  nudgedEmergency = null;
  nudgedRefresh = false;
  nudgedHigh = false;
  _resetGcNudgeGateForTesting();
}
