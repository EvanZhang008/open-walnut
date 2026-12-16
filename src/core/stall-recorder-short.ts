/**
 * What becomes of one short hold the stall recorder noted (stall-recorder.ts noteShortHold): its
 * slice of the profile (stall-recorder-slice.ts), the slice's file and its flight record, under
 * the slices' own limits. The recorder finds the hold and the window that holds it; this module
 * decides whether it was a hold at all, cuts it, and keeps the hourly cap.
 *
 * The cut and its JSON are made on the loop, one hold per turn (the recorder yields between
 * them); the file is written with async fs. sliceStats.cutMs* is what a cut took on the loop.
 *
 * A slice is part of a process dump: it goes where the whole windows go, the recorder's own
 * folder (`dir` of its options: LOG_DIR/stall-profiles), never under the data home.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { log } from '../logging/index.js';
import { memoryPressureSnapshot } from './memory-pressure.js';
import { CHECKPOINT_PERIOD_MS } from './stall-recorder-checkpoints.js';
import { profileHoldShare, type ProfileHold } from './stall-recorder-profiler.js';
import { pruneStallDir, SLICE_PREFIX, writeWhole } from './stall-recorder-retention.js';
import { cutSlice, type ProfileIndex } from './stall-recorder-slice.js';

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

/** A hold the checkpoint timer saw (two of its runs far apart): too short for a whole window. */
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
  done?: boolean;
}

/** Short holds: noted by the timer, and what became of them. cutMs is the time one cut took on the loop. */
export const sliceStats = { noted: 0, records: 0, written: 0, capped: 0, slept: 0, unseen: 0, unfiled: 0, errors: 0, cutMsMax: 0, cutMsSum: 0, cuts: 0 };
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
 * One short hold: its slice (cut and serialized here, on the loop), the file (written off it) and
 * its flight record. `unindexed`: why the hold's window has no index to cut from (too large to
 * build one in a turn), when it has none.
 */
export async function sliceOne(opts: ShortHoldLimits, h: ShortHold, offsetUs: number, index: () => ProfileIndex | null, wholeFile: string | null, unindexed: string | null = null): Promise<void> {
  const now = Date.now();
  slicesThisHour = slicesThisHour.filter((s) => now - s.at < 3_600_000);
  const bytesThisHour = slicesThisHour.reduce((n, s) => n + s.bytes, 0);
  if (slicesThisHour.length >= opts.sliceMaxPerHour || bytesThisHour >= opts.sliceMaxBytesPerHour) { pastTheCap(opts, h); return; }
  const t0 = monoMs();
  const ix = index();
  const slice = ix ? cutSlice(ix, h.fromMono * 1000 + offsetUs, h.toMono * 1000 + offsetUs, opts.intervalUs) : null;
  // Held, or only not running? A hold kept the timer back for at least the gap less its period.
  // The thread ran its own code for half of that, or the profile saw code on it for half of that
  // (a wait inside a synchronous call burns no CPU but is sampled). Neither: the process was
  // stopped, or the machine slept on a clock that runs through it, or it was starved with
  // nothing sampled. That is counted and leaves no record.
  const least = h.gapMs - CHECKPOINT_PERIOD_MS;
  if (h.cpuMs < least / 2 && (slice?.sampledMs ?? 0) < least / 2) { sliceStats.unseen += 1; noteCutMs(t0); return; }
  let profileHold: ProfileHold | null = null;
  let body: string | null = null;
  let reason: string | undefined;
  if (!slice) reason = unindexed ?? 'no-samples';
  else {
    try { profileHold = profileHoldShare(slice.profile, offsetUs, h.fromMono, h.toMono, opts.intervalUs); } catch { /* none */ }
    if (!wholeFile) {
      body = JSON.stringify({
        walnutSlice: {
          version: 1, holdId: h.id, pid: process.pid, holdStart: new Date(h.startedAt).toISOString(),
          gapMs: Math.round(h.gapMs), holdMinMs: Math.round(least), threadCpuMs: Math.round(h.cpuMs), sampledMs: slice.sampledMs, intervalUs: opts.intervalUs,
          samples: slice.samples, held: slice.held, heldCode: slice.heldCode,
          // profile time (us) = monotonic ms * 1000 + offsetUs
          holdFromUs: Math.round(h.fromMono * 1000 + offsetUs), holdToUs: Math.round(h.toMono * 1000 + offsetUs),
          suspectSection: h.suspectSection, stacks: slice.stacks,
        },
        ...slice.profile,
      });
      const bytes = Buffer.byteLength(body);
      if (bytes > opts.sliceMaxFileBytes) { body = null; reason = 'too-large'; }
      else if (bytesThisHour + bytes > opts.sliceMaxBytesPerHour) { noteCutMs(t0); pastTheCap(opts, h); return; }
    }
  }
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
  log.web.warn('event-loop stall flight record', {
    holdId: h.id,
    gapMs: Math.round(h.gapMs),
    // The hold lasted between the gap less the timer's period and the gap.
    holdMinMs: Math.round(least),
    threadCpuMs: Math.round(h.cpuMs),
    sampledMs: slice?.sampledMs ?? 0,
    holdStart: new Date(h.startedAt).toISOString(),
    suspectSection: h.suspectSection,
    ...(h.closedSections.length > 0 ? { closedSections: h.closedSections } : {}),
    ...(profileHold ? { profileHold } : {}),
    stacks: slice?.stacks ?? [],
    slice: file,
    profile: wholeFile,
    ...(reason ? { reason } : {}),
    memoryPressure: memoryPressureSnapshot(),
  });
  if (file) await pruneSlices(opts);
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
  log.web.warn('event-loop short holds past the hourly slice cap', {
    holds: capped.count, longestGapMs: Math.round(capped.longestGapMs), maxPerHour: opts.sliceMaxPerHour, maxBytesPerHour: opts.sliceMaxBytesPerHour,
  });
  capped.count = 0;
  capped.longestGapMs = 0;
}

export function pruneSlices(opts: ShortHoldLimits): Promise<void> {
  return pruneStallDir(opts.dir, { maxFiles: opts.sliceMaxFiles, maxAgeMs: opts.sliceMaxAgeMs, maxBytes: opts.sliceMaxBytes }, SLICE_PREFIX);
}
