/**
 * A card out of his sight on a node whose own task is complete closes (2026-12-02: five working
 * cards, summaries five to eight days old, sat on four completed nodes; no session is left to write on
 * them and the sweep only looked at pending ones). src/core/org/thread-ended.ts endedWhy, closeEnded.
 */
import { describe, expect, it } from 'vitest'
import { closeEnded, ENDED_MS, endedWhy, type EndedTask } from '../../../src/core/org/thread-ended.js'
import { THREAD_STATES, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const NOW = Date.parse('2026-12-02T05:00:00Z')
const DAY = 24 * 3600_000
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const NODE = 't-bakery'

/** The node's own task and the one other task a thread may name, by default both complete four days ago. */
const store = (node: Partial<EndedTask> | null = {}, other: Partial<EndedTask> | null = {}) => {
  const m = new Map<string, EndedTask>()
  if (node) m.set(NODE, { id: NODE, phase: 'COMPLETE', completed_at: ago(4 * DAY), ...node })
  if (other) m.set('t-oven', { id: 't-oven', phase: 'COMPLETE', completed_at: ago(4 * DAY), ...other })
  return m
}

/** The node's words as stored, acted on by him or not. */
const said = (name: string, text: string, days: number, over: Record<string, unknown> = { acted: { at: ago(6.5 * DAY), how: 'ack' } }) => ({
  name, text, at: ago(days * DAY), filedAt: ago(days * DAY), kind: 'update', from: name === 'A1' ? 'opener' : 'summary', ...over,
})
/** A card the node opened from a status line, no message of his, its summary a week old; he acknowledged both. */
const card = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-bread01', title: 'Proof the dough', titled: true, state: 'working', messages: [],
  opener: { text: 'Proofing the dough overnight.', at: ago(8 * DAY), from: 'node', by: `task:${NODE}`, req: 1, round: 'A', replies: [said('A1', 'Proofing the dough overnight.', 8), said('A2', 'Proofing now.', 7)] } as never,
  reply: 'Proofing now.', replyAt: ago(7 * DAY), createdAt: ago(8 * DAY), updatedAt: ago(7 * DAY), by: `task:${NODE}`, ...over,
}) as OrgThread

const asked = { id: 'tm-bread0101', at: ago(6 * DAY), text: 'how long does it prove?', via: 'chat' }

describe('a card on a node whose own task is complete', () => {
  it('closes as node_done, in each state out of his sight', () => {
    for (const state of ['new', 'working', 'pending'] as const) {
      expect(endedWhy(card({ state }), NODE, store(), NOW), state).toBe('node_done')
    }
    const r = closeEnded({ version: 1, taskId: NODE, threads: [card()] } as ThreadsFile, store(), NOW)
    expect(r.closed).toEqual([{ id: 'th-bread01', why: 'node_done' }])
    expect(r.file.threads[0].closed).toMatchObject({ how: 'dropped', by: 'agent' })
  })

  it('waits for ENDED_MS after the task completed, and for a task that is not complete or not in the store', () => {
    expect(endedWhy(card(), NODE, store({ completed_at: ago(ENDED_MS) }), NOW)).toBe('node_done')
    expect(endedWhy(card(), NODE, store({ completed_at: ago(ENDED_MS - 60_000) }), NOW)).toBeNull()
    expect(endedWhy(card(), NODE, store({ phase: 'IN_PROGRESS' }), NOW)).toBeNull()
    expect(endedWhy(card(), NODE, store({ phase: 'NEED_ACTION' }), NOW)).toBeNull()
    expect(endedWhy(card(), NODE, store(null), NOW), 'unknown is not ended').toBeNull()
  })

  it('never closes for Main, a VP or a router, which do not complete', () => {
    for (const org_role of ['main', 'lead', 'router'] as const) expect(endedWhy(card(), NODE, store({ org_role }), NOW), org_role).toBeNull()
  })

  it('never closes a card that holds anything for him', () => {
    const keep: Array<[string, Partial<OrgThread>]> = [
      ['needs', { state: 'needs', needsAt: ago(7 * DAY) }],
      ['answered', { state: 'answered' }],
      ['watched', { watched: { at: ago(DAY), by: 'human' } } as never],
      ['snoozed', { snoozed: { until: ago(-DAY), at: ago(DAY), by: 'human' } } as never],
      ['acknowledged, the AI still placing it (pending only)', { state: 'pending', ackedAt: ago(DAY) }],
      ['a decision letter', { letter: { id: 'lt-1', task: 't-oven', options: [] } } as never],
      ['opened by a decision letter', { opener: { text: 'A letter asks.', at: ago(8 * DAY), from: 'letter', ref: 'lt-bread', by: `task:${NODE}` } } as never],
      ['the task\'s own ask', { reportAsk: { id: 'ask-1', at: ago(DAY) } } as never],
      ['a Board choice', { choice: { board: 'b-1', id: 'c-1', options: [] } } as never],
      ['his word unanswered', { messages: [asked] } as never],
      ['his reply on its way', { messages: [{ ...asked, delivery: { state: 'pending', at: ago(DAY) } }] } as never],
    ]
    for (const [what, over] of keep) expect(endedWhy(card(over), NODE, store(), NOW), what).toBeNull()
    // A closed or moved card is no one's to close again.
    expect(endedWhy(card({ closed: { how: 'dropped', at: ago(DAY), by: 'agent' } } as never), NODE, store(), NOW)).toBeNull()
    expect(endedWhy(card({ movedTo: { taskId: 't-x', threadId: 'th-x', at: ago(DAY) } } as never), NODE, store(), NOW)).toBeNull()
  })

  it('closes once his word was answered and he read the answer, and never on a bare thanks it did not need to answer', () => {
    const answered = { ...asked, answer: { text: 'Overnight.', at: ago(6 * DAY - 60_000) }, readAt: ago(5 * DAY) }
    expect(endedWhy(card({ messages: [answered] as never }), NODE, store(), NOW)).toBe('node_done')
    const thanks = { id: 'tm-bread0102', at: ago(5 * DAY), text: 'ok, thanks', via: 'chat' }
    expect(endedWhy(card({ messages: [answered, thanks] as never }), NODE, store(), NOW)).toBe('node_done')
  })

  it('keeps a card whose answer he has not read: that result is still his to read, in every state out of his sight', () => {
    // Review 2026-12-02: a working card with an answer he never read is shown to him long before ENDED_MS.
    const unread = { ...asked, answer: { text: 'Overnight.', at: ago(6 * DAY - 60_000) } }
    for (const state of ['new', 'working', 'pending'] as const) {
      expect(endedWhy(card({ state, messages: [unread] as never }), NODE, store(), NOW), state).toBeNull()
    }
    // Read before the answer was given is not read.
    const stale = { ...unread, readAt: ago(7 * DAY) }
    expect(endedWhy(card({ messages: [stale] as never }), NODE, store(), NOW)).toBeNull()
  })

  it('keeps a card with a numbered reply still his; one that only tells how the work goes, or one he acted on, holds nothing', () => {
    const words = (over: Record<string, unknown>) => card({ opener: { ...card().opener, replies: [said('A1', 'Proofing the dough overnight.', 8), said('A2', 'Proofing now.', 7, over)] } as never })
    expect(endedWhy(words({}), NODE, store(), NOW), 'unread').toBeNull()
    expect(endedWhy(words({ snoozed: { until: ago(-DAY), at: ago(DAY), by: 'human' } }), NODE, store(), NOW), 'snoozed until tomorrow').toBeNull()
    expect(endedWhy(words({ told: true, acted: { at: ago(7 * DAY), how: 'told' } }), NODE, store(), NOW), 'told').toBe('node_done')
    expect(endedWhy(words({ acted: { at: ago(6 * DAY), how: 'ack' } }), NODE, store(), NOW), 'read').toBe('node_done')
  })

  it('also needs every other task it names to be complete for ENDED_MS and showing him nothing', () => {
    expect(endedWhy(card({ tasks: ['t-oven'] }), NODE, store(), NOW)).toBe('node_done')
    expect(endedWhy(card({ tasks: ['t-oven', NODE] }), NODE, store(), NOW), 'its own task is not another').toBe('node_done')
    expect(endedWhy(card({ tasks: ['t-oven'] }), NODE, store({}, { phase: 'IN_PROGRESS' }), NOW), 'a named task still open').toBeNull()
    expect(endedWhy(card({ tasks: ['t-oven'] }), NODE, store({}, { completed_at: ago(DAY) }), NOW)).toBeNull()
    expect(endedWhy(card({ tasks: ['t-oven'] }), NODE, store({}, null), NOW)).toBeNull()
    const below = (state: string) => () => [{ id: 'th-below01', title: 'Which oven?', state, needsAt: ago(DAY), messages: [], createdAt: ago(2 * DAY), updatedAt: ago(DAY), reply: 'Two fit.', replyAt: ago(DAY), by: 'task:t-oven' }] as never
    expect(endedWhy(card({ tasks: ['t-oven'] }), NODE, store(), NOW, below('needs')), 'a decision on the named task').toBeNull()
    expect(endedWhy(card({ tasks: ['t-oven'] }), NODE, store(), NOW, below('pending'))).toBe('node_done')
  })

  it('a pending card naming a completed task still closes as work, a pending one the node opened with no task only when the node is done', () => {
    const pending = card({ state: 'pending', tasks: ['t-oven'] })
    expect(endedWhy(pending, NODE, store(null), NOW)).toBe('work')
    expect(endedWhy(card({ state: 'pending' }), NODE, store(null), NOW), 'the node still runs: its card is its own to keep').toBeNull()
    expect(endedWhy(card({ state: 'pending' }), NODE, store({ phase: 'IN_PROGRESS' }), NOW)).toBeNull()
  })

  it('a new or working card while the node\'s task runs stays the node\'s move', () => {
    for (const state of ['new', 'working'] as const) {
      expect(endedWhy(card({ state, tasks: ['t-oven'] }), NODE, store({ phase: 'IN_PROGRESS' }), NOW), state).toBeNull()
    }
  })

  it('every state is decided: each closes on an ended node, or is listed here with what it holds for him', () => {
    // A new state in THREAD_STATES fails here until someone decides which it is.
    const HOLDS_HIM: Record<string, string> = {
      needs: 'a decision waits on him (or a result he asked for)',
      answered: 'a result he has not read, or the settle sweep\'s own to close once he read it',
    }
    const CLOSES = ['new', 'working', 'pending']
    expect([...THREAD_STATES].sort()).toEqual([...CLOSES, ...Object.keys(HOLDS_HIM)].sort())
    for (const state of THREAD_STATES) {
      const closes = endedWhy(card({ state }), NODE, store(), NOW) === 'node_done'
      expect(closes, `${state}: ${HOLDS_HIM[state] ?? 'closable'}`).toBe(CLOSES.includes(state))
    }
  })
})
