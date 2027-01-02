/**
 * A strip of tabs or choices scrolls itself to its picked item (web/src/utils/strip-edges.ts), and does it again after a
 * load. So it is no place a page would lose by moving itself (self-move-page.ts), until the person slides it.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { placedByPick, useStripEdges } from '../../web/src/utils/strip-edges'
import { holdsAt } from '../../web/src/utils/self-move-page'

const ITEM = 80, WIDTH = 200, HELD = 'a scrolled place that does not come back'
let root: ReturnType<typeof createRoot>, doc: Document

function Strip({ picked }: { picked: number }) {
  const ref = useRef<HTMLDivElement | null>(null)
  useStripEdges(ref, '[aria-selected="true"]')
  return createElement('div', { ref, 'data-strip': '' }, Array.from({ length: 6 }, (_, i) => createElement('button', { key: i, 'aria-selected': i === picked }, `Bed ${i}`)))
}
const strip = (): HTMLElement => doc.querySelector('[data-strip]')!
const slide = (to: number): void => { strip().scrollLeft = to; strip().dispatchEvent(new (doc.defaultView as unknown as { Event: typeof Event }).Event('scroll')) }
const draw = async (picked: number): Promise<void> => { await act(async () => { root.render(createElement(Strip, { picked })) }) }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance'] })
  const dom = parseHTML('<!DOCTYPE html><html><body><main></main></body></html>'), at = new WeakMap<Element, number>()
  doc = dom.document as unknown as Document
  const place = (el: Element): number => Array.from(el.parentElement?.children ?? []).indexOf(el) * ITEM
  Object.defineProperties((dom.window as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype, {
    getClientRects: { configurable: true, value: () => [{}] },
    getBoundingClientRect: { configurable: true, value(this: HTMLElement) { const left = this.tagName === 'BUTTON' ? place(this) - this.parentElement!.scrollLeft : 0; return { left, top: 0, bottom: 20, height: 20, width: ITEM } } },
    scrollLeft: { configurable: true, get(this: Element) { return at.get(this) ?? 0 }, set(this: Element, to: number) { at.set(this, to) } },
    scrollTop: { configurable: true, get: () => 0 },
    scrollWidth: { configurable: true, get: () => 6 * ITEM },
    clientWidth: { configurable: true, get: () => WIDTH },
    offsetWidth: { configurable: true, get: () => ITEM },
  })
  for (const [name, value] of Object.entries({
    window: dom.window, document: doc, HTMLElement: (dom.window as unknown as Record<string, unknown>).HTMLElement, IS_REACT_ACT_ENVIRONMENT: true, CSS: { escape: (x: string) => x },
    getComputedStyle: () => ({ overflowY: 'visible' }), localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, ResizeObserver: undefined, MutationObserver: undefined,
  })) vi.stubGlobal(name, value)
  root = createRoot(doc.querySelector('main')!)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('at its pick it holds no page back, also when the page hears of that scroll only once it is shown', async () => {
  await draw(4)
  expect(strip().scrollLeft, 'it scrolled itself').toBeGreaterThan(1)
  expect(placedByPick(strip())).toBe(true)
  expect(holdsAt(doc)).toBeNull()
  vi.advanceTimersByTime(60_000)
  slide(strip().scrollLeft)
  expect(holdsAt(doc)).toBeNull()
})

it('slid by the person it does', async () => {
  await draw(4)
  vi.advanceTimersByTime(1_000)
  slide(90)
  expect(placedByPick(strip())).toBe(false)
  expect(holdsAt(doc)).toBe(HELD)
})

it('a strip that is not put at a pick does', async () => {
  await draw(4)
  const other = doc.createElement('div')
  doc.querySelector('main')!.after(other)
  other.scrollLeft = 90
  expect(holdsAt(doc)).toBe(HELD)
})
