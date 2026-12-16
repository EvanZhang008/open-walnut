/**
 * What becomes of one short hold the stall recorder noted (stall-recorder.ts noteShortHold): its
 * slice of the profile (stall-recorder-slice.ts), the slice's file and its flight record, under
 * the slices' own limits. The recorder finds the gap and the window that holds it; this module
 * decides whether it was a hold at all (judgeGap, before any cap), cuts it, and keeps the hourly cap.
 *
 * The judgement, the cut and its JSON are made on the loop, one gap per turn (the recorder yields
 * between them); the file is written with async fs. sliceStats.cutMs* is what that turn took.
 *
 * A slice is part of a process dump: it goes where the whole windows go, the recorder's own
 * folder (`dir` of its options: LOG_DIR/stall-profiles), never under the data home.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { log } from '../logging/index.js';
import { memoryPressureSnapshot } from './memory-pressure.js';
import { SHORT_HOLD_RECORD_MESSAGE, SHORT_HOLDS_CAPPED_MESSAGE } from './stall-cause.js';
import { CHECKPOINT_PERIOD_MS, type GapCounts } from './stall-recorder-checkpoints.js';
import { profileHoldShare, type ProfileHold } from './stall-recorder-profiler.js';
import { pruneStallDir, SLICE_PREFIX, writeWhole } from './stall-recorder-retention.js';
import { cutSlice, sampledIn, type ProfileIndex, type SampleIndex } from './stall-recorder-slice.js';

/** The recorder's options this module reads. */
export interface ShortHoldLimits {
  dir: string;
  intervalUs: number;
  sliceMaxFiles: number;
  sliceMaxAgeMs: number;
  sliceMaxBytes: number;
  sliceMaxPerHour: number;
  sliceMaxBytesPerHour: number;
  sliceMaxFileBytes: number;
}

/** A gap the checkpoint timer saw (two of its runs far apart): a hold too short for a whole window, when judgeGap says it was one. */
export interface ShortHold {
  /** `<pid>-<n>`: on the hold's flight record, in its slice's name, and on the stall lines of its span. */
  id: string;
  fromMono: number;
  toMono: number;
  /** Between the two runs of the timer: the hold lasted between this less the timer's period and this. */
  gapMs: number;
  /** The loop thread's CPU in the gap. */
  cpuMs: number;
  /** The wall clock at the gap's start. */
  startedAt: number;
  suspectSection: string | null;
  closedSections: string[];
  /** The whole process's page faults and involuntary switches in the gap; null where they could not be read. */
  counts: GapCounts | null;
  /** The machine's one minute load when the gap was noted. */
  load1: number;
  done?: boolean;
}

/** The profile window a gap is in, as the recorder hands it over: read lazily, once for all its gaps. */
export interface HoldWindow {
  /** profile time (us) = monotonic ms * 1000 + offsetUs */
  offsetUs: number;
  /** Its samples, which say how much of a hold the profile saw. Null when it has none. */
  samples(): SampleIndex | null;
  /** Its whole index, to cut from. Null when it has no samples or is too large to index in a turn (`unindexed` says). */
  index(): ProfileIndex | null;
  unindexed: string | null;
  /** The window was kept whole in this file: no slice is written, and the record names it. */
  wholeFile: string | null;
}

/**
 * When a gap the thread neither ran in nor was sampled in still keeps a record (`faults`), and when
 * it is counted as starved instead of stopped. The counts are the whole process's (every thread's).
 *
 * Starting values, set on 2026-12-16 from what could be measured without the Mac; every record
 * now carries the counts, so they are set again from a day of its own records:
 *  - A process that was stopped (7 gaps of 456 to 499 ms, a Linux host at load 165): 0 to 2 minor
 *    faults, no major one, no involuntary switch. An idle one, per 100 ms: 0 to 7 minor faults nine
 *    times in ten (350 at most, once in 388), no major one, 0 to 17 involuntary switches.
 *  - The Mac, 2026-12-15, two quiet SQLite calls of 344 and 355 ms with 2 and 13 ms of CPU: 6 and
 *    16 minor faults, no major one, 114 and 128 involuntary switches.
 *  - Code that allocates takes minor faults as it runs: 24 to 65 per ms of the thread's CPU on the
 *    Mac (16 KB pages, five CPU-bound calls), up to 436 on the Linux host (4 KB pages). So the
 *    faults the thread's own CPU explains (FAULTS_PER_CPU_MS each ms) are taken off first: a stop
 *    that follows 50 ms of busy code is still a stop.
 *  - What this cannot tell: another thread that allocates while the loop is stopped or starved
 *    (a worker: up to 45,510 minor faults in 100 ms here) reads as `faults`; and a wait for a few
 *    slow page-ins (a swap file under pressure) stays under the floor and reads as `starved` or
 *    `stopped`. The record's own numbers (faults, switches, load, memory pressure) say more.
 */
export const UNSAMPLED_MAJOR_FAULTS_MIN = 4;
export const UNSAMPLED_MINOR_FAULTS_MIN = 256;
export const FAULTS_PER_CPU_MS = 512;
export const STARVED_SWITCHES_MIN = 20;

/**
 * What a gap of the timer was:
 *  - `held`: the loop was held. A hold kept the timer back for at least the gap less its period;
 *    the thread ran its own code for half of that, or the profile saw code on it for half of that
 *    (a wait inside a synchronous call burns no CPU but is sampled).
 *  - `faults`: neither, but the process took page faults its thread's CPU does not explain. The
 *    loop may have waited for its own memory with no JavaScript on the stack, where the sampler
 *    takes nothing (bun samples only a thread that is in the VM). Kept as a record with no slice.
 *  - `starved`: neither, few faults, and the process's threads were switched out often: other
 *    processes had the CPU (on macOS the count holds waits inside the kernel too). Counted.
 *  - `stopped`: none of that. The process was stopped, or the machine slept on a clock that runs
 *    through it. Counted.
 */
export type GapKind = 'held' | 'faults' | 'starved' | 'stopped';

export function judgeGap(h: Pick<ShortHold, 'gapMs' | 'cpuMs' | 'counts'>, sampledMs: number): GapKind {
  const least = h.gapMs - CHECKPOINT_PERIOD_MS;
  if (h.cpuMs >= least / 2 || sampledMs >= least / 2) return 'held';
  const c = h.counts;
  if (!c) return 'stopped';
  const unexplained = c.minorFaults - Math.max(0, h.cpuMs) * FAULTS_PER_CPU_MS;
  if (c.majorFaults >= UNSAMPLED_MAJOR_FAULTS_MIN || unexplained >= UNSAMPLED_MINOR_FAULTS_MIN) return 'faults';
  return c.involuntary >= STARVED_SWITCHES_MIN ? 'starved' : 'stopped';
}

/**
 * The timer's gaps (`noted`) and what became of them: a record (`records`, `written` with a slice
 * file), a hold past the hourly cap (`capped`) or past its window's limit (`unfiled`), no hold
 * (`slept`, `starved`, `unseen`). cutMs is the time one gap's turn took on the loop.
 */
export const sliceStats = { noted: 0, records: 0, written: 0, capped: 0, slept: 0, starved: 0, unseen: 0, unfiled: 0, errors: 0, cutMsMax: 0, cutMsSum: 0, cuts: 0 };
const SLICE_STATS_ZERO = { ...sliceStats };
let slicesThisHour: Array<{ at: number; bytes: number }> = [];
/** The holds past the hourly cap since the last line that counted them. */
const capped = { count: 0, longestGapMs: 0 };
let capTimer: ReturnType<typeof setTimeout> | null = null;

const monoMs = (): number => Number(process.hrtime.bigint()) / 1e6;

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

/** Forget the hour's slices and every count (the recorder's stop). */
export function resetShortHolds(): void {
  if (capTimer) { clearTimeout(capTimer); capTimer = null; }
  slicesThisHour = [];
  capped.count = 0;
  capped.longestGapMs = 0;
  Object.assign(sliceStats, SLICE_STATS_ZERO);
}

function noteCutMs(since: number): void {
  const ms = monoMs() - since;
  sliceStats.cuts += 1;
  sliceStats.cutMsSum += ms;
  if (ms > sliceStats.cutMsMax) sliceStats.cutMsMax = ms;
}

/**
 * One gap of the timer, in one turn of the loop. It is judged first, before any cap (judgeGap):
 * what was no hold is counted as that and nothing else. A hold then gets its slice (cut and
 * serialized here), the file (written off the loop) and its flight record, under the hourly cap.
 * `full`: the gap's window already kept as many holds as one window may, so a hold is only counted.
 * Resolves true when the gap was a hold, whatever became of it.
 */
export async function sliceOne(opts: ShortHoldLimits, h: ShortHold, win: HoldWindow, full = false): Promise<boolean> {
  const t0 = monoMs();
  const fromUs = h.fromMono * 1000 + win.offsetUs;
  const toUs = h.toMono * 1000 + win.offsetUs;
  const least = h.gapMs - CHECKPOINT_PERIOD_MS;
  // The profile is asked only where the thread's CPU does not settle it: its samples alone, which
  // a window of any size has (no cut, no index of its nodes).
  const sampled = (): number => { const s = win.samples(); return s ? sampledIn(s, fromUs, toUs, opts.intervalUs).sampledMs : 0; };
  let sampledMs: number | null = h.cpuMs < least / 2 ? sampled() : null;
  const kind = judgeGap(h, sampledMs ?? 0);
  if (kind === 'starved' || kind === 'stopped') { sliceStats[kind === 'starved' ? 'starved' : 'unseen'] += 1; noteCutMs(t0); return false; }
  if (full) { sliceStats.unfiled += 1; noteCutMs(t0); return true; }
  const now = Date.now();
  slicesThisHour = slicesThisHour.filter((s) => now - s.at < 3_600_000);
  const bytesThisHour = slicesThisHour.reduce((n, s) => n + s.bytes, 0);
  if (slicesThisHour.length >= opts.sliceMaxPerHour || bytesThisHour >= opts.sliceMaxBytesPerHour) { noteCutMs(t0); pastTheCap(opts, h); return true; }
  let slice: ReturnType<typeof cutSlice> = null;
  let profileHold: ProfileHold | null = null;
  let body: string | null = null;
  let reason: string | undefined;
  if (kind === 'faults') reason = 'unsampled-faults';
  else {
    const ix = win.index();
    slice = ix ? cutSlice(ix, fromUs, toUs, opts.intervalUs) : null;
    if (!slice) reason = win.unindexed ?? 'no-samples';
  }
  if (slice) {
    sampledMs = slice.sampledMs;
    try { profileHold = profileHoldShare(slice.profile, win.offsetUs, h.fromMono, h.toMono, opts.intervalUs); } catch { /* none */ }
    if (!win.wholeFile) {
      body = JSON.stringify({
        walnutSlice: {
          version: 1, holdId: h.id, pid: process.pid, holdStart: new Date(h.startedAt).toISOString(),
          gapMs: Math.round(h.gapMs), holdMinMs: Math.round(least), threadCpuMs: Math.round(h.cpuMs), sampledMs: slice.sampledMs, intervalUs: opts.intervalUs,
          samples: slice.samples, held: slice.held, heldCode: slice.heldCode,
          // profile time (us) = monotonic ms * 1000 + offsetUs
          holdFromUs: Math.round(fromUs), holdToUs: Math.round(toUs),
          suspectSection: h.suspectSection, stacks: slice.stacks,
        },
        ...slice.profile,
      });
      const bytes = Buffer.byteLength(body);
      if (bytes > opts.sliceMaxFileBytes) { body = null; reason = 'too-large'; }
      else if (bytesThisHour + bytes > opts.sliceMaxBytesPerHour) { noteCutMs(t0); pastTheCap(opts, h); return true; }
    }
  }
  // A hold with no cut to read it from: its window's samples say how much of it the profile saw.
  sampledMs ??= sampled();
  noteCutMs(t0);
  slicesThisHour.push({ at: now, bytes: body ? Buffer.byteLength(body) : 0 });
  let file: string | null = null;
  if (body) {
    file = path.join(opts.dir, `${SLICE_PREFIX}${stamp(new Date(h.startedAt))}-${Math.round(h.gapMs)}ms-${h.id}.cpuprofile`);
    try {
      await fsp.mkdir(opts.dir, { recursive: true });
      await writeWhole(file, body);
      sliceStats.written += 1;
    } catch (err) {
      file = null;
      reason = 'write-failed';
      sliceStats.errors += 1;
      log.web.warn('stall recorder: could not write a slice', { error: err instanceof Error ? err.message : String(err) });
    }
  }
  sliceStats.records += 1;
  log.web.warn(SHORT_HOLD_RECORD_MESSAGE, {
    holdId: h.id,
    gapMs: Math.round(h.gapMs),
    // The hold lasted between the gap less the timer's period and the gap.
    holdMinMs: Math.round(least),
    threadCpuMs: Math.round(h.cpuMs),
    sampledMs,
    // The whole process's counts in the gap (what each means: GapCounts), and the machine's load.
    ...(h.counts ? { majorFaults: h.counts.majorFaults, minorFaults: h.counts.minorFaults, involuntarySwitches: h.counts.involuntary } : {}),
    load1: h.load1,
    holdStart: new Date(h.startedAt).toISOString(),
    suspectSection: h.suspectSection,
    ...(h.closedSections.length > 0 ? { closedSections: h.closedSections } : {}),
    ...(profileHold ? { profileHold } : {}),
    stacks: slice?.stacks ?? [],
    slice: file,
    profile: win.wholeFile,
    ...(reason ? { reason } : {}),
    memoryPressure: memoryPressureSnapshot(),
  });
  if (file) await pruneSlices(opts);
  return true;
}

/** A hold past the hourly cap is only counted: one line tells of all of them once the cap frees. */
function pastTheCap(opts: ShortHoldLimits, h: ShortHold): void {
  sliceStats.capped += 1;
  capped.count += 1;
  if (h.gapMs > capped.longestGapMs) capped.longestGapMs = h.gapMs;
  if (capTimer) return;
  const frees = (slicesThisHour[0]?.at ?? Date.now()) + 3_600_000 - Date.now();
  capTimer = setTimeout(() => tellCapped(opts), Math.max(1_000, frees));
  capTimer.unref?.();
}

/** The one line that counts the holds past the cap since the last such line (also at the recorder's stop). */
export function tellCapped(opts: ShortHoldLimits): void {
  if (capTimer) { clearTimeout(capTimer); capTimer = null; }
  if (capped.count === 0) return;
  log.web.warn(SHORT_HOLDS_CAPPED_MESSAGE, {
    holds: capped.count, longestGapMs: Math.round(capped.longestGapMs), maxPerHour: opts.sliceMaxPerHour, maxBytesPerHour: opts.sliceMaxBytesPerHour,
  });
  capped.count = 0;
  capped.longestGapMs = 0;
}

export function pruneSlices(opts: ShortHoldLimits): Promise<void> {
  return pruneStallDir(opts.dir, { maxFiles: opts.sliceMaxFiles, maxAgeMs: opts.sliceMaxAgeMs, maxBytes: opts.sliceMaxBytes }, SLICE_PREFIX);
}
