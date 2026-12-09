/**
 * The thread index's writes and vectors keep the server answering (experiment threads_search,
 * src/core/search/thread-index.ts):
 *   - one node's sync yields inside the node: a node with many requests (a first build, a gate wipe,
 *     the switch turned on) is not one synchronous run of upserts
 *   - so two syncs of one node (a sweep, a queued sync after a write) take turns: the one that runs
 *     second reads the threads then, and the new request a write added stays in the index
 *   - the thread vector backfill takes its pause between batches from its caller (the shared walk's
 *     own pacing), and says drained only when an embedder actually walked the index
 *
 * Real: the threads store, a search index file. Mocked: constants.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-index-sync'))

/** A read of a node's threads by the sync that waits here once read (a sync paused after its read). */
const readGate = vi.hoisted(() => ({ hold: null as Promise<void> | null }))
vi.mock('../../../src/core/org/threads-store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/org/threads-store.js')>()
  return {
    ...real,
    readThreads: async (...args: Parameters<typeof real.readThreads>) => {
      const file = await real.readThreads(...args)
      const hold = readGate.hold
      readGate.hold = null
      if (hold) await hold
      return file
    },
  }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { ensureProjectLead } from '../../../src/core/org/org-store.js'
import { fileThreadMessage } from '../../../src/core/org/threads-store.js'
import { createSearchIndex, type BackfillVectorsResult, type SearchIndex } from '../../../src/lib/hybrid-search/index.js'
import { backfillThreadVectors, syncThreadNodes, THREAD_SYNC_YIELD_EVERY } from '../../../src/core/search/thread-index.js'

let index: SearchIndex | null = null

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

afterAll(() => {
  index?.close()
})

describe('a node sync', () => {
  it('yields to the event loop between its documents, not only between nodes', async () => {
    const lead = await ensureProjectLead('Orchard')
    const THREADS = THREAD_SYNC_YIELD_EVERY * 3
    for (let i = 0; i < THREADS; i++) {
      await fileThreadMessage(lead.id, {
        text: `Should the pear row ${i} be pruned before the frost?`,
        via: 'chat', at: new Date().toISOString(), newThreadId: `th-sync${String(i).padStart(7, '0')}`,
      } as never)
    }
    index = createSearchIndex({ dbPath: path.join(WALNUT_HOME, 'sync-test.sqlite'), kinds: { thread: { weight: 0.9 } } })
    let written = 0
    // What a turn of the event loop saw: a turn in the middle of the node's writes is a yield.
    const seen: number[] = []
    let done = false
    const tick = () => { seen.push(written); if (!done) setImmediate(tick) }
    setImmediate(tick)
    const counts = await syncThreadNodes(index, [lead.id], (doc) => { index!.upsert(doc); written++ }, true)
    done = true
    expect(counts.written).toBe(THREADS)
    const mid = seen.filter((n) => n > 0 && n < THREADS)
    expect(mid.length).toBeGreaterThanOrEqual(2)
  }, 60_000)
})

describe('two syncs of one node', () => {
  it('take turns, so a sync that read the threads before a write never removes what the write added', async () => {
    const lead = await ensureProjectLead('Vineyard')
    const THREADS = THREAD_SYNC_YIELD_EVERY * 3
    for (let i = 0; i < THREADS; i++) {
      await fileThreadMessage(lead.id, {
        text: `Is the grape row ${i} ready for netting?`,
        via: 'chat', at: new Date().toISOString(), newThreadId: `th-vine${String(i).padStart(7, '0')}`,
      } as never)
    }
    const turns = createSearchIndex({ dbPath: path.join(WALNUT_HOME, 'turns-test.sqlite'), kinds: { thread: { weight: 0.9 } } })
    try {
      // The first sync (a sweep) reads the node's threads, then waits there until the write below has landed.
      let open = () => {}
      readGate.hold = new Promise<void>((resolve) => { open = resolve })
      const first = syncThreadNodes(turns, [lead.id], (doc) => { turns.upsert(doc) }, true, { skipUnchanged: true })
      while (readGate.hold) await new Promise((resolve) => setImmediate(resolve))
      await fileThreadMessage(lead.id, {
        text: 'Should the new trellis go up before the buds open?',
        via: 'chat', at: new Date().toISOString(), newThreadId: 'th-vine9999999',
      } as never)
      // The queued sync after that write. Taking turns, it waits for the first; without turns it
      // runs to its end now, and the first, let go after it, wrote the old threads over it.
      const second = syncThreadNodes(turns, [lead.id], (doc) => { turns.upsert(doc) }, true)
      await Promise.race([second, new Promise((resolve) => setTimeout(resolve, 3_000))])
      open()
      await Promise.all([first, second])
      const refs = (turns.db.prepare('SELECT ref FROM doc WHERE kind = ?').all('thread') as Array<{ ref: string }>).map((r) => r.ref)
      expect(refs).toHaveLength(THREADS + 1)
      // The new request's document is the one the write added (found by its words).
      expect(turns.search('trellis', { kinds: ['thread'] })).toHaveLength(1)
      // And the node is recorded as synced at its new threads: a sweep now skips it and writes nothing.
      expect(await syncThreadNodes(turns, [lead.id], () => { throw new Error('rewritten') }, true, { skipUnchanged: true })).toEqual({ written: 0, removed: 0 })
    } finally {
      turns.close()
    }
  }, 60_000)
})

describe('the thread vector backfill', () => {
  const answer = (over: Partial<BackfillVectorsResult>): BackfillVectorsResult => ({ embedded: 0, drained: false, cursor: null, ...over })

  it('pauses between batches by its caller\'s pacing and reports drained', async () => {
    const replies = [
      answer({ embedded: 16, scanned: 16, cursor: { updatedAt: 1, id: 1 } }),
      answer({ embedded: 16, scanned: 16, cursor: { updatedAt: 2, id: 2 } }),
      answer({ embedded: 3, scanned: 3, drained: true }),
    ]
    const fake = { backfillVectors: vi.fn(async () => replies.shift()!) } as unknown as SearchIndex
    const pauseMs = vi.fn(() => 1)
    expect(await backfillThreadVectors(fake, () => false, pauseMs)).toEqual({ embedded: 35, drained: true })
    expect(pauseMs).toHaveBeenCalledTimes(2)
  })

  it('is not drained when the index has no embedder (nothing was scanned)', async () => {
    const fake = { backfillVectors: vi.fn(async () => answer({ drained: true })) } as unknown as SearchIndex
    expect(await backfillThreadVectors(fake, () => false, () => 1)).toEqual({ embedded: 0, drained: false })
  })
})
