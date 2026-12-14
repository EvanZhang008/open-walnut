/**
 * A thread stack's panel width tier (web/src/hooks/usePanelWidthTier.ts) drawn again starts from the
 * tier it was left at (the store in web/src/components/common/kept-fit.ts), so the panel is not read
 * in the effect that runs inside the commit drawing it. That read laid the whole new page out before
 * the frame's own layout (2026-12-13: an Org page visited again, every switch). A panel drawn the
 * first time is read in its effect, as before, so its tier is set before the frame paints it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'
import { __resetKeptFits } from '../../web/src/components/common/kept-fit'
import { usePanelWidthTier } from '../../web/src/hooks/usePanelWidthTier'

const g = globalThis as unknown as Record<string, unknown>
const saved: Record<string, unknown> = {}
const GLOBALS = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'ResizeObserver',
  'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT']
let doc: Document
let width = 500
let reads = 0
let observers: Array<{ cb: ResizeObserverCallback; els: Element[] }> = []
let frames: Array<() => void> = []
/** Whether a panel with no box is reported once at 0 by 0 (an engine may), or not until it has one. */
let reportsZero = false

class HeldResizeObserver {
  private o: { cb: ResizeObserverCallback; els: Element[] }
  constructor(cb: ResizeObserverCallback) { this.o = { cb, els: [] }; observers.push(this.o) }
  observe(el: Element) { if (!this.o.els.includes(el)) this.o.els.push(el) }
  unobserve(el: Element) { this.o.els = this.o.els.filter((e) => e !== el) }
  disconnect() { observers = observers.filter((o) => o !== this.o) }
}

/** A frame: its callbacks, then each observer with something to report, after the frame's layout
 *  (after-layout.ts's of <html>, made first, before the panel's). A panel with no box (`width` 0) is
 *  not reported: an element's first observation waits until it has a size. */
const deliver = async () => {
  await act(async () => {
    for (const f of frames.splice(0)) f()
    for (const o of [...observers]) {
      const sized = o.els.filter((e) => e === doc.documentElement || width > 0 || reportsZero)
      if (sized.length === 0) continue
      o.cb(sized.map((target) => ({ target })) as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver)
      o.els = o.els.filter((e) => e !== doc.documentElement)
    }
  })
}

beforeAll(() => {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
  for (const k of GLOBALS) saved[k] = g[k]
  const w = window as unknown as Record<string, unknown>
  const proto = (w.Element as { prototype: Record<string, unknown> }).prototype
  proto.getBoundingClientRect = function () {
    reads++
    return { x: 0, y: 0, top: 0, left: 0, bottom: 400, right: width, width, height: 400 }
  }
  Object.assign(g, {
    window, document, navigator: w.navigator ?? { userAgent: 'node' },
    HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, MutationObserver: w.MutationObserver,
    ResizeObserver: HeldResizeObserver,
    requestAnimationFrame: (cb: () => void) => { frames.push(cb); return frames.length }, cancelAnimationFrame: () => {},
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  doc = document as unknown as Document
})

afterAll(() => {
  for (const k of GLOBALS) g[k] = saved[k]
})

describe('a panel width tier drawn again', () => {
  function Panel({ sessionId, observe = true, place }: { sessionId: string; observe?: boolean; place?: string }) {
    const ref = useRef<HTMLDivElement | null>(null)
    const tier = usePanelWidthTier(ref, sessionId, observe, place)
    return createElement('div', { className: 'session-panel', ref, 'data-tier': String(tier) })
  }
  let root: Root | null = null
  let at: HTMLElement
  const mount = async (sessionId = 's1', observe = true, place?: string) => {
    at = doc.createElement('div'); doc.body.appendChild(at)
    const r = createRoot(at); root = r
    reads = 0
    await act(async () => { r.render(createElement(Panel, { sessionId, observe, place })) })
  }
  const unmount = async () => { const r = root; root = null; if (r) await act(async () => { r.unmount() }); at?.remove() }
  const tier = () => at.querySelector<HTMLElement>('.session-panel')?.dataset.tier

  afterEach(async () => { await unmount(); width = 500; reportsZero = false })

  it('is read in the effect the first time, and drawn again from the kept tier without a read', async () => {
    __resetKeptFits()
    width = 500
    await mount()
    expect(reads, 'first drawn: read as it mounts, as before').toBe(1)
    expect(tier(), 'a 500 px panel is under the narrow mark').toBe('1')
    await deliver()
    await unmount()

    await mount()
    expect(reads, 'drawn again: nothing read in its commit').toBe(0)
    expect(tier(), 'from the first render, the tier it was left at').toBe('1')
    await deliver()
    expect(reads, 'read once the frame has laid it out (its confirm step), its observer\'s first delivery reading nothing more').toBe(1)
    expect(tier()).toBe('1')
    width = 800
    await deliver()
    expect(reads, 'a later delivery reads').toBe(2)
    expect(tier()).toBe('720')
  })

  it('a panel wider than it was left takes its tier in the first delivery', async () => {
    __resetKeptFits()
    width = 500
    await mount()
    await unmount()
    width = 800
    await mount()
    expect(reads).toBe(0)
    expect(tier(), 'drawn from the kept tier first').toBe('1')
    await deliver()
    expect(tier()).toBe('720')
  })

  for (const zero of [false, true]) {
    it(`drawn again hidden keeps its tier, and takes its width's once it is shown${zero ? ' (hidden reported once at 0 by 0, as engines do)' : ''}`, async () => {
      __resetKeptFits()
      width = 500
      await mount()
      await deliver()
      await unmount()
      reportsZero = zero
      width = 0
      await mount()
      expect(reads).toBe(0)
      await deliver()
      expect(reads, 'the confirm step read it (no box), and the observer if it reports the 0 by 0').toBe(zero ? 2 : 1)
      expect(tier(), 'a panel with no box is not given a tier: it keeps the one it was left at').toBe('1')
      width = 800
      await deliver()
      expect(reads, 'its observer, once it has a box, reads it').toBe(zero ? 3 : 2)
      expect(tier()).toBe('720')
    })
  }

  it('another session in the same place is read as it mounts', async () => {
    __resetKeptFits()
    await mount('s1')
    await unmount()
    await mount('s2')
    expect(reads, 'nothing kept for s2').toBe(1)
  })

  it('the same session in another place starts from nothing kept there, and each place keeps its own', async () => {
    __resetKeptFits()
    width = 500
    await mount('s1', true, 'org-node')
    await unmount()
    width = 800
    await mount('s1', true, 'org-node-card')
    expect(reads, 'nothing kept for this place: read as it mounts').toBe(1)
    expect(tier(), 'its own width from the first frame, not the other place\'s tier').toBe('720')
    await deliver()
    await unmount()
    width = 500
    await mount('s1', true, 'org-node')
    expect(reads, 'the first place drawn again from its own kept tier').toBe(0)
    expect(tier()).toBe('1')
  })

  it('a session without questions reads nothing and keeps nothing', async () => {
    __resetKeptFits()
    await mount('s1', false)
    expect(reads).toBe(0)
    expect(tier()).toBe('0')
    await unmount()
    await mount('s1')
    expect(reads, 'nothing was kept: read as it mounts').toBe(1)
  })
})
