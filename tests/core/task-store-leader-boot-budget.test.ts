/**
 * A leader's start (the Mac's, after every deploy) holds the loop thread with no synchronous SQLite
 * call of the task store past the loop budget (src/core/sqlite-loop-budget.ts), from startServer
 * to listening, on a task store of the measured size, its file cold as a start finds it and a WAL
 * the last server left behind.
 *
 * 2026-12-13, a real startServer on a store of 8,853 tasks (35 MB of text), before: the open's
 * timestamp backfill held the loop 0.8 to 1.1 s (a scan of the table, 4.5 MB from storage), the
 * open's WAL truncation 28 to 341 ms, the JSON migration's row count 12 to 28 ms (the whole id
 * index), the projects seed's transaction 49 to 132 ms (a scan for the tasks' projects), and the tag
 * repair and the Inbox migration's plan scanned the table too (cheap only while the backfill had just
 * read its pages: they take each other's place). The store's own first load is off the loop (the
 * boot load, tests/core/task-store-boot-load-budget.test.ts).
 *
 * This runs the server's real start, with the blocking-call ledger judging every outermost SQLite
 * call on this thread by the test clocks (CPU, bytes read, bytes fetched from storage). Every call on
 * the task store's database file is judged, whatever its caller (an anonymous callback under the
 * file lock is named for the lock's frame: by caller name the seed's transaction, 763% of the budget,
 * went unjudged). The start's row repairs' rewrite (1,551 rows owed here) is judged by its count of
 * transactions (63, so 25 rows each), the bytes each reads and fetches from storage, and every batch
 * but its heaviest on every clock. 2026-12-13: its first batch spent 7.7 to 14.3 ms of loop CPU
 * against at most 4.1 ms for each of the 62 after it, on the first run of its path (624 page faults
 * against about 100; 0.1 ms of it in the kernel). Every other call on the file is judged on all
 * three clocks. The calls on other files, and the longest turn of the loop, are reported.
 *
 * The store is as a server that ran before the restart leaves it: its tasks' user statuses derived
 * (src/core/user-status-sync.ts). Without that, the start's first status pass wrote 374 to 450 rows of
 * this synthetic store during the start, one write section each, and one of them on a cold page
 * fetched 116 KB from storage inside the window, one run in five (2026-12-14). A real start wrote 17
 * after listening (the Mac, 2026-12-14). So the pass writing any row before listening fails here by
 * name.
 *
 * Linux only: the clocks read /proc/thread-self/io, and the file is dropped from the OS cache with
 * posix_fadvise (tests/helpers/real-size-home.ts).
 */
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-leader-boot-budget'))

import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../src/core/blocking-calls.js'
import { _setLoopSqliteBudgetForTesting, _setLoopSqliteStorageClockForTesting, LOOP_SQLITE_READ_BUDGET_BYTES, LOOP_SQLITE_STORAGE_BUDGET_BYTES } from '../../src/core/sqlite-loop-budget.js'
import { longestLoopHold, loopDriver, loopVerdict } from '../helpers/loop-sqlite-verdict.js'
import { evictFromOsCache, fillMeasuredTaskStore, MEASURED_TASK_ROWS, MEASURED_TASK_TEXT_CHARS } from '../helpers/real-size-home.js'

const { drive, seenByFile } = loopDriver(/task-store-leader-boot-budget\.test/)
/** A call on the task store's database file: the file its connection names, resolved, is the store's. */
const sameFile = (a: string, b: string) => { try { return fs.realpathSync(a) === fs.realpathSync(b) } catch { return false } }
/** The row repairs' rewrite, one transaction a batch (task-db.ts repairOwedRows). */
const THE_REWRITE = /^(?:backfillTimestampRows|normalizeTagRows) task-db\.ts on /
/**
 * Rows an older build or a bulk sync path left with NULL timestamps, for the start's repair to
 * rewrite: as many as the store held when that was found (2026-08-20: 1,551 rows with NULL created_at).
 */
const ROWS_OWING_REPAIR = 1_551
let written = 0

beforeAll(async () => {
  if (process.platform !== 'linux') return
  written = await fillMeasuredTaskStore()
}, 600_000)

afterAll(async () => {
  const { stopServer } = await import('../../src/web/server.js')
  await stopServer()
  _resetBlockingCallsForTesting()
  _setLoopSqliteStorageClockForTesting(null)
}, 60_000)

describe.skipIf(process.platform !== 'linux')('a leader\'s start, on a task store of the measured size', () => {
  // Run once, whatever --retry the run was given (main's CI runs the slow tier with --retry=2): a start over the budget one run in three is over it.
  it('no synchronous SQLite call of the task store on the loop over the budget, startServer to listening', { timeout: 300_000, retry: 0 }, async () => {
    expect(written).toBeGreaterThan(MEASURED_TASK_TEXT_CHARS * 0.97)
    expect(written).toBeLessThan(MEASURED_TASK_TEXT_CHARS * 1.03)
    const tm = await import('../../src/core/task-manager.js')
    const taskDb = await import('../../src/core/task-db.js')
    const { startServer } = await import('../../src/web/server.js')
    const Database = (await import('../../src/lib/sqlite.js')).default
    // The statuses as the last server left them, derived.
    const { syncUserStatuses } = await import('../../src/core/user-status-sync.js')
    expect(await syncUserStatuses(null)).toBeGreaterThan(0)
    const statuses = (db: { prepare: (sql: string) => { all: () => unknown[] } }) => new Map((db.prepare("SELECT id, json_extract(payload, '$.user_status') AS s FROM tasks").all() as { id: string; s: string | null }[]).map((r) => [r.id, r.s]))
    // A restart: a new connection and an empty cache, the file and its WAL not in the OS cache, rows an
    // older build left for the start's repair, and a WAL the last server left behind (a process killed
    // before its checkpoint: another connection, still open and idle, keeps the close from emptying it).
    const derived = statuses(taskDb.getDb()!)
    taskDb.closeDb()
    tm._resetForTesting()
    const file = taskDb.TASK_DB_PATH
    const older = new Database(file)
    try {
      older.prepare(`UPDATE tasks SET created_at = NULL, updated_at = NULL WHERE rowid IN (SELECT rowid FROM tasks WHERE rowid % 5 = 0 LIMIT ${ROWS_OWING_REPAIR})`).run()
      expect((older.prepare('SELECT COUNT(*) AS n FROM tasks WHERE created_at IS NULL').get() as { n: number }).n).toBe(ROWS_OWING_REPAIR)
    } finally {
      older.close()
    }
    const killed = new Database(file)
    let killedOpen = true
    const closeKilled = () => { if (killedOpen) { killedOpen = false; killed.close() } }
    onTestFinished(closeKilled)
    killed.exec('PRAGMA wal_autocheckpoint = 0')
    const touch = killed.prepare('UPDATE tasks SET updated_at = updated_at WHERE rowid = ?')
    killed.transaction(() => { for (let id = 1; id <= MEASURED_TASK_ROWS; id += 7) touch.run(id) })()
    const walBytes = fs.statSync(`${file}-wal`).size
    expect(await evictFromOsCache([file, `${file}-wal`]), 'the OS cache could not be emptied on this filesystem (tmpfs?)').toBe(true)
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ testClocks: true })
    _setLoopSqliteStorageClockForTesting()
    const { log } = await import('../../src/logging/index.js')
    const stalls: unknown[] = []
    const warn = log.web.warn.bind(log.web)
    const spy = vi.spyOn(log.web, 'warn').mockImplementation((msg: string, data?: unknown) => {
      if (String(msg).startsWith('event-loop stall')) stalls.push(data)
      return warn(msg, data as never)
    })
    const opened = vi.spyOn(log.task, 'info')
    const startedAt = performance.now()

    // The hold includes the modules a first start imports (in vitest each is transformed then): reported, not judged.
    const { holdMs, cpuHoldMs, holds } = await longestLoopHold(() => drive('leader boot', () => startServer({ port: 0, dev: true })))
    spy.mockRestore()
    // The status pass wrote no row before listening.
    const atListen = statuses(taskDb.getDb()!)
    const rewrittenStatuses = [...atListen].filter(([id, st]) => st !== derived.get(id)).length
    // The start opened the store itself, inside the measure.
    expect(opened.mock.calls.filter((c) => c[0] === 'task-db opened')).toHaveLength(1)
    // The repair ran in the start, over every row owed.
    const repaired = opened.mock.calls.filter((c) => c[0] === 'task-db: backfilled NULL timestamps (LWW threshold repair)').map((c) => c[1])
    opened.mockRestore()
    closeKilled()

    _setLoopSqliteStorageClockForTesting(null)
    const taskDbFile = taskDb.TASK_DB_PATH
    const onTaskStore = (o: { file?: string }) => !!o.file && sameFile(o.file, taskDbFile)
    const rewrite = [...seenByFile].filter(([site, o]) => onTaskStore(o) && THE_REWRITE.test(site))
    const judged = new Map([...seenByFile].filter(([site, o]) => onTaskStore(o) && !THE_REWRITE.test(site)))
    const { problems, report } = loopVerdict(judged, {})
    // The rewrite: every batch's bytes read and fetched from storage within the budget, and every batch
    // but its heaviest (the first, its path's first run) within it on every clock.
    for (const [site, o] of rewrite) {
      if (o.n > 1) problems.push(`${site}: ${o.n} batches over the loop budget; only its heaviest may be (${o.what})`)
      if ((o.maxReadKb ?? 0) * 1024 > LOOP_SQLITE_READ_BUDGET_BYTES) problems.push(`${site}: a batch read ${o.maxReadKb} KB, over the loop budget's ${LOOP_SQLITE_READ_BUDGET_BYTES / 1024} KB`)
      if ((o.maxStorageKb ?? 0) * 1024 > LOOP_SQLITE_STORAGE_BUDGET_BYTES) problems.push(`${site}: a batch fetched ${o.maxStorageKb} KB from storage, over the loop budget's ${LOOP_SQLITE_STORAGE_BUDGET_BYTES / 1024} KB`)
    }
    const rewriteReport = rewrite.map(([site, o]) => `${site}: from a quarter of the budget ${o.noted}, heaviest ${o.maxCpuMs ?? 0} ms CPU, ${o.maxReadKb ?? 0} KB read, ${o.maxStorageKb ?? 0} KB from storage, ${o.maxMs} ms wall`).join('\n') || 'no batch reached a quarter of the budget'
    const rest = loopVerdict(new Map([...seenByFile].filter(([, o]) => !onTaskStore(o))), {}).report
    console.log(`[leader boot] ${Math.round(performance.now() - startedAt)} ms to listening (a WAL of ${Math.round(walBytes / 1024)} KB left behind), longest loop hold ${holdMs} ms wall, ${cpuHoldMs} ms of loop CPU\nevery call on the task store's file but the rewrite, ${report}\nthe rewrite's batches (bytes on every batch, every clock on all but the heaviest): ${rewriteReport}\nthe calls on other files (not judged here), ${rest}\nholds from 50 ms: ${JSON.stringify(holds)}\nstalls: ${JSON.stringify(stalls)}`)
    console.log(`[leader boot] the repair of ${ROWS_OWING_REPAIR} rows: ${JSON.stringify(repaired)}`)
    // Its transactions: a turn of the loop between two (tests/core/task-store-start-repairs.test.ts counts the turns).
    expect(repaired).toHaveLength(1)
    // 25 rows a batch: a batch of more rows holds the loop longer (50 was 13 to 16 ms of CPU, 2026-12-13).
    expect(repaired[0]).toMatchObject({ rows: ROWS_OWING_REPAIR, batches: 63 })
    expect(rewrittenStatuses, 'user statuses the start rewrote before listening').toBe(0)
    expect((await tm.listTasks()).length).toBe(MEASURED_TASK_ROWS)
    const after = new Database(file, { readonly: true })
    try {
      expect((after.prepare('SELECT COUNT(*) AS n FROM tasks WHERE created_at IS NULL OR updated_at IS NULL').get() as { n: number }).n).toBe(0)
    } finally {
      after.close()
    }
    expect(problems).toEqual([])
  })
})
