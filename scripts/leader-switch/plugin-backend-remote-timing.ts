/**
 * The arithmetic of the placed plugin backend rehearsal between two machines (plugin-backend-remote.ts): the heartbeat
 * the relay stand-in writes where it runs (plugin-backend-world.ts), as runs of one machine's own clock, put on one clock
 * with the run's measured clock offset (clocks.ts), and what the checks say of them: whether two machines ever ran the
 * plugin together, and how long it ran on none between a stop and a start. Pure: no file, no clock of its own.
 */

/** How often the relay writes its heartbeat (plugin-backend-world.ts): a run lasts this long after its last beat. */
export const BEAT_PERIOD_MS = 250

/** One run of the plugin on one machine: its generation, process, first and last beat, all on that machine's clock. */
export interface Run { gen: string; pid: number; firstAt: number; lastAt: number }

/** The runs of a machine with its clock put on this computer's (offset: its clock minus this computer's). */
export const onThisClock = (runs: readonly Run[], offsetMs: number): Run[] => runs.map((r) => ({ ...r, firstAt: r.firstAt - offsetMs, lastAt: r.lastAt - offsetMs }))

/** How long two runs were both going (ms, 0 when they never were): a run ends one beat period after its last beat. */
export function overlapMs(a: Run, b: Run): number {
  return Math.max(0, Math.min(a.lastAt + BEAT_PERIOD_MS, b.lastAt + BEAT_PERIOD_MS) - Math.max(a.firstAt, b.firstAt))
}

/** Every pair of a run of `a` and a run of `b` that were going together for more than `boundMs` (the clocks' uncertainty). */
export function overlaps(a: readonly Run[], b: readonly Run[], boundMs: number): Array<{ a: Run; b: Run; ms: number }> {
  const out: Array<{ a: Run; b: Run; ms: number }> = []
  for (const x of a) for (const y of b) { const ms = overlapMs(x, y); if (ms > boundMs) out.push({ a: x, b: y, ms }) }
  return out
}

/** From `stopped`'s end to `started`'s first beat (ms): negative when `started` began before `stopped` ended. */
export const gapMs = (stopped: Run, started: Run): number => started.firstAt - (stopped.lastAt + BEAT_PERIOD_MS)

/** The latest run (by its first beat), or null. */
export const latestRun = (runs: readonly Run[]): Run | null => runs.reduce<Run | null>((best, r) => (!best || r.firstAt > best.firstAt ? r : best), null)

/** Folds one reading of a heartbeat file into the runs seen so far (by generation): the last beat only moves forward. */
export function foldBeat(runs: Map<string, Run>, beat: { gen?: unknown; pid?: unknown; firstAt?: unknown; at?: unknown } | null): void {
  if (!beat || typeof beat.gen !== 'string' || typeof beat.pid !== 'number' || typeof beat.firstAt !== 'number' || typeof beat.at !== 'number') return
  const seen = runs.get(beat.gen)
  if (!seen) runs.set(beat.gen, { gen: beat.gen, pid: beat.pid, firstAt: beat.firstAt, lastAt: beat.at })
  else if (beat.at > seen.lastAt) seen.lastAt = beat.at
}

/** A words list that keeps each change once, in order (the stage words a row shows during a handover). */
export function pushChange(log: string[], words: string): void {
  if (words && log.at(-1) !== words) log.push(words)
}
