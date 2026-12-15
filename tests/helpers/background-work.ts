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
import { endKeptWork } from './end-kept-work.js'

/** Wait until none of that work runs or waits any more. */
export async function settleBackgroundWork(): Promise<void> {
  await _settleHostJudgedSendForTesting()
  await hostStartWorkIdle()
  await endKeptWork()
}
