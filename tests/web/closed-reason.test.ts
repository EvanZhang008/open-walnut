/**
 * Every closed row of a node's Threads says why in plain words, and who did it
 * (web/src/components/org/closed-reason.ts): him, Walnut, the node by its name, or another task by
 * its title (review 2026-11-30: a merge by another task read as the node's).
 */
import { describe, expect, it } from 'vitest'
import { closedReason, whoDid } from '../../web/src/components/org/closed-reason'

const W = { name: 'Garden VP', node: 'lead-1', tasks: [{ id: 'lead-1', title: 'Garden VP task' }, { id: 'task-9', title: 'Seed order' }] }
const at = '2026-11-30T09:00:00.000Z'

describe('why a closed thread is closed', () => {
  it('names who did it: him, Walnut, this node, another task by its title', () => {
    expect(whoDid('human', W)).toBe('you')
    expect(whoDid('agent', W)).toBe('Walnut')
    expect(whoDid('task:lead-1', W)).toBe('Garden VP')
    expect(whoDid('task:task-9', W)).toBe('Seed order')
    expect(whoDid('task:task-gone', W)).toBe('another task')
    expect(whoDid(undefined, W)).toBe('Garden VP')
  })

  it('says the reason of every kind', () => {
    expect(closedReason({ closed: { how: 'dropped', at, by: 'task:task-9' }, mergedInto: { id: 'th-1', title: 'Fence', at, by: 'task:task-9' } } as never, W)).toBe('Merged into \u201cFence\u201d by Seed order')
    expect(closedReason({ closed: { how: 'moved', at, by: 'agent' }, movedTo: { task: 'x', title: 'Seeds', at } } as never, W)).toBe('Moved to Seeds')
    expect(closedReason({ closed: { how: 'acked', at, by: 'human' } } as never, W)).toBe('You acknowledged it')
    expect(closedReason({ closed: { how: 'acked', at, by: 'task:lead-1' } } as never, W)).toBe('Closed by Garden VP')
    expect(closedReason({ closed: { how: 'dropped', at, by: 'human' } } as never, W)).toBe('You dropped it')
    expect(closedReason({ closed: { how: 'dropped', at, by: 'agent' } } as never, W)).toBe('Dropped by Walnut')
    // Walnut closed it, nothing being left on it for him (src/core/org/thread-settle.ts).
    expect(closedReason({ closed: { how: 'acked', at, by: 'agent', settled: 'chat' } } as never, W)).toBe('Answered in the chat')
    expect(closedReason({ closed: { how: 'acked', at, by: 'agent', settled: 'day' } } as never, W)).toBe('Done, a day passed')
    expect(closedReason({ closed: { how: 'acked', at, by: 'agent' } } as never, W)).toBe('Closed by Walnut')
    // The node closed it as finished, with its one line of why (src/core/org/thread-node-close.ts).
    expect(closedReason({ closed: { how: 'acked', at, by: 'task:lead-1', why: 'The canes are in.' } } as never, W)).toBe('Closed by Garden VP: The canes are in.')
    expect(closedReason({ closed: { how: 'dropped', at, by: 'task:lead-1', why: 'The order was cancelled.' } } as never, W)).toBe('Dropped by Garden VP: The order was cancelled.')
    // Walnut closed it as its task completed a day ago (src/core/org/thread-complete-close.ts).
    expect(closedReason({ closed: { how: 'acked', at, by: 'agent', settled: 'complete', why: 'Its task was completed 2026-12-07.' } } as never, W)).toBe('Closed by Walnut: Its task was completed 2026-12-07.')
  })
})
