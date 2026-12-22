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

  it('makes room for a kind among its own: one kept by every composer that leaves never pushes out the rest', () => {
    __resetKeptFits()
    const rows = Array.from({ length: 20 }, (_, i) => keptFitKey('header-tools', `s${i}`, 'org'))
    for (const [i, k] of rows.entries()) keepFit(k, row(i))
    const boxes = Array.from({ length: 200 }, (_, i) => keptFitKey('composer-box', `draft:session:${i}`))
    for (const [i, k] of boxes.entries()) keepFit(k, row(i))
    expect(rows.every((k) => keptFit(k)), 'every other kind stays').toBe(true)
    expect(boxes.filter((k) => keptFit(k)), 'its own newest 48').toEqual(boxes.slice(-48))
    keepFit(boxes[160], row(160))
    keepFit(keptFitKey('composer-box', 'draft:session:new'), row(0))
    expect(keptFit(boxes[160]), 'one kept again is its newest').toBeDefined()
    expect(keptFit(boxes[152]), 'the oldest of its kind left').toBeUndefined()
    expect(keptFit(boxes[153])).toBeDefined()
    expect(rows.every((k) => keptFit(k))).toBe(true)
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
/** Box reads of a composer control or anything inside one (its natural width, its detail). */
let controlReads = 0
/** The page's web fonts (document.fonts): a load done is heard as 'loadingdone'. */
let fonts: EventTarget & { status: string }
let frames: Array<() => void> = []
let observers: Array<{ cb: ResizeObserverCallback; els: Element[] }> = []

class HeldResizeObserver {
  private o: { cb: ResizeObserverCallback; els: Element[] }
  constructor(cb: ResizeObserverCallback) { this.o = { cb, els: [] }; observers.push(this.o) }
  observe(el: Element) { this.o.els.push(el) }
  unobserve() {}
  disconnect() { observers = observers.filter((o) => o !== this.o) }
}

/** An element's box as the fake page draws it: nothing under a hidden element, a control `controlWidth` wide when set. */
const boxWidth = (el: Element) => (el.closest?.('[hidden]') ? 0 : controlWidth !== null && el.closest?.('.composer-control') ? controlWidth : width)
/** Each observer's delivery, after the frame's layout: every element it watches, with its box (`only`: those it keeps). */
const deliver = (only: (el: Element) => boolean = () => true) => {
  for (const o of [...observers]) {
    o.cb(o.els.filter(only).map((target) => ({ target, contentRect: { width: boxWidth(target), height: 20 } })) as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver)
  }
}
/** A frame, then the delivery of <html> (after-layout.ts), where a kept value's confirm step runs. */
const afterLayoutFrame = () => {
  for (const f of frames.splice(0)) f()
  for (const o of [...observers]) {
    if (!o.els.includes(doc.documentElement)) continue
    o.els = o.els.filter((e) => e !== doc.documentElement)
    o.cb([{ target: doc.documentElement }] as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver)
  }
}
/** The window's pixel ratio changing to `to`: the change each query for the ratio it had hears
 *  (kept-fit.ts asks one for the ratio the window has). */
let ratioListeners: Array<() => void> = []
const ratioQueries: string[] = []
const ratioChange = (to: number) => {
  (window as unknown as { devicePixelRatio: number }).devicePixelRatio = to
  const heard = ratioListeners; ratioListeners = []; for (const cb of heard) cb()
}
/** The window resized to `width` wide (the same width: its height alone changed). */
const resizeTo = (width: number) => {
  (window as unknown as { innerWidth: number }).innerWidth = width
  window.dispatchEvent(new window.Event('resize'))
}

beforeAll(() => {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
  for (const k of GLOBALS) saved[k] = g[k]
  const w = window as unknown as Record<string, unknown>
  w.innerWidth = 1280
  w.devicePixelRatio = 1
  w.matchMedia = (query: string) => {
    if (query.includes('resolution')) ratioQueries.push(query)
    return {
      matches: false, removeEventListener() {}, addListener() {}, removeListener() {},
      addEventListener(type: string, cb: () => void) { if (type === 'change') ratioListeners.push(cb) },
    }
  }
  w.getComputedStyle = () => ({ display: 'flex', flexDirection: 'row', flexWrap: 'nowrap', columnGap: '4px', paddingLeft: '0', paddingRight: '0', position: 'static' })
  w.requestAnimationFrame = (cb: () => void) => { frames.push(cb); return frames.length }
  w.cancelAnimationFrame = () => {}
  const proto = (w.Element as { prototype: Record<string, unknown> }).prototype
  proto.getBoundingClientRect = function (this: Element) {
    reads++
    if (this.closest?.('.composer-control')) controlReads++
    const w = boxWidth(this)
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
  fonts = Object.assign(doc.createElement('span'), { status: 'loaded' }) as unknown as EventTarget & { status: string }
  Object.defineProperty(doc, 'fonts', { configurable: true, value: fonts })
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

  // It shows the controls read more than 0 times before and 0 times now, not the exact count of before
  // (4 on 8ad4c95fba: each control read with and without its detail).
  it('a later measure of a row drawn as its last read left it reads its room, not its controls again', async () => {
    __resetKeptFits()
    width = 60
    // The controls keep their own width as the row grows, as a browser draws them at max-content.
    controlWidth = 20
    await mount()
    deliver()
    const before = maps(keptFit<Shape>(key)!)
    controlReads = 0
    width = 90
    deliver()
    await runFrames()
    expect(keptFit<Shape>(key)!.width, 'measured again at the new width').toBe(90)
    expect(controlReads, 'the natural widths\' key held: no control read again').toBe(0)
    expect(maps(keptFit<Shape>(key)!), 'the widths that read found').toEqual(before)
    await unmount()
    width = 60
  })

  // A web font laid out before document.fonts says it loaded: its 'loadingdone' is a task of its own,
  // and a rendering can draw the controls in the new font, and its observers measure the row, first.
  // This states the rule (no kept width while a font loads); it does not reproduce a browser's order of
  // events, and the app's controls draw in system fonts only today.
  it('a web font drawn before its load is heard: the next measure reads the controls at the widths drawn now', async () => {
    __resetKeptFits()
    width = 60
    controlWidth = 20
    fonts.status = 'loading'
    await mount()
    const before = maps(keptFit<Shape>(key)!)
    controlWidth = 30
    controlReads = 0
    width = 90
    deliver()
    await runFrames()
    fonts.status = 'loaded'
    expect(controlReads, 'the controls read again').toBeGreaterThan(0)
    expect(maps(keptFit<Shape>(key)!), 'at the widths the font draws').not.toEqual(before)
    await unmount()
    width = 60
  })

  // A control's width changed with its key the same (a style sheet added later restyling the pills):
  // the observer reports that control at another width, and its kept width must not stand.
  it('a control the observer reports at another width with the same key: the next measure reads the controls again', async () => {
    __resetKeptFits()
    width = 60
    controlWidth = 20
    await mount()
    deliver()
    await runFrames()
    const before = maps(keptFit<Shape>(key)!)
    controlWidth = 30
    controlReads = 0
    width = 90
    deliver()
    await runFrames()
    expect(controlReads, 'the controls read again').toBeGreaterThan(0)
    expect(maps(keptFit<Shape>(key)!), 'at the widths drawn now').not.toEqual(before)
    await unmount()
    width = 60
  })

  // The row redrawn under a hidden ancestor (the `hidden` attribute, not in the key): its read finds no
  // box, so it keeps the widths of before. Shown again in the same shape (condensed, as it was before it
  // was hidden: its short widths are all kept), it must read them, not trust the key of that read.
  // The observer's report of the controls is left out, so this rule is tested alone.
  it('a read that found no box for a shown control does not keep its key: shown again, the controls read again', async () => {
    __resetKeptFits()
    width = 30
    controlWidth = 20
    await mount()
    deliver()
    await runFrames()
    expect(keptFit<Shape>(key)!.shape.condensed, 'a narrow row: its short forms').toBe(true)
    at.setAttribute('hidden', '')
    controlWidth = 30
    await act(async () => { root!.render(draw('Ask')) })
    at.removeAttribute('hidden')
    controlReads = 0
    deliver((el) => !el.closest('.composer-control'))
    // The first measure once shown, outside React's batch: the one that decides the shape it is drawn in.
    for (const f of frames.splice(0)) f()
    expect(controlReads, 'the first measure once shown reads the controls').toBeGreaterThan(0)
    await act(async () => {})
    await runFrames()
    expect(new Map(JSON.parse(maps(keptFit<Shape>(key)!))[1]).get('model'), 'the model\'s short width as drawn now').toBe(30)
    await unmount()
    width = 60
  })

  // Each part of the natural widths' key (ComposerControlsBar.tsx naturalWidthKey), changed alone.
  const keyChanges: Array<[string, () => Promise<void>]> = [
    ['a control\'s words', async () => { await act(async () => { root!.render(draw('Ask')) }) }],
    ['a class above the row', async () => { at.className = 'restyled'; deliver(); await runFrames() }],
    ['a data attribute of the page', async () => { doc.documentElement.setAttribute('data-wn-input', 'touch'); deliver(); await runFrames() }],
    ['the page\'s language', async () => { doc.documentElement.setAttribute('lang', 'de'); deliver(); await runFrames() }],
    ['the pixel ratio', async () => { (window as unknown as { devicePixelRatio: number }).devicePixelRatio = 2; deliver(); await runFrames() }],
    ['a web font loaded', async () => { fonts.dispatchEvent(new window.Event('loadingdone')); deliver(); await runFrames() }],
  ]
  for (const [what, change] of keyChanges) {
    it(`keeps copies: ${what} changed, the next measure reads the controls again, and the fit kept before holds its own maps`, async () => {
      __resetKeptFits()
      width = 60
      await mount()
      const first = keptFit<Shape>(key)!
      const before = maps(first)
      controlReads = 0
      width = 90
      await change()
      expect(controlReads, `${what}: the controls read again`).toBeGreaterThan(0)
      expect(maps(keptFit<Shape>(key)!), `${what}: at the new widths`).not.toEqual(before)
      expect(maps(first), 'the fit kept before holds its own maps').toEqual(before)
      await unmount()
      width = 60
      doc.documentElement.removeAttribute('data-wn-input')
      doc.documentElement.removeAttribute('lang')
      ;(window as unknown as { devicePixelRatio: number }).devicePixelRatio = 1
    })
  }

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

  it('a fit kept before the window changed is not used: a change of its width or pixel ratio, not of its height alone', async () => {
    __resetKeptFits()
    keepFit(fullKey('a'), { shape: { n: 1 }, drawnAs: '', width: 50 })
    expect(keptFit(fullKey('a'))).toBeDefined()
    resizeTo(1280)
    expect(keptFit(fullKey('a')), 'only its height changed (a phone\'s toolbar, docked devtools): a kept fit is one of width').toBeDefined()
    resizeTo(1000)
    expect(keptFit(fullKey('a')), 'fullscreen, a window dragged wider: decided for another window').toBeUndefined()
    const at = doc.createElement('div')
    doc.body.appendChild(at)
    const r = createRoot(at)
    await act(async () => { r.render(createElement(Probe, { k: 'a' })) })
    const h = handles.at(-1)!
    expect(h.was, 'a row drawn again after it starts as a first draw does').toBeUndefined()
    expect(h.takeKeptStart()).toBe(false)
    let made = 0
    const make = () => { made++; return { shape: { n: made }, drawnAs: '', width: 40 } }
    h.keep('s', make)
    expect(keptFit(fullKey('a')), 'kept again in this window: used').toBeDefined()
    resizeTo(1200)
    h.keep('s', make)
    expect(made, 'the same state is kept again after the window changed').toBe(2)
    expect(keptFit(fullKey('a'))?.shape.n).toBe(2)
    await act(async () => { r.unmount() })
    // Zoom or another display: the query for the ratio the window had answers otherwise.
    ratioChange(2)
    expect(keptFit(fullKey('a')), 'a pixel ratio change counts as a window change').toBeUndefined()
    expect(ratioQueries.at(-1), 'asked again for the ratio it has now').toBe('(resolution: 2dppx)')
    keepFit(fullKey('a'), { shape: { n: 3 }, drawnAs: '', width: 50 })
    ratioChange(1)
    expect(keptFit(fullKey('a')), 'and heard the next change too').toBeUndefined()
    expect(ratioQueries.at(-1)).toBe('(resolution: 1dppx)')
    at.remove()
  })

  it('confirms a kept start once the frame has laid the page out, and not once called off', async () => {
    __resetKeptFits()
    keepFit(fullKey('a'), { shape: { n: 1 }, drawnAs: '', width: 50 })
    const at = doc.createElement('div')
    doc.body.appendChild(at)
    const r = createRoot(at)
    await act(async () => { r.render(createElement(Probe, { k: 'a' })) })
    const h = handles.at(-1)!
    expect(h.takeKeptStart()).toBe(true)
    const ops: string[] = []
    h.checkKept(() => { ops.push('read'); return 7 }, (v) => { ops.push(`write ${v}`) })
    const stop = h.checkKept(() => { ops.push('stopped read'); return 1 }, () => { ops.push('stopped write') })
    stop()
    expect(ops, 'nothing inside the commit').toEqual([])
    afterLayoutFrame()
    expect(ops, 'read after the frame\'s layout, then its write; the one called off reads nothing').toEqual(['read', 'write 7'])
    // Its key moved on between the ask and the frame (another session in the same row): it reads
    // the page as it is.
    h.checkKept(() => { ops.push('read asked under a'); return 8 }, (v) => { ops.push(`write ${v}`) })
    await act(async () => { r.render(createElement(Probe, { k: 'b' })) })
    afterLayoutFrame()
    expect(ops.slice(2)).toEqual(['read asked under a', 'write 8'])
    await act(async () => { r.unmount() })
    at.remove()
  })
})

