/**
 * Inside a chat row WebKit's layer release has out of the layout (release-offscreen-layers.ts: the
 * row's children display: none for a frame or two), a size observer reports every element at 0. Each
 * callback below measured that 0 and wrote a state the row then came back with; each now asks first
 * (utils/layer-release-mark.ts insideLayerRelease) and keeps what it had:
 *  - a subagent chip's title (components/sessions/useStackedTitle.ts): 0 wide read as no room, the chip
 *    went stacked, and the row came back taller;
 *  - a list's fade (hooks/useMoreBelow.ts): 0 tall read as nothing below, and the list came back with no
 *    fade;
 *  - a greyed card's stay label (components/org/stay-label-clear.ts clearOfFields): its place off the
 *    reply field was taken off, and it came back over the field;
 *  - an inline pop-up (utils/inline-overlay-fit.ts place): no box read as closed, its window fit was
 *    undone and nothing watched it any more.
 * The class, every observer that can watch something in a row: chat-row-observers-out-guard.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const g = globalThis as unknown as Record<string, unknown>
const GLOBALS = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'MutationObserver', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT']
const saved: Record<string, unknown> = {}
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
/** The size observers that watch `el` report it. */
const resized = (el: Element) => {
  for (const o of [...observers]) if (o.els.includes(el)) o.cb([{ target: el }] as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver)
}
const frame = () => { for (const f of frames.splice(0)) f() }

/**
 * Inside a row the layer release has out: as the product's rule (globals.css), the row of the chat box
 * keeps its box and only what is inside it has none, every size 0.
 */
const out = (el: Element) => {
  const row = el.closest('[data-layer-release]')
  return !!row && row !== el && !!row.parentElement?.classList.contains('session-history')
}
/** Each element's size when drawn, by its data-w and data-h. */
const sizeOf = (el: Element) => ({ w: Number(el.getAttribute('data-w') ?? 0), h: Number(el.getAttribute('data-h') ?? 0), top: Number(el.getAttribute('data-top') ?? 0) })

beforeAll(() => {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
  for (const k of GLOBALS) saved[k] = g[k]
  const w = window as unknown as Record<string, unknown>
  const proto = (w.HTMLElement as { prototype: object }).prototype
  // Drawn where its data-top says, moved by its own translate (the pop-up's window fit).
  const rect = (el: Element) => {
    const s = sizeOf(el)
    if (out(el)) return { width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0, x: 0, y: 0 }
    const [dx = 0, dy = 0] = ((el as HTMLElement).style?.translate ?? '').split(' ').map((v) => parseFloat(v) || 0)
    return { width: s.w, height: s.h, top: s.top + dy, bottom: s.top + dy + s.h, left: dx, right: dx + s.w, x: dx, y: s.top + dy }
  }
  Object.defineProperty(proto, 'getBoundingClientRect', { configurable: true, value(this: Element) { return rect(this) } })
  Object.defineProperty(proto, 'getClientRects', { configurable: true, value(this: Element) { return out(this) || !this.isConnected ? [] : [rect(this)] } })
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get(this: Element) { return out(this) ? 0 : sizeOf(this).w } })
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: Element) { return out(this) ? 0 : sizeOf(this).h } })
  Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: Element) { return out(this) ? 0 : sizeOf(this).h } })
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get(this: Element) { return out(this) ? 0 : Number(this.getAttribute('data-sh') ?? sizeOf(this).h) } })
  Object.defineProperty(proto, 'scrollTop', { configurable: true, get() { return 0 }, set() {} })
  Object.defineProperty(proto, 'offsetParent', { configurable: true, get(this: Element) { return out(this) ? null : this.parentElement } })
  Object.assign(w, { innerWidth: 400, innerHeight: 800 })
  Object.assign(g, {
    window, document, Node: w.Node, Element: w.Element, HTMLElement: w.HTMLElement, MutationObserver: w.MutationObserver,
    ResizeObserver: HeldResizeObserver,
    requestAnimationFrame: (cb: () => void) => { frames.push(cb); return frames.length },
    cancelAnimationFrame: () => {},
    getComputedStyle: (el: Element) => ({ position: el.getAttribute('data-pos') ?? 'static', translate: 'none', paddingLeft: '0px', paddingRight: '0px' }),
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  doc = document as unknown as Document
})

afterAll(() => { for (const k of GLOBALS) g[k] = saved[k] })

beforeEach(() => {
  frames = []
  doc.body.innerHTML = ''
})

/** A chat row in a chat box, as the session history draws it, and the message's text inside it. */
function chatRow(): { row: HTMLElement; text: HTMLElement } {
  const box = doc.createElement('div')
  box.className = 'session-history'
  const row = doc.createElement('div')
  row.setAttribute('data-message-id', 'm-1')
  const text = doc.createElement('div')
  text.className = 'markdown-body'
  row.appendChild(text)
  box.appendChild(row)
  doc.body.appendChild(box)
  return { row, text }
}

async function render(row: HTMLElement, node: unknown) {
  const root = createRoot(row)
  await act(async () => { root.render(node as never) })
  return root
}

describe('a subagent chip in a row that is out', () => {
  it('keeps its title beside the pills, and the row its height', async () => {
    const { useStackedTitle } = await import('../../web/src/components/sessions/useStackedTitle')
    function Chip() {
      const ref = useRef<HTMLDivElement>(null)
      const stacked = useStackedTitle(ref, [])
      return createElement('div', { ref, 'data-w': 300, 'data-stacked': String(stacked) },
        createElement('span', { 'data-w': 50 }, 'Agent'),
        createElement('div', { className: 'bg-tasks-chip-desc' }, createElement('span', { 'data-w': 100 }, 'Check the code')))
    }
    const { row, text } = chatRow()
    const root = await render(text, createElement(Chip))
    const chip = text.firstElementChild!
    expect(chip.getAttribute('data-stacked'), 'room for the title: one line').toBe('false')
    row.setAttribute('data-layer-release', '')
    await act(async () => { resized(chip) })
    expect(chip.getAttribute('data-stacked'), 'measured at 0 while the row is out it read as no room').toBe('false')
    row.removeAttribute('data-layer-release')
    await act(async () => { resized(chip) })
    expect(chip.getAttribute('data-stacked')).toBe('false')
    await act(async () => { root.unmount() })
  })
})

describe('a capped list in a row that is out', () => {
  it('keeps its fade', async () => {
    const { useMoreBelow } = await import('../../web/src/hooks/useMoreBelow')
    function List() {
      const ref = useRef<HTMLDivElement>(null)
      const more = useMoreBelow(ref, [])
      return createElement('div', { ref, 'data-h': 200, 'data-sh': 500, 'data-more': String(more) })
    }
    const { row, text } = chatRow()
    const root = await render(text, createElement(List))
    const list = text.firstElementChild!
    expect(list.getAttribute('data-more'), '300 px below its foot: more').toBe('true')
    row.setAttribute('data-layer-release', '')
    await act(async () => { resized(list); frame() })
    expect(list.getAttribute('data-more'), 'measured at 0 while the row is out it read as nothing below').toBe('true')
    row.removeAttribute('data-layer-release')
    await act(async () => { resized(list) })
    expect(list.getAttribute('data-more')).toBe('true')
    await act(async () => { root.unmount() })
  })
})

describe('a greyed card\'s stay label in a row that is out', () => {
  it('keeps the place it took off the reply field', async () => {
    const { clearOfFields } = await import('../../web/src/components/org/stay-label-clear')
    const { row, text } = chatRow()
    const host = doc.createElement('div')
    const slot = doc.createElement('span')
    slot.setAttribute('data-stay-cleared', '')
    slot.style.top = '40px'
    slot.style.left = '98px'
    host.appendChild(slot)
    text.appendChild(host)
    row.setAttribute('data-layer-release', '')
    clearOfFields(slot, host, true)
    expect(slot.hasAttribute('data-stay-cleared'), 'not taken off while the row is out').toBe(true)
    expect([slot.style.top, slot.style.left]).toEqual(['40px', '98px'])
  })
})

describe('an inline pop-up in a row that is out', () => {
  it('stays placed in the window and watched', async () => {
    const { installInlineOverlayFit } = await import('../../web/src/utils/inline-overlay-fit')
    installInlineOverlayFit()
    const { row, text } = chatRow()
    const key = doc.createElement('div')
    key.setAttribute('data-w', '100')
    key.setAttribute('data-h', '30')
    key.setAttribute('data-top', '700')
    const menu = doc.createElement('div')
    menu.className = 'wn-overlay'
    menu.setAttribute('data-pos', 'absolute')
    menu.setAttribute('data-w', '100')
    menu.setAttribute('data-h', '200')
    // Hung under its key at 730, past the 800 px window's foot: it is moved.
    menu.setAttribute('data-top', '730')
    key.appendChild(menu)
    text.appendChild(key)
    await Promise.resolve()
    for (let i = 0; i < 30 && frames.length; i++) frame()
    expect(menu.hasAttribute('data-window-fit'), 'placed inside the window').toBe(true)
    const placed = menu.style.translate
    row.setAttribute('data-layer-release', '')
    resized(menu)
    for (let i = 0; i < 30 && frames.length; i++) frame()
    expect(menu.hasAttribute('data-window-fit'), 'not let go while the row is out').toBe(true)
    expect(menu.style.translate).toBe(placed)
    row.removeAttribute('data-layer-release')
    resized(menu)
    expect(frames.length, 'still watched: the size it reports when the row is back wakes the fit').toBeGreaterThan(0)
    for (let i = 0; i < 30 && frames.length; i++) frame()
    expect(menu.style.translate).toBe(placed)
  })
})
