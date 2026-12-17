/**
 * A server's first read of every Threads node (threads-sync.ts, the boot read) holds the loop
 * thread no longer than LOOP_HOLD_BUDGET_MS at once, on a Threads database of the size that showed it.
 *
 * 2026-12-17, the Mac's production server: at each of 12 starts one stall record of 250 to 701 ms
 * (5,664 ms in all) with the stack dbReadThreads > sharedView > current > loadNode > all, the
 * heaviest of a start's first ten minutes. The cache of loaded nodes is memory only, so the first
 * pass over every node loaded each in place, and a pass sends every node's file check at once, so
 * nothing it awaits between two nodes gave the loop a turn: 227 loads in one hold, the biggest node
 * (3.7 MB) 23 to 198 ms in one statement. The rows are now read on a worker thread and decoded on
 * the loop in slices, and a read waits only for its own node.
 *
 * The drive is the first pass as the thread follow pass makes it (thread-follow.ts): one read
 * scope, every node's file check sent first, then node after node. The verdict is on work first
 * (no statement on the loop returns a thread's or a message's body; the blocking-call ledger's
 * clocks of CPU and bytes read per SQLite call), then on the longest hold, measured on the loop
 * thread's CPU time, which load elsewhere on the runner does not move.
 *
 * The data is made up (tests/helpers/real-size-home.ts fillMeasuredThreads, the counts of that
 * database and nothing else of it). As a server, nothing is frozen (frozen-read.ts): the freeze of a
 * test run walks every loaded object, which no server does.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-boot-read-budget'))

import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../../src/core/blocking-calls.js'
import { _setLoopSqliteBudgetForTesting } from '../../../src/core/sqlite-loop-budget.js'
import { setWalCheckpointsOffLoop } from '../../../src/lib/sqlite.js'
import { withReadScope } from '../../../src/core/read-scope.js'
import { CLOSED_KEEP_MS, closedSinceMs } from '../../../src/core/org/threads-model.js'
import { closeThreadsDb, threadsDb, threadsDbPath } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import * as sync from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { longestLoopHold, loopDriver, loopVerdict, type LoopHold } from '../../helpers/loop-sqlite-verdict.js'
import { fillMeasuredThreads, LEGACY_SHAPE_READ, LEGACY_SHAPE_STORED, MEASURED_THREADS, type MeasuredThreads } from '../../helpers/real-size-home.js'
import { baseLoadNodes } from '../../helpers/threads-base-load.js'

/**
 * The server's arm (threads-boot-arm.ts, called at startServer's top). Imported this way so that
 * this file also runs against a build from before the boot read, which has no arm and loads every
 * node in place: that is how the three budget tests below were shown red.
 */
const arm: () => void = await import('../../../src/core/org/threads-boot-arm.js').then((m) => m.armThreadsBootRead, () => () => {})

/** The longest the loop thread may be held at once during a server's first read of every node (its CPU between two turns). */
const LOOP_HOLD_BUDGET_MS = 50
/** How many restarts the waits are measured over. */
const ROUNDS = 5
/** Run once, whatever --retry the run was given (main's CI runs the slow tier with --retry=2): a start over the budget one run in three is over it. */
const RUN_ONCE = { timeout: 300_000, retry: 0 }

const { drive, seen } = loopDriver(/threads-boot-read-budget\.test/)
let home: MeasuredThreads
let frozen: string | undefined

/** A restart: nothing kept in memory, a new connection, the database ready as a start's first step leaves it. */
async function restart(): Promise<void> {
  sync._forgetThreadsSyncForTesting()
  closeThreadsDb()
  _resetThreadsBackendForTesting(true)
  expect(await useThreadsDb()).toBe(true)
}

/** The first pass over every node, as the thread follow pass reads them: one read, every file check sent first. */
const firstPass = (): Promise<number> => withReadScope(async () => {
  const nodes = await store.threadTaskIds()
  await store.prefetchThreadReads(nodes)
  let threads = 0
  for (const id of nodes) threads += (await store.readThreads(id)).threads.length
  return threads
})

/** Every statement the loop's Threads connection runs from now on that returns thread or message bodies, with its rows. */
function watchBodyReads(): { calls: Array<{ sql: string; rows: number }>; restore: () => void } {
  const h = threadsDb()
  const prepare = h.prepare.bind(h)
  const calls: Array<{ sql: string; rows: number }> = []
  const spy = vi.spyOn(h, 'prepare').mockImplementation(((sql: string) => {
    const stmt = prepare(sql)
    if (!/\bbody\b/.test(sql) || !/\bFROM\s+(threads|thread_messages)\b/.test(sql)) return stmt
    const all = stmt.all.bind(stmt)
    stmt.all = ((...args: unknown[]) => { const rows = all(...(args as [])); calls.push({ sql: sql.replace(/\s+/g, ' ').slice(0, 80), rows: rows.length }); return rows }) as typeof stmt.all
    return stmt
  }) as typeof h.prepare)
  return { calls, restore: () => spy.mockRestore() }
}

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!
/** Where the boot read stands, to name what ran in the longest hold: before the worker's rows, among the decode's slices, or after. */
const stands = (): string => { const s = sync._threadsLoadStatsForTesting?.(); return s ? `${s.decoded} threads decoded, ${s.seeded} nodes kept` : 'no boot read' }

beforeAll(async () => {
  frozen = process.env.WALNUT_THREADS_FREEZE_READS
  process.env.WALNUT_THREADS_FREEZE_READS = '0'
  _resetThreadsBackendForTesting(true)
  home = await fillMeasuredThreads()
  setWalCheckpointsOffLoop(true)
  installBlockingCallTiming()
  _setLoopSqliteBudgetForTesting({ testClocks: true })
  // Every module a read loads is loaded before anything is measured (a first import reads files).
  await restart()
  await firstPass()
}, 600_000)

afterAll(() => {
  _resetBlockingCallsForTesting()
  _setLoopSqliteBudgetForTesting(null)
  setWalCheckpointsOffLoop(false)
  sync._forgetThreadsSyncForTesting()
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  if (frozen === undefined) delete process.env.WALNUT_THREADS_FREEZE_READS
  else process.env.WALNUT_THREADS_FREEZE_READS = frozen
})

describe('the fixture is the size that showed it', () => {
  it('the counts of that database, and its text within 3 percent', () => {
    console.log(`[threads boot read, fixture] ${JSON.stringify({ ...home, nodes: home.nodes.length, bare: home.bare.length })}`)
    expect({ nodes: home.nodes.length, bare: home.bare.length, threads: home.threads, messages: home.messages, refs: home.refs })
      .toEqual({ nodes: MEASURED_THREADS.nodes, bare: MEASURED_THREADS.bareNodes, threads: MEASURED_THREADS.threads, messages: MEASURED_THREADS.messages, refs: MEASURED_THREADS.refs })
    expect(home.chars).toBeGreaterThan(MEASURED_THREADS.chars * 0.97)
    expect(home.chars).toBeLessThan(MEASURED_THREADS.chars * 1.03)
    expect(home.bigChars).toBeGreaterThan(MEASURED_THREADS.big.chars * 0.97)
    expect(home.bigChars).toBeLessThan(MEASURED_THREADS.big.chars * 1.03)
  })
})

describe('a server\'s first read of every node, on a Threads database of the size that held the loop', () => {
  const LABEL = 'first pass'
  let run: { threads: number; ms: number; holdMs: number; cpuHoldMs: number; bodyReads: Array<{ sql: string; rows: number }> }

  beforeAll(async () => {
    await restart()
    const watch = watchBodyReads()
    const { log } = await import('../../../src/logging/index.js')
    const info = vi.spyOn(log.task, 'info')
    try {
      const startedAt = performance.now()
      // As the server: armed at the top of startServer, then the first pass that reads every node.
      const { result: threads, holdMs, cpuHoldMs, longest } = await longestLoopHold(() => drive(LABEL, async () => { arm(); return firstPass() }), stands)
      const ms = Math.round(performance.now() - startedAt)
      const line = info.mock.calls.find((c) => c[0] === 'org threads: every node read off the loop thread')?.[1] ?? null
      run = { threads, ms, holdMs, cpuHoldMs, bodyReads: [...watch.calls] }
      console.log(`[threads boot read, ${LABEL}] ${JSON.stringify({ threads, ms, holdMs, cpuHoldMs, longest, bodyStatements: watch.calls.length, bodyRows: watch.calls.reduce((n, c) => n + c.rows, 0), load1: os.loadavg()[0], line })}`)
    } finally {
      watch.restore()
      info.mockRestore()
    }
  }, 300_000)

  it('reads every thread', () => {
    expect(run.threads).toBe(MEASURED_THREADS.threads)
  })

  it('no statement on the loop thread returns a thread\'s or a message\'s body: no node that holds a thread is loaded in place', () => {
    expect(run.bodyReads.filter((c) => c.rows > 0)).toEqual([])
    // The nodes with no thread are not in the worker's rows: each asks once, and gets nothing.
    expect(run.bodyReads.length).toBe(home.bare.length)
  })

  it('no synchronous SQLite call on the loop thread is over the loop budget (CPU, bytes read)', () => {
    const { problems, report } = loopVerdict(new Map([...seen].filter(([, o]) => o.family === LABEL)), {})
    console.log(report)
    expect(problems).toEqual([])
  })

  it(`the loop thread is held less than ${LOOP_HOLD_BUDGET_MS} ms at once`, { retry: 0 }, () => {
    expect(run.cpuHoldMs, 'the loop thread\'s CPU between two of its turns during the first pass').toBeLessThan(LOOP_HOLD_BUDGET_MS)
  })

  it('every node reads exactly as the load in place read it: its threads field by field, and what a write compares with', async () => {
    const base = baseLoadNodes(threadsDbPath(), [...home.nodes, ...home.bare])
    let threads = 0
    for (const node of home.nodes) {
      const want = base.get(node)!
      const entry = sync._threadsCacheEntryForTesting(node)
      expect(entry, node).toBeDefined()
      // What the cache keeps for a write: each thread's text, its place, and when the entry ends.
      expect(entry!.texts, node).toEqual(want.texts)
      expect(entry!.pos, node).toEqual(want.pos)
      expect(entry!.until, node).toBe(want.file.threads.reduce((until, t) => { const at = closedSinceMs(t); return at === null ? until : Math.min(until, at + CLOSED_KEEP_MS) }, Infinity))
      // What a reader gets.
      const got = await sync.dbReadThreads(node)
      expect(got, node).toStrictEqual(want.file)
      threads += got.threads.length
    }
    expect(threads).toBe(MEASURED_THREADS.threads)
    for (const node of home.bare) expect(await sync.dbReadThreads(node), node).toStrictEqual(base.get(node)!.file)
    // The shapes a load fixes are in the fixture, and read fixed: no pin, no error line as an answer, no opening tag, no dead box id.
    const legacy = await sync.dbReadThreads(home.legacy)
    const raw = threadsDb().prepare('SELECT body FROM threads WHERE node = ? UNION ALL SELECT body FROM thread_messages WHERE node = ?').pluck().all(home.legacy, home.legacy) as string[]
    expect(raw.filter((b) => LEGACY_SHAPE_STORED.test(b)).length).toBe(5)
    expect(JSON.stringify(legacy)).not.toMatch(LEGACY_SHAPE_READ)
  }, 300_000)
})

describe('beside the load in place it replaces, on that database', () => {
  /** One restart and the first pass over every node: with the boot read, or as a start read before it (every node loaded in place). */
  async function pass(armed: boolean): Promise<{ ms: number; holdMs: number; cpuHoldMs: number; longest: LoopHold | null }> {
    await restart()
    const startedAt = performance.now()
    const { holdMs, cpuHoldMs, longest } = await longestLoopHold(async () => { if (armed) arm(); await firstPass() }, stands)
    return { ms: Math.round(performance.now() - startedAt), holdMs, cpuHoldMs, longest }
  }
  const spread = (values: number[]) => ({ median: median(values), max: Math.max(...values), all: values })

  it(`${ROUNDS} restarts each way, turn about: the boot read holds the loop under the budget every time`, RUN_ONCE, async () => {
    const inPlace = []
    const boot = []
    for (let i = 0; i < ROUNDS; i++) { inPlace.push(await pass(false)); boot.push(await pass(true)) }
    console.log(`[threads boot read, the longest hold of the loop over ${ROUNDS} restarts each way] ${JSON.stringify({
      inPlace: { cpuHoldMs: spread(inPlace.map((r) => r.cpuHoldMs)), holdMs: spread(inPlace.map((r) => r.holdMs)), passMs: spread(inPlace.map((r) => r.ms)) },
      bootRead: { cpuHoldMs: spread(boot.map((r) => r.cpuHoldMs)), holdMs: spread(boot.map((r) => r.holdMs)), passMs: spread(boot.map((r) => r.ms)), longest: boot.map((r) => r.longest) },
      load1: os.loadavg()[0],
    })}`)
    for (const r of boot) expect(r.cpuHoldMs).toBeLessThan(LOOP_HOLD_BUDGET_MS)
  })
})

describe('the wait of one read, and the whole boot read, on that database', () => {
  /** One restart: a read of `node` asked as the server starts, then the boot read to its end. */
  async function readAtStart(node: string): Promise<{ waitMs: number; holdMs: number; cpuHoldMs: number; first: string | undefined; ahead: number; wholeMs: number; line: unknown }> {
    await restart()
    const { log } = await import('../../../src/logging/index.js')
    const info = vi.spyOn(log.task, 'info')
    try {
      const startedAt = performance.now()
      let waitMs = 0
      let ahead = -1
      const { holdMs, cpuHoldMs } = await longestLoopHold(async () => {
        arm()
        await store.readThreads(node)
        waitMs = Math.round(performance.now() - startedAt)
        // The nodes put in the cache before this one: none, however many nodes there are.
        ahead = sync._threadsLoadStatsForTesting().order.indexOf(node)
        await sync._threadsBootReadInFlightForTesting()
      })
      const first = sync._threadsLoadStatsForTesting().order[0]
      return { waitMs, holdMs, cpuHoldMs, first, ahead, wholeMs: Math.round(performance.now() - startedAt), line: info.mock.calls.find((c) => c[0] === 'org threads: every node read off the loop thread')?.[1] ?? null }
    } finally {
      info.mockRestore()
    }
  }

  it.each([['the biggest node', () => home.big], ['the node of the median size', () => home.median], ['the last node by name', () => home.last]] as const)(
    '%s, asked for as the server starts, is the first node decoded, and the loop stays under the budget',
    RUN_ONCE,
    async (label, node) => {
      const rounds = []
      for (let i = 0; i < ROUNDS; i++) rounds.push(await readAtStart(node()))
      console.log(`[threads boot read, wait for ${label}] ${JSON.stringify({
        waitMs: { median: median(rounds.map((r) => r.waitMs)), max: Math.max(...rounds.map((r) => r.waitMs)), all: rounds.map((r) => r.waitMs) },
        wholeMs: { median: median(rounds.map((r) => r.wholeMs)), max: Math.max(...rounds.map((r) => r.wholeMs)), all: rounds.map((r) => r.wholeMs) },
        cpuHoldMs: { median: median(rounds.map((r) => r.cpuHoldMs)), max: Math.max(...rounds.map((r) => r.cpuHoldMs)) },
        holdMs: { median: median(rounds.map((r) => r.holdMs)), max: Math.max(...rounds.map((r) => r.holdMs)) },
        load1: os.loadavg()[0], lines: rounds.map((r) => r.line),
      })}`)
      for (const r of rounds) {
        expect(r.first).toBe(node())
        expect(r.ahead).toBe(0)
        expect(r.cpuHoldMs).toBeLessThan(LOOP_HOLD_BUDGET_MS)
      }
    })
})
