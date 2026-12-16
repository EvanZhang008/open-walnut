/**
 * The budget of a host's session side's bulk work (at its start, its emitter's whole rows, its fact
 * log's read and its compaction's text; and the read of its own rows whole, host-boot.ts
 * ownSessionRows, at the start and after it: a resync, a leader link's rows, the judged lines, the
 * stale sweep): 8 ms a turn. Not the process's shared 4 ms budget
 * (loop-budget.ts sharedLoopBudget): in 4 ms a turn the emitter's start of 872 rows took 24 to 27
 * turns, each behind the turn's other work, and with 3 ms of other work a turn it took 229 to 310 ms,
 * against 101 to 255 ms in one turn of 88 to 109 ms before the slices. Not 16 ms: the longest turn of
 * the loop then came to 32 to 37 ms, past the 25 ms the slow guard holds it to
 * (tests/core/session-channel/host-start-loop.test.ts). 2026-12-15, the busy dev host's rows.
 */
import { createLoopBudget, type LoopBudget } from '../../providers/loop-budget.js'

export const START_SLICE_MS = 8
export const startLoopBudget: LoopBudget = createLoopBudget(START_SLICE_MS)
