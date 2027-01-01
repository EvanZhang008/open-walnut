/**
 * A chat box's reading place (web/src/components/sessions/useReadingPlace.ts) reads the box's first
 * scroll top once the frame has laid the page out (web/src/utils/after-layout.ts), not as the page is
 * shown: that effect runs before the frame on a switch, and its read laid out the whole page the
 * switch drew (2026-12-13: one forced layout per Home > Org switch). A scroll before that read has no
 * direction to compare with, as a scroll that moves nothing has none.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'

const g = globalThis as unknown as Record<string, unknown>
const saved: Record<string, unknown> = {}
const GLOBALS = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'ResizeObserver',
  'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT', 'Event', 'localStorage', 'sessionStorage']
let doc: Document
let observers: Array<{ cb: ResizeObserverCallback; els: Element[] }> = []
let frames: Array<() => void> = []

class HeldResizeObserver {
  private o: { cb: ResizeObserverCallback; els: Element[] }
  constructor(cb: ResizeObserverCallback) { this.o = { cb, els: [] }; observers.push(this.o) }
  observe(el: Element) { if (!this.o.els.includes(el)) this.o.els.push(el) }
  unobserve(el: Element) { this.o.els = this.o.els.filter((e) => e !== el) }
  disconnect() { observers = observers.filter((o) => o !== this.o) }
}

/** A frame: its callbacks, then the delivery of <html> (after-layout.ts). */
const frame = async () => {
  await act(async () => {
    for (const f of frames.splice(0)) f()
    for (const o of [...observers]) {
      if (!o.els.includes(doc.documentElement)) continue
      o.els = o.els.filter((e) => e !== doc.documentElement)
      o.cb([{ target: doc.documentElement }] as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver)
    }
  })
}

const store = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) }, key: () => null, length: 0, clear: () => m.clear() }
}

let useReadingPlace: typeof import('../../web/src/components/sessions/useReadingPlace').useReadingPlace

beforeAll(async () => {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
  for (const k of GLOBALS) saved[k] = g[k]
  const w = window as unknown as Record<string, unknown>
  Object.assign(g, {
    window, document, navigator: w.navigator ?? { userAgent: 'node' },
    HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, MutationObserver: w.MutationObserver, Event: w.Event,
    ResizeObserver: HeldResizeObserver,
    requestAnimationFrame: (cb: () => void) => { frames.push(cb); return frames.length },
    cancelAnimationFrame: () => {},
    IS_REACT_ACT_ENVIRONMENT: true,
    localStorage: store(), sessionStorage: store(),
  })
  doc = document as unknown as Document
  ;({ useReadingPlace } = await import('../../web/src/components/sessions/useReadingPlace'))
})

afterAll(() => {
  for (const k of GLOBALS) g[k] = saved[k]
})

describe('a chat box reading place', () => {
  const box = { top: 300 }
  let topReads = 0
  let root: Root | null = null
  let at: HTMLElement

  function Chat() {
    const ref = useRef<HTMLDivElement | null>(null)
    const isAtBottom = useRef(false)
    useReadingPlace({
      sessionId: 's1', pageKey: 'main', view: 'conversation', containerRef: ref, isAtBottom,
      messages: [], renderNonce: '', showRow: () => {}, drawnFrom: () => 0, loaded: true, older: false, loadOlder: () => {},
    })
    return createElement('div', {
      className: 'session-history',
      ref: (el: HTMLDivElement | null) => {
        ref.current = el
        if (!el || Object.getOwnPropertyDescriptor(el, 'scrollTop')) return
        Object.defineProperties(el, {
          scrollTop: { configurable: true, get: () => { topReads++; return box.top }, set: (v: number) => { box.top = v } },
          clientWidth: { configurable: true, get: () => 600 },
          clientHeight: { configurable: true, get: () => 400 },
          scrollHeight: { configurable: true, get: () => 2000 },
        })
      },
    })
  }

  afterEach(async () => {
    const r = root; root = null
    if (r) await act(async () => { r.unmount() })
    at?.remove()
    frames = []
  })

  it('reads nothing of the box as it is shown, and its first scroll top once the frame has laid the page out', async () => {
    box.top = 300
    topReads = 0
    at = doc.createElement('div'); doc.body.appendChild(at)
    const r = createRoot(at); root = r
    await act(async () => { r.render(createElement(Chat)) })
    expect(topReads, 'no scroll top read in the commit that shows it, nor in its effects').toBe(0)
    await frame()
    expect(topReads, 'read once, after the frame\'s layout').toBe(1)
  })
})
