/**
 * The close motion's scroll writes (web/src/components/org/leave-scroll.ts). 2026-12-06 review: a second
 * close's write took the gap and dragged the first close's fading copy 479 px (only its own copy was
 * moved back), and every kept close left the reader up to 0.94 px off, adding up close after close.
 * On a DOM (linkedom, no layout): the box is a scroll that clamps to its range, as an engine's does.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

let mod: typeof import('../../web/src/components/org/leave-scroll')

/** A box that scrolls (`overflow-y: auto`), its scroll clamped to [0, max] as an engine clamps it. */
function scroller(doc: Document, max: number, at: number): HTMLElement {
  const b = doc.createElement('div')
  b.className = 'box'
  let top = at
  Object.defineProperty(b, 'scrollTop', { get: () => top, set: (v: number) => { top = Math.max(0, Math.min(max, v)) } })
  return b
}

function copyIn(doc: Document, parent: HTMLElement, top: number, placed = true): HTMLElement {
  const c = doc.createElement('li')
  c.style.top = `${top}px`
  if (placed) c.setAttribute(mod.PLACED_ATTR, '')
  parent.appendChild(c)
  return c
}

let doc: Document
beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  doc = dom.document as unknown as Document
  g.getComputedStyle = (el: Element) => ({ overflowY: el.classList.contains('box') ? 'auto' : 'visible' })
  mod = await import('../../web/src/components/org/leave-scroll')
})

describe('the close motion writes the scroll in one place', () => {
  it('every copy placed in the box keeps where it is drawn, by what the scroll moved; a copy in another box or in the flow is not touched', () => {
    const b = scroller(doc, 2000, 800)
    const list = doc.createElement('ul')
    b.appendChild(list)
    doc.body.appendChild(b)
    const first = copyIn(doc, list, 1200)
    const second = copyIn(doc, list, 1500)
    const inFlow = copyIn(doc, list, 40, false)
    const inner = scroller(doc, 300, 0)
    list.appendChild(inner)
    const elsewhere = copyIn(doc, inner, 70)
    mod.writeScroll(b, 321)
    expect(b.scrollTop).toBe(321)
    expect(first.style.top, 'the first close\'s copy, fading as the second close writes').toBe(`${1200 - 479}px`)
    expect(second.style.top).toBe(`${1500 - 479}px`)
    expect(inFlow.style.top, 'in the flow: it moves with its rows').toBe('40px')
    expect(elsewhere.style.top, 'in another box').toBe('70px')
  })

  it('moves them by what the scroll really moved, from where it stood when they were placed (a clamp, a write that cannot go)', () => {
    const b = scroller(doc, 500, 120)
    doc.body.appendChild(b)
    const c = copyIn(doc, b, 900)
    mod.writeScroll(b, -50)
    expect(b.scrollTop).toBe(0)
    expect(c.style.top).toBe(`${900 - 120}px`)
    // The scroll moved by the engine before the write (as the copy left the flow), the write puts it back.
    const d = scroller(doc, 500, 200)
    doc.body.appendChild(d)
    const e = copyIn(doc, d, 600)
    d.scrollTop = 180
    mod.writeScroll(d, 200, 200)
    expect(e.style.top, 'back where the scroll stood: the copy has not moved').toBe('600px')
  })

  it('a kept close\'s part of a pixel goes back by the scroll in whole pixels: each ends within half a pixel, ten in a row add nothing', () => {
    const b = scroller(doc, 5000, 3000)
    doc.body.appendChild(b)
    const c = copyIn(doc, b, 2000)
    let parts = 0
    for (let i = 0; i < 10; i++) {
      mod.takeFraction(b, 0.9375)
      parts += 0.9375
      // The rows below came up by `parts`, the scroll took back 3000 - scrollTop of it.
      const off = parts - (3000 - b.scrollTop)
      expect(Math.abs(off), `close ${i + 1}: the reader within half a pixel`).toBeLessThanOrEqual(0.5)
    }
    expect(3000 - b.scrollTop, 'ten closes: nine pixels taken back').toBe(9)
    expect(c.style.top, 'a copy still placed keeps its place').toBe(`${2000 - 9}px`)
    // His own scroll starts it afresh.
    mod.takeFraction(b, 0.4)
    const st = b.scrollTop
    mod.forgetDrift(b)
    mod.takeFraction(b, 0.4)
    expect(b.scrollTop, 'after forgetDrift, 0.4 alone is under half a pixel').toBe(st)
  })

  it('never past the top of the range', () => {
    const b = scroller(doc, 5000, 0)
    doc.body.appendChild(b)
    mod.forgetDrift(b)
    mod.takeFraction(b, 0.9)
    expect(b.scrollTop).toBe(0)
  })
})
