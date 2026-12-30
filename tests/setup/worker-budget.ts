/**
 * THE machine-wide worker budget — single source of truth for every vitest tier.
 *
 * Too many test workers can exhaust memory and crash the whole machine. Per-run
 * caps are NOT enough: if one `npm test` fans out into parallel tier processes,
 * each has its own worker pool and its own multi-GB heaps, so the real limit is
 * the tier count multiplied by the configured `maxWorkers`.
 *
 * The rule: no more than `maxWorkers()` worker processes machine-wide, EVER,
 * regardless of tier count, run count, or how many agent sessions are active.
 * Three independent layers enforce it, so no single bypass defeats the budget:
 *
 *   1. This module → `test.maxWorkers` in every vitest.*.config.ts.
 *   2. scripts/test-parallel.mjs runs tiers SEQUENTIALLY, so the tier count can
 *      never multiply the budget.
 *   3. tests/setup/test-gate.ts admits ONE run group machine-wide, so a second
 *      agent session queues instead of doubling the budget.
 *
 * Deliberately conservative: 1 worker × 2GB heap ≈ 2GB peak. Tests take longer;
 * that is the right trade — a crashed machine costs far more than a slow suite.
 * A development machine also runs other programs, such as the prod server on
 * :3456, simulators and browsers, and many test files spawn REAL servers/daemons
 * whose memory sits outside any V8 heap cap.
 *
 * The default is 1 vitest worker machine-wide: with 2, concurrent agent sessions
 * plus real spawned servers/daemons outside the heap cap can exceed the memory
 * of the machine.
 *
 * One-off override on an idle machine only: WALNUT_TEST_WORKERS=2 npm test
 */

import { assertMacBrakes } from './mac-brakes.js'
import { assertNoMachineHold } from '../../src/lib/machine-hold.js'

/** Hard ceiling — no override may exceed this. */
const ABSOLUTE_MAX = 2

/** Worker processes allowed concurrently, machine-wide. */
export function maxWorkers(): number {
  // A Mac run with a brake off (CI, WALNUT_TEST_WORKERS > 1, --maxWorkers > 1) stops here.
  assertMacBrakes()
  // A machine on hold, or in its quiet night, starts no vitest run (src/lib/machine-hold.ts).
  assertNoMachineHold()
  // CI runners are isolated single-purpose machines — no shared-box risk.
  if (process.env.CI) return 4
  const n = Number(process.env.WALNUT_TEST_WORKERS)
  if (Number.isFinite(n) && n > 0) return Math.min(Math.floor(n), ABSOLUTE_MAX)
  return 1
}

/** Per-worker V8 heap cap. An uncapped worker can grow to several GB of RSS. */
/**
 * The e2e files share one test home (tests/setup/global-setup.ts) and its instance
 * lock, so two of them in parallel workers refuse each other with InstanceLockError.
 * CI runs that tier with --maxWorkers=1; this keeps every other run (CI=1 in a dev
 * container, a focus run naming e2e files) the same.
 */
export const E2E_MAX_WORKERS = 1

/** A focus run naming any tests/e2e file takes the e2e tier's one worker. */
export function namesE2eFiles(argv: readonly string[] = process.argv): boolean {
  return argv.some((a) => /(^|\/)tests\/e2e(\/|$)/.test(a))
}

export function workerExecArgv(): string[] {
  const mb = Number(process.env.WALNUT_TEST_WORKER_HEAP_MB)
  const heap = Number.isFinite(mb) && mb >= 512 ? Math.floor(mb) : 2048
  return [`--max-old-space-size=${heap}`]
}
