/**
 * The card is the conversation (experiment threads_reply_is_card, phase 2; src/core/org/thread-card-entries.ts,
 * thread-view.ts cardView with `{ reply: true }`): every question of his with an answer he has not
 * reacted to is an entry with its own answer whole, oldest first; the description is inside the
 * entry it is, never a block of its own; no entry hides an earlier one; with the option off,
 * nothing changes. Answers are seeded as a reply's part filed under his messages (the write side's
 * shape) and, for older data, as one whole reply shared with another thread.
 */
import { describe, expect, it } from 'vitest'
import { cardView, sharedAnswers, type ViewThread } from '../../../src/core/org/thread-view'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view'
import { named } from '../../../src/core/org/which-message-name.js'

const T0 = Date.UTC(2026, 11, 3, 9, 0)
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
type M = { id: string; at: string; text: string; via?: string; answer?: { text: string; at: string }; readAt?: string }
const msg = (id: string, min: number, text: string, answer?: [string, number]): M => ({ id, at: at(min), text, ...(answer ? { answer: { text: answer[0], at: at(answer[1]) } } : {}) })
const thread = (messages: M[], extra: Partial<ViewThread<M>> = {}): ViewThread<M> & { id: string } => named({ id: 'th-a', messages, updatedAt: at(60), ...extra })

const A1 = 'The north gate needs two hinges; the south gate is fine.'
const A2 = 'The farm shop has them in stock and delivers on Thursday.'
const A3 = 'Ordered: two hinges and a latch, for Thursday.'

/**
 * Three questions typed apart before the first answer came, each answered by its own reply's part;
 * the last part is the description. (A message he sends once he could read an answer is his reaction
 * to it, as before: thread-view.ts exchangesOf.)
 */
const threeAsked = (extra: Partial<ViewThread<M>> = {}) => thread([
  msg('tm-1', 0, 'Which gates need new hinges?', [A1, 10]),
  msg('tm-2', 1, 'Where do we get them?', [A2, 15]),
  msg('tm-3', 2, 'Order them then.', [A3, 21]),
], { reply: A3, replyAt: at(21), replyIs: 'reply', ...extra })

describe('the entries of a card', () => {
  it('three questions asked apart: three entries in order, each answer whole, the description inside the last', () => {
    const v = cardView(threeAsked(), new Set(), { reply: true })
    expect(v.entries!.map((e) => [e.kind, e.key, e.text])).toEqual([['exchange', 'tm-1', A1], ['exchange', 'tm-2', A2], ['exchange', 'tm-3', A3]])
    expect(v.entries!.map((e) => e.ackId)).toEqual(['tm-1', 'tm-2', 'tm-3'])
    expect(v.entries!.some((e) => e.kind === 'description')).toBe(false)
    // What the folded row and the counts read is unchanged: the summary is the description.
    expect(v.summary.text).toBe(A3)
  })

  it('a later summary never hides an earlier unread answer', () => {
    // An old-style summary written after both answers, which the option-off card lets cover them.
    const t = thread([msg('tm-1', 0, 'Which gates?', [A1, 2]), msg('tm-2', 1, 'And the latch?', [A2, 3])], { reply: 'Two hinges and a latch are ordered.', replyAt: at(4) })
    const v = cardView(t, new Set(), { reply: true })
    expect(v.entries!.map((e) => e.kind)).toEqual(['exchange', 'exchange', 'description'])
    expect(cardView(t).unread).toEqual([])
  })

  it('a thread_update summary beside an unread answer: both are entries, oldest first, neither replaces the other', () => {
    const t = thread([msg('tm-1', 0, 'Which gates?', [A1, 1])], { reply: 'Update: the shop called, Thursday is confirmed.', replyAt: at(30) })
    const v = cardView(t, new Set(), { reply: true })
    expect(v.entries!.map((e) => [e.kind, e.text])).toEqual([['exchange', A1], ['description', 'Update: the shop called, Thursday is confirmed.']])
    expect(v.entries![1]!.ackId).toBeUndefined()
  })

  it('two questions typed in a row and one reply: one entry with both messages and one answer', () => {
    const t = thread([msg('tm-1', 0, 'Which gates?', [A1, 2]), msg('tm-2', 0.2, 'And the latch?', [A1, 2])], { reply: A1, replyAt: at(2), replyIs: 'reply' })
    const v = cardView(t, new Set(), { reply: true })
    expect(v.entries).toHaveLength(1)
    expect(v.entries![0]!.exchange!.messages.map((m) => m.id)).toEqual(['tm-1', 'tm-2'])
    expect(v.entries![0]!.ackId).toBe('tm-2')
  })

  it('one reply for two threads, filed as each thread\'s part: each card shows its own words, nothing shared', () => {
    const gates = thread([msg('tm-1', 0, 'Which gates?', ['Gates: two hinges.', 5])], { id: 'th-g', reply: 'Gates: two hinges.', replyAt: at(5), replyIs: 'reply' })
    const paint = thread([msg('tm-9', 1, 'Did the paint come?', ['Paint: both tins came.', 5])], { id: 'th-p', reply: 'Paint: both tins came.', replyAt: at(5), replyIs: 'reply' })
    const shared = sharedAnswers([gates, paint])
    expect(shared.size).toBe(0)
    expect(cardView(gates, shared, { reply: true }).entries!.map((e) => e.text)).toEqual(['Gates: two hinges.'])
    expect(cardView(paint, shared, { reply: true }).entries!.map((e) => e.text)).toEqual(['Paint: both tins came.'])
  })

  it('older data: one whole reply under both threads, each holding its part: the entry is his message with the part, not the whole', () => {
    const whole = 'Gates: two hinges.\n\nPaint: both tins came.'
    const gates = thread([msg('tm-1', 0, 'Which gates?', [whole, 5])], { id: 'th-g', reply: 'Gates: two hinges.', replyAt: at(5), replyIs: 'reply' })
    const paint = thread([msg('tm-9', 1, 'Did the paint come?', [whole, 5])], { id: 'th-p', reply: 'Paint: both tins came.', replyAt: at(5), replyIs: 'reply' })
    const shared = sharedAnswers([gates, paint])
    const g = cardView(gates, shared, { reply: true }).entries!
    expect(g.map((e) => [e.kind, e.text, e.described])).toEqual([['exchange', 'Gates: two hinges.', true]])
    // On a card with no part of it, the whole is his to read.
    const other = thread([msg('tm-5', 0, 'Which gates?', [whole, 5])], { id: 'th-o' })
    expect(cardView(other, shared, { reply: true }).entries!.map((e) => e.text)).toEqual([whole])
  })

  it('read answers are not entries; an opener the node posted is, under its own kind', () => {
    const t = threeAsked({ messages: threeAsked().messages.map((m) => (m.id === 'tm-1' ? { ...m, readAt: at(12) } : m)) })
    expect(cardView(t, new Set(), { reply: true }).entries!.map((e) => e.key)).toEqual(['tm-2', 'tm-3'])
    const opened = thread([], { opener: { text: 'Two roof tiles slipped.', at: at(0), from: 'node' } })
    expect(cardView(opened, new Set(), { reply: true }).entries!.map((e) => [e.kind, e.text, e.ackId])).toEqual([['opener', 'Two roof tiles slipped.', undefined]])
  })

  it('the earlier note goes with the description\'s entry, unless an entry says it already', () => {
    const note = 'Two gates were open on Monday.'
    const reply = `${A3}\n\n**Earlier on this card:** ${note}`
    const base = threeAsked({ reply, replyWhole: A3, replyEarlier: note, replyKey: replyKeyOf(reply) })
    expect(cardView(base, new Set(), { reply: true }).entries!.map((e) => e.earlier)).toEqual([undefined, undefined, note])
    const said = threeAsked({ reply, replyWhole: A3, replyEarlier: A2, replyKey: replyKeyOf(reply) })
    expect(cardView(said, new Set(), { reply: true }).entries!.every((e) => !e.earlier)).toBe(true)
  })

  it('off: no entries, and the card as before', () => {
    const v = cardView(threeAsked())
    expect(v.entries).toBeUndefined()
    expect(v).toEqual(cardView(threeAsked(), new Set(), {}))
  })
})
