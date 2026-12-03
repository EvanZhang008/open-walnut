// A test's whole-run timeout (testTimeout, hookTimeout and every explicit `it(..., ms)`) stretches
// by the share of a CPU this worker gets right now. 2026-12-03, with 48 spinning processes on a
// 48 CPU host: a thread got a fifth to a fourteenth of a CPU, heavy e2e tests ran about 8x slower,
// and task_move, git-compaction and the host-judged cluster failed on their 60 to 120 s timeouts
// while every step they took was correct. The timeout says how long the work may take on a
// machine that runs it; on a machine that runs a tenth of it, it gets ten times as long.
//
// The factor is measured, never read from a setting: a 40 ms busy loop timed on the wall clock
// and on this thread's CPU clock (wall / CPU: 1 idle, 5 to 9 under that load, capped at 10). It is set on
// globalThis, where the patched @vitest/runner (patches/@vitest%2Frunner@3.2.4.patch, withTimeout)
// reads it as each test and hook is collected. It is the last setup file (the exec guard and the
// runtime dir must come first): the few hooks the setup files before it declare keep their own
// timeouts, every test file's are stretched. A reading is shared by the files of the next 5 s.
// vi.waitFor, expect.poll and teardownTimeout are not stretched: a deadline a test hands the code
// under test goes through loadScaled (tests/helpers/load-timeout-scale.ts).
import { loadTimeoutScale } from '../helpers/load-timeout-scale.js'

const g = globalThis as { __walnutTimeoutScale?: number }
g.__walnutTimeoutScale = loadTimeoutScale()
