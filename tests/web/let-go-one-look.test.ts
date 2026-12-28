/**
 * His wheel costs a Threads list one look at most, however many parts of the page wait for his next input
 * and however many cards it has (web/src/components/org/let-go-input.ts). 2026-12-28, a list of 44 long
 * cards: every part that waited had listeners of its own, and each of them read the scroll offset of every
 * box over the list (a layout of the page) and the place of every card, at every wheel, 14% of the scroll.
 * One of them, the rule of the very top, waits all the time and reads no card at all.
 *
 * What is counted is what the page is asked, never how long it took. Real React on a DOM; invented garden data.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const { useLetGoOnInput } = await import('../../web/src/components/org/let-go-input')
const { useShowsNewAtTop } = await import('../../web/src/components/org/shows-new-at-top')

const asked = { places: 0, offsets: 0, lists: 0 }
const told: string[][] = []
function Holds({ id }: { id: number }) {
  useLetGoOnInput(true, (inside) => { told.push([String(id), ...inside]) })
  return null
}
function VeryTop() {
  useShowsNewAtTop(true, useRef(document.querySelector('[data-testid="org-threads"]') as unknown as HTMLElement))
  return null
}

const rect = (top: number, height: number) =>
  ({ top, bottom: top + height, left: 0, right: 400, height, width: 400, x: 0, y: top, toJSON: () => ({}) }) as DOMRect

/** A list of `n` cards in a box that scrolls, every question the page is asked about them counted. */
function listOf(n: number) {
  const scroller = document.createElement('div')
  let scrollTop = 0
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => { asked.offsets++; return scrollTop }, set: (v: number) => { scrollTop = v } })
  const list = document.createElement('ul'); list.setAttribute('data-testid', 'org-threads')
  scroller.appendChild(list)
  const place = (el: Element, top: number, height: number) => {
    ;(el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => { asked.places++; return rect(top - scrollTop, height) }
  }
  place(list, 0, n * 100)
  const all = list.querySelectorAll.bind(list)
  ;(list as unknown as { querySelectorAll: (q: string) => unknown }).querySelectorAll = (q) => { asked.lists++; return all(q) }
  for (let i = 0; i < n; i++) {
    const li = document.createElement('li'); li.setAttribute('data-testid', 'org-thread'); li.setAttribute('data-thread-id', `th-${i}`)
    list.appendChild(li); place(li, i * 100, 100)
  }
  document.body.appendChild(scroller)
  return { scroller, list }
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
  g.getComputedStyle = () => ({ overflowY: 'visible' })
  g.requestAnimationFrame = (f: () => void) => { f(); return 1 }
  g.cancelAnimationFrame = () => {}
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
})

/** What ten wheels ask of a page of `cards` cards with `holders` parts that keep a card, beside the rule of the very top. */
async function tenWheels(cards: number, holders: number) {
  const { scroller, list } = listOf(cards)
  const host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(h('div', null, h(VeryTop), ...Array.from({ length: holders }, (_, i) => h(Holds, { key: i, id: i })))) })
  Object.assign(asked, { places: 0, offsets: 0, lists: 0 })
  told.length = 0
  const { Event } = document.defaultView as unknown as { Event: typeof globalThis.Event }
  for (let i = 0; i < 10; i++) {
    ;(scroller as unknown as { scrollTop: number }).scrollTop = (i + 1) * 20
    const wheel = Object.assign(new Event('wheel', { bubbles: true }), { clientX: 50, clientY: 150, deltaY: 20 })
    act(() => { list.children[2]!.dispatchEvent(wheel) })
    act(() => { scroller.dispatchEvent(new Event('scroll', { bubbles: true })) })
  }
  const out = { ...asked, told: told.length }
  await act(async () => { root!.unmount() }); root = null
  document.body.innerHTML = ''
  return out
}

describe('his wheel over a Threads list asks the page as little as what waits for it needs', () => {
  it('with no card kept for him it asks nothing at all, however long the list', async () => {
    expect(await tenWheels(40, 0)).toEqual({ places: 0, offsets: 0, lists: 0, told: 0 })
  })

  it('with cards kept, all who wait share one look: five ask the page no more than one does, and each is told', async () => {
    const one = await tenWheels(40, 1), five = await tenWheels(40, 5)
    expect(one.told).toBe(10)
    expect(five.told).toBe(50)
    expect({ ...five, told: 0 }).toEqual({ ...one, told: 0 })
  })
})
