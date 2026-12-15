/**
 * The old cards' stay label drawn at his press (web/src/components/org/stay-press-place.ts, stay-label.tsx
 * StayLabel), on a fake layout read through the real clip rule (web/src/utils/clip-ancestors.ts viewOf),
 * invented garden card. A label whose usual place is out of his view is drawn absolutely in the root of the
 * card it greys, wholly inside the view and the card, placed by what is drawn. The two 390 px cases of
 * 2026-12-14: the Undo key's margin drew the label 4 px low past a view edge at a fractional pixel
 * (Chromium), and the held field's box inside the card cut it (WebKit): in the card's root no box of the
 * card clips it. The press store keeps a card's press only while its stay lasts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

type Box = { left: number; top: number; width: number; height: number }
const rectOf = (b: Box) => ({ ...b, x: b.left, y: b.top, right: b.left + b.width, bottom: b.top + b.height, toJSON: () => b }) as unknown as DOMRect

const { outOfView, placeAtPress, stayPresses } = await import('../../web/src/components/org/stay-press-place')

// The box the list scrolls in, as Chromium reads it at 390 px: its bottom at 455.25, its clientHeight rounded to 271.
const RAIL: Box = { left: 0, top: 184, width: 390, height: 271.25 }
const VIEW = { top: RAIL.top, bottom: RAIL.top + RAIL.height, left: 0, right: 390 }
const inside = (b: DOMRect, v: { top: number; bottom: number; left: number; right: number }) => b.top >= v.top && b.bottom <= v.bottom && b.left >= v.left && b.right <= v.right

/** The rail, the card (its root positioned), the held field's box (overflow clip), the label with its Undo, and his key. */
function draw(layout: { card: Box; key: Box; usual: Box; margin: number; field: Box; late?: number }) {
  const { window, document } = parseHTML('<html><body><div id="rail"><li id="card" data-testid="org-thread" data-thread-id="th-pot"><div id="over"><span id="usual"></span></div><span id="slot"><button id="undo">Undo</button></span><button id="key">Snooze</button></li></div></body></html>')
  const $ = (id: string) => document.getElementById(id) as unknown as HTMLElement
  const [rail, card, over, slot, key, undo] = ['rail', 'card', 'over', 'slot', 'key', 'undo'].map($) as HTMLElement[]
  const base = { position: 'static', overflowX: 'visible', overflowY: 'visible', transform: 'none', perspective: 'none', filter: 'none', contain: 'none', willChange: 'auto', borderBottomWidth: '0px', borderRightWidth: '0px', paddingLeft: '10px', paddingRight: '10px' }
  const styleOf = (el: HTMLElement) => ({ ...base, ...(el === rail ? { overflowX: 'hidden', overflowY: 'auto' } : el === over ? { overflowX: 'clip', overflowY: 'clip' } : el === card ? { position: 'relative' } : el === slot ? { position: slot.style.position || 'static' } : {}) })
  ;(window as unknown as { getComputedStyle: unknown }).getComputedStyle = styleOf
  vi.stubGlobal('window', { innerWidth: 390, innerHeight: 844, getComputedStyle: styleOf })
  vi.stubGlobal('getComputedStyle', styleOf)
  vi.stubGlobal('Element', window.Element)
  const at = (el: HTMLElement, box: () => Box) => Object.defineProperty(el, 'getBoundingClientRect', { value: () => rectOf(box()) })
  at(rail, () => RAIL)
  Object.assign(rail, { clientTop: 0, clientLeft: 0, clientHeight: Math.round(RAIL.height), clientWidth: RAIL.width })
  at(card, () => layout.card)
  Object.assign(card, { clientTop: 1, clientLeft: 1, clientHeight: layout.card.height - 2, clientWidth: layout.card.width - 2 })
  at(over, () => layout.field)
  Object.assign(over, { clientTop: 0, clientLeft: 0, clientHeight: layout.field.height, clientWidth: layout.field.width })
  at(key, () => layout.key)
  // The label: at its usual place until drawn at his press, then from the card's padding box where its style puts it, below its key's margin.
  // `late`: once moved from where its style first put it, the layout draws it this much lower than asked (a
  // re-wrap, a font landing). `snapped`: the paint after it draws it one pixel lower than what was read (a snap
  // to a device pixel; the view's edge, read through its clientHeight, is a whole pixel).
  let snapped = false
  const drawn = (): Box => {
    if (slot.style.position !== 'absolute') return layout.usual
    const top = layout.card.top + 1 + parseFloat(slot.style.top) + layout.margin + (layout.late && parseFloat(slot.style.top) ? layout.late : 0)
    return { left: layout.card.left + 1 + parseFloat(slot.style.left), top: snapped ? top + 1 : top, width: layout.usual.width, height: layout.usual.height }
  }
  at(slot, drawn)
  Object.defineProperty(slot, 'getClientRects', { value: () => [rectOf(drawn())] })
  at(undo, () => { const s = drawn(); return { left: s.left + s.width - 60, top: s.top + 4, width: 55, height: s.height - 8 } })
  const toPress = () => Object.assign(slot.style, { position: 'absolute', top: '0px', left: '0px' })
  return { card, slot, key, undo, over, toPress, snap: () => { snapped = true } }
}

describe('placeAtPress: a label out of his view is drawn wholly in it, in its card, where his press was', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(() => vi.unstubAllGlobals())

  it('a key margin and a view edge at a fractional pixel never leave the Undo a fraction out (Chromium 390 px Acknowledge)', () => {
    const card: Box = { left: 16, top: 151.5, width: 358, height: 314 }
    const d = draw({ card, key: { left: 300, top: 420, width: 100, height: 44 }, usual: { left: 27, top: 407.5, width: 252, height: 52 }, margin: 4, field: { left: 0, top: 0, width: 0, height: 0 } })
    const presses = stayPresses()
    presses.note(d.key)
    expect(outOfView(d.slot), 'its usual place ends past the view').toBe(true)
    d.toPress()
    placeAtPress(d.slot, d.card, presses.placeOf('th-pot')!)
    expect(inside(d.slot.getBoundingClientRect(), VIEW), JSON.stringify(d.slot.getBoundingClientRect())).toBe(true)
    expect(inside(d.undo.getBoundingClientRect(), VIEW)).toBe(true)
    expect(inside(d.slot.getBoundingClientRect(), { top: card.top, bottom: card.top + card.height, left: card.left, right: card.left + card.width })).toBe(true)
    expect(outOfView(d.slot)).toBe(false)
  })

  it('the held field\'s box inside the card never cuts it: in the card\'s root, at his press, on its card (WebKit 390 px Snooze)', () => {
    const card: Box = { left: 16, top: -153, width: 352, height: 503 }
    // The held field's box: 46 px tall, its top 3 px above the list's view; the label is 44 px and stood in it.
    const d = draw({ card, key: { left: 260, top: 341, width: 80, height: 44 }, usual: { left: 120.86, top: 182, width: 222.14, height: 44 }, margin: 0, field: { left: 40, top: 181, width: 304, height: 46 } })
    const presses = stayPresses()
    presses.note(d.key)
    expect(outOfView(d.slot)).toBe(true)
    d.toPress()
    placeAtPress(d.slot, d.card, presses.placeOf('th-pot')!)
    expect(inside(d.undo.getBoundingClientRect(), VIEW), JSON.stringify(d.undo.getBoundingClientRect())).toBe(true)
    expect(inside(d.slot.getBoundingClientRect(), { top: VIEW.top, bottom: VIEW.bottom, left: card.left, right: card.left + card.width })).toBe(true)
    expect(d.slot.getBoundingClientRect().bottom, 'where his press was, at the card\'s foot').toBeCloseTo(card.top + card.height, 1)
    expect(d.slot.style.position, 'never fixed to the window').toBe('absolute')
  })

  it('drawn lower than asked once moved: read back and moved again, so it lands inside (one pass would leave it 6 px out)', () => {
    const card: Box = { left: 16, top: 151.5, width: 358, height: 314 }
    const d = draw({ card, key: { left: 300, top: 420, width: 100, height: 44 }, usual: { left: 27, top: 407.5, width: 252, height: 52 }, margin: 0, late: 6, field: { left: 0, top: 0, width: 0, height: 0 } })
    const presses = stayPresses()
    presses.note(d.key)
    d.toPress()
    placeAtPress(d.slot, d.card, presses.placeOf('th-pot')!)
    expect(inside(d.slot.getBoundingClientRect(), VIEW), JSON.stringify(d.slot.getBoundingClientRect())).toBe(true)
    expect(outOfView(d.slot)).toBe(false)
  })

  it('kept off his view\'s fractional edge, so the paint\'s snap to a whole pixel after it never cuts it (EDGE)', () => {
    const card: Box = { left: 16, top: 151.5, width: 358, height: 314 }
    const d = draw({ card, key: { left: 300, top: 420, width: 100, height: 44 }, usual: { left: 27, top: 407.5, width: 252, height: 52 }, margin: 0, field: { left: 0, top: 0, width: 0, height: 0 } })
    const presses = stayPresses()
    presses.note(d.key)
    d.toPress()
    placeAtPress(d.slot, d.card, presses.placeOf('th-pot')!)
    d.snap()
    expect(inside(d.slot.getBoundingClientRect(), VIEW), JSON.stringify(d.slot.getBoundingClientRect())).toBe(true)
  })

  it('a label in his view stays where its layout drew it', () => {
    const d = draw({ card: { left: 16, top: 190, width: 358, height: 200 }, key: { left: 300, top: 300, width: 60, height: 44 }, usual: { left: 27, top: 300, width: 200, height: 44 }, margin: 0, field: { left: 0, top: 0, width: 0, height: 0 } })
    expect(outOfView(d.slot)).toBe(false)
  })
})

describe('stayPresses: a card\'s press is kept while its stay lasts', () => {
  it('a press in a box that names its key row (an approval: data-stay-press-at) is read at that row, across at his key (QA 1215e item 4)', () => {
    // An invented approval: its Approve and Deny row, its "Approve, and stop asking me" link under it, its title above.
    const { document } = parseHTML('<html><body><li data-testid="org-thread" data-thread-id="th-ap"><div data-stay-press-at=".approval-actions"><button id="what">Send the seed order</button><div class="approval-actions"><button id="approve">Approve</button></div><button id="stop">Approve, and stop asking me</button></div><button id="x">Snooze</button></li></body></html>')
    vi.stubGlobal('Element', (document.defaultView as unknown as { Element: unknown }).Element)
    const $ = (id: string) => document.getElementById(id) as unknown as HTMLElement
    const card = $('approve').closest('li') as HTMLElement
    const row = card.querySelector('.approval-actions') as unknown as HTMLElement
    const boxes: Array<[HTMLElement, Box]> = [[card, { left: 10, top: 100, width: 360, height: 300 }], [$('what'), { left: 22, top: 150, width: 200, height: 39 }], [row, { left: 22, top: 230, width: 336, height: 28 }], [$('approve'), { left: 280, top: 230, width: 78, height: 28 }], [$('stop'), { left: 110, top: 266, width: 170, height: 18 }], [$('x'), { left: 300, top: 360, width: 50, height: 28 }]]
    for (const [el, b] of boxes) Object.defineProperty(el, 'getBoundingClientRect', { value: () => rectOf(b) })
    const presses = stayPresses()
    for (const [id, dx] of [['approve', 270], ['stop', 100], ['what', 12]] as const) {
      presses.note($(id))
      expect(presses.placeOf('th-ap'), `his ${id}: the row's top, his key's left`).toMatchObject({ dy: 130, dx, key: $(id) })
    }
    // A key outside such a box: its own row.
    presses.note($('x'))
    expect(presses.placeOf('th-ap')).toMatchObject({ dy: 260, dx: 290 })
    vi.unstubAllGlobals()
  })

  it('read where he pressed, let go once the card\'s stay ends, kept for a press whose stay has not begun', () => {
    const { document } = parseHTML('<html><body><li data-testid="org-thread" data-thread-id="th-a"><div data-entry="e1" data-ack-id="e1"><button id="a">Acknowledge</button></div></li><li data-testid="org-thread" data-thread-id="th-b"><button id="b">Snooze</button></li></body></html>')
    vi.stubGlobal('Element', (document.defaultView as unknown as { Element: unknown }).Element)
    const a = document.getElementById('a') as unknown as HTMLElement
    const b = document.getElementById('b') as unknown as HTMLElement
    for (const el of [a, b, a.closest('li')!, b.closest('li')!]) Object.defineProperty(el, 'getBoundingClientRect', { value: () => rectOf({ left: 0, top: 0, width: 10, height: 10 }) })
    const presses = stayPresses()
    presses.note(a)
    expect(presses.pressedIn('th-a', '[data-entry][data-ack-id]')?.dataset.entry, 'the box his press was in').toBe('e1')
    presses.settle(new Set(['th-a']))
    presses.note(b)
    // The card drawn anew since his press (review ov6 r2 m5): its box found by its key in the card as drawn now.
    const old = a.closest('li')!
    const again = old.cloneNode(true) as HTMLElement
    old.replaceWith(again)
    expect(a.isConnected, 'his key drawn anew').toBe(false)
    expect(presses.pressedIn('th-a', '[data-entry][data-ack-id]'), 'the box his press was in, as drawn now').toBe(again.querySelector('[data-entry="e1"]'))
    expect(presses.pressedIn('th-a', '[data-testid="org-thread"]'), 'the card as drawn now').toBe(again)
    // th-a's stay ends; th-b's press has no stay yet (it begins at his click): only th-a's goes.
    presses.settle(new Set())
    expect(presses.placeOf('th-a')).toBeUndefined()
    expect(presses.placeOf('th-b')).toBeDefined()
    vi.unstubAllGlobals()
  })
})
