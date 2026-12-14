/**
 * placeAtPress (web/src/components/org/stay-press-place.ts) on a fake layout, invented garden card: a greyed
 * card's label whose usual place is out of his view is drawn wholly inside the view and the card, by what is
 * drawn, not by sums over its containing block. The two 390 px cases of 2026-12-14: the Undo key's margin drew
 * the label 4 px low past a view edge at a fractional pixel (Chromium, ratio 0.994), and an inline foot whose
 * box is not the containing block the label is placed from drew it past the card's right edge (WebKit, ratio 0).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

type Box = { left: number; top: number; width: number; height: number }
const rectOf = (b: Box) => ({ ...b, x: b.left, y: b.top, right: b.left + b.width, bottom: b.top + b.height, toJSON: () => b }) as unknown as DOMRect

// The box the list scrolls in, as Chromium reads it at 390 px: its bottom at 455.25, its clientHeight rounded to 271.
const RAIL: Box = { left: 0, top: 184, width: 390, height: 271.25 }
let rail: HTMLElement
// The boxes inside the card that clip the label where it stands (the held field's box), none once it is fixed to the window.
let inner: HTMLElement[] = []
let label: HTMLElement | null = null
vi.mock('../../web/src/utils/clip-ancestors', () => ({
  clippingAncestors: (el: HTMLElement) => (el === label && label.style.position === 'fixed' ? [] : [...(el === label ? inner : []), rail]).map((c) => ({ el: c, x: true, y: true })),
}))

const { notePress, placeAtPress } = await import('../../web/src/components/org/stay-press-place')

/** The card, its foot, the label with its Undo, and the key he pressed, each drawn where `layout` says. */
function draw(layout: { card: Box; key: Box; usual: Box; footBox: Box; footOrigin: { left: number; top: number }; margin: number; field?: Box }) {
  const { window, document } = parseHTML('<html><body><div id="rail"><li data-testid="org-thread" data-thread-id="th-pot"><div id="over"><span id="foot"><span id="slot"><button id="undo">Undo</button></span></span></div><button id="key">Snooze</button></li></div></body></html>')
  vi.stubGlobal('window', { innerWidth: 390, innerHeight: 844 })
  vi.stubGlobal('Element', window.Element)
  vi.stubGlobal('HTMLElement', window.HTMLElement)
  vi.stubGlobal('getComputedStyle', () => ({ borderBottomWidth: '0px', borderRightWidth: '0px' }))
  const $ = (id: string) => document.getElementById(id) as unknown as HTMLElement
  rail = $('rail')
  label = $('slot')
  inner = layout.field ? [$('over')] : []
  const card = document.querySelector('li') as unknown as HTMLElement
  const slot = $('slot')
  const foot = $('foot')
  const at = (el: HTMLElement, box: () => Box) => Object.defineProperty(el, 'getBoundingClientRect', { value: () => rectOf(box()) })
  at(rail, () => RAIL)
  Object.assign(rail, { clientTop: 0, clientLeft: 0, clientHeight: Math.round(RAIL.height), clientWidth: RAIL.width })
  at(card, () => layout.card)
  at($('key'), () => layout.key)
  at(foot, () => layout.footBox)
  if (layout.field) { const f = layout.field; at($('over'), () => f); Object.assign($('over'), { clientTop: 0, clientLeft: 0, clientHeight: f.height, clientWidth: f.width }) }
  Object.defineProperty(slot, 'getClientRects', { value: () => [rectOf(layout.usual)] })
  Object.defineProperty(slot, 'offsetParent', { get: () => foot })
  // The label: at its usual place until placed, then where its style puts it from the real containing block,
  // its border box below its margin, as a browser draws it.
  const drawn = (): Box => slot.style.position === 'fixed' ? { left: parseFloat(slot.style.left), top: parseFloat(slot.style.top), width: layout.usual.width, height: layout.usual.height }
    : slot.style.position !== 'absolute' ? layout.usual
    : { left: layout.footOrigin.left + parseFloat(slot.style.left), top: layout.footOrigin.top + parseFloat(slot.style.top) + layout.margin, width: layout.usual.width, height: layout.usual.height }
  at(slot, drawn)
  at($('undo'), () => { const s = drawn(); return { left: s.left + s.width - 60, top: s.top + 4, width: 55, height: s.height - 8 } })
  return { slot, key: $('key'), undo: $('undo') }
}

const inside = (b: DOMRect, v: { top: number; bottom: number; left: number; right: number }) => b.top >= v.top && b.bottom <= v.bottom && b.left >= v.left && b.right <= v.right

describe('placeAtPress: a label out of his view is drawn wholly in it, where his press was', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(() => vi.unstubAllGlobals())

  it('a key margin and a view edge at a fractional pixel never leave the Undo a fraction out (Chromium 390 px Acknowledge)', () => {
    const card: Box = { left: 16, top: 151.5, width: 358, height: 314 }
    const { slot, key, undo } = draw({ card, key: { left: 300, top: 420, width: 100, height: 44 }, usual: { left: 27, top: 407.5, width: 252, height: 52 }, footBox: { left: 27, top: 406.5, width: 336, height: 54 }, footOrigin: { left: 27, top: 406.5 }, margin: 4 })
    notePress(key)
    placeAtPress(slot)
    const view = { top: RAIL.top, bottom: RAIL.top + RAIL.height, left: 0, right: 390 }
    expect(inside(slot.getBoundingClientRect(), view), JSON.stringify(slot.getBoundingClientRect())).toBe(true)
    expect(inside(undo.getBoundingClientRect(), view)).toBe(true)
    expect(inside(slot.getBoundingClientRect(), { top: card.top, bottom: card.top + card.height, left: card.left, right: card.left + card.width })).toBe(true)
  })

  it('a containing block that is not its foot box never draws it past the card (WebKit 390 px Snooze)', () => {
    const card: Box = { left: 16, top: -153, width: 352, height: 503 }
    // The foot reads as the label's left and bottom, yet WebKit places the label from the foot's end.
    const { slot, key, undo } = draw({ card, key: { left: 260, top: 341, width: 80, height: 44 }, usual: { left: 120.86, top: 182, width: 222.14, height: 44 }, footBox: { left: 120.86, top: 226, width: 0, height: 0 }, footOrigin: { left: 343, top: 226 }, margin: 0 })
    notePress(key)
    placeAtPress(slot)
    const view = { top: RAIL.top, bottom: RAIL.top + RAIL.height, left: 0, right: 390 }
    expect(inside(undo.getBoundingClientRect(), view), JSON.stringify(undo.getBoundingClientRect())).toBe(true)
    expect(inside(slot.getBoundingClientRect(), { top: view.top, bottom: view.bottom, left: card.left, right: card.left + card.width })).toBe(true)
    // Where his press was, at the card's foot (his key reached past the card's edge): drawn there, on its card.
    expect(slot.getBoundingClientRect().bottom).toBeCloseTo(card.top + card.height, 1)
  })

  it('a box inside the card too low to hold it whole lets it out, drawn fixed where his press was and cut by nothing (WebKit 390 px Snooze, the held field)', () => {
    const card: Box = { left: 16, top: -153, width: 352, height: 503 }
    // The held field's box: 46 px tall, its top 3 px above the list's view; the label is 44 px.
    const field: Box = { left: 40, top: 181, width: 304, height: 46 }
    const { slot, key, undo } = draw({ card, field, key: { left: 260, top: 341, width: 80, height: 44 }, usual: { left: 120.86, top: 182, width: 222.14, height: 44 }, footBox: { left: 120.86, top: 226, width: 0, height: 0 }, footOrigin: { left: 343, top: 226 }, margin: 0 })
    notePress(key)
    placeAtPress(slot)
    const view = { top: RAIL.top, bottom: RAIL.top + RAIL.height, left: 0, right: 390 }
    expect(slot.style.position).toBe('fixed')
    expect(inside(undo.getBoundingClientRect(), view), JSON.stringify(undo.getBoundingClientRect())).toBe(true)
    expect(inside(slot.getBoundingClientRect(), { top: view.top, bottom: view.bottom, left: card.left, right: card.left + card.width })).toBe(true)
    expect(slot.getBoundingClientRect().bottom, 'where his press was, on its card').toBeCloseTo(card.top + card.height, 1)
  })

  it('a label in his view is left where its layout drew it', () => {
    const { slot, key } = draw({ card: { left: 16, top: 190, width: 358, height: 200 }, key: { left: 300, top: 300, width: 60, height: 44 }, usual: { left: 27, top: 300, width: 200, height: 44 }, footBox: { left: 27, top: 300, width: 336, height: 44 }, footOrigin: { left: 27, top: 300 }, margin: 0 })
    notePress(key)
    placeAtPress(slot)
    expect(slot.getAttribute('style'), 'no style set on it').toBeNull()
    expect(slot.dataset.atPress).toBeUndefined()
  })
})
