/** What a clock takes away waits while he reads in it (web/src/components/org/reads-here.ts). */
import { describe, expect, it } from 'vitest'
import { middleIn } from '../../web/src/components/org/reads-here'

describe('whether he reads in what a clock would take away', () => {
  const list = { top: 100, height: 800 }
  const part = (top: number, height: number) => ({ top: 100 + top, bottom: 100 + top + height })
  it('the line at the middle of the list runs through it, not above it and not below it', () => {
    expect(middleIn(part(300, 200), list)).toBe(true)
    expect(middleIn(part(0, 400), list), 'it ends right above the line').toBe(false)
    expect(middleIn(part(401, 200), list), 'it begins right under the line').toBe(false)
  })
  it('one that is not drawn holds nothing', () => { expect(middleIn(part(400, 0), list)).toBe(false) })
})
