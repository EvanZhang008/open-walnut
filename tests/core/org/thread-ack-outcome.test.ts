/**
 * Where Walnut's rule says an acknowledged card goes (src/core/org/thread-ack-outcome.ts
 * ackOutcome: the node's hint, and the placement when the node has not decided in time).
 * The rule: its own result delivered and acknowledged: Closed, unless a task
 * it lists still works (Working) or waits on someone, something or a time
 * (Waiting). Fixtures: invented cards, one for each placement the rule can give.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { ackOutcome, ackWhy, taskStands, type AckTask } from '../../../src/core/org/thread-ack-outcome.js'
import { threadGroupOf, threadGroupWhy } from '../../../src/core/org/thread-groups.js'
import { withAwaits } from '../../../src/core/org/thread-ack.js'

const AT = '2030-01-01T08:00:00.000Z'

function card(title: string, tasks: string[], extra: Partial<OrgThread> = {}): OrgThread {
  return {
    id: 'th-aaaaaaaaaaaa', title, state: 'answered', createdAt: AT, updatedAt: AT, tasks,
    messages: [{ id: 'tm-aaaaaaaaaaaa', at: AT, text: title, via: 'chat' }],
    ...extra,
  }
}
const byId = (...xs: AckTask[]) => new Map(xs.map((x) => [x.id, x] as const))

describe('his Acknowledge sends the card where its work stands', () => {
  it('(1) "Shelf labels: version 2 is up", its task still in progress on another part: Working', () => {
    const t = card('Shelf labels: version 2 is up', ['t-labels'])
    const task: AckTask = { id: 't-labels', title: 'Shelf labels for both rooms', phase: 'IN_PROGRESS', user_status: { state: 'working' } }
    const r = ackOutcome(t, byId(task))
    expect(r.outcome).toBe('working')
    expect(r.waits).toEqual({ tasks: [{ id: 't-labels', title: 'Shelf labels for both rooms' }], replies: false, letter: false })
  })

  it('(2) "Lighthouse model: base built, lamp waits for a bulb", its task WAITING with what and until when: Waiting', () => {
    const t = card('Lighthouse model: base built, lamp waits for a bulb', ['t-lighthouse'])
    const task: AckTask = { id: 't-lighthouse', title: 'Build the lighthouse model', phase: 'WAITING', user_status: { state: 'waiting', waitingOn: 'a bulb in the morning', until: '2030-01-02T16:00:00.000Z' } }
    const r = ackOutcome(t, byId(task))
    expect(r.outcome).toBe('waiting')
    expect(r.waits?.tasks).toEqual([{ id: 't-lighthouse', title: 'Build the lighthouse model', waitingOn: 'a bulb in the morning', until: '2030-01-02T16:00:00.000Z' }])
  })

  it('(3) "Paper boats on a shelf: done", its task NEED_ACTION (the question answered, the result read): Closed', () => {
    const t = card('Paper boats on a shelf: done', ['t-boats'])
    const task: AckTask = { id: 't-boats', title: 'Paper-boat race', phase: 'NEED_ACTION', user_status: { state: 'read' } }
    expect(ackOutcome(t, byId(task))).toEqual({ outcome: 'closed', waits: null })
  })

  it('(4) "Seed list and bed plan on one page: done", its task in progress under another title: Working until the node unlinks it', () => {
    const t = card('Seed list and bed plan on one page: done', ['t-shed'])
    const task: AckTask = { id: 't-shed', title: 'Repaint the shed', phase: 'IN_PROGRESS', user_status: { state: 'working' } }
    expect(ackOutcome(t, byId(task)).outcome).toBe('working')
    expect(ackOutcome({ ...t, tasks: [] }, byId(task)).outcome).toBe('closed')
  })

  it('working outranks waiting; his reply on its way or a live letter waits; a COMPLETE or missing task holds nothing', () => {
    const t = card('Oven timer: fixed', ['t-a', 't-b', 't-gone'])
    const a: AckTask = { id: 't-a', title: 'Oven timer board', phase: 'WAITING', user_status: { state: 'waiting' } }
    const b: AckTask = { id: 't-b', title: 'Oven timer test', phase: 'IN_PROGRESS', user_status: { state: 'working' } }
    expect(ackOutcome(t, byId(a, b)).outcome).toBe('working')
    expect(ackOutcome(t, byId(a)).outcome).toBe('waiting')
    expect(ackOutcome(t, byId({ ...b, phase: 'COMPLETE' })).outcome).toBe('closed')
    expect(ackOutcome(t, new Map()).outcome).toBe('closed')
    const reply = { ...t, messages: [...t.messages, { id: 'tm-bbbbbbbbbbbb', at: AT, text: 'and the clock', via: 'chat' as const, delivery: { state: 'pending' as const, at: AT } }] }
    expect(ackOutcome(reply, new Map())).toEqual({ outcome: 'waiting', waits: { tasks: [], replies: true, letter: false } })
    expect(ackOutcome({ ...t, letter: { id: 'lt-1', task: 'lead-1', options: [] } }, new Map()).outcome).toBe('waiting')
  })

  it('what a task says of itself: its stored status, never its phase; an open task with none is in work', () => {
    expect(taskStands({ id: 'x', title: 'x', phase: 'IN_PROGRESS', user_status: { state: 'waiting' } })).toBe('waiting')
    expect(taskStands({ id: 'x', title: 'x', phase: 'IN_PROGRESS', user_status: { state: 'needs' } })).toBe('waiting')
    expect(taskStands({ id: 'x', title: 'x', phase: 'IN_PROGRESS', user_status: { state: 'read' } })).toBeNull()
    // Not started yet: its status says it waits.
    expect(taskStands({ id: 'x', title: 'x', phase: 'TODO', user_status: { state: 'waiting' } })).toBe('waiting')
    // No stored status (an older row): open, so in work, whatever its phase.
    expect(taskStands({ id: 'x', title: 'x', phase: 'TODO' })).toBe('working')
    expect(taskStands({ id: 'x', title: 'x', phase: 'WAITING' })).toBe('working')
    // A To read an older server stored as Waiting with toRead: its result is in.
    expect(taskStands({ id: 'x', title: 'x', phase: 'NEED_ACTION', user_status: { state: 'waiting', toRead: true } })).toBeNull()
    expect(taskStands({ id: 'x', title: 'x', phase: 'WAITING', user_status: { state: 'waiting', toRead: true, snoozed: true } })).toBe('waiting')
    expect(taskStands({ id: 'x', title: 'x', phase: 'NEED_ACTION', user_status: { state: 'read' } })).toBeNull()
    expect(taskStands({ id: 'x', title: 'x', phase: 'COMPLETE' })).toBeNull()
    expect(taskStands({ id: 'x', title: 'x', phase: 'COMPLETE', user_status: { state: 'working' } })).toBeNull()
  })

  it('the read says what holds a card he acknowledged, and the rule says why in a few words', () => {
    const held = card('Shelf labels: version 2 is up', ['t-labels'], { state: 'pending', ackedAt: AT })
    held.messages[0]!.answer = { text: 'Version 2 is up in the front room.', at: AT }
    const [t] = withAwaits([held], [{ id: 't-labels', title: 'Shelf labels for both rooms', phase: 'IN_PROGRESS' }])
    expect(t.awaits?.tasks.map((x) => x.id)).toEqual(['t-labels'])
    // Not placed yet: Acknowledged, whatever its work does.
    expect(threadGroupOf(t, false, Date.parse(AT))).toBe('known')
    // With his question never answered it is not over: still at work, whatever he acknowledged.
    const { answer: _none, ...unanswered } = t.messages[0]!
    expect(threadGroupWhy({ ...t, messages: [unanswered] } as typeof t, false, Date.parse(AT))).toMatchObject({ group: 'working', why: 'still_owed' })
    expect(ackWhy(ackOutcome(held, byId({ id: 't-labels', title: 'Shelf labels for both rooms', phase: 'IN_PROGRESS' }))))
      .toBe('\u201cShelf labels for both rooms\u201d still at work on it')
    expect(ackWhy(ackOutcome(held, byId({ id: 't-labels', title: 'Shelf labels for both rooms', phase: 'WAITING', user_status: { state: 'waiting' } }))))
      .toBe('waits on \u201cShelf labels for both rooms\u201d')
    expect(ackWhy(ackOutcome(held, new Map()))).toBe('nothing on it was still open')
  })
})
