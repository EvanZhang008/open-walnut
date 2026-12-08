/**
 * A node entry of his card acknowledged on its own (threads_card_boxes, review round 1, M1): a boxed
 * card gives the node's update ("description") and its first post ("opener") each a box with its own
 * Acknowledge, which names that entry alone in ack_answers. Before, the server read a node entry only
 * with the card's whole Acknowledge: alone it was refused (no_message) beside an unread answer, or
 * accepted with nothing read. Now it is read as of its own time and leaves only that box; a stale
 * time (the entry was rewritten since he saw it) is refused with nothing read; and the whole card's
 * Acknowledge (his answers with the node entries, "Acknowledge all") reads exactly what it read before.
 * Invented data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../../src/core/org/one-matter-switch'
import { ackAnswersOn, ackClosesCard, ackLeavesOwed, ownBoxPress, type AnswersAck } from '../../../src/core/org/thread-answer-ack'
import { cardView, summaryUnread, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view'

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
beforeEach(() => inForce(true))
afterEach(() => inForce(false))
const T0 = Date.UTC(2026, 11, 5, 9, 0)
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
type A = { text: string; at: string; part?: boolean; interim?: boolean }
type M = { id: string; at: string; text: string; answer?: A; readAt?: string; readsNothing?: true }
type T = ViewThread<M> & { id: string; state: string }
const thread = (messages: M[], extra: Partial<T> = {}): T => ({ id: 'th-shed', state: 'answered', messages, updatedAt: at(60), ...extra })
const kinds = (t: ViewThread<M>) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => e.ackId ?? e.kind)
const entryAt = (t: ViewThread<M>, kind: string) => (cardView(t, new Set(), { reply: true }).entries ?? []).find((e) => e.kind === kind)!.at
const after = (t: T, a: AnswersAck<M>): T => (a.ok ? { ...t, messages: a.messages, ...(a.entriesRead ? { entriesRead: a.entriesRead } : {}) } : t)

const answered = (min: number): M => ({ id: 'tm-0000aa', at: at(min), text: 'How deep do the fence posts go?', answer: { text: 'Two feet, set in gravel.', at: at(min + 1), part: true } })
const update = { reply: 'The posts are set; the paint comes next week.', replyAt: at(5) }
const opener = { opener: { text: 'The hinge order for the barn is late.', at: at(0), from: 'node' } }

describe('the node update, acknowledged alone', () => {
  it('beside an unread answer: only the update is read, the answer stays', () => {
    const t = thread([answered(0)], update)
    expect(kinds(t)).toEqual(['tm-0000aa', 'description'])
    const a = ackAnswersOn(t, [{ id: 'description', at: entryAt(t, 'description') }], at(10))
    expect(a).toMatchObject({ ok: true, last: false, answers: [], entriesRead: { description: at(5) } })
    const next = after(t, a)
    expect(kinds(next)).toEqual(['tm-0000aa'])
    expect(summaryUnread(next)).toBe(false)
    // The answer is untouched: no read mark of his written for it.
    expect(next.messages[0].readAt).toBeUndefined()
    expect(ackClosesCard(t, a as AnswersAck<ViewMessage>)).toBe(false)
  })

  it('alone on an answered card: read, and the card closes as his Acknowledge did before', () => {
    const t = thread([{ ...answered(0), readAt: at(3) }], update)
    expect(kinds(t)).toEqual(['description'])
    const a = ackAnswersOn(t, [{ id: 'description', at: at(5) }], at(10))
    expect(a).toMatchObject({ ok: true, last: true })
    expect(ackClosesCard(t, a as AnswersAck<ViewMessage>)).toBe(true)
  })

  it('a stale time (the update was rewritten since he saw it): his box press is taken, nothing read, the newer one stays', () => {
    const t = thread([answered(0)], { reply: 'The posts are set; the paint comes Monday instead.', replyAt: at(7) })
    const a = ackAnswersOn(t, [{ id: 'description', at: at(5) }], at(10), undefined, true)
    expect(a).toMatchObject({ ok: true, answers: [], last: false, none: true, skipped: [{ id: 'description', code: 'thread_changed' }] })
    expect(a.ok && a.entriesRead).toBeFalsy()
    expect(kinds({ ...t, ...(a.ok ? { messages: a.messages } : {}) })).toEqual(['tm-0000aa', 'description'])
  })

  // 2026-12-08 review R2: the relaxed rule is his own box press from a page that reads `skipped` only.
  it('a stale time from anyone else (a node, an agent, an older phone app, the older ack_answer field): refused as changed, as before', () => {
    const t = thread([answered(0)], { reply: 'The posts are set; the paint comes Monday instead.', replyAt: at(7) })
    expect(ackAnswersOn(t, [{ id: 'description', at: at(5) }], at(10))).toMatchObject({ ok: false, code: 'thread_changed', status: 409 })
    const press = { ack_answers: [{ id: 'description', at: at(5) }] }
    expect(ownBoxPress('human', { ...press, ack_skip_stale: true })).toBe(true)
    expect(ownBoxPress('human', press), 'a client that does not ask (an installed older phone app)').toBe(false)
    expect(ownBoxPress('task:lead', { ...press, ack_skip_stale: true }), 'a node or an agent').toBe(false)
    expect(ownBoxPress('human', { ack_answer: 'tm-0000aa', ack_skip_stale: true }), 'the older one-answer field').toBe(false)
    expect(ownBoxPress('human', { ack_answers: [...press.ack_answers, { id: 'tm-0000aa', at: at(0) }], ack_skip_stale: true }), 'Acknowledge all').toBe(false)
  })

  it('a stale time named beside another stale entry (the card\'s Acknowledge all): refused as changed', () => {
    const t = thread([answered(0)], { reply: 'The posts are set; the paint comes Monday instead.', replyAt: at(7) })
    const a = ackAnswersOn(t, [{ id: 'description', at: at(5) }, { id: 'tm-0000aa', at: at(0) }], at(10))
    expect(a).toMatchObject({ ok: false, code: 'thread_changed', status: 409 })
  })

  it('an update read that way is news again once the node rewrites it', () => {
    const t = thread([{ ...answered(0), readAt: at(3) }], { ...update, entriesRead: { description: at(5) } })
    expect(kinds(t)).toEqual([])
    expect(kinds({ ...t, reply: 'The paint is on.', replyAt: at(30) })).toEqual(['description'])
  })
})

describe('the opener, acknowledged alone', () => {
  it('on a thread the node opened, still at work: read, the box leaves, the card stays open', () => {
    const t = thread([], { ...opener, state: 'working' })
    expect(kinds(t)).toEqual(['opener'])
    const a = ackAnswersOn(t, [{ id: 'opener', at: at(0) }], at(10))
    expect(a).toMatchObject({ ok: true, last: true, entriesRead: { opener: at(0) } })
    expect(kinds(after(t, a))).toEqual([])
    expect(ackClosesCard(t, a as AnswersAck<ViewMessage>)).toBe(false)
  })

  it('beside an unread answer of his: only the opener is read', () => {
    // His message reads nothing that came before it (a follow-up typed elsewhere): the opener stays unread.
    const t = thread([{ ...answered(2), readsNothing: true }], opener)
    expect(kinds(t)).toEqual(['opener', 'tm-0000aa'])
    const a = ackAnswersOn(t, [{ id: 'opener', at: at(0) }], at(10))
    expect(a).toMatchObject({ ok: true, last: false })
    expect(kinds(after(t, a))).toEqual(['tm-0000aa'])
  })

  it('a stale time: his box press is taken, nothing read', () => {
    const t = thread([], { opener: { ...opener.opener, at: at(1) }, state: 'working' })
    const a = ackAnswersOn(t, [{ id: 'opener', at: at(0) }], at(10), undefined, true)
    expect(a).toMatchObject({ ok: true, answers: [], last: false, skipped: [{ id: 'opener', code: 'thread_changed' }] })
    expect(a.ok && a.entriesRead).toBeFalsy()
  })

  it('one already read: refused as read, nothing written', () => {
    const t = thread([], { ...opener, state: 'working', entriesRead: { opener: at(0) } })
    expect(ackAnswersOn(t, [{ id: 'opener', at: at(0) }], at(10))).toMatchObject({ ok: false, code: 'already_read' })
  })

  it('with a question of his on holding words: read, and the card is owed again', () => {
    const t = thread([{ id: 'tm-0000bb', at: at(2), text: 'When do the hinges come?', readsNothing: true, answer: { text: 'Asking the shop now.', at: at(3), part: true, interim: true } }], opener)
    const a = ackAnswersOn(t, [{ id: 'opener', at: at(0) }], at(10))
    expect(a).toMatchObject({ ok: true, owed: true })
    expect(ackLeavesOwed(t, a as AnswersAck<ViewMessage>)).toBe(true)
  })
})

describe("the card's whole Acknowledge reads exactly what it read before", () => {
  it('his answers with the update: the answers read, the update by the card (last), no entry read on its own', () => {
    const t = thread([answered(0)], update)
    const a = ackAnswersOn(t, [{ id: 'tm-0000aa', at: at(1) }, { id: 'description', at: at(5) }], at(10))
    expect(a).toMatchObject({ ok: true, last: true })
    expect(a.ok && a.entriesRead).toBeUndefined()
    expect(a.ok && a.messages[0].readAt).toBe(at(10))
  })

  // 2026-12-08, D1: the card at work does not close, so nothing reads the opener but its own mark
  // (before, the mark was dropped and the opener came back with its Acknowledge). ack-names-read.test.ts.
  it('on a card at work, the opener named with his answer keeps its read mark: the press does not close the card', () => {
    const t = thread([{ ...answered(2), readsNothing: true }], { ...opener, state: 'working' })
    const a = ackAnswersOn(t, [{ id: 'tm-0000aa', at: at(3) }, { id: 'opener', at: at(0) }], at(10))
    expect(a).toMatchObject({ ok: true, last: true, entriesRead: { opener: at(0) } })
    expect(ackClosesCard(t, a as AnswersAck<ViewMessage>)).toBe(false)
    expect(kinds(after(t, a))).toEqual([])
  })
})
