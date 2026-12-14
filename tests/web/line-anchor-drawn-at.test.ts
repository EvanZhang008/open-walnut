/**
 * A chat box's line anchor (web/src/components/sessions/useLineAnchor.ts) reads the size and place
 * the box was drawn at after the frame's layout (web/src/utils/after-layout.ts), not in the effect
 * that runs inside the commit drawing it: there those reads laid the whole new page out before the
 * frame did (2026-12-13, an Org page visited again). Whichever comes first, that read, the frame's
 * first read of the anchor or the box's own observer, takes the size and the place together: a
 * resize compares the scroll with the place the box was drawn at, never with none.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'
import { useLineAnchor, type LineAnchorDoor } from '../../web/src/components/sessions/useLineAnchor'

const g = globalThis as unknown as Record<string, unknown>
const saved: Record<string, unknown> = {}
const GLOBALS = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'ResizeObserver',
  'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT', 'Event']
let doc: Document
let observers: Array<{ cb: ResizeObserverCallback; els: Element[] }> = []

class HeldResizeObserver {
  private o: { cb: ResizeObserverCallback; els: Element[] }
  constructor(cb: ResizeObserverCallback) { this.o = { cb, els: [] }; observers.push(this.o) }
  observe(el: Element) { if (!this.o.els.includes(el)) this.o.els.push(el) }
  unobserve(el: Element) { this.o.els = this.o.els.filter((e) => e !== el) }
  disconnect() { observers = observers.filter((o) => o !== this.o) }
}

/** The box's own observer delivers (and no other: frames, and so the read after the layout, wait). */
const deliverTo = async (el: Element) => {
  await act(async () => {
    for (const o of [...observers]) if (o.els.includes(el)) o.cb([{ target: el }] as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver)
  })
}

beforeAll(() => {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
  for (const k of GLOBALS) saved[k] = g[k]
  const w = window as unknown as Record<string, unknown>
  Object.assign(g, {
    window, document, navigator: w.navigator ?? { userAgent: 'node' },
    HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, MutationObserver: w.MutationObserver, Event: w.Event,
    ResizeObserver: HeldResizeObserver,
    // Frames are held: nothing the hook or the helper asks of a frame runs here.
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  doc = document as unknown as Document
})

afterAll(() => {
  for (const k of GLOBALS) g[k] = saved[k]
})

describe('a chat box line anchor', () => {
  // The box's layout, as the test sets it; its reads counted, its scroll writes logged.
  const box = { width: 600, height: 400, top: 300, scrollHeight: 2000 }
  let reads = 0
  let writes: number[] = []
  let root: Root | null = null
  let at: HTMLElement
  const atBottom = { current: false }
  let door: LineAnchorDoor | null = null

  function Chat() {
    const ref = useRef<HTMLDivElement | null>(null)
    door = useLineAnchor({ containerRef: ref, isAtBottom: atBottom, shown: null, selectionActive: () => false })
    return createElement('div', {
      className: 'session-history',
      ref: (el: HTMLDivElement | null) => {
        ref.current = el
        if (!el || Object.getOwnPropertyDescriptor(el, 'clientWidth')) return
        const read = (v: () => number) => ({ configurable: true, get: () => { reads++; return v() } })
        Object.defineProperties(el, {
          clientWidth: read(() => box.width),
          clientHeight: read(() => box.height),
          scrollHeight: read(() => box.scrollHeight),
          scrollTop: { configurable: true, get: () => { reads++; return box.top }, set: (v: number) => { writes.push(v); box.top = v } },
        })
      },
    })
  }
  const chat = () => at.querySelector('.session-history') as Element

  afterEach(async () => {
    const r = root; root = null
    if (r) await act(async () => { r.unmount() })
    at?.remove()
  })

  it('reads nothing in the commit that draws it, and a resize after its own first delivery is judged from the place it was drawn at', async () => {
    Object.assign(box, { width: 600, height: 400, top: 300, scrollHeight: 2000 })
    atBottom.current = false
    reads = 0; writes = []
    at = doc.createElement('div'); doc.body.appendChild(at)
    const r = createRoot(at); root = r
    await act(async () => { r.render(createElement(Chat)) })
    expect(reads, 'nothing read in its commit').toBe(0)

    // The box's own first delivery comes before the read after the layout (that read waits for a
    // frame here): it takes the box's size and place, mid-history at 300.
    await deliverTo(chat())
    // Narrower, the box's end moves above where it sat: the resize clamps it to its new end, and the
    // clamp's scroll says "at the end" (WebKit dispatches it first). The box did not follow its end, so
    // it is not sent there.
    Object.assign(box, { width: 500, scrollHeight: 650, top: 250 })
    atBottom.current = true
    await deliverTo(chat())
    expect(writes, 'not sent to its end by the clamp\'s echo').toEqual([])
  })

  it('a hold that scrolls the box before its first read is taken with the scroll it left, not added to no read', async () => {
    Object.assign(box, { width: 600, height: 400, top: 300, scrollHeight: 2000 })
    atBottom.current = false
    reads = 0; writes = []
    at = doc.createElement('div'); doc.body.appendChild(at)
    const r = createRoot(at); root = r
    await act(async () => { r.render(createElement(Chat)) })
    // Another hold (the reader anchor, a layer release) scrolls the box by 24 px and says so, before
    // anything was read: there is no read to move by 24 (it was once -1 + 24 = 23, a place the box
    // never stood at).
    box.top = 324
    door!.held(24)
    // The box's own first delivery takes its size and place: 324.
    await deliverTo(chat())
    // Narrower, clamped below that place to its new end, the clamp's scroll saying "at the end": a
    // clamp of a box mid-history, so it is not sent to its end.
    Object.assign(box, { width: 500, scrollHeight: 650, top: 250 })
    atBottom.current = true
    await deliverTo(chat())
    expect(writes, 'not sent to its end by the clamp\'s echo').toEqual([])
  })
})
