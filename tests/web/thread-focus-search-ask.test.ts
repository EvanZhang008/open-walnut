/**
 * The ask the found cards over a node's Threads list give way to (web/src/components/org/thread-focus.ts
 * outsideAskSeq, read by useThreadsViewSearch.ts): an ask from outside the search (a chat message's
 * thread line), each new one by its own number, kept a moment more once a view took it.
 */
import { describe, expect, it } from 'vitest'
import { askThreadFocus, outsideAskSeq, takeThreadFocus } from '@/components/org/thread-focus'

describe('an ask from outside the search', () => {
  it('is counted by its number, each new one by a higher number', () => {
    expect(outsideAskSeq('task-lovage')).toBe(0)
    expect(outsideAskSeq(undefined)).toBe(0)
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
