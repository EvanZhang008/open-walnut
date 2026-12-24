/**
 * web/src/utils/page-vitals.ts: the page's own reading of how much it holds, logged beside the
 * Mac app's memory lines so growth in the window someone really uses can be traced.
 */
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { readPageVitals, registerPageVital } from '../../web/src/utils/page-vitals'

function page(html: string) {
  const { document, window } = parseHTML(`<!doctype html><html><body>${html}</body></html>`)
  Object.assign(window, { innerWidth: 2560, innerHeight: 1408, devicePixelRatio: 2, performance: { now: () => 30 * 60_000 } })
  return { document: document as unknown as Document, window: window as unknown as Window }
}

describe('page vitals', () => {
  it('counts what the page holds', () => {
    const { document, window } = page(`
      <div class="session-panel"><div class="session-history"><div class="session-msg">a</div><div class="session-msg">b</div></div></div>
      <div class="session-panel"><div class="session-history"><div class="session-msg">c</div></div></div>
      <img src="x.png"><canvas width="100" height="100"></canvas><svg></svg><iframe></iframe>`)
    const v = readPageVitals(document, window)
    expect(v).toMatchObject({ panels: 2, msgRows: 3, imgs: 1, canvases: 1, svgs: 1, iframes: 1, viewport: '2560x1408@2', ageMin: 30 })
    expect(v.nodes).toBeGreaterThan(10)
    expect(Number.isFinite(v.imgMpx) && Number.isFinite(v.scrollMpx)).toBe(true)
  })

  it('counts the animations held because they are out of view, not the ones a hidden box holds', () => {
    const { document, window } = page('<i data-motion-held="view"></i><i data-motion-held="view"></i><i data-motion-held=""></i><i></i>')
    const on = (el: Element) => ({ animationName: 'task-working-pulse', effect: { target: el } })
    Object.assign(document, { getAnimations: () => [...Array.from(document.querySelectorAll('i')).map(on), { constructor: { name: 'Animation' }, effect: null }] })
    expect(readPageVitals(document, window)).toMatchObject({ anims: 5, animsHeldOut: 2 })
  })

  it('adds a store\'s own probe, and a probe that throws never breaks the sample', () => {
    const { document, window } = page('<div></div>')
    const off = registerPageVital('historyRows', () => 42)
    const bad = registerPageVital('broken', () => { throw new Error('boom') })
    const v = readPageVitals(document, window)
    expect(v.historyRows).toBe(42)
    expect(v.broken).toBeUndefined()
    off(); bad()
    expect(readPageVitals(document, window).historyRows).toBeUndefined()
  })
})

describe('layer candidates', () => {
  it('names the scrollers that overflow and the elements with a layer hint, by first class', async () => {
    const { readLayerCandidates } = await import('../../web/src/utils/page-layer-candidates')
    const { document, window } = page(`
      <div class="session-history" data-k="hist">
        <div class="md-code wide" data-k="code"></div>
        <div class="md-code" data-k="code"></div>
        <div class="md-table" data-k="short"></div>
      </div>
      <div class="wn-glass-frost bar" data-k="glass"></div>
      <div class="sticky-head" data-k="sticky"></div>`)
    const styles: Record<string, Partial<CSSStyleDeclaration>> = {
      hist: { overflowY: 'auto' }, code: { overflowX: 'auto' }, short: { overflowX: 'auto' },
      glass: { transform: 'matrix(1, 0, 0, 1, 0, 0)' }, sticky: { position: 'sticky' },
    }
    const sizes: Record<string, [number, number, number, number]> = {
      hist: [800, 600, 800, 9000], code: [700, 200, 1500, 200], short: [700, 100, 700, 100],
    }
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-k]'))) {
      const [cw, ch, sw, sh] = sizes[el.dataset.k!] ?? [10, 10, 10, 10]
      Object.defineProperties(el, { clientWidth: { value: cw }, clientHeight: { value: ch }, scrollWidth: { value: sw }, scrollHeight: { value: sh } })
    }
    const win = ({ performance: window.performance,
      getComputedStyle: (el: HTMLElement) => ({
        overflowX: 'visible', overflowY: 'visible', willChange: 'auto', transform: 'none', filter: 'none', position: 'static',
        getPropertyValue: () => '', ...styles[el.dataset?.k ?? ''],
      }),
    }) as unknown as Window
    const v = readLayerCandidates(document, win)
    expect(v).toMatchObject({ scrollers: 3, chatScrollers: 2, layerHints: 2 })
    expect(v.topScrollers).toBe('md-code=2,session-history=1')
    expect(v.topLayerHints).toContain('wn-glass-frost=1')
    expect(v.scrollerMpx).toBeCloseTo(7.8, 1)
  })
})

describe('layer candidates, in chunks', () => {
  it('reads the same as one pass, yielding between chunks', async () => {
    const { readLayerCandidates, collectLayerCandidates } = await import('../../web/src/utils/page-layer-candidates')
    const { document } = page(Array.from({ length: 4000 }, (_, i) => `<div class="${i % 3 ? 'row' : 'pin'}"></div>`).join(''))
    const win = { performance: { now: () => 0 }, getComputedStyle: (el: HTMLElement) => ({
      overflowX: 'visible', overflowY: 'visible', willChange: 'auto', transform: 'none', filter: 'none',
      position: el.className === 'pin' ? 'sticky' : 'static', getPropertyValue: () => '' }) } as unknown as Window
    let yields = 0
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: () => void, ms?: number) => { yields++; return realSetTimeout(fn, ms) }) as typeof setTimeout
    try {
      const chunked = await collectLayerCandidates(document, win)
      expect(chunked).toEqual(readLayerCandidates(document, win))
      expect(chunked.layerHints).toBe(1334)
      expect(yields).toBeGreaterThanOrEqual(3)
    } finally { globalThis.setTimeout = realSetTimeout }
  })
})

describe('canvas census', () => {
  it('counts canvases made outside the document, never the ones in it, and holds none alive', async () => {
    const { installCanvasCensus, readCanvasCensus } = await import('../../web/src/utils/canvas-census')
    const { document } = page('<div id="host"></div>')
    installCanvasCensus(document)
    const inDoc = document.createElement('canvas') as HTMLCanvasElement
    Object.assign(inDoc, { width: 1000, height: 1000 })
    document.getElementById('host')!.appendChild(inDoc)
    const off = document.createElement('canvas') as HTMLCanvasElement
    Object.assign(off, { width: 2000, height: 1000 })
    document.createElement('div')
    const v = readCanvasCensus()
    expect(v).toMatchObject({ canvasesMade: 2, offCanvases: 1, offCanvasMpx: 2 })
    expect(off.width).toBe(2000)
  })

  // The attribute path (React sets a canvas's size as attributes) is covered in a real engine by
  // tests/e2e/browser/drawing-canvas-reuse.spec.ts: this DOM does not reflect attributes into size.
  it('counts every size change of a canvas and the pixels it allocates, never a set to the same size', async () => {
    const { installCanvasCensus, readCanvasCensus } = await import('../../web/src/utils/canvas-census')
    const { document } = page('<div id="host"></div>')
    installCanvasCensus(document)
    const start = readCanvasCensus()
    const c = document.createElement('canvas') as HTMLCanvasElement
    c.width = 2000 // 2000 x 150
    c.height = 1000 // 2000 x 1000
    c.width = 2000 // no change
    c.width = 3000 // 3000 x 1000
    c.setAttribute('id', 'x')
    const v = readCanvasCensus()
    expect(v.canvasResizes - start.canvasResizes).toBe(3)
    expect(Math.round((v.canvasResizeMpx - start.canvasResizeMpx) * 10) / 10).toBe(5.3)
    expect([c.width, c.height, c.id]).toEqual([3000, 1000, 'x'])
  })
})

describe('frame census', () => {
  it('counts frame callbacks asked for and not run, and lets cancel and run take them off', async () => {
    const { installFrameCensus, readFrameCensus } = await import('../../web/src/utils/frame-census')
    const queued = new Map<number, FrameRequestCallback>()
    let next = 0
    const win = {
      document: { visibilityState: 'hidden' },
      requestAnimationFrame: (cb: FrameRequestCallback) => { queued.set(++next, cb); return next },
      cancelAnimationFrame: (id: number) => { queued.delete(id) },
    } as unknown as Window
    installFrameCensus(win)
    const ids = Array.from({ length: 64 }, () => win.requestAnimationFrame(() => {}))
    expect(readFrameCensus().framesWaiting).toBe(64)
    win.cancelAnimationFrame(ids[0]!)
    for (const id of ids.slice(1, 11)) { const cb = queued.get(id)!; queued.delete(id); cb(0) }
    expect(readFrameCensus().framesWaiting).toBe(53)
    // Hidden, one call in 32 is sampled for who asked.
    expect(readFrameCensus().topFrameAskers).toMatch(/=64$/)
  })
})

describe('frame census: who asked', () => {
  it('names the frame after the wrapper by position, in V8 and JavaScriptCore stacks, minified or not', async () => {
    const { askerOf } = await import('../../web/src/utils/frame-census')
    expect(askerOf('Error\n    at win.requestAnimationFrame (https://x/assets/index-AbC.js:1:2345)\n    at poll (https://x/assets/vendor-XyZ.js:9:876)\n    at tick (https://x/a.js:1:1)'))
      .toBe('poll (https://x/assets/vendor-XyZ.js:9:876)')
    expect(askerOf('@https://x/assets/index-AbC.js:1:2345\nj@https://x/assets/vendor-XyZ.js:9:876?v=3\nk@https://x/a.js:1:1'))
      .toBe('j@https://x/assets/vendor-XyZ.js:9:876')
  })
})

describe('a sample on the return from a long hidden stretch', () => {
  it('samples once a minute after the page shows again from 10 hidden minutes, never after a short hide', async () => {
    const { vi } = await import('vitest')
    const { sampleOnReturn, AWAY_MS, RETURN_SAMPLE_MS } = await import('../../web/src/utils/page-vitals')
    vi.useFakeTimers()
    try {
      let state: DocumentVisibilityState = 'visible'
      let clock = 0
      const listeners: Array<() => void> = []
      const doc = {
        get visibilityState() { return state },
        addEventListener: (_: string, fn: () => void) => { listeners.push(fn) },
        removeEventListener: () => {},
      } as unknown as Document
      const set = (s: DocumentVisibilityState) => { state = s; for (const fn of listeners) fn() }
      const sample = vi.fn()
      const off = sampleOnReturn(sample, doc, () => clock)

      // Hidden for a minute, shown again: not a return.
      set('hidden'); clock += 60_000; set('visible')
      vi.advanceTimersByTime(RETURN_SAMPLE_MS * 2)
      expect(sample).not.toHaveBeenCalled()

      // Hidden for the away stretch: one sample a minute after it shows.
      set('hidden'); clock += AWAY_MS; set('visible')
      vi.advanceTimersByTime(RETURN_SAMPLE_MS - 1)
      expect(sample).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(sample).toHaveBeenCalledTimes(1)

      // Hidden again before the minute is up: the return sample is dropped.
      set('hidden'); clock += AWAY_MS; set('visible'); set('hidden')
      vi.advanceTimersByTime(RETURN_SAMPLE_MS * 2)
      expect(sample).toHaveBeenCalledTimes(1)
      off()
    } finally {
      vi.useRealTimers()
    }
  })
})
