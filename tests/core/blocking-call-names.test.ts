/**
 * What the blocking-call ledger (src/core/blocking-calls.ts) names besides a call's SQL and stack:
 *  - the label of the section it ran in (enterCallLabel; session-db's write sections give one:
 *    tests/core/session-write-labels.test.ts): bun drops the frame of a call in tail position, so
 *    a stack read at the call's end often holds no caller at all;
 *  - the store it ran on (the database file's name);
 *  - the outermost SQLite calls under the keep threshold, counted per store, so a hold made of
 *    hundreds of short calls says so instead of naming nothing;
 *  - the runtime calls Walnut makes on the loop itself (a forced full collection, a heap walk);
 *  - the calls of another copy of src/lib/sqlite.ts in the process (a plugin bundle carries its
 *    own), marked as such: that copy's observer was never set, so none of its calls was timed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import Database from '../../src/lib/sqlite.js'
import {
  blockingCallsWithin, enterCallLabel, installBlockingCallTiming, leaveCallLabel, shortSqliteWithin, SHORT_OVERFLOW_STORE,
  _resetBlockingCallsForTesting, _setBlockingThresholdsForTesting,
} from '../../src/core/blocking-calls.js'
import { timeRuntimeCall } from '../../src/core/runtime-calls.js'
import { startEventLoopMonitor, stopEventLoopMonitor } from '../../src/core/event-loop-monitor.js'
import {
  BURST_HEAP_WALK_MB, GC_NUDGE_RSS_MB, memoryReport, nudgeGcUnderPressure, watchMemoryBurst, writeHeapSnapshot, _resetMemoryLedgerForTesting,
} from '../../src/core/observability/memory-ledger.js'
import { _setGcPausePriorForTesting } from '../../src/core/observability/gc-nudge-gate.js'
import { log } from '../../src/logging/index.js'

const SLOW_SQL = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?) SELECT count(*) FROM c'

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blocking-call-names-'))
  _resetBlockingCallsForTesting()
})
afterEach(() => {
  _resetBlockingCallsForTesting()
  stopEventLoopMonitor()
  vi.restoreAllMocks()
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('a kept call names its caller\'s label and its store', () => {
  it('a call inside a labelled section carries the label; one outside carries none; the store is the file\'s name', () => {
    installBlockingCallTiming()
    _setBlockingThresholdsForTesting({ minMs: 0, siteMs: 0 })
    const db = Database(path.join(tmp, 'things.sqlite'))
    db.exec('CREATE TABLE t (x INTEGER)')
    const from = performance.now()
    const outer = enterCallLabel('test.outer')
    try {
      db.prepare('INSERT INTO t (x) VALUES (1)').run()
      const inner = enterCallLabel('test.inner')
      try { db.prepare('INSERT INTO t (x) VALUES (2)').run() } finally { leaveCallLabel(inner) }
      db.prepare('INSERT INTO t (x) VALUES (3)').run()
    } finally { leaveCallLabel(outer) }
    db.prepare('SELECT count(*) FROM t').get()
    const calls = blockingCallsWithin(from, performance.now(), 50)!.calls
    db.close()
    const labelOf = (sqlPart: string) => calls.filter((c) => c.what.includes(sqlPart)).map((c) => c.label ?? null)
    expect(labelOf('VALUES (1)')).toEqual(['test.outer'])
    expect(labelOf('VALUES (2)')).toEqual(['test.inner'])
    expect(labelOf('VALUES (3)')).toEqual(['test.outer'])
    expect(labelOf('count(*)')).toEqual([null])
    expect(new Set(calls.map((c) => c.store))).toEqual(new Set(['things.sqlite']))
    expect(calls.some((c) => c.otherCopy)).toBe(false)
  })
})

describe('outermost SQLite calls under the keep threshold', () => {
  /** The ledger anew, its counts empty: the calls that opened and set up the stores are not counted. */
  const freshLedger = () => { _resetBlockingCallsForTesting(); installBlockingCallTiming() }

  it('are counted per store with their summed time, and a transaction\'s own statements are not counted again', () => {
    installBlockingCallTiming()
    const a = Database(path.join(tmp, 'a.sqlite'))
    const b = Database(path.join(tmp, 'b.sqlite'))
    a.exec('CREATE TABLE t (x INTEGER)')
    freshLedger()
    const from = performance.now()
    for (let i = 0; i < 300; i++) a.prepare('SELECT 1').get()
    for (let i = 0; i < 40; i++) b.prepare('SELECT 2').get()
    a.transaction(() => { for (let i = 0; i < 50; i++) a.prepare('INSERT INTO t (x) VALUES (?)').run(i) })()
    const to = performance.now()
    const got = shortSqliteWithin(from, to)
    // A call that ran 20 ms or more on a busy machine is kept instead, never both.
    const kept = (what: string) => blockingCallsWithin(from, to, 50)?.calls.filter((c) => c.what === what).reduce((n, c) => n + c.n, 0) ?? 0
    a.close(); b.close()
    expect(got).not.toBeNull()
    const byStore = Object.fromEntries(got!.map((s) => [s.store, s]))
    // 300 reads and the transaction as one call: none of its 50 statements is counted on its own.
    expect(byStore['a.sqlite']?.n).toBe(301 - kept('SELECT 1') - kept('transaction'))
    expect(byStore['b.sqlite']?.n).toBe(40 - kept('SELECT 2'))
    expect(byStore['a.sqlite']!.ms).toBeGreaterThan(0)
    expect(got!.every((s) => !s.otherCopy)).toBe(true)
  })

  it('leaves out the calls outside the span, and never counts a call it kept', () => {
    installBlockingCallTiming()
    const db = Database(':memory:')
    for (let i = 0; i < 20; i++) db.prepare('SELECT 1').get()
    const later = performance.now() + 60_000
    expect(shortSqliteWithin(later, later + 1_000)).toBeNull()
    expect(shortSqliteWithin(performance.now() - 1_000, performance.now())?.[0]?.n).toBeGreaterThanOrEqual(20)
    // One statement sized to run 25 ms or more on this machine, kept from 5 ms: it is kept, whatever the load.
    const stmt = db.prepare(SLOW_SQL)
    let n = 50_000
    for (;;) {
      const t = performance.now()
      stmt.get(n)
      if (performance.now() - t >= 25) break
      n *= 2
    }
    freshLedger()
    _setBlockingThresholdsForTesting({ minMs: 5, siteMs: 5 })
    const from = performance.now()
    stmt.get(n)
    const to = performance.now()
    const kept = blockingCallsWithin(from, to)?.calls.find((c) => c.what.startsWith('WITH RECURSIVE'))
    const short = shortSqliteWithin(from, to)
    db.close()
    expect(kept?.n).toBe(1)
    expect(short).toBeNull()
  })

  it('a short call through another copy of sqlite.ts is counted apart, marked as from that copy', async () => {
    installBlockingCallTiming()
    vi.resetModules()
    const copy = await import('../../src/lib/sqlite.js')
    const other = copy.default(path.join(tmp, 'plugin.sqlite'))
    const own = Database(path.join(tmp, 'plugin.sqlite'))
    freshLedger()
    const from = performance.now()
    for (let i = 0; i < 7; i++) other.prepare('SELECT 1').get()
    for (let i = 0; i < 3; i++) own.prepare('SELECT 1').get()
    const got = shortSqliteWithin(from, performance.now())
    other.close(); own.close()
    // The same file, two tallies: the copy's is marked.
    expect(got?.map((s) => [s.store, s.n, s.otherCopy ?? false]).sort()).toEqual([['plugin.sqlite', 3, false], ['plugin.sqlite', 7, true]])
  })

  it('a store first seen past the cap of stores is counted under one name for the rest, never dropped', () => {
    installBlockingCallTiming()
    const dbs = Array.from({ length: 34 }, (_, i) => Database(path.join(tmp, `store-${String(i).padStart(2, '0')}.sqlite`)))
    // Counted from here: the opens' own calls are not.
    freshLedger()
    const from = performance.now()
    for (const db of dbs) db.prepare('SELECT 1').get()
    const got = shortSqliteWithin(from, performance.now(), 100)
    for (const db of dbs) db.close()
    const byStore = Object.fromEntries((got ?? []).map((s) => [s.store, s.n]))
    expect(Object.keys(byStore)).toHaveLength(33)
    expect(byStore['store-00.sqlite']).toBe(1)
    expect(byStore['store-31.sqlite']).toBe(1)
    expect(byStore['store-32.sqlite']).toBeUndefined()
    expect(byStore[SHORT_OVERFLOW_STORE]).toBe(2)
  })

  // The guard: a hold made of many short SQLite calls names them on the line every reader sees
  // (a hold of hundreds of reads each under the keep threshold named no call at all).
  it('are on the probe-late line of a hold they made', async () => {
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {})
    vi.spyOn(log.web, 'info').mockImplementation(() => {})
    installBlockingCallTiming()
    startEventLoopMonitor()
    const db = Database(path.join(tmp, 'busy.sqlite'))
    // The probe's timer is armed once the loop has turned.
    await new Promise<void>((r) => setImmediate(r))
    const stmt = db.prepare('SELECT 1')
    const start = performance.now()
    while (performance.now() - start < 1_600) stmt.get()
    await vi.waitFor(() => expect(warn.mock.calls.some((c) => c[0] === 'event-loop blocked (probe late)')).toBe(true), { timeout: 10_000, interval: 20 })
    db.close()
    const line = warn.mock.calls.find((c) => c[0] === 'event-loop blocked (probe late)')?.[1] as
      { lateByMs: number; sqliteUnderThreshold?: Array<{ store: string; n: number; ms: number }> } | undefined
    expect(line).toBeDefined()
    const busy = line!.sqliteUnderThreshold?.find((s) => s.store === 'busy.sqlite')
    expect(busy?.n).toBeGreaterThan(100)
    expect(busy!.ms).toBeGreaterThan(0)
  }, 15_000)
})

describe('runtime calls', () => {
  it('a full collection or a heap walk Walnut makes on the loop is kept as a runtime call, with its result', () => {
    installBlockingCallTiming()
    _setBlockingThresholdsForTesting({ minMs: 1, siteMs: 1 })
    const from = performance.now()
    const out = timeRuntimeCall('fullGC', () => {
      const t = performance.now()
      while (performance.now() - t < 15) { /* the collection */ }
      return 42
    })
    expect(out).toBe(42)
    const got = blockingCallsWithin(from, performance.now())
    expect(got?.calls.find((c) => c.kind === 'runtime')).toMatchObject({ kind: 'runtime', what: 'fullGC' })
  })

  describe('Walnut\'s own runtime calls go through it', () => {
    beforeEach(() => { _resetMemoryLedgerForTesting(); _setGcPausePriorForTesting(0) })
    afterEach(() => { _setGcPausePriorForTesting(null); _resetMemoryLedgerForTesting() })
    const runtime = (from: number, what: string) => blockingCallsWithin(from, performance.now(), 50)?.calls.find((c) => c.kind === 'runtime' && c.what === what)

    it('the full collection the memory ledger asks for (gc-nudge.ts)', () => {
      installBlockingCallTiming()
      _setBlockingThresholdsForTesting({ minMs: 0, siteMs: 0 })
      vi.spyOn(log.obs, 'info').mockImplementation(() => {})
      const gc = vi.fn(() => { const t = performance.now(); while (performance.now() - t < 2) { /* the collection */ } })
      const from = performance.now()
      nudgeGcUnderPressure(9_000_000_000, gc, GC_NUDGE_RSS_MB - 1, 10_000)
      nudgeGcUnderPressure(9_000_000_000, gc, GC_NUDGE_RSS_MB + 500, 10_000)
      expect(gc).toHaveBeenCalledTimes(1)
      expect(runtime(from, 'fullGC')).toMatchObject({ n: 1 })
    })

    it('the heap snapshot a route asks for (memory-ledger.ts writeHeapSnapshot)', async () => {
      installBlockingCallTiming()
      _setBlockingThresholdsForTesting({ minMs: 0, siteMs: 0 })
      vi.spyOn(log.obs, 'warn').mockImplementation(() => {})
      const from = performance.now()
      const out = await writeHeapSnapshot(path.join(tmp, 'heap'), Date.now(), () => { const t = performance.now(); while (performance.now() - t < 2) { /* the snapshot */ } return '{}' })
      expect(out.ok).toBe(true)
      expect(runtime(from, 'heapSnapshot')).toMatchObject({ n: 1 })
    })

    it.runIf(!!process.versions.bun)('the heap walk of the memory report and of a memory burst (memory-ledger.ts)', async () => {
      installBlockingCallTiming()
      _setBlockingThresholdsForTesting({ minMs: 0, siteMs: 0 })
      vi.spyOn(log.obs, 'warn').mockImplementation(() => {})
      let from = performance.now()
      expect((await memoryReport({ heap: true })).heap).toBeDefined()
      expect(runtime(from, 'heapStats')).toMatchObject({ n: 1 })
      from = performance.now()
      const t = 20_000_000
      await watchMemoryBurst(t, 2000)
      expect(await watchMemoryBurst(t + 30_000, BURST_HEAP_WALK_MB)).toBe(true)
      expect(runtime(from, 'heapStats')).toMatchObject({ n: 1 })
    }, 30_000)
  })

  it('costs nothing but the call while no ledger is installed, and a throw goes through', () => {
    expect(timeRuntimeCall('heapStats', () => 'x')).toBe('x')
    expect(() => timeRuntimeCall('heapStats', () => { throw new Error('boom') })).toThrow('boom')
    expect(blockingCallsWithin(-Infinity, Infinity)).toBeNull()
  })
})

describe('another copy of src/lib/sqlite.ts in the process', () => {
  it('reports its calls to the observer the first copy set, marked as from another copy', async () => {
    installBlockingCallTiming()
    _setBlockingThresholdsForTesting({ minMs: 0, siteMs: 0 })
    // A second, independently evaluated copy of the module: what a plugin bundle carries.
    vi.resetModules()
    const copy = await import('../../src/lib/sqlite.js')
    expect(copy.default).not.toBe(Database)
    const other = copy.default(path.join(tmp, 'copy.sqlite'))
    const own = Database(path.join(tmp, 'own.sqlite'))
    const from = performance.now()
    other.prepare('SELECT 11').get()
    own.prepare('SELECT 12').get()
    const calls = blockingCallsWithin(from, performance.now(), 50)!.calls
    const short = shortSqliteWithin(from, performance.now() + 1)
    other.close(); own.close()
    expect(calls.find((c) => c.what === 'SELECT 11')).toMatchObject({ store: 'copy.sqlite', otherCopy: true })
    expect(calls.find((c) => c.what === 'SELECT 12')?.otherCopy).toBeUndefined()
    expect(short).toBeNull()
  })

  it('a section labelled through that copy\'s ledger names its calls in the first copy\'s ledger', async () => {
    installBlockingCallTiming()
    _setBlockingThresholdsForTesting({ minMs: 0, siteMs: 0 })
    // A plugin bundle carries its own blocking-calls.ts and session-db.ts too: its sections label through its copy.
    vi.resetModules()
    const sqliteCopy = await import('../../src/lib/sqlite.js')
    const ledgerCopy = await import('../../src/core/blocking-calls.js')
    expect(ledgerCopy.enterCallLabel).not.toBe(enterCallLabel)
    const other = sqliteCopy.default(path.join(tmp, 'copy.sqlite'))
    const from = performance.now()
    const outer = ledgerCopy.enterCallLabel('test.plugin-section')
    try { other.prepare('SELECT 21').get() } finally { ledgerCopy.leaveCallLabel(outer) }
    other.prepare('SELECT 22').get()
    const calls = blockingCallsWithin(from, performance.now(), 50)!.calls
    other.close()
    expect(calls.find((c) => c.what === 'SELECT 21')).toMatchObject({ label: 'test.plugin-section', otherCopy: true })
    expect(calls.find((c) => c.what === 'SELECT 22')?.label).toBeUndefined()
  })
})
