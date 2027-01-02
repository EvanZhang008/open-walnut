/**
 * When an answer on the lighter card is cut, and what never changes it while he looks (web/src/components/org/thread-light-opening.tsx;
 * threads_light_card): one still being written stays whole as it ends, one read as he looks stays as it stood, one handled is whole, one
 * drawn again in the same moment keeps its cut, and what he opened is open when he comes back. Real mounts over a page of made-up heights.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement, useLayoutEffect } from '../../web/node_modules/react/index.js'

vi.hoisted(() => {
  const m = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)) }, removeItem: (k: string) => { m.delete(k) }, clear: () => m.clear(), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size } } })
})
let line = 20, wide = 600
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>'), g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, Element: (dom.window as unknown as { Element: unknown }).Element, HTMLElement: dom.window.HTMLElement, MutationObserver: class { observe() {} disconnect() {} }, IS_REACT_ACT_ENVIRONMENT: true })
  g.getComputedStyle = () => ({ lineHeight: `${line}px` })
  // Each block says how many lines it is; one out of sight has no height.
  ;(dom.window.HTMLElement.prototype as unknown as { getBoundingClientRect: unknown }).getBoundingClientRect = function (this: HTMLElement) {
    const before = [...(this.parentElement?.children ?? [])], high = (e: Element) => Number(e.getAttribute('data-lines') ?? 0) * line
    const top = before.slice(0, before.indexOf(this)).reduce((y, e) => y + high(e), 0)
    return { top, bottom: top + high(this), width: wide, height: high(this), left: 0, right: 600 }
  }
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { LightOpening } = await import('../../web/src/components/org/thread-light-opening')
const { LongAnswers, LongAnswersOf, OPENED, cutKnown, openFor } = await import('../../web/src/components/org/long-answer')
const { viewKey } = await import('../../web/src/utils/view-memory')

const TEXT = `The answer.\n\n${'More words about the bench. '.repeat(20)}`
const read = { status: 'read', acks: [{ id: '1 A1', at: 'x' }], own: { id: '1 A1', at: 'x' }, reply: { id: 'rp-1', at: 'x' } }
const done = { ...read, status: 'acknowledged', acks: [] }
type Shape = { each?: object; live?: boolean; key?: string; text?: string; box?: string }
let root: ReturnType<typeof createRoot>, host: HTMLElement, of: InstanceType<typeof LongAnswers>
const words = createElement('div', { 'data-agent-text': 'true' }, createElement('p', { 'data-lines': 2 }, 'The answer.'), createElement('p', { 'data-lines': 3 }, 'Why it is so.'), createElement('p', { 'data-lines': 6 }, 'All the rest.'))
const draw = (s: Shape | null) => act(async () => {
  root.render(createElement(LongAnswersOf.Provider, { value: of }, s && createElement(LightOpening as never, { key: s.key ?? 'a', t: { id: 'th-1' }, box: s.box ?? 'tm-1', each: s.each ?? read, p: { text: s.text ?? TEXT, at: 'x' }, live: !!s.live }, words)))
})
const out = () => [...host.querySelectorAll('p')].filter((p) => (p as HTMLElement).hidden).map((p) => p.textContent)
const more = () => host.querySelector('button')
const press = () => act(async () => { more()!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
/** Nothing draws it any more: its cut is let go, a moment after its last drawing. */
const left = () => vi.waitFor(() => { expect(cutKnown('th-1\nrp-1\nx')).toBeUndefined() })
const kept = () => localStorage.getItem(viewKey(OPENED.page, OPENED.name)) ?? ''
const SHUT = ['Why it is so.', 'All the rest.']

beforeEach(() => { line = 20; wide = 600; localStorage.clear(); of = new LongAnswers('th-1'); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => { await act(async () => { root.unmount() }); host.remove(); await left() })

describe('a long answer he has not read', () => {
  it('shows its opening from its first draw, and says he has not opened it', async () => {
    await draw({})
    expect(out()).toEqual(SHUT)
    expect(more()!.textContent).toBe('9 more lines')
    expect(more()!.getAttribute('aria-expanded')).toBe('false')
    expect([...of.unopened]).toEqual(['rp-1'])
  })
  it('drawn on a page out of sight, it is cut as that page comes in: the blocks and the room of the key before the paint, the key after', async () => {
    const g = globalThis as unknown as { ResizeObserver?: unknown }, seen: Array<() => void> = []
    g.ResizeObserver = class { constructor(fn: () => void) { seen.push(fn) } observe() {} unobserve() {} disconnect() { seen.length = 0 } }
    try {
      wide = 0
      await draw({})
      expect([out(), more()]).toEqual([[], null])
      wide = 600
      const room = () => host.querySelector('.light-opening')!.hasAttribute('data-key-room')
      await act(async () => { seen[0]!(); expect([out(), more(), room()], 'in the callback React draws nothing').toEqual([SHUT, null, true]) })
      expect([out(), more()!.textContent, room()]).toEqual([SHUT, '9 more lines', false])
    } finally { delete g.ResizeObserver }
  })
  it('a wider page, a read, and other words of its card change nothing of it', async () => {
    await draw({})
    line = 5
    await draw({ each: done })
    expect(out()).toEqual(SHUT)
    expect(more()!.textContent).toBe('9 more lines')
    expect(of.unopened.size, 'read by his own press').toBe(0)
  })
  it('drawn again in the same moment (its card goes to another group), read by then, it keeps its cut', async () => {
    await draw({})
    await draw({ key: 'b', each: done })
    expect(out()).toEqual(SHUT)
  })
  it('his press shows it whole; shut again it is one he has opened; and it is as he left it when he comes back', async () => {
    await draw({})
    await press()
    expect([out(), more()!.textContent, of.unopened.size]).toEqual([[], 'Show less', 0])
    expect(kept()).toContain('rp-1')
    await draw(null)
    await left()
    await draw({})
    expect([out(), more()!.textContent]).toEqual([[], 'Show less'])
    await press()
    expect([out(), of.unopened.size]).toEqual([SHUT, 0])
  })
  it('once he read it and left, it is no more one he opened', async () => {
    await draw({})
    await press()
    await draw({ each: done })
    expect(out(), 'while he looks it stays open').toEqual([])
    await draw(null)
    await left()
    await vi.waitFor(() => { expect(kept()).not.toContain('rp-1') })
    await draw({})
    expect(out()).toEqual(SHUT)
  })
})

describe('whole', () => {
  it('while it is written, and as it ends: the same place, or a new one in its box', async () => {
    await draw({ live: true, each: { acks: [] } })
    await draw({})
    expect([out(), more()]).toEqual([[], null])
    await draw({ key: 'b' })
    expect([out(), more()]).toEqual([[], null])
    expect([...of.whole], 'a press on the whole card reads it').toEqual(['rp-1'])
    await draw({ key: 'c', box: 'tm-2', each: { ...read, reply: { id: 'rp-2', at: 'x' } } })
    expect(out(), 'one in another box is cut').toEqual(SHUT)
  })
  it('one he handled before, a short one, and one that asks him', async () => {
    for (const s of [{ each: done }, { text: 'The answer.' }, { each: { ...read, ask: 'Which?' } }]) {
      await draw({ ...s, key: JSON.stringify(s) })
      expect([out(), more()], JSON.stringify(s)).toEqual([[], null])
      await draw(null)
    }
  })
})

describe('found by a search', () => {
  const find = (word: string, done: Set<string>) => act(async () => { openFor(host, (b) => (b.textContent ?? '').includes(word), done) })
  it('opened once for the words he searched, never as one he opened; his Show less stands', async () => {
    const done = new Set<string>()
    await draw({})
    await find('rest', done)
    expect([out(), more()!.textContent, [...of.unopened], [...of.whole], kept()]).toEqual([[], 'Show less', ['rp-1'], [], ''])
    await press()
    expect([out(), [...of.unopened], kept()], 'shut again, he still has not opened it').toEqual([SHUT, ['rp-1'], ''])
    await find('rest', done)
    expect(out(), 'the next pass over the same words').toEqual(SHUT)
    await find('rest', new Set())
    expect(out(), 'other words').toEqual([])
    await press()
    await press()
    expect([out(), of.unopened.size], 'his own press opens it').toEqual([[], 0])
    expect(kept()).toContain('rp-1')
  })
  it('one he had open is as he turned it, whatever the search finds in it', async () => {
    const done = new Set<string>()
    await draw({})
    await press()
    await find('rest', done)
    await press()
    await find('rest', done)
    expect([out(), of.unopened.size]).toEqual([SHUT, 0])
  })
})

// Counted, not timed (2026-12-28): a list of 400 cards, 100 of them with a long answer.
describe('what they ask of the page', () => {
  it('a long one is measured once, as it is first drawn, a short one never; a read that changes nothing and a new width ask nothing', async () => {
    const asked = { box: 0, style: 0, query: 0 }, El = HTMLElement.prototype as unknown as Record<string, (...a: unknown[]) => unknown>
    const names = ['getBoundingClientRect', 'querySelector', 'querySelectorAll'] as const, real = names.map((n) => El[n]!), style = globalThis.getComputedStyle
    names.forEach((n, i) => { El[n] = function (this: unknown, ...a: unknown[]) { asked[i ? 'query' : 'box']++; return real[i]!.apply(this, a) } })
    globalThis.getComputedStyle = ((...a: Parameters<typeof style>) => { asked.style++; return style(...a) }) as typeof style
    const cards = Array.from({ length: 400 }, (_, i) => new LongAnswers(`th-${i}`)), long = (i: number) => i % 4 === 0
    const list = (more: object) => act(async () => {
      root.render(cards.map((card, i) => createElement(LongAnswersOf.Provider, { key: i, value: card }, createElement(LightOpening as never, { t: { id: card.thread, ...more }, box: 'tm-1', each: { ...read, reply: { id: `rp-${i}`, at: 'x' } }, p: { text: long(i) ? TEXT : 'The answer.', at: 'x' }, live: false }, words))))
    })
    try {
      await list({})
      expect(cards.filter((c) => c.unopened.size).length).toBe(100)
      // Three blocks each: its own width, its top and each block's end; its line; its blocks, twice, and what each one holds.
      expect(asked).toEqual({ box: 100 * 5, style: 100, query: 100 * 5 })
      const first = { ...asked }
      await list({ updatedAt: 'y' })
      line = 5
      await act(async () => { window.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('resize')) })
      expect(asked).toEqual(first)
    } finally { names.forEach((n, i) => { El[n] = real[i]! }); globalThis.getComputedStyle = style; await act(async () => { root.render(null) }) }
  })
  it('those that come in together are all read before any is written, beside parts that write as they come in, and so on a page that comes in', async () => {
    // Every place read (R) and every block put out of sight or mark set (W), in their order. A turn from W to R lays the page out again.
    const El = HTMLElement.prototype as unknown as Record<string, (...a: unknown[]) => unknown>, box = El.getBoundingClientRect!, mark = El.toggleAttribute!
    const hidden = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'hidden') ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(HTMLElement.prototype), 'hidden')!
    let did = ''
    El.getBoundingClientRect = function (this: unknown) { did += 'R'; return box.call(this) }
    El.toggleAttribute = function (this: unknown, ...a: unknown[]) { did += 'W'; return mark.apply(this, a) }
    Object.defineProperty(HTMLElement.prototype, 'hidden', { configurable: true, get() { return hidden.get!.call(this) }, set(v: boolean) { did += 'W'; hidden.set!.call(this, v) } })
    const turns = () => (did.match(/WR/g) ?? []).length
    const Writes = () => { useLayoutEffect(() => { did += 'W' }, []); return null }
    const g = globalThis as unknown as { ResizeObserver?: unknown }, came: Array<() => void> = []
    g.ResizeObserver = class { constructor(fn: () => void) { came.push(fn) } observe() {} unobserve() {} disconnect() {} }
    const cards = Array.from({ length: 20 }, (_, i) => new LongAnswers(`th-${i}`))
    const list = () => act(async () => {
      root.render(cards.map((card, i) => createElement(LongAnswersOf.Provider, { key: i, value: card }, createElement(LightOpening as never, { t: { id: card.thread }, box: 'tm-1', each: { ...read, reply: { id: `rp-${i}`, at: 'x' } }, p: { text: TEXT, at: 'x' }, live: false }, words), createElement(Writes))))
    })
    try {
      await list()
      expect(cards.filter((c) => c.unopened.size).length).toBe(20)
      expect(turns(), 'one layout for all, after what came in with them wrote').toBe(1)
      await act(async () => { root.render(null) })
      await vi.waitFor(() => { expect(cutKnown('th-0\nrp-0\nx')).toBeUndefined() })
      wide = 0
      await list()
      expect(cards.filter((c) => c.unopened.size).length).toBe(0)
      wide = 600
      did = ''
      await act(async () => { expect(came, 'one watch for all of them').toHaveLength(1); came[0]!(); expect(out()).toHaveLength(40) })
      expect(turns()).toBe(0)
    } finally { El.getBoundingClientRect = box; El.toggleAttribute = mark; Object.defineProperty(HTMLElement.prototype, 'hidden', hidden); delete g.ResizeObserver; await act(async () => { root.render(null) }) }
  })
})
