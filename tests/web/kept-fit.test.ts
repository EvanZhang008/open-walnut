/**
 * A row that fits itself to its width, drawn again, starts as it was left (web/src/components/common/kept-fit.ts;
 * the composer's controls row in web/src/components/chat/ComposerControlsBar.tsx),
 * so it is not measured inside the commit that draws it (2026-12-11: the Org page's CEO node, a forced
 * layout of the whole page for the chat composer's row on every visit).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'
import { __resetKeptFits, fitsWidth, keepFit, keptFit, keptFitKey, useKeptFit, type KeptFit, type KeptFitHandle } from '../../web/src/components/common/kept-fit'

const row = (width: number): KeptFit<{ overflow: string[] }> => ({ shape: { overflow: ['mode'] }, drawnAs: '<b>x</b>', width })

describe('a fitted row drawn again', () => {
  it('is kept per kind of row and what tells one apart', () => {
    const a = keptFitKey('composer-row', 's1', 'session-mode-bar', 'model|mode', 'desk')
    expect(a).not.toBe(keptFitKey('header-tools', 's1', 'session-mode-bar', 'model|mode', 'desk'))
    expect(a).not.toBe(keptFitKey('composer-row', 's2', 'session-mode-bar', 'model|mode', 'desk'))
    expect(a).not.toBe(keptFitKey('composer-row', 's1', 'session-mode-bar', 'model', 'desk'))
    expect(a).not.toBe(keptFitKey('composer-row', 's1', 'session-mode-bar', 'model|mode', 'phone'))
    expect(keptFitKey('composer-row', 'a', 'b'), 'parts do not run into each other').not.toBe(keptFitKey('composer-row', 'ab', ''))
    keepFit(a, row(312))
    expect(keptFit<{ overflow: string[] }>(a)?.shape.overflow).toEqual(['mode'])
  })

  it('stands only at the width it was kept at', () => {
    expect(fitsWidth(row(312), 312.3)).toBe(true)
    expect(fitsWidth(row(312), 330)).toBe(false)
    expect(fitsWidth(undefined, 312)).toBe(false)
    expect(fitsWidth(row(312), undefined)).toBe(false)
  })

  it('keeps a page of rows, the oldest leaving first', () => {
    __resetKeptFits()
    for (let i = 0; i < 130; i++) keepFit(`k${i}`, row(i))
    expect(keptFit('k1')).toBeUndefined()
    expect(keptFit('k2')?.width).toBe(2)
    expect(keptFit('k129')?.width).toBe(129)
    keepFit('k6', row(6))
    for (let i = 130; i < 135; i++) keepFit(`k${i}`, row(i))
    expect(keptFit('k6'), 'a row kept again is the newest').toBeDefined()
    expect(keptFit('k7')).toBeUndefined()
  })

})

// A page under linkedom: boxes `width` wide, frames run only when the test says, observers deliver when it says.
const g = globalThis as unknown as Record<string, unknown>
const saved: Record<string, unknown> = {}
const GLOBALS = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'ResizeObserver',
  'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT']
let doc: Document
let reads = 0
let width = 60
/** When set, each control (and its key) is this wide whatever the row's width. */
let controlWidth: number | null = null
let frames: Array<() => void> = []
let observers: Array<{ cb: ResizeObserverCallback; els: Element[] }> = []

class HeldResizeObserver {
  private o: { cb: ResizeObserverCallback; els: Element[] }
  constructor(cb: ResizeObserverCallback) { this.o = { cb, els: [] }; observers.push(this.o) }
  observe(el: Element) { this.o.els.push(el) }
  unobserve() {}
  disconnect() { observers = observers.filter((o) => o !== this.o) }
}

/** Each observer's first delivery, after the frame's layout. */
const deliver = () => { for (const o of [...observers]) o.cb(o.els.map((target) => ({ target })) as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver) }

beforeAll(() => {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
  for (const k of GLOBALS) saved[k] = g[k]
  const w = window as unknown as Record<string, unknown>
  w.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  w.getComputedStyle = () => ({ display: 'flex', flexDirection: 'row', flexWrap: 'nowrap', columnGap: '4px', paddingLeft: '0', paddingRight: '0', position: 'static' })
  w.requestAnimationFrame = (cb: () => void) => { frames.push(cb); return frames.length }
  w.cancelAnimationFrame = () => {}
  const proto = (w.Element as { prototype: Record<string, unknown> }).prototype
  proto.getBoundingClientRect = function (this: Element) {
    reads++
    const w = controlWidth !== null && this.closest?.('.composer-control') ? controlWidth : width
    return { x: 0, y: 0, top: 0, left: 0, bottom: 20, right: w, width: w, height: 20 }
  }
  // The row's content box: rowRoom reads it.
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get() { return width } })
  Object.assign(g, {
    window, document, navigator: w.navigator ?? { userAgent: 'node' },
    HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, MutationObserver: w.MutationObserver,
    ResizeObserver: HeldResizeObserver, getComputedStyle: w.getComputedStyle,
    requestAnimationFrame: w.requestAnimationFrame, cancelAnimationFrame: w.cancelAnimationFrame,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  doc = document as unknown as Document
})

afterAll(() => {
  for (const k of GLOBALS) g[k] = saved[k]
})

describe('a composer row drawn again, in the page', () => {
  type Shape = { widths: Map<string, number>; shortWidths: Map<string, number>; detailWidths: Map<string, number>; directWidths: Map<string, number>; overflow: string[]; folded: boolean; condensed: boolean }
  /** Every width map a fit holds, as plain data. */
  const maps = (f: KeptFit<Shape>) => JSON.stringify([f.shape.widths, f.shape.shortWidths, f.shape.detailWidths, f.shape.directWidths].map((m) => [...m]))
  // Off Home: useKeptFit adds the page to the row's key.
  const keyOf = (sid: string) => keptFitKey('composer-row', sid, undefined, 'model|mode', 'desk', 'page')
  const key = keyOf('s1')
  const host = () => { const h = doc.createElement('div'); doc.body.appendChild(h); return h }
  const draw = (mode = 'Bypass', sessionId = 's1') => createElement('div', { className: 'chat-input-controls' },
    createElement(ComposerControlsBar, { sessionId, controls: [
      { id: 'model', name: 'Model', priority: 1, node: createElement('button', { type: 'button' }, 'Fable 5.1') },
      { id: 'mode', name: 'Mode', priority: 2, node: createElement('button', { type: 'button' }, mode) },
    ] }),
    createElement('span', { className: 'chat-input-controls-spacer' }))
  let ComposerControlsBar: typeof import('../../web/src/components/chat/ComposerControlsBar').ComposerControlsBar
  let root: Root | null = null
  let at: HTMLElement
  const mount = async (mode?: string) => { at = host(); const r = createRoot(at); root = r; reads = 0; frames = []; await act(async () => { r.render(draw(mode)) }) }
  const unmount = async () => { const r = root; root = null; if (r) await act(async () => { r.unmount() }); at.remove() }
  const runFrames = async () => { await act(async () => { for (const f of frames.splice(0)) f() }) }

  beforeAll(async () => { ({ ComposerControlsBar } = await import('../../web/src/components/chat/ComposerControlsBar')) })
  // A test that failed half way leaves no row behind to answer the next one's observers.
  afterEach(async () => { await unmount(); width = 60; controlWidth = null })

  it('is not measured in the commit that draws it; its observer measures it only at another width', async () => {
    __resetKeptFits()
    width = 60
    await mount()
    expect(reads, 'a row never drawn before is measured as it mounts').toBeGreaterThan(0)
    expect(keptFit(key)?.width, 'its fit is kept').toBe(60)
    await unmount()

    await mount()
    expect(reads, 'drawn again: nothing read inside the commit').toBe(0)
    deliver()
    expect(frames, 'at the width it was kept at, it stands').toHaveLength(0)
    await unmount()

    width = 90
    await mount()
    expect(reads, 'drawn again at another width: still nothing read inside the commit').toBe(0)
    deliver()
    expect(frames.length, 'at another width it measures on the next frame').toBeGreaterThan(0)
    await runFrames()
    expect(keptFit(key)?.width, 'the new width is kept').toBe(90)
    await unmount()
    width = 60
  })

  it('starts in the shape it was left in', async () => {
    __resetKeptFits()
    width = 60
    await mount()
    const drawnAs = keptFit(key)!.drawnAs
    await unmount()
    // As a narrow row left it: the mode control in "..." and the direct buttons folded.
    keepFit<Shape>(key, { shape: { widths: new Map(), overflow: ['mode'], folded: true, condensed: true }, drawnAs, width: 60 })
    await mount()
    expect(reads, 'nothing read inside the commit').toBe(0)
    const mode = at.querySelector('[data-control-id="mode"]')
    expect(mode?.getAttribute('data-hidden'), 'the control it put away is away').toBe('true')
    expect(at.querySelector('[data-testid="composer-overflow-btn"]'), 'its "..." key is there').not.toBeNull()
    expect(at.querySelector('.composer-controls-bar')?.className, 'its short forms').toContain('is-condensed')
    expect(at.querySelector('.composer-controls-bar')?.getAttribute('data-direct-folded')).toBe('true')
    await unmount()
  })

  it('drawn with other words on it is measured in its commit, as before', async () => {
    __resetKeptFits()
    width = 60
    await mount()
    await unmount()
    await mount('Plan')
    expect(reads, 'a pill whose words changed is measured before the paint').toBeGreaterThan(0)
    await unmount()
  })

  it('keeps copies: a later measure of the same row leaves what was kept as it was', async () => {
    __resetKeptFits()
    width = 60
    await mount()
    const first = keptFit<Shape>(key)!
    const before = maps(first)
    width = 90
    deliver()
    await runFrames()
    expect(keptFit<Shape>(key)!.width, 'measured again at the new width').toBe(90)
    expect(maps(keptFit<Shape>(key)!), 'at the new widths').not.toEqual(before)
    expect(maps(first), 'the fit kept before holds its own maps').toEqual(before)
    await unmount()
    width = 60
  })

  it('drawn for another session at the same width is kept under that one too', async () => {
    __resetKeptFits()
    width = 60
    await mount()
    await act(async () => { root!.render(draw('Bypass', 's2')) })
    expect(keptFit(keyOf('s2')), 'the same shape, kept under the key it has now').toBeDefined()
    await unmount()
  })

  it('a frame\'s measure that changes the shape is not kept before the commit that draws it', async () => {
    __resetKeptFits()
    width = 400
    controlWidth = 40
    await mount()
    const kept60 = keptFit<Shape>(key)!
    expect(kept60.shape.overflow, 'both controls fit').toEqual([])
    width = 30
    deliver()
    // The frame's measure outside React's batch: its new shape waits for its commit.
    for (const f of frames.splice(0)) f()
    expect(keptFit<Shape>(key), 'the store still holds the fit as it was drawn').toBe(kept60)
    await act(async () => {})
    await act(async () => { for (const f of frames.splice(0)) f() })
    const now = keptFit<Shape>(key)!
    expect(now.width, 'once drawn, the new fit is kept').toBe(30)
    expect(now.shape.overflow.length + (now.shape.condensed ? 1 : 0), 'a narrower shape').toBeGreaterThan(0)
    await unmount()
    width = 60
    controlWidth = null
  })
})

describe('useKeptFit', () => {
  const handles: Array<KeptFitHandle<{ n: number }>> = []
  function Probe({ k }: { k: string }) { handles.push(useKeptFit<{ n: number }>(k)); return null }
  const fullKey = (k: string) => keptFitKey(k, 'page')

  it('starts kept once, and only under the key it mounted with', async () => {
    __resetKeptFits()
    keepFit(fullKey('a'), { shape: { n: 1 }, drawnAs: '', width: 50 })
    keepFit(fullKey('b'), { shape: { n: 2 }, drawnAs: '', width: 50 })
    const at = doc.createElement('div')
    doc.body.appendChild(at)
    const r = createRoot(at)
    await act(async () => { r.render(createElement(Probe, { k: 'a' })) })
    const h = handles.at(-1)!
    expect(h.was?.shape.n).toBe(1)
    await act(async () => { r.render(createElement(Probe, { k: 'b' })) })
    expect(handles.at(-1), 'one identity').toBe(h)
    expect(h.takeKeptStart(), 'its key changed before its first measure: it measures').toBe(false)
    await act(async () => { r.unmount() })

    const r2 = createRoot(at)
    await act(async () => { r2.render(createElement(Probe, { k: 'a' })) })
    const h2 = handles.at(-1)!
    let read = 0
    expect(h2.standsAt(() => { read++; return 50 }), 'no kept start yet: no stand').toBe(false)
    expect(h2.takeKeptStart()).toBe(true)
    expect(h2.takeKeptStart(), 'once').toBe(false)
    await act(async () => { r2.unmount() })
    const r3 = createRoot(at)
    await act(async () => { r3.render(createElement(Probe, { k: 'a' })) })
    const h3 = handles.at(-1)!
    expect(h3.takeKeptStart()).toBe(true)
    expect(h3.standsAt(() => { read++; return 50.2 }), 'the first delivery at its width: it stands').toBe(true)
    expect(h3.standsAt(() => { read++; return 50 }), 'later deliveries measure').toBe(false)
    expect(read, 'the width is read only for the first delivery after a kept start').toBe(1)
    await act(async () => { r3.unmount() })
    at.remove()
  })

  it('keeps under the key as committed, once per state', async () => {
    __resetKeptFits()
    const at = doc.createElement('div')
    doc.body.appendChild(at)
    const r = createRoot(at)
    await act(async () => { r.render(createElement(Probe, { k: 'a' })) })
    const h = handles.at(-1)!
    let made = 0
    const make = () => { made++; return { shape: { n: made }, drawnAs: '', width: 40 } }
    h.keep('s', make); h.keep('s', make)
    expect(made, 'the same state is kept once').toBe(1)
    await act(async () => { r.render(createElement(Probe, { k: 'c' })) })
    h.keep('s', make)
    expect(keptFit(fullKey('c')), 'the same state under a new key is kept again').toBeDefined()
    await act(async () => { r.unmount() })
    at.remove()
  })
})

