/**
 * The thread search request (web/src/api/thread-search.ts), the one Home and the phone both send:
 * thread rows alone (never a type added to the task and session request), a few request rows asked
 * per thread row shown, and the cut made after one row per thread, so a thread with many matching
 * requests neither hides other threads nor makes the count short.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiGet: vi.fn() }))
vi.mock('../../web/src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../web/src/api/client')>()
  return { ...actual, apiGet: mocks.apiGet }
})

import { searchThreadRows, threadSearchParams, THREAD_ROWS_SHOWN } from '../../web/src/api/thread-search'
import { foundThreadsLabel, foundThreadsWords } from '../../web/src/components/tasks/thread-search-hits'

const row = (threadId: string, req: number) => ({
  type: 'thread', title: `Bed ${threadId}`, thread: { node: 'node-garden', threadId, req, messageId: `tm-${threadId}-${req}` },
})

beforeEach(() => { mocks.apiGet.mockReset() })

describe('the thread search request', () => {
  it('asks for threads alone, and more request rows than the thread rows it shows', () => {
    const params = threadSearchParams('  strawberry mulch ')
    expect(params.types).toBe('thread')
    expect(params.q).toBe('strawberry mulch')
    expect(Number(params.limit)).toBeGreaterThan(THREAD_ROWS_SHOWN)
  })

  it('cuts after grouping: a thread with many requests leaves room for the others', async () => {
    // The first thread holds 30 matching requests, then 25 other threads follow.
    const results = [
      ...Array.from({ length: 30 }, (_, i) => row('th-busy', i + 1)),
      ...Array.from({ length: 25 }, (_, i) => row(`th-${i}`, 100 + i)),
    ]
    mocks.apiGet.mockResolvedValue({ results })
    const { rows, more } = await searchThreadRows('strawberry')
    expect(mocks.apiGet).toHaveBeenCalledWith('/api/search', threadSearchParams('strawberry'), expect.objectContaining({ timeoutMs: expect.any(Number) }))
    expect(rows).toHaveLength(THREAD_ROWS_SHOWN)
    expect(rows[0].threadId).toBe('th-busy')
    expect(new Set(rows.map((r) => r.threadId)).size).toBe(THREAD_ROWS_SHOWN)
    // 26 threads found, 20 shown: the answer says more exist.
    expect(more).toBe(true)
  })

  it('says more exist only over a full screen of threads, counted after grouping', async () => {
    const asked = Number(threadSearchParams('strawberry').limit)
    // One thread's requests fill the server's whole page: one thread found, never "1+ threads".
    mocks.apiGet.mockResolvedValue({ results: Array.from({ length: asked }, (_, i) => row('th-busy', i + 1)) })
    const one = await searchThreadRows('strawberry')
    expect(one.rows).toHaveLength(1)
    expect(one.more).toBe(false)
    expect(foundThreadsWords(one.rows.length, one.more)).toBe('1 thread')
    // Every request of a few threads fills it: a screen short of full says its count as it is.
    mocks.apiGet.mockResolvedValue({ results: Array.from({ length: asked }, (_, i) => row(`th-${i % 5}`, i + 1)) })
    const few = await searchThreadRows('strawberry')
    expect(few.rows).toHaveLength(5)
    expect(few.more).toBe(false)
    // A full screen of threads and a cut page: more may wait past it.
    mocks.apiGet.mockResolvedValue({ results: Array.from({ length: asked }, (_, i) => row(`th-${i % THREAD_ROWS_SHOWN}`, i + 1)) })
    const cut = await searchThreadRows('strawberry')
    expect(cut.rows).toHaveLength(THREAD_ROWS_SHOWN)
    expect(cut.more).toBe(true)
    expect(foundThreadsWords(cut.rows.length, cut.more)).toBe(`${THREAD_ROWS_SHOWN}+ threads`)
    // One row short of the ask: the server held no more, so 20 threads are all of them.
    mocks.apiGet.mockResolvedValue({ results: Array.from({ length: THREAD_ROWS_SHOWN }, (_, i) => row(`th-${i}`, i + 1)) })
    const all = await searchThreadRows('strawberry')
    expect(all.rows).toHaveLength(THREAD_ROWS_SHOWN)
    expect(all.more).toBe(false)
  })

  it('an agent\'s Threads view sends its scope as within; without one the query string is as before', async () => {
    expect(threadSearchParams('strawberry')).not.toHaveProperty('within')
    expect(threadSearchParams('strawberry', ['node-garden', 'node-bed/th-1']).within).toBe('node-garden,node-bed/th-1')
    mocks.apiGet.mockResolvedValue({ results: [] })
    await searchThreadRows('strawberry', { within: ['node-garden'] })
    expect(mocks.apiGet).toHaveBeenCalledWith('/api/search', expect.objectContaining({ types: 'thread', within: 'node-garden' }), expect.anything())
  })

  it('says a capped count as "20+", a whole one as it is', () => {
    expect(foundThreadsLabel(20, true)).toBe('20+')
    expect(foundThreadsLabel(7, false)).toBe('7')
  })

  it('rejects when the request fails, so the screen can say so', async () => {
    mocks.apiGet.mockRejectedValue(new Error('400 invalid types: thread'))
    await expect(searchThreadRows('strawberry')).rejects.toThrow('invalid types')
  })
})
