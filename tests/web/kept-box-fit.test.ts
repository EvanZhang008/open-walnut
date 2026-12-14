/**
 * A composer's text box drawn again at the height it was left at (web/src/components/chat/ChatInput.tsx)
 * is checked once the frame has laid it out (web/src/components/common/textarea-fit.ts keptBoxFit):
 * what fit it needs, if any. The check only grew the box: a kept height taller than its max now never
 * shrank, and a draft longer than the max (it always scrolls) asked for a fit on every visit.
 */
import { describe, expect, it } from 'vitest'
import { keptBoxFit } from '../../web/src/components/common/textarea-fit'

const kept = (height: number, overflowY: 'hidden' | 'auto', width = 400) => ({ height: `${height}px`, overflowY, width })
const now = (o: Partial<{ width: number; scrollHeight: number; clientHeight: number; max: number }> = {}) =>
  ({ width: 400, scrollHeight: 60, clientHeight: 60, max: 200, ...o })

describe('a composer box drawn again at its kept height', () => {
  it('stands at its width with its text whole', () => {
    expect(keptBoxFit(kept(60, 'hidden'), now())).toBeNull()
  })

  it('at another width, fits as a width change does: a full fit if wider, only taller if narrower', () => {
    expect(keptBoxFit(kept(60, 'hidden'), now({ width: 480 }))).toBe('fit')
    expect(keptBoxFit(kept(60, 'hidden'), now({ width: 320 }))).toBe('grow')
    expect(keptBoxFit(kept(60, 'hidden'), now({ width: 400.3 })), 'under half a pixel is the same width').toBeNull()
  })

  it('left at its max and scrolling, stands while that is still its max: no fit on every visit', () => {
    // A draft longer than the max: its text always overflows the box.
    expect(keptBoxFit(kept(200, 'auto'), now({ scrollHeight: 900, clientHeight: 200 }))).toBeNull()
  })

  it('left at its max, fits afresh once the max moved', () => {
    expect(keptBoxFit(kept(200, 'auto'), now({ scrollHeight: 900, clientHeight: 240, max: 240 })), 'more room: it grows to it').toBe('fit')
    expect(keptBoxFit(kept(200, 'auto'), now({ scrollHeight: 900, clientHeight: 160, max: 160 })), 'less room').toBe('fit')
  })

  it('taller than its max now, fits afresh, so it shrinks', () => {
    expect(keptBoxFit(kept(180, 'hidden'), now({ scrollHeight: 120, clientHeight: 120, max: 120 }))).toBe('fit')
  })

  it('cut short of its text, grows', () => {
    expect(keptBoxFit(kept(60, 'hidden'), now({ scrollHeight: 84, clientHeight: 60 }))).toBe('grow')
  })
})
