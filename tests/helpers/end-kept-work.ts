/**
 * End the kept work of this process (src/lib/kept-work.ts): what waits to start is cancelled, what
 * runs is waited out. Each test's end runs it (tests/setup/kept-work-end.ts); a teardown that removes
 * a store runs it first (tests/helpers/background-work.ts). No side effects on import.
 */
import { KEPT_WORK_PREFIX, type KeptWork } from '../../src/lib/kept-work.js'

/**
 * How long work already running may take at a test's end before the test fails. Below every
 * hookTimeout a config sets (the quick tier's 15 s is the smallest) and vitest's default (10 s), so a
 * slow end fails here, naming the work, never as the hook's own timeout
 * (tests/providers/host-run-work-teardown-guard.test.ts reads the configs).
 */
export const RUNNING_MAX_MS = 8_000

/**
 * The real clock and timer, taken at load (a setup file loads this before any test runs): a test
 * that ends with fake timers still on must not hang its end here, nor stop the clock it is judged by.
 */
const now = Date.now
const realSetTimeout = globalThis.setTimeout

/** The same real clock, for the other settles a teardown runs (tests/helpers/background-work.ts). */
export const realClock = { now, sleep: (ms: number) => new Promise<void>((r) => realSetTimeout(r, ms)) }

function everyKind(): Array<[string, KeptWork]> {
  const g = globalThis as { [k: symbol]: KeptWork | undefined }
  return Object.getOwnPropertySymbols(globalThis)
    .filter((s) => s.description?.startsWith(KEPT_WORK_PREFIX))
    .map((s) => [s.description!.slice(KEPT_WORK_PREFIX.length), g[s]!] as [string, KeptWork])
    .filter(([, w]) => !!w)
}

/** No kept work of any kind waits to start or runs. */
export function keptWorkIdle(): boolean {
  return everyKind().every(([, w]) => w.armed.size === 0 && w.running.size === 0)
}

/** Cancel the kept work still waiting to start, then wait out what runs; how many were cancelled. */
export async function endKeptWork(maxMs = RUNNING_MAX_MS): Promise<number> {
  let cancelled = 0
  for (const [, w] of everyKind()) for (const cancel of [...w.armed.values()]) { cancel(); cancelled++ }
  const until = now() + maxMs
  // Work that ends may start more (a read that runs again after it): until none runs.
  for (;;) {
    const running = everyKind().filter(([, w]) => w.running.size > 0)
    if (running.length === 0) return cancelled
    if (now() > until) {
      const named = running.map(([n, w]) => {
        const from = [...new Set([...w.running].map((p) => w.origin?.get(p) ?? 'unknown'))]
        return `${n} x${w.running.size} (set off by ${from.join(' | ')})`
      })
      // Forgotten here, so the end of every test after this one does not wait on them again and fail too.
      for (const [, w] of running) w.running.clear()
      throw new Error(`kept work still ran ${maxMs} ms after this test ended: ${named.join(', ')}`)
    }
    await Promise.race([Promise.allSettled(running.flatMap(([, w]) => [...w.running])), new Promise((r) => realSetTimeout(r, 50))])
    // Cancel what the work that ended armed meanwhile.
    for (const [, w] of everyKind()) for (const cancel of [...w.armed.values()]) { cancel(); cancelled++ }
  }
}

