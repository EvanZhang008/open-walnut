/**
 * One reply of the node drawn once (2026-12-19, the user of a card that drew its newest reply twice:
 * "why it is 6 repliy?", "only one"). A reply that answered two of his messages can be filed whole
 * under one (the chat's read, thread-answers.ts) and in part under the other (the line's part,
 * reply-part-answers.ts), or as the same part under both by two ends of one turn: the same words
 * then drew in two boxes. thread-view.ts exchangesOf reads such answers as one reply (oneReply): one
 * exchange of both messages, its answer the words that hold the other's, so every surface that draws
 * the boxes (the Threads card, the popped card, the chat card, the compact fold) draws them once, and
 * his Acknowledge of that box reads both messages.
 *
 * The class guard: over every shape below, no paragraph of the node's words is drawn in two boxes,
 * every message of his is in exactly one box, and each still shows it was answered.
 * Invented gardening data only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardView, exchangesOf, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view'
import { boxesOfCard, type CardBox, type CardBoxes } from '../../../src/core/org/thread-card-boxes'
import { ackAnswerOn } from '../../../src/core/org/thread-answer-ack'

const NOW = Date.parse('2026-11-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
type M = ViewMessage
type A = NonNullable<M['answer']>
type T = ViewThread<M> & { closed?: unknown; replyIs?: string }

const PRUNE = 'Prune the roses back to three buds on each cane, this week before the frost.'
const MULCH = 'Then mulch the beds with the bark from the shed, about two inches deep.'
const WHOLE = `${PRUNE}\n\n${MULCH}`
const OTHER = 'The apple tree needs nothing until spring.'

const ask = (id: string, minAgo: number, text: string, answer?: A, extra: Partial<M> = {}): M =>
  ({ id, at: at(minAgo), text, readsNothing: true, ...(answer ? { answer } : {}), ...extra }) as M
/** The chat's whole reply (thread-answers.ts): no part, the chat message's id. */
const whole = (text: string, minAgo: number, extra: Partial<A> = {}): A => ({ text, at: at(minAgo), msgId: 'msg-garden-1', sid: 'sess-garden', ...extra }) as A
/** A line's part (reply-part-answers.ts): dated by the turn's end. */
const part = (text: string, minAgo: number, extra: Partial<A> = {}): A => ({ text, at: at(minAgo), part: true, sid: 'sess-garden', ...extra }) as A

/** The turn's end, a second after its last row (the chat's whole reply at 20 minutes ago): the part's time. */
const END = 20 - 1 / 60
const Q1 = 'tm-00000000a001'
const Q2 = 'tm-00000000a002'
const Q3 = 'tm-00000000a003'

const thread = (messages: M[], extra: Partial<T> = {}): T => ({ state: 'answered', replyIs: 'reply', messages, ...extra })
const boxesOf = (t: T): CardBoxes<M> => boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), false, NOW)
const all = (b: CardBoxes<M>): CardBox<M>[] => [...(b.decision ? [b.decision] : []), ...b.open, ...b.earlier]
const paragraphs = (s: string | undefined): string[] => (s ?? '').split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean)

/** The class: each paragraph of the node's words in one box only; each message of his in one box, answered. */
function expectDrawnOnce(b: CardBoxes<M>, answered: readonly string[]): void {
  const boxes = all(b)
  const seen = new Map<string, string>()
  for (const x of boxes) {
    for (const p of new Set(paragraphs(x.text))) {
      expect(seen.get(p), `"${p}" drawn in box ${seen.get(p)} and again in box ${x.key}`).toBeUndefined()
      seen.set(p, x.key)
    }
  }
  const ids = boxes.flatMap((x) => x.messages.map((m) => m.id))
  expect(new Set(ids).size, `a message of his in two boxes: ${ids.join(', ')}`).toBe(ids.length)
  for (const id of answered) {
    const box = boxes.find((x) => x.messages.some((m) => m.id === id))
    expect(box, `message ${id} drawn in no box`).toBeDefined()
    expect(box!.kind, `message ${id} no longer shows it was answered`).toBe('answer')
    expect(box!.text).toBeTruthy()
  }
}

beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))

interface Shape { name: string; messages: M[]; answered: string[]; words: string }
const SHAPES: Shape[] = [
  {
    name: 'whole under the first, its split part under the second',
    messages: [ask(Q1, 30, 'What do the roses need?', whole(WHOLE, 20)), ask(Q2, 28, 'And the beds?', part(MULCH, END))],
    answered: [Q1, Q2], words: WHOLE,
  },
  {
    name: 'its split part under the first, whole under the second (the other way round)',
    messages: [ask(Q1, 30, 'What do the roses need?', part(PRUNE, END)), ask(Q2, 28, 'And the beds?', whole(WHOLE, 20))],
    answered: [Q1, Q2], words: WHOLE,
  },
  {
    name: 'whole under the first, the same words as a part under the second (no split part)',
    messages: [ask(Q1, 30, 'What do the roses need?', whole(WHOLE, 20)), ask(Q2, 28, 'And the beds?', part(WHOLE, END))],
    answered: [Q1, Q2], words: WHOLE,
  },
  {
    name: 'two ends of one turn: the joined part under the first, the newest line\'s under the second',
    messages: [ask(Q1, 30, 'What do the roses need?', part(WHOLE, 10)), ask(Q2, 28, 'And the beds?', part(MULCH, 10))],
    answered: [Q1, Q2], words: WHOLE,
  },
  {
    name: 'a message with no answer between the two',
    messages: [ask(Q1, 30, 'What do the roses need?', whole(WHOLE, 20)), ask(Q3, 29, 'ok'), ask(Q2, 28, 'And the beds?', part(MULCH, END))],
    answered: [Q1, Q2], words: WHOLE,
  },
  {
    name: 'the first one read already (behind Earlier), the part still unread',
    messages: [ask(Q1, 30, 'What do the roses need?', whole(WHOLE, 20), { readAt: at(15) }), ask(Q2, 28, 'And the beds?', part(MULCH, END))],
    answered: [Q1, Q2], words: WHOLE,
  },
  {
    name: 'its part cut short at the cap (clipped), its last paragraph stopping mid-way',
    messages: [ask(Q1, 30, 'What do the roses need?', whole(WHOLE, 20)), ask(Q2, 28, 'And the beds?', part(MULCH.slice(0, 30), END, { clipped: true } as Partial<A>))],
    answered: [Q1, Q2], words: WHOLE,
  },
]

describe('one reply filed under two of his messages is drawn once', () => {
  it.each(SHAPES)('$name: one box, the words once, both messages answered', ({ messages, answered, words }) => {
    const b = boxesOf(thread(messages))
    expectDrawnOnce(b, answered)
    const box = all(b).find((x) => x.messages.some((m) => m.id === Q1))!
    expect(box.messages.map((m) => m.id)).toEqual(expect.arrayContaining([Q1, Q2]))
    expect(box.text).toBe(words)
  })

  it('a closed card draws it once too', () => {
    const [shape] = SHAPES
    expectDrawnOnce(boxesOf(thread(shape!.messages, { closed: { at: at(1), by: 'human' } })), shape!.answered)
  })

  it('his Acknowledge of that one box reads both messages', () => {
    const t = thread(SHAPES[0]!.messages)
    const box = boxesOf(t).open.find((x) => x.messages.some((m) => m.id === Q1))!
    expect(box.ack).not.toBeNull()
    const r = ackAnswerOn(t, box.ack!.id, at(1), new Set(), box.ack!.at)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.messages.filter((m) => m.readAt).map((m) => m.id).sort()).toEqual([Q1, Q2])
    // Read, nothing of it is left open.
    expect(boxesOf({ ...t, messages: r.messages }).open).toEqual([])
  })

  it('the handed-on tasks of either answer stay with the one box', () => {
    const t = thread([ask(Q1, 30, 'What do the roses need?', whole(WHOLE, 20)), ask(Q2, 28, 'And the beds?', part(MULCH, END, { handedTo: ['task-shed'] }))])
    const box = all(boxesOf(t)).find((x) => x.messages.some((m) => m.id === Q1))!
    expect(box.handedTo).toEqual(['task-shed'])
  })
})

describe('two replies stay two', () => {
  const kept = (messages: M[]) => exchangesOf(thread(messages)).filter((x) => x.messages.length).map((x) => x.messages.map((m) => m.id))
  it('the same words again in a later turn, after his second message: two exchanges', () => {
    expect(kept([ask(Q1, 30, 'Is the hedge cut?', part('Done.', 25)), ask(Q2, 20, 'And the lawn?', part('Done.', 10))])).toEqual([[Q1], [Q2]])
  })
  it('two parts of two turn ends: two exchanges, though one holds the other', () => {
    expect(kept([ask(Q1, 30, 'What do the roses need?', part(WHOLE, 20)), ask(Q2, 28, 'And the beds?', part(MULCH, 10))])).toEqual([[Q1], [Q2]])
  })
  it('a whole reply written before his second message: two exchanges', () => {
    expect(kept([ask(Q1, 30, 'What do the roses need?', whole(WHOLE, 25)), ask(Q2, 22, 'And the beds?', part(MULCH, 25 - 1 / 60))])).toEqual([[Q1], [Q2]])
  })
  it('words that do not hold each other: two exchanges', () => {
    expect(kept([ask(Q1, 30, 'What do the roses need?', whole(PRUNE, 20)), ask(Q2, 28, 'And the tree?', part(OTHER, END))])).toEqual([[Q1], [Q2]])
  })
  it('a holding part beside a real answer: two exchanges', () => {
    expect(kept([ask(Q1, 30, 'What do the roses need?', whole(WHOLE, 20)), ask(Q2, 28, 'And the beds?', part(MULCH, END, { interim: true }))])).toEqual([[Q1], [Q2]])
  })
  // Review r1 A1: his two messages sent while the first turn still ran; that turn's whole reply under the
  // first, read; the next turn answers the second, "Done." again, minutes later. Two replies, the second unread.
  it('a later turn\'s own short reply to a message queued during the first turn: two exchanges, the second unread', () => {
    const t = thread([
      ask(Q1, 30, 'Prune the roses?', whole('Pruned the roses to three buds.\n\nDone.', 20), { readAt: at(15) }),
      ask(Q2, 28, 'And the hose?', part('Done.', 5)),
    ])
    const xs = exchangesOf(t).filter((x) => x.messages.length)
    expect(xs.map((x) => x.messages.map((m) => m.id))).toEqual([[Q1], [Q2]])
    expect(xs.map((x) => x.known)).toEqual([true, false])
  })
  it('a whole reply and a part a turn\'s end apart by more than the clock skew: two exchanges', () => {
    expect(kept([ask(Q1, 30, 'What do the roses need?', whole(WHOLE, 20)), ask(Q2, 28, 'And the beds?', part(MULCH, 18))])).toEqual([[Q1], [Q2]])
  })
  it('words that stop mid-way but were not cut (no clipped mark): two exchanges', () => {
    expect(kept([ask(Q1, 30, 'What do the roses need?', whole(WHOLE, 20)), ask(Q2, 28, 'And the beds?', part(MULCH.slice(0, 30), END))])).toEqual([[Q1], [Q2]])
  })
  it('two sessions: two exchanges', () => {
    expect(kept([ask(Q1, 30, 'What do the roses need?', whole(WHOLE, 20)), ask(Q2, 28, 'And the beds?', part(MULCH, END, { sid: 'sess-other' }))])).toEqual([[Q1], [Q2]])
  })
})
