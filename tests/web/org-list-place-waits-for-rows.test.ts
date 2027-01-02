/**
 * The Org list comes back where it was scrolled to (web/src/components/org/OrgChannelList.tsx), also when its rows come
 * in parts: a task written as the page loads is in the store before the list is, so the first rows are one or two, too
 * few to scroll. The place was taken once, from those, and the list stood at its start from then on.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { MemoryRouter } from '../../web/node_modules/react-router-dom/dist/index.js'
import type { ChannelRow } from '../../web/src/components/org/org-channels-model'

const { OrgChannelList } = await import('../../web/src/components/org/OrgChannelList')
const { SELF_MOVE_NOTE_KEY } = await import('../../web/src/utils/self-move')

const ROW = 30, BOX = 300, PLACE = 'walnut.org.place'
const rowOf = (key: string): ChannelRow => ({
  key, kind: key === 'main' ? 'main' : 'project', project: key, name: key, contactTitle: key, isLead: true, counts: { open: 1, running: 0, needsYou: 0, toRead: 0, waiting: 0 }, state: 'quiet', alerts: [], needs: 0, latest: '', lastAt: 0, unread: false,
} as unknown as ChannelRow)
const plots = (from: number, to: number): ChannelRow[] => Array.from({ length: to - from }, (_, i) => rowOf(`plot-${from + i}`))

let root: ReturnType<typeof createRoot>, win: Window & typeof globalThis, wrote: number[]
let local: Map<string, string>, tab: Map<string, string>
const store = (m: Map<string, string>) => ({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) } })
const box = (): HTMLElement => win.document.querySelector('.org-list-scroll')!
const draw = (rows: ChannelRow[]) => act(async () => {
  root.render(createElement(MemoryRouter, null, createElement(OrgChannelList, { main: rowOf('main'), rows, total: rows.length, vps: rows.length, selectedKey: null, query: '', onQuery: () => {}, onSelect: () => {}, onOpenChart: () => {} } as never)))
})
const passes = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

/** web/src/utils/page-visibility.ts listens on the first page of this file. */
let heard: Document | undefined
const shows = (hidden: boolean) => act(async () => {
  Object.defineProperty(win.document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
  heard!.dispatchEvent(new (win as unknown as { Event: typeof Event }).Event('visibilitychange'))
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  win = parseHTML('<!DOCTYPE html><html><body><main></main></body></html>').window as never
  heard ??= win.document
  local = new Map(); tab = new Map(); wrote = []
  let top = 0
  const scrolls = (el: Element) => el.classList.contains('org-list-scroll')
  const tall = (el: Element) => el.querySelectorAll('[data-key]').length * ROW
  Object.defineProperties((win as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype, {
    clientHeight: { configurable: true, get(this: Element) { return scrolls(this) ? BOX : ROW } },
    scrollHeight: { configurable: true, get(this: Element) { return tall(this) } },
    scrollTop: { configurable: true, get(this: Element) { return scrolls(this) ? top : 0 }, set(this: Element, to: number) { top = Math.max(0, Math.min(to, tall(this) - BOX)); wrote.push(top); this.dispatchEvent(new (win as unknown as { Event: typeof Event }).Event('scroll', { bubbles: true })) } },
    getClientRects: { configurable: true, value: () => [{}] },
    getBoundingClientRect: { configurable: true, value(this: Element) { const at = [...win.document.querySelectorAll('.org-list-scroll [data-key]')].indexOf(this); const y = at < 0 ? 0 : at * ROW - top; return { top: y, bottom: y + ROW, height: ROW, left: 0, right: 0, width: 200 } } },
  })
  for (const [k, v] of Object.entries({
    window: win, document: win.document, HTMLElement: (win as unknown as Record<string, unknown>).HTMLElement, Element: (win as unknown as Record<string, unknown>).Element, Node: (win as unknown as Record<string, unknown>).Node, IS_REACT_ACT_ENVIRONMENT: true, localStorage: store(local), sessionStorage: store(tab),
    CSS: { escape: (x: string) => x, supports: () => false }, getComputedStyle: () => ({ overflowY: 'auto', getPropertyValue: () => '' }), matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, MutationObserver: class { observe() {} disconnect() {} takeRecords() { return [] } }, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {}, fetch: async () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
  })) vi.stubGlobal(k, v)
  root = createRoot(win.document.querySelector('main')!)
})
afterEach(async () => { await act(async () => { root.unmount() }); vi.unstubAllGlobals(); vi.useRealTimers() })

it('the first rows are too few to stand there: the place is taken once the rest are in, and the short one is not kept', async () => {
  local.set(PLACE, JSON.stringify({ listTop: 600 }))
  await draw(plots(0, 2))
  expect(box().scrollTop).toBe(0)
  await passes(1_000)
  expect(JSON.parse(local.get(PLACE)!).listTop, 'his place is still the one kept').toBe(600)
  await draw(plots(0, 40))
  expect(box().scrollTop).toBe(600)
  // Once there, rows that come or go move nothing.
  wrote.length = 0
  await draw(plots(0, 39))
  expect(wrote).toEqual([])
})

it('after a move of the page\'s own, the row he read comes back once it is in the list, whatever stands above it by then', async () => {
  local.set(PLACE, JSON.stringify({ listTop: 600 }))
  tab.set(SELF_MOVE_NOTE_KEY, JSON.stringify({ look: { rows: { org: { id: 'plot-20', nth: 0, top: 12 } } } }))
  await draw(plots(20, 22))
  expect(box().scrollTop, 'there, and out of reach').toBe(0)
  await draw([...plots(100, 103), ...plots(0, 40)])
  // Main, three new rows and twenty of the old ones over it.
  expect(box().scrollTop).toBe(24 * ROW - 12)
})

it('he scrolls the list first: it stays where he put it', async () => {
  local.set(PLACE, JSON.stringify({ listTop: 600 }))
  await draw(plots(0, 15))
  await act(async () => { box().dispatchEvent(Object.assign(new (win as unknown as { Event: typeof Event }).Event('wheel', { bubbles: true }), { deltaY: 40 })) })
  box().scrollTop = 90
  wrote.length = 0
  await draw(plots(0, 40))
  expect(wrote).toEqual([])
  await passes(300)
  expect(JSON.parse(local.get(PLACE)!).listTop, 'and that is his place now').toBe(90)
})

it('rows that come long after are not waited for: what he looks at by then stays', async () => {
  local.set(PLACE, JSON.stringify({ listTop: 600 }))
  await draw(plots(0, 15))
  await passes(11_000)
  await draw(plots(0, 16))
  wrote.length = 0
  await draw(plots(0, 40))
  expect(wrote).toEqual([])
})

it('he drags the list by its bar while its rows come: it stays where he put it, and that is his place now', async () => {
  local.set(PLACE, JSON.stringify({ listTop: 600 }))
  await draw(plots(0, 15))
  await passes(3_000)
  // No wheel, touch or key: the list only scrolls.
  await act(async () => { box().scrollTop = 50 })
  await draw(plots(0, 16))
  expect(box().scrollTop).toBe(50)
  await draw(plots(0, 40))
  expect(box().scrollTop).toBe(50)
  await passes(300)
  expect(JSON.parse(local.get(PLACE)!).listTop).toBe(50)
})

it('a place out of reach is written once for each height of the list, and not at all once the wait is over', async () => {
  local.set(PLACE, JSON.stringify({ listTop: 600 }))
  await draw(plots(0, 15))
  wrote.length = 0
  await draw(plots(0, 15)); await draw(plots(0, 15))
  expect(wrote).toEqual([])
  await draw(plots(0, 16))
  expect(wrote).toHaveLength(1)
  await passes(10_100)
  await draw(plots(0, 17))
  expect(wrote).toHaveLength(1)
})

it('the wait counts the time in view: rows that come to a hidden page long after the first still take the place', async () => {
  local.set(PLACE, JSON.stringify({ listTop: 600 }))
  await draw(plots(0, 2))
  await passes(3_000)
  await shows(true)
  await passes(10 * 60_000)
  await draw(plots(0, 15))
  await passes(60_000)
  await shows(false)
  await passes(8_000)
  await draw(plots(0, 40))
  expect(box().scrollTop).toBe(600)
})
