/**
 * A task whose spelling lookup did not finish (src/core/search/build.ts taskDocForIndex) is indexed
 * without its new fixes and synced again later, a bounded number of times: before 2026-12-12 it
 * kept no new fix until its next write (review of the stored-typos move to a worker).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-spelling-retry'))
vi.mock('../../../src/core/sessions/user-asks.js', () => ({ readPersonWords: async () => 'the quorvade step and the permisson' }))

import { _resetSpellingRetriesForTesting, _spellingRetriesForTesting, taskDocForIndex } from '../../../src/core/search/build.js'
import { clearTaskSearchRequeue, setTaskSearchRequeue } from '../../../src/core/search/task-requeue.js'
import type { SearchIndex } from '../../../src/lib/hybrid-search/index.js'
import type { Task } from '../../../src/core/types.js'

const task = {
  id: 'mtq1spel-0001', title: 'Pipeline watch', category: 'Inbox', project: 'marina', priority: 'none',
  status: 'todo', phase: 'TODO', source: 'local', created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z',
} as Task

function indexAnswering(complete: () => boolean): SearchIndex {
  return { spellingCorrections: async () => ({ fixes: complete() ? ['permission'] : [], complete: complete(), learned: 0 }) } as unknown as SearchIndex
}

afterEach(() => { _resetSpellingRetriesForTesting(); vi.useRealTimers() })

describe('a spelling lookup that did not finish', () => {
  it('is synced again after 1, 5 and 30 minutes, then left to the task\'s next write', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const asked: string[] = []
    const hook = (id: string) => { asked.push(id) }
    setTaskSearchRequeue(hook)
    try {
      const index = indexAnswering(() => false)
      expect((await taskDocForIndex(index, task))?.meta ?? '').not.toContain('permission')
      for (const [ms, n] of [[60_000, 1], [5 * 60_000, 2], [30 * 60_000, 3]] as const) {
        await vi.advanceTimersByTimeAsync(ms - 1)
        expect(asked).toHaveLength(n - 1)
        await vi.advanceTimersByTimeAsync(1)
        expect(asked).toEqual(Array(n).fill(task.id))
        // The requeued sync's lookup fails again.
        await taskDocForIndex(index, task)
      }
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
      expect(asked).toHaveLength(3)
    } finally {
      clearTaskSearchRequeue(hook)
    }
  })

  it('a lookup that finishes on the retry ends the retries, and the doc has its fixes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const asked: string[] = []
    const hook = (id: string) => { asked.push(id) }
    setTaskSearchRequeue(hook)
    try {
      let done = false
      const index = indexAnswering(() => done)
      await taskDocForIndex(index, task)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(asked).toHaveLength(1)
      done = true
      expect((await taskDocForIndex(index, task))?.meta ?? '').toContain('permission')
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
      expect(asked).toHaveLength(1)
    } finally {
      clearTaskSearchRequeue(hook)
    }
  })

  // Review of 2026-12-12: a retry that fired stayed in the table until its task synced again, which
  // a deleted task, or a follower's copy (no queue takes the requeue), never does; at 1,000 entries
  // no new failure got a retry.
  it('a retry that fired no longer counts against the bound: a later failure still gets its retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const index = indexAnswering(() => false)
    for (let i = 0; i < 1_000; i++) await taskDocForIndex(index, { ...task, id: `mtq1gone-${i}` })
    expect(_spellingRetriesForTesting().waiting).toBe(1_000)
    // No queue here takes the requeues, and the tasks never sync again.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(_spellingRetriesForTesting().waiting).toBe(0)
    await taskDocForIndex(index, task)
    expect(_spellingRetriesForTesting().waiting).toBe(1)
  })
})
