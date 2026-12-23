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
 * A server's reloads after the boot load read only the rows changed since the cache's position, from
 * the change log (task-manager.ts planCatchUp); past CATCH_UP_IN_PLACE_ABOVE_ROWS rows changed, every
 * row in place, as before the log. The Mac's server log of 2026-12-15 has 13 reloads that read the
 * table on the loop (3,928 ms in all, the longest 879 ms), after another connection's commit or a
 * write that dropped the cache. A leader's reload, warm, is judged here too, on its work: the rows
 * each statement on the loop returns, the statements a reload runs, and the bytes each call reads
 * (the loop budget's clock): after a commit of one row, of the threshold's rows, of one row more,
 * and of every row (the load in place, no more work than before the log).
 *
 * Linux only: the clocks read /proc/thread-self/io, and the file is dropped from the OS cache with
 * posix_fadvise (tests/helpers/real-size-home.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../helpers/mock-constants.js'
import Database from '../../src/lib/sqlite.js'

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

  it('a leader\'s reload after another connection\'s commit: one row and CATCH_UP_IN_PLACE_ABOVE_ROWS rows from the change log, at most 16 rows a statement and no SQLite call on the loop over the budget; one row more and every row in place, with no more work than before the log', async () => {
    const tm = await import('../../src/core/task-manager.js')
    const taskDb = await import('../../src/core/task-db.js')
    // A leader's start and its boot load (judged cold above, on a replica).
    taskDb.closeDb()
    tm._resetForTesting()
    tm.enterTaskStoreServerMode()
    const id = (await tm.listTasks())[0]!.id
    const other = (sql: string, ...args: unknown[]) => {
      const db = new Database(taskDb.TASK_DB_PATH)
      try { db.prepare(sql).run(...args) } finally { db.close() }
    }
    // The rows each statement the shared handle prepares from now on returns, by its SQL.
    const shared = taskDb.getDb()!
    const prepare = shared.prepare.bind(shared)
    let calls: { sql: string; rows: number }[] = []
    vi.spyOn(shared, 'prepare').mockImplementation(((sql: string) => {
      const stmt = prepare(sql)
      const all = stmt.all.bind(stmt)
      const get = stmt.get.bind(stmt)
      stmt.all = ((...args: unknown[]) => { const rows = all(...(args as [])); calls.push({ sql, rows: rows.length }); return rows }) as typeof stmt.all
      stmt.get = ((...args: unknown[]) => { const row = get(...(args as [])); calls.push({ sql, rows: row === undefined ? 0 : 1 }); return row }) as typeof stmt.get
      return stmt
    }) as typeof shared.prepare)
    const reload = async (label: string) => {
      const before = tm._storeStatsForTesting()
      calls = []
      const { result, holdMs, cpuHoldMs } = await longestLoopHold(() => drive(label, async () => (await tm.getTask(id)).title))
      const after = tm._storeStatsForTesting()
      console.log(`[reload, ${label}] longest loop hold ${holdMs} ms wall, ${cpuHoldMs} ms of loop CPU, ${calls.length} statements returning ${calls.reduce((n, c) => n + c.rows, 0)} rows, stats ${JSON.stringify(after)}`)
      const taskRows = calls.filter((c) => /^SELECT \* FROM tasks\b/.test(c.sql))
      return {
        result, calls: [...calls], taskRows, reused: after.reusedRows - before.reusedRows, compared: after.comparedRows - before.comparedRows,
        ways: { caughtUp: after.catchUps - before.catchUps, inPlace: after.inPlaceLoads - before.inPlaceLoads, offThread: after.offThreadLoads - before.offThreadLoads },
      }
    }
    const many = tm.CATCH_UP_IN_PLACE_ABOVE_ROWS
    // Rows spread over the table (the first by id: ids are random, so are their rowids), as real changes are.
    const changeRows = (n: number, value: string) => other('UPDATE tasks SET summary = ? WHERE id IN (SELECT id FROM tasks ORDER BY id LIMIT ?)', value, n)

    other('UPDATE tasks SET title = ? WHERE id = ?', 'from another process', id)
    const one = await reload('leader reload, one row')
    changeRows(many, 'the threshold')
    const atThreshold = await reload('leader reload, the threshold of rows')
    changeRows(many + 1, 'one row past the threshold')
    const past = await reload('in place, one row past the threshold')
    changeRows(MEASURED_TASK_ROWS, 'every row')
    const every = await reload('in place, every row')

    expect(one.result).toBe('from another process')
    expect(every.result).toBe('from another process')
    // From the change log: the rows it names read again, at most CATCH_UP_STATEMENT_ROWS (16) a statement.
    expect(one.ways).toEqual({ caughtUp: 1, inPlace: 0, offThread: 0 })
    expect(atThreshold.ways).toEqual({ caughtUp: 1, inPlace: 0, offThread: 0 })
    for (const r of [one, atThreshold]) expect(Math.max(...r.taskRows.map((c) => c.rows))).toBeLessThanOrEqual(16)
    expect(one.taskRows.reduce((n, c) => n + c.rows, 0)).toBe(1)
    expect(atThreshold.taskRows.reduce((n, c) => n + c.rows, 0)).toBe(many)
    expect(atThreshold.taskRows.length).toBe(Math.ceil(many / 16))
    expect(one.reused).toBe(MEASURED_TASK_ROWS - 1)
    expect(atThreshold.reused).toBe(MEASURED_TASK_ROWS - many)
    // One row past it: in place, the rows the log names decoded, the others kept with no compare.
    expect(past.ways).toEqual({ caughtUp: 0, inPlace: 1, offThread: 0 })
    expect({ reused: past.reused, compared: past.compared }).toEqual({ reused: MEASURED_TASK_ROWS - many - 1, compared: 0 })
    // Every row: the load in place as before the log (one read of every row, the registry's three
    // tables), and four one-row reads more (the plan's mark, its trigger check and its count of the
    // rows among the newest entries, the load's mark).
    expect(every.ways).toEqual({ caughtUp: 0, inPlace: 1, offThread: 0 })
    expect({ reused: every.reused, compared: every.compared }).toEqual({ reused: 0, compared: 0 })
    expect(every.taskRows).toEqual([{ sql: 'SELECT * FROM tasks', rows: MEASURED_TASK_ROWS }])
    const beforeTheLog = 1 + 3
    expect(every.calls.length).toBeLessThanOrEqual(beforeTheLog + 4)
    expect(every.calls.filter((c) => !/^SELECT \* FROM tasks$|^SELECT .* FROM (task_projects|task_groups|custom_tiers)\b/.test(c.sql)).every((c) => c.rows <= 1)).toBe(true)
    const reloads = new Map([...seen].filter(([, o]) => o.family.startsWith('leader reload')))
    const { problems, report } = loopVerdict(reloads, {})
    console.log(report)
    expect(problems).toEqual([])
  }, 300_000)
})
