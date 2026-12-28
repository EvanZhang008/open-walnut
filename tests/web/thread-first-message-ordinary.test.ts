/**
 * The first message of a thread is a message like any other (2026-12-23, the user: "the first sentence is
 * just a normal conversation, there is nothing special about it"; the title, the TLDR and the Description
 * say what the thread is about). Whoever wrote it, the node or he, it is drawn at its time, and once read
 * it goes behind Load earlier as every read message older than what is shown does.
 *
 * From 2026-12-20 to 12-23 it was drawn first and never folded: a read one stood on top of its card for
 * good, saying in short what the messages under it said whole.
 *
 * Fails when the order or the fold of a card's boxes reads what kind of box one is, or which came first.
 * Invented gardening data only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cardView, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { BOX_KINDS, boxesInTimeOrder, boxesOfCard, replyBoxOf, timeLineOf, type CardBox, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'

const NOW = Date.parse('2026-12-23T20:00:00Z')
const at = (minAgo: number): string => new Date(NOW - minAgo * 60_000).toISOString()

type M = ViewMessage
type T = ViewThread<M> & { closed?: unknown; replyIs?: string }

const W1 = 'tm-00000000b001'
const W2 = 'tm-00000000b002'
const said = (id: string, minAgo: number, text: string, answer: string, extra: Partial<M> = {}): M => ({
  id, at: at(minAgo), text, readsNothing: true, answer: { text: answer, at: at(minAgo - 2), part: true }, ...extra,
} as M)
const thread = (openerMinAgo: number, messages: M[], extra: Partial<T> = {}, by = 'task:garden'): T => ({
  id: 'th-garden0open1', title: 'Greenhouse heater', state: 'answered', replyIs: 'reply',
  opener: { text: 'The heater is repaired.', at: at(openerMinAgo), from: 'task', by }, messages, ...extra,
} as T)
const boxesOf = (t: T): CardBoxes<M> => boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), false, NOW)
const keys = (xs: ReadonlyArray<Pick<CardBox<M>, 'key'>>) => xs.map((x) => x.key)
const lineOf = (t: T) => { const b = boxesOf(t); const l = timeLineOf(boxesInTimeOrder(b), b.earlier); return { hidden: keys(l.hidden), shown: keys(l.shown.map((x) => x.b)) } }
const openerRead = (minAgo: number): Partial<T> => ({ entriesRead: { opener: at(minAgo) } } as Partial<T>)

beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))

describe('the first message of a thread is an ordinary one', () => {
  const two = [said(W1, 60, 'Is it safe to run at night?', 'Yes, it has a cut-out.'), said(W2, 30, 'What did it cost?', 'Forty for the thermostat.')]

  it('not read yet: drawn at its time, with everything after it', () => {
    expect(lineOf(thread(90, two))).toEqual({ hidden: [], shown: ['opener', W1, W2] })
  })

  it('read: behind Load earlier, the messages he has not read in sight', () => {
    expect(lineOf(thread(90, two, openerRead(90)))).toEqual({ hidden: ['opener'], shown: [W1, W2] })
  })

  it('read with the ones after it: all behind Load earlier in time order, none kept on top', () => {
    const read = two.map((m) => ({ ...m, readAt: at(5) }))
    expect(lineOf(thread(90, read, openerRead(90)))).toEqual({ hidden: ['opener', W1, W2], shown: [] })
  })

  it('his own first message goes the same way: read from the start, behind Load earlier once an answer after it waits for him', () => {
    expect(lineOf(thread(90, two, {}, 'human'))).toEqual({ hidden: ['opener'], shown: [W1, W2] })
  })

  it('his own first message nobody answered yet waits in sight, as any other of his does, with a later one of his waiting too', () => {
    const asks = (id: string, minAgo: number, text: string): M => ({ id, at: at(minAgo), text, readsNothing: true } as M)
    const mine = (messages: M[], extra: Partial<T> = {}) => thread(90, messages, { state: 'pending', ...extra } as Partial<T>, 'human')
    expect(lineOf(mine([]))).toEqual({ hidden: [], shown: ['opener'] })
    expect(lineOf(mine([asks(W1, 60, 'Is it safe to run at night?')]))).toEqual({ hidden: [], shown: ['opener', W1] })
    expect(lineOf(mine([], { closed: { at: at(5), by: 'human' } } as Partial<T>)), 'closed: it waits for nothing').toEqual({ hidden: ['opener'], shown: [] })
  })

  it('with older messages a merge brought in: at its time, after them, and the newest box is the last one', () => {
    const t = thread(9, two.map((m) => ({ ...m, mergedFrom: 'th-garden-old' }) as M))
    expect(lineOf(t)).toEqual({ hidden: [], shown: [W1, W2, 'opener'] })
    expect(replyBoxOf(boxesOf(t))?.key).toBe('opener')
  })

  it('a decision stands at the time it was asked, whoever asked it and in which message', () => {
    const box = (key: string, minAgo: number, kind = 'answer', entry?: string) => ({ key, ackId: key, kind, messages: [], at: at(minAgo), ack: null, ...(entry ? { entry: { kind: entry } } : {}) }) as unknown as CardBox<M>
    for (const entry of ['opener', 'exchange', 'description']) {
      expect(keys(boxesInTimeOrder({ decision: box('decision', 40, 'decision', entry), open: [box(W1, 60), box(W2, 30)] })), entry).toEqual([W1, 'decision', W2])
    }
  })

  // The class: any rule of the order or the fold that reads the kind of a box, or that it is the first, moves one of these.
  it('the order and the fold read times and what is read, never the kind of a box', () => {
    const line = (kinds: readonly string[], read: readonly boolean[]) => {
      const all = kinds.map((kind, i) => ({ key: `b${i}`, kind, at: at(90 - i * 10), messages: [], entry: { kind }, ack: null }) as unknown as CardBox<M>)
      const l = timeLineOf(boxesInTimeOrder({ decision: null, open: all.filter((_, i) => !read[i]) }), all.filter((_, i) => read[i]))
      return { hidden: keys(l.hidden), shown: l.shown.map((x) => [x.b.key, x.earlier]) }
    }
    const n = 4
    for (let bits = 0; bits < 2 ** n; bits++) {
      const read = Array.from({ length: n }, (_, i) => !!(bits & (1 << i)))
      const plain = line(Array(n).fill('answer'), read)
      for (const kind of BOX_KINDS) for (let i = 0; i < n; i++) {
        expect(line(Array.from({ length: n }, (_, k) => (k === i ? kind : 'answer')), read), `${kind} at ${i}, read ${read}`).toEqual(plain)
      }
    }
  })

  it('the drawing has one list of messages behind Load earlier and one in sight, no place of its own for the first', () => {
    const src = readFileSync(join(__dirname, '../../web/src/components/org/thread-card-boxes.tsx'), 'utf8')
    // `light-handled`: the Requests he is through with, under the lighter card's one line for them (threads_light_card).
    expect([...src.matchAll(/<ol [^>]*className="(org-thread-boxes[^"]*)"/g)].map((m) => m[1]).sort()).toEqual(['org-thread-boxes', 'org-thread-boxes is-earlier', 'org-thread-boxes is-earlier', 'org-thread-boxes light-handled'])
  })
})
