/**
 * A server's real start (startServer) and the Threads store's boot read (threads-sync.ts), on a
 * Threads database of the size that held the loop:
 *
 *  - the start arms the boot read, and only once it holds the instance lock and has checked for
 *    another holder of the database: a handover's new server boots up to the lock while the server
 *    before it still writes, so rows of every node read before then would be older than its last
 *    writes;
 *  - from startServer's first line until every node was read, no statement on the loop thread
 *    returns a thread's or a message's body: every node came from the worker thread's read. This is
 *    the guard of the class. A start step that loads nodes on the loop (a new pass that reads the
 *    rows itself, a read that comes before the arm, the arm gone or moved behind a condition) fails
 *    here whatever door it takes, where tests/core/org/threads-boot-read-budget.test.ts sees only
 *    the pass it drives itself with the arm set by hand;
 *  - no synchronous SQLite call on the Threads database is over the loop budget (the blocking-call
 *    ledger, which also sees a read made on another connection of the file);
 *  - a start that took over from a server whose process still lives (a handover) starts no read of
 *    every node while it does: each node used loads in place, as it always did. Once that process
 *    is gone the next use starts the read. And a stop takes the arm back with the instance lock.
 *
 * WHAT THE CLASS GUARD DOES NOT SEE. A whole read on the loop that a later change adds fails here
 * only when both hold: it runs before the drive below ends (startServer's own steps, the follow
 * pass, the read of every node through the store's door), and it either goes through the store's
 * own connection with a prepared statement fetched by all, get or iterate
 * (tests/helpers/threads-body-reads.ts), or makes one call over the loop budget on any connection of
 * the file (the ledger). A pass that first runs on a timer after the drive, or a read in many calls
 * each under the budget on a connection of its own, passes here unseen.
 *
 * The first read of every node is made here right after the start, by the function the server's
 * own timer runs half a minute later (thread-follow.ts runThreadFollowPass) and then through the
 * store's door for every node (threads-store.ts readThreads), as the start's passes read them.
 *
 * Real startServer calls in a process of its own (as tests/helpers/leader-boot-guard.ts), one after
 * the other. The data is made up (tests/helpers/real-size-home.ts fillMeasuredThreads).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-boot-read-start'))

/**
 * `taken`: called right after the start took the instance lock, before its next line runs.
 * `checked`: right after its check for another holder of the database. `peer`: the pid the start
 * reads as the server it took over from (null: as the start itself has it, none).
 */
const lock = vi.hoisted(() => ({ taken: null as null | (() => void), checked: null as null | (() => void), peer: null as number | null }))
vi.mock('../../../src/core/instance-lock.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/instance-lock.js')>()
  return {
    ...actual,
    acquireInstanceLock: (...args: Parameters<typeof actual.acquireInstanceLock>) => {
      const result = actual.acquireInstanceLock(...args)
      lock.taken?.()
      return result
    },
    assertNoForeignDbHolders: async (...args: Parameters<typeof actual.assertNoForeignDbHolders>) => {
      await actual.assertNoForeignDbHolders(...args)
      lock.checked?.()
    },
  }
})
vi.mock('../../../src/web/handover/server-glue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/web/handover/server-glue.js')>()
  return { ...actual, handoverPeerPid: () => lock.peer ?? actual.handoverPeerPid() }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../../src/core/blocking-calls.js'
import { _setLoopSqliteBudgetForTesting } from '../../../src/core/sqlite-loop-budget.js'
import { withReadScope } from '../../../src/core/read-scope.js'
import { closeThreadsDb, threadsDb, threadsDbPath } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { armThreadsBootRead, threadsBootReadArmed, _setThreadsBootHoldMaxForTesting } from '../../../src/core/org/threads-boot-arm.js'
import * as sync from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { SHAPES } from '../../../src/core/org/thread-shapes.js'
import { callsOnFile, longestLoopHold, loopDriver, loopVerdict } from '../../helpers/loop-sqlite-verdict.js'
import { fillMeasuredThreads, MEASURED_THREADS, type MeasuredThreads } from '../../helpers/real-size-home.js'
import { watchBodyReads } from '../../helpers/threads-body-reads.js'

const LABEL = 'a real start'
/** Run once, whatever --retry the run was given (main's CI runs the slow tier with --retry=2). */
const RUN_ONCE = { timeout: 300_000, retry: 0 }
const stats = () => sync._threadsLoadStatsForTesting()

const { drive, seenByFile } = loopDriver(/threads-boot-read-start\.test/)
let home: MeasuredThreads
let frozen: string | undefined

beforeAll(async () => {
  // As a server: nothing is frozen (the freeze of a test run walks every loaded object).
  frozen = process.env.WALNUT_THREADS_FREEZE_READS
  process.env.WALNUT_THREADS_FREEZE_READS = '0'
  _resetThreadsBackendForTesting(true)
  home = await fillMeasuredThreads()
  // Every start but a home's first finds its older cards done (thread-old-reads.ts): their marks are that one start's, and
  // tests/core/loop-sqlite-budget.test.ts judges the hold of writing them on the largest node.
  await fsp.mkdir(path.join(WALNUT_HOME, 'org'), { recursive: true })
  await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads-old-reads.json'), JSON.stringify({ since: new Date().toISOString(), left: [] }))
  // The changes of older cards every install makes once (thread-shapes.ts), the same: they read each node they change, in one
  // start of a home's life.
  const at = new Date().toISOString()
  await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads-shapes.json'), JSON.stringify({ version: 1, made: Object.fromEntries(SHAPES.map((step) => [step, { at }])) }))
}, 600_000)

afterAll(async () => {
  lock.taken = null
  lock.checked = null
  lock.peer = null
  _setThreadsBootHoldMaxForTesting(undefined)
  const { stopServer } = await import('../../../src/web/server.js')
  await stopServer()
  _resetBlockingCallsForTesting()
  _setLoopSqliteBudgetForTesting(null)
  sync._forgetThreadsSyncForTesting()
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  if (frozen === undefined) delete process.env.WALNUT_THREADS_FREEZE_READS
  else process.env.WALNUT_THREADS_FREEZE_READS = frozen
}, 60_000)

describe('a server\'s real start, on a Threads database of the size that held the loop', () => {
  it('arms the boot read once it holds the instance lock and checked for another holder, and reads no thread\'s or message\'s body on the loop thread, from startServer until every node was read', RUN_ONCE, async () => {
    expect({ nodes: home.nodes.length, threads: home.threads }).toEqual({ nodes: MEASURED_THREADS.nodes, threads: MEASURED_THREADS.threads })
    // A restart: nothing kept in memory, a new connection, the database as the server before left it.
    sync._forgetThreadsSyncForTesting()
    closeThreadsDb()
    _resetThreadsBackendForTesting(true)
    const watch = watchBodyReads()
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ testClocks: true })
    const { log } = await import('../../../src/logging/index.js')
    const info = vi.spyOn(log.task, 'info')
    const atLock: Array<{ armed: boolean; bootReads: number }> = []
    const atCheck: Array<{ armed: boolean; bootReads: number }> = []
    lock.taken = () => { atLock.push({ armed: threadsBootReadArmed(), bootReads: stats().bootReads }) }
    lock.checked = () => { atCheck.push({ armed: threadsBootReadArmed(), bootReads: stats().bootReads }) }
    const { startServer } = await import('../../../src/web/server.js')
    const { runThreadFollowPass } = await import('../../../src/core/org/thread-follow.js')
    const every = [...home.nodes, ...home.bare]
    const startedAt = performance.now()
    let listeningMs = 0
    let atListen = { armed: false, bootReads: 0, bodyRows: 0 }
    let threads = 0
    try {
      const { holdMs, cpuHoldMs } = await longestLoopHold(() => drive(LABEL, async () => {
        await startServer({ port: 0, dev: true })
        listeningMs = Math.round(performance.now() - startedAt)
        atListen = { armed: threadsBootReadArmed(), bootReads: stats().bootReads, bodyRows: watch.calls.reduce((n, c) => n + c.rows, 0) }
        // The store made ready, as the start's own step makes it (thread-answers.ts startThreadAnswers).
        expect(await useThreadsDb()).toBe(true)
        // The first pass, then every node through the store's door.
        await runThreadFollowPass()
        threads = await withReadScope(async () => {
          await store.prefetchThreadReads(every)
          let n = 0
          for (const id of every) n += (await store.readThreads(id)).threads.length
          return n
        })
        await sync._threadsBootReadInFlightForTesting()
      }))
      const line = info.mock.calls.find((c) => c[0] === 'org threads: every node read off the loop thread')?.[1] ?? null
      const s = stats()
      const onThreads = callsOnFile(seenByFile, threadsDbPath())
      const { problems, report } = loopVerdict(onThreads, {})
      console.log(`[threads boot read, ${LABEL}] ${JSON.stringify({
        listeningMs, wholeMs: Math.round(performance.now() - startedAt), atLock, atCheck, atListen, threads,
        stats: { bootReads: s.bootReads, seeded: s.seeded, left: s.left, over: s.over, failed: s.failed, inPlace: s.inPlace, held: s.held, stale: s.stale, dropped: s.dropped },
        bodyStatements: watch.calls.length, bodyRows: watch.calls.reduce((n, c) => n + c.rows, 0),
        // The whole start's longest hold, with the modules a first start imports: reported, not judged (the budget guard judges the read's own).
        holdMs, cpuHoldMs, load1: os.loadavg()[0], line,
      })}\nevery call on the Threads database from a quarter of the loop budget:\n${report}`)

      // The start took the lock once, and nothing had armed or started the boot read before it did,
      // nor before its check for another holder of the database (which this start runs).
      expect(atLock).toEqual([{ armed: false, bootReads: 0 }])
      expect(atCheck).toEqual([{ armed: false, bootReads: 0 }])
      // It armed it: still armed when the start returned, or already started by a read of the start's own.
      expect(atListen.armed || atListen.bootReads === 1, 'startServer armed the boot read').toBe(true)
      // The connection watched is the one the start used.
      expect(threadsDb()).toBe(watch.db)
      // The class: no body read on the loop. The nodes with no thread ask once each and get nothing.
      expect(watch.calls.filter((c) => c.rows > 0)).toEqual([])
      expect(s.inPlace).toBeLessThanOrEqual(home.bare.length)
      // One boot read, and every node that holds a thread came from it: nothing held it (no server
      // before this one), and nothing this process does to the file read as another connection's write.
      expect({ bootReads: s.bootReads, failed: s.failed, over: s.over, held: s.held, stale: s.stale, dropped: s.dropped })
        .toEqual({ bootReads: 1, failed: 0, over: 0, held: 0, stale: 0, dropped: 0 })
      expect(s.seeded + s.left).toBe(home.nodes.length)
      expect(s.seeded).toBeGreaterThan(home.nodes.length * 0.9)
      expect(threads).toBe(MEASURED_THREADS.threads)
      expect(line, 'the boot read ran to its end').not.toBeNull()
      // No synchronous SQLite call on the Threads database over the loop budget, whoever made it.
      expect(problems).toEqual([])
    } finally {
      watch.restore()
      info.mockRestore()
      lock.taken = null
      lock.checked = null
    }
  })

  it('a start that took over from a server whose process still lives starts no read of every node while it does; once that process is gone the next use starts it; and a stop takes the arm back', RUN_ONCE, async () => {
    const { startServer, stopServer } = await import('../../../src/web/server.js')
    // The start before this one ends: its stop lets go of the lock, and of an arm nobody used.
    armThreadsBootRead({ holdWhile: () => true })
    await stopServer()
    expect(threadsBootReadArmed(), 'the stop took the arm back').toBe(false)

    // A restart, as a handover's new server: the server it took over from is a process that lives (this one).
    sync._forgetThreadsSyncForTesting()
    closeThreadsDb()
    _resetThreadsBackendForTesting(true)
    lock.peer = process.pid
    // This test ends the hold itself. On a loaded machine the start and the three reads below may
    // take longer than the hold's bound, which would give the read up with no fault in the product.
    _setThreadsBootHoldMaxForTesting(3_600_000)
    await startServer({ port: 0, dev: true })
    expect(threadsBootReadArmed(), 'armed, and held').toBe(true)
    expect(await useThreadsDb()).toBe(true)
    // Three small nodes are used meanwhile: each loads in place, and no worker reads the store. (A
    // pass of the server's own that comes by in this time loads its nodes in place too: at least three.)
    const some = [home.small, home.median, home.last]
    for (const id of some) expect((await store.readThreads(id)).threads.length).toBeGreaterThan(0)
    let s = stats()
    expect({ bootReads: s.bootReads, seeded: s.seeded }).toEqual({ bootReads: 0, seeded: 0 })
    expect(s.inPlace).toBeGreaterThanOrEqual(some.length)
    expect(s.held).toBeGreaterThanOrEqual(some.length)
    expect(threadsBootReadArmed()).toBe(true)

    // That process is gone (a pid of a process that ran and ended): the next use starts the read.
    const ended = spawnSync(process.execPath, ['-e', '']).pid
    expect(ended).toBeGreaterThan(0)
    lock.peer = ended
    expect((await store.readThreads(home.big)).threads.length).toBe(MEASURED_THREADS.big.threads)
    await sync._threadsBootReadInFlightForTesting()
    s = stats()
    expect({ bootReads: s.bootReads, failed: s.failed, stale: s.stale }).toEqual({ bootReads: 1, failed: 0, stale: 0 })
    // The big node came from the worker's rows, not from a load in place.
    expect(s.order).toContain(home.big)
    expect(s.seeded + s.left).toBe(home.nodes.length)
    expect(threadsBootReadArmed()).toBe(false)
    console.log(`[threads boot read, a start beside a living server] ${JSON.stringify({ held: s.held, inPlace: s.inPlace, seeded: s.seeded, left: s.left, load1: os.loadavg()[0] })}`)
  })
})
