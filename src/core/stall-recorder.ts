/**
 * Stall flight recorder: makes the NEXT event-loop freeze name its culprit.
 *
 * The probe in event-loop-monitor.ts says THAT the loop was held and for how
 * long. On 2026-10-02 the production server went silent for 23 s and nothing in
 * the logs said why: no section was open, no request was slow before it, and a
 * profiler can only be attached after the fact. This module keeps the evidence
 * that the moment itself leaves behind, at a cost small enough to run always:
 *
 *  1. Hold context on every long probe-late line (`hold`): how much CPU the
 *     loop THREAD burned during the hold (user vs system), the process page
 *     faults (major = disk page-ins), context switches, GC time inside the
 *     hold, heap/RSS, load and free memory, and a verdict:
 *       cpu      Walnut code held the loop: synchronous work (see the profile),
 *                also when the machine was short of CPU at the same time (the
 *                flight record then says `loadStretched`). The rules are in
 *                holdVerdict (stall-recorder-hold.ts): a stall's worth of the
 *                thread's own CPU (250 ms) in the hold (`holdCpuMs`, between
 *                the CPU checkpoints around the deadline) with code in the kept
 *                profile, or up to the probe (`afterHoldCpuMs` is the part
 *                after the hold), or 60% of the window; never the backlog a
 *                pause (`afterWaitMs`, `afterHoldPauseMs` after the hold: 1 s
 *                or more the thread ran under 10% of and under 250 ms in), a
 *                wait in poll (`loopIdleMs`) or a stop left, twice the loop's
 *                normal rate (`baseCpuShare`) times that time, nor its largest
 *                turn (`baseTurnMs`) behind a checkpoint right after the deadline.
 *                Unsampled time never counts as code
 *       starved  the thread was runnable but the machine did not run it, and it
 *                had little of its own to run: it lost the CPU to preemption
 *                and never waited on its own (involuntary context switches, few
 *                or no voluntary ones). Measured 2026-10-02, 5 ms of CPU in an
 *                8.5 s hold at load 281
 *       gc       most of the hold was garbage collection
 *       paging   the thread waited on disk page-ins (swap)
 *       off-cpu  the thread barely ran and waited on its own: a blocking call
 *                (sync I/O, a lock) or a wait the fault counter does not see
 *  2. A rolling sampling CPU profile (node:inspector, in process), cut into
 *     windows; a window is kept only when a stall over the threshold fell
 *     inside it, so normal operation writes nothing. For a cpu or gc hold the
 *     kept profile names the code (the flight record carries `profileHold`:
 *     the share of the hold with code on top, and the top frames). V8 samples
 *     on a wall clock and samples a descheduled thread too, so for a starved or
 *     off-cpu hold the stack only says where the thread was parked, not what
 *     used the time (the summary script flags that case).
 *
 *  3. A slice of that profile for a short hold (stall-recorder-slice.ts): the
 *     samples inside a hold of 250 ms and up that kept no whole window, 50 ms
 *     either side, with the nodes on their stacks, as a small profile of its
 *     own (`slice-*.cpuprofile`), and a flight record under a name of its own
 *     (`event-loop short hold flight record`) with `holdId`, `gapMs`, the
 *     heaviest stacks and what the process counted in the gap. The probe cannot
 *     find these holds (it looks once a second), so the 100 ms checkpoint timer
 *     does: two of its runs 250 ms or more apart (stall-recorder-checkpoints.ts).
 *     A gap the machine slept through, or one the thread neither ran in nor was
 *     sampled in (a stopped process, one other processes kept off the CPU), is
 *     no hold and leaves nothing, unless the process took many page faults in
 *     it: that one keeps a record with no slice (stall-recorder-short.ts
 *     judgeGap). On macOS a gap that reads starved keeps one too, a few an
 *     hour: there its switches may be waits inside the kernel for a page.
 *     Slices have limits of their own (files, bytes, age, and a count and bytes
 *     per hour; past the hourly cap the holds are only counted, in one line).
 *
 * Rotation is make-before-break: the next window is a NEW titled profile
 * started before the old one ends, so V8's profiler stays alive across
 * windows. Stopping the last profile disposes it, and the next start then walks
 * the whole heap to log every compiled function: measured 2026-10-02 at 400 to
 * 2000 ms on a 430 MB heap (load 300), once per window, on the loop. With the
 * overlap a rotation costs about 1 ms; the walk happens once, at start.
 *
 * Never blocks the loop otherwise: per probe tick it reads three counters
 * (thread CPU, getrusage, the loop's idle time), and at each checkpoint two
 * (thread CPU, idle time: every 100 ms, and at the end of an iteration at most
 * once every 5 ms); rotation runs on a timer; files are written with
 * async fs and pruned by count, age and size. Measured by the 2026-10-07 gate
 * against no recorder, in loop thread CPU per second: an idle loop +1.7 to
 * 4.8 ms, a loop of 1 ms timers +3 to 10.6 ms, a loop reading a socket +7.7 to
 * 19.6 ms. Kill switches:
 * WALNUT_STALL_RECORDER=0 (everything), WALNUT_STALL_PROFILE=0 (profile only),
 * WALNUT_STALL_SLICES=0 (the slices of short holds only).
 * Summarize a kept profile with `node scripts/stall-profile-summary.mjs <file>`.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { LOG_DIR } from '../constants.js';
import { log } from '../logging/index.js';
import { setProbeObserver, type ProbeObserver, type ShortHoldMark, type StallReport } from './event-loop-monitor.js';
import { closedSectionsSince, describeOpenSections } from './event-loop-sections.js';
import { memoryPressureSnapshot } from './memory-pressure.js';
import { MACHINE_STALL_RECORD_MESSAGE, STALL_RECORD_MESSAGE, stallRecordMessageOf } from './stall-cause.js';
import {
  captureHold, gcWithin, holdVerdict, mb, pickHoldSpan, readLoad1, readLoopCpuUs, readLoopIdleMs, readTick,
  startGcRing, stopGcRing, type HoldContext, type ProfileHold, type TickSample,
} from './stall-recorder-hold.js';
import {
  CHECKPOINT_PERIOD_MS, cpuCheckpoint, cpuCheckpoints, lookForGapNow, startCpuCheckpoints, stopCpuCheckpoints, type CheckpointGap,
} from './stall-recorder-checkpoints.js';
import { refreshVmBaseline, resetSystemContext, sampleMemContext } from './stall-recorder-system.js';
import { pruneStallDir, writeWhole } from './stall-recorder-retention.js';
import { connectInspectorDriver, stallViews, type CpuProfile, type ProfilerDriver } from './stall-recorder-profiler.js';
import { indexProfile, indexSamples, SLICE_WINDOW_MAX_NODES, type ProfileIndex, type SampleIndex } from './stall-recorder-slice.js';
import { peekNotHeld, pruneSlices, resetShortHolds, sliceCapFull, sliceOne, sliceStats, takeNotHeld, tellCapped, type HoldWindow, type ShortHold } from './stall-recorder-short.js';
import { BURST_ALWAYS_MB, onMemoryBurst, processMemoryMb } from './observability/memory-ledger.js';
import { BURST_KEEP_EVERY_MS, BURST_PROFILE_MIN_MB, profileTopFrames } from './stall-recorder-burst.js';
import { takeTopSample, wantsTopSample, type TopPending } from './stall-recorder-top.js';

export type { CpuProfile, ProfilerDriver } from './stall-recorder-profiler.js';
export { holdVerdict, profileHoldShare, type HoldContext, type HoldVerdict, type ProfileHold } from './stall-recorder-hold.js';

/** Long probe-late lines (>= this) carry the `hold` context. */
const HOLD_CONTEXT_MIN_MS = 1_000;
/** A hold whose catch-up ran this much CPU also gets the profile's view of that
 *  part (`profileAfter`): the code a stop's backlog or a block behind the
 *  recorder's checkpoint ran, which the hold's own view does not cover. */
const AFTER_PROFILE_MIN_MS = 250;
/** Across a gap the wall clock ran this much further than the monotonic one: the machine slept
 *  (lib/sleep-ledger.ts reads sleep the same way), and nothing held the loop. */
const SLEPT_SKEW_MS = 1_000;
/** Short holds kept per window (a record, or a count past the hourly cap). A window with more is one problem, and a long stall's whole window. */
const SHORT_HOLDS_PER_WINDOW = 60;
/** Gaps filed per window, holds or not: a minute's window has room for no more (one every 250 ms). */
const SHORT_GAPS_PER_WINDOW = 240;
/** The last holds noted, for the stall lines that name them by id. */
const RECENT_HOLDS = 64;

export interface StallRecorderOptions {
  /** Keep a CPU profile for stalls >= this (ms). */
  profileMinMs?: number;
  /** Also keep one when the shorter stalls of the last clusterSpanMs add up to this (ms). */
  clusterMinMs?: number;
  /** The span those shorter stalls are added over (ms). */
  clusterSpanMs?: number;
  /** Sampling interval of the CPU profile (microseconds). */
  intervalUs?: number;
  /** Profile rotation window (ms). */
  windowMs?: number;
  /** Rotate this long after a kept stall ends, so the file lands promptly (ms). */
  postStallMs?: number;
  /** Where kept profiles go. */
  dir?: string;
  /** Retention: newest N files, max age, max total bytes. */
  maxFiles?: number;
  maxAgeMs?: number;
  maxBytes?: number;
  /** At most this many profiles written per hour (a sustained overload must not turn into a write storm). */
  maxPerHour?: number;
  /** Turn the profiler off but keep the hold context. */
  profile?: boolean;
  /** Keep a slice of the profile for a short hold (off: only long stalls keep anything). */
  slices?: boolean;
  /** Slice retention, apart from the whole windows': newest N files, max age, max total bytes. */
  sliceMaxFiles?: number;
  sliceMaxAgeMs?: number;
  sliceMaxBytes?: number;
  /** At most this many short hold records (with a slice or without), and this many bytes of slices, per hour; a hold past either is only counted, but for one of LONG_HOLD_MS (longHoldsMaxPerHour). */
  sliceMaxPerHour?: number;
  sliceMaxBytesPerHour?: number;
  /** Records an hour past sliceMaxPerHour, for the holds of LONG_HOLD_MS and more alone (stall-recorder-short.ts). */
  longHoldsMaxPerHour?: number;
  /** A slice larger than this is not written (its flight record still carries the stacks). */
  sliceMaxFileBytes?: number;
  /**
   * A gap that reads starved keeps a record with no slice on macOS, where its switches may be waits
   * inside the kernel (stall-recorder-short.ts): at most this many an hour, apart from sliceMaxPerHour.
   */
  starvedRecordsMaxPerHour?: number;
  /** The system whose rules judge a gap (tests name one; else this process's). */
  platform?: NodeJS.Platform;
  /** Tests: false starts no checkpoint timer, so the only runs of it are the ones a test makes by hand. */
  checkpointTimer?: boolean;
  /** Start even where the defaults say off (tests). */
  force?: boolean;
  /** Sample machine paging counters and this process's compressed bytes around a stall. */
  systemContext?: boolean;
  /** Tests: a stand-in for the inspector-backed profiler. */
  profiler?: ProfilerDriver;
}


interface WindowRec {
  title: string;
  startMono: number;
  /** startMono in microseconds, measured around the profile's begin (for clock calibration). */
  startMonoUs: number;
  stalls: StallReport[];
  /** The gaps the checkpoint timer noted in this window: each is judged, and cut from its profile, once the window has ended. */
  short: ShortHold[];
  /** How many of them were holds (against SHORT_HOLDS_PER_WINDOW). */
  kept: number;
  /** A memory burst fell in this window: it is kept as a burst profile (stall-recorder-burst.ts). */
  burst?: BurstInfo;
}

interface BurstInfo { at: number; rssMb: number; riseMb: number }

interface HeldProfile {
  profile: CpuProfile;
  win: WindowRec;
  endMono: number;
  /** A pass over the window's gaps is under way (cutShortHolds): one at a time. */
  cutting?: boolean;
  /** Set by keep() once it knows: the file the window was kept whole in, or null (rate limited, the write failed). */
  whole?: { file: string | null };
}


// ── Recorder state ──────────────────────────────────────────────────────────
let running = false;
/** Counts the recorder's starts: work begun in an earlier run (a pass over a window's gaps) stops with it. */
let runSeq = 0;
let opts: Required<StallRecorderOptions>;
let lastTick: TickSample | null = null;
/** performance.now() minus monotonic ms, so GC entries map onto probe times. */
let perfToMonoMs = 0;
let driver: ProfilerDriver | null = null;
let current: WindowRec | null = null;
let previous: HeldProfile | null = null;
/** The window a rotation is ending: the next one is open, this one's profile is not back yet. */
let ending: WindowRec | null = null;
let rotateTimer: ReturnType<typeof setTimeout> | null = null;
let rotating = false;
let windowSeq = 0;
let writesThisHour: number[] = [];
const stats = { rotations: 0, rotateMsMax: 0, rotateMsSum: 0, firstStartMs: 0, kept: 0, skippedRate: 0, errors: 0 };
let holdSeq = 0;
/** The holds noted lately, for the stall lines of their span (observer.shortHolds); null `hold`: noted but filed in no window. */
let recentHolds: Array<{ id: string; toMono: number; gapMs: number; hold: ShortHold | null }> = [];
let statsTimer: ReturnType<typeof setInterval> | null = null;

const monoMs = (): number => Number(process.hrtime.bigint()) / 1e6;

function envFlag(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === '' ? undefined : v;
}

function envNum(name: string, fallback: number): number {
  const v = Number(envFlag(name));
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/** Defaults: on everywhere except the test runner (opt in with WALNUT_STALL_RECORDER=1). */
export function stallRecorderEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.WALNUT_STALL_RECORDER === '0') return false;
  if (env.WALNUT_STALL_RECORDER === '1') return true;
  return !env.VITEST;
}

/**
 * The slices of short holds: on wherever the recorder is, except in the test runner, where a test
 * asks for them (`slices: true`, or WALNUT_STALL_SLICES=1): a test process is held often enough by
 * its own setup that every recorder test would otherwise write slices of it.
 */
export function stallSlicesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.WALNUT_STALL_SLICES === '0') return false;
  if (env.WALNUT_STALL_SLICES === '1') return true;
  return !env.VITEST;
}

const observer: ProbeObserver = {
  tick(monoNow: number): void {
    lastTick = readTick(monoNow);
  },
  hold(lateByMs: number, monoNow: number): Record<string, unknown> | undefined {
    if (lateByMs < HOLD_CONTEXT_MIN_MS) return undefined;
    try {
      if (!lastTick) return undefined;
      const span = pickHoldSpan(lastTick, cpuCheckpoints(), monoNow - lateByMs, monoNow);
      return captureHold(lastTick, lateByMs, monoNow, perfToMonoMs, span) as unknown as Record<string, unknown>;
    } catch {
      return undefined;
    }
  },
  reported(report: StallReport): void {
    const keepNow = report.lateByMs >= opts.profileMinMs ? [report] : clusterToKeep(report);
    if (keepNow.length === 0) return;
    if (opts.systemContext) memContexts.set(report, sampleMemContext().catch(() => null));
    // Who had the CPU: asked now, as the hold ends, while those processes still run.
    for (const r of keepNow) if (!topSamples.has(r)) startTopSample(r, r.hold);
    onStalls(keepNow);
  },
  shortHolds(sinceMono: number): ShortHoldMark[] {
    // A hold that has just ended may not be noted yet: its timer and the caller's came due inside it.
    lookForGapNow();
    // By its middle: a hold noted inside the caller's last look ended a moment after the time that
    // look is known by, and it was on that look's line already.
    return recentHolds.filter((h) => h.toMono - h.gapMs / 2 >= sinceMono).map(({ id, gapMs, hold }) => {
      if (!hold) return { id, gapMs, unfiled: true as const };
      if (hold.pastCap) return { id, gapMs, cap: 'past' as const };
      // Not cut yet: the cap as it is now, for a hold of its length.
      if (!hold.done && running && opts.slices && sliceCapFull(opts, hold.gapMs)) return { id, gapMs, cap: 'full' as const };
      return { id, gapMs };
    });
  },
};

/**
 * Shorter stalls close together hold every request as one long stall does
 * (2026-11-18 19:14: holds of 279, 576, 348 and 632 ms in 15 s, every request
 * about 1.5 s slow, none of them long enough for a profile). Each one under
 * profileMinMs waits here; once those of the last clusterSpanMs add up to
 * clusterMinMs, all of them are kept together (one profile window holds them).
 */
let clusterPending: StallReport[] = [];

function clusterToKeep(report: StallReport): StallReport[] {
  clusterPending = clusterPending.filter((r) => report.holdEndMono - r.holdEndMono <= opts.clusterSpanMs);
  clusterPending.push(report);
  const sum = clusterPending.reduce((n, r) => n + r.lateByMs, 0);
  if (sum < opts.clusterMinMs) return [];
  const keep = clusterPending;
  clusterPending = [];
  return keep;
}

const memContexts = new WeakMap<StallReport, Promise<Record<string, unknown> | null>>();
/** The top processes by CPU for a starved (or overloaded) stall: stall-recorder-top.ts. */
const topSamples = new WeakMap<StallReport, TopPending>();

/** The records still waiting on a shared sample: it follows as ONE line naming all of them. */
const lateFor = new WeakMap<TopPending, string[]>();

function startTopSample(r: StallReport, hold: Record<string, unknown> | undefined): TopPending | undefined {
  try {
    // Machine context, like the paging counters: off where the recorder reads none (tests feeding holds).
    if (!opts.systemContext || !wantsTopSample(hold as Parameters<typeof wantsTopSample>[0])) return undefined;
    const top = takeTopSample();
    topSamples.set(r, top);
    return top;
  } catch {
    return undefined;
  }
}

// ── Profiler ────────────────────────────────────────────────────────────────

/** Begin a new titled window. While another window runs this is cheap (no heap walk). */
async function beginWindow(): Promise<WindowRec | null> {
  if (!driver) return null;
  windowSeq += 1;
  const title = `walnut-stall-recorder-${process.pid}-${windowSeq}`;
  const before = monoMs();
  await driver.begin(title);
  const after = monoMs();
  return { title, startMono: before, startMonoUs: ((before + after) / 2) * 1000, stalls: [], short: [], kept: 0 };
}

function scheduleRotate(delayMs: number): void {
  if (!running || !driver) return;
  if (rotateTimer) clearTimeout(rotateTimer);
  rotateTimer = setTimeout(() => { rotateTimer = null; void rotate(); }, delayMs);
  rotateTimer.unref?.();
}

async function rotate(): Promise<void> {
  if (!driver || !current || rotating) { scheduleRotate(opts.windowMs); return; }
  rotating = true;
  const win = current;
  const t0 = monoMs();
  try {
    // Make before break: the next window starts BEFORE this one ends, so the
    // profiler is never idle and never re-walks the heap on the next begin.
    const next = await beginWindow();
    if (next) { current = next; ending = win; }
    // The old window ends where its end() began; that instant is the edge.
    const endMono = monoMs();
    const profile = await driver.end(win.title);
    const ms = monoMs() - t0;
    stats.rotations += 1;
    stats.rotateMsSum += ms;
    if (ms > stats.rotateMsMax) stats.rotateMsMax = ms;
    const held: HeldProfile = { profile, win, endMono };
    ending = null;
    if (win.stalls.length > 0) {
      previous = null;
      void keep(held);
    } else if (win.burst) {
      previous = null;
      void keepBurst(held, win.burst);
      void cutShortHolds(held);
    } else {
      // Kept one window back: a stall whose probe fires just after this
      // rotation (both timers expire at the end of the same hold) claims it.
      previous = held;
      void cutShortHolds(held);
    }
    if (opts.systemContext) refreshVmBaseline();
  } catch (err) {
    stats.errors += 1;
    log.web.warn('stall recorder: rotation failed, its window has no profile', { error: err instanceof Error ? err.message : String(err) });
  } finally {
    rotating = false;
    ending = null;
    scheduleRotate(opts.windowMs);
  }
}

/**
 * File stalls (one long one, or a cluster of shorter ones, oldest first) into
 * the profile windows that hold them. A stall whose window has already gone
 * (rotated and dropped) still gets its flight record line, with no profile.
 */
function onStalls(reports: StallReport[]): void {
  if (!driver) {
    // Profiling off: still leave one flight record line with the final GC numbers.
    setTimeout(() => { void emitRecord(reports, null); }, 100).unref?.();
    return;
  }
  // The hold covered the probe's due time and a rotation cannot run inside a
  // hold, so a window that ended after the due time ended after the hold too:
  // the hold is wholly in that (previous) window. Otherwise it is in the current one.
  // Every stall is filed before the previous window is kept: keep() writes its
  // stall list at once, so a cluster split over two windows keeps both whole.
  const toPrevious: StallReport[] = [];
  const toCurrent: StallReport[] = [];
  const unfiled: StallReport[] = [];
  for (const r of reports) {
    if (previous && previous.endMono > r.dueMono) toPrevious.push(r);
    else if (current && current.startMono <= r.dueMono) toCurrent.push(r);
    else unfiled.push(r);
  }
  if (toPrevious.length > 0 && previous) {
    const held = previous;
    previous = null;
    held.win.stalls.push(...toPrevious);
    void keep(held);
  }
  if (toCurrent.length > 0 && current) {
    current.stalls.push(...toCurrent);
    scheduleRotate(opts.postStallMs);
  }
  if (unfiled.length > 0) setTimeout(() => { void emitRecord(unfiled, null, 'window-gone'); }, 100).unref?.();
}

let lastBurstKeepAt = -Infinity;
let lastBurstKeepRssMb = 0;
let stopBurstHook: (() => void) | null = null;

/**
 * A memory burst keeps the window it fell in and the one before it (the rise built up over
 * both), at most one burst every BURST_KEEP_EVERY_MS. True when it was taken.
 */
export function keepProfileForBurst(info: { rssMb: number; riseMb: number }, now = Date.now()): boolean {
  if (!running || info.rssMb < BURST_PROFILE_MIN_MB) return false;
  if (!driver) return burstNotKept(info, 'no-profiler');
  // Inside the interval only a climb well past the last kept one: 2026-11-24 the boot's own rise
  // to 1.8 GB took the one keep, and the climb to 8.4 GB two minutes later kept nothing.
  if (now - lastBurstKeepAt < BURST_KEEP_EVERY_MS && info.rssMb < lastBurstKeepRssMb * 1.5 && !alwaysKept(info)) {
    return burstNotKept(info, 'kept-one-lately', { sinceMs: now - lastBurstKeepAt, keptRssMb: lastBurstKeepRssMb });
  }
  lastBurstKeepAt = now;
  lastBurstKeepRssMb = info.rssMb;
  const burst = { at: now, ...info };
  if (previous) { const held = previous; previous = null; void keepBurst(held, burst); }
  // A rotation under way has the climb in the window it is ending, not in the one just begun.
  if (ending) ending.burst = burst;
  if (current) { current.burst = burst; scheduleRotate(opts.postStallMs); }
  return true;
}

const alwaysKept = (b: { rssMb: number }): boolean => b.rssMb >= BURST_ALWAYS_MB;

/** Says why a burst has no profile: a burst line with none after it otherwise reads as a lost one. */
function burstNotKept(info: { rssMb: number; riseMb: number }, reason: string, more: Record<string, unknown> = {}): false {
  log.obs.info('memory burst profile not kept', { ...info, reason, ...more });
  return false;
}

/** The line that names a burst's profile and the functions it spent its time in: a detail of the
 * `memory burst` warn line (memory-ledger.ts), so info. */
function tellBurst(burst: BurstInfo, file: string, top: ReturnType<typeof profileTopFrames>): void {
  log.obs.info('memory burst profile', { ...burst, file, samples: top.samples, self: top.self, total: top.total });
}

/** Write one burst window, and log the functions it spent its time in. */
async function keepBurst(held: HeldProfile, burst: BurstInfo): Promise<void> {
  const now = Date.now();
  writesThisHour = writesThisHour.filter((t) => now - t < 3_600_000);
  // A climb that always keeps its profile neither waits for the hourly cap nor uses it up.
  if (!alwaysKept(burst)) {
    if (writesThisHour.length >= opts.maxPerHour) { stats.skippedRate += 1; burstNotKept(burst, 'hourly-cap'); return; }
    writesThisHour.push(now);
  }
  const base = `stall-burst-${stamp(new Date(burst.at))}-${burst.rssMb}mb-${process.pid}-${held.win.title.split('-').pop()}`;
  const file = path.join(opts.dir, `${base}.cpuprofile`);
  try {
    const top = profileTopFrames(held.profile);
    await fsp.mkdir(opts.dir, { recursive: true });
    await writeWhole(file, JSON.stringify(held.profile));
    await writeWhole(path.join(opts.dir, `${base}.json`), JSON.stringify({ version: 1, pid: process.pid, burst, window: { startMono: held.win.startMono, endMono: held.endMono }, top }, null, 2));
    stats.kept += 1;
    tellBurst(burst, file, top);
    await prune();
  } catch (err) {
    stats.errors += 1;
    log.web.warn('stall recorder: could not write a burst profile', { error: err instanceof Error ? err.message : String(err) });
  }
}

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

async function keep(held: HeldProfile): Promise<void> {
  const now = Date.now();
  writesThisHour = writesThisHour.filter((t) => now - t < 3_600_000);
  if (writesThisHour.length >= opts.maxPerHour) {
    stats.skippedRate += 1;
    void emitRecord(held.win.stalls, null, 'rate-limited');
    if (held.win.burst) void keepBurst(held, held.win.burst);
    held.whole = { file: null };
    void cutShortHolds(held);
    return;
  }
  writesThisHour.push(now);
  const worst = Math.max(...held.win.stalls.map((s) => s.lateByMs));
  const base = `stall-${stamp(new Date(held.win.stalls[0].wallNow))}-${worst}ms-${process.pid}`;
  const file = path.join(opts.dir, `${base}.cpuprofile`);
  const offsetUs = held.profile.startTime - held.win.startMonoUs;
  const seen = new Map<StallReport, ProfileHold | null>();
  const after = new Map<StallReport, ProfileHold | null>();
  for (const s of held.win.stalls) {
    const v = stallViews(held.profile, offsetUs, s, opts.intervalUs, AFTER_PROFILE_MIN_MS);
    seen.set(s, v.hold);
    if (v.after) after.set(s, v.after);
  }
  const meta = {
    version: 1,
    pid: process.pid,
    node: process.version,
    intervalUs: opts.intervalUs,
    window: { startMono: held.win.startMono, endMono: held.endMono },
    // profile time (us) = monotonic ms * 1000 + offsetUs
    offsetUs,
    stalls: held.win.stalls.map((s) => ({
      lateByMs: s.lateByMs,
      at: new Date(s.wallNow).toISOString(),
      holdStartMono: s.holdStartMono,
      holdEndMono: s.holdEndMono,
      suspectSection: s.suspectSection,
      hold: finalHold(s, seen.get(s) ?? null),
      profileHold: seen.get(s) ?? null,
      ...(after.get(s) ? { profileAfter: after.get(s) } : {}),
    })),
  };
  try {
    await fsp.mkdir(opts.dir, { recursive: true });
    // Profile first, meta last, each renamed into place: a reader (or the
    // pruner) that sees the .json can trust the .cpuprofile beside it is whole.
    await writeWhole(file, JSON.stringify(held.profile));
    await writeWhole(path.join(opts.dir, `${base}.json`), JSON.stringify(meta, null, 2));
    stats.kept += 1;
    // A stall claimed the burst's window: one file for both, and each has its line.
    if (held.win.burst) tellBurst(held.win.burst, file, profileTopFrames(held.profile));
    await emitRecord(held.win.stalls, file, undefined, seen, after);
    await prune();
    // The window's other short holds: no slice (the whole window is on disk), a record that names it.
    held.whole = { file };
    void cutShortHolds(held);
  } catch (err) {
    stats.errors += 1;
    log.web.warn('stall recorder: could not write profile', { error: err instanceof Error ? err.message : String(err) });
    held.whole = { file: null };
    void cutShortHolds(held);
  }
}

// ── Short holds ─────────────────────────────────────────────────────────────

/**
 * Two runs of the checkpoint timer far apart (stall-recorder-checkpoints.ts): the loop ran
 * nothing in between. Filed into the profile window that holds it, as onStalls files a stall.
 */
function noteShortHold(gap: CheckpointGap): void {
  if (!running || !opts.slices || !driver) return;
  const gapMs = gap.toMono - gap.fromMono;
  // Asleep, not held: the wall clock ran on while the monotonic one stood still.
  if ((gap.toWall - gap.fromWall) - gapMs > SLEPT_SKEW_MS) { sliceStats.slept += 1; return; }
  holdSeq += 1;
  const hold: ShortHold = {
    id: `${process.pid}-${holdSeq}`, fromMono: gap.fromMono, toMono: gap.toMono, gapMs, cpuMs: gap.cpuMs, startedAt: gap.fromWall,
    suspectSection: describeOpenSections().section, closedSections: closedSectionsSince(gap.fromWall),
    counts: gap.counts ?? null, load1: readLoad1(),
  };
  sliceStats.noted += 1;
  const recent = { id: hold.id, toMono: hold.toMono, gapMs: Math.round(gapMs), hold: null as ShortHold | null };
  recentHolds.push(recent);
  if (recentHolds.length > RECENT_HOLDS) recentHolds = recentHolds.slice(-RECENT_HOLDS);
  // The hold covered the timer's due time, and no rotation runs inside a hold: a window that
  // ended after the due time holds all of it, else the open one, else the one a rotation is ending.
  const due = gap.fromMono + CHECKPOINT_PERIOD_MS;
  const held = previous && previous.endMono > due ? previous : null;
  const win = held ? held.win : current && current.startMono <= due ? current : ending && ending.startMono <= due ? ending : null;
  // Whether it was a hold is judged when it is cut (the profile says), so the limit of holds a
  // window keeps is counted there: a gap that turns out to be none takes no hold's place.
  if (!win || win.short.length >= SHORT_GAPS_PER_WINDOW) { sliceStats.unfiled += 1; return; }
  win.short.push(hold);
  recent.hold = hold;
  // A window that has ended is cut from now; an open one once its rotation has its profile.
  if (held) void cutShortHolds(held);
}

/**
 * Judge and cut the window's gaps not yet cut, each in a turn of the loop of its own. One pass at
 * a time for a window: a gap filed while a pass runs is taken by that pass, so none is cut twice.
 * A pass ends with the run of the recorder it began in: after a stop and a start its window is gone.
 *
 * A window a stall has claimed is left to keep(), which comes back here once it knows whether the
 * window is on disk (`held.whole`). The probe speaks after the timer, so a pass may already wait
 * its turn when the claim comes: it stops there. In a window kept whole, a hold inside one of its
 * kept stalls is that stall's (nothing more is written), and the others get a record that names
 * the whole file and no slice.
 */
async function cutShortHolds(held: HeldProfile): Promise<void> {
  const claimed = (): boolean => held.win.stalls.length > 0 && held.whole === undefined;
  if (held.cutting || claimed()) return;
  held.cutting = true;
  const run = runSeq;
  try {
    // A window too large to index in one turn is not cut: its holds keep a record that says so.
    const unindexed = held.profile.nodes.length > SLICE_WINDOW_MAX_NODES ? 'window-too-large' : null;
    let samples: SampleIndex | null | undefined;
    let ix: ProfileIndex | null | undefined;
    const win: HoldWindow = {
      offsetUs: held.profile.startTime - held.win.startMonoUs,
      samples: () => (samples === undefined ? (samples = indexSamples(held.profile)) : samples),
      // The whole index holds the samples' too: whichever is asked first, the nodes are read once for it.
      index: () => {
        if (unindexed) return null;
        if (ix === undefined) { ix = indexProfile(held.profile, samples); if (samples === undefined) samples = ix; }
        return ix;
      },
      unindexed,
      wholeFile: null,
    };
    // The list as it is at each step: a gap filed meanwhile is at its end.
    for (let i = 0; i < held.win.short.length; i++) {
      const h = held.win.short[i];
      if (h.done) continue;
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      if (!running || run !== runSeq || claimed()) return;
      h.done = true;
      win.wholeFile = held.whole?.file ?? null;
      if (win.wholeFile && held.win.stalls.some((s) => s.holdStartMono < h.toMono && s.holdEndMono > h.fromMono)) continue;
      try {
        if (await sliceOne(opts, h, win, held.win.kept >= SHORT_HOLDS_PER_WINDOW)) held.win.kept += 1;
      } catch (err) {
        stats.errors += 1;
        log.web.debug('stall recorder: a slice failed', { error: err instanceof Error ? err.message : String(err) });
      }
    }
  } finally {
    held.cutting = false;
  }
}


/**
 * The hold context with the final GC numbers (GC entries for collections inside
 * the hold arrive after it ends) and the final verdict, which also weighs what
 * the kept profile saw on the thread.
 */
function finalHold(s: StallReport, seen: ProfileHold | null): Record<string, unknown> | undefined {
  if (!s.hold) return undefined;
  const gc = gcWithin(s.holdStartMono + perfToMonoMs, s.holdEndMono + perfToMonoMs);
  const h: HoldContext = { ...(s.hold as unknown as HoldContext), gcMs: gc.ms, gcCount: gc.count, gcMaxMs: gc.maxMs, gcMajor: gc.major, gcMajorMs: gc.majorMs };
  h.verdict = holdVerdict({ lateByMs: s.lateByMs, ...h, codeShare: seen?.codeShare, profileSamples: seen?.samples, syncCallShare: seen?.syncCallShare, profileCoverage: seen?.coverage });
  if (h.verdict === 'cpu' && h.mainCpuMs / h.windowMs < 0.6) h.loadStretched = true;
  return h as unknown as Record<string, unknown>;
}

async function emitRecord(
  stalls: StallReport[], file: string | null, reason?: string, seen?: Map<StallReport, ProfileHold | null>,
  after?: Map<StallReport, ProfileHold | null>,
): Promise<void> {
  for (const s of stalls) {
    const mem = await Promise.race([
      memContexts.get(s) ?? Promise.resolve(null),
      new Promise<null>((r) => { setTimeout(() => r(null), 10_000).unref?.(); }),
    ]);
    const profileHold = seen?.get(s) ?? null;
    const profileAfter = after?.get(s) ?? null;
    const hold = finalHold(s, profileHold);
    const holdStart = new Date(s.wallNow - (s.holdEndMono - s.holdStartMono)).toISOString();
    // The final verdict can be starved where the hold's first read was not: ask then.
    const top = topSamples.get(s) ?? startTopSample(s, hold);
    const topCpu = top?.done ? top.value : null;
    const record = {
      lateByMs: s.lateByMs,
      holdStart,
      suspectSection: s.suspectSection,
      // The ids its stall lines name it by: a hold inside a stall kept whole has no record but this one.
      ...(s.holdIds?.length ? { holdIds: s.holdIds } : {}),
      ...(hold ? { hold } : {}),
      ...(profileHold ? { profileHold } : {}),
      ...(profileAfter ? { profileAfter } : {}),
      ...(mem ?? {}),
      memoryPressure: memoryPressureSnapshot(),
      profile: file,
      ...(reason ? { reason } : {}),
      ...(topCpu ? { topCpu } : {}),
    };
    // The machine's stalls under a name of their own, left to the stall alarms (stall-cause.ts). Both
    // calls name their constant, so tests/core/health-monitor/log-line-owners.test.ts sees each line.
    if (stallRecordMessageOf(hold) === MACHINE_STALL_RECORD_MESSAGE) log.web.warn(MACHINE_STALL_RECORD_MESSAGE, record);
    else log.web.warn(STALL_RECORD_MESSAGE, record);
    // Not back yet: the record is never held for it; the sample follows as its own line.
    if (top && !top.done) followTopSample(top, holdStart);
  }
}

/** A sample not back when its records were written: one line, once it is, for all of them. */
function followTopSample(top: TopPending, holdStart: string): void {
  const waiting = lateFor.get(top);
  if (waiting) { waiting.push(holdStart); return; }
  const holdStarts = [holdStart];
  lateFor.set(top, holdStarts);
  void top.promise.then((v) => {
    if (v) log.web.warn('event-loop stall top processes', { holdStarts, topCpu: v });
  }).catch(() => undefined);
}

function prune(): Promise<void> {
  return pruneStallDir(opts.dir, { maxFiles: opts.maxFiles, maxAgeMs: opts.maxAgeMs, maxBytes: opts.maxBytes });
}

async function connectProfiler(): Promise<ProfilerDriver | null> {
  try {
    const d = await connectInspectorDriver(opts.intervalUs);
    if (!d) log.web.info('stall recorder: V8 console profiles unavailable, keeping hold context only');
    return d;
  } catch (err) {
    log.web.info('stall recorder: CPU profile unavailable, keeping hold context only', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Start the recorder (idempotent). Returns false when disabled. */
export async function startStallRecorder(options: StallRecorderOptions = {}): Promise<boolean> {
  if (running) return true;
  if (!options.force && !stallRecorderEnabled()) return false;
  const injected = options.profiler;
  opts = {
    profiler: undefined as unknown as ProfilerDriver,
    force: options.force ?? false,
    systemContext: options.systemContext ?? true,
    // 1 s: a hold of 1 to 2 s holds every request too, and left nothing that
    // named code at 2 s (2026-11-18: 10 holds of 1 to 1.7 s on the Mac, none kept).
    profileMinMs: options.profileMinMs ?? envNum('WALNUT_STALL_PROFILE_MIN_MS', 1_000),
    clusterMinMs: options.clusterMinMs ?? envNum('WALNUT_STALL_PROFILE_CLUSTER_MS', 1_500),
    clusterSpanMs: options.clusterSpanMs ?? 30_000,
    // 20 ms: a 2 s hold still gets ~100 samples, and the always-on cost of the
    // running profile drops by ~40% against 10 ms (measured 2026-10-02, process
    // CPU per idle 20 s: 1.9 ms off, 18.6 ms at 10 ms, 11.3 ms at 20 ms).
    intervalUs: options.intervalUs ?? envNum('WALNUT_STALL_PROFILE_INTERVAL_US', 20_000),
    windowMs: options.windowMs ?? envNum('WALNUT_STALL_PROFILE_WINDOW_MS', 60_000),
    postStallMs: options.postStallMs ?? 2_000,
    dir: options.dir ?? path.join(LOG_DIR, 'stall-profiles'),
    maxFiles: options.maxFiles ?? 40,
    maxAgeMs: options.maxAgeMs ?? 3 * 86_400_000,
    maxBytes: options.maxBytes ?? 256 * 1048576,
    maxPerHour: options.maxPerHour ?? 20,
    profile: options.profile ?? envFlag('WALNUT_STALL_PROFILE') !== '0',
    slices: options.slices ?? stallSlicesEnabled(),
    // 2026-12-15, the Mac: 13 short holds in the busiest hour, their slices 4 to 60 KB (median 13).
    // 200 files are three days at nine an hour over eight hours; 16 MB holds 200 of the largest.
    sliceMaxFiles: options.sliceMaxFiles ?? 200,
    sliceMaxAgeMs: options.sliceMaxAgeMs ?? 3 * 86_400_000,
    sliceMaxBytes: options.sliceMaxBytes ?? 16 * 1048576,
    sliceMaxPerHour: options.sliceMaxPerHour ?? 30,
    sliceMaxBytesPerHour: options.sliceMaxBytesPerHour ?? 2 * 1048576,
    longHoldsMaxPerHour: options.longHoldsMaxPerHour ?? 20,
    sliceMaxFileBytes: options.sliceMaxFileBytes ?? 256 * 1024,
    starvedRecordsMaxPerHour: options.starvedRecordsMaxPerHour ?? 10,
    platform: options.platform ?? process.platform,
    checkpointTimer: options.checkpointTimer ?? true,
  };
  running = true;
  runSeq += 1;
  stopBurstHook ??= onMemoryBurst((b) => { keepProfileForBurst(b); });
  // A crash's leftovers (and anything past retention) go at start, not only
  // after the next kept stall.
  void prune().catch(() => { /* best effort */ });
  void pruneSlices(opts).catch(() => { /* best effort */ });
  perfToMonoMs = performance.now() - monoMs();
  lastTick = readTick(monoMs());
  startCpuCheckpoints(noteShortHold, { timer: opts.checkpointTimer });
  startGcRing();
  setProbeObserver(observer);
  if (opts.systemContext) refreshVmBaseline();
  if (opts.profile) {
    driver = injected ?? await connectProfiler();
    if (driver) {
      // The first begin is the one that walks the heap (measured once, logged
      // below); it runs at boot, when the heap is smallest.
      const t0 = monoMs();
      try {
        current = await beginWindow();
        stats.firstStartMs = Math.round(monoMs() - t0);
        scheduleRotate(opts.windowMs);
      } catch (err) {
        log.web.info('stall recorder: could not start the CPU profile, keeping hold context only', { error: err instanceof Error ? err.message : String(err) });
        const d = driver;
        driver = null;
        current = null;
        try { await d.close(); } catch { /* gone */ }
      }
    }
  }
  statsTimer = setInterval(logStats, envNum('WALNUT_STALL_STATS_MS', 3_600_000));
  statsTimer.unref?.();
  log.web.info('stall recorder started', {
    profile: driver !== null, firstStartMs: stats.firstStartMs, intervalUs: opts.intervalUs, windowMs: opts.windowMs,
    profileMinMs: opts.profileMinMs, slices: driver !== null && opts.slices, dir: opts.dir, ...memoryFields(),
  });
  return true;
}

/**
 * The stats line: every hour, and once more at the recorder's stop (a server that is restarted
 * before its first hour is over would write none, and its numbers would go with it). The counts
 * are since the recorder's start; the largest times, and `shortGapsNotHeld` (the gaps judged no
 * hold, per kind: how many, their longest and the largest counts among them), are since the line
 * before.
 */
function logStats(): void {
  if (stats.rotations === 0) return;
  const notHeld = takeNotHeld();
  log.web.info('stall recorder stats', {
    rotations: stats.rotations,
    rotateMsAvg: Math.round((stats.rotateMsSum / stats.rotations) * 10) / 10,
    rotateMsMax: Math.round(stats.rotateMsMax * 10) / 10,
    kept: stats.kept, skippedRate: stats.skippedRate, errors: stats.errors,
    ...(sliceStats.noted > 0 ? {
      shortHolds: sliceStats.noted, sliceRecords: sliceStats.records, slices: sliceStats.written, slicesCapped: sliceStats.capped,
      shortHoldsSlept: sliceStats.slept, shortHoldsStarved: sliceStats.starved, shortHoldsStarvedRecords: sliceStats.starvedRecords,
      shortHoldsUnseen: sliceStats.unseen, shortHoldsUnfiled: sliceStats.unfiled,
      sliceCutMsAvg: sliceStats.cuts ? Math.round((sliceStats.cutMsSum / sliceStats.cuts) * 100) / 100 : 0,
      sliceCutMsMax: Math.round(sliceStats.cutMsMax * 100) / 100,
    } : {}),
    ...(notHeld ? { shortGapsNotHeld: notHeld } : {}),
    ...memoryFields(),
  });
  stats.rotateMsMax = 0;
  sliceStats.cutMsMax = 0;
}

function memoryFields(): Record<string, number> {
  const { rssMb, heapUsedMb, heapTotalMb, externalMb } = processMemoryMb();
  return { rssMb, heapUsedMb, heapTotalMb, externalMb };
}

export async function stopStallRecorder(): Promise<void> {
  if (!running) return;
  running = false;
  stopBurstHook?.();
  stopBurstHook = null;
  lastBurstKeepAt = -Infinity;
  lastBurstKeepRssMb = 0;
  setProbeObserver(null);
  // The holds past the cap are told of before their count goes, and so are the numbers since the last stats line.
  tellCapped(opts);
  logStats();
  if (rotateTimer) { clearTimeout(rotateTimer); rotateTimer = null; }
  if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
  stopGcRing();
  const d = driver;
  const win = current;
  driver = null; current = null; previous = null; ending = null; lastTick = null;
  stopCpuCheckpoints();
  if (d) {
    if (win) { try { await d.end(win.title); } catch { /* not started */ } }
    try { await d.close(); } catch { /* already gone */ }
  }
  writesThisHour = []; windowSeq = 0; clusterPending = [];
  recentHolds = []; holdSeq = 0;
  resetShortHolds();
  resetSystemContext();
  Object.assign(stats, { rotations: 0, rotateMsMax: 0, rotateMsSum: 0, firstStartMs: 0, kept: 0, skippedRate: 0, errors: 0 });
}

/** Test hook: rotation and keep counters. */
export function _stallRecorderStats(): typeof stats & { running: boolean; windowOpen: boolean; previousHeld: boolean; clusterPending: number; currentStalls: number; slices: typeof sliceStats; notHeld: ReturnType<typeof peekNotHeld> } {
  return { ...stats, running, windowOpen: current !== null, previousHeld: previous !== null, clusterPending: clusterPending.length, currentStalls: current?.stalls.length ?? 0, slices: { ...sliceStats }, notHeld: peekNotHeld() };
}

/** Test hook: the hourly stats line, now. */
export function _logStatsForTest(): void {
  logStats();
}

/** Test hook: two runs of the checkpoint timer far apart, as the timer reports them. */
export function _noteShortHoldForTest(gap: CheckpointGap): void {
  noteShortHold(gap);
}

/** Test hook: the line that counts the holds past the hourly cap, now. */
export function _tellCappedForTest(): void {
  tellCapped(opts);
}

/** Test hook: force a rotation now and wait for it. */
export async function _rotateNowForTest(): Promise<void> {
  await rotate();
}

/** Test hook: the observer the recorder installs on the probe. */
export function _recorderObserverForTest(): ProbeObserver {
  return observer;
}

/** Test hook: take a CPU checkpoint stamped `mono` (the real CPU clock, and
 *  the real idle time unless `idleMs` is given), or clear them all. */
export function _cpuCheckpointForTest(mono: number | 'reset', idleMs?: number): void {
  if (mono === 'reset') stopCpuCheckpoints();
  else cpuCheckpoint(mono, readLoopCpuUs(), idleMs ?? readLoopIdleMs());
}
