/**
 * An ask a hit of a node's Threads search left goes with the search (web/src/components/org/thread-focus.ts
 * dropSearchAsk, called by useThreadsViewSearch.ts as the search ends; 2026-12-10 review): a hit
 * clicked before the list loaded no longer opens its page once the list comes, outside any search.
 * Any other ask (a chat message's thread line) is left to the views that take it.
 */
import { describe, expect, it } from 'vitest'
import { askThreadFocus, dropSearchAsk, threadFocusAsk } from '@/components/org/thread-focus'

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
})
