/** Shared by the lost-call tests: a faked sleep ledger, and the rule under test. */
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'
import { armAwake, type AwakeMark } from '../../src/lib/awake-deadline.js'
export { LOST_RESEND_MIN_MS, recoverLostCall } from '../../src/providers/lost-call-follow.js'

/** Both clocks faked from `t0`: `awake` moves both, `sleep` only the wall (a suspend). */
export function armAwakeForTest(t0: number): { awake(ms: number): void; sleep(ms: number): void; mark(): AwakeMark } {
  let wall = t0
  let mono = 1_000
  __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono })
  return { awake(ms) { wall += ms; mono += ms }, sleep(ms) { wall += ms }, mark: () => armAwake() }
}
