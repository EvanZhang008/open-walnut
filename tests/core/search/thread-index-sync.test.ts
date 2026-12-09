/**
 * The thread index's writes and vectors keep the server answering (experiment threads_search,
 * src/core/search/thread-index.ts):
 *   - one node's sync yields inside the node: a node with many requests (a first build, a gate wipe,
 *     the switch turned on) is not one synchronous run of upserts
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
