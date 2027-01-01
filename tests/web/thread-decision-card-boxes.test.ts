/**
 * A card that waits on his decision is all boxes, like any boxed card (web/src/components/org/
 * thread-card-boxes-model.ts, OrgThreads.tsx, PoppedThreadCard.tsx):
 *
 * - A follow-up's answer is drawn only in its box, or behind Earlier once he read it, never flat
 *   under the decision: a card holding its task's ask draws the boxes of the thread as stored
 *   (storedOfHeld), and its summary, when it is a message's answer, is that message's box
 *   (heldReplyHost).
 * - Turning into a decision changes no box: a box drawn while the card was in its review group
 *   (an update of the node's, an answer) stays the same box, with its Acknowledge and its field,
 *   in the same place; the decision is a box of its own, by when it was asked: after the boxes he
 *   had, before the follow-ups he typed after it (boxesInTimeOrder; 2026-12-08, round 2, B3).
 * - A decision box with no words of its own takes the card's summary (decisionTakesSummary, C4).
 * - The card has one field, at its end (thread-card-field.tsx, 2026-12-20): on a decision card its send files under the decision (card-field-target.ts sendTargetOf), else the newest box (replyBoxOf).
 * - His bubble shows his words, never the frame a click on the card's answer field wrote around
 *   them (cardAnswerWordsOn).
 * - A word of his typed in one box keeps the held ask (repliedSinceAsk): his question about that
 *   box, the decision still his.
 *
 * Fails when a follow-up's answer is drawn flat again, when a box changes on the move into needs,
 * when the decision box goes above the boxes he had, when a box of a decision card draws a field,
 * or when the frame shows in his bubble.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardView, exchangesOf, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { askedAfterSummary, boxesInTimeOrder, boxesOfCard, boxesWithDecision, decisionTakesSummary, replyBoxOf, storedOfHeld, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'
import { filesUnderOf, sendTargetOf } from '../../web/src/components/org/card-field-target'
import { heldReplyHost } from '../../src/core/org/thread-reply-view'
import { cardAnswerWordsOn } from '../../src/core/user-status'
import { repliedSinceAsk } from '../../src/core/org/ask-threads'
import { named } from '../../src/core/org/which-message-name.js'
// Where the card's one field files a send no keystroke locked (thread-card-field.tsx calls sendTargetOf at his send).
const routed = (b: Pick<CardBoxes<any>, 'decision' | 'open'>): string => filesUnderOf(sendTargetOf(null, b.decision ? { id: 'own', question: 'Which mulch?' } : null, b))

const NOW = Date.parse('2026-11-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
type M = ViewMessage
type T = ViewThread<M> & { closed?: unknown; replyIs?: string; needsAt?: string; heldAsk?: { id: string; ask: string; more?: string; reply?: string; was: string }; ask?: string }
const view = (t: T) => cardView(named(t), new Set(), { reply: true })
const boxesOf = (raw: T, decision: boolean | 'after', t = named(raw)) => boxesOfCard(t, view(t), new Set(), decision, NOW)
/** What the card's model holds: the decision, the open boxes, then Earlier (the order drawn: `order`). */
const drawn = (b: CardBoxes<M>) => ({
  decision: b.decision ? { kind: b.decision.kind, text: b.decision.text ?? null } : null,
  open: b.open.map((x) => ({ kind: x.kind, ackId: x.ackId, text: x.text ?? null, ack: !!x.ack })),
  earlier: b.earlier.map((x) => x.key),
})
/** The open boxes as drawn, the decision among them (boxesInTimeOrder), by kind. */
const order = (b: CardBoxes<M>) => boxesInTimeOrder(b).map((x) => x.kind)

beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))

const ASK = 'Spread the compost now or wait for spring?'
const UPDATE = 'The compost bins are full; the left one is ready to spread on the beds.'
const TOMATO = 'Spread it on the tomato beds first, two inches deep, then water it in.'
const BEANS = 'The bean rows can take what is left, but only after the frost.'

describe('turning into a decision changes no box (shape Z)', () => {
  // In its review group: an update of the node's (box 1) and his reply with its answer (box 2).
  const review: T = {
    state: 'answered', reply: UPDATE, replyAt: at(60), replyIs: 'reply', updatedAt: at(10),
    messages: [{ id: 'tm-0000000000z1', at: at(30), text: 'Which beds first?', readsNothing: true, answer: { text: TOMATO, at: at(25), part: true } } as M],
  }
  // Read in each test: the reads-nothing switch is set before the tests, after collection.
  const before = () => drawn(boxesOf(review, false))

  it('in review: the update and the answer are two boxes, each with its Acknowledge, the card\'s one field in the newest', () => {
    expect(before().open.map((x) => [x.kind, x.text, x.ack])).toEqual([['update', UPDATE, true], ['answer', TOMATO, true]])
    expect(replyBoxOf(boxesOf(review, false))?.kind).toBe('answer')
  })

  it('the node asks with a thread line later: the same two boxes in the same order, the decision a box of its own last', () => {
    const needs: T = { ...review, state: 'needs', needsAt: at(5) }
    expect(askedAfterSummary(needs)).toBe(true)
    const b = boxesOf(needs, true)
    expect(drawn(b).open).toEqual(before().open)
    expect(drawn(b).earlier).toEqual(before().earlier)
    expect(drawn(b).decision).toEqual({ kind: 'decision', text: null })
    // Asked after both: the newest, at the bottom; the two boxes above it never move (B3).
    expect(order(b)).toEqual(['update', 'answer', 'decision'])
    // A follow-up he typed after the ask comes after it.
    const later = boxesOf({ ...needs, messages: [...needs.messages, { id: 'tm-0000000000z2', at: at(2), text: 'Which tap fits?', readsNothing: true, answer: { text: 'The brass one.', at: at(1), part: true } } as M] }, true)
    expect(order(later).slice(-2)).toEqual(['decision', 'answer'])
    expect(boxesInTimeOrder(later).at(-1)?.messages[0]?.id).toBe('tm-0000000000z2')
    // Both keep their own Follow up field.
    // A send from the card's one field files under the decision now (2026-12-19), no box's.
    expect(routed(b)).toBe('decision')
  })

  it('the task asks (a held ask): the stored thread draws the same boxes, the decision last by its place\'s time, and the summary is not drawn again', () => {
    const held: T = { ...review, state: 'needs', ask: ASK, reply: `${ASK}\n\n${UPDATE}`, heldAsk: { id: 'as-1', ask: ASK, reply: UPDATE, was: 'answered' }, reportAsk: { id: 'as-1', at: at(3) } } as T
    const stored = storedOfHeld(held)
    expect(stored.state).toBe('answered')
    expect(stored.reply).toBe(UPDATE)
    const b = boxesOf(stored, 'after')
    expect(drawn(b).open).toEqual(before().open)
    expect(b.decision?.at).toBe(at(3))
    expect(order(b)).toEqual(['update', 'answer', 'decision'])
    expect(routed(b)).toBe('decision')
  })

  it('a decision written with its words keeps them as the decision box, as before', () => {
    const asks: T = { ...review, state: 'needs', reply: ASK, replyAt: at(5), needsAt: at(5) }
    expect(askedAfterSummary(asks)).toBe(false)
    const b = boxesOf(asks, true)
    expect(b.decision?.text).toBe(ASK)
  })
})

describe('a card holding its task\'s ask with two follow-ups typed in its decision field (shape Y)', () => {
  // His first follow-up's answer is also the summary the task asked with (heldAsk.reply); he read it
  // (his second message made it known); the second answer is unread.
  const frame = (words: string) => `Answer to "${ASK}": ${words}`
  const y: T = {
    state: 'needs', ask: ASK, replyIs: 'reply', reply: `${ASK}\n\n${TOMATO}`, replyAt: at(40), updatedAt: at(5),
    heldAsk: { id: 'as-2', ask: ASK, reply: TOMATO, was: 'answered' },
    known: { through: 'tm-0000000000y1', at: at(36) },
    messages: [
      { id: 'tm-0000000000y1', at: at(42), text: frame('Which beds first?'), via: 'follow-up', readsNothing: true, readAt: at(36), answer: { text: TOMATO, at: at(40), part: true } } as M,
      { id: 'tm-0000000000y2', at: at(36), text: frame('And the beans?'), via: 'follow-up', readsNothing: true, answer: { text: BEANS, at: at(30), part: true } } as M,
    ],
  } as T

  it('the summary is the first follow-up\'s answer, so it is never drawn flat under the decision', () => {
    expect(heldReplyHost(named(y), exchangesOf(named(y)))?.messages.map((m) => m.id)).toEqual(['tm-0000000000y1'])
  })

  it('read answers go behind Earlier, the unread one is a box with its Acknowledge; the decision after it holds the card\'s one field', () => {
    const b = boxesOf(storedOfHeld({ ...y, reportAsk: { id: 'as-2', at: at(4) } } as T), 'after')
    expect(drawn(b).open.map((x) => [x.kind, x.text, x.ack])).toEqual([['answer', BEANS, true]])
    expect(drawn(b).earlier).toEqual(['tm-0000000000y1'])
    expect(routed(b)).toBe('decision')
    expect(order(b)).toEqual(['answer', 'decision'])
  })

  it('his bubble shows his words, never the frame of the card\'s answer field', () => {
    expect(cardAnswerWordsOn(frame('And the beans?'), [ASK])).toBe('And the beans?')
    // Another ask's frame, or words with none, stay as typed.
    expect(cardAnswerWordsOn(frame('And the beans?'), ['Mow the lawn today?'])).toBe(frame('And the beans?'))
    expect(cardAnswerWordsOn('Answer to the shed question later', [ASK])).toBe('Answer to the shed question later')
    expect(cardAnswerWordsOn(frame('x'), [undefined, ''])).toBe(frame('x'))
  })

  it('a word typed in one of its boxes keeps the ask held; one typed in its decision field does not', () => {
    const asked = at(50)
    const inBox = { messages: [{ id: 'tm-0000000000y3', at: at(1), text: 'How deep for the beans?', re: 'tm-0000000000y2', by: 'human' }] }
    expect(repliedSinceAsk(inBox as never, asked)).toBe(false)
    const inField = { messages: [{ id: 'tm-0000000000y4', at: at(1), text: frame('Wait for spring') }] }
    expect(repliedSinceAsk(inField as never, asked)).toBe(true)
  })
})

describe('a thread\'s own decision with a follow-up typed in its description box (shape V)', () => {
  // The node set needs with its own thread_update (an ask, three options, its reply); four old
  // exchanges were read; then he followed up in the description box and it was answered, unread.
  const DESC = 'The seed trays: deep ones hold more soil, flat ones fit the shelf; my pick is deep.'
  const old = (n: number) => ({ id: `tm-00000000v${n}a0`, at: at(90 - n * 10), text: `Old question ${n}?`, via: 'chat', readsNothing: true, readAt: at(30), answer: { text: `Old answer ${n}.`, at: at(88 - n * 10), part: true } } as M)
  const v: T = {
    state: 'needs', ask: 'Which seed trays do we order?', reply: DESC, replyAt: at(40), replyIs: 'reply', needsAt: at(40), updatedAt: at(2),
    known: { through: 'tm-00000000v4a0', at: at(30) },
    messages: [old(1), old(2), old(3), old(4), { id: 'tm-00000000v5a0', at: at(10), text: 'Do the deep ones fit the shelf?', via: 'follow-up', inBox: true, re: 'description', readsNothing: true, notLive: true, answer: { text: 'Yes: the deep trays are 7 cm and the shelf takes 9.', at: at(5), part: true } } as M],
  } as T
  it('the decision box first, then his follow-up\'s box (the decision holds the card\'s one field); the old exchanges behind Earlier', () => {
    const b = boxesOf(v, true)
    expect(drawn(b).decision).toEqual({ kind: 'decision', text: DESC })
    expect(drawn(b).open.map((x) => [x.kind, x.ackId])).toEqual([['answer', 'tm-00000000v5a0']])
    expect(drawn(b).earlier).toHaveLength(4)
    expect(routed(b)).toBe('decision')
    // Asked before his follow-up: the decision box first, his follow-up after it.
    expect(order(b)).toEqual(['decision', 'answer'])
  })
})

describe('a decision card with no follow-ups and a long summary (shape X)', () => {
  it('its summary is the node\'s own words, a box of their own, drawn once', () => {
    const MORE = 'The left bin has sat since August; the right one is still green.'
    const long = `${UPDATE} The beds were dug last week. Waiting means the bins stay full until March.`
    const x: T = { state: 'needs', ask: ASK, reply: `${ASK}\n\n${MORE}\n\n${long}`, replyAt: at(20), heldAsk: { id: 'as-3', ask: ASK, more: MORE, reply: long, was: 'pending' }, messages: [] } as T
    expect(heldReplyHost(x, exchangesOf(x))).toBeUndefined()
    const b = boxesOf(storedOfHeld(x), false)
    const all = [...b.open, ...b.earlier].map((y) => y.text)
    expect(all.filter((s) => s === long)).toHaveLength(1)
  })
  it('its summary drawn as the decision\'s words (heldDecisionOf), the decision box is the card\'s first and only box', () => {
    const MORE = 'The left bin has sat since August.'
    const x: T = { state: 'needs', ask: ASK, reply: `${ASK}\n\n${MORE}\n\n${UPDATE}`, replyAt: at(20), reportAsk: { id: 'as-3', at: at(10) }, heldAsk: { id: 'as-3', ask: ASK, more: MORE, reply: UPDATE, was: 'answered' },
      known: { through: 'tm-0000000000x1', at: at(30) }, messages: [{ id: 'tm-0000000000x1', at: at(40), text: 'Is it ready?', readsNothing: true, readAt: at(30), answer: { text: 'Nearly.', at: at(35), part: true } } as M] } as T
    const b = boxesOf(storedOfHeld(x, null), 'after')
    expect(order(b)).toEqual(['decision'])
    expect(drawn(b).earlier).toEqual(['tm-0000000000x1'])
  })
})

describe('a decision box never says nothing of what it decides (review C4)', () => {
  // A thread_update to needs with no new reply: its summary is older than its needs (the after path).
  const t: T = { state: 'needs', reply: UPDATE, replyAt: at(30), replyIs: 'reply', needsAt: at(5), messages: [] } as T
  it('with nothing else to say, the decision box takes the summary, and its update box is not drawn again', () => {
    const b = boxesOf(t, true)
    expect(drawn(b).decision).toEqual({ kind: 'decision', text: null })
    expect(drawn(b).open.map((x) => [x.kind, x.text])).toEqual([['update', UPDATE]])
    const taken = decisionTakesSummary(b)
    expect(drawn(taken).decision).toEqual({ kind: 'decision', text: UPDATE })
    expect([...taken.open, ...taken.earlier].map((x) => x.text)).not.toContain(UPDATE)
  })
  it('a decision with words of its own keeps every box as it is', () => {
    const b = boxesOf({ ...t, reply: ASK, replyAt: at(5) }, true)
    expect(decisionTakesSummary(b)).toBe(b)
  })
  it('the card hands its decision the summary only when the parts it gives say nothing either: no question, no description', () => {
    const b = boxesOf(t, true)
    expect(drawn(boxesWithDecision(b, {})).decision).toEqual({ kind: 'decision', text: UPDATE })
    expect(drawn(boxesWithDecision(b, { description: '  ' })).decision).toEqual({ kind: 'decision', text: UPDATE })
    expect(boxesWithDecision(b, { question: 'Which barrel?' })).toBe(b)
    expect(boxesWithDecision(b, { description: 'The shed roof drains the most.' })).toBe(b)
  })
})

describe('words that only repeat the title or the question are no box (review P8)', () => {
  // 2026-12-08: a Board choice's thread opens with its title as its first post, drawn as a box above
  // the decision that asks the same.
  const TITLE = 'Net the cherries now or in May?'
  const opened: T = { state: 'needs', messages: [], opener: { text: TITLE, at: at(10), from: 'node' } } as T
  /** The same boxes, each read. */
  const read = (b: CardBoxes<M>): CardBoxes<M> => ({ ...b, open: b.open.map((x) => ({ ...x, ack: null })) })
  it('an opener of the title, in another case, spacing or end mark, is not drawn; the decision keeps its box', () => {
    for (const text of [TITLE, '  net the CHERRIES now  or in may ', 'Net the cherries now or in May.']) {
      const b = boxesOf({ ...opened, opener: { text, at: at(10), from: 'node' } } as T, 'after')
      expect(drawn(b).open.map((x) => x.kind), text).toEqual(['opener'])
      const shown = boxesWithDecision(read(b), {}, { title: TITLE })
      expect(drawn(shown).open, text).toEqual([])
      expect(drawn(shown).decision?.kind).toBe('decision')
    }
  })
  it('one he has not read is not drawn either: it is the decision said again, which he answers, never acknowledges', () => {
    const b = boxesOf(opened, 'after')
    expect(drawn(b).open).toEqual([{ kind: 'opener', ackId: 'opener', text: TITLE, ack: true }])
    expect(drawn(boxesWithDecision(b, {}, { title: TITLE })).open).toEqual([])
    // The card's own boxes leave it out as soon as the thread says its title or its question, so no count and no key of the card holds it.
    for (const said of [{ title: TITLE }, { title: 'Cherry nets', ask: TITLE }]) {
      expect(drawn(boxesOf({ ...opened, ...said } as T, 'after')).open, JSON.stringify(said)).toEqual([])
      expect(drawn(boxesOf({ ...opened, ...said } as T, false)).open.map((x) => x.kind), 'no decision asked: the first post is a box').toEqual(['opener'])
    }
  })
  it('the same for the decision\'s question, and for the decision box\'s own words', () => {
    const b = boxesOf(opened, 'after')
    expect(drawn(boxesWithDecision(read(b), {}, { title: 'Cherry nets', question: TITLE })).open).toEqual([])
    const own = boxesOf({ state: 'needs', reply: TITLE, replyAt: at(5), replyIs: 'reply', needsAt: at(5), messages: [] } as T, true)
    expect(drawn(own).decision?.text).toBe(TITLE)
    expect(drawn(boxesWithDecision(own, {}, { title: TITLE })).decision).toEqual({ kind: 'decision', text: null })
  })
  it('words that say more, his messages, and a card with nothing to compare keep every box', () => {
    const more = boxesOf({ ...opened, opener: { text: `${TITLE} The birds took half the crop last June.`, at: at(10), from: 'node' } } as T, 'after')
    expect(boxesWithDecision(more, {}, { title: TITLE })).toBe(more)
    const his = boxesOf({ ...opened, messages: [{ id: 'tm-0000000c8a01', at: at(8), text: TITLE, readsNothing: true, answer: { text: 'In May.', at: at(7), part: true } } as M] } as T, 'after')
    expect(drawn(boxesWithDecision(his, {}, { title: TITLE })).open.map((x) => x.kind)).toContain('answer')
    const b = boxesOf(opened, 'after')
    expect(boxesWithDecision(b, {})).toBe(b)
  })
})

describe('a thread Walnut opened for the task\'s ask (shape W)', () => {
  // ask-threads.ts: the thread opened with the ask's own words (its detail) as its opener; then the
  // node's reply on it. The detail is the decision's words, drawn once above the choices (or not at
  // all beside a reply): never an opener box under the field too.
  const MORE = 'Felt again - one day - cheapest - tin - two days - lasts twenty years.'
  const REPLY = 'The shed roof leaks at the ridge again; tin lasts twenty years and is my pick.'
  const w = (opener: string, askThread = 'as-4', heldId = 'as-4'): T => ({
    state: 'needs', ask: 'Which roof for the shed?', reply: REPLY, replyAt: at(5), updatedAt: at(5), opener: { text: opener, at: at(10), from: 'task' },
    askThread: { id: askThread, at: at(10) }, reportAsk: { id: 'as-4', at: at(10) }, heldAsk: { id: heldId, ask: 'Which roof for the shed?', more: MORE, reply: REPLY, was: 'pending' }, messages: [],
  } as unknown as T)
  const texts = (t: T) => { const b = boxesOf(storedOfHeld(t, null), false); return [b.decision, ...b.open, ...b.earlier].map((y) => y?.text ?? '') }
  it('its opener, the ask\'s detail, is no box of the held card', () => {
    expect(texts(w(MORE))).not.toContain(MORE)
    expect(texts(w('Which roof for the shed?'))).not.toContain('Which roof for the shed?')
    // One that stands from an older report: the task's item has an id of its words.
    expect(texts(w(MORE, 'as-4', 'ask:0a1b2c'))).not.toContain(MORE)
  })
  it('an opener in other words, or a thread opened for another ask, keeps its box', () => {
    expect(texts(w('The shed was built in 1990.'))).toContain('The shed was built in 1990.')
    expect(texts(w(MORE, 'as-other'))).toContain(MORE)
  })
})
