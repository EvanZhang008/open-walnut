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
  /** Records an hour beyond sliceMaxPerHour that only a hold of LONG_HOLD_MS or more may take. */
  longHoldsMaxPerHour: number;
  sliceMaxFileBytes: number;
  /** Records an hour of gaps that read starved, where one is kept (macOS): a cap of their own. */
  starvedRecordsMaxPerHour: number;
  /** The system whose rules judge a gap (process.platform; a test names one). */
  platform: NodeJS.Platform;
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
  /** The whole process's page faults and context switches in the gap; null where they could not be read. */
  counts: GapCounts | null;
  /** The machine's one minute load when the gap was noted. */
  load1: number;
  /** Judged and cut, whatever became of it (stall-recorder.ts cutShortHolds). */
  done?: boolean;
  /** Cut past the hourly cap (pastTheCap): it keeps no flight record. */
  pastCap?: boolean;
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
 * Starting values, set on 2026-12-16 from what could be measured without the Mac. Every record
 * carries the counts, and the hourly stats line the largest counts among the gaps that kept none
 * (takeNotHeld), so they are set again from a day of the Mac's own lines:
 *  - A process that was stopped (7 gaps of 456 to 499 ms, a Linux host at load 165): 0 to 2 minor
 *    faults, no major one, no involuntary switch. An idle one, per 100 ms: 0 to 7 minor faults nine
 *    times in ten (350 at most, once in 388), no major one, 0 to 17 involuntary switches.
 *  - The Mac, 2026-12-15, two quiet SQLite calls of 344 and 355 ms with 2 and 13 ms of CPU: 6 and
 *    16 minor faults, no major one, 114 and 128 involuntary switches, one voluntary each.
 *  - Code that allocates takes minor faults as it runs: 23 to 65 per ms of the thread's CPU on the
 *    Mac (16 KB pages; five CPU-bound calls of 2026-12-15, read from its slow call lines), up to
 *    436 on the Linux host (4 KB pages). So the faults the thread's own CPU explains are taken off
 *    first, at the system's own rate (faultsPerCpuMs): a stop that follows 50 ms of busy code is
 *    still a stop, and on the Mac a wait for memory with a few ms of CPU is not excused eight
 *    times over by Linux's rate.
 *  - What this cannot tell: another thread that allocates while the loop is stopped or starved
 *    (a worker: up to 45,510 minor faults in 100 ms here) reads as `faults`; and a wait for a few
 *    slow pages back from the compressor or the swap file stays under the floor. On macOS that
 *    wait adds involuntary switches (every wait inside the kernel is one there), so it reads as
 *    `starved`: the three counts cannot tell it from a thread other processes kept off the CPU.
 *    So on macOS a starved gap keeps a record too (KERNEL_WAIT_REASON), under a cap of its own.
 */
export const UNSAMPLED_MAJOR_FAULTS_MIN = 4;
export const UNSAMPLED_MINOR_FAULTS_MIN = 256;
/** Minor faults a ms of the thread's CPU explains: above the highest rate seen (65 on the Mac, 436 on Linux). */
export const FAULTS_PER_CPU_MS_DARWIN = 80;
export const FAULTS_PER_CPU_MS = 512;
export const STARVED_SWITCHES_MIN = 20;
/** The reason on the record of a gap that read starved on macOS: a wait inside the kernel, or other processes had the CPU. */
export const KERNEL_WAIT_REASON = 'unsampled-kernel-wait-or-starved';

export function faultsPerCpuMs(platform: NodeJS.Platform): number {
  return platform === 'darwin' ? FAULTS_PER_CPU_MS_DARWIN : FAULTS_PER_CPU_MS;
}

/**
 * What a gap of the timer was:
 *  - `held`: the loop was held. A hold kept the timer back for at least the gap less its period;
 *    the thread ran its own code for half of that, or the profile saw code on it for half of that
 *    (a wait inside a synchronous call burns no CPU but is sampled).
 *  - `faults`: neither, but the process took page faults its thread's CPU does not explain. The
 *    loop may have waited for its own memory with no JavaScript on the stack, where the sampler
 *    takes nothing (bun samples only a thread that is in the VM). Kept as a record with no slice.
 *  - `starved`: neither, few faults, and the process's threads were switched out often: other
 *    processes had the CPU. Counted; on macOS, where the count holds the waits inside the kernel
 *    too, it also keeps a record with no slice (sliceOne).
 *  - `stopped`: none of that. The process was stopped, or the machine slept on a clock that runs
 *    through it. Counted.
 */
export type GapKind = 'held' | 'faults' | 'starved' | 'stopped';

export function judgeGap(h: Pick<ShortHold, 'gapMs' | 'cpuMs' | 'counts'>, sampledMs: number, platform: NodeJS.Platform = process.platform): GapKind {
  const least = h.gapMs - CHECKPOINT_PERIOD_MS;
  if (h.cpuMs >= least / 2 || sampledMs >= least / 2) return 'held';
  const c = h.counts;
  if (!c) return 'stopped';
  const unexplained = c.minorFaults - Math.max(0, h.cpuMs) * faultsPerCpuMs(platform);
  if (c.majorFaults >= UNSAMPLED_MAJOR_FAULTS_MIN || unexplained >= UNSAMPLED_MINOR_FAULTS_MIN) return 'faults';
  return c.involuntary >= STARVED_SWITCHES_MIN ? 'starved' : 'stopped';
}

/**
 * The timer's gaps (`noted`) and what became of them: a record (`records`, `written` with a slice
 * file), a hold past the hourly cap (`capped`) or past its window's limit (`unfiled`), no hold
 * (`slept`, `starved`, `unseen`; `starvedRecords` of the starved ones kept a record, on macOS).
 * cutMs is the time one gap's turn took on the loop.
 */
export const sliceStats = { noted: 0, records: 0, written: 0, capped: 0, slept: 0, starved: 0, starvedRecords: 0, unseen: 0, unfiled: 0, errors: 0, cutMsMax: 0, cutMsSum: 0, cuts: 0 };
const SLICE_STATS_ZERO = { ...sliceStats };
let slicesThisHour: Array<{ at: number; bytes: number }> = [];
/** When each record of a starved gap was written, this hour. */
let starvedRecordsThisHour: number[] = [];

/** The records of the last hour, the older ones dropped, and the bytes their slices took. */
function hourOfSlices(now: number): number {
  slicesThisHour = slicesThisHour.filter((s) => now - s.at < 3_600_000);
  return slicesThisHour.reduce((n, s) => n + s.bytes, 0);
}

/**
 * The hourly cap of records is full now (by count or by bytes): a hold of this length cut now keeps no flight
 * record, only the count in the cap line. sliceOne judges each hold by it; a stall line marks a
 * hold not cut yet by it (stall-recorder.ts shortHolds, `cap: 'full'`).
 */
export function sliceCapFull(opts: CapLimits, gapMs: number, now = Date.now()): boolean {
  return capReached(opts, hourOfSlices(now), gapMs);
}

/**
 * A hold with a gap this long has room of its own past the hourly cap: in a bad hour the first thirty holds,
 * most of them under 400 ms, took every place, and the longest ones after them kept no cause
 * (2026-12-29 17:46Z to 18:15Z on the Mac: most of 30 stalls, up to 1.3 s each, have none).
 */
export const LONG_HOLD_MS = 500;
type CapLimits = Pick<ShortHoldLimits, 'sliceMaxPerHour' | 'sliceMaxBytesPerHour' | 'longHoldsMaxPerHour'>;

/** Whether a hold of `gapMs` finds no place this hour. The hour's bytes never refuse a long one: its record goes without the file. */
function capReached(opts: CapLimits, bytesThisHour: number, gapMs: number): boolean {
  if (gapMs >= LONG_HOLD_MS) return slicesThisHour.length >= opts.sliceMaxPerHour + opts.longHoldsMaxPerHour;
  return slicesThisHour.length >= opts.sliceMaxPerHour || bytesThisHour >= opts.sliceMaxBytesPerHour;
}

/**
 * The gaps judged no hold since the last hourly stats line, per kind: how many, and the largest
 * gap and counts among them. Most of them keep nothing else, so this is what says how close the
 * floors of judgeGap came to what they dropped.
 */
export interface NotHeldStats { n: number; gapMsMax: number; majorFaultsMax: number; minorFaultsMax: number; involuntaryMax: number; voluntaryMax: number }
const noneNotHeld = (): NotHeldStats => ({ n: 0, gapMsMax: 0, majorFaultsMax: 0, minorFaultsMax: 0, involuntaryMax: 0, voluntaryMax: 0 });
let notHeld = { starved: noneNotHeld(), unseen: noneNotHeld() };

function noteNotHeld(kind: 'starved' | 'unseen', h: ShortHold): void {
  const s = notHeld[kind];
  s.n += 1;
  s.gapMsMax = Math.max(s.gapMsMax, Math.round(h.gapMs));
  if (!h.counts) return;
  s.majorFaultsMax = Math.max(s.majorFaultsMax, h.counts.majorFaults);
  s.minorFaultsMax = Math.max(s.minorFaultsMax, h.counts.minorFaults);
  s.involuntaryMax = Math.max(s.involuntaryMax, h.counts.involuntary);
  s.voluntaryMax = Math.max(s.voluntaryMax, h.counts.voluntary);
}

/** The gaps judged no hold since the last call, for the hourly stats line; a new count begins. Null when there were none. */
export function takeNotHeld(): { starved: NotHeldStats; unseen: NotHeldStats } | null {
  const taken = notHeld;
  if (taken.starved.n + taken.unseen.n === 0) return null;
  notHeld = { starved: noneNotHeld(), unseen: noneNotHeld() };
  return taken;
}

/** The same, left in place (tests). */
export function peekNotHeld(): { starved: NotHeldStats; unseen: NotHeldStats } {
  return { starved: { ...notHeld.starved }, unseen: { ...notHeld.unseen } };
}
/** The holds past the hourly cap since the last line that counted them, and the ids of the first CAPPED_IDS_MAX. */
const capped = { count: 0, longestGapMs: 0, ids: [] as string[] };
/** The cap line names this many holds by id: a stall line written before a hold was cut can be matched to it. */
const CAPPED_IDS_MAX = 30;
let capTimer: ReturnType<typeof setTimeout> | null = null;

const monoMs = (): number => Number(process.hrtime.bigint()) / 1e6;

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

/** Forget the hour's slices and every count (the recorder's stop). */
export function resetShortHolds(): void {
  if (capTimer) { clearTimeout(capTimer); capTimer = null; }
  slicesThisHour = [];
  starvedRecordsThisHour = [];
  notHeld = { starved: noneNotHeld(), unseen: noneNotHeld() };
  capped.count = 0;
  capped.longestGapMs = 0;
  capped.ids = [];
  Object.assign(sliceStats, SLICE_STATS_ZERO);
}

function noteCutMs(since: number): void {
  const ms = monoMs() - since;
  sliceStats.cuts += 1;
  sliceStats.cutMsSum += ms;
  if (ms > sliceStats.cutMsMax) sliceStats.cutMsMax = ms;
}

/** Whether one more record of a starved gap fits this hour (and takes its place when it does). */
function starvedRecordFits(opts: ShortHoldLimits): boolean {
  const now = Date.now();
  starvedRecordsThisHour = starvedRecordsThisHour.filter((at) => now - at < 3_600_000);
  if (starvedRecordsThisHour.length >= opts.starvedRecordsMaxPerHour) return false;
  starvedRecordsThisHour.push(now);
  return true;
}

/** The flight record of one gap: a hold with what its slice says, or a gap that keeps a record with no slice (`reason`). */
function logRecord(
  h: ShortHold, win: HoldWindow, sampledMs: number,
  d: { slice?: ReturnType<typeof cutSlice>; profileHold?: ProfileHold | null; file?: string | null; reason?: string } = {},
): void {
  log.web.warn(SHORT_HOLD_RECORD_MESSAGE, {
    holdId: h.id,
    gapMs: Math.round(h.gapMs),
    // The hold lasted between the gap less the timer's period and the gap.
    holdMinMs: Math.round(h.gapMs - CHECKPOINT_PERIOD_MS),
    threadCpuMs: Math.round(h.cpuMs),
    sampledMs,
    // The whole process's counts in the gap (what each means: GapCounts), and the machine's load.
    ...(h.counts ? {
      majorFaults: h.counts.majorFaults, minorFaults: h.counts.minorFaults,
      involuntarySwitches: h.counts.involuntary, voluntarySwitches: h.counts.voluntary,
    } : {}),
    load1: h.load1,
    holdStart: new Date(h.startedAt).toISOString(),
    suspectSection: h.suspectSection,
    ...(h.closedSections.length > 0 ? { closedSections: h.closedSections } : {}),
    ...(d.profileHold ? { profileHold: d.profileHold } : {}),
    stacks: d.slice?.stacks ?? [],
    slice: d.file ?? null,
    profile: win.wholeFile,
    ...(d.reason ? { reason: d.reason } : {}),
    memoryPressure: memoryPressureSnapshot(),
  });
}

/**
 * One gap of the timer, in one turn of the loop. It is judged first, before any cap (judgeGap):
 * what was no hold is counted as that (and, starved on macOS, keeps a record with no slice under
 * a cap of its own). A hold then gets its slice (cut and serialized here), the file (written off
 * the loop) and its flight record, under the hourly cap.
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
  const kind = judgeGap(h, sampledMs ?? 0, opts.platform);
  if (kind === 'starved' || kind === 'stopped') {
    const as = kind === 'starved' ? 'starved' : 'unseen';
    sliceStats[as] += 1;
    noteNotHeld(as, h);
    // On macOS the switches of a starved gap may be waits inside the kernel (a page on its way
    // back from the compressor or the swap file): the counts cannot say which, so it keeps a record.
    if (kind === 'starved' && opts.platform === 'darwin' && starvedRecordFits(opts)) {
      sliceStats.starvedRecords += 1;
      logRecord(h, win, sampledMs ?? 0, { reason: KERNEL_WAIT_REASON });
    }
    noteCutMs(t0);
    return false;
  }
  if (full) { sliceStats.unfiled += 1; noteCutMs(t0); return true; }
  const now = Date.now();
  const bytesThisHour = hourOfSlices(now);
  if (capReached(opts, bytesThisHour, h.gapMs)) { noteCutMs(t0); pastTheCap(opts, h); return true; }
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
      else if (bytesThisHour + bytes > opts.sliceMaxBytesPerHour && h.gapMs >= LONG_HOLD_MS) { body = null; reason = 'past-hourly-bytes'; }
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
  logRecord(h, win, sampledMs, { slice, profileHold, file, reason });
  if (file) await pruneSlices(opts);
  return true;
}

/** A hold past the hourly cap is only counted: one line tells of all of them once the cap frees. */
function pastTheCap(opts: ShortHoldLimits, h: ShortHold): void {
  sliceStats.capped += 1;
  h.pastCap = true;
  capped.count += 1;
  if (capped.ids.length < CAPPED_IDS_MAX) capped.ids.push(h.id);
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
    holdIds: capped.ids,
  });
  capped.count = 0;
  capped.longestGapMs = 0;
  capped.ids = [];
}

export function pruneSlices(opts: ShortHoldLimits): Promise<void> {
  return pruneStallDir(opts.dir, { maxFiles: opts.sliceMaxFiles, maxAgeMs: opts.sliceMaxAgeMs, maxBytes: opts.sliceMaxBytes }, SLICE_PREFIX);
}
