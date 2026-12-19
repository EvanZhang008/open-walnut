/**
 * A thread the node opened heads its card with its own first post, whatever the time of the messages
 * a merge brought in (2026-12-19: a thread opened at 19:51 took in his messages of 18:45 to 19:22, and
 * the formal card, oldest first, drew its opening post with the decision it asks below them, where it
 * read as another card). The opener comes first; the merged-in messages after it, in time order. Read
 * through the card's own model (core/org/thread-card-boxes.ts openerFirst, boxesInTimeOrder, the
 * formal time line timeLineOf), as the drawing reads it.
 *
 * The model's own lists stay in time order (the opener, newest, is the last of `open`): every reader of
 * "the newest box" takes their last one, so the card's one field, the chat card's Reply and the compact
 * box still go to the opener (review r1 B1); only the drawn order puts it first.
 *
 * Fails when the opener, or the decision its first post asks, is drawn below an older merged message,
 * or when the newest box of a merged card is not its opener.
 * Invented gardening data only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardView, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { boxesInTimeOrder, boxesOfCard, cardDraftBox, inputBoxes, newestBox, openerFirst, timeLineOf, type CardBox, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'
import { replyTargetOf } from '../../web/src/components/sessions/chat-card-reply-model'
import type { OrgThread } from '../../web/src/api/org-threads'

const NOW = Date.parse('2026-11-10T20:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
type M = ViewMessage
type T = ViewThread<M> & { closed?: unknown; replyIs?: string }

const OPENER = 'The greenhouse heater failed overnight; should I order the larger one or repair this one?'
// His messages merged in from another thread, all older than the opener (18:45 to 19:22 against 19:51).
const merged = (id: string, minAgo: number, text: string, answer?: { text: string; minAgo: number }, extra: Partial<M> = {}): M => ({
  id, at: at(minAgo), text, readsNothing: true, mergedFrom: 'th-garden-old',
  ...(answer ? { answer: { text: answer.text, at: at(answer.minAgo), part: true } } : {}), ...extra,
} as M)
const W1 = 'tm-00000000b001'
const W2 = 'tm-00000000b002'
const W3 = 'tm-00000000b003'
const OPENED_ID = 'th-garden0open1'
const opened = (messages: M[], extra: Partial<T> = {}): T => ({
  id: OPENED_ID, title: 'Greenhouse heater', state: 'answered', replyIs: 'reply', opener: { text: OPENER, at: at(9), from: 'task' }, messages, ...extra,
} as T)
const boxesOf = (t: T): CardBoxes<M> => boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), false, NOW)
const keys = (xs: ReadonlyArray<Pick<CardBox<M>, 'key'>>) => xs.map((x) => x.key)

beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))

describe('the thread\'s own first post heads its card', () => {
  const three = [
    merged(W1, 75, 'Is the heater still under warranty?', { text: 'No, it ran out in March.', minAgo: 70 }),
    merged(W2, 60, 'What does a new one cost?', { text: 'About two hundred for the larger one.', minAgo: 55 }),
    merged(W3, 38, 'Can the old one be fixed?', { text: 'Only its thermostat is gone.', minAgo: 30 }),
  ]

  it('drawn: the opener first, his merged messages after it in time order; the model keeps time order', () => {
    const b = boxesOf(opened(three))
    expect(keys(b.open)).toEqual([W1, W2, W3, 'opener'])
    expect(keys(boxesInTimeOrder(b))).toEqual(['opener', W1, W2, W3])
  })

  it('the newest box of the merged card is its opener: the card\'s one field, the chat card\'s Reply, the compact box', () => {
    const t = opened(three)
    const b = boxesOf(t)
    // The card's one field: over the model's boxes, and over the boxes as drawn (the field boxes of the drawing).
    expect(cardDraftBox(b)).toBe('opener')
    expect(cardDraftBox({ decision: null, open: inputBoxes({ decision: null, open: boxesInTimeOrder(b) }) })).toBe('opener')
    expect(newestBox(boxesInTimeOrder(b))?.key).toBe('opener')
    // The compact card draws the newest open box alone (thread-card-boxes.tsx: boxed.slice(-1)).
    expect(b.open.slice(-1).map((x) => x.key)).toEqual(['opener'])
    // The chat card's Reply files under the newest box the thread names.
    expect(replyTargetOf(t as unknown as OrgThread, new Set(), NOW, null)).toEqual({ threadId: OPENED_ID, re: 'opener' })
  })

  it('newestBox: the last, unless the first is a drawn-first opener newer than it', () => {
    const box = (key: string, minAgo: number, kind = 'answer') => ({ key, kind, at: at(minAgo) })
    expect(newestBox([box('opener', 9, 'opener'), box(W1, 70), box(W2, 55)])?.key).toBe('opener')
    expect(newestBox([box('opener', 90, 'opener'), box(W1, 70)])?.key).toBe(W1)
    expect(newestBox([box(W1, 70), box(W2, 55)])?.key).toBe(W2)
    expect(newestBox([])).toBeUndefined()
  })

  it('the formal time line: the opener on top, read or not', () => {
    const unread = boxesOf(opened(three))
    expect(keys(timeLineOf(unread.open, unread.earlier).shown.map((x) => x.b))).toEqual(['opener', W1, W2, W3])
    // His messages read, the opener not: it still heads the line.
    const read = boxesOf(opened(three.map((m) => ({ ...m, readAt: at(5) }))))
    const line = timeLineOf(read.open, read.earlier)
    expect(keys([...line.hidden, ...line.shown.map((x) => x.b)])).toEqual(['opener', W1, W2, W3])
    expect(line.hidden).toEqual([])
    // The opener read too (behind Earlier): it is the first of what Load earlier opens.
    const all = boxesOf(opened(three.map((m) => ({ ...m, readAt: at(5) })), { entriesRead: { opener: at(9) } } as Partial<T>))
    // The model's Earlier in time order; the card without a time line draws it opener first.
    expect(keys(all.earlier)).toEqual([W1, W2, W3, 'opener'])
    expect(keys(openerFirst(all.earlier))).toEqual(['opener', W1, W2, W3])
    expect(keys(timeLineOf(all.open, all.earlier).hidden)).toEqual(['opener', W1, W2, W3])
  })

  it('the opener read, his merged messages not: on top of the line, then theirs', () => {
    const b = boxesOf(opened(three, { entriesRead: { opener: at(9) } } as Partial<T>))
    const line = timeLineOf(b.open, b.earlier)
    expect(keys([...line.hidden, ...line.shown.map((x) => x.b)])).toEqual(['opener', W1, W2, W3])
  })

  it('a merged message still waiting comes after the opener too', () => {
    const b = boxesOf(opened([merged(W1, 75, 'Is the heater still under warranty?'), ...three.slice(1)], { state: 'working' }))
    expect(keys(boxesInTimeOrder(b))[0]).toBe('opener')
  })

  it('the decision its first post asks heads the card, above older merged messages', () => {
    const msgBox = (key: string, minAgo: number): CardBox<M> => ({ key, ackId: key, kind: 'answer', messages: [], at: at(minAgo), asked: at(minAgo + 2), ack: null })
    const decision = { key: 'decision', ackId: 'description', kind: 'decision', messages: [], text: OPENER, at: at(9), ack: null, entry: { kind: 'opener' } } as unknown as CardBox<M>
    const open = [msgBox(W1, 70), msgBox(W2, 55)]
    const inTime = boxesInTimeOrder({ decision, open })
    expect(keys(inTime)).toEqual(['decision', W1, W2])
    expect(keys(timeLineOf(inTime, []).shown.map((x) => x.b))).toEqual(['decision', W1, W2])
    // A decision asked later, not by the first post: by its time, as before.
    const later = { ...decision, entry: { kind: 'exchange' } } as unknown as CardBox<M>
    expect(keys(boxesInTimeOrder({ decision: later, open }))).toEqual([W1, W2, 'decision'])
  })

  it('a thread with no merged message keeps its order', () => {
    const b = boxesOf(opened([merged(W1, 5, 'Order the larger one?', { text: 'Ordered.', minAgo: 2 }, { mergedFrom: undefined })]))
    expect(keys(b.open)).toEqual(['opener', W1])
    expect(keys(boxesInTimeOrder(b))).toEqual(['opener', W1])
  })
})
