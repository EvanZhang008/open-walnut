/**
 * The work code under test starts and never awaits, ended before a test's teardown removes the store:
 *   - a host-run session's send task side once the host took the lines (host-judged-send.ts `track`,
 *     noteHostSessionSend) and a start's task link after its answer (host-judged-runner.ts `detach`);
 *   - every kind of kept work (src/lib/kept-work.ts): a runner's drain after an ACP attach, a turn's
 *     chat read, cancelled while they wait and waited out while they run.
 * Left running, it reads and writes the store as the teardown removes it ("session-db open failed
 * ... disk I/O error") or the store of the test after (tests/providers/host-run-work-teardown-guard.test.ts).
 */
import { _settleHostJudgedSendForTesting } from '../../src/providers/host-judged-send.js'
import { hostStartWorkIdle } from '../../src/providers/host-judged-runner.js'
import { endKeptWork, keptWorkIdle, realClock, RUNNING_MAX_MS } from './end-kept-work.js'

/** The longest the settles together may take: below the smallest hookTimeout of any config (15 s). */
export const SETTLE_MAX_MS = 12_000

/**
 * Wait until none of that work runs or waits any more. One kind's work may set off another's (a
 * send's task side arms a read), so the settles go round until a round finds none, on the real
 * clock taken at load (a test that ends with fake timers on does not hang it).
 */
export async function settleBackgroundWork(maxMs = SETTLE_MAX_MS): Promise<void> {
  const until = realClock.now() + maxMs
  const left = (): number => Math.max(1, until - realClock.now())
  for (;;) {
    const sends = await _settleHostJudgedSendForTesting(Math.min(5_000, left()), realClock)
    const starts = await hostStartWorkIdle(left(), realClock)
    const kept = !keptWorkIdle()
    await endKeptWork(Math.min(RUNNING_MAX_MS, left()))
    if (!sends && !starts && !kept) return
    if (realClock.now() > until) throw new Error(`background work still ran ${maxMs} ms after this test ended`)
  }
}
