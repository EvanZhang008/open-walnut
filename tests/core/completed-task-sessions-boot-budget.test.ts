/**
 * A start's pass over the sessions of every COMPLETE task (task-manager.ts
 * migrateCompletedTaskSessions) holds the loop with no synchronous SQLite call on the session
 * store's file past the loop budget (src/core/sqlite-loop-budget.ts), on stores of a real user's
 * size, and still stops the sessions it finds live.
 *
 * 2026-12-15, the Mac: each of four starts held its loop 73 to 92 ms in one transaction of that
 * pass (the one synchronous call its stall line named). The pass names every session of every
 * COMPLETE task, thousands of them, and read and decoded each row to learn that an earlier pass
 * had stopped it already. It stopped none.
 *
 * This builds the session and task stores at that size (tests/helpers/real-size-home.ts), each
 * session linked by a task, four tasks in five COMPLETE; runs the pass once, as an earlier start
 * did (it stops what the fill left alive); restarts; and judges every outermost SQLite call the
 * next start's pass makes on the session store's file, on the loop thread, by the test clocks
 * (CPU, bytes read): first with no session to stop, as on the Mac, then with a few sessions of
 * COMPLETE tasks live again, which it must stop. No caller may be over the budget: there is no
 * BASELINE here. The guard judged calls, or it proves nothing: it counts them.
 *
 * Linux only (the bytes clock reads /proc/thread-self/io).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

const { ownerStops } = vi.hoisted(() => ({ ownerStops: [] as string[] }))

vi.mock('../../src/constants.js', () => createMockConstants('walnut-completed-task-sessions-boot-budget'))
// Every host's daemon is connected and takes the stop: which sessions the pass stops is the test's to read.
vi.mock('../../src/core/sessions/owner-stop.js', () => ({
  ownerConnection: async () => ({ connected: true }),
  stopThroughOwner: async (row: { claudeSessionId: string }) => { ownerStops.push(row.claudeSessionId); return 'stopped' },
  stopAcpThroughOwner: async () => 'stopped',
}))
vi.mock('../../src/providers/claude-code-session.js', () => ({
  sessionRunner: { markExpectedTeardown: () => () => {} },
}))
vi.mock('../../src/web/terminal/dtach-lifecycle.js', () => ({ conditionalReap: async () => 'kept' }))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../src/core/blocking-calls.js'
import { _countLoopSqliteCallsForTesting, _loopSqliteCountedForTesting, _setLoopSqliteBudgetForTesting } from '../../src/core/sqlite-loop-budget.js'
import { setWalCheckpointsOffLoop } from '../../src/lib/sqlite.js'
import { callsOnFile, longestLoopHold, loopDriver, loopVerdict } from '../helpers/loop-sqlite-verdict.js'
import { fillSessions, fillTasks, SESSION_ROWS } from '../helpers/real-size-home.js'

const driver = loopDriver(/completed-task-sessions-boot-budget\.test/)
/** A pid no process of this machine holds (above the kernel's largest); no stop path may signal it. */
const LIVE_PID = 2 ** 22 + 7
/** How many sessions of COMPLETE tasks are live when the judged pass runs. */
const LIVE = 6

/** The sessions the COMPLETE tasks link, as the pass names them, and the task of each (a live one's row names it, as a real row does). */
let named: string[] = []
const taskOf = new Map<string, string>()
let signals: Array<[number, unknown]> = []

/** A restart: everything in memory is gone, the stores on disk stay. */
async function restart(): Promise<void> {
  const tm = await import('../../src/core/task-manager.js')
  const st = await import('../../src/core/session-tracker.js')
  await tm.taskFollowUpsSettled();
  (await import('../../src/core/task-db.js')).closeDb();
  (await import('../../src/core/session-db.js')).closeDb()
  st._resetSessionTrackerForTesting()
  tm._resetForTesting()
}

beforeAll(async () => {
  if (process.platform !== 'linux') return
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
    signals.push([pid, sig])
    return true
  }) as typeof process.kill)
  const ids = await fillSessions()
  // One session a task, as the one-session-per-task rule leaves a store; the tasks past the last session link none.
  await fillTasks((i) => (i < ids.length ? [ids[i]!] : []))
  const tm = await import('../../src/core/task-manager.js')
  for (const t of await tm.listTasks()) if (t.phase === 'COMPLETE') for (const sid of t.session_ids ?? []) taskOf.set(sid, t.id)
  named = [...taskOf.keys()]
  // Their completions: each stopped every session of its task the fill left alive or holding a pid.
  await (await import('../../src/core/session-tracker.js')).completeTaskSessions(named)
  await restart()
}, 900_000)

afterAll(async () => {
  _resetBlockingCallsForTesting()
  setWalCheckpointsOffLoop(false)
  vi.restoreAllMocks()
  await restart().catch(() => {})
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** Run once, whatever --retry the run was given: a pass over the budget one run in three is over it. */
const RUN_ONCE = { timeout: 300_000, retry: 0 }

describe.skipIf(process.platform !== 'linux')('a start\'s pass over the sessions of COMPLETE tasks, on stores of a real user\'s size', () => {
  it('no synchronous SQLite call on the session store\'s file holds the loop past the budget, and the sessions found live are stopped', RUN_ONCE, async () => {
    const sdb = await import('../../src/core/session-db.js')
    const st = await import('../../src/core/session-tracker.js')
    const tm = await import('../../src/core/task-manager.js')
    // Self-check: the pass names a real store's worth of sessions.
    expect(named.length, 'sessions of COMPLETE tasks').toBeGreaterThan(SESSION_ROWS * 0.7)
    // The start, before the pass: both stores read their full loads off the loop and hold them.
    st.enterSessionStoreServerMode()
    tm.enterTaskStoreServerMode()
    expect((await st.listSessions()).length).toBe(SESSION_ROWS)
    await tm.pluginOnlyTaskIds()
    setWalCheckpointsOffLoop(true)
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ testClocks: true })
    _countLoopSqliteCallsForTesting(sdb.SESSION_DB_PATH)

    // The Mac's starts: an earlier pass stopped every session of a COMPLETE task, and this one finds none to stop.
    ownerStops.length = 0
    signals = []
    const idle = await longestLoopHold(() => driver.drive('the pass, none live', () => tm.migrateCompletedTaskSessions()), () => 'none live')
    expect(idle.result).toBe(0)
    expect(ownerStops).toEqual([])

    // A few sessions of COMPLETE tasks are live, spread over the store (and so over its hosts): they are stopped, and only them. The pass
    // itself leaves each stop owed: it is sent once what was done while this server was away is known (sessions/away-work.ts).
    const live = Array.from({ length: LIVE }, (_, k) => named[Math.floor((k + 0.5) * named.length / LIVE)]!)
    for (const [k, sid] of live.entries()) await st.updateSessionRecord(sid, { process_status: k % 2 ? 'running' : 'idle', pid: LIVE_PID + k, taskId: taskOf.get(sid)! })
    const busy = await longestLoopHold(() => driver.drive('the pass, some live', async () => {
      const stopped = await tm.migrateCompletedTaskSessions()
      await vi.waitFor(() => expect(ownerStops).toHaveLength(LIVE), { timeout: 60_000, interval: 50 })
      return stopped
    }), () => 'some live')
    const judged = _loopSqliteCountedForTesting()
    expect(busy.result).toBe(0)
    expect([...ownerStops].sort()).toEqual([...live].sort())
    for (const sid of live) {
      const row = await st.getSessionByClaudeId(sid)
      expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'expected_teardown' })
      expect(row?.pid).toBeUndefined()
    }
    expect(signals, 'no stop path may signal a pid it read from a record').toEqual([])
    // Self-check: calls on the store's file were seen.
    expect(judged.calls, 'calls counted on the session store\'s file').toBeGreaterThan(0)
    const { problems, report } = loopVerdict(callsOnFile(driver.seenByFile, sdb.SESSION_DB_PATH), {})
    const hold = (h: typeof idle) => ({ holdMs: h.holdMs, cpuHoldMs: h.cpuHoldMs, longest: h.longest })
    console.info(`[completed-task sessions pass] ${JSON.stringify({ named: named.length, noneLive: hold(idle), someLive: { live: LIVE, ...hold(busy) }, judged })}\n${report}`)
    expect(problems, `${problems.join('\n')}\n\n${report}`).toEqual([])
  })
})
