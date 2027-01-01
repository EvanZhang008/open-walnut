/**
 * Which thread a task's Needs you card shows (web/src/components/org/thread-ask-model.ts): the one
 * its status names while it waits, else another of the task's that waits (the named one merged,
 * closed or answered in Threads before the status caught up), else none, and the card is one line.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { heldThreadOf, threadShown, waitingThreads } from '../../web/src/components/org/thread-ask-model'
import { sameWords } from '../../src/core/org/title-said'
import { askCardThreadOf, heldAskThreadOf, type UserStatus } from '../../src/core/user-status'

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

/**
 * Experiment ask_threads: a task's ask item names the thread that holds it (threadId); the row draws
 * that thread's card only once it is read and still holds the item, and the item's own card otherwise
 * (never nothing, never both).
 */
describe('the thread holding a task\'s ask item', () => {
  const ask = { kind: 'ask' as const, id: 'ask-roses', summary: 'Prune the roses now or in March?', threadId: 'th-roses' }
  const status = (over: Partial<UserStatus> = {}): UserStatus => ({ state: 'needs', source: 'session', ask: ask.summary, actions: [ask], ...over } as UserStatus)
  const heldThread = (over: Partial<OrgThread> = {}) => thread('th-roses', { heldAsk: { id: 'ask-roses', ask: ask.summary, was: 'pending' }, ...over } as Partial<OrgThread>)

  it('the status names it on the item: the thread, its item, its words', () => {
    expect(heldAskThreadOf(status())).toEqual({ id: 'th-roses', title: ask.summary, ask: ask.summary, more: 0, item: 'ask-roses' })
    expect(askCardThreadOf(status())?.id).toBe('th-roses')
  })

  it('no thread named, a snoozed item, another kind, or a status that waits or is done: none, the item draws as before', () => {
    expect(heldAskThreadOf(status({ actions: [{ ...ask, threadId: undefined }] }))).toBeNull()
    expect(heldAskThreadOf(status({ actions: [{ ...ask, snoozedUntil: new Date(NOW + 3_600_000).toISOString() }] }))).toBeNull()
    expect(heldAskThreadOf(status({ actions: [{ ...ask, kind: 'letter' }] }))).toBeNull()
    for (const state of ['waiting', 'read', 'done'] as const) expect(heldAskThreadOf(status({ state })), state).toBeNull()
    expect(heldAskThreadOf(null)).toBeNull()
  })

  it('a turn runs that is no answer of his: the item names its thread still', () => {
    expect(heldAskThreadOf(status({ state: 'working' }))?.id).toBe('th-roses')
  })

  it('its own thread\'s Needs you comes first', () => {
    const own = status({ source: 'thread', threads: { id: 'th-own', title: 'Water the beds', needs: 1 } } as Partial<UserStatus>)
    expect(askCardThreadOf(own)?.id).toBe('th-own')
  })

  it('the card draws once the list is read and the thread still holds the item', () => {
    const ref = { id: 'th-roses', item: 'ask-roses' }
    expect(heldThreadOf([heldThread()], ref, NOW)?.id).toBe('th-roses')
    // Not read yet, gone, closed, snoozed, a task below's, or holding another ask: none, the row falls back.
    expect(heldThreadOf(null, ref, NOW)).toBeUndefined()
    expect(heldThreadOf([thread('th-other')], ref, NOW)).toBeUndefined()
    expect(heldThreadOf([heldThread({ closed: { by: 'agent', at: ago(1) } } as Partial<OrgThread>)], ref, NOW)).toBeUndefined()
    expect(heldThreadOf([heldThread({ snoozed: { until: new Date(NOW + 3_600_000).toISOString(), at: ago(1) } })], ref, NOW)).toBeUndefined()
    expect(heldThreadOf([heldThread({ owner: { task_id: 'task-hedge', title: 'Trim the hedge' } } as Partial<OrgThread>)], ref, NOW)).toBeUndefined()
    expect(heldThreadOf([heldThread({ heldAsk: { id: 'ask-tulips', ask: 'Tulips?', was: 'pending' } } as Partial<OrgThread>)], ref, NOW)).toBeUndefined()
    expect(heldThreadOf([thread('th-roses')], ref, NOW)).toBeUndefined()
  })
})

describe('two texts of a card that are one and the same (title-said.ts)', () => {
  it('the same characters as drawn: spacing, emphasis and heading marks aside', () => {
    expect(sameWords('Prune the roses  now or in March?', '  Prune the roses now\nor in March? ')).toBe(true)
    expect(sameWords('## **Prune** the roses', 'Prune the roses')).toBe(true)
  })
  it('any other text is another one, however near it reads: both show', () => {
    for (const x of ['Roses', 'Prune the roses now\u2026', 'prune the roses now or in March?', 'Prune the roses now or in March', 'Should we prune the roses now or in March?', '', null]) {
      expect(sameWords(x, 'Prune the roses now or in March?')).toBe(false)
    }
    expect(sameWords('', '')).toBe(false)
  })
})
