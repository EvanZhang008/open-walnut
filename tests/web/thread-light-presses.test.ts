/**
 * The two seats at the foot of the lighter card (web/src/components/org/thread-light-presses.ts, drawn by thread-light-foot.tsx;
 * threads_light_card): each Undo says how many its own press read, and none of them goes while its answers stand greyed. Pure.
 */
import { describe, expect, it } from 'vitest'
import { footSeats, namesOut, stillOut, undoable, type FootPress } from '../../web/src/components/org/thread-light-presses'

const press = (n: number, ...names: string[]): FootPress => ({ n, names })
const TWO = press(2, 'a', 'c'), NEXT = press(2, 'b', 'd'), any = () => true

describe('what stands in the two seats', () => {
  it('after "Acknowledge 2" its Undo; one long answer opened since has its own key, and the Undo is as it was', () => {
    expect(footSeats({ left: 0, kept: 2, out: [TWO], canUndo: any })).toEqual({ asks: false, seat: TWO, beside: undefined })
    expect(footSeats({ left: 1, kept: 1, out: [TWO], canUndo: any })).toEqual({ asks: false, seat: TWO, beside: undefined })
    expect(footSeats({ left: 1, kept: 0, out: [TWO], canUndo: any })).toEqual({ asks: false, seat: TWO, beside: undefined })
  })
  it('both opened: Acknowledge has the seat, and the Undo of the first press stands beside it', () => {
    expect(footSeats({ left: 2, kept: 0, out: [TWO], canUndo: any })).toEqual({ asks: true, seat: undefined, beside: TWO })
  })
  it('pressed again: the newest Undo is where he pressed, the older one beside it', () => {
    expect(footSeats({ left: 0, kept: 0, out: [TWO, NEXT], canUndo: any })).toEqual({ asks: false, seat: NEXT, beside: TWO })
  })
  it('one answer whole beside long ones is this key\'s where no Undo stands; a press that read one has its Undo in that answer\'s row', () => {
    expect(footSeats({ left: 1, kept: 1, out: [], canUndo: any }).asks).toBe(true)
    expect(footSeats({ left: 1, kept: 0, out: [], canUndo: any }).asks).toBe(false)
    expect(footSeats({ left: 0, kept: 1, out: [press(1, 'a')], canUndo: any })).toEqual({ asks: false, seat: undefined, beside: undefined })
    expect(footSeats({ left: 0, kept: 0, out: [TWO], canUndo: () => false }).seat, 'one no press can take back any more').toBeUndefined()
  })
})

describe('which presses still stand', () => {
  it('one not greyed yet waits for it; once its answers are his again it is gone, taken back or refused', () => {
    const no = () => false, made = stillOut([TWO], no, no)
    expect(made).toEqual([TWO])
    const grey = stillOut(made, (x) => x === 'c', no)
    expect(grey).toHaveLength(1)
    expect(stillOut(grey, (x) => x === 'a', no), 'one of them back by its own Undo: the others can be taken back yet').toHaveLength(1)
    expect(stillOut(grey, no, no)).toEqual([])
    expect([...namesOut([TWO, press(1, 'z'), NEXT])]).toEqual(['a', 'c', 'b', 'd'])
  })
  it('one on its way to the server has its Undo already, so the older one never takes its place; one the server no longer keeps has none', () => {
    const [out] = stillOut([TWO], () => true, () => false), [taken] = stillOut([TWO], () => true, () => true)
    expect([undoable(TWO, false, false), undoable(out!, false, false), undoable(taken!, true, false)]).toEqual([false, true, true])
    expect([undoable(taken!, false, false), undoable(taken!, false, true)]).toEqual([false, true])
  })
})
