/**
 * A greyed card's stay label never stands over the reply field the card keeps usable in its stay
 * (web/src/components/org/stay-label-clear.ts clearPlace; 2026-12-18 review r2, finding 1). The numbers are
 * the ones drawn at 390 px on the every-press list (thread-list-every-press-stays.spec.ts): a boxed card's
 * field, 63 px wide with its mic and Send stacked, shares its line with the hidden Acknowledge and Snooze, and
 * "Followed up" with Clear all (178 by 42 px) was drawn at the row's start, over that field. Pure.
 */
import { describe, expect, it } from 'vitest'
import { clearPlace, seenPart } from '../../web/src/components/org/stay-label-clear'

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

  it('a label wider than the card\'s room still leaves the field: at the room\'s left edge, above it', () => {
    const room = box(962, 100, 291, 330)
    expect(clearPlace(box(962, 375, 297, 42), [box(962, 375, 291, 34)], room)).toEqual({ top: 325, left: 962 })
  })

  it('no place clear of the fields inside the card: none (left where it was)', () => {
    expect(clearPlace(LABEL, [box(27, 37, 336, 336)], ROOM)).toBeNull()
  })
})

// A card taller than its list on the rail at 1440 px (thread-card-ack-all.spec.ts): its actions row stuck at
// the list's bottom edge (850 to 900), the list showing 142 to 900, the label at the row's start. A box's own
// field scrolled under that row is painted over by it: he sees none of it, or only the part above the row.
describe('a field he cannot see moves no label (seenPart)', () => {
  const VIEW = box(1068, 142, 356, 758)
  const ROW = box(1069, 850, 354, 50)
  const AT_ROW = box(1079, 858, 192, 34)
  const CARD = box(1069, 182, 354, 2888)

  it('a field wholly under the stuck row is not seen: the label stays in its row, in view', () => {
    const under = box(1079, 852, 330, 44)
    expect(seenPart(under, VIEW, ROW)).toBeNull()
    const fields = [under].map((f) => seenPart(f, VIEW, ROW)).filter((b) => !!b)
    expect(clearPlace(AT_ROW, fields, CARD)).toEqual({ top: 858, left: 1079 })
  })

  it('a field partly under it counts only above the row, so the label in the row crosses none of it', () => {
    const half = box(1079, 820, 330, 60)
    expect(seenPart(half, VIEW, ROW)).toEqual(box(1079, 820, 330, 30))
    expect(clearPlace(AT_ROW, [seenPart(half, VIEW, ROW)!], CARD)).toEqual({ top: 858, left: 1079 })
  })

  it('a field scrolled out of the list is not seen; one in view and uncovered is seen whole', () => {
    expect(seenPart(box(1079, 960, 330, 44), VIEW, ROW)).toBeNull()
    expect(seenPart(box(1079, 60, 330, 44), VIEW, null)).toBeNull()
    expect(seenPart(box(1079, 400, 330, 44), VIEW, ROW)).toEqual(box(1079, 400, 330, 44))
  })

  it('without the cut, the same field would push the label under the list (the red this guards)', () => {
    const at = clearPlace(AT_ROW, [box(1079, 852, 330, 44)], CARD)!
    expect(at.top).toBeGreaterThan(VIEW.bottom - 34)
  })
})
