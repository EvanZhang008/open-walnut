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
    const rows = await searchThreadRows('strawberry')
    expect(mocks.apiGet).toHaveBeenCalledWith('/api/search', threadSearchParams('strawberry'), expect.objectContaining({ timeoutMs: expect.any(Number) }))
    expect(rows).toHaveLength(THREAD_ROWS_SHOWN)
    expect(rows[0].threadId).toBe('th-busy')
    expect(new Set(rows.map((r) => r.threadId)).size).toBe(THREAD_ROWS_SHOWN)
  })

  it('rejects when the request fails, so the screen can say so', async () => {
    mocks.apiGet.mockRejectedValue(new Error('400 invalid types: thread'))
    await expect(searchThreadRows('strawberry')).rejects.toThrow('invalid types')
  })
})
