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
import { answerMark } from '../../src/core/org/answer-mark'
import { status5Of, statusItemsOf, type Status5Thread } from '../../src/core/org/thread-status5'
import type { OrgThread } from '../../web/src/api/org-threads'
import { named } from '../../src/core/org/which-message-name.js'

const T0 = Date.parse('2026-12-24T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const PRUNED = 'tm-0a0000000001', WATERED = 'tm-0a0000000002'
/** Two answers he has not read, kept the old way (an answer under his message, no reply of its own). */
const OLD = named({
  id: 'th-0a0000000000', title: 'Orchard row 1', state: 'answered', createdAt: iso(-60), updatedAt: iso(-10),
  messages: [
    { id: PRUNED, at: iso(-40), text: 'Is the row pruned?', via: 'chat', answer: { text: 'Pruned, the cuttings are by the gate.', at: iso(-35) } },
    { id: WATERED, at: iso(-20), text: 'And is it watered?', via: 'chat', answer: { text: 'Watered, the butt is half empty.', at: iso(-15) } },
  ],
}) as unknown as OrgThread
const reply = (id: string, min: number, kind: string, text: string, more: Record<string, unknown> = {}) => ({ id, name: id, at: iso(min), filedAt: iso(min), kind, text, from: 'answer', ...more })
/** The same two answers as stored replies with their own ids, and a decision that stands under the second. */
const STORED = named({
  id: 'th-0a0000000010', title: 'Orchard row 2', state: 'needs', createdAt: iso(-60), updatedAt: iso(-10), options: [{ label: 'Net it' }, { label: 'Leave it' }],
  messages: [
    { id: PRUNED, at: iso(-40), text: 'Is the row pruned?', via: 'chat', req: 1, replies: [reply('rp-0a0000000001', -35, 'answer', 'Pruned, the cuttings are by the gate.')] },
    { id: WATERED, at: iso(-20), text: 'And is it watered?', via: 'chat', req: 2, replies: [reply('rp-0a0000000002', -15, 'update', 'Watered, the butt is half empty.'), reply('rp-0a0000000003', -12, 'ask', 'Net it against the birds?', { options: ['Net it', 'Leave it'] })] },
  ],
}) as unknown as OrgThread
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

  // A put-aside message still waits, so a card greyed whole must not say Done over it, also when the card is drawn anew (Tree, then List).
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

// A summary written with the ask is part of the decision: counted as unread words beside it, an answer would grey the decision's box alone.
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
  // An answer the card draws as read is no message left, by whichever mark: its own read time is not the only one to ask.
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

/**
 * An Acknowledge of the agent's reply to a decision answered in free words. Those words carry no number of their own (`reactsTo`),
 * and their answer slot is filed as a reply of the Request (`answerFiled`). The slot must not count as a second unread message: the box
 * would grey alone while the server closes the card, which then leaves with no Undo. The row has the shape the store writes.
 */
describe('his Acknowledge of the reply to his own words on a decision', () => {
  const HIS = 'tm-0a0000000022', ASKED = 'tm-0a0000000021', OAK = 'Oak is ordered.', at = (s: number) => new Date(T0 - 600_000 + s * 1000).toISOString()
  type Slot = { text: string; at: string }
  const row = (slot: Slot | undefined, o: { filed?: Slot; replies?: object[]; said?: string } = {}): OrgThread => named({
    id: 'th-0a0000000020', title: 'The raised bed', state: 'answered', createdAt: at(0), updatedAt: at(30), reply: OAK, replyAt: at(30),
    messages: [
      { id: ASKED, at: at(0), text: 'Which wood for the bed?', via: 'chat', req: 1, round: 'A', replies: [
        { name: 'A1', id: 'rp-0a0000000021', at: at(10), filedAt: at(10), kind: 'ask', from: 'ask', text: 'Both are dry.', ask: 'Larch or oak?', askId: 'ask-0a01', placed: true, acted: { at: at(20), how: 'reply', ended: true } },
        ...(o.replies ?? []),
        { name: 'A9', id: 'rp-0a0000000029', at: o.said ?? at(30), filedAt: at(31), kind: 'answer', from: 'answer', text: OAK, placed: true },
      ] },
      { id: HIS, at: at(20), text: 'The one that lasts, please', via: 'follow-up', reactsTo: { req: 1 }, re: ASKED, ...(slot ? { answer: slot, ...(o.filed ? { answerFiled: answerMark(o.filed) } : {}) } : {}) },
    ],
  }) as unknown as OrgThread
  const SLOT = { text: OAK, at: at(30) }, NEXT = { text: 'Larch after all, oak is out.', at: at(40) }

  it('leaves nothing, by the name of the reply: the slot that holds it is no second message', () => {
    expect(leftOnPress(row(SLOT, { filed: SLOT }), [{ id: '#1 A9', at: SLOT.at }], T0)).toEqual({ status: 'done', his: false })
    expect(leftOnPress(row(SLOT, { filed: SLOT }), [{ id: '#1 A9' }], T0).his).toBe(false)
  })

  it('leaves nothing, by the name of his message: the card that draws no Requests has the reply in the box of his words', () => {
    expect(leftOnPress(row(SLOT, { filed: SLOT }), [{ id: HIS, at: SLOT.at }], T0)).toEqual({ status: 'done', his: false })
    // Filed first by the line of that turn, its slot written as the turn ended.
    expect(leftOnPress(row(SLOT, { filed: SLOT, said: at(28) }), [{ id: HIS, at: SLOT.at }], T0).his).toBe(false)
  })

  it('an answer kept in the slot alone is his to read still, whether none was filed or the one before it', () => {
    const [none, before] = [row(NEXT), row(NEXT, { filed: SLOT })]
    for (const t of [none, before]) expect(leftOnPress(t, [{ id: '#1 A9', at: SLOT.at }], T0).his).toBe(true)
  })

  // As the server reads the same press (tests/core/org/press-by-his-words.test.ts holds the two together).
  it('an update before the reply stays his, but where the reply is what the card says now', () => {
    const news = [{ name: 'A2', id: 'rp-0a0000000022', at: at(25), filedAt: at(25), kind: 'update', from: 'summary', text: 'The boards came in today.', placed: true }]
    const t = row(SLOT, { filed: SLOT, replies: news }), other = { ...t, reply: 'The boards came in today.', replyAt: at(25) } as OrgThread
    expect(leftOnPress(other, [{ id: HIS, at: SLOT.at }], T0)).toEqual({ status: 'read', his: true })
    expect(leftOnPress(t, [{ id: HIS, at: SLOT.at }], T0)).toEqual({ status: 'done', his: false })
  })

  it('his message asks nothing of him: the reply is served as his to read in one box, the one of the Request', () => {
    const t = row(SLOT, { filed: SLOT }), own = statusItemsOf(t as never).find((x) => x.key === 'rp-0a0000000029')!
    expect(own.boxes).toEqual([ASKED, HIS])
    expect(own.elsewhere).toEqual([HIS])
    expect(status5Of(t as never, T0)).toMatchObject({ thread: 'read', boxes: { [ASKED]: 'read', [HIS]: 'acknowledged' } })
    // Its words in no slot stand in no box of his: nothing to name there.
    expect(statusItemsOf(row(undefined) as never).find((x) => x.key === 'rp-0a0000000029')).toMatchObject({ boxes: [ASKED] })
  })
})
