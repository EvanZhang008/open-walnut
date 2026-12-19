/**
 * A greyed card's stay label never stands over the reply field the card keeps usable in its stay
 * (web/src/components/org/stay-label-clear.ts clearPlace; 2026-12-18 review r2, finding 1). The numbers are
 * the ones drawn at 390 px on the every-press list (thread-list-every-press-stays.spec.ts): a boxed card's
 * field, 63 px wide with its mic and Send stacked, shares its line with the hidden Acknowledge and Snooze, and
 * "Followed up" with Clear all (178 by 42 px) was drawn at the row's start, over that field. Pure.
 */
import { describe, expect, it } from 'vitest'
import { clearPlace } from '../../web/src/components/org/stay-label-clear'

const box = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h })
// The card's room inside its padding, the row's field (its composer's box), the label where its row's rule put it.
const ROOM = box(27, 37, 336, 336)
const FIELD = box(27, 224, 63, 150)
const LABEL = box(27, 282, 178, 42)
const crosses = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

describe('the stay label stands clear of the live field', () => {
  it('at 390 px: beside the field, over the hidden keys, on its own line height', () => {
    const at = clearPlace(LABEL, [FIELD], ROOM)!
    expect(at).toEqual({ top: 282, left: 98 })
    const drawn = box(at.left, at.top, 178, 42)
    expect(crosses(drawn, FIELD)).toBe(false)
    expect(drawn.right <= ROOM.right && drawn.bottom <= ROOM.bottom).toBe(true)
  })

  it('a label that crosses no field stays where its row put it (1440 px: under the field\'s box)', () => {
    const field = box(1079, 439, 96, 40)
    const label = box(1079, 480, 178, 42)
    expect(clearPlace(label, [field], box(1079, 296, 334, 257))).toEqual({ top: 480, left: 1079 })
  })

  it('no room beside it: below the field, then above it, inside the card', () => {
    const wide = box(27, 224, 300, 60)
    expect(clearPlace(box(27, 240, 178, 42), [wide], ROOM)).toEqual({ top: 292, left: 27 })
    const low = box(27, 300, 300, 70)
    expect(clearPlace(box(27, 320, 178, 42), [low], ROOM)).toEqual({ top: 250, left: 27 })
  })

  it('never onto another live field (a box\'s own field beside the card\'s)', () => {
    const other = box(98, 270, 100, 60)
    const at = clearPlace(LABEL, [FIELD, other], ROOM)!
    const drawn = box(at.left, at.top, 178, 42)
    expect([FIELD, other].some((f) => crosses(drawn, f))).toBe(false)
  })

  it('no place clear of the fields inside the card: none (left where it was)', () => {
    expect(clearPlace(LABEL, [box(27, 37, 336, 336)], ROOM)).toBeNull()
  })
})
