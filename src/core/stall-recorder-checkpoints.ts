/**
 * CPU checkpoints for the stall flight recorder (stall-recorder.ts): a ring of
 * moments the event loop was free to run its own work, each with the loop
 * thread's CPU clock and the loop's idle time, so a hold is measured from the
 * last one before its deadline to the first one after it (pickHoldSpan in
 * stall-recorder-hold.ts).
 *
 * One source: a 100 ms timer, so a quiet loop has a recent checkpoint too.
 * Node also took one at the end of every loop iteration (an unref'd
 * setImmediate, at most every 5 ms), which kept a stop's catch-up out of the
 * hold; bun's loop does not wait in poll while an immediate is queued, so that
 * one spins the loop (bun 1.4.4: 2.4 million iterations and 46% of a core in
 * 2 s of an idle loop), and Walnut runs only on bun since 2026-10-23: a hold may
 * count a stop's catch-up, as it always could on bun.
 *
 * The same timer finds the short holds (stall-recorder.ts noteShortHold): two of its runs
 * CHECKPOINT_GAP_MIN_MS or more apart mean the loop ran nothing in between. The probe of
 * event-loop-monitor.ts cannot say that: it looks once a second and reports only a tick 250 ms
 * late, so a hold of D ms is reported with chance (D - 250) / 1000 (2026-12-15, the Mac: 20
 * holds of 252 to 579 ms in two hours, none of them reported by the probe). A hold of D ms that
 * keeps this timer from running makes a gap of D to D + 100 ms whenever it starts, so every hold
 * of 250 ms or more is seen, and one of 150 to 250 ms is seen when it starts late in the timer's
 * 100 ms (the gap says which: a hold lasted between its gap less 100 ms and its gap).
 */

import { readLoopCpuUs, readLoopIdleMs, type CpuCheckpoint } from './stall-recorder-hold.js';

/** How often the timer reads the loop thread's CPU clock (and the loop's idle
 *  time). One threadCpuUsage and one eventLoopUtilization call per checkpoint. */
const CPU_CHECKPOINT_MS = 100;
/** Checkpoints kept: well past one probe interval. */
const CPU_CHECKPOINTS = 1024;
/** Two runs of the timer this far apart are reported as a gap (the stall threshold of event-loop-monitor.ts). */
export const CHECKPOINT_GAP_MIN_MS = 250;
/** The timer's period: a hold is at least its gap less this. */
export const CHECKPOINT_PERIOD_MS = CPU_CHECKPOINT_MS;

/** Two runs of the checkpoint timer far apart: the loop ran nothing between them. */
export interface CheckpointGap {
  /** The run before the gap and the run after it (process.hrtime ms). */
  fromMono: number;
  toMono: number;
  /** The loop thread's CPU between them (ms). */
  cpuMs: number;
  /** The wall clock at each: it runs on while a machine sleeps, where the monotonic one stands. */
  fromWall: number;
  toWall: number;
}

const monoMs = (): number => Number(process.hrtime.bigint()) / 1e6;

/** Ring of CPU checkpoints (pickHoldSpan), newest at cpHead - 1. */
const cpMono = new Float64Array(CPU_CHECKPOINTS);
const cpCpuUs = new Float64Array(CPU_CHECKPOINTS);
const cpIdleMs = new Float64Array(CPU_CHECKPOINTS);
let cpHead = 0;
let cpCount = 0;
let checkpointTimer: ReturnType<typeof setInterval> | null = null;
/** The timer's last run, and who is told of a gap. A checkpoint placed by hand (a test) is no run. */
let lastRun: { mono: number; cpuUs: number; wall: number } | null = null;
let onGap: ((gap: CheckpointGap) => void) | null = null;

/**
 * One run of the timer: a checkpoint, and a gap when the run before it is CHECKPOINT_GAP_MIN_MS
 * or more back. Also called by a reader that needs the gap of a hold that has just ended before
 * the timer's own callback ran (lookForGapNow).
 */
function timerRun(mono: number = monoMs(), cpuUs: number = readLoopCpuUs(), wall: number = Date.now()): void {
  const before = lastRun;
  lastRun = { mono, cpuUs, wall };
  cpuCheckpoint(mono, cpuUs);
  if (!before || !onGap || mono - before.mono < CHECKPOINT_GAP_MIN_MS) return;
  try {
    onGap({ fromMono: before.mono, toMono: mono, cpuMs: (cpuUs - before.cpuUs) / 1000, fromWall: before.wall, toWall: wall });
  } catch { /* diagnostics only */ }
}

/** The gap of a hold that ended a moment ago, reported now instead of at the timer's next callback. */
export function lookForGapNow(): void {
  if (checkpointTimer && lastRun && monoMs() - lastRun.mono >= CHECKPOINT_GAP_MIN_MS) timerRun();
}

/** Test hook: one run of the timer at the given clocks. */
export function _checkpointTimerRunForTest(mono: number, cpuUs: number, wall: number): void {
  timerRun(mono, cpuUs, wall);
}

export function cpuCheckpoint(mono: number = monoMs(), cpuUs: number = readLoopCpuUs(), idleMs: number = readLoopIdleMs()): void {
  cpMono[cpHead] = mono;
  cpCpuUs[cpHead] = cpuUs;
  cpIdleMs[cpHead] = idleMs;
  cpHead = (cpHead + 1) % CPU_CHECKPOINTS;
  if (cpCount < CPU_CHECKPOINTS) cpCount += 1;
}
export function* cpuCheckpoints(): Generator<CpuCheckpoint> {
  for (let i = 0; i < cpCount; i++) yield { mono: cpMono[i], cpuUs: cpCpuUs[i], idleMs: cpIdleMs[i] };
}
/** Stop the timer and forget every checkpoint. */
export function stopCpuCheckpoints(): void {
  if (checkpointTimer) { clearInterval(checkpointTimer); checkpointTimer = null; }
  cpHead = 0; cpCount = 0;
  lastRun = null; onGap = null;
}
/** Start the checkpoints: the 100 ms timer. `gap` is told of two of its runs far apart. */
export function startCpuCheckpoints(gap?: (gap: CheckpointGap) => void): void {
  stopCpuCheckpoints();
  onGap = gap ?? null;
  checkpointTimer = setInterval(() => timerRun(), CPU_CHECKPOINT_MS);
  checkpointTimer.unref?.();
}
