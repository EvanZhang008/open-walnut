/**
 * A cut text's toggle never comes and goes with a box that is not drawn (web/src/hooks/useCutOff.ts
 * cutOf). 2026-12-15, measured at 1280 x 800 on a decision of a task below at the top of a chat:
 * the short level (lean) hides the card's why, so the cut read "nothing hidden" and Show more left
 * the card; without that row the card fit a taller level (full), which drew the why, cut, and
 * brought Show more back; that did not fit, so lean again. The top flipped between the two levels
 * every few frames (tests/e2e/browser/threads-pop-up.spec.ts, the short-window test, measured its
 * question in one level and its choices in the other).
 */
import { describe, expect, it } from 'vitest'
import { cutOf, type CutBox } from '../../web/src/hooks/useCutOff'

/** A box with its heights, drawn or not (display: none has no rects). */
function box(scrollHeight: number, clientHeight: number, drawn = true): CutBox & { drawn: boolean } {
  const b = {
    scrollHeight, clientHeight, drawn,
    getClientRects: () => (b.drawn ? [{}] : []) as unknown as DOMRectList,
  }
  return b
}

describe('cutOf: whether a text cut to its lines hides some of itself', () => {
  it('a drawn box is cut when its words run past its height by more than the slack', () => {
    const last = new WeakMap<CutBox, boolean>()
    expect(cutOf([box(40, 40)], 1, last)).toBe(false)
    expect(cutOf([box(41, 40)], 1, last)).toBe(false)
    expect(cutOf([box(42, 40)], 1, last)).toBe(true)
    expect(cutOf([box(20, 20), box(90, 40)], 1, last)).toBe(true)
  })

  it('a box hidden after it was measured cut stays cut, so its toggle stays and nothing re-fits', () => {
    const last = new WeakMap<CutBox, boolean>()
    const why = box(124, 40)
    const question = box(20, 20)
    expect(cutOf([question, why], 1, last)).toBe(true)
    // The short level hides the why: no rects, and its heights read 0.
    why.drawn = false
    why.scrollHeight = 0
    why.clientHeight = 0
    expect(cutOf([question, why], 1, last)).toBe(true)
    // Drawn again whole (a taller level with room for it): measured again.
    why.drawn = true
    why.scrollHeight = 40
    why.clientHeight = 40
    expect(cutOf([question, why], 1, last)).toBe(false)
    why.drawn = false
    expect(cutOf([question, why], 1, last)).toBe(false)
  })

  it('a box never drawn counts as whole', () => {
    expect(cutOf([box(0, 0, false)], 1, new WeakMap())).toBe(false)
  })

  it('a box that measures cut is cut whatever came before, even with no rects', () => {
    const last = new WeakMap<CutBox, boolean>()
    const b = box(40, 40)
    expect(cutOf([b], 1, last)).toBe(false)
    // A DOM that reports no rects for a box it still sizes (a test DOM, a layout in flux).
    b.drawn = false
    b.scrollHeight = 90
    expect(cutOf([b], 1, last)).toBe(true)
  })

  it('a DOM with no layout (no getClientRects) is read by its heights and never throws', () => {
    const bare = (scrollHeight: number, clientHeight: number) => ({ scrollHeight, clientHeight }) as unknown as CutBox
    const last = new WeakMap<CutBox, boolean>()
    expect(cutOf([bare(90, 40)], 1, last)).toBe(true)
    expect(cutOf([bare(40, 40)], 1, last)).toBe(false)
    expect(cutOf([bare(0, 0)], 1, last)).toBe(false)
  })
})
