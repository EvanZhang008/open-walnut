/**
 * The server's first load of the task store (task-manager.ts, the boot load) holds no synchronous
 * SQLite call on the loop thread past the loop budget (src/core/sqlite-loop-budget.ts), and the loop
 * no longer than BOOT_LOAD_CPU_HOLD_MS at once, on a store of the size that showed it, its file cold
 * as a start finds it.
 *
 * 2026-12-13, a host's restart: the boot's one `SELECT * FROM tasks` (8,853 rows, 35 MB of text)
 * held the loop 4,309 ms before the server listened, off the CPU (785 ms on the CPU in a 5,607 ms
 * hold): the pages came from storage. The rows are now read on a worker thread and decoded on the
 * loop in slices. This drives that boot load as the server does (armed at startServer's top, then
 * the first boot step that reads tasks: server.ts's one-tree step reads the list), on a host replica as
 * there (a leader's boot runs more before it: the open's timestamp backfill and the init's migrations,
 * not this test's subject), with the blocking-call ledger judging every outermost SQLite call on this
 * thread by the test clocks (CPU, bytes read, bytes fetched from storage), and the longest turn of the
 * loop judged on the loop thread's CPU time (load elsewhere on the runner does not move it).
 *
 * Linux only: the clocks read /proc/thread-self/io, and the file is dropped from the OS cache with
 * posix_fadvise (tests/helpers/real-size-home.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-boot-load-budget'))

import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../src/core/blocking-calls.js'
import { _setLoopSqliteBudgetForTesting, _setLoopSqliteStorageClockForTesting } from '../../src/core/sqlite-loop-budget.js'
import { setWalCheckpointsOffLoop } from '../../src/lib/sqlite.js'
import { longestLoopHold, loopDriver, loopVerdict } from '../helpers/loop-sqlite-verdict.js'
import { _resetServerRoleForTesting } from '../../src/core/server-role.js'
import { evictFromOsCache, fillMeasuredTaskStore, MEASURED_TASK_ROWS, MEASURED_TASK_TEXT_CHARS } from '../helpers/real-size-home.js'

/**
 * The most CPU the loop thread may spend between two turns during the load. The in-place load held
 * it 186 ms of CPU in one SQLite call; one 35 MB message from the worker took 81 to 132 ms of wall
 * time to decode. With the rows in parts and the decode in slices, a turn is a few ms.
 */
const BOOT_LOAD_CPU_HOLD_MS = 40

const { drive, seen } = loopDriver(/task-store-boot-load-budget\.test/)
let written = 0

beforeAll(async () => {
  if (process.platform !== 'linux') return
  // The store of the restart that showed it: 8,853 tasks holding 35 MB of text.
  written = await fillMeasuredTaskStore()
  setWalCheckpointsOffLoop(true)
}, 600_000)

afterAll(() => {
  _resetBlockingCallsForTesting()
  _setLoopSqliteStorageClockForTesting(null)
  setWalCheckpointsOffLoop(false)
})

/** A restart, then the boot's load with the ledger on, its file cold: the over-budget report, the tasks, the longest hold. */
async function bootLoad(label: string): Promise<{ tasks: number; holdMs: number; cpuHoldMs: number }> {
  const tm = await import('../../src/core/task-manager.js')
  const taskDb = await import('../../src/core/task-db.js')
  // A restart: a new connection and an empty cache, the file and its WAL not in the OS cache.
  taskDb.closeDb()
  tm._resetForTesting()
  const file = taskDb.TASK_DB_PATH
  expect(await evictFromOsCache([file, `${file}-wal`]), 'the OS cache could not be emptied on this filesystem (tmpfs?)').toBe(true)
  _setLoopSqliteStorageClockForTesting()
  const { log } = await import('../../src/logging/index.js')
  const info = vi.spyOn(log.task, 'info')
  try {
    const startedAt = performance.now()
    // As the server: armed at the top of startServer, then the first boot step that reads tasks.
    const { result: tasks, holdMs, cpuHoldMs } = await longestLoopHold(() => drive(label, async () => {
      tm.enterTaskStoreServerMode()
      return (await tm.listTasks()).length
    }))
    const offThread = info.mock.calls.find((c) => c[0] === 'task store loaded off the loop thread')?.[1]
    const stats = tm._storeStatsForTesting()
    console.log(`[boot load, ${label}] ${tasks} tasks, ${(fs.statSync(file).size / 1e6).toFixed(1)} MB file, ${Math.round(performance.now() - startedAt)} ms in all, longest loop hold ${holdMs} ms wall, ${cpuHoldMs} ms of loop CPU, loads in place ${stats.inPlaceLoads}, off thread ${stats.offThreadLoads}: ${JSON.stringify(offThread ?? null)}`)
    return { tasks, holdMs, cpuHoldMs }
  } finally {
    info.mockRestore()
    _setLoopSqliteStorageClockForTesting(null)
  }
}

describe.skipIf(process.platform !== 'linux')('the task store\'s boot load, on a store of the size that held the loop', () => {
  beforeAll(() => {
    expect(written).toBeGreaterThan(MEASURED_TASK_TEXT_CHARS * 0.97)
    expect(written).toBeLessThan(MEASURED_TASK_TEXT_CHARS * 1.03)
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ testClocks: true })
  })

  it('a host replica (the restart that showed it): no synchronous SQLite call on the loop over the budget', async () => {
    process.env.WALNUT_HOST_SERVER = '1'
    _resetServerRoleForTesting()
    let cpuHoldMs = 0
    try {
      const run = await bootLoad('replica boot')
      expect(run.tasks).toBe(MEASURED_TASK_ROWS)
      cpuHoldMs = run.cpuHoldMs
    } finally {
      delete process.env.WALNUT_HOST_SERVER
      _resetServerRoleForTesting()
    }
    const replica = new Map([...seen].filter(([, o]) => o.family === 'replica boot'))
    const { problems, report } = loopVerdict(replica, {})
    console.log(report)
    expect(problems).toEqual([])
    expect(cpuHoldMs, 'the loop thread\'s CPU between two of its turns during the load').toBeLessThan(BOOT_LOAD_CPU_HOLD_MS)
  }, 300_000)
})
