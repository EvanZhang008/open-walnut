/**
 * A list never stands past its content (web/src/hooks/useScrollAnchor.ts, scroll-anchor.ts rowInSight).
 *
 * The keeper makes room under a list so that the row he sees stays where it is when the list gets
 * shorter. 2026-12-25, two walks left the whole list out of the view, blank until he scrolled:
 *  - 1568 px: he read a card thousands of px below its top and pressed Tree. The card is one line there,
 *    and the keeper held that line at the card's old top, far above the view, with 17,100 px of room;
 *  - 390 px: he pressed Unsnooze on the last card and it went to another group. The card before it holds
 *    the place, and it stood behind the bar over the list, with 641 of the view's 676 px as room.
 * Room is made for a row he sees only. Mounted for real (linkedom and the web app's own React) on a
 * laid-out list.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const VIEW = 700
const BAR = 114
const S = { top: 0 }
const px = (v: string | undefined) => Number.parseFloat(v ?? '') || 0
const isBox = (el: Element) => el.hasAttribute('data-box')
const heightOf = (el: Element) => Number(el.getAttribute('data-h'))
const kidsOf = (box: Element) => Array.from(box.children)
const contentOf = (box: Element) => kidsOf(box).reduce((n, k) => n + heightOf(k), 0)
const maxOf = (box: HTMLElement) => Math.max(0, px(box.style.paddingTop) + contentOf(box) + px(box.style.paddingBottom) - VIEW)
/** As a browser: a list that got shorter leaves the box at the new end of its range. */
const scrolled = (box: HTMLElement) => (S.top = Math.min(S.top, maxOf(box)))
const topOf = (el: Element) => {
  const box = el.closest('[data-box]') as HTMLElement
  let top = px(box.style.paddingTop)
  for (const k of kidsOf(box)) { if (k === el) break; top += heightOf(k) }
  return top - scrolled(box)
}

{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  for (const k of ['Node', 'Element', 'HTMLElement', 'Event', 'MutationObserver']) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
  g.getComputedStyle = (el: HTMLElement) => ({ paddingTop: el.style?.paddingTop || '0px', paddingBottom: el.style?.paddingBottom || '0px', position: 'static', overflowY: 'auto' })
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = () => 0
  g.cancelAnimationFrame = () => {}
  const proto = (dom.window as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype
  // linkedom's compareDocumentPosition orders nodes by depth, not by the tree: the order of two siblings is put in its place.
  Object.assign(g.Node as object, { DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 })
  ;(g.Node as { prototype: { compareDocumentPosition: (o: Node) => number } }).prototype.compareDocumentPosition = function (this: Node, other: Node) {
    const kids = Array.from(this.parentNode?.childNodes ?? [])
    return kids.indexOf(this as ChildNode) < kids.indexOf(other as ChildNode) ? 4 : 2
  }
  Object.defineProperty(proto, 'scrollTop', { configurable: true, get(this: HTMLElement) { return isBox(this) ? scrolled(this) : 0 }, set(this: HTMLElement, v: number) { if (isBox(this)) S.top = Math.max(0, Math.min(maxOf(this), v)) } })
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return isBox(this) ? maxOf(this) + VIEW : 0 } })
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: HTMLElement) { return isBox(this) ? VIEW : 0 } })
  Object.assign(proto, {
    getBoundingClientRect(this: HTMLElement) {
      const [top, height] = isBox(this) ? [0, VIEW] : this.closest('[data-box]') ? [topOf(this), heightOf(this)] : [0, 0]
      return { top, bottom: top + height, left: 0, right: 400, width: 400, height, x: 0, y: top }
    },
    getClientRects(this: HTMLElement) { return this.isConnected ? [{}] : [] },
  })
}
const { useScrollAnchor } = await import('../../web/src/hooks/useScrollAnchor')
const { rowInSight } = await import('../../web/src/hooks/scroll-anchor')

type Row = [key: string, height: number]
let reads: string | null = null
/** The list as a Threads list is held: `reads` is the card he reads, a bar covers the first px of what he sees. */
function List({ rows, form }: { rows: Row[]; form: string }) {
  const ref = useRef<HTMLElement | null>(null)
  useScrollAnchor(ref, '.card', false, () => (reads ? ref.current?.querySelector(`[data-k="${reads}"]`) ?? null : null), (r) => r.getAttribute('data-k'), () => true, true, undefined, undefined, undefined, () => ({ top: BAR, bottom: VIEW }))
  // Another form draws every row as a new element, as the Tree does with the cards of the List.
  return createElement('div', { ref, 'data-box': '' }, rows.map(([k, h]) => createElement('div', { key: `${form}-${k}`, 'data-k': k, 'data-h': h, className: 'card' })))
}

let root: ReturnType<typeof createRoot> | null = null
const mount = (rows: Row[], form = 'list') => {
  root ??= createRoot(document.body.appendChild(document.createElement('div')))
  act(() => root!.render(createElement(List, { rows, form })))
}
const box = () => document.querySelector('[data-box]') as HTMLElement
const at = (k: string) => topOf(document.querySelector(`[data-k="${k}"]`)!)
const scrollTo = (top: number) => { S.top = top; act(() => { box().dispatchEvent(new Event('scroll')) }) }
const listEnd = () => { const b = box(); return px(b.style.paddingTop) + contentOf(b) - b.scrollTop }
afterEach(() => { act(() => root?.unmount()); root = null; S.top = 0; reads = null; document.body.innerHTML = '' })

describe('the list never stands past its content', () => {
  it('a card read far below its top and drawn again as one line of a short list: the list is in view', () => {
    reads = 'b'
    mount([['a', 1900], ['b', 6000], ['c', 4000]])
    scrollTo(4866)
    expect(at('b'), 'its top is far above the view').toBe(1900 - 4866)
    mount([['a', 40], ['b', 40], ['c', 40]], 'tree')
    expect(at('a')).toBe(0)
    expect(listEnd()).toBe(120)
    expect(box().style.paddingBottom || '0px').toBe('0px')
  })

  it('the last card goes to another group and the one before it is behind the bar: the end of the list is at the end of the view', () => {
    reads = 'last'
    const above: Row[] = [['a', 3000], ['before', 500]]
    mount([...above, ['last', 660], ['foot', 60]])
    scrollTo(3420)
    expect(at('before') + 500, 'the card before it ends behind the bar').toBeLessThan(BAR)
    mount([['last', 660], ...above, ['foot', 60]])
    expect(listEnd()).toBe(VIEW)
    expect(box().style.paddingBottom || '0px').toBe('0px')
  })

  it('a card he sees stays where it is, with room under it', () => {
    reads = 'last'
    const above: Row[] = [['a', 3000], ['before', 500]]
    mount([...above, ['last', 660]])
    scrollTo(3300)
    const was = at('before')
    expect(was + 500).toBeGreaterThan(BAR + 24)
    mount(above)
    expect(at('before')).toBe(was)
    expect(box().style.paddingBottom).toBe('500px')
  })

  it('the room there is stays through a redraw with a row held behind the bar', () => {
    reads = 'last'
    const left: Row[] = [['a', 3000], ['line', 60], ['before', 300]]
    mount([...left, ['last', 660]])
    scrollTo(2980)
    mount(left)
    const was = at('before')
    expect(box().style.paddingBottom).toBe('320px')
    // He is not at the list now: the first row whole in the box holds the place, and the bar covers it.
    reads = null
    expect(at('line') + 60).toBeLessThan(BAR)
    for (let i = 0; i < 3; i++) mount(left)
    expect(at('before')).toBe(was)
  })
})

describe('a row in sight', () => {
  const sight = { top: 114, bottom: 700 }
  it('shows a line of it under the bar and above the end of the view', () => {
    expect(rowInSight(-400, 600, sight)).toBe(true)
    expect(rowInSight(-400, 530, sight)).toBe(false)
    expect(rowInSight(690, 300, sight)).toBe(false)
    expect(rowInSight(660, 300, sight)).toBe(true)
  })
  it('lower than a line, the whole of it', () => {
    expect(rowInSight(114, 12, sight)).toBe(true)
    expect(rowInSight(110, 12, sight)).toBe(false)
  })
})
