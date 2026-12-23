/** A notice that comes or goes above a list scrolls the list by its height, so nothing he reads moves (web/src/hooks/useHeldInWindow.ts). */
import { describe, expect, it } from 'vitest'
import { heldShift } from '../../web/src/hooks/useHeldInWindow'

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
