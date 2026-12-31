/**
 * placeOf (src/core/org/same-question.ts) no longer scans a card for a message named by no id, so the numbering of a card grows
 * with its messages, not with their square. Its answers, and those of typedAt and joinsAfter that read it, are the same as
 * before: the code before is kept as tests/fixtures/same-question-before/same-question.ts and asked the same, on random
 * made-up cards with every field these read, and on the made-up garden cards. Pure: no store.
 */
import { describe, expect, it } from 'vitest'
import * as now from '../../../src/core/org/same-question.js'
import * as before from '../../fixtures/same-question-before/same-question.js'
import { NO_REPLY } from '../../../src/core/org/box-ref.js'
import { madeUpThread, seeded } from '../../helpers/made-up-threads.js'

type Any = any
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!

/** A card of `n` messages of his, each with any of the fields placeOf, typedAt and joinsAfter read, or none. */
function card(r: () => number, n: number): Any[] {
  const ids = Array.from({ length: n }, (_, i) => `tm-${String(i + 1).padStart(12, '0')}`), asks = ['ak-0000000001', 'ak-0000000002', 'ak-0000000003']
  const at = (i: number) => new Date(Date.UTC(2026, 11, 1, 8, i)).toISOString()
  return ids.map((id, i) => {
    const m: Any = { id, at: at(i * 3), req: 1 + Math.floor(r() * 3) }
    if (r() < 0.2) m.reqNode = pick(r, ['bed-a', 'bed-b'])
    if (r() < 0.3) m.re = pick(r, [...ids, 'rp-000000000001', 'gone'])
    if (r() < 0.3) m.reReplies = pick(r, [[NO_REPLY], ['R1'], ['R1', 'R2'], ['R2']])
    if (r() < 0.15) m.replyTo = { id: pick(r, ['rp-000000000001', 'rp-000000000002', 'rp-000000000009']) }
    if (r() < 0.3) m.onQuestion = { ...(r() < 0.5 ? { askId: pick(r, asks) } : {}), ...(r() < 0.5 ? { under: pick(r, [...ids, 'gone']) } : {}), ...(r() < 0.3 ? { named: true } : {}) }
    if (r() < 0.2) m.took = { askId: pick(r, asks), ...(r() < 0.5 ? { state: 'needs' } : {}) }
    if (r() < 0.15) m.answers = { ask_id: pick(r, asks) }
    if (r() < 0.1) m.reactsTo = { req: 1 }
    if (r() < 0.1) m.passedAt = at(i * 3 + 1)
    if (r() < 0.6) m.replies = Array.from({ length: 1 + Math.floor(r() * 3) }, (_, k) => ({
      id: `rp-${String(i * 10 + k + 1).padStart(12, '0')}`, name: `R${k + 1}`, at: at(i * 3 + k), kind: r() < 0.4 ? 'ask' : 'answer',
      ...(r() < 0.5 ? { askId: pick(r, asks) } : {}), ...(r() < 0.2 ? { noAnswer: true } : {}),
    }))
    return m
  })
}

function same(messages: readonly Any[]): void {
  for (const m of messages) {
    expect(now.placeOf(messages, m), m.id).toEqual(before.placeOf(messages, m))
    expect(now.typedAt(messages, m), m.id).toEqual(before.typedAt(messages, m))
  }
  for (const prev of messages) for (const m of messages) expect(now.joinsAfter(messages, prev, m), `${prev.id} ${m.id}`).toBe(before.joinsAfter(messages, prev, m))
}

describe('placeOf with no scan for a message named by no id', () => {
  it('answers as before on 400 random cards, for placeOf, typedAt and joinsAfter', () => {
    const r = seeded(31)
    for (let c = 0; c < 400; c++) same(card(r, 1 + Math.floor(r() * 18)))
  })

  it('answers as before on the made-up garden cards', () => {
    const r = seeded(7)
    for (let i = 1; i <= 200; i++) same(madeUpThread(r, i).messages as Any[])
  })
})
