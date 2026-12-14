/**
 * The loop budget of synchronous SQLite (src/core/sqlite-loop-budget.ts), through the blocking-call
 * ledger's observer: an outermost call over the budget is tallied by its caller, a cheap one is
 * not, and a transaction counts once with its statements inside it. The real-size scenario that
 * holds the stores to it is tests/core/loop-sqlite-budget.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from '../../src/lib/sqlite.js'
import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../src/core/blocking-calls.js'
import { _setLoopSqliteBudgetForTesting, _setLoopSqliteStorageClockForTesting, siteKey, takeLoopSqliteDropped, takeLoopSqliteOverBudget } from '../../src/core/sqlite-loop-budget.js'
import { evictFromOsCache } from '../helpers/real-size-home.js'

afterEach(() => _resetBlockingCallsForTesting())

/** A statement that runs about as long as `n` steps take (a recursive count). */
const SLOW = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?) SELECT count(*) AS n FROM c'

function countTo(db: ReturnType<typeof Database>, n: number): number {
  return (db.prepare(SLOW).get(n) as { n: number }).n
}

describe('the loop budget of a synchronous SQLite call', () => {
  it('tallies a call over the budget by its caller, never a cheap one', () => {
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ ms: 5, testClocks: true })
    const db = new Database(':memory:')
    try {
      expect(countTo(db, 10)).toBe(10)
      expect(takeLoopSqliteOverBudget()).toEqual([])
      expect(countTo(db, 600_000)).toBe(600_000)
      const over = takeLoopSqliteOverBudget()
      expect(over).toHaveLength(1)
      expect(over[0]).toMatchObject({ site: 'countTo sqlite-loop-budget.test.ts', n: 1 })
      expect(over[0]!.maxCpuMs).toBeGreaterThanOrEqual(5)
      expect(over[0]!.what).toContain('WITH RECURSIVE')
      // Taken: the tally starts again empty.
      expect(takeLoopSqliteOverBudget()).toEqual([])
    } finally {
      db.close()
    }
  })

  it('test clocks: names the database file of each call, a row per caller and file', () => {
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ ms: 5, testClocks: true })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-budget-files-'))
    const a = new Database(path.join(dir, 'tasks.sqlite'))
    const b = new Database(path.join(dir, 'other.sqlite'))
    try {
      countTo(a, 600_000)
      countTo(b, 600_000)
      const over = takeLoopSqliteOverBudget()
      expect(over.map((o) => [o.site, o.file]).sort()).toEqual([
        ['countTo sqlite-loop-budget.test.ts', path.join(dir, 'other.sqlite')],
        ['countTo sqlite-loop-budget.test.ts', path.join(dir, 'tasks.sqlite')],
      ])
    } finally {
      a.close()
      b.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('test clocks: a full tally counts the calls it could not keep, for the verdict to fail on', () => {
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ ms: 0.001, testClocks: true })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-budget-full-'))
    try {
      // A row per caller and file: 210 files from one caller fill the 200 rows.
      for (let i = 0; i < 210; i++) {
        const db = new Database(path.join(dir, `f${i}.sqlite`))
        try { countTo(db, 100_000) } finally { db.close() }
      }
      expect(takeLoopSqliteOverBudget().length).toBe(200)
      expect(takeLoopSqliteDropped()).toBeGreaterThanOrEqual(10)
      expect(takeLoopSqliteDropped()).toBe(0)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('judges a transaction as one call, its statements inside it never on their own', () => {
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ ms: 5, testClocks: true })
    const db = new Database(':memory:')
    try {
      const both = db.transaction(() => countTo(db, 300_000) + countTo(db, 300_000))
      expect(both()).toBe(600_000)
      const over = takeLoopSqliteOverBudget()
      expect(over.map((o) => [o.what, o.n])).toEqual([['transaction', 1]])
    } finally {
      db.close()
    }
  })

  // 2026-12-12: the ledger prune's batch spends 3 ms of CPU and reads 130 KB here, under both
  // budgets, and held production 104 to 114 ms after each start: its pages were not in the OS cache.
  it.skipIf(process.platform !== 'linux')('judges a call by the pages it fetched from storage, where a drive asks for that clock', async (ctx) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-storage-clock-'))
    const file = path.join(dir, 'cold.sqlite')
    const setup = new Database(file)
    setup.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    const put = setup.prepare('INSERT INTO t (id, v) VALUES (?, ?)')
    setup.transaction(() => { for (let i = 0; i < 200; i++) put.run(i, 'x'.repeat(2_000)) })()
    setup.pragma('wal_checkpoint(TRUNCATE)')
    setup.close()
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ testClocks: true })
    const db = new Database(file, { readonly: true })
    // No page kept by the connection: every read asks the OS (its cache, or the storage).
    db.exec('PRAGMA cache_size = 0')
    const readAll = () => (db.prepare('SELECT sum(length(v)) AS n FROM t').get() as { n: number }).n
    try {
      // About 100 pages (400 KB), cold: under the CPU and read budgets, far over the storage one.
      // A filesystem that keeps its pages in memory (tmpfs) has no storage clock to judge.
      if (!await evictFromOsCache([file])) { ctx.skip(); return }
      expect(readAll()).toBe(400_000)
      expect(takeLoopSqliteOverBudget().filter((o) => o.n > 0)).toEqual([])
      expect(await evictFromOsCache([file])).toBe(true)
      _setLoopSqliteStorageClockForTesting()
      expect(readAll()).toBe(400_000)
      const over = takeLoopSqliteOverBudget()
      expect(over).toHaveLength(1)
      expect(over[0]).toMatchObject({ n: 1 })
      expect(over[0]!.maxStorageKb).toBeGreaterThan(100)
      // Warm, the same read fetches nothing.
      expect(readAll()).toBe(400_000)
      expect(takeLoopSqliteOverBudget().filter((o) => o.n > 0)).toEqual([])
    } finally {
      db.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // Review of 2026-12-12: on tmpfs the advice does nothing, and the helper said it had emptied the cache.
  it.skipIf(process.platform !== 'linux' || !fs.existsSync('/dev/shm'))('the cache eviction says so when a filesystem keeps its pages (tmpfs)', async () => {
    const file = path.join(fs.mkdtempSync(path.join('/dev/shm', 'walnut-evict-')), 'kept.bin')
    try {
      fs.writeFileSync(file, Buffer.alloc(64 * 1024, 1))
      expect(await evictFromOsCache([file])).toBe(false)
    } finally {
      fs.rmSync(path.dirname(file), { recursive: true, force: true })
    }
  })

  it('judges by wall time outside the test clocks (the server)', () => {
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ ms: 5 })
    const db = new Database(':memory:')
    try {
      countTo(db, 600_000)
      const [o] = takeLoopSqliteOverBudget()
      expect(o).toMatchObject({ n: 1 })
      expect(o!.maxCpuMs).toBeUndefined()
      expect(o!.maxMs).toBeGreaterThanOrEqual(5)
    } finally {
      db.close()
    }
  })

  it('keys a caller by its first frame without the line', () => {
    expect(siteKey('listTasksSlim task-manager.ts:3810 < collectCounts projects.ts:12')).toBe('listTasksSlim task-manager.ts')
    expect(siteKey('walnut:12703 < processTicksAndRejections native:7')).toBe('walnut')
    expect(siteKey(null)).toBe('?')
  })
})
