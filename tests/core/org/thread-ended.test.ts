/**
 * What on a thread is still his, so no close of Walnut's may take it (src/core/org/thread-ended.ts heldWhy):
 * each hold by name, and every kind of item a thread can hold for him.
 */
import { describe, expect, it } from 'vitest'
import { heldWhy, HOLDS, type HeldWhy } from '../../../src/core/org/thread-ended.js'
import { HELD_BY_THREAD } from '../../../src/core/org/thread-holds.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const NOW = Date.parse('2026-11-24T12:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const DAY = 24 * 3600_000
const LEAD = 'lead-1'

/** His request, answered in the chat, handed to the fence task, set aside while it ran; he acknowledged it. */
const card = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-fence01', title: 'Orchard fence', titled: true, state: 'pending', tasks: ['t-fence'],
  messages: [{ id: 'tm-fence0101', at: ago(10 * DAY), text: 'how tall should the orchard fence be?', via: 'chat', answer: { text: 'Two metres; the fence task builds it.', at: ago(10 * DAY - 60_000) } }],
  reply: 'The fence task builds it.', replyAt: ago(9 * DAY), createdAt: ago(10 * DAY), updatedAt: ago(9 * DAY), by: `task:${LEAD}`, known: { through: 'tm-fence0101', at: ago(9 * DAY - 60_000), by: 'human' }, ...over,
}) as OrgThread

describe('what on a thread is still his', () => {
  it('names each hold, and none on a thread he has done with', () => {
    expect(heldWhy(card(), NOW)).toBeNull()
    const more = (id: string, days: number, text: string) => [...card().messages, { id, at: ago(days * DAY), text, via: 'chat' }]
    const keep: Array<[string, HeldWhy | null, unknown]> = [
      ['watched', 'watch', { watched: { at: ago(DAY), by: 'human' } }],
      ['snoozed', 'watch', { snoozed: { until: ago(-DAY), at: ago(DAY), by: 'human' } }],
      ['acknowledged, the AI still placing it', 'acknowledged', { ackedAt: ago(DAY) }],
      ['acknowledged and placed long ago', null, { ackedAt: ago(20 * DAY), ackPlaced: { to: 'waiting', by: 'walnut', at: ago(20 * DAY) } }],
      ['opened by a decision letter', 'letter', { opener: { text: 'A letter asks about the fence.', at: ago(10 * DAY), from: 'letter', ref: 'lt-fence', by: `task:${LEAD}` } }],
      ['his word unanswered', 'word', { messages: more('tm-fence0102', 5, 'and the gate?') }],
      ['a bare ok after the answer, as any words', 'word', { messages: more('tm-fence0103', 8, 'ok, thanks') }],
      ['an ok after the answer the agent marked as asking nothing', null, { messages: more('tm-fence0103', 8, 'ok, thanks').map((m: { id: string }) => (m.id === 'tm-fence0103' ? { ...m, asksNothing: { by: `task:${LEAD}`, at: ago(7 * DAY) } } : m)) }],
      ['his reply on its way', 'delivery', { messages: [{ ...card().messages[0], delivery: { state: 'pending', at: ago(DAY) } }] }],
      // A status line rewriting the card after his question answers nothing (review B1); the node's own summary does.
      ['his word, then a status line', 'word', { messages: more('tm-fence0104', 5, 'and the gate too?'), reply: 'Done: the fence is up.', replyAt: ago(4 * DAY), lineReplyAt: ago(4 * DAY) }],
      ['his word, then the node\'s own summary', null, { messages: more('tm-fence0104', 5, 'and the gate too?'), reply: 'Done: the fence is up.', replyAt: ago(4 * DAY) }],
    ]
    for (const [what, why, over] of keep) expect(heldWhy(card(over as never), NOW), what).toBe(why)
  })

  it('every kind of item a thread holds for him keeps it open (thread-holds.ts HELD_BY_THREAD)', () => {
    const kinds = Object.entries(HELD_BY_THREAD).filter(([, held]) => !!held).map(([k]) => k).sort()
    expect(Object.keys(HOLDS).sort(), 'a new kind a thread holds: add it to HOLDS in thread-ended.ts').toEqual(kinds)
    const holding: Record<string, Partial<OrgThread>> = {
      letter: { letter: { id: 'lt-1', task: 't-fence', options: [] } } as never,
      ask: { reportAsk: { id: 'ask-1', at: ago(DAY) } } as never,
      choice: { choice: { board: 'b-1', id: 'c-1', options: [] } } as never,
    }
    for (const k of kinds) expect(heldWhy(card(holding[k]), NOW), k).toBe(k)
  })
})
