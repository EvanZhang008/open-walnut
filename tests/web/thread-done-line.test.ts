/**
 * A card's messages are one line by time and its status word alone says what is behind Load earlier
 * (web/src/components/org/thread-card-boxes-model.ts doneLineOf; 2026-12-24, the user: "if you do not put the
 * acknowledged ones there, what is Load earlier for?"). Every place a done message can stand is walked, so a rule by
 * kind or place that keeps one in view fails here.
 */
import { describe, expect, it } from 'vitest'
import { BOX_KINDS } from '../../src/core/org/thread-card-boxes'
import { carriedShown, doneLineOf, readsWithOf } from '../../web/src/components/org/thread-card-boxes-model'

type B = { key: string; kind: string; at: string; before?: string }
const at = (n: number) => `2026-12-0${n}T10:00:00.000Z`
const box = (key: string, n: number, kind = 'answer'): B => ({ key, kind, at: at(n) })
const keys = (xs: readonly B[]) => xs.map((b) => b.key)

describe('one line by time, what is done behind Load earlier', () => {
  for (const kind of BOX_KINDS) for (let place = 1; place <= 4; place++) {
    it(`a done ${kind} in place ${place} of 4 is behind it, open or read by the model`, () => {
      const all = [1, 2, 3, 4].map((n) => box(`m${n}`, n, n === place ? kind : 'answer'))
      const mine = all[place - 1]!, rest = all.filter((b) => b !== mine)
      for (const [drawn, earlier] of [[all, []], [rest, [mine]]] as const) {
        const line = doneLineOf(drawn, earlier, (b) => b === mine)
        expect(keys(line.hidden)).toEqual([mine.key])
        expect(keys(line.shown.map((x) => x.b))).toEqual(keys(rest))
        expect(keys(line.all.map((x) => x.b)), 'by time').toEqual(['m1', 'm2', 'm3', 'm4'])
      }
    })
  }
  it('all done: nothing is left in view', () => {
    const line = doneLineOf([box('a', 1)], [box('b', 2)], () => true)
    expect([keys(line.hidden), line.shown.length]).toEqual([['a', 'b'], 0])
  })
  it('one in front of him stays in its place', () => {
    const line = doneLineOf([], [box('a', 1), box('b', 2), box('c', 3)], () => true, (b) => b.key === 'b')
    expect([keys(line.hidden), keys(line.shown.map((x) => x.b))]).toEqual([['a', 'c'], ['b']])
  })
  it('an earlier note stands before the words it sits under', () => {
    const note: B = { key: 'note', kind: 'update', at: '', before: at(3) }
    expect(keys(doneLineOf([box('a', 1), box('c', 3)], [note], () => false).all.map((x) => x.b))).toEqual(['a', 'note', 'c'])
    expect(keys(doneLineOf([], [box('c', 3), note], () => true).all.map((x) => x.b)), 'both read').toEqual(['note', 'c'])
  })
  it('one read while he looks keeps its place, asked first and answered last', () => {
    const asked = (key: string, a: number, n: number) => ({ ...box(key, n), asked: at(a) })
    const early = asked('early', 1, 5), late = asked('late', 2, 4)
    expect(keys(doneLineOf([late, early], [], () => false).all.map((x) => x.b))).toEqual(['late', 'early'])
    expect(keys(doneLineOf([late], [early], () => false).all.map((x) => x.b))).toEqual(['late', 'early'])
  })
  it('a note he has not read asks to be read by the Acknowledge that reads it: an update\'s, else the answer\'s that said its summary', () => {
    const answer = { ...box('answer', 5), ack: { id: 'answer', at: at(5) } }, old = { ...box('old', 2), ack: { id: 'old', at: at(2) } }
    const note = { ...box('note', 1, 'update'), at: '', before: at(5), unread: true, ack: null }
    const reads = (open: unknown[], n: unknown = note) => readsWithOf({ open } as never, n as never)
    expect(reads([old, answer])).toBe(answer.ack)
    expect(reads([old]), 'one from before it reads nothing of it').toBeNull()
    expect(reads([answer], { ...note, unread: undefined })).toBeNull()
    expect(carriedShown({ open: [old, answer], earlier: [note] } as never, () => false)).toBe(1)
    expect(carriedShown({ open: [old, answer], earlier: [note] } as never, () => true)).toBe(0)
  })
})
