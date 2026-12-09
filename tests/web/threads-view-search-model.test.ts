/**
 * The model of the search inside an agent's Threads view (web/src/components/org/threads-view-search.ts):
 * the scope it sends is exactly what the view lists under All (its node, then each thread of a task
 * below it the view lists), a hit is "here" only when the view lists it, and what the view keeps of
 * its search (a page view per node) is read back only in its own shape.
 */
import { describe, expect, it } from 'vitest'
import { THREADS_SEARCH_CLOSED, hitListedHere, isThreadsSearchKept, threadsViewScope } from '../../web/src/components/org/threads-view-search'

const own = (id: string) => ({ id })
const below = (id: string, task: string) => ({ id, owner: { task_id: task, title: 'Seed bed' } })

describe('threads view search model', () => {
  it('scopes the node, then each thread of a task below the view lists, once each', () => {
    expect(threadsViewScope('node-garden', null)).toEqual(['node-garden'])
    expect(threadsViewScope('node-garden', [own('th-1'), below('th-2', 'task-bed'), below('th-2', 'task-bed'), below('th-3', 'task-pond')]))
      .toEqual(['node-garden', 'task-bed/th-2', 'task-pond/th-3'])
  })

  it('a hit is here when it is the node\'s own or a thread of a task below the view lists', () => {
    const threads = [own('th-1'), below('th-2', 'task-bed')]
    expect(hitListedHere({ node: 'node-garden', threadId: 'th-9' }, 'node-garden', threads)).toBe(true)
    expect(hitListedHere({ node: 'task-bed', threadId: 'th-2' }, 'node-garden', threads)).toBe(true)
    expect(hitListedHere({ node: 'task-bed', threadId: 'th-7' }, 'node-garden', threads)).toBe(false)
    expect(hitListedHere({ node: 'node-orchard', threadId: 'th-1' }, 'node-garden', threads)).toBe(false)
  })

  it('keeps open, words and All agents, and refuses any other shape', () => {
    expect(isThreadsSearchKept(THREADS_SEARCH_CLOSED)).toBe(true)
    expect(isThreadsSearchKept({ open: true, q: 'mulch', all: true })).toBe(true)
    expect(isThreadsSearchKept({ open: true, q: 3, all: false })).toBe(false)
    expect(isThreadsSearchKept({ open: true, q: 'x'.repeat(501), all: false })).toBe(false)
    expect(isThreadsSearchKept('mulch')).toBe(false)
  })
})
