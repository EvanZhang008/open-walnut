/** A notice that comes or goes above a list scrolls the list by its height, so nothing he reads moves (web/src/hooks/useHeldInWindow.ts). */
import { describe, expect, it } from 'vitest'
import { heldShift, holdPays, payWindowShift } from '../../web/src/hooks/useHeldInWindow'

const at = (top: number, height: number, width = 900) => ({ top, height, width })

describe('how far a list scrolls for its new place', () => {
  it('by what a notice above it took, and back when it goes', () => {
    expect(heldShift(at(80, 700), at(130, 650))).toBe(50)
    expect(heldShift(at(130, 650), at(80, 700))).toBe(-50)
  })
  it('not at all when its end moved, the pane was sized or moved whole, or it is not drawn', () => {
    expect(heldShift(at(80, 700), at(80, 600))).toBe(0)
    expect(heldShift(at(80, 700), at(180, 700))).toBe(0)
    expect(heldShift(at(80, 700), at(180, 650))).toBe(0)
    expect(heldShift(at(80, 700), at(130, 650, 600))).toBe(0)
    expect(heldShift(at(0, 0, 0), at(130, 650))).toBe(0)
    expect(heldShift(at(130, 650), at(0, 0))).toBe(0)
  })
})

describe('the hold of a box asked to pay before its observer runs', () => {
  it('does nothing for a box nothing holds, runs the hold\'s own step while it holds, and nothing again once it ends', () => {
    const box = {} as Element
    let paid = 0
    payWindowShift(box)
    const end = holdPays(box, () => { paid++ })
    payWindowShift(box)
    expect(paid).toBe(1)
    end()
    payWindowShift(box)
    expect(paid).toBe(1)
  })
  it('is not ended by an older hold of the same box', () => {
    const box = {} as Element
    let paid = ''
    const old = holdPays(box, () => { paid += 'old' })
    holdPays(box, () => { paid += 'new' })
    old()
    payWindowShift(box)
    expect(paid).toBe('new')
  })
})
