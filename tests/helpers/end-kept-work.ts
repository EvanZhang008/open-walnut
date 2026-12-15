/**
 * End the kept work of this process (src/lib/kept-work.ts): what waits to start is cancelled, what
 * runs is waited out. Each test's end runs it (tests/setup/kept-work-end.ts); a teardown that removes
 * a store runs it first (tests/helpers/background-work.ts). No side effects on import.
 */
import { KEPT_WORK_PREFIX, type KeptWork } from '../../src/lib/kept-work.js'

/** How long work already running may take at a test's end before the test fails. */
const RUNNING_MAX_MS = 20_000

/**
 * The real clock and timer, taken at load (a setup file loads this before any test runs): a test
 * that ends with fake timers still on must not hang its end here, nor stop the clock it is judged by.
 */
const now = Date.now
const realSetTimeout = globalThis.setTimeout

function everyKind(): Array<[string, KeptWork]> {
  const g = globalThis as { [k: symbol]: KeptWork | undefined }
  return Object.getOwnPropertySymbols(globalThis)
    .filter((s) => s.description?.startsWith(KEPT_WORK_PREFIX))
    .map((s) => [s.description!.slice(KEPT_WORK_PREFIX.length), g[s]!] as [string, KeptWork])
    .filter(([, w]) => !!w)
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
    if (now() > until) throw new Error(`kept work still ran ${maxMs} ms after this test ended: ${running.map(([n, w]) => `${n} x${w.running.size}`).join(', ')}`)
    await Promise.race([Promise.allSettled(running.flatMap(([, w]) => [...w.running])), new Promise((r) => realSetTimeout(r, 50))])
    // Cancel what the work that ended armed meanwhile.
    for (const [, w] of everyKind()) for (const cancel of [...w.armed.values()]) { cancel(); cancelled++ }
  }
}

