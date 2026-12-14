/**
 * Code blocks drawn while the window draws no frames (hidden, minimized or covered: the Mac app's
 * WebKit stops them) wait for their first measure in one set, with one after-layout ask
 * (web/src/utils/code-block-actions.ts). One ask per batch of added nodes, each holding its blocks,
 * piled up for as long as the window stayed hidden and chats streamed code, old copies a later
 * delta took away included.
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

/** A frame at last: its callbacks, then the delivery of <html> (after-layout.ts). */
const frame = () => {
  for (const f of frames.splice(0)) f()
  for (const o of [...observers]) {
    if (o.els.includes(doc.documentElement)) o.cb([{ target: doc.documentElement }] as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver)
  }
}
/** The mutation observer's records are delivered at a microtask checkpoint. */
const settle = () => new Promise<void>((r) => setTimeout(r, 0))

let mod: typeof import('../../web/src/utils/code-block-actions')
let due: typeof import('../../web/src/utils/after-layout').__afterLayoutDue
let uninstall: () => void

beforeAll(async () => {
  const { window, document } = parseHTML('<!doctype html><html><body><div class="chat"></div></body></html>')
  for (const k of GLOBALS) saved[k] = g[k]
  const w = window as unknown as Record<string, unknown>
  const proto = (w.HTMLElement as { prototype: object }).prototype
  // No layout here: every block is 100px wide and tall, its code as wide as its box.
  Object.defineProperty(proto, 'getBoundingClientRect', { configurable: true, value: () => ({ width: 100, height: 100, top: 0, bottom: 100, left: 0, right: 100 }) })
  for (const name of ['clientWidth', 'scrollWidth', 'clientHeight']) Object.defineProperty(proto, name, { configurable: true, get: () => 100 })
  Object.assign(g, {
    window, document, HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, MutationObserver: w.MutationObserver,
    ResizeObserver: HeldResizeObserver,
    requestAnimationFrame: (cb: () => void) => { frames.push(cb); return frames.length },
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ paddingRight: '12px', overflowY: 'visible', paddingBottom: '0px' }),
    sessionStorage: { getItem: () => null, setItem: () => {} },
  })
  doc = document as unknown as Document
  mod = await import('../../web/src/utils/code-block-actions')
  ;({ __afterLayoutDue: due } = await import('../../web/src/utils/after-layout'))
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

const block = (key: string) => {
  const b = doc.createElement('div')
  b.className = 'md-code'
  b.setAttribute('data-md-code-key', key)
  b.innerHTML = '<pre><code>echo hi</code></pre>'
  return b
}

describe('code blocks waiting for their first measure', () => {
  it('with frames that never come: one ask, and only the blocks still in the page are held', async () => {
    const chat = doc.querySelector('.chat')!
    let last: Element | null = null
    // A reply streaming code for a while: each delta draws its block anew and takes the old copy away.
    for (let i = 0; i < 40; i++) {
      const b = block(`k${i % 3}`)
      chat.appendChild(b)
      last?.remove()
      last = b
      await settle()
    }
    expect(due(), 'one after-layout ask for all of them, not one per batch').toBe(1)
    expect(mod.__blocksToMeasure(), 'the copies taken away are let go').toBe(1)
    const held = observers.flatMap((o) => o.els).filter((el) => !el.isConnected)
    expect(held.length, 'no observer still holds a copy taken away (WebKit keeps one alive until its first delivery)').toBe(0)
  })

  it('a batch that only takes blocks away lets them go too', async () => {
    const chat = doc.querySelector('.chat')!
    const a = block('x')
    const b = block('y')
    chat.append(a, b)
    await settle()
    a.remove()
    b.remove()
    await settle()
    expect(mod.__blocksToMeasure()).toBe(0)
    expect(observers.flatMap((o) => o.els).filter((el) => !el.isConnected).length).toBe(0)
  })

  it('measures what is in the page once a frame comes, and asks again for blocks drawn after it', async () => {
    const chat = doc.querySelector('.chat')!
    const kept = block('a')
    chat.appendChild(kept)
    const gone = block('b')
    chat.appendChild(gone)
    await settle()
    gone.remove()
    expect(kept.hasAttribute('data-fits'), 'not measured before the frame comes').toBe(false)
    frame()
    expect(kept.hasAttribute('data-fits'), 'measured in the delivery after the frame\'s layout').toBe(true)
    expect(gone.hasAttribute('data-fits'), 'a block taken away before it is not measured').toBe(false)
    expect(mod.__blocksToMeasure()).toBe(0)
    expect(due()).toBe(0)
    const next = block('c')
    chat.appendChild(next)
    await settle()
    expect(due(), 'a block drawn after the measure asks again').toBe(1)
    frame()
    expect(next.hasAttribute('data-fits')).toBe(true)
  })
})
