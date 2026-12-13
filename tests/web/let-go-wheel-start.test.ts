/**
 * His wheel in a Threads list is judged where it began, before it scrolled anything
 * (web/src/components/org/let-go-input.ts, cardsWhereWheelBegan). Chromium reads a wheel's target once the
 * list has scrolled under the pointer, so before (2026-12-12, the every-press news case at 800 px) a 40 px
 * wheel down that began 36 px above a held card was read inside it, and the card he did not touch was
 * never let go. Real React on a DOM; the boxes' places are given by hand. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const { useLetGoOnInput } = await import('../../web/src/components/org/let-go-input')

const seen: string[][] = []
function Hold({ on }: { on: boolean }) {
  useLetGoOnInput(on, (inside) => { seen.push([...inside].sort()) })
  return null
}

const rect = (top: number, height: number, left = 0, width = 400) =>
  ({ top, bottom: top + height, left, right: left + width, height, width, x: left, y: top, toJSON: () => ({}) }) as DOMRect
/**
 * The list's scroller (its view from y 100 to 500), the list in it, and two cards: the rose bed's card
 * (y 200 to 300 at scrollTop 0) and the held one, the bean poles, right under it (y 300 to 400).
 * Each box's place reads the scroller's scrollTop, as a real layout would.
 */
function listOf() {
  const scroller = document.createElement('div')
  ;(scroller as unknown as { scrollTop: number; scrollLeft: number }).scrollTop = 0
  ;(scroller as unknown as { scrollLeft: number }).scrollLeft = 0
  const list = document.createElement('ul'); list.setAttribute('data-testid', 'org-threads')
  scroller.appendChild(list)
  const at = (el: Element, top: number, height: number) => {
    ;(el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => rect(top - scroller.scrollTop, height)
  }
  ;(scroller as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => rect(100, 400)
  at(list, 100, 600)
  const card = (id: string, top: number) => {
    const li = document.createElement('li'); li.setAttribute('data-testid', 'org-thread'); li.setAttribute('data-thread-id', id)
    const text = document.createElement('p'); li.appendChild(text); list.appendChild(li); at(li, top, 100)
    return text
  }
  const roses = card('th-roses', 200)
  const beans = card('th-beans', 300)
  document.body.appendChild(scroller)
  return { scroller, list, roses, beans }
}
const W = () => document.defaultView as unknown as { Event: typeof Event }
/** A wheel at (x, y) whose target is `target`, the element under the point when the engine read it. */
function wheel(target: Element, x: number, y: number) {
  const e = new (W().Event)('wheel', { bubbles: true })
  Object.assign(e, { clientX: x, clientY: y, deltaY: 40 })
  act(() => { target.dispatchEvent(e) })
}
/** The scroll a box did, told the way the engine tells it, after the input (linkedom has no capture: it bubbles). */
function scrollEvent(box: Element) { act(() => { box.dispatchEvent(new (W().Event)('scroll', { bubbles: true })) }) }

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.requestAnimationFrame = (f: () => void) => { f(); return 1 }
  g.cancelAnimationFrame = () => {}
})
beforeEach(() => { seen.length = 0 })
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
})
async function arm() {
  const host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(h(Hold, { on: true })) })
}

describe('his wheel is judged where it began, before the list scrolled', () => {
  it('a wheel that began over the card above, read after the list scrolled the held card under it: not inside the held card', async () => {
    const { scroller, roses, beans } = listOf()
    await arm()
    // He points at y 264, on the rose bed's card, 36 px above the bean poles' card; his 40 px wheel scrolls
    // the list first, so the bean poles' card (now 260 to 360) is under the pointer when the wheel is read.
    ;(scroller as unknown as { scrollTop: number }).scrollTop = 40
    expect(roses.closest('[data-thread-id]')!.getBoundingClientRect().top, 'the rose bed\'s card scrolled up with the list').toBe(160)
    wheel(beans, 200, 264)
    expect(seen, 'read where his wheel began: in the rose bed\'s card only').toEqual([['th-roses']])
  })

  it('a wheel that began inside the held card stays inside it', async () => {
    const { scroller, beans } = listOf()
    await arm()
    ;(scroller as unknown as { scrollTop: number }).scrollTop = 40
    // He points at y 330, in the bean poles' card (300 to 400); after the scroll it is at 260 to 360, still under him.
    wheel(beans, 200, 330)
    expect(seen).toEqual([['th-beans']])
  })

  it('once the scroll is told, the next wheel is read where the list now stands', async () => {
    const { scroller, beans } = listOf()
    await arm()
    ;(scroller as unknown as { scrollTop: number }).scrollTop = 40
    scrollEvent(scroller)
    // No scroll since that event: the target the engine read is where he is (the bean poles' card at 260 to 360).
    wheel(beans, 200, 300)
    expect(seen).toEqual([['th-beans']])
  })

  it('a wheel that began above the list, read once the list scrolled under it: no input in the list', async () => {
    const { scroller, list } = listOf()
    await arm()
    // The scroller's view starts at y 50 here, with room above the list (at y 100). He points at y 90, above
    // the list; his 40 px wheel scrolls it up to y 60, so the list itself is under the pointer when it is read.
    ;(scroller as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => rect(50, 450)
    ;(scroller as unknown as { scrollTop: number }).scrollTop = 40
    wheel(list, 200, 90)
    expect(seen, 'no input in a Threads list: nothing let go').toEqual([])
  })
})
