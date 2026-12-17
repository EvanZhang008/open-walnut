/**
 * Turn-end reads of the nodes' chats run at most TURN_END_READS_AT_ONCE at once across nodes
 * (thread-answers.ts inTurnEndPlace); a read of the Threads page never waits for them and lets its
 * own node's waiting read in, the read is measured only once it has its place, and a read stuck past
 * TURN_END_READ_HOLD_MS lets the next one start.
 *
 * 2026-12-17 07:03Z on the Mac, 27 s after a start: the boot's turn ends read five nodes' chats at
 * once and the footprint went 852 MB to 2,696 MB.
 *
 * Mocked: the constants (a temp home) and the threads store's read, which each read of a node
 * starts with: it waits until the test lets it go, so the reads in flight can be counted.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-answers-places'))

const reads = vi.hoisted(() => ({ open: [] as Array<{ node: string; done: () => void }>, started: [] as string[] }))
vi.mock('../../../src/core/org/threads-store.js', () => ({
  readThreads: (node: string) => new Promise((resolve) => {
    reads.started.push(node)
    const entry = { node, done: () => { reads.open.splice(reads.open.indexOf(entry), 1); resolve({ version: 1, taskId: node, threads: [] }) } }
    reads.open.push(entry)
  }),
}))

import { resolveThreadAnswers, TURN_END_READS_AT_ONCE, TURN_END_READ_HOLD_MS, _turnEndReadsForTesting } from '../../../src/core/org/thread-answers.js'

/** Let every pending step run (the first read also awaits the store's import). */
const drain = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)) }
/** Wait until `n` reads are open. */
const openReads = (n: number) => vi.waitFor(() => expect(reads.open).toHaveLength(n), { timeout: 5_000, interval: 5 })
/** End every open read, one at a time, until none is left or waiting. */
async function endAll(): Promise<number> {
  let most = 0
  for (let guard = 0; guard < 100; guard++) {
    await drain()
    if (!reads.open.length && _turnEndReadsForTesting().waiting === 0) return most
    most = Math.max(most, reads.open.length)
    reads.open[0]?.done()
  }
  throw new Error('reads never drained')
}
const endedAt = () => new Date().toISOString()
let seq = 0
const nodes = (n: number, name: string) => Array.from({ length: n }, () => `${name}-${seq++}`)

describe('turn-end reads across nodes', () => {
  beforeEach(() => { reads.open.length = 0; reads.started.length = 0 })
  afterEach(async () => {
    vi.useRealTimers()
    // A test that failed part way leaves no read open or place taken for the next one.
    while (reads.open.length) { reads.open[0]!.done(); await drain() }
  })

  it('at most TURN_END_READS_AT_ONCE run at once; each ended read lets the next one in, and every node is read', async () => {
    const ns = nodes(TURN_END_READS_AT_ONCE + 4, 'bed')
    const all = Promise.all(ns.map((n) => resolveThreadAnswers(n, { endedAt: endedAt() })))
    await openReads(TURN_END_READS_AT_ONCE)
    await drain()
    expect(_turnEndReadsForTesting()).toEqual({ running: TURN_END_READS_AT_ONCE, waiting: ns.length - TURN_END_READS_AT_ONCE })
    expect(await endAll()).toBe(TURN_END_READS_AT_ONCE)
    expect(await all).toEqual(ns.map(() => 0))
    expect([...reads.started].sort()).toEqual([...ns].sort())
    expect(_turnEndReadsForTesting()).toEqual({ running: 0, waiting: 0 })
  })

  it('a read of the Threads page goes at once while turn-end reads wait', async () => {
    const ns = nodes(TURN_END_READS_AT_ONCE + 1, 'row')
    const turnEnds = Promise.all(ns.map((n) => resolveThreadAnswers(n, { endedAt: endedAt() })))
    await openReads(TURN_END_READS_AT_ONCE)
    await drain()
    expect(_turnEndReadsForTesting().waiting).toBe(1)
    const [pageNode] = nodes(1, 'row-page')
    const page = resolveThreadAnswers(pageNode!)
    await openReads(TURN_END_READS_AT_ONCE + 1)
    reads.open.find((r) => r.node === pageNode)!.done()
    expect(await page).toBe(0)
    await endAll()
    await turnEnds
    expect(_turnEndReadsForTesting()).toEqual({ running: 0, waiting: 0 })
  })

  it("a read of a node's page lets that node's waiting turn-end read in at once, one place over, and the places come back to none", async () => {
    const ns = nodes(TURN_END_READS_AT_ONCE + 2, 'bed-page')
    const turnEnds = Promise.all(ns.map((n) => resolveThreadAnswers(n, { endedAt: endedAt() })))
    await openReads(TURN_END_READS_AT_ONCE)
    await drain()
    const last = ns[ns.length - 1]!
    expect(reads.started).not.toContain(last)
    const page = resolveThreadAnswers(last)
    await openReads(TURN_END_READS_AT_ONCE + 1)
    expect(reads.started).toContain(last)
    expect(_turnEndReadsForTesting()).toEqual({ running: TURN_END_READS_AT_ONCE + 1, waiting: 1 })
    reads.open.find((r) => r.node === last)!.done()
    expect(await page).toBe(0)
    await endAll()
    await turnEnds
    expect(_turnEndReadsForTesting()).toEqual({ running: 0, waiting: 0 })
  })

  it('a waiting read is measured only once it has its place', async () => {
    const ns = nodes(TURN_END_READS_AT_ONCE + 1, 'meter')
    const measuredAt: string[] = []
    const measured = <R,>(work: () => Promise<R>) => { measuredAt.push(`start:${reads.started.length}`); return work() }
    const all = Promise.all(ns.map((n) => resolveThreadAnswers(n, { endedAt: endedAt(), measured })))
    await openReads(TURN_END_READS_AT_ONCE)
    await drain()
    // The waiting read has not started its measurement.
    expect(measuredAt).toHaveLength(TURN_END_READS_AT_ONCE)
    await endAll()
    await all
    expect(measuredAt).toHaveLength(ns.length)
  })

  it('a read stuck past TURN_END_READ_HOLD_MS lets the next one start, and its own end hands no extra place on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ns = nodes(TURN_END_READS_AT_ONCE + 1, 'stuck')
    const all = Promise.all(ns.map((n) => resolveThreadAnswers(n, { endedAt: endedAt() })))
    await openReads(TURN_END_READS_AT_ONCE)
    await drain()
    await vi.advanceTimersByTimeAsync(TURN_END_READ_HOLD_MS)
    // Every running read held past the limit: the waiting one started beside them.
    await openReads(ns.length)
    await endAll()
    await all
    expect(_turnEndReadsForTesting()).toEqual({ running: 0, waiting: 0 })
  })
})
