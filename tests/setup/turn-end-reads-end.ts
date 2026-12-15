/**
 * A test ends with no chat read of thread-answers.ts left for the next one (src/core/org/turn-end-reads.ts).
 *
 * The class (2026-12-15): a turn's end arms a read of the node's chat that runs 1.5 s after the
 * result. The last turn of one test armed it, and it ran inside the next test of the same server,
 * after that test's first turn, filing an answer the test checked was not filed yet
 * (reply-card-queued-questions-host.test.ts, red in 3 of 9 container batch runs at load 69 to 103).
 * Here every test's end drops the reads still waiting (what a test does not wait for is not part of
 * it) and waits out those running, in any file, however its server is started. It runs after the
 * file's own afterEach hooks (vitest's default hook order "stack" runs this file's hook, registered
 * first, last). A test that needs a turn's read waits for it itself (thread-answers.ts turnEndRead).
 *
 * Read through the module's globalThis key, so this file imports nothing of the app.
 */
import { afterEach } from 'vitest'

const KEY = Symbol.for('open-walnut.turnEndReads')
/** How long a read already running may take at a test's end before the test fails. */
const RUNNING_MAX_MS = 20_000

interface TurnEndReads { armed: Set<ReturnType<typeof setTimeout>>; running: Set<Promise<unknown>> }

/** Drop the turn-end reads still waiting, then wait out the running ones; how many were dropped. */
export async function endTurnEndReads(maxMs = RUNNING_MAX_MS): Promise<number> {
  const reads = (globalThis as { [k: symbol]: TurnEndReads | undefined })[KEY]
  if (!reads) return 0
  const dropped = reads.armed.size
  for (const t of reads.armed) clearTimeout(t)
  reads.armed.clear()
  const until = Date.now() + maxMs
  // A read that ends may start another (a turn ended while it ran): until none runs.
  while (reads.running.size > 0) {
    if (Date.now() > until) throw new Error(`${reads.running.size} chat read(s) of thread-answers.ts still ran ${maxMs} ms after this test ended`)
    await Promise.race([Promise.allSettled([...reads.running]), new Promise((r) => setTimeout(r, 50))])
  }
  return dropped
}

afterEach(async () => { await endTurnEndReads() })
