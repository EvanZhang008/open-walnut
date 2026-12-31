/**
 * Where "1 new" stands in a card's head (web/src/components/org/news-seat.ts): in the free room nearest the end of a line, clear of every
 * box; the pages are walked in tests/e2e/browser/thread-news-key-place.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import { freeLeft, linesOf, seatIn, type Box } from '../../web/src/components/org/news-seat'

const box = (left: number, right: number, top: number, bottom: number): Box => ({ left, right, top, bottom })
/** A head 300 px across: the status at the end of the first line. */
const AREA = { left: 0, right: 300 }, STATUS = box(230, 300, 0, 20), SIZE = { wide: 50, tall: 20 }

describe('the free room for the key', () => {
  it('ends right before what stands at the end of the line', () => {
    expect(freeLeft(AREA, 0, 20, [box(0, 60, 0, 20), STATUS], 50)).toBe(176)
  })
  it('is none where the words come too near it, by a pixel', () => {
    expect(freeLeft(AREA, 0, 20, [box(0, 172, 0, 20), STATUS], 50)).toBe(176)
    expect(freeLeft(AREA, 0, 20, [box(0, 173, 0, 20), STATUS], 50)).toBeNull()
  })
  it('is between two parts when only that is wide enough', () => {
    expect(freeLeft(AREA, 0, 20, [box(0, 60, 0, 20), box(130, 154, 0, 20), box(190, 300, 0, 20)], 50)).toBe(76)
  })
  it('leaves out what another line has, and what ends before the head begins', () => {
    expect(freeLeft(AREA, 22, 42, [STATUS, box(-20, -4, 22, 42)], 50)).toBe(250)
  })
  it('knows a box inside a longer one', () => {
    expect(freeLeft(AREA, 0, 20, [box(100, 290, 0, 20), box(200, 210, 0, 20)], 50)).toBe(46)
  })
})

describe('the line it stands on', () => {
  it('is one for boxes that share it, whatever their height', () => {
    expect(linesOf([box(0, 90, 2, 18), box(94, 118, -2, 22), box(0, 60, 24, 40)])).toEqual([10, 32])
  })
  it('is the first with room: a name that fills its first line leaves it the room under the status', () => {
    const name = [box(0, 210, 2, 18), box(0, 60, 24, 40)]
    expect(seatIn(AREA, linesOf(name), [...name, STATUS], SIZE)).toEqual({ left: 250, top: 22 })
  })
  it('has the gap of the head\'s own parts where a line has that much, also a later one, else the least', () => {
    const near = [box(0, 160, 2, 18), STATUS]
    expect(seatIn(AREA, [10], [box(0, 100, 2, 18), STATUS], SIZE)).toEqual({ left: 168, top: 0 })
    expect(seatIn(AREA, [10, 32], near, SIZE)).toEqual({ left: 250, top: 22 })
    expect(seatIn(AREA, [10], near, SIZE)).toEqual({ left: 176, top: 0 })
  })
  it('is none where no line has any', () => {
    expect(seatIn(AREA, [10], [box(0, 210, 2, 18), STATUS], SIZE)).toBeNull()
  })
})
