/**
 * A full-screen sheet's edges look at the sheet again when its inline style changes, but not for the
 * heights its chat measures into that style (--sp-*, useHeightVar): those place nothing of the
 * sheet, and the look read its computed style in the middle of the frame that wrote them.
 */
import { describe, expect, it } from 'vitest'
import { sheetStyleOf } from '../../web/src/components/sessions/SheetWidthEdges'

/** The style text as the engines write it: `name: value;` with a space after each. */
const of = (cssText: string) => sheetStyleOf({ style: { cssText } } as unknown as HTMLElement)

describe("what of a sheet's inline style its edges follow", () => {
  it('a height its chat measured changes nothing of it, wherever it stands', () => {
    const was = of('--fullscreen-left: 220px; width: 100px;')
    expect(of('--sp-header-h: 76px; --fullscreen-left: 220px; --sp-composer-h: 120px; width: 100px;')).toBe(was)
    expect(of('--sp-header-h: 76px;')).toBe(of(''))
  })

  it('a move of the sheet does, a measured height beside it or not', () => {
    expect(of('--sp-header-h: 76px; --fullscreen-left: 260px;')).not.toBe(of('--sp-header-h: 76px; --fullscreen-left: 220px;'))
    expect(of('--sp-header-h: 76px; --sheet-drag-side: max(var(--fullscreen-gutter), 40px);')).toContain('--sheet-drag-side')
  })
})
