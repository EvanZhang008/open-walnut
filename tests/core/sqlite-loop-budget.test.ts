/**
 * The loop budget of synchronous SQLite (src/core/sqlite-loop-budget.ts), through the blocking-call
 * ledger's observer: an outermost call over the budget is tallied by its caller, a cheap one is
 * not, and a transaction counts once with its statements inside it. The real-size scenario that
 * holds the stores to it is tests/core/loop-sqlite-budget.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../src/lib/sqlite.js'
import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../src/core/blocking-calls.js'
import { _setLoopSqliteBudgetForTesting, siteKey, takeLoopSqliteOverBudget } from '../../src/core/sqlite-loop-budget.js'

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
