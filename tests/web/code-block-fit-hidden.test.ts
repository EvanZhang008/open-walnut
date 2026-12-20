/**
 * A code block inside a chat row WebKit's layer release has out of the layout is not measured: it
 * keeps its marks (web/src/utils/code-block-actions.ts measurable, utils/layer-release-mark.ts).
 *
 * 2026-12-20, WebKit, the heavy Home: WebKit's layer release (release-offscreen-layers.ts) takes a
 * chat row's content out of the layout for a frame, its children display: none. The block's size
 * observer reported it 0 wide and 0 tall, and the next frame's measure marked it short and fitting
 * (data-short, data-fits). The row came back with those marks for a frame: no Wrap, its header
 * unstuck, the row 6 px shorter, and the chat that followed its end stood 18 px from it (three such
 * rows), until the measure after it took the marks off again.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

const g = globalThis as unknown as Record<string, unknown>
const saved: Record<string, unknown> = {}
const GLOBALS = ['window', 'document', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'sessionStorage']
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
const frame = () => {
  for (const f of frames.splice(0)) f()
  for (const o of [...observers]) {
    if (o.els.includes(doc.documentElement)) o.cb([{ target: doc.documentElement }] as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver)
  }
}
/** The size observers that watch `el` report it. */
const resized = (el: Element) => {
  for (const o of [...observers]) if (o.els.includes(el)) o.cb([{ target: el }] as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver)
}
const settle = () => new Promise<void>((r) => setTimeout(r, 0))

/** Inside a row the layer release has out (its children display: none): every size 0. */
const out = (el: Element) => !!el.closest('[data-layer-release]')

// The page is set up while the file is collected, and the module loaded there, not in a hook
// (before-all-cold-import-ratchet.test.ts).
const { window, document } = parseHTML('<!doctype html><html><body><div class="chat"></div></body></html>')
for (const k of GLOBALS) saved[k] = g[k]
{
  const w = window as unknown as Record<string, unknown>
  const proto = (w.HTMLElement as { prototype: object }).prototype
  // No layout here: every block is 100 px wide and 300 px tall in a 400 px tall page, its code as wide
  // as its box; inside a row that is out, none has a box.
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value(this: Element) { const h = out(this) ? 0 : this === doc.documentElement ? 400 : 300; const wd = out(this) ? 0 : 100; return { width: wd, height: h, top: 0, bottom: h, left: 0, right: wd } },
  })
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get(this: Element) { return out(this) ? 0 : 100 } })
  Object.defineProperty(proto, 'scrollWidth', { configurable: true, get(this: Element) { return out(this) ? 0 : 100 } })
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: Element) { return out(this) ? 0 : 400 } })
  Object.assign(g, {
    window, document, HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, MutationObserver: w.MutationObserver,
    ResizeObserver: HeldResizeObserver,
    requestAnimationFrame: (cb: () => void) => { frames.push(cb); return frames.length },
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ paddingRight: '12px', overflowY: 'visible', paddingBottom: '0px' }),
    sessionStorage: { getItem: () => null, setItem: () => {} },
  })
}
doc = document as unknown as Document
const mod = await import('../../web/src/utils/code-block-actions')
let uninstall: () => void

beforeAll(() => {
  uninstall = mod.installCodeBlockActions()
})

afterAll(() => {
  uninstall?.()
  for (const k of GLOBALS) g[k] = saved[k]
})

beforeEach(() => {
  frame()
  doc.querySelector('.chat')!.innerHTML = ''
})

/** A chat row holding one code block. */
async function row(key: string) {
  const r = doc.createElement('div')
  r.setAttribute('data-message-id', key)
  const b = doc.createElement('div')
  b.className = 'md-code'
  b.setAttribute('data-md-code-key', key)
  b.innerHTML = '<pre><code>echo hi</code></pre>'
  r.appendChild(b)
  doc.querySelector('.chat')!.appendChild(r)
  await settle()
  return { r, b }
}

describe('a code block inside a row the layer release has out', () => {
  it('keeps its marks when its size observer reports it inside a row that is out', async () => {
    const { r, b } = await row('a')
    frame()
    // Measured with its box: taller than half the page, so not short.
    expect(b.hasAttribute('data-short')).toBe(false)
    // The row goes out: its size observer reports the block at 0, and the next frame measures it.
    r.setAttribute('data-layer-release', '')
    resized(b)
    frame()
    expect(b.hasAttribute('data-short'), 'a block in a row that is out is not marked short').toBe(false)
    // Back: measured again with its box, the same.
    r.removeAttribute('data-layer-release')
    resized(b)
    frame()
    expect(b.hasAttribute('data-short')).toBe(false)
  })

  it('is measured once its row is back when its first measure came while the row was out', async () => {
    const { r, b } = await row('b')
    r.setAttribute('data-layer-release', '')
    frame()
    expect(b.hasAttribute('data-short'), 'no measure while the row is out').toBe(false)
    expect(b.hasAttribute('data-fits'), 'no measure while the row is out').toBe(false)
    r.removeAttribute('data-layer-release')
    resized(b)
    frame()
    expect(b.hasAttribute('data-fits'), 'measured once the row is back').toBe(true)
    expect(b.hasAttribute('data-short')).toBe(false)
  })
})
