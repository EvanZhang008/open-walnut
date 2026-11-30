/**
 * Which thread a task's Needs you card shows (web/src/components/org/thread-ask-model.ts): the one
 * its status names while it waits, else another of the task's that waits (the named one merged,
 * closed or answered in Threads before the status caught up), else none, and the card is one line.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { threadShown, waitingThreads } from '../../web/src/components/org/thread-ask-model'

const NOW = Date.parse('2026-11-30T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const thread = (id: string, over: Partial<OrgThread> = {}): OrgThread => ({
  id, title: `Bed ${id}`, state: 'needs', createdAt: ago(60), updatedAt: ago(10), needsAt: ago(10), messages: [], ...over,
} as OrgThread)

describe('the thread a task\'s Needs you card shows', () => {
  it('the one the status names while it waits', () => {
    const list = [thread('th-a', { needsAt: ago(2) }), thread('th-b', { needsAt: ago(30) })]
    expect(threadShown(list, { id: 'th-b' }, NOW)?.id).toBe('th-b')
  })

  it('the named one closed, merged or answered: the first other one that waits, newest change first', () => {
    const list = [
      thread('th-gone', { closed: { by: 'human', at: ago(1) } } as Partial<OrgThread>),
      thread('th-old', { needsAt: ago(40) }),
      thread('th-new', { needsAt: ago(3) }),
      thread('th-moved', { state: 'working' }),
    ]
    expect(threadShown(list, { id: 'th-gone' }, NOW)?.id).toBe('th-new')
    expect(threadShown(list, { id: 'th-moved' }, NOW)?.id).toBe('th-new')
    expect(waitingThreads(list, NOW).map((t) => t.id)).toEqual(['th-new', 'th-old'])
  })

  it('none waits, a snoozed one or one of a task below only, or the list not read: none (the one line)', () => {
    const snoozed = thread('th-sleep', { snoozed: { until: new Date(NOW + 3_600_000).toISOString(), at: ago(1) } })
    const below = thread('th-below', { owner: { task_id: 'task-hedge', title: 'Trim the hedge' } } as Partial<OrgThread>)
    expect(threadShown([thread('th-a', { state: 'answered' }), snoozed, below], { id: 'th-a' }, NOW)).toBeUndefined()
    expect(threadShown(null, { id: 'th-a' }, NOW)).toBeUndefined()
  })
})
