/**
 * Where a slow async handler spent its time: each `mark(name)` records the ms since the previous
 * mark (or the start) under that name, adding up when the same name is marked again. `slow(ms)`
 * answers the steps only when the whole took at least `ms`, so a caller logs one line for the slow
 * ones and nothing for the rest. A handler that waits on a lock, a file or another task shows which
 * step held it; the event-loop stall lines only show the loop's own blocking.
 */
export interface StepClock {
  mark(name: string): void
  /** The steps and the total when the total is at least `ms`, else undefined. */
  slow(ms: number): { totalMs: number; steps: Record<string, number> } | undefined
}

export function stepClock(now: () => number = () => performance.now()): StepClock {
  const start = now()
  let last = start
  const steps: Record<string, number> = {}
  return {
    mark(name) {
      const t = now()
      steps[name] = (steps[name] ?? 0) + Math.round(t - last)
      last = t
    },
    slow(ms) {
      const totalMs = Math.round(now() - start)
      if (totalMs < ms) return undefined
      const tail = Math.round(now() - last)
      return { totalMs, steps: tail > 0 ? { ...steps, rest: tail } : { ...steps } }
    },
  }
}
