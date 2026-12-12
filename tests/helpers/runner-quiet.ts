/**
 * "The runner has nothing left to do": a wait on the delivery's own background work, for the
 * tests that drive a real SessionRunner and read the queue after it (never a fixed pause).
 *
 * What it waits for, in rounds until nothing is left:
 *  - every queue write started so far has committed (the queue's commit order is FIFO, so one
 *    no-op write behind them ends after them: a row removal or a hand-back a delivery began
 *    without awaiting it is on disk and in the cache);
 *  - every async bus handler that an emit set off has ended;
 *  - every delivery the runner chained for a session (processNext, and the rest of a queue that
 *    deliverRest started) has ended;
 *  - the session's reclaim of lines a process took and never answered (lineReclaimSettled).
 * Timers the product runs (a held send's retry, a deny's short delay) are not waited for.
 */
import { bus } from '../../src/core/event-bus.js'
import { mutateStore } from '../../src/core/session-queue-store.js'

export async function runnerQuiet(runner: unknown, ...sessions: Array<{ lineReclaimSettled(): Promise<void> }>): Promise<void> {
  const chains = (runner as { nextRuns: Map<string, Promise<void>> }).nextRuns
  for (let round = 0; round < 20; round++) {
    await mutateStore(() => undefined)
    await bus.handlersSettled()
    for (const s of sessions) await s.lineReclaimSettled()
    if (chains.size === 0) return
    await Promise.all([...chains.values()])
  }
  throw new Error('the runner still has deliveries chained after 20 rounds')
}

/**
 * Sessions a test built around a fake transport, and the 30 s stall diagnostic a delivery arms on
 * each: it probes `transport.isAlive()`, which a fake does not have, so one that fires after the
 * test ended is an unhandled rejection. A test file collects its sessions here and ends the
 * timers in afterEach.
 */
const opened: object[] = []
export function trackSession<T extends object>(session: T): T { opened.push(session); return session }
export function endStallTimers(): void {
  for (const s of opened.splice(0)) (s as unknown as { clearStallDiagTimer(): void }).clearStallDiagTimer()
}
