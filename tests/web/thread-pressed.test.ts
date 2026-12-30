/**
 * What his presses leave on a card, read from the one status list (web/src/components/org/thread-pressed.ts
 * pressedOn, leftOnPress; src/core/org/thread-status5.ts): the head's word at his press and "is anything else
 * on the card still his" are both this reading (stay-head-part.ts headLeft; conversation-status.ts
 * heldHeadStatus). A press reads the one box pressed: every other unread message stays his. Invented orchard data.
 */
import { describe, expect, it } from 'vitest'
import { leftOnPress, pressedOn } from '../../web/src/components/org/thread-pressed'
import { headLeft } from '../../web/src/components/org/stay-head-part'
import { heldHeadStatus } from '../../web/src/components/org/conversation-status'
import { status5Of, type Status5Thread } from '../../src/core/org/thread-status5'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-24T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const PRUNED = 'tm-0a0000000001', WATERED = 'tm-0a0000000002'
/** Two answers he has not read, kept the old way (an answer under his message, no reply of its own). */
const OLD = {
  id: 'th-0a0000000000', title: 'Orchard row 1', state: 'answered', createdAt: iso(-60), updatedAt: iso(-10),
  messages: [
    { id: PRUNED, at: iso(-40), text: 'Is the row pruned?', via: 'chat', answer: { text: 'Pruned, the cuttings are by the gate.', at: iso(-35) } },
    { id: WATERED, at: iso(-20), text: 'And is it watered?', via: 'chat', answer: { text: 'Watered, the butt is half empty.', at: iso(-15) } },
  ],
} as unknown as OrgThread
const reply = (id: string, min: number, kind: string, text: string, more: Record<string, unknown> = {}) => ({ id, name: id, at: iso(min), filedAt: iso(min), kind, text, from: 'answer', ...more })
/** The same two answers as stored replies with their own ids, and a decision that stands under the second. */
const STORED = {
  id: 'th-0a0000000010', title: 'Orchard row 2', state: 'needs', createdAt: iso(-60), updatedAt: iso(-10), options: [{ label: 'Net it' }, { label: 'Leave it' }],
  messages: [
    { id: PRUNED, at: iso(-40), text: 'Is the row pruned?', via: 'chat', req: 1, replies: [reply('rp-0a0000000001', -35, 'answer', 'Pruned, the cuttings are by the gate.')] },
    { id: WATERED, at: iso(-20), text: 'And is it watered?', via: 'chat', req: 2, replies: [reply('rp-0a0000000002', -15, 'update', 'Watered, the butt is half empty.'), reply('rp-0a0000000003', -12, 'ask', 'Net it against the birds?', { options: ['Net it', 'Leave it'] })] },
  ],
} as unknown as OrgThread
const DECISION = 'decision'
const statusOf = (t: OrgThread) => status5Of(t as unknown as Status5Thread, T0).thread

describe('what his presses leave on a card', () => {
  it('the fixtures ask what they are meant to: two answers to read, and a decision over them', () => {
    expect(statusOf(OLD)).toBe('read')
    expect(statusOf(STORED)).toBe('decide')
  })

  it('an Acknowledge of one answer leaves the other his: the head still asks him to read', () => {
    for (const t of [OLD, { ...STORED, state: 'answered', options: undefined, messages: STORED.messages.map((m, i) => (i ? { ...m, replies: (m as unknown as { replies: unknown[] }).replies.slice(0, 1) } : m)) } as unknown as OrgThread]) {
      expect(leftOnPress(t, [{ id: PRUNED }], T0), t.id).toEqual({ status: 'read', his: true })
      const both = leftOnPress(t, [{ id: PRUNED }, { id: WATERED }], T0)
      expect(both?.his, t.id).toBe(false)
      expect(both?.status, t.id).not.toBe('read')
    }
  })

  it('his choice reads the rest of its Request with it, and an answer unread in another Request stays his: the head says "Needs you", never the decision he answered', () => {
    expect(leftOnPress(STORED, [{ id: DECISION }], T0)).toEqual({ status: 'read', his: true })
    // The answer over the question, in its own Request, is read with it: nothing is left once the other Request is read.
    expect(leftOnPress(STORED, [{ id: DECISION }, { id: PRUNED }], T0)).toEqual({ status: 'wip', his: false })
  })

  it('his choice with nothing else unread leaves the node its work', () => {
    expect(leftOnPress(STORED, [{ id: DECISION }, { id: PRUNED }, { id: WATERED }], T0)).toEqual({ status: 'wip', his: false })
    expect(leftOnPress(STORED, 'card', T0)).toEqual({ status: 'wip', his: false })
  })

  it('an Acknowledge beside a decision that stands leaves the decision his', () => {
    expect(leftOnPress(STORED, [{ id: PRUNED }, { id: WATERED }], T0)).toEqual({ status: 'decide', his: true })
  })

  // 2026-12-25: a card greyed whole said Done over a message he had put aside, once it was drawn anew (Tree, then List).
  it('his Acknowledge of the whole card leaves a message he put aside where it is, before and after the server has it', () => {
    const put = (acted?: unknown) => ({
      ...STORED, state: 'answered', options: undefined,
      messages: STORED.messages.map((m, i) => ({ ...m, replies: [{ ...(m as unknown as { replies: object[] }).replies[0]!, ...(i ? { snoozed: { until: iso(300), at: iso(-1), by: 'human' } } : acted ? { acted } : {}) }] })),
    }) as unknown as OrgThread
    expect(leftOnPress(put(), 'acks', T0)).toEqual({ status: 'wait', his: false })
    const filed = put({ at: iso(0), how: 'ack', by: 'human' })
    expect(statusOf(filed)).toBe('wait')
    expect(heldHeadStatus('wait', 'wait', leftOnPress(filed, 'acks', T0).status)).toBe('wait')
  })

  it('marks only what is drawn in the pressed box, and the thread as given is not changed', () => {
    const before = JSON.stringify(STORED)
    const after = pressedOn(STORED, [{ id: PRUNED }], iso(1))!
    const acted = (t: OrgThread) => t.messages.flatMap((m) => ((m as unknown as { replies?: Array<{ id: string; acted?: unknown }> }).replies ?? []).filter((r) => r.acted).map((r) => r.id))
    expect(acted(after)).toEqual(['rp-0a0000000001'])
    expect(JSON.stringify(STORED)).toBe(before)
  })

  it('a box id is passed as the card gives it, never taken apart: one the status list does not draw marks nothing', () => {
    expect(leftOnPress(STORED, [{ id: 'rp-0a0000000001' }], T0)).toEqual({ status: 'decide', his: true })
    expect(leftOnPress(STORED, [{ id: 'approval:ap-1' }, { id: DECISION }], T0)).toEqual({ status: 'read', his: true })
    expect(headLeft(STORED, [{ id: 'description' }, { id: DECISION }]), 'the decision he answered is settled all the same').toBe('read')
  })

  it('the thin call says the same: the head\'s word', () => {
    expect(headLeft(STORED, [{ id: DECISION }])).toBe('read')
    expect(headLeft(STORED, [{ id: DECISION }, { id: PRUNED, at: iso(-35) }, { id: WATERED, at: iso(-15) }])).toBe('wip')
    expect(headLeft(STORED, 'card')).toBe('wip')
    expect(headLeft(STORED, null)).toBeNull()
  })
})

// 2026-12-25: a summary written with the ask counted as unread words beside the decision, so his answer greyed the decision's box alone.
describe('his answer reads the words the decision was said with, and nothing else', () => {
  const asks = (more: object): OrgThread => ({
    id: 'th-0a0000000030', title: 'Net the row', state: 'needs', createdAt: iso(-60), updatedAt: iso(-10), needsAt: iso(-10),
    ask: 'Net it now, or after the rain?', options: [{ id: 'o-1', label: 'Now' }, { id: 'o-2', label: 'After the rain' }],
    messages: [{ ...OLD.messages[0], readAt: iso(-30) }], ...more,
  }) as unknown as OrgThread
  const cases: Array<[string, object, boolean]> = [
    ['a summary written with the ask is the decision', { reply: 'The birds found the row.', replyAt: iso(-10) }, false],
    ['a summary written before the ask is news of its own', { reply: 'The birds found the row.', replyAt: iso(-30) }, true],
    ['a first post that only says the title is the decision', { opener: { id: 'op-0a1', from: 'node', at: iso(-40), text: 'Net the row' } }, false],
    ['a first post that says something else is not', { opener: { id: 'op-0a1', from: 'node', at: iso(-40), text: 'Two trees split in the frost.' } }, true],
    ['an answer under his message is not', { reply: 'The birds found the row.', replyAt: iso(-10), messages: OLD.messages }, true],
  ]
  it.each(cases)('%s', (_what, more, his) => {
    expect(statusOf(asks(more))).toBe('decide')
    const left = leftOnPress(asks(more), [{ id: DECISION }], T0)
    expect(left.his).toBe(his)
    expect(left.status).toBe(his ? 'read' : 'wip')
  })
  // An answer the card draws as read is no message left, by whichever mark: only its own read time was asked (2026-12-25).
  const under = (more: object) => asks({ messages: [{ ...OLD.messages[0], readAt: undefined }], ...more })
  it.each([
    ['the known mark', under({ known: { through: PRUNED, at: iso(-20) } }), false],
    ['nothing, his later words in the chat neither', under({ messages: [OLD.messages[0], { id: 'tm-0a0000000009', at: iso(-20), text: 'Good.', via: 'chat' }] }), true],
    ['the card\'s Acknowledge time alone, which his press on another box moves too', under({ ackedAt: iso(-20) }), true],
    ['nothing', under({}), true],
  ] as Array<[string, OrgThread, boolean]>)('an earlier answer read by %s', (_what, t, his) => {
    expect(leftOnPress(t, [{ id: DECISION }], T0).his).toBe(his)
  })
  it('what the node says after he answered is his to read, never the decision he answered', () => {
    const after = asks({ state: 'working', options: undefined, reply: 'The net is torn.', replyAt: iso(1) })
    expect(leftOnPress(after, [{ id: DECISION }], T0 + 120_000).his).toBe(true)
  })
})

describe('his words on a Done card', () => {
  /** A thread the node called done (its result in, read): Done for him. */
  const DONE = { ...OLD, id: 'th-0a0000000020', messages: OLD.messages.map((m) => ({ ...m, readAt: iso(-5), answer: { ...(m as unknown as { answer: object }).answer, readAt: iso(-5) } })) } as unknown as OrgThread

  it('the fixture is Done', () => {
    expect(statusOf(DONE)).toBe('done')
  })

  it('his words on it make it the node\'s work: WIP in its head at his send, before the server says so', () => {
    expect(leftOnPress(DONE, 'card', T0)).toEqual({ status: 'wip', his: false })
    expect(heldHeadStatus('done', 'done', headLeft(DONE, 'card')), 'the served word still the one from before his words').toBe('wip')
    expect(heldHeadStatus('done', 'wip', 'wip'), 'once the server served it').toBe('wip')
    expect(heldHeadStatus('done', 'wait', 'wip'), 'the server\'s word stands once it says another').toBe('wait')
  })

  it('a card he only acknowledged a message of stays Done', () => {
    const closed = { ...DONE, closed: { how: 'acked', at: iso(-1), by: 'human' } } as unknown as OrgThread
    expect(leftOnPress(closed, [{ id: PRUNED }], T0)?.status).toBe('done')
  })
})

describe('the head of a held card says what is left at his press', () => {
  it('after a choice: what is left to read, then the node\'s work, never the decision he answered', () => {
    expect(heldHeadStatus('decide', 'decide', 'read'), 'another answer unread, his write still out').toBe('read')
    expect(heldHeadStatus('decide', 'read', 'read'), 'the same once the server said so').toBe('read')
    expect(heldHeadStatus('decide', 'decide', 'wip'), 'nothing else his, his write still out').toBe('wip')
    expect(heldHeadStatus('decide', 'wip', 'wip')).toBe('wip')
  })

  it('what the card says now stands once it is another word that asks nothing of him', () => {
    expect(heldHeadStatus('read', 'wait', 'wip')).toBe('wait')
    expect(heldHeadStatus('read', 'done', 'wip')).toBe('done')
  })

  it('a message with a live key asks him to read whatever the status list says of it (a box the list does not draw)', () => {
    expect(heldHeadStatus('read', 'read', 'wip'), 'an Acknowledge of one answer, the summary unread').toBe('read')
    expect(heldHeadStatus('decide', 'read', 'wip'), 'after a choice, once the server answered').toBe('read')
  })

  it('an Acknowledge of one answer keeps "Needs you" while another is unread; a decision that stands stays', () => {
    expect(heldHeadStatus('read', 'read', 'read')).toBe('read')
    expect(heldHeadStatus('decide', 'decide', 'decide')).toBe('decide')
  })

  it('with nothing known of what is left, the head says what the server says once that asks nothing of him', () => {
    expect(heldHeadStatus('decide', 'wip'), 'he answered in words, and the work wrote a step since').toBe('wip')
    expect(heldHeadStatus('decide', 'decide'), 'the server has not said it yet').toBe('decide')
    expect(heldHeadStatus('read', 'wip')).toBe('wip')
    expect(heldHeadStatus('read', null, 'wip'), 'his press still out').toBe('read')
  })
})
