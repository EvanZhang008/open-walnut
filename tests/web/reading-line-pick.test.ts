/**
 * The reading place specs' top line (tests/e2e/browser/reading-line.ts `readingLine`) is a line that
 * scrolls with the text: a sticky box over the top of the box (a code block's header) is passed over,
 * and the first line below it is noted, as the line anchor reads it
 * (web/src/components/sessions/line-anchor.ts skips sticky and fixed boxes).
 *
 * 2026-12-20, WebKit, the heavy Home: the walk noted the "p" of a code block header's "Wrap" label, a
 * sticky box that stands where the history's padding puts it; after full screen's enter that padding
 * was still the column's for a while, and the walk read 43 px of it as the reader's line moving,
 * while the line anchor's own line stood within 0.3 px.
 *
 * The box is laid out by hand: the hit test (caretRangeFromPoint) and each character's rectangle.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { readingLine, type Place } from '../e2e/browser/reading-line'

type Rect = { top: number; bottom: number; height: number; left: number; right: number; width: number }
const rect = (top: number, height: number): Rect => ({ top, bottom: top + height, height, left: 0, right: 400, width: 400 })

/** A fresh page each test: a document, and each element's position as its inline style says. */
beforeEach(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, {
    window: dom.window, document: dom.document, Node: dom.window.Node, NodeFilter: { SHOW_ELEMENT: 0x1, SHOW_TEXT: 0x4 },
    getComputedStyle: (el: HTMLElement) => ({ position: /position:\s*([\w-]+)/.exec(el.getAttribute('style') ?? '')?.[1] ?? 'static' }),
  })
})

/** A chat box 800 px high, 3000 px of content, its top 200 px down: a header label at 4 to 18 px of
 *  the box's top, a paragraph's line at 24 to 40. `headerPosition` is the header's own position. */
function lay(headerPosition: string): HTMLElement {
  const h = document.createElement('div')
  h.className = 'session-history'
  h.innerHTML = `<div data-message-id="m1"><div class="md-code"><div class="md-code-head" style="position: ${headerPosition}"><span class="md-code-btn-label">Wrap</span></div><p>the line that scrolls with the text</p></div></div>`
  document.body.appendChild(h)
  h.getBoundingClientRect = () => rect(0, 800) as DOMRect
  for (const [name, value] of [['scrollHeight', 3000], ['clientHeight', 800], ['scrollTop', 200]] as const) Object.defineProperty(h, name, { configurable: true, get: () => value })
  const label = h.querySelector('.md-code-btn-label')!.firstChild as Text
  const line = h.querySelector('p')!.firstChild as Text
  // Each range drawn where its character is; the hit test finds the label down to 20 px, the line to 40.
  const range = () => {
    const r = { startContainer: null as Node | null, startOffset: 0, setStart(n: Node, o: number) { r.startContainer = n; r.startOffset = o }, setEnd() {},
      getClientRects: () => (r.startContainer === label ? [rect(4, 14)] : r.startContainer === line ? [rect(24, 16)] : []) }
    return r
  }
  Object.assign(document, {
    createRange: range,
    caretRangeFromPoint: (_x: number, y: number) => {
      const node = y < 20 ? label : y < 40 ? line : null
      if (!node) return null
      const r = range()
      r.setStart(node, 0)
      return r
    },
  })
  return h
}

describe('the reading place specs\' top line', () => {
  it('passes over a sticky header at the top of the box: the line below it, which scrolls with the text', () => {
    const noted = readingLine(lay('sticky'), [true, 2]) as Place
    expect(noted).toEqual({ end: false, dy: 24, text: 'the line that scrolls wi' })
  })

  it('passes over a fixed box the same way', () => {
    const noted = readingLine(lay('fixed'), [true, 2]) as Place
    expect(noted).toEqual({ end: false, dy: 24, text: 'the line that scrolls wi' })
  })

  it('takes the header\'s own line when the header scrolls with the text (a short block\'s, `relative`)', () => {
    const noted = readingLine(lay('relative'), [true, 2]) as Place
    expect(noted).toEqual({ end: false, dy: 4, text: 'Wrap' })
  })

  it('measures the noted line again where it is drawn', () => {
    const h = lay('sticky')
    readingLine(h, [true, 2])
    expect(readingLine(h, [false, 2])).toEqual({ dy: 24, text: 'the line that scrolls wi', scrollTop: 200, scrollHeight: 3000, clientHeight: 800 })
  })
})
