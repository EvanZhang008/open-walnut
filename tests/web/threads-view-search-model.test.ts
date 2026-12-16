/**
 * The model of the search inside an agent's Threads view (web/src/components/org/threads-view-search.ts):
 * the scope it sends is exactly what the view lists under All (its node, then each thread of a task
 * below it the view lists), a hit is "here" only when the view lists it, and what the view keeps of
 * its search (a page view per node) is read back only in its own shape. The magnifier pressed with
 * the field open never loses the words in it. Off a phone layout the field always shows, so only the
 * words are a step there; and where the cards list draws, the hits this view holds become its thread
 * cards in the answer's order while other agents' stay rows. All agents carries over only from a
 * search that held words; the field shows over a view with no thread too; the
 * count line says other agents' share and follows the answer's own `more`.
 */
import { describe, expect, it, vi } from 'vitest'
import { THREADS_SEARCH_CLOSED, THREADS_VIEW_SCOPE_MAX, foundCountLine, foundHitsOf, hitListedHere, isThreadsSearchKept, keepListedHere, keptWithWords, searchFieldOpen, threadOfHit, threadsScopeNote, threadsViewScope, threadsViewScopeOf } from '../../web/src/components/org/threads-view-search'
import { placeOwed, searchEnds, searchStepOf } from '../../web/src/components/org/threads-search-place'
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

  it('shows the field always off a phone, and on a phone only once its key opened it', () => {
    const closed = THREADS_SEARCH_CLOSED
    const opened = { open: true, q: '', all: false }
    expect(searchFieldOpen(closed, false)).toBe(true)
    expect(searchFieldOpen(opened, false)).toBe(true)
    expect(searchFieldOpen(closed, true)).toBe(false)
    expect(searchFieldOpen(opened, true)).toBe(true)
  })

  it('off a phone only the words are a step: the field never opens or goes', () => {
    const empty = searchStepOf(THREADS_SEARCH_CLOSED, false)
    const words = searchStepOf({ open: true, q: 'mulch', all: false }, false)
    expect(empty).toEqual({ open: true, words: false })
    expect(words).toEqual({ open: true, words: true })
    // Blank words are no words.
    expect(searchStepOf({ open: true, q: '   ', all: false }, false)).toEqual({ open: true, words: false })
    // The words going ends the search and owes the place read as they came; nothing else does.
    expect(searchEnds(words, empty)).toBe(true)
    expect(placeOwed(words, empty, true)).toBe('words')
    expect(searchEnds(empty, words)).toBe(false)
    expect(searchEnds(empty, empty)).toBe(false)
  })

  it('on a phone the key\'s open and the words are both steps, as before', () => {
    expect(searchStepOf(THREADS_SEARCH_CLOSED, true)).toEqual({ open: false, words: false })
    expect(searchStepOf({ open: true, q: '', all: false }, true)).toEqual({ open: true, words: false })
    expect(searchStepOf({ open: true, q: 'mulch', all: false }, true)).toEqual({ open: true, words: true })
    // Words kept under a closed field are not a search.
    expect(searchStepOf({ open: false, q: 'mulch', all: false }, true)).toEqual({ open: false, words: false })
    expect(searchEnds(searchStepOf({ open: true, q: '', all: false }, true), searchStepOf(THREADS_SEARCH_CLOSED, true))).toBe(true)
  })

  it('keeps a search with words open at any width, and an emptied one closed with All agents off', () => {
    // Off a phone: words keep it open, so a window resized to a phone's width still shows it.
    const typed = keptWithWords(THREADS_SEARCH_CLOSED, 'mulch', false)
    expect(typed).toEqual({ open: true, q: 'mulch', all: false })
    expect(searchStepOf(typed, true)).toEqual({ open: true, words: true })
    expect(keptWithWords({ open: true, q: 'mulch', all: true }, 'mulch bark', false)).toEqual({ open: true, q: 'mulch bark', all: true })
    // Emptied: closed for a phone's width, and the next search starts in this view again.
    expect(keptWithWords({ open: true, q: 'mulch', all: true }, '', false)).toEqual(THREADS_SEARCH_CLOSED)
    expect(keptWithWords({ open: true, q: 'mulch', all: true }, '  ', false)).toEqual({ open: false, q: '  ', all: false })
    // On a phone the field stays as its key left it, All agents with it.
    expect(keptWithWords({ open: true, q: 'mulch', all: true }, '', true)).toEqual({ open: true, q: '', all: true })
    expect(keptWithWords({ open: true, q: '', all: false }, 'mulch', true)).toEqual({ open: true, q: 'mulch', all: false })
  })

  it('carries All agents over only from a search that already held words (off a phone)', () => {
    // Kept on over an empty field (a phone's, before the window grew; older data): the next search starts in this view.
    expect(keptWithWords({ open: true, q: '', all: true }, 'mulch', false)).toEqual({ open: true, q: 'mulch', all: false })
    expect(keptWithWords({ open: true, q: '   ', all: true }, 'mulch', false)).toEqual({ open: true, q: 'mulch', all: false })
    expect(keptWithWords({ open: false, q: '', all: true }, 'm', false)).toEqual({ open: true, q: 'm', all: false })
    // Turned on beside words, it stays on while the words change.
    expect(keptWithWords({ open: true, q: 'm', all: true }, 'mu', false)).toEqual({ open: true, q: 'mu', all: true })
  })

  it('counts what the hits show, other agents\' share, and follows the answer\'s own more', () => {
    expect(foundCountLine(0, 0, false)).toBe('')
    expect(foundCountLine(0, 0, true)).toBe('')
    expect(foundCountLine(1, 0, false)).toBe('1 thread')
    expect(foundCountLine(3, 0, false)).toBe('3 threads')
    expect(foundCountLine(5, 2, false)).toBe('5 threads, 2 in other agents')
    expect(foundCountLine(1, 1, false)).toBe('1 thread, 1 in other agents')
    expect(foundCountLine(20, 0, true)).toBe('20+ threads')
    // A hit left out here (its thread gone from the view) leaves 19 of a cut answer: more still match.
    expect(foundCountLine(19, 0, true)).toBe('19+ threads')
    expect(foundCountLine(19, 4, true)).toBe('19+ threads, 4 in other agents')
  })

  it('draws the hits this view holds as cards and other agents\' as rows, each in the answer\'s order', () => {
    const threads = [own('th-1'), below('th-2', 'task-bed'), own('th-3')]
    const hit = (node: string, threadId: string) => ({ node, threadId, title: threadId, closed: false })
    // Best first: a thread of a task below, another agent's, the node's own, another agent's, the node's own.
    const rows = [hit('task-bed', 'th-2'), hit('node-orchard', 'th-8'), hit('node-garden', 'th-3'), hit('node-pond', 'th-1'), hit('node-garden', 'th-1')]
    const found = foundHitsOf(rows, 'node-garden', threads)
    expect(found.cards.map((r) => `${r.node}/${r.threadId}`)).toEqual(['task-bed/th-2', 'node-garden/th-3', 'node-garden/th-1'])
    expect(found.others.map((r) => `${r.node}/${r.threadId}`)).toEqual(['node-orchard/th-8', 'node-pond/th-1'])
    // Each card's thread is the view's own record of it.
    expect(found.cards.map((r) => threadOfHit(r, 'node-garden', threads))).toEqual([threads[1], threads[2], threads[0]])
  })

  it('a hit whose thread the view does not hold is neither a card nor a row', () => {
    const threads = [own('th-1'), below('th-2', 'task-bed')]
    const hit = (node: string, threadId: string) => ({ node, threadId, title: threadId, closed: false })
    // The node's own thread deleted since the index read it: no card to draw, and a row would open nothing.
    expect(foundHitsOf([hit('node-garden', 'th-gone')], 'node-garden', threads)).toEqual({ cards: [], others: [] })
    // One id on two nodes: the node's own thread is not the other agent's hit.
    expect(threadOfHit(hit('node-orchard', 'th-1'), 'node-garden', threads)).toBeUndefined()
    expect(threadOfHit(hit('node-garden', 'th-2'), 'node-garden', threads)).toBeUndefined()
    expect(threadOfHit(hit('task-bed', 'th-2'), 'node-garden', threads)).toBe(threads[1])
    expect(threadOfHit(hit('node-garden', 'th-1'), 'node-garden', null)).toBeUndefined()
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
