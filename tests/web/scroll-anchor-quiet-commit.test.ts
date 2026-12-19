/**
 * The scroll keeper reads no layout in a commit that changed nothing that can move the row it holds
 * (web/src/hooks/useScrollAnchor.ts, web/src/hooks/scroll-anchor-changes.ts; 2026-12-14, WebKit, Home
 * at the user's page weight: a task:updated push landing as he pressed for Org redrew the home list,
 * and its keeper read the list's scroll inside that commit, laying the whole page out before the frame
 * did). Its read stays where a change can move the row held, and the row stays exactly where it was.
 *
 * Mounted for real (linkedom + the web app's own React) on a laid-out list of a box with no `reading`
 * (the home list's): 30 rows of 300 px in a box 900 px tall, every layout read counted. Each case is
 * one commit of the owner, and says what the keeper read in it and where the rows stand after it.
 * The mark of held motion (web/src/utils/hidden-motion.ts: an attribute written on each element that
 * animates without end as Home hides, and taken off as it shows) is a change that moves no box: the
 * commit after it reads nothing (2026-12-18: on the first cut of that mark the commit after a hide,
 * and the one after a show, each kept again).
 * linkedom's compareDocumentPosition orders nodes by depth, not by the tree: the DOM's own order is
 * put in its place.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const ROWS = '.row'
const VIEW = 900
const ROW = 300
const N = 30

/** Each row's height by its key, the box's scroll, the layout reads counted, the observers to fire. */
const H = new Map<string, number>()
const S = { top: 0 }
const reads: string[] = []
const observers: Array<() => void> = []
/** The page's clock, moved on by hand: a scroll is past once SCROLL_INPUT_MS have gone by. */
const clock = { skew: 0 }

let win: Window & typeof globalThis
type HeldRow = import('../../web/src/hooks/scroll-anchor-changes').HeldRow

const rowsOf = (box: Element) => Array.from(box.children).filter((c) => c.matches(ROWS))
const heightOf = (el: Element) => H.get(el.getAttribute('data-k')!) ?? ROW
const totalOf = (box: Element) => rowsOf(box).reduce((n, r) => n + heightOf(r), 0)
const maxOf = (box: Element) => Math.max(0, totalOf(box) - VIEW)

/** The DOM's order of two nodes (what linkedom's own gets wrong across depths). */
function position(a: Node, b: Node): number {
  if (a === b) return 0
  const chain = (n: Node) => { const c: Node[] = []; for (let x: Node | null = n; x; x = x.parentNode) c.unshift(x); return c }
  const ca = chain(a)
  const cb = chain(b)
  if (ca[0] !== cb[0]) return 1 | 32 | 4
  let i = 0
  while (i < ca.length && i < cb.length && ca[i] === cb[i]) i++
  if (i === ca.length) return 4 | 16
  if (i === cb.length) return 2 | 8
  const kids = Array.from(ca[i - 1]!.childNodes)
  return kids.indexOf(ca[i] as ChildNode) < kids.indexOf(cb[i] as ChildNode) ? 4 : 2
}

// The document, then the app's modules, while the file is collected: a cold import inside a
// beforeAll races the hook's limit on a loaded host (before-all-cold-import-ratchet.test.ts).
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  win = dom.window as unknown as Window & typeof globalThis
  for (const k of ['Node', 'Element', 'HTMLElement', 'Event', 'MutationObserver']) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
  for (const [k, v] of [['DOCUMENT_POSITION_DISCONNECTED', 1], ['DOCUMENT_POSITION_PRECEDING', 2], ['DOCUMENT_POSITION_FOLLOWING', 4], ['DOCUMENT_POSITION_CONTAINS', 8], ['DOCUMENT_POSITION_CONTAINED_BY', 16]] as const) {
    if ((g.Node as Record<string, unknown>)[k] === undefined) Object.defineProperty(g.Node, k, { value: v })
  }
  ;(g.Node as { prototype: { compareDocumentPosition: (o: Node) => number } }).prototype.compareDocumentPosition = function (this: Node, other: Node) { return position(this, other) }
  g.getComputedStyle = (el: Element) => { reads.push(`getComputedStyle ${el.hasAttribute('data-box') ? 'box' : el.getAttribute('data-k') ?? el.tagName}`); return { paddingTop: '0px', paddingBottom: '0px', scrollPaddingTop: '0px', translate: 'none', overflowY: 'auto', position: 'static' } }
  g.ResizeObserver = class { cb: () => void; constructor(cb: () => void) { this.cb = cb; observers.push(cb) } observe() {} unobserve() {} disconnect() { const i = observers.indexOf(this.cb); if (i >= 0) observers.splice(i, 1) } }
  g.requestAnimationFrame = () => 0
  g.cancelAnimationFrame = () => {}
  const proto = (dom.window as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype
  const isBox = (el: Element) => el.hasAttribute('data-box')
  const count = (what: string, el: Element) => { reads.push(`${what} ${isBox(el) ? 'box' : el.getAttribute('data-k') ?? el.tagName}`) }
  const topOf = (el: Element) => {
    const box = el.closest('[data-box]')!
    let top = 0
    for (const r of rowsOf(box)) { if (r === el) break; top += heightOf(r) }
    return top - S.top
  }
  Object.defineProperty(proto, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) { count('scrollTop', this); return isBox(this) ? S.top : 0 },
    // A write is counted too: it lays the page out as a read does (to clamp it).
    set(this: HTMLElement, v: number) { count('scrollTop=', this); if (isBox(this)) S.top = Math.max(0, Math.min(maxOf(this), v)) },
  })
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get(this: HTMLElement) { count('scrollHeight', this); return isBox(this) ? Math.max(VIEW, totalOf(this)) : 0 } })
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: HTMLElement) { count('clientHeight', this); return isBox(this) ? VIEW : 0 } })
  for (const k of ['offsetTop', 'offsetHeight', 'offsetWidth', 'clientWidth', 'scrollLeft']) {
    Object.defineProperty(proto, k, {
      configurable: true,
      // The box's client box is 390 px of its 400: a 10 px scrollbar at its end.
      get(this: HTMLElement) { count(k, this); return k === 'offsetHeight' && this.matches(ROWS) ? heightOf(this) : k === 'clientWidth' && isBox(this) ? 390 : 0 },
      ...(k === 'scrollLeft' ? { set(this: HTMLElement) { count('scrollLeft=', this) } } : {}),
    })
  }
  Object.assign(proto, {
    getBoundingClientRect(this: HTMLElement) {
      count('getBoundingClientRect', this)
      const row = this.matches(ROWS)
      const top = row ? topOf(this) : 0
      const height = isBox(this) ? VIEW : row ? heightOf(this) : 0
      return { top, bottom: top + height, left: 0, right: 400, width: 400, height, x: 0, y: top }
    },
    getClientRects(this: HTMLElement) { count('getClientRects', this); return this.isConnected ? [{}] : [] },
  })
}
const { useScrollAnchor } = await import('../../web/src/hooks/useScrollAnchor')
const { markProgrammaticScroll } = await import('../../web/src/utils/programmatic-scroll')
const { watchRowChanges, watchScrollInput, SCROLL_INPUT_MS } = await import('../../web/src/hooks/scroll-anchor-changes')
const { SCROLL_HELD_ATTR, SCROLL_RELEASED_EVENT } = await import('../../web/src/hooks/scroll-anchor')
const { HELD_ATTR } = await import('../../web/src/utils/hidden-motion')

beforeAll(() => {
  const real = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => real() + clock.skew)
})

let mounted: { unmount: () => void } | null = null
afterEach(async () => {
  await act(async () => { mounted?.unmount() })
  mounted = null
  while (document.body.firstChild) document.body.firstChild.remove()
})
afterAll(() => { vi.restoreAllMocks() })

/** A press on `el` at `x` px from the box's left edge: on the box itself, past 390 is its scrollbar. */
function pressAt(el: Element, x: number): void {
  const e = new win.Event('pointerdown', { bubbles: true })
  Object.defineProperty(e, 'clientX', { value: x })
  el.dispatchEvent(e)
}

/** What one commit draws: each row's key in order, and what each row shows (a row drawn anew). */
interface Draw { keys: string[]; shows: Record<string, string> }

/**
 * The list mounted with the keeper on it (no `reading` unless asked), at the scroll `at` (a scroll
 * event, as his own scroll sends, so the keeper holds the row at the top of the view), that scroll
 * past by the first commit.
 */
async function list(opts: { at?: number; reading?: () => Element | null; paused?: boolean; rows?: string } = {}) {
  H.clear()
  S.top = 0
  observers.length = 0
  const draw: Draw = { keys: Array.from({ length: N }, (_, i) => `r${i}`), shows: {} }
  let box: HTMLElement | null = null
  // `n`: a new render of the owner each commit, drawing nothing new of its own.
  function List(props: { draw: Draw; n: number }) {
    const ref = useRef<HTMLElement | null>(null)
    useScrollAnchor(ref, opts.rows ?? ROWS, !!opts.paused, opts.reading)
    return createElement('div', { ref, 'data-box': '' },
      ...props.draw.keys.map((k) => createElement('div', { key: k, className: 'row', 'data-k': k, 'data-shows': props.draw.shows[k] ?? '' }, createElement('span', null, k))))
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = root
  let n = 0
  await act(async () => { root.render(createElement(List, { draw: { ...draw }, n: n++ })) })
  box = host.querySelector('[data-box]') as HTMLElement
  const row = (k: string) => box!.querySelector(`[data-k="${k}"]`) as HTMLElement
  const topOf = (k: string) => { const t = row(k).getBoundingClientRect().top; reads.pop(); return t }
  /** One commit of the owner, `change` making what it draws; the layout reads made in it. */
  const commit = async (change: (d: Draw) => void = () => {}) => {
    change(draw)
    reads.length = 0
    await act(async () => { root.render(createElement(List, { draw: { keys: [...draw.keys], shows: { ...draw.shows } }, n: n++ })) })
    return [...reads]
  }
  if (opts.at !== undefined) { box.scrollTop = opts.at; box.dispatchEvent(new win.Event('scroll')); clock.skew += SCROLL_INPUT_MS }
  return { box, row, topOf, commit, opts }
}

describe('a commit of the owner with nothing in it that can move the row held', () => {
  it('reads nothing at the very top, where nothing is held', async () => {
    const l = await list()
    expect(await l.commit(), 'a commit that changed nothing in the box').toEqual([])
  })

  it('reads nothing at the very top while rows are drawn anew and added at its start, and the list stays at its top', async () => {
    const l = await list()
    expect(await l.commit((d) => { d.shows.r0 = 'renamed'; d.shows.r12 = 'renamed' }), 'rows drawn anew').toEqual([])
    expect(await l.commit((d) => { d.keys.unshift('new'); H.set('new', 500) }), 'a row added at the start').toEqual([])
    expect(S.top, 'what lands at the start shows').toBe(0)
  })

  it('reads nothing with a row held and nothing in the box changed', async () => {
    const l = await list({ at: 10 * ROW })
    expect(l.topOf('r10')).toBe(0)
    expect(await l.commit(), 'a commit that changed nothing in the box').toEqual([])
    expect(l.topOf('r10')).toBe(0)
    expect(await l.commit((d) => { d.shows.r11 = 'renamed' }), 'the row after it drawn anew').toEqual([])
    expect((await l.commit((d) => { d.shows.r10 = 'renamed' })).length, 'the row held drawn anew: it is r10 that is held').toBeGreaterThan(0)
  })

  // Home hides and shows: the hold of its endless motion marks a glyph in a row above the one held,
  // then takes the mark off. Neither moves a box.
  it('reads nothing after the mark of held motion went on an element above the row held, and nothing after it came off', async () => {
    const l = await list({ at: 10 * ROW })
    const glyph = l.row('r3').firstElementChild!
    glyph.setAttribute(HELD_ATTR, '')
    const afterHide = await l.commit()
    glyph.removeAttribute(HELD_ATTR)
    const afterShow = await l.commit()
    expect({ afterHide: afterHide.length, afterShow: afterShow.length }, `layout reads in the commit after Home hid, and in the one after it showed again: ${[...afterHide, '|', ...afterShow].join(', ')}`).toEqual({ afterHide: 0, afterShow: 0 })
    expect(l.topOf('r10')).toBe(0)
    expect(S.top).toBe(10 * ROW)
    // Any other attribute written there is still a change that can move the row.
    glyph.setAttribute('data-anything', '')
    expect((await l.commit()).length, 'another attribute of the same element').toBeGreaterThan(0)
  })

  // A row taken below, and text drawn anew: linkedom's records of those are not the DOM's (they name
  // the observed box, a removal no sibling before it, and a text change comes as a childList record),
  // so the judge is checked on the DOM's records below. Its records of a row added name the box as the parent, as the DOM does here only
  // because the rows are the box's own children.
  it('reads nothing when only rows after the one held are drawn anew or added', async () => {
    const l = await list({ at: 10 * ROW })
    expect(await l.commit((d) => { d.shows.r11 = 'renamed'; d.shows.r25 = 'renamed' }), 'rows below drawn anew').toEqual([])
    expect(await l.commit((d) => { d.keys.splice(20, 0, 'below') }), 'a row added below').toEqual([])
    expect(l.topOf('r10')).toBe(0)
    expect(S.top).toBe(10 * ROW)
  })
})

describe('a commit that can move the row held still holds it exactly', () => {
  it('a row above it grown as it is drawn anew', async () => {
    const l = await list({ at: 10 * ROW })
    const read = await l.commit((d) => { d.shows.r3 = 'renamed'; H.set('r3', ROW + 200) })
    expect(read.length, 'the keep reads where the row can move').toBeGreaterThan(0)
    expect(l.topOf('r10')).toBe(0)
    expect(S.top).toBe(10 * ROW + 200)
  })

  it('a row added above it, then one taken above it', async () => {
    const l = await list({ at: 10 * ROW })
    await l.commit((d) => { d.keys.unshift('new') })
    expect(l.topOf('r10')).toBe(0)
    expect(S.top).toBe(11 * ROW)
    await l.commit((d) => { d.keys.splice(d.keys.indexOf('r2'), 1) })
    expect(l.topOf('r10')).toBe(0)
    expect(S.top).toBe(10 * ROW)
  })

  it('the row held itself drawn anew', async () => {
    const l = await list({ at: 10 * ROW })
    expect((await l.commit((d) => { d.shows.r10 = 'renamed' })).length).toBeGreaterThan(0)
    expect(l.topOf('r10')).toBe(0)
  })

  it('a row above it grown with no record (a font, an image) after a commit skipped: its observer holds it', async () => {
    const l = await list({ at: 10 * ROW })
    expect(await l.commit((d) => { d.shows.r20 = 'renamed' }), 'a change below: skipped').toEqual([])
    H.set('r3', ROW + 200)
    await act(async () => { for (const cb of [...observers]) cb() })
    expect(l.topOf('r10')).toBe(0)
    expect(S.top).toBe(10 * ROW + 200)
  })

  // A scroll moves the box before its scroll event picks the row afresh: a commit right after its
  // input, or right after a scroll event of the box that is not the keeper's own, keeps, and holds the
  // row then at the top of the view. A tap, a typed key and a key a control takes scroll nothing.
  it('a commit right after a wheel, a finger moved, a scroll key or a scroll of the box keeps; one once that is past does not', async () => {
    const el = (tag: string, attrs: Record<string, string> = {}, inside?: HTMLElement) => {
      const e = document.createElement(tag)
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
      ;(inside ?? document.body).appendChild(e)
      return e
    }
    const key = (target: EventTarget, k: string) => target.dispatchEvent(Object.assign(new win.Event('keydown', { bubbles: true, cancelable: true }), { key: k }))
    for (const [what, fire] of [
      ['a wheel', (b: HTMLElement) => b.dispatchEvent(new win.Event('wheel'))],
      ['a finger moved', (b: HTMLElement) => b.dispatchEvent(new win.Event('touchmove'))],
      ['a scroll key with nothing focused', () => key(win, 'PageDown')],
      ['Space on the page', () => key(document.body, ' ')],
      ['an arrow key in a text area inside the box (its caret scrolls the box)', (b: HTMLElement) => key(el('textarea', {}, b), 'ArrowDown')],
      // The pinned card: a role=button whose own handler takes Enter only.
      ['Space on a card of the box that takes only Enter', (b: HTMLElement) => key(el('div', { role: 'button', tabindex: '0' }, b), ' ')],
      // A fling's momentum after the finger lifts, a scrollbar dragged: no input, only scroll events.
      ['a scroll event with no input', (b: HTMLElement) => b.dispatchEvent(new win.Event('scroll'))],
    ] as const) {
      const l = await list({ at: 10 * ROW })
      fire(l.box)
      expect((await l.commit()).length, `right after ${what}`).toBeGreaterThan(0)
      clock.skew += SCROLL_INPUT_MS
      expect(await l.commit(), `once ${what} is past`).toEqual([])
      await act(async () => { mounted?.unmount() })
      mounted = null
    }
    for (const [what, fire] of [
      ['a typed key', () => key(win, 'a')],
      ['a paging key in a field outside the box (the session composer)', () => key(el('input'), 'PageDown')],
      ['a paging key on a link outside the box', () => key(el('a', { href: '#x' }), 'PageDown')],
      ['Space on a button of the box (it presses it)', (b: HTMLElement) => key(el('button', {}, b), ' ')],
      ['an arrow key on a radio of the box (it picks the next)', (b: HTMLElement) => key(el('input', { type: 'radio' }, b), 'ArrowDown')],
      ['an arrow key a menu of the box takes (its handler cancels it)', (b: HTMLElement) => {
        // Built whole, then added after the rows: linkedom names the box in a record of what is added
        // inside an added node, as if added at its start.
        const menu = document.createElement('div')
        menu.setAttribute('role', 'menu')
        const item = el('div', { role: 'menuitem', tabindex: '0' }, menu)
        b.appendChild(menu)
        item.addEventListener('keydown', (e) => e.preventDefault())
        key(item, 'ArrowDown')
      }],
      ['a tap (a finger down that moves nothing)', (b: HTMLElement) => b.dispatchEvent(new win.Event('touchstart'))],
    ] as const) {
      const l = await list({ at: 10 * ROW })
      fire(l.box)
      expect(await l.commit(), what).toEqual([])
      await act(async () => { mounted?.unmount() })
      mounted = null
    }
  })

  it('the scroll event of the keeper\'s own correction marks nothing: the next commit with nothing above the row stays quiet', async () => {
    const l = await list({ at: 10 * ROW })
    expect((await l.commit((d) => { d.shows.r3 = 'renamed'; H.set('r3', ROW + 200) })).length, 'a row above grown: corrected').toBeGreaterThan(0)
    expect(S.top).toBe(10 * ROW + 200)
    // The correction's own scroll event, a frame later.
    l.box.dispatchEvent(new win.Event('scroll'))
    expect(await l.commit((d) => { d.shows.r20 = 'renamed' }), 'a change below it right after').toEqual([])
    expect(l.topOf('r10')).toBe(0)
  })

  it('a wheel scroll landed before its scroll event: a row added between the row held then and the one at the top now is held', async () => {
    const l = await list({ at: 10 * ROW })
    l.box.dispatchEvent(new win.Event('wheel'))
    // Its offset lands, two rows on; its scroll event is still to come.
    S.top = 12 * ROW
    await l.commit()
    await l.commit((d) => { d.keys.splice(d.keys.indexOf('r11'), 0, 'mid') })
    expect(l.topOf('r12'), 'the row at the top when the offset landed').toBe(0)
    expect(S.top).toBe(13 * ROW)
  })

  it('a scroll by a focus in the box, with no input and no mark, before its scroll event: a row added between the row held then and the one at the top now is held', async () => {
    const l = await list({ at: 10 * ROW })
    // A child's effect focuses a row further down (focus() with no preventScroll): the focus is told
    // at once, the offset lands two rows on, and its scroll event is still to come.
    l.row('r12').dispatchEvent(new win.Event('focusin', { bubbles: true }))
    S.top = 12 * ROW
    await l.commit()
    await l.commit((d) => { d.keys.splice(d.keys.indexOf('r11'), 0, 'mid') })
    expect(l.topOf('r12'), 'the row at the top when the offset landed').toBe(0)
    expect(S.top).toBe(13 * ROW)
  })

  it('a tap on a row, and the focus it gives the row, mark nothing: that press\'s commit reads nothing', async () => {
    const l = await list({ at: 10 * ROW })
    l.row('r11').dispatchEvent(new win.Event('pointerdown', { bubbles: true }))
    l.row('r11').dispatchEvent(new win.Event('focusin', { bubbles: true }))
    expect(await l.commit()).toEqual([])
  })

  it('a press on one row, then within a tap\'s time a focus moved to another row (a handler\'s focus() further down): that focus scrolls, so the row at the new top is held', async () => {
    const l = await list({ at: 10 * ROW })
    l.row('r11').dispatchEvent(new win.Event('pointerdown', { bubbles: true }))
    l.row('r12').dispatchEvent(new win.Event('focusin', { bubbles: true }))
    S.top = 12 * ROW
    await l.commit()
    await l.commit((d) => { d.keys.splice(d.keys.indexOf('r11'), 0, 'mid') })
    expect(l.topOf('r12'), 'the row at the top when the offset landed').toBe(0)
    expect(S.top).toBe(13 * ROW)
  })

  it('a press held on the box\'s scrollbar past the input\'s time (its thumb held still, then dragged) is a scroll going on until he lets go', async () => {
    for (const [what, release] of [
      ['its pointerup', () => win.dispatchEvent(new win.Event('pointerup'))],
      ['a move with no button down (no pointerup after a scrollbar drag)', () => win.dispatchEvent(Object.assign(new win.Event('pointermove'), { buttons: 0 }))],
    ] as const) {
      const l = await list({ at: 10 * ROW })
      pressAt(l.box, 395)
      clock.skew += SCROLL_INPUT_MS
      // The drag, its button still down.
      win.dispatchEvent(Object.assign(new win.Event('pointermove'), { buttons: 1 }))
      S.top = 12 * ROW
      await l.commit()
      await l.commit((d) => { d.keys.splice(d.keys.indexOf('r11'), 0, 'mid') })
      expect(l.topOf('r12'), `${what}: the row at the top when the offset landed`).toBe(0)
      expect(S.top).toBe(13 * ROW)
      release()
      clock.skew += SCROLL_INPUT_MS
      expect(await l.commit(), `let go (${what}): a commit with nothing above the row reads nothing`).toEqual([])
      await act(async () => { mounted?.unmount() })
      mounted = null
    }
  })

  it('a press on the box\'s scrollbar, before the scroll it drags comes as an event: a row added above the row at the top now is held', async () => {
    const l = await list({ at: 10 * ROW })
    pressAt(l.box, 395)
    S.top = 12 * ROW
    await l.commit()
    await l.commit((d) => { d.keys.splice(d.keys.indexOf('r11'), 0, 'mid') })
    expect(l.topOf('r12'), 'the row at the top when the offset landed').toBe(0)
    expect(S.top).toBe(13 * ROW)
  })

  it('a press on the box itself inside its client box (its padding, the room below a short list\'s rows) is no scrollbar: that press\'s commit reads nothing', async () => {
    const l = await list({ at: 10 * ROW })
    pressAt(l.box, 200)
    expect(await l.commit(), 'the commit of a press on the box\'s padding').toEqual([])
    win.dispatchEvent(new win.Event('pointerup'))
  })

  it('the focus a tap gives marks nothing when the node pressed was drawn anew, or the tap was on a label and the focus went to its control; a focus elsewhere marks', () => {
    // The input watcher alone: these change the DOM, and what the keeper makes of such a change is
    // the row watcher's (below), not the focus's.
    const box = document.createElement('div')
    const row = document.createElement('div')
    const other = document.createElement('div')
    const text = document.createElement('span')
    const label = document.createElement('label')
    const input = document.createElement('input')
    Object.defineProperty(label, 'control', { value: input })
    row.append(text, label, input)
    box.append(row, other)
    document.body.appendChild(box)
    const watch = watchScrollInput(box)
    const focus = (el: Element) => el.dispatchEvent(new win.Event('focusin', { bubbles: true }))
    try {
      // A press on a row's text, the text drawn anew by the press's own commit, then the row focused.
      pressAt(text, 200)
      text.remove()
      focus(row)
      expect(watch.recent(), 'the focus of a press on a node drawn anew').toBe(false)
      // A press on a label, its control focused.
      pressAt(label, 200)
      focus(input)
      expect(watch.recent(), 'the focus a label gives its control').toBe(false)
      // A press on the label, then another row focused: that focus can scroll.
      pressAt(label, 200)
      focus(other)
      expect(watch.recent(), 'a focus moved to another row').toBe(true)
    } finally {
      watch.stop()
      box.remove()
    }
  })

  it('after a scroll the page made of its box since the last keep, or one marked with a row in it, its next commit keeps; after one of another box it reads nothing', async () => {
    const l = await list({ at: 10 * ROW })
    markProgrammaticScroll(l.box)
    expect((await l.commit()).length, 'a scroll of its own box').toBeGreaterThan(0)
    expect(await l.commit(), 'kept: the commit after it').toEqual([])
    markProgrammaticScroll(l.row('r12'))
    expect((await l.commit()).length, 'a scroll marked with a row in it (a scrollIntoView of the row)').toBeGreaterThan(0)
    // A box of another list of the page: nothing it scrolls moves a row here
    // (tests/web/scroll-anchor-nested-boxes.test.ts has the boxes inside and around this one).
    const other = document.createElement('div')
    document.body.appendChild(other)
    markProgrammaticScroll(other)
    expect(await l.commit(), 'a scroll of another box').toEqual([])
    expect(l.topOf('r10')).toBe(0)
  })
})

describe('while another keeper holds the box', () => {
  // A drag moving its rows, a fold holding its clicked row (useFoldAnchor.ts): this keeper holds no
  // row then, and its keep held none and read the scroll only for a put back no box without
  // `reading` takes.
  it('a commit while a drag stands it down reads nothing', async () => {
    const l = await list({ at: 10 * ROW, paused: true })
    expect(await l.commit(), 'nothing changed').toEqual([])
    expect(await l.commit((d) => { d.shows.r3 = 'renamed'; H.set('r3', ROW + 200) }), 'a row above grown').toEqual([])
  })

  it('a commit while a fold holds the box reads nothing; it picks afresh as the fold lets go, and the next commit with nothing above reads nothing', async () => {
    const l = await list({ at: 10 * ROW })
    l.box.setAttribute(SCROLL_HELD_ATTR, '')
    expect(await l.commit((d) => { d.shows.r3 = 'renamed'; H.set('r3', ROW + 200) }), 'a row above grown while held').toEqual([])
    // The fold moved the box by what grew and lets go: the row at the top then is held.
    S.top = 10 * ROW + 200
    l.box.removeAttribute(SCROLL_HELD_ATTR)
    l.box.dispatchEvent(new win.Event(SCROLL_RELEASED_EVENT))
    expect(await l.commit((d) => { d.shows.r20 = 'renamed' }), 'a change below after it let go').toEqual([])
    await l.commit((d) => { d.keys.unshift('new') })
    expect(l.topOf('r10'), 'the row picked as it let go, held').toBe(0)
    expect(S.top).toBe(11 * ROW + 200)
  })
})

describe('the boxes that keep on every commit, as before', () => {
  it('a box with `reading` (the row it holds moves with his pointer, which no record shows)', async () => {
    const l = await list({ at: 10 * ROW, reading: () => null })
    expect((await l.commit()).length).toBeGreaterThan(0)
  })


  it('the first commit after a stand-down keeps, so a row added above after it is held', async () => {
    const l = await list({ at: 10 * ROW, paused: true })
    l.opts.paused = false
    expect((await l.commit()).length, 'the drag ended, nothing else changed').toBeGreaterThan(0)
    await l.commit((d) => { d.keys.unshift('new') })
    expect(l.topOf('r10')).toBe(0)
    expect(S.top).toBe(11 * ROW)
  })

  it('a commit that changes which rows the keeper holds keeps', async () => {
    const l = await list({ at: 10 * ROW })
    l.opts.rows = '.row, .other'
    expect((await l.commit()).length).toBeGreaterThan(0)
  })
})

/**
 * The judge on the records a browser makes (a text change names its text node, a node taken names
 * its parent and the sibling before it), fed by hand through a stand-in observer: box > group A (rows
 * a0 to a4) and group B (rows b0 to b4), the row held a2.
 */
describe('what can move the row held, judged on the DOM\'s records', () => {
  class Observer {
    static last: Observer
    pending: MutationRecord[] = []
    constructor(public cb: (r: MutationRecord[]) => void) { Observer.last = this }
    observe() {}
    disconnect() {}
    takeRecords() { return this.pending.splice(0) }
  }
  const g = globalThis as unknown as Record<string, unknown>
  function tree() {
    const box = document.createElement('div')
    document.body.appendChild(box)
    const group = (name: string) => {
      const el = document.createElement('section')
      for (let i = 0; i < 5; i++) { const r = document.createElement('div'); r.setAttribute('data-k', `${name}${i}`); r.appendChild(document.createTextNode(`${name}${i}`)); el.appendChild(r) }
      box.appendChild(el)
      return el
    }
    const a = group('a')
    const b = group('b')
    const row = (k: string) => box.querySelector(`[data-k="${k}"]`)!
    const text = (k: string) => row(k).firstChild!
    let held: HeldRow | null = { el: row('a2'), next: row('a3') }
    const was = g.MutationObserver
    g.MutationObserver = Observer
    const changes = watchRowChanges(box, () => held)!
    g.MutationObserver = was
    const watch = Observer.last
    changes.kept(false)
    /** Whether these records, taken at the commit, may have moved the row held; the next keep after. */
    const judge = (...records: Array<Partial<MutationRecord>>) => {
      watch.pending.push(...records.map((r) => ({ type: 'attributes', previousSibling: null, ...r }) as MutationRecord))
      const moved = changes.moved()
      changes.kept(false)
      return moved
    }
    return { box, a, b, row, text, changes, watch, judge, hold: (h: HeldRow | null) => { held = h } }
  }

  it('a text, an attribute or a node changed after the row held: nothing moved', () => {
    const t = tree()
    expect(t.judge({ type: 'characterData', target: t.text('b1') }), 'text in a row of a later group').toBe(false)
    expect(t.judge({ type: 'characterData', target: t.text('a3') }), 'text in the next row').toBe(false)
    expect(t.judge({ target: t.row('b0') }), 'an attribute of a later row').toBe(false)
    expect(t.judge({ target: t.b }), 'an attribute of a later group').toBe(false)
    expect(t.judge({ type: 'childList', target: t.a, previousSibling: t.row('a3') }), 'a row taken past the row after it').toBe(false)
    expect(t.judge({ type: 'childList', target: t.row('a3') }), 'a node added inside the row after it').toBe(false)
    expect(t.judge({ type: 'childList', target: t.box, previousSibling: t.a }), 'a group added after the one holding it').toBe(false)
    expect(t.judge({ type: 'childList', target: t.b }), 'a row added at the start of a later group').toBe(false)
  })

  it('a change in the row held or before it, or around it in its box: moved', () => {
    const t = tree()
    expect(t.judge({ type: 'characterData', target: t.text('a2') }), 'text in the row held').toBe(true)
    expect(t.judge({ type: 'characterData', target: t.text('a1') }), 'text in a row above').toBe(true)
    expect(t.judge({ target: t.row('a2') }), 'an attribute of the row held').toBe(true)
    expect(t.judge({ target: t.a }), 'an attribute of its group').toBe(true)
    expect(t.judge({ target: t.box }), 'an attribute of the box').toBe(true)
    expect(t.judge({ type: 'childList', target: t.a, previousSibling: t.row('a0') }), 'a row above it taken').toBe(true)
    expect(t.judge({ type: 'childList', target: t.box }), 'a group added at the start').toBe(true)
    expect(t.judge({ target: t.row('b0') }, { target: t.row('a0') }), 'one of several above').toBe(true)
    // The row after it is the one the keeper tells a move of the held row by (stillInOrder).
    expect(t.judge({ type: 'childList', target: t.a, previousSibling: t.row('a2') }), 'a row added or taken between it and the row after it').toBe(true)
  })

  it('the mark of held motion going on or off, wherever it is: nothing moved; with another change beside it, that change is judged', () => {
    const t = tree()
    const mark = (target: Node) => ({ target, attributeName: HELD_ATTR })
    expect(t.judge(mark(t.row('a2'))), 'on the row held').toBe(false)
    expect(t.judge(mark(t.row('a0'))), 'on a row above').toBe(false)
    expect(t.judge(mark(t.a), mark(t.box)), 'on its group and on the box').toBe(false)
    expect(t.judge(mark(t.row('a0')), { target: t.row('b0'), attributeName: 'class' }), 'with an attribute of a later row').toBe(false)
    expect(t.judge(mark(t.row('a0')), { target: t.row('a0'), attributeName: 'class' }), 'with another attribute of a row above').toBe(true)
    // With no row to hold, away from the top, anything else may have moved the rows: the mark still does not.
    t.hold(null)
    expect(t.judge(mark(t.row('a0'))), 'with no row held').toBe(false)
    expect(t.judge({ target: t.row('a0'), attributeName: 'class' }), 'another attribute with no row held').toBe(true)
  })

  // A keyed move is a node taken and the same node added elsewhere: two records, handed over after
  // the move (so the tree is moved first).
  it('a row moved in the list: moved when the move passes the row held or the row after it', () => {
    let t = tree()
    t.b.appendChild(t.row('a3'))
    expect(t.judge({ type: 'childList', target: t.a, previousSibling: t.row('a2') }, { type: 'childList', target: t.b, previousSibling: t.row('b4') }), 'the row after it moved to the end of a later group').toBe(true)
    t = tree()
    t.a.insertBefore(t.row('b1'), t.row('a2'))
    expect(t.judge({ type: 'childList', target: t.b, previousSibling: t.row('b0') }, { type: 'childList', target: t.a, previousSibling: t.row('a1') }), 'a row of a later group moved in above it').toBe(true)
    t = tree()
    t.b.insertBefore(t.row('b2'), t.row('b4'))
    expect(t.judge({ type: 'childList', target: t.b, previousSibling: t.row('b1') }, { type: 'childList', target: t.b, previousSibling: t.row('b3') }), 'a move inside a later group').toBe(false)
    t = tree()
    t.b.appendChild(t.row('a2'))
    expect(t.judge({ type: 'childList', target: t.a, previousSibling: t.row('a1') }, { type: 'childList', target: t.b, previousSibling: t.row('b4') }), 'the row held moved to the end of a later group').toBe(true)
  })

  it('the row after it no longer in the page (taken, or drawn anew): moved', () => {
    const t = tree()
    t.row('a3').remove()
    expect(t.judge({ type: 'childList', target: t.a, previousSibling: t.row('a4') }), 'even a change past where it was').toBe(true)
  })

  it('the last row held: a row added after it is the row after it now (moved); a change past that, nothing', () => {
    const t = tree()
    const extra = document.createElement('div')
    t.b.appendChild(extra)
    t.hold({ el: t.row('b4'), next: null })
    expect(t.judge({ type: 'childList', target: t.b, previousSibling: t.row('b4') }), 'a row added right after it').toBe(true)
    expect(t.judge({ type: 'childList', target: t.box, previousSibling: t.b }), 'a group added after its own').toBe(true)
    expect(t.judge({ type: 'childList', target: t.b, previousSibling: t.row('b3') }), 'a row added right before it').toBe(true)
    expect(t.judge({ type: 'childList', target: t.b, previousSibling: extra }), 'a node added past a node after it').toBe(false)
    expect(t.judge({ type: 'childList', target: extra }), 'a node added inside a node after it').toBe(false)
  })

  it('the row held taken, or a sibling no longer in the page: moved', () => {
    const t = tree()
    const gone = t.row('a4')
    gone.remove()
    expect(t.judge({ type: 'childList', target: t.a, previousSibling: gone }), 'a node taken after one taken too').toBe(true)
    t.row('a2').remove()
    expect(t.judge({ target: t.row('b0') }), 'anything once the row held is gone').toBe(true)
  })

  it('no row held: nothing moves at the very top, anything may elsewhere', () => {
    const t = tree()
    t.hold(null)
    t.changes.kept(true)
    t.watch.pending.push({ type: 'childList', target: t.box, previousSibling: null } as unknown as MutationRecord)
    expect(t.changes.moved(), 'at the very top').toBe(false)
    t.changes.kept(false)
    t.watch.pending.push({ type: 'attributes', target: t.row('b4'), previousSibling: null } as unknown as MutationRecord)
    expect(t.changes.moved(), 'scrolled, with no row to hold').toBe(true)
  })

  it('records the observer delivers between commits count, a stir counts, and a keep clears them', () => {
    const t = tree()
    t.watch.cb([{ type: 'attributes', target: t.row('a0'), previousSibling: null } as unknown as MutationRecord])
    expect(t.changes.moved(), 'delivered before the commit').toBe(true)
    t.changes.kept(false)
    expect(t.changes.moved(), 'cleared by the keep').toBe(false)
    t.changes.stir()
    expect(t.changes.moved(), 'a jump the page made').toBe(true)
  })
})
