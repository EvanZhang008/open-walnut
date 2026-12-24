/** One answer filed under several of his messages is whole in one box and read once (web/src/components/org/request-one-answer.ts). */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { acksOf, oneAnswerOnce } from '../../web/src/components/org/request-one-answer'
import { boxesAckAll } from '../../web/src/components/org/thread-card-ack'

const box = (id: string, asked: string, text: string | null, at = '2026-01-01T12:00:00.000Z', read = false) => ({
  key: id, ackId: id, kind: text ? 'answer' : 'waiting', messages: [{ id, at: asked, text: `asks ${id}` }], asked, at: text ? at : asked,
  ack: text && !read ? { id, at } : null, ...(text ? { text } : {}),
})
const boxes = (open: unknown[], earlier: unknown[] = []) => ({ decision: null, open, earlier }) as never
type B = { key: string; ack: unknown; waits?: false; kind?: string; more?: unknown; text?: string; messages: Array<{ id: string }> }
const open = (b: unknown): B[] => (b as { open: B[] }).open

describe('one answer to several of his messages', () => {
  const three = boxes([box('m1', '2026-01-01T09:00:00.000Z', 'Tulips go 10 cm deep.'), box('m2', '2026-01-01T10:00:00.000Z', null), box('m3', '2026-01-01T11:00:00.000Z', 'Tulips  go 10 cm deep.')])

  it('is under the newest alone; the other has none of it and no key; one press reads both', () => {
    const [a, , c] = open(oneAnswerOnce(three))
    expect([a!.text, a!.ack, a!.kind, a!.waits]).toEqual([undefined, null, 'waiting', false])
    expect(acksOf(c as never).map((x) => x.id)).toEqual(['m1', 'm3'])
    expect(boxesAckAll({}, oneAnswerOnce(three), { min: 1 })).toMatchObject({ n: 1, patch: { ack_answers: [{ id: 'm1' }, { id: 'm3' }] } })
  })

  it('the other shows what else it was answered', () => {
    const f1 = { at: '2026-01-01T09:30:00.000Z', text: 'The north bed drains.' }
    const [a] = open(oneAnswerOnce(boxes([{ ...box('m1', '2026-01-01T09:00:00.000Z', 'Both.'), more: [f1] }, box('m2', '2026-01-01T10:00:00.000Z', 'Both.')])))
    expect([a!.text, a!.more, a!.ack]).toEqual([f1.text, undefined, null])
  })

  it('with the newest read already, the one he has not read stays where he sees it, with its own key', () => {
    const newest = box('m3', '2026-01-01T11:00:00.000Z', 'Yes.', undefined, true)
    const [a] = open(oneAnswerOnce(boxes([box('m1', '2026-01-01T09:00:00.000Z', 'Yes.')], [newest])))
    expect([a!.text, a!.ack]).toEqual(['Yes.', { id: 'm1', at: '2026-01-01T12:00:00.000Z' }])
    // Both in view: under the newest, with the key of the one he has not read.
    const [first, second] = open(oneAnswerOnce(boxes([box('m1', '2026-01-01T09:00:00.000Z', 'Yes.'), newest])))
    expect([first!.text, first!.ack, second!.text, second!.ack]).toEqual([undefined, null, 'Yes.', { id: 'm1', at: '2026-01-01T12:00:00.000Z' }])
    const [read] = open(oneAnswerOnce(boxes([box('m1', '2026-01-01T09:00:00.000Z', 'Yes.', undefined, true)], [newest])))
    expect([read!.text, read!.ack]).toEqual([undefined, null])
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
})
