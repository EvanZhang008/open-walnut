/**
 * A card a link brought to the top stays there while its list still draws its cards a few a frame
 * (web/src/components/org/thread-focus.ts, cards-soon.tsx). The titles below a card deep in the list
 * are short, so the first jump can stop short of the top; the cards drawing make the room. 2026-12-11,
 * WebKit on a slow machine: the list filled for longer than the 1.2 s the focus kept aligning, and the
 * card stayed 640 px down (tests/e2e/browser/threads-open-heavy.spec.ts, the deep link).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const g = globalThis as unknown as Record<string, unknown>
const saved: Record<string, unknown> = {}
const GLOBALS = ['window', 'document', 'Event', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'CSS',
  'Node', 'Element', 'HTMLElement', 'navigator', 'IS_REACT_ACT_ENVIRONMENT']
let resized: Array<() => void> = []
let frames: Array<() => void> = []
let doc: Document
let scrollCardToTop: (root: HTMLElement, id: string) => () => void
let focus: typeof import('../../web/src/components/org/thread-focus')

beforeAll(async () => {
  vi.useFakeTimers()
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
  for (const k of GLOBALS) saved[k] = g[k]
  const w = window as unknown as Record<string, unknown>
  Object.assign(g, {
    window, document, Event: w.Event, Node: w.Node, Element: w.Element, HTMLElement: w.HTMLElement,
    navigator: w.navigator ?? { userAgent: 'node' }, IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { cb: () => void; constructor(cb: () => void) { this.cb = cb; resized.push(cb) } observe() {} unobserve() {} disconnect() { resized = resized.filter((c) => c !== this.cb) } },
    requestAnimationFrame: (cb: () => void) => { frames.push(cb); return frames.length },
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ overflowY: 'visible', scrollPaddingTop: '0px', scrollMarginTop: '0px', getPropertyValue: () => '' }),
    CSS: { escape: (v: string) => v },
  })
  doc = document as unknown as Document
  focus = await import('../../web/src/components/org/thread-focus')
  ;({ scrollCardToTop } = focus)
})

afterAll(() => {
  vi.useRealTimers()
  for (const k of GLOBALS) g[k] = saved[k]
})

/** A list with the card asked for, and `soon` stand-ins still to draw; how often the card was aligned. */
function list(soon: number) {
  resized = []
  frames = []
  const root = doc.createElement('div')
  root.innerHTML = `<div class="org-thread" data-thread-id="t1"></div>${'<div class="org-thread is-soon"></div>'.repeat(soon)}`
  doc.body.appendChild(root)
  const card = root.querySelector('[data-thread-id="t1"]') as HTMLElement & { scrollIntoView: () => void }
  let aligned = 0
  card.scrollIntoView = () => { aligned++ }
  const step = () => { const run = frames.splice(0); for (const f of run) f() }
  return { root, aligned: () => aligned, step, resize: () => { for (const r of [...resized]) r() } }
}

describe('a card a link brought to the top', () => {
  it('is aligned again while its list still draws cards, past the usual settle, and let go once all are drawn', () => {
    const l = list(3)
    const stop = scrollCardToTop(l.root, 't1')
    l.step(); l.step()
    expect(l.aligned(), 'aligned two frames after the ask').toBe(1)
    vi.advanceTimersByTime(3_000)
    l.resize()
    expect(l.aligned(), 'the list grows as its cards draw: aligned again').toBe(2)
    for (const s of Array.from(l.root.querySelectorAll('.is-soon'))) s.remove()
    vi.advanceTimersByTime(250)
    l.resize()
    expect(l.aligned(), 'every card drawn: the list is his again').toBe(2)
    stop()
  })

  it('in a list with every card drawn, is let go after the usual settle', () => {
    const l = list(0)
    const stop = scrollCardToTop(l.root, 't1')
    l.step(); l.step()
    vi.advanceTimersByTime(1_300)
    l.resize()
    expect(l.aligned()).toBe(1)
    stop()
  })

  it('a list that never finishes drawing does not hold it for ever', () => {
    const l = list(2)
    const stop = scrollCardToTop(l.root, 't1')
    l.step(); l.step()
    vi.advanceTimersByTime(10_500)
    l.resize()
    expect(l.aligned()).toBe(1)
    stop()
  })

  it('asked by a link (useFocusedThread): its mark goes after its moment, its hold at the top stays while the list draws', async () => {
    resized = []
    frames = []
    let aligned = 0
    const shown: Array<string | null> = []
    const list = [{ id: 't1' }]
    function View({ soon }: { soon: number }) {
      const ref = useRef<HTMLDivElement | null>(null)
      shown.push(focus.useFocusedThread('n1', list, ref, () => {}))
      return createElement('div', { ref },
        createElement('div', { className: 'org-thread', 'data-thread-id': 't1', ref: (el: HTMLElement | null) => { if (el) (el as HTMLElement & { scrollIntoView: () => void }).scrollIntoView = () => { aligned++ } } }),
        ...Array.from({ length: soon }, (_, i) => createElement('div', { key: i, className: 'org-thread is-soon' })))
    }
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    const root = createRoot(host)
    focus.askThreadFocus('n1', 't1')
    await act(async () => { root.render(createElement(View, { soon: 3 })) })
    const step = async () => { await act(async () => { const run = frames.splice(0); for (const f of run) f() }) }
    await step(); await step()
    expect(aligned, 'aligned two frames after the ask').toBe(1)
    expect(shown.at(-1), 'marked').toBe('t1')
    await act(async () => { vi.advanceTimersByTime(3_000) })
    expect(shown.at(-1), 'the mark is over').toBeNull()
    for (const r of [...resized]) r()
    expect(aligned, 'still drawing: the card is held at the top past its mark').toBe(2)
    await act(async () => { root.render(createElement(View, { soon: 0 })) })
    await act(async () => { vi.advanceTimersByTime(250) })
    for (const r of [...resized]) r()
    expect(aligned, 'all drawn: the list is his again').toBe(2)
    await act(async () => { root.unmount() })
  })
})
