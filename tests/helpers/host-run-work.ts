/**
 * A host-run session's work that runs on after the call that started it: a send's task side once
 * the host took the lines (host-judged-send.ts `track`, noteHostSessionSend), a start's task link
 * and hints after its answer (host-judged-runner.ts `detach`). Its caller never awaits it, so it
 * outlives the test that started it and reads and writes the store of the test after, unless the
 * teardown waits for it before the store goes (tests/providers/host-run-work-teardown-guard.test.ts).
 */
import { _settleHostJudgedSendForTesting } from '../../src/providers/host-judged-send.js'
import { hostStartWorkIdle } from '../../src/providers/host-judged-runner.js'

/** Wait until no host-run send, release, take-back or start work of this process still runs. */
export async function settleHostRunWork(): Promise<void> {
  await _settleHostJudgedSendForTesting()
  await hostStartWorkIdle()
}
