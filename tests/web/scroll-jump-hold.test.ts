/**
 * The reading hold after a scroll of his own done for him (web/src/hooks/useScrollAnchor.ts onJump,
 * web/src/hooks/scroll-jump.ts jumpTo; 2026-12-09, measured on the live build: a search hit's card
 * aligned far down the Threads list was put back where the row under his still pointer had been, then
 * glided down over 49 s).
 *
 * Mounted for real (linkedom + the web app's own React) on a laid-out list: 30 rows of 300 px in a
 * box 900 px tall, every box read from that layout, a ResizeObserver the test fires, and glides
 * recorded instead of played. Each case says what the keeper does after the jump: it writes nothing
 * back, owes no glide, holds the card the jump brought into view while rows above it grow (drawn
 * again under its key too), gives up the room of the old hold, and lets go of it at his next real
 * input, the very input that stops the focus aligning it again (thread-focus.ts). A jump that scrolls
 * nothing tells no one.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const ROWS = '[data-testid="org-thread"]'
const VIEW = 900
const ROW = 300
const N = 30

/** The layout: each row's height, the box's scroll, the glides started, and the observers to fire. */
const H: number[] = []
const S = { top: 0 }
/** What the box's own layout moved every row by inside it, with nothing of the rows drawn (a padding the field's row took over). */
const LIFT = { px: 0 }
const glides: Array<{ shift: number; ms: number }> = []
const observers: Array<() => void> = []
/** A row drawn again under a new element (its React key), by row index. */
const GEN: Record<number, number> = {}
/** The frames asked for (requestAnimationFrame), run by frames(). */
const queued = new Map<number, FrameRequestCallback>()
let frameId = 0
function frames() {
  while (queued.size) {
    const [id, cb] = queued.entries().next().value!
    queued.delete(id)
    cb(0)
  }
}

let win: Window & typeof globalThis
let jumpTo: (el: Element, how: ScrollIntoViewOptions) => boolean
let tellKeepersMoved: (box: Element) => void
let scrollCardToTop: (root: HTMLElement, id: string) => () => void
let useScrollAnchor: typeof import('../../web/src/hooks/useScrollAnchor').useScrollAnchor

const pad = (box: HTMLElement, side: 'paddingTop' | 'paddingBottom') => parseFloat(box.style[side]) || 0
const offsetOf = (i: number) => H.slice(0, i).reduce((a, b) => a + b, 0)
const boxOf = (el: Element) => el.closest('[data-box]') as HTMLElement
const maxOf = (box: HTMLElement) => Math.max(0, pad(box, 'paddingTop') + LIFT.px + offsetOf(N) + pad(box, 'paddingBottom') - VIEW)

beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  win = dom.window as unknown as Window & typeof globalThis
  for (const k of ['Node', 'Element', 'HTMLElement', 'Event']) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
  // linkedom's Node has no position constants (the keeper's stillInOrder reads them): the DOM's own values.
  for (const [k, v] of [['DOCUMENT_POSITION_PRECEDING', 2], ['DOCUMENT_POSITION_FOLLOWING', 4]] as const) {
    if ((g.Node as Record<string, unknown>)[k] === undefined) Object.defineProperty(g.Node, k, { value: v })
  }
  g.getComputedStyle = () => ({ paddingTop: '0px', paddingBottom: '0px', scrollPaddingTop: '0px', translate: 'none', overflowY: 'auto', getPropertyValue: () => '' })
  g.ResizeObserver = class { cb: () => void; constructor(cb: () => void) { this.cb = cb; observers.push(cb) } observe() {} unobserve() {} disconnect() { const i = observers.indexOf(this.cb); if (i >= 0) observers.splice(i, 1) } }
  g.requestAnimationFrame = (cb: FrameRequestCallback) => { queued.set(++frameId, cb); return frameId }
  g.cancelAnimationFrame = (id: number) => { queued.delete(id) }
  g.CSS = { escape: (v: string) => v }
  const proto = (dom.window as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype
  const isBox = (el: Element) => el.hasAttribute('data-box')
  const rowIndex = (el: Element) => (el.hasAttribute('data-i') ? Number(el.getAttribute('data-i')) : -1)
  Object.defineProperty(proto, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) { return isBox(this) ? S.top : 0 },
    set(this: HTMLElement, v: number) { if (isBox(this)) S.top = Math.max(0, Math.min(maxOf(this), v)) },
  })
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return isBox(this) ? maxOf(this) + VIEW : 0 } })
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: HTMLElement) { return isBox(this) ? VIEW : 0 } })
  Object.assign(proto, {
    getBoundingClientRect(this: HTMLElement) {
      const i = rowIndex(this)
      const top = isBox(this) ? 0 : i >= 0 ? pad(boxOf(this), 'paddingTop') + LIFT.px + offsetOf(i) - S.top : 0
      const height = isBox(this) ? VIEW : i >= 0 ? H[i]! : 0
      return { top, bottom: top + height, left: 0, right: 400, width: 400, height, x: 0, y: top }
    },
    getClientRects(this: HTMLElement) { return this.isConnected ? [{}] : [] },
    // block 'start': the row's top at the box's top, as far as the box can scroll; 'nearest': only
    // as far as brings all of it into view.
    scrollIntoView(this: HTMLElement, how?: ScrollIntoViewOptions) {
      const i = rowIndex(this)
      if (i < 0) return
      const box = boxOf(this)
      const top = pad(box, 'paddingTop') + LIFT.px + offsetOf(i)
      if (how?.block !== 'nearest') { box.scrollTop = top; return }
      if (top < box.scrollTop) box.scrollTop = top
      else if (top + H[i]! > box.scrollTop + VIEW) box.scrollTop = top + H[i]! - VIEW
    },
    animate(this: HTMLElement, frames: Keyframe[], o: KeyframeAnimationOptions) {
      glides.push({ shift: Number(String(frames[0]!.translate).split(' ')[1]!.replace('px', '')), ms: Number(o.duration) })
      return { playState: 'running', currentTime: 0, effect: { target: this, getComputedTiming: () => ({ endTime: Number(o.duration) }) }, finish() { this.playState = 'finished' } }
    },
  })
  ;({ jumpTo, tellKeepersMoved } = await import('../../web/src/hooks/scroll-jump'))
  ;({ scrollCardToTop } = await import('../../web/src/components/org/thread-focus'))
  ;({ useScrollAnchor } = await import('../../web/src/hooks/useScrollAnchor'))
})

let mounted: { unmount: () => void } | null = null
afterEach(async () => { await act(async () => { mounted?.unmount() }); mounted = null })

/**
 * A list mounted with the keeper on it. `reading`: the row under the pointer resting at `y` (null:
 * he is not at the list), read live from the layout, as the Threads list's readCard does; `onRow`:
 * whether something of the rows is under the pointer; `keyed`: rows carry a key (the Threads list's
 * threadRowKey), so a row drawn again is the same row. Both are read live: a case moves the pointer.
 */
async function list(opts: { y: number | null; onRow: boolean; at?: number; keyed?: boolean }) {
  H.length = 0
  for (let i = 0; i < N; i++) H.push(ROW)
  S.top = 0
  LIFT.px = 0
  glides.length = 0
  observers.length = 0
  queued.clear()
  for (const k of Object.keys(GEN)) delete GEN[Number(k)]
  let box: HTMLElement | null = null
  const reading = () => {
    if (opts.y === null || !box) return null
    return Array.from(box.querySelectorAll(ROWS)).find((r) => { const b = r.getBoundingClientRect(); return b.top <= opts.y! && b.bottom > opts.y! }) ?? null
  }
  let render = 0
  function List(props: { n: number }) {
    const ref = useRef<HTMLElement | null>(null)
    useScrollAnchor(ref, ROWS, false, reading, opts.keyed ? (r) => r.getAttribute('data-i') : undefined, () => opts.onRow)
    return createElement('div', { ref, 'data-box': '', 'data-n': props.n }, ...Array.from({ length: N }, (_, i) => createElement('div', { key: `${i}-${GEN[i] ?? 0}`, 'data-testid': 'org-thread', 'data-i': i, 'data-thread-id': `t${i}` })))
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = root
  await act(async () => { root.render(createElement(List, { n: render++ })) })
  box = host.querySelector('[data-box]') as HTMLElement
  const row = (i: number) => box!.querySelector(`[data-i="${i}"]`) as HTMLElement
  const topOf = (i: number) => row(i).getBoundingClientRect().top
  const scrolled = () => box!.dispatchEvent(new win.Event('scroll'))
  const commit = async () => { await act(async () => { root.render(createElement(List, { n: render++ })) }) }
  const resize = () => { for (const cb of [...observers]) cb() }
  // The owner says the row he reads changed (the pointer went to another card: SCROLL_REPICK_EVENT).
  const repick = () => box!.dispatchEvent(new win.Event('walnut-scroll-repick'))
  // A commit with the box known: the keeper picks the row he reads.
  await commit()
  if (opts.at !== undefined) { box.scrollTop = opts.at; scrolled() }
  return { box, row, topOf, scrolled, commit, resize, repick }
}

/** One input of his on the window, with the pointer's place for a pointer event. */
function input(type: string, at?: { x: number; y: number }) {
  const e = new win.Event(type, { bubbles: true })
  if (at) { Object.defineProperty(e, 'clientX', { value: at.x }); Object.defineProperty(e, 'clientY', { value: at.y }) }
  win.dispatchEvent(e)
}

describe('the reading hold after his jump', () => {
  it('writes nothing back: a jump up from the end of the list, a row resized before its scroll event', async () => {
    // At the end, the pointer resting on a row: the hold reads that row and the end (enginePull).
    const l = await list({ y: 450, onRow: true, at: (N * ROW) - VIEW })
    expect(l.box.scrollTop).toBe(N * ROW - VIEW)
    jumpTo(l.row(5), { block: 'start' })
    expect(l.box.scrollTop).toBe(5 * ROW)
    // A row's resize lands before the jump's scroll event (a card drawn as it comes into view).
    l.resize()
    l.scrolled()
    await l.commit()
    expect(l.box.scrollTop, 'the jump stays where it went').toBe(5 * ROW)
    expect(l.topOf(5)).toBe(0)
    expect(glides, 'no glide is owed for the jump').toEqual([])
  })

  it('owes no glide for the distance it jumped (the pointer resting off the rows)', async () => {
    const l = await list({ y: 450, onRow: false })
    jumpTo(l.row(2), { block: 'start' })
    l.scrolled()
    await l.commit()
    expect(l.box.scrollTop).toBe(2 * ROW)
    expect(glides).toEqual([])
  })

  it('his own wheel scroll owes no glide either (the glide owes only what a scroll could not hold)', async () => {
    const l = await list({ y: 450, onRow: false })
    input('wheel')
    l.box.scrollTop = 2 * ROW
    l.scrolled()
    await l.commit()
    expect(l.box.scrollTop).toBe(2 * ROW)
    expect(glides).toEqual([])
  })

  it('holds the card the jump brought into view while a row above it grows, also when the focus aligns again', async () => {
    // He is not at the list (the pointer on the pane's bar); the card asked for sits low in the last
    // screen, below the top of the view, so holding the top of the view would let it move.
    const l = await list({ y: null, onRow: false })
    jumpTo(l.row(28), { block: 'start' })
    l.scrolled()
    const was = l.topOf(28)
    expect(was).toBe(28 * ROW - (N * ROW - VIEW))
    H[27] = ROW + 200
    l.resize()
    expect(l.topOf(28), 'the card stays where the focus put it').toBe(was)
    await l.commit()
    jumpTo(l.row(28), { block: 'start' })
    l.scrolled()
    expect(l.topOf(28)).toBe(was)
    H[26] = ROW + 120
    l.resize()
    await l.commit()
    expect(l.topOf(28)).toBe(was)
    expect(glides).toEqual([])
  })

  it('a move the engine sends where the pointer rests keeps the hold; his wheel ends it', async () => {
    const l = await list({ y: null, onRow: false })
    jumpTo(l.row(28), { block: 'start' })
    l.scrolled()
    input('pointermove', { x: 300, y: 40 })
    input('pointermove', { x: 300, y: 41 })
    H[27] = ROW + 200
    l.resize()
    const held = l.topOf(28)
    expect(held, 'still held after moves where the pointer rests').toBe(28 * ROW - (N * ROW - VIEW))
    // His wheel scrolls up a little: from here the top of the view is held, not the card.
    input('wheel')
    l.box.scrollTop -= 100
    l.scrolled()
    const before = l.topOf(28)
    H[27] = ROW + 400
    l.resize()
    expect(l.topOf(28) - before, 'the hold let go: a row above the card grew and the card moved with it').toBe(200)
  })

  it('his pointer moving elsewhere ends it', async () => {
    const l = await list({ y: null, onRow: false })
    jumpTo(l.row(28), { block: 'start' })
    l.scrolled()
    input('pointermove', { x: 300, y: 40 })
    input('pointermove', { x: 340, y: 90 })
    // The next keep picks again: the top of the view, he being away.
    await l.commit()
    const before = l.topOf(28)
    H[27] = ROW + 200
    l.resize()
    expect(l.topOf(28) - before).toBe(200)
  })

  it('the focus aligning again stops at the input that ends the hold: a resize after he moved onto another card leaves the hold on that card', async () => {
    // The focus asked for card 10 (thread-focus.ts scrollCardToTop) with the pointer resting off the rows.
    const opts = { y: null as number | null, onRow: true }
    const l = await list(opts)
    const stop = scrollCardToTop(l.box, 't10')
    frames()
    l.scrolled()
    expect(l.topOf(10)).toBe(0)
    // The engine's move where the pointer rests, then his move onto the next card, read there.
    input('pointermove', { x: 300, y: 40 })
    input('pointermove', { x: 300, y: 450 })
    opts.y = 450
    l.repick()
    expect(l.topOf(11)).toBe(ROW)
    // The card he left grows while the pane still settles: the hold stays on the card under his pointer.
    H[10] = ROW + 200
    l.resize()
    expect(l.topOf(11), 'the card under his pointer stays; the focus never jumps back to the card he left').toBe(ROW)
    stop()
  })

  it('the focus keeps aligning its card through moves the engine sends where the pointer rests', async () => {
    const l = await list({ y: null, onRow: false })
    const stop = scrollCardToTop(l.box, 't10')
    frames()
    l.scrolled()
    input('pointermove', { x: 300, y: 40 })
    input('pointermove', { x: 301, y: 41 })
    H[9] = ROW + 200
    l.resize()
    expect(l.topOf(10)).toBe(0)
    expect(glides).toEqual([])
    stop()
  })

  it('holds the card it jumped to once that card is drawn again under its key (marked read, opened again)', async () => {
    // The pointer rests on the card below the one the jump brought into view.
    const l = await list({ y: 450, onRow: true, keyed: true })
    jumpTo(l.row(10), { block: 'start' })
    l.scrolled()
    GEN[10] = 1
    const was = l.row(10)
    await l.commit()
    expect(l.row(10), 'a new element under the same key').not.toBe(was)
    // A scroll event picks again: the card drawn again is still the one held, not the row under the pointer.
    l.scrolled()
    H[10] = ROW + 200
    l.resize()
    expect(l.topOf(10)).toBe(0)
  })

  it('a jump that scrolls nothing tells no one: the row he reads stays held', async () => {
    // Rows 2 to 4 in view, the pointer resting on row 3.
    const l = await list({ y: 450, onRow: true, at: 2 * ROW })
    let told = 0
    l.box.addEventListener('walnut-scroll-jump', () => { told++ })
    expect(jumpTo(l.row(2), { block: 'nearest' }), 'all of it in view').toBe(false)
    expect(jumpTo(l.row(2), { block: 'start' }), 'its top already at the top').toBe(false)
    expect(jumpTo(l.row(4), { block: 'nearest' })).toBe(false)
    expect(told).toBe(0)
    expect(l.box.scrollTop).toBe(2 * ROW)
    // The row above his grows: his row stays where it is (held, not the row a jump named).
    H[2] = ROW + 200
    l.resize()
    expect(l.topOf(3)).toBe(ROW)
    // One that scrolls tells the keepers.
    expect(jumpTo(l.row(20), { block: 'nearest' })).toBe(true)
    expect(told).toBe(1)
  })

  it('gives up the room it kept for the old hold, nothing on screen moving before the jump', async () => {
    // At the top, the pointer on row 1: row 0 gets shorter and the keeper keeps room above for row 1.
    const l = await list({ y: 450, onRow: true })
    H[0] = ROW - 200
    l.resize()
    expect(pad(l.box, 'paddingTop')).toBe(200)
    expect(l.topOf(1)).toBe(ROW)
    jumpTo(l.row(20), { block: 'start' })
    expect(pad(l.box, 'paddingTop'), 'the room of the old hold goes with it').toBe(0)
    expect(pad(l.box, 'paddingBottom')).toBe(0)
    expect(l.topOf(20)).toBe(0)
    l.scrolled()
    await l.commit()
    expect(l.topOf(20)).toBe(0)
    expect(glides).toEqual([])
  })
})

// 2026-12-11 review: the Threads view search told the jump's notice ("let go, a scroll follows") where no
// scroll followed, so the keeper held nothing until his next scroll and a card growing above the one he
// read moved it. The layout changing under the rows is its own notice (tellKeepersMoved): read again, held on.
describe('the hold after the layout under the rows changed with no scroll (tellKeepersMoved)', () => {
  it('holds the row he reads from where it stands now: no pull back, and a row growing above it moves it not', async () => {
    // Scrolled to 3000, the pointer resting at y 450: row 11 (its top at 300) is the row he reads.
    const l = await list({ y: 450, onRow: true, at: 10 * ROW })
    expect(l.topOf(11)).toBe(ROW)
    // The rows move 81 px up inside the box (the view's top padding taken by the field's row), nothing drawn.
    LIFT.px = -81
    tellKeepersMoved(l.box)
    expect(l.box.scrollTop, 'no scroll write').toBe(10 * ROW)
    expect(l.topOf(11)).toBe(ROW - 81)
    // A card above the one he reads grows by 60 px before he scrolls (the next keep): his card stays,
    // held at the place read at the notice, with no pull of 81 px back to the place before it.
    H[10] = ROW + 60
    l.resize()
    expect(l.topOf(11), 'the hold goes on from the place read at the notice').toBe(ROW - 81)
    await l.commit()
    l.resize()
    expect(l.topOf(11)).toBe(ROW - 81)
    expect(glides).toEqual([])
  })

  it('takes nothing as his scroll and keeps the room at the top: leaving still goes back to the very top', async () => {
    // At the very top, the pointer on row 1: row 0 grows and the keeper scrolls 200 to hold row 1.
    const opts = { y: 450 as number | null, onRow: true }
    const l = await list(opts)
    H[0] = ROW + 200
    l.resize()
    l.scrolled()
    expect(l.box.scrollTop).toBe(200)
    tellKeepersMoved(l.box)
    expect(l.box.scrollTop, 'no scroll write').toBe(200)
    // He leaves the list: the hold began at the very top and he never scrolled, so back to the top.
    opts.y = null
    l.repick()
    expect(l.box.scrollTop, 'his reading was not marked scrolled').toBe(0)
  })

  it('leaves the room it keeps for the row he reads where it is, nothing on screen moving', async () => {
    const l = await list({ y: 450, onRow: true })
    H[0] = ROW - 200
    l.resize()
    expect(pad(l.box, 'paddingTop')).toBe(200)
    tellKeepersMoved(l.box)
    expect(pad(l.box, 'paddingTop'), 'the room stays').toBe(200)
    expect(l.topOf(1)).toBe(ROW)
  })

  it('a keeper holding nothing still holds nothing', async () => {
    // At the very top with the pointer away from the list: nothing is held.
    const l = await list({ y: null, onRow: false })
    tellKeepersMoved(l.box)
    H[0] = ROW + 200
    l.resize()
    expect(l.box.scrollTop).toBe(0)
    expect(l.topOf(1), 'the rows move with what grew above them').toBe(ROW + 200)
  })
})
