/**
 * Which change of a card is his own press (keep-reading.tsx pressedSince), so the line he reads is not put back over
 * it: the grey is drawn before his write is sent, and the card's own holds keep it in place.
 */
import { describe, expect, it } from 'vitest'
import type { Stay } from '../../web/src/components/org/ack-stay'
import { pressedSince } from '../../web/src/components/org/keep-reading'

const stay = (o: Partial<Stay> = {}): Stay => ({ row: {} as Stay['row'], base: '', filed: false, done: false, whole: false, boxes: new Set<string>(), ...o })

describe('his press on a card he reads', () => {
  it('is the first grey, one more box greyed, and the card greyed whole', () => {
    expect(pressedSince(undefined, stay({ whole: true }))).toBe(true)
    expect(pressedSince(stay({ boxes: new Set(['a']) }), stay({ boxes: new Set(['a', 'b']) }))).toBe(true)
    expect(pressedSince(stay({ boxes: new Set(['a']) }), stay({ whole: true }))).toBe(true)
  })
  it('is no change another made: nothing greyed, the same grey kept or ended, a card another task took', () => {
    expect(pressedSince(undefined, undefined)).toBe(false)
    expect(pressedSince(stay({ boxes: new Set(['a']) }), stay({ boxes: new Set(['a']), filed: true }))).toBe(false)
    expect(pressedSince(stay({ whole: true }), undefined)).toBe(false)
    expect(pressedSince(undefined, stay({ whole: true, gone: { } as NonNullable<Stay['gone']> }))).toBe(false)
  })
})
