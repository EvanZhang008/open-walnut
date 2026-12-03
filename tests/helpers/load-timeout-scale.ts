import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { threadCpuIsPrecise, threadCpuMs } from './thread-cpu.js'

/**
 * How many times longer a test may run on this machine right now than on an idle one: a busy loop
 * run for `windowMs` of wall clock, divided by the CPU this thread got in it (wall / CPU). A thread
 * that gets a whole CPU reads about 1; one that gets a fifth of a CPU reads about 5. The window spans
 * many scheduler slices: a probe shorter than one slice (a few ms) runs unpreempted and reads 1 on
 * the busiest machine (2026-12-03: 2 ms probes read 1 with 48 spinners on 48 CPUs; 40 ms windows
 * read 5 to 9). Readings under 1.5 read 1; the factor is capped at `cap` (10), so a hung test still
 * ends.
 *
 * A reading is kept for `keepMs` in a file of this user's in the machine's temp dir, so the many test
 * files of a run (each in a fresh worker process) measure about once every few seconds, not once
 * per file.
 */
export function loadTimeoutScale(opts: { windowMs?: number; cap?: number; keepMs?: number; file?: string; now?: () => number } = {}): number {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user'
  const file = opts.file ?? join(tmpdir(), `walnut-timeout-scale-${uid}.json`)
  const keepMs = opts.keepMs ?? 5_000
  const cap = opts.cap ?? 10
  const now = opts.now ?? Date.now
  try {
    const kept = JSON.parse(readFileSync(file, 'utf8')) as { scale: unknown; at: unknown }
    // Only a reading this helper could have made, and a recent one: a scale in [1, cap], taken in the
    // last keepMs (a time ahead of now is not recent, it is wrong).
    const at = Number(kept.at)
    const scale = Number(kept.scale)
    if (scale >= 1 && scale <= cap && at <= now() && now() - at < keepMs) return scale
  } catch { /* none yet, or unreadable: measure */ }
  const scale = measureScale(opts.windowMs ?? 40, cap)
  try {
    // Written beside it and renamed over it, so a reader never sees half a file.
    const part = `${file}.${process.pid}`
    writeFileSync(part, JSON.stringify({ scale, at: now() }))
    renameSync(part, file)
  } catch { /* a read-only temp dir: measure next time */ }
  return scale
}

/**
 * Wall over CPU for a busy loop of `windowMs`, the larger of two such windows (one window is a few
 * scheduler slices, and a lucky one reads low on a busy machine), or 1 where the thread's CPU clock
 * does not read to the microsecond (a 10 ms tick-sampled clock reads 0 for a short window).
 */
export function measureScale(windowMs: number, cap: number): number {
  if (!threadCpuIsPrecise) return 1
  let ratio = 0
  for (let i = 0; i < 2; i++) {
    const cpu0 = threadCpuMs()!
    const wall0 = performance.now()
    while (performance.now() - wall0 < windowMs / 2) { /* busy */ }
    const cpu = threadCpuMs()! - cpu0
    ratio = Math.max(ratio, (performance.now() - wall0) / Math.max(cpu, 1e-3))
  }
  if (!(ratio >= 1.5)) return 1
  return Math.min(cap, Math.round(ratio * 10) / 10)
}

/**
 * A real-time deadline a test hands the code under test (a command timeout, a hold, a heartbeat),
 * stretched by the factor this test file measured (tests/setup/load-timeout-scale.ts): as written on
 * a machine that gives the thread its CPU, ten times as long on one that gives it a tenth. Both sides
 * of a race the test sets up stretch alike when both go through it.
 */
export function loadScaled(ms: number): number {
  const scale = (globalThis as { __walnutTimeoutScale?: number }).__walnutTimeoutScale
  return typeof scale === 'number' && Number.isFinite(scale) && scale > 1 ? Math.round(ms * scale) : ms
}
