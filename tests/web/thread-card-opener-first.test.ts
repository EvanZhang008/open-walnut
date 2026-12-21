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
import { boxesInTimeOrder, boxesOfCard, foldLineOf, newestBox, replyBoxOf, openerFirst, timeLineOf, type CardBox, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'
import { filesUnderOf, sendTargetOf } from '../../web/src/components/org/card-field-target'
import { replyTargetOf } from '../../web/src/components/sessions/chat-card-reply-model'
import type { OrgThread } from '../../web/src/api/org-threads'
// Where the card's one field files a send no keystroke locked (thread-card-field.tsx calls sendTargetOf at his send).
const routed = (b: Pick<CardBoxes<any>, 'decision' | 'open'>): string => filesUnderOf(sendTargetOf(null, b.decision ? { id: 'own', question: 'Which mulch?' } : null, b))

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
/** A time line in drawing order: its head, what Load earlier holds, then the rest. */
const lineOf = <B,>(l: { head: { b: B } | null; hidden: B[]; shown: Array<{ b: B }> }): B[] => [...(l.head ? [l.head.b] : []), ...l.hidden, ...l.shown.map((x) => x.b)]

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
    // Where the card's one field files: over the model's boxes, and over the boxes as drawn.
    expect(routed(b)).toBe('opener')
    expect(replyBoxOf({ open: boxesInTimeOrder(b) })?.key).toBe('opener')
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
    expect(keys(lineOf(timeLineOf(unread.open, unread.earlier)))).toEqual(['opener', W1, W2, W3])
    // His messages read, the opener not: it still heads the line.
    const read = boxesOf(opened(three.map((m) => ({ ...m, readAt: at(5) }))))
    const line = timeLineOf(read.open, read.earlier)
    expect(keys(lineOf(line))).toEqual(['opener', W1, W2, W3])
    expect(line.hidden).toEqual([])
    // The opener read too, and every box (QA round 2 of 2026-12-20): it heads the line still, the rest behind Load earlier under it.
    const all = boxesOf(opened(three.map((m) => ({ ...m, readAt: at(5) })), { entriesRead: { opener: at(9) } } as Partial<T>))
    // The model's Earlier in time order; the card without a time line draws it opener first.
    expect(keys(all.earlier)).toEqual([W1, W2, W3, 'opener'])
    expect(keys(openerFirst(all.earlier))).toEqual(['opener', W1, W2, W3])
    const allRead = timeLineOf(all.open, all.earlier)
    expect(allRead.head).toEqual({ b: expect.objectContaining({ key: 'opener' }), earlier: true })
    expect(keys(allRead.hidden)).toEqual([W1, W2, W3])
    expect(allRead.shown).toEqual([])
  })

  it('the opener read, his merged messages not: on top of the line, then theirs', () => {
    const b = boxesOf(opened(three, { entriesRead: { opener: at(9) } } as Partial<T>))
    const line = timeLineOf(b.open, b.earlier)
    expect(keys(lineOf(line))).toEqual(['opener', W1, W2, W3])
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
    expect(keys(lineOf(timeLineOf(inTime, [])))).toEqual(['decision', W1, W2])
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

// 2026-12-19, QA on his data copy: a thread opened from his chat message (no opener) took in 14 older
// merged messages and drew its own first message after them all. Its own first message heads the card.
describe('a thread opened from his chat message heads its card with its own first message', () => {
  const OWN = 'tm-00000000b0a1'
  const CHAT_ID = 'th-garden0chat1'
  const older = [
    merged(W1, 75, 'Is the heater still under warranty?', { text: 'No, it ran out in March.', minAgo: 70 }),
    merged(W2, 60, 'What does a new one cost?', { text: 'About two hundred for the larger one.', minAgo: 55 }),
    merged(W3, 38, 'Can the old one be fixed?', { text: 'Only its thermostat is gone.', minAgo: 30 }),
  ]
  const chatOpened = (own: Partial<M>, extra: Partial<T> = {}, before: M[] = older): T => ({
    // Made from his message a minute after he sent it (thread_create takes his messages of that turn).
    id: CHAT_ID, title: 'Greenhouse heater', state: 'answered', replyIs: 'reply', from: 'chat', createdAt: at(8),
    messages: [...before, { id: OWN, at: at(9), text: 'Order the larger heater?', via: 'chat', readsNothing: true, ...own } as M], ...extra,
  } as T)
  // Each kind of box its own first message is drawn as.
  const KINDS = [
    ['an answer he has not read', { answer: { text: 'Ordered, it comes on Friday.', at: at(5), part: true } }, {}],
    ['his question still waiting', {}, { state: 'pending' }],
    ['holding words', { answer: { text: 'Still comparing the two prices.', at: at(5), interim: true } }, { state: 'working' }],
  ] as const

  it.each(KINDS)('%s: drawn first, the merged ones after it in time order; the model keeps time order; the newest readers take it', (_name, own, extra) => {
    const t = chatOpened(own as Partial<M>, extra as Partial<T>)
    const b = boxesOf(t)
    expect(keys([...b.open, ...b.earlier]).filter((k) => k !== OWN).every((k) => [W1, W2, W3].includes(k))).toBe(true)
    // The model in time order: its own first message, the newest, last.
    expect(keys(b.open).at(-1)).toBe(OWN)
    const drawn = boxesInTimeOrder(b)
    expect(keys(drawn)[0]).toBe(OWN)
    expect(keys(drawn).slice(1)).toEqual(keys(drawn).slice(1).slice().sort((x, y) => [W1, W2, W3].indexOf(x) - [W1, W2, W3].indexOf(y)))
    expect(keys(lineOf(timeLineOf(drawn, b.earlier)))[0]).toBe(OWN)
    // The newest-box readers still take it: the card's one field, the chat card's Reply.
    expect(newestBox(drawn)?.key).toBe(OWN)
    if (replyBoxOf(b) && !b.decision) expect(routed(b)).toBe(OWN)
    expect(replyTargetOf(t as unknown as OrgThread, new Set(), NOW, null)).toEqual({ threadId: CHAT_ID, re: OWN })
  })

  it('read or not, it heads the line and the Earlier list', () => {
    const answered = { answer: { text: 'Ordered, it comes on Friday.', at: at(5), part: true } }
    const read = (m: M): M => ({ ...m, readAt: at(4) })
    // His merged ones read, his own not.
    const a = boxesOf(chatOpened(answered, {}, older.map(read)))
    const line = timeLineOf(boxesInTimeOrder(a), a.earlier)
    expect(keys(lineOf(line))).toEqual([OWN, W1, W2, W3])
    // Every one read (QA round 2 of 2026-12-20): it still heads the line, drawn, the rest behind Load earlier
    // under it; on a card with no time line it is drawn first too, out of Earlier (foldLineOf).
    const all = boxesOf(chatOpened({ ...answered, readAt: at(4) }, {}, older.map(read)))
    expect(keys(all.earlier)).toEqual([W1, W2, W3, OWN])
    expect(keys(openerFirst(all.earlier))).toEqual([OWN, W1, W2, W3])
    const allRead = timeLineOf(all.open, all.earlier)
    expect(allRead.head?.b.key).toBe(OWN)
    expect(keys(allRead.hidden)).toEqual([W1, W2, W3])
    const folded = foldLineOf(all.open, all.earlier)
    expect(folded.head?.b.key).toBe(OWN)
    expect(keys(folded.hidden)).toEqual([W1, W2, W3])
  })

  it('on a card waiting on his decision: it heads the card, the decision by its time', () => {
    const t = chatOpened({ answer: { text: 'Ordered, it comes on Friday.', at: at(5), part: true } }, { state: 'needs', needsAt: at(3), ask: 'Larger or repair?' } as Partial<T>)
    const b = boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), 'after', NOW)
    expect(b.decision).toBeTruthy()
    expect(keys(boxesInTimeOrder(b))[0]).toBe(OWN)
  })

  // Review r1 of 2026-12-20, B4: a split took his first message out; the follow-up he typed after the thread
  // opened is no first post, so nothing heads the card and the merged ones keep time order.
  it('after a split took his first message out, a later follow-up of his is no first post: nothing is marked', () => {
    const later = { id: 'tm-00000000b0a2', at: at(6), text: 'And the thermostat too?', via: 'follow-up', readsNothing: true } as M
    const t = { ...chatOpened({}), messages: [...older, later] } as T
    const b = boxesOf(t)
    expect([...b.open, ...b.earlier].some((x) => x.opens)).toBe(false)
    // His question waits, the merged answers before it behind Load earlier, all in time order.
    expect(keys(boxesInTimeOrder(b))).toEqual(['tm-00000000b0a2'])
    expect(keys(b.earlier)).toEqual([W1, W2, W3])
  })

  it('with no older merged message nothing is marked: the order is time order', () => {
    const t = chatOpened({ answer: { text: 'Ordered.', at: at(5), part: true } }, {}, older.map((m) => ({ ...m, mergedFrom: undefined })))
    const b = boxesOf(t)
    expect([...b.open, ...b.earlier].some((x) => x.opens)).toBe(false)
    expect(keys(boxesInTimeOrder(b))).toEqual([W1, W2, W3, OWN])
  })
})
