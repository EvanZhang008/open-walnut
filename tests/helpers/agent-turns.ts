/**
 * Before a test's server stops: every agent turn the test started has ended.
 *
 * The agent turn queue (src/web/agent-turn-queue.ts) is one per process, not per server. A turn
 * still running when its server stops and the test clears the bus never ends, and it keeps its
 * agent's slot, so every later test of the file waits behind it and runs out of time (2026-12-17:
 * one slow boot in tests/web/routes/api-v1-lane-activity.test.ts failed 13 tests after it). A turn
 * the fake runner answers ends in well under a second; one that never does fails here, in the test
 * that left it, and names what it holds.
 */
import { getQueueStatus } from '../../src/web/agent-turn-queue.js'

export async function settleAgentTurns(withinMs = 10_000): Promise<void> {
  const end = Date.now() + withinMs
  for (;;) {
    const q = getQueueStatus()
    if (q.active === 0 && q.queued === 0) return
    if (Date.now() > end) {
      throw new Error(`an agent turn still runs as this test ends (${q.active} running, ${q.queued} queued): `
        + 'it would hold the agent slot for every later test of the file')
    }
    await new Promise((r) => setTimeout(r, 20))
  }
}
