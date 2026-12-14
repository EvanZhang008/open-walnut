/**
 * The leader start guard (tests/core/task-store-leader-boot-budget.test.ts, whose header says what it
 * holds and why), run on the store a server that ran before the restart leaves, with the WAL a killed
 * writer left behind: one run per test file, each file its own process (a real startServer, once).
 * `touchEvery`: the killed writer rewrites every n-th row, which sets the WAL's size; `walPages`: the
 * bounds it must be in (SQLite's checkpoint threshold is 1,000 pages, task-db.ts wal_autocheckpoint).
 */
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import fs from 'node:fs'
import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../src/core/blocking-calls.js'
import { _setLoopSqliteBudgetForTesting, _setLoopSqliteStorageClockForTesting, LOOP_SQLITE_READ_BUDGET_BYTES, LOOP_SQLITE_STORAGE_BUDGET_BYTES } from '../../src/core/sqlite-loop-budget.js'
import { longestLoopHold, loopDriver, loopVerdict } from './loop-sqlite-verdict.js'
import { evictFromOsCache, fillMeasuredTaskStore, MEASURED_TASK_ROWS, MEASURED_TASK_TEXT_CHARS } from './real-size-home.js'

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


export interface LeaderBootGuardOptions {
  /** The killed writer rewrites every n-th row. */
  touchEvery: number
  /**
   * It changes the last character of each one's note, so the row's last overflow page goes into the
   * WAL too; else it writes each value back as it was, and SQLite writes only the rows' leaf pages
   * (357 of them for every 7th row, the same for every 2nd).
   */
  rewriteNote?: boolean
  /** The WAL the start finds, in pages: more than `min`, fewer than `max`. */
  walPages: { min?: number; max?: number }
  /** The case's name, after the test's own. */
  name: string
}

export function leaderBootGuard(opts: LeaderBootGuardOptions): void {
  // The calls the guard makes itself (its drive) stand for the start, as in any guard's test file.
  const { drive, seenByFile } = loopDriver(/task-store-leader-boot-budget[\w-]*\.test|leader-boot-guard\.ts/)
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

  describe.skipIf(process.platform !== 'linux')(`a leader's start, on a task store of the measured size, ${opts.name}`, () => {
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
      // What the setup wrote (the derive's 1,771 rows, the older build's 1,551) goes into the file and
      // the WAL is emptied, so the WAL the start finds is the killed writer's below. Left, it was
      // 14,159 to 14,496 KB, which a real start does not find: the Mac's log read 'task-db: WAL
      // checkpoint on open' with log 0 at both of its starts on 2026-12-14.
      const tidy = new Database(file)
      try { tidy.pragma('wal_checkpoint(TRUNCATE)') } finally { tidy.close() }
      expect(fs.statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0).toBe(0)
      const killed = new Database(file)
      let killedOpen = true
      const closeKilled = () => { if (killedOpen) { killedOpen = false; killed.close() } }
      onTestFinished(closeKilled)
      killed.exec('PRAGMA wal_autocheckpoint = 0')
      const touch = killed.prepare(opts.rewriteNote
        ? "UPDATE tasks SET note = substr(note, 1, length(note) - 1) || CASE WHEN substr(note, -1) = 'x' THEN 'y' ELSE 'x' END WHERE rowid = ? AND length(note) > 0"
        : 'UPDATE tasks SET updated_at = updated_at WHERE rowid = ?')
      killed.transaction(() => { for (let id = 1; id <= MEASURED_TASK_ROWS; id += opts.touchEvery) touch.run(id) })()
      const walBytes = fs.statSync(`${file}-wal`).size
      // The WAL the start finds, in pages: under SQLite's checkpoint threshold (1,000) or over it.
      const walPages = Math.floor(walBytes / 4096)
      if (opts.walPages.min !== undefined) expect(walPages, 'the WAL the start finds').toBeGreaterThan(opts.walPages.min)
      if (opts.walPages.max !== undefined) expect(walPages, 'the WAL the start finds').toBeLessThan(opts.walPages.max)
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
      // The store's warnings and its load's own lines in the start, kept for the report: which path a
      // load in place took (the worker failed or passed its deadline, a commit under every read, a write
      // section's join bound, a cache dropped, or a reader that never joined).
      const warned = vi.spyOn(log.task, 'warn')
      const statsBefore = tm._storeStatsForTesting()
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
      const loadLines = [
        ...opened.mock.calls.filter((c) => /^task store /.test(String(c[0]))).map((c) => `info ${String(c[0])} ${JSON.stringify(c[1] ?? {})}`),
        ...warned.mock.calls.map((c) => `warn ${String(c[0])} ${JSON.stringify(c[1] ?? {})}`.slice(0, 400)),
      ]
      const statsAfter = tm._storeStatsForTesting()
      const loads = { inPlace: statsAfter.inPlaceLoads - statsBefore.inPlaceLoads, offThread: statsAfter.offThreadLoads - statsBefore.offThreadLoads }
      warned.mockRestore()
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
      console.log(`[leader boot] ${Math.round(performance.now() - startedAt)} ms to listening (a WAL of ${Math.round(walBytes / 1024)} KB, ${walPages} pages, left behind), longest loop hold ${holdMs} ms wall, ${cpuHoldMs} ms of loop CPU\nevery call on the task store's file but the rewrite, ${report}\nthe rewrite's batches (bytes on every batch, every clock on all but the heaviest): ${rewriteReport}\nthe calls on other files (not judged here), ${rest}\nholds from 50 ms: ${JSON.stringify(holds)}\nstalls: ${JSON.stringify(stalls)}`)
      console.log(`[leader boot] the repair of ${ROWS_OWING_REPAIR} rows: ${JSON.stringify(repaired)}`)
      // A call over the budget names its callers; a failing start keeps the store's own account of its loads.
      for (const [site, o] of judged) if (o.n > 0) problems.push(`${site}: callers ${o.caller ?? '?'}`)
      const loadReport = `the store's loads in the start: ${loads.inPlace} in place, ${loads.offThread} off the loop; its lines:\n${loadLines.join('\n') || '(none)'}`
      console.log(`[leader boot] ${loadReport}`)
      if (problems.length > 0) problems.push(loadReport)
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
}
