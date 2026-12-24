/** One answer filed under several of his messages is whole in one box and read once (web/src/components/org/request-one-answer.ts). */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { acksOf, oneAnswerJoined, oneAnswerOnce } from '../../web/src/components/org/request-one-answer'
import { boxesAckAll } from '../../web/src/components/org/thread-card-ack'

const box = (id: string, asked: string, text: string | null, at = '2026-01-01T12:00:00.000Z', read = false) => ({
  key: id, ackId: id, kind: text ? 'answer' : 'waiting', messages: [{ id, at: asked, text: `asks ${id}` }], asked, at: text ? at : asked,
  ack: text && !read ? { id, at } : null, ...(text ? { text } : {}),
})
const boxes = (open: unknown[], earlier: unknown[] = []) => ({ decision: null, open, earlier }) as never
type B = { key: string; ack: unknown; answeredWith?: string; text?: string; messages: Array<{ id: string }> }
const open = (b: unknown): B[] => (b as { open: B[] }).open

describe('one answer to several of his messages', () => {
  const three = boxes([box('m1', '2026-01-01T09:00:00.000Z', 'Tulips go 10 cm deep.'), box('m2', '2026-01-01T10:00:00.000Z', null), box('m3', '2026-01-01T11:00:00.000Z', 'Tulips  go 10 cm deep.')])

  it('is whole under the newest; the other names it and has no key; one press reads both', () => {
    const [a, , c] = open(oneAnswerOnce(three))
    expect([a!.answeredWith, a!.ack]).toEqual(['m3', null])
    expect(acksOf(c as never).map((x) => x.id)).toEqual(['m1', 'm3'])
    expect(boxesAckAll({}, oneAnswerOnce(three), { min: 1 })).toMatchObject({ n: 1, patch: { ack_answers: [{ id: 'm1' }, { id: 'm3' }] } })
  })

  it('with the newest read already, the one he has not read keeps its own key, and his press moves no words', () => {
    const newest = box('m3', '2026-01-01T11:00:00.000Z', 'Yes.', undefined, true)
    const [a] = open(oneAnswerOnce(boxes([box('m1', '2026-01-01T09:00:00.000Z', 'Yes.')], [newest])))
    expect([a!.answeredWith, a!.ack]).toEqual(['m3', { id: 'm1', at: '2026-01-01T12:00:00.000Z' }])
    const [read] = open(oneAnswerOnce(boxes([box('m1', '2026-01-01T09:00:00.000Z', 'Yes.', undefined, true)], [newest])))
    expect([read!.answeredWith, read!.ack]).toEqual(['m3', null])
  })

  // 2026-12-24: the row's key took its item from the box alone, so an earlier update another key reads sent an empty list, which the server refuses.
  it('a row whose Acknowledge is another message\'s sends that one', () => {
    const row = readFileSync('web/src/components/org/thread-card-boxes.tsx', 'utf8')
    expect(row).toMatch(/ackAnswersPatch\(acksOf\(\{ ack, also: b\.also \}\)\), ack\.id\)/)
    expect(acksOf({ ack: { id: 'description', at: 't' } } as never)).toEqual([{ id: 'description', at: 't' }])
  })

  it('the same words said at another time are another answer', () => {
    const two = boxes([box('m1', '2026-01-01T09:00:00.000Z', 'Done.'), box('m2', '2026-01-01T10:00:00.000Z', 'Done.', '2026-01-02T12:00:00.000Z')])
    expect(oneAnswerOnce(two)).toBe(two)
  })

  it('by conversation his messages stand together over it, one item', () => {
    const list = open(oneAnswerJoined(three))
    expect(list.map((b) => b.messages.map((m) => m.id))).toEqual([['m2'], ['m1', 'm3']])
  })
})
