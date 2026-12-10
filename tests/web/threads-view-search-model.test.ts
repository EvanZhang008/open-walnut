/**
 * The model of the search inside an agent's Threads view (web/src/components/org/threads-view-search.ts):
 * the scope it sends is exactly what the view lists under All (its node, then each thread of a task
 * below it the view lists), a hit is "here" only when the view lists it, and what the view keeps of
 * its search (a page view per node) is read back only in its own shape. The magnifier pressed with
 * the field open never loses the words in it.
 */
import { describe, expect, it, vi } from 'vitest'
import { THREADS_SEARCH_CLOSED, THREADS_VIEW_SCOPE_MAX, hitListedHere, isThreadsSearchKept, keepListedHere, threadsScopeNote, threadsViewScope, threadsViewScopeOf } from '../../web/src/components/org/threads-view-search'
import { THREAD_SCOPE_MAX } from '../../src/core/search/thread-docs'
import { pressSearchKey } from '@/components/org/ThreadsViewSearch'

const own = (id: string) => ({ id })
const below = (id: string, task: string) => ({ id, owner: { task_id: task, title: 'Seed bed' } })

describe('threads view search model', () => {
  it('scopes the node, then each thread of a task below the view lists, once each', () => {
    expect(threadsViewScope('node-garden', null)).toEqual(['node-garden'])
    expect(threadsViewScope('node-garden', [own('th-1'), below('th-2', 'task-bed'), below('th-2', 'task-bed'), below('th-3', 'task-pond')]))
      .toEqual(['node-garden', 'task-bed/th-2', 'task-pond/th-3'])
  })

  it('sends one scope whatever order the list is in: a thread popping to the top asks nothing new', () => {
    const a = [below('th-2', 'task-bed'), below('th-3', 'task-pond'), own('th-1')]
    const b = [below('th-3', 'task-pond'), own('th-1'), below('th-2', 'task-bed')]
    expect(threadsViewScope('node-garden', a)).toEqual(threadsViewScope('node-garden', b))
  })

  it('past the route\'s cap sends the node alone, never a scope the route refuses', () => {
    expect(THREADS_VIEW_SCOPE_MAX).toBe(THREAD_SCOPE_MAX)
    const many = Array.from({ length: THREADS_VIEW_SCOPE_MAX }, (_, i) => below(`th-${i}`, 'task-bed'))
    expect(threadsViewScope('node-garden', many)).toEqual(['node-garden'])
    expect(threadsViewScope('node-garden', many.slice(1))).toHaveLength(THREADS_VIEW_SCOPE_MAX)
  })

  it('keeps only the rows the view lists (a server that ignores within answers every agent\'s)', () => {
    const threads = [own('th-1'), below('th-2', 'task-bed')]
    const row = (node: string, threadId: string) => ({ node, threadId }) as never
    const answer = { rows: [row('node-garden', 'th-1'), row('node-orchard', 'th-5'), row('task-bed', 'th-2')], more: false }
    expect(keepListedHere(answer, 'node-garden', threads).rows).toEqual([row('node-garden', 'th-1'), row('task-bed', 'th-2')])
    const mine = { rows: [row('node-garden', 'th-1')], more: true }
    expect(keepListedHere(mine, 'node-garden', threads)).toBe(mine)
    // Rows taken out leave a screen short of full: it no longer says more threads match.
    const cut = { rows: [row('node-garden', 'th-1'), row('node-orchard', 'th-5')], more: true }
    expect(keepListedHere(cut, 'node-garden', threads)).toEqual({ rows: [row('node-garden', 'th-1')], more: false })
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

  it('says so when the scope was cut to the node alone, and only then', () => {
    const many = Array.from({ length: THREADS_VIEW_SCOPE_MAX }, (_, i) => below(`th-${i}`, 'task-bed'))
    expect(threadsViewScopeOf('node-garden', many)).toEqual({ scope: ['node-garden'], cut: true })
    expect(threadsViewScopeOf('node-garden', many.slice(1)).cut).toBe(false)
    // A node with no thread below sends itself alone, and that is no cut.
    expect(threadsViewScopeOf('node-garden', [own('th-mine')])).toEqual({ scope: ['node-garden'], cut: false })
    expect(threadsScopeNote(false, true)).toBe("Searching this agent's threads only. Turn on All agents to include its subtasks' threads.")
    expect(threadsScopeNote(true, true)).toBe('')
    expect(threadsScopeNote(false, false)).toBe('')
  })

  it('the magnifier puts the focus back in a field holding words, and closes an empty one', () => {
    const make = (open: boolean, query: string) => {
      const focus = vi.fn()
      return { open, query, fieldRef: { current: { focus } as unknown as HTMLInputElement }, openField: vi.fn(), close: vi.fn(), focus }
    }
    const shut = make(false, '')
    pressSearchKey(shut)
    expect(shut.openField).toHaveBeenCalledOnce()
    const typed = make(true, 'mulch')
    pressSearchKey(typed)
    expect(typed.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(typed.close).not.toHaveBeenCalled()
    const empty = make(true, '  ')
    pressSearchKey(empty)
    expect(empty.close).toHaveBeenCalledOnce()
  })
})
