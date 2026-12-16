/**
 * An ask a hit of a node's Threads search left goes with the search (web/src/components/org/thread-focus.ts
 * dropSearchAsk, called by useThreadsViewSearch.ts as the search ends; 2026-12-10 review): a hit
 * clicked before the list loaded no longer opens its page once the list comes, outside any search.
 * Any other ask (a chat message's thread line) is left to the views that take it, and is the one the
 * found cards over a list give way to (outsideAskSeq): each new one by its own number, a hit's never.
 */
import { describe, expect, it } from 'vitest'
import { askThreadFocus, dropSearchAsk, outsideAskSeq, takeThreadFocus, threadFocusAsk } from '@/components/org/thread-focus'

describe('a search hit\'s ask', () => {
  it('goes when the node\'s search ends', () => {
    askThreadFocus('task-marigold', 'th-marigold', { no: 7, search: true })
    expect(threadFocusAsk('task-marigold')).toBe('th-marigold')
    dropSearchAsk('task-marigold')
    expect(threadFocusAsk('task-marigold')).toBeNull()
  })

  it('leaves an ask that is not the search\'s, and the asks of other nodes', () => {
    askThreadFocus('task-yarrow', 'th-yarrow')
    askThreadFocus('task-sorrel', 'th-sorrel', { search: true })
    dropSearchAsk('task-yarrow')
    dropSearchAsk('task-comfrey')
    expect(threadFocusAsk('task-yarrow')).toBe('th-yarrow')
    expect(threadFocusAsk('task-sorrel')).toBe('th-sorrel')
  })

  it('is never an ask from outside the search; a thread line\'s is, each new one by a higher number', () => {
    expect(outsideAskSeq('task-lovage')).toBe(0)
    expect(outsideAskSeq(undefined)).toBe(0)
    askThreadFocus('task-lovage', 'th-lovage', { no: 3, search: true })
    expect(outsideAskSeq('task-lovage')).toBe(0)
    askThreadFocus('task-lovage', 'th-lovage')
    const first = outsideAskSeq('task-lovage')
    expect(first).toBeGreaterThan(0)
    // Another node's ask is not this node's.
    expect(outsideAskSeq('task-hyssop')).toBe(0)
    askThreadFocus('task-lovage', 'th-chervil')
    expect(outsideAskSeq('task-lovage')).toBeGreaterThan(first)
  })

  it('an outside ask a view took is kept a moment more, then gone', () => {
    const t0 = 1_800_000_000_000
    askThreadFocus('task-borage', 'th-borage', {}, t0)
    takeThreadFocus('task-borage', 'th-borage', t0 + 100)
    expect(outsideAskSeq('task-borage', t0 + 2_000)).toBeGreaterThan(0)
    expect(outsideAskSeq('task-borage', t0 + 4_000)).toBe(0)
  })
})
