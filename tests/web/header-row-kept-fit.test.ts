/**
 * A session header's tool row drawn again starts from the fit it was left in
 * (web/src/components/sessions/useSessionHeaderFit.ts, the store in web/src/components/common/kept-fit.ts),
 * so it is not measured inside the commit that draws it. That read laid the whole new page out before
 * the frame's own layout (2026-12-12, WebKit, the Org page's three session panels on every repeat visit).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'
import { __resetKeptFits } from '../../web/src/components/common/kept-fit'
import { useToolRowFit } from '../../web/src/components/sessions/useSessionHeaderFit'

// A page under linkedom: the row `width` wide, each item as ITEM_WIDTH says, frames and observer
// deliveries only when the test runs them.
const g = globalThis as unknown as Record<string, unknown>
const saved: Record<string, unknown> = {}
const GLOBALS = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'ResizeObserver',
  'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT']
let doc: Document
let width = 500
/** Layout reads, the row's own apart from its items'. */
let rowReads = 0
let itemReads = 0
let frames: Array<() => void> = []
let observers: Array<{ cb: ResizeObserverCallback; els: Element[] }> = []
const ITEM_WIDTH: Record<string, number> = { fork: 42, changed: 58, files: 44, terminal: 58, label: 20, lock: 22, expand: 22, close: 22 }

class HeldResizeObserver {
  private o: { cb: ResizeObserverCallback; els: Element[] }
  constructor(cb: ResizeObserverCallback) { this.o = { cb, els: [] }; observers.push(this.o) }
  observe(el: Element) { if (!this.o.els.includes(el)) this.o.els.push(el) }
  unobserve(el: Element) { this.o.els = this.o.els.filter((e) => e !== el) }
  disconnect() { observers = observers.filter((o) => o !== this.o) }
}

/** A frame: its callbacks, then the delivery after its layout of each observer that watches anything
 *  (every target it watches, as a first delivery is; after-layout.ts's, which watches <html>, among
 *  them, oldest first). `only`: just that observer's, and no frame callbacks. */
const runFrames = async () => { await act(async () => { for (const f of frames.splice(0)) f() }) }
const deliver = async (only?: (o: { els: Element[] }) => boolean) => {
  await act(async () => {
    if (!only) for (const f of frames.splice(0)) f()
    for (const o of [...observers]) {
      if (!o.els.length || (only && !only(o))) continue
      o.cb(o.els.map((target) => ({ target })) as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver)
    }
  })
}

beforeAll(() => {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
  for (const k of GLOBALS) saved[k] = g[k]
  const w = window as unknown as Record<string, unknown>
  w.requestAnimationFrame = (cb: () => void) => { frames.push(cb); return frames.length }
  w.cancelAnimationFrame = () => {}
  const proto = (w.Element as { prototype: Record<string, unknown> }).prototype
  proto.getBoundingClientRect = function (this: HTMLElement) {
    let px: number
    if (this.classList?.contains('session-meta-row-2')) { rowReads++; px = width }
    else {
      itemReads++
      px = this.dataset?.fitLabel !== undefined ? ITEM_WIDTH.label : ITEM_WIDTH[this.dataset?.headerId ?? ''] ?? 22
    }
    return { x: 0, y: 0, top: 0, left: 0, bottom: 20, right: px, width: px, height: 20 }
  }
  Object.assign(g, {
    window, document, navigator: w.navigator ?? { userAgent: 'node' },
    HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, MutationObserver: w.MutationObserver,
    ResizeObserver: HeldResizeObserver,
    requestAnimationFrame: w.requestAnimationFrame, cancelAnimationFrame: w.cancelAnimationFrame,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  doc = document as unknown as Document
})

afterAll(() => {
  for (const k of GLOBALS) g[k] = saved[k]
})

describe('a session header tool row drawn again', () => {
  const CHIPS = ['fork', 'changed', 'files', 'terminal']
  /** `count`: the words on the Changed chip (a count that moves while the row is away). */
  function Row({ sessionId, chips, count = '' }: { sessionId?: string; chips: string[]; count?: string }) {
    const ref = useRef<HTMLDivElement | null>(null)
    const fit = useToolRowFit(ref, sessionId)
    return createElement('div', { className: 'session-meta-row-2', ref, 'data-in-more': fit.inMore.join(',') },
      ...chips.map((id) => createElement('span', { key: id, 'data-header-id': id, 'data-hidden': fit.hidden.has(id) ? 'true' : 'false' },
        id === 'changed' ? `${id}${count}` : id)),
      ...['lock', 'expand', 'close'].map((id) => createElement('button', { key: id, type: 'button', 'data-header-id': id }, id)))
  }
  let root: Root | null = null
  let at: HTMLElement
  const reads = () => rowReads + itemReads
  // null: a row without a session (an undefined argument would take the default).
  const mount = async (sessionId: string | null = 's1', chips = CHIPS, count = '') => {
    at = doc.createElement('div'); doc.body.appendChild(at)
    const r = createRoot(at); root = r
    rowReads = 0; itemReads = 0
    await act(async () => { r.render(createElement(Row, { sessionId: sessionId ?? undefined, chips, count })) })
  }
  const unmount = async () => { const r = root; root = null; if (r) await act(async () => { r.unmount() }); at?.remove() }
  const hidden = () => [...at.querySelectorAll<HTMLElement>('[data-header-id][data-hidden="true"]')].map((e) => e.dataset.headerId)
  const inMore = () => at.querySelector<HTMLElement>('.session-meta-row-2')?.dataset.inMore ?? ''

  // What a case left asked for (a frame, the read after it) runs before the next case starts.
  afterEach(async () => { await unmount(); width = 500; await deliver(); await deliver() })

  it('is not measured in the commit that draws it, and starts as it was left', async () => {
    __resetKeptFits()
    width = 200
    await mount()
    expect(reads(), 'first drawn: measured as it mounts, as before').toBeGreaterThan(0)
    const left = { hidden: hidden(), inMore: inMore() }
    expect(left.hidden.length, 'a narrow row puts chips into "..."').toBeGreaterThan(0)
    await unmount()

    await mount()
    expect(reads(), 'drawn again: nothing read in its commit').toBe(0)
    expect(hidden()).toEqual(left.hidden)
    expect(inMore(), 'the "..." menu lists what it listed, from the first render').toBe(left.inMore)
    // Its first delivery comes after the frame's layout, where reads cost nothing: measured there,
    // the fit stands as it was left.
    const settled = at.querySelector('.session-meta-row-2')?.outerHTML
    await deliver()
    expect(reads(), 'measured in the delivery').toBeGreaterThan(0)
    expect(hidden()).toEqual(left.hidden)
    expect(at.querySelector('.session-meta-row-2')?.outerHTML, 'nothing drawn again').toBe(settled)
    expect(frames.length, 'nothing is left for a later frame').toBe(0)
  })

  it('with a chip wider than it was kept at (the same words: an icon, a font) is fitted in its first delivery', async () => {
    __resetKeptFits()
    width = 500
    await mount()
    expect(hidden()).toEqual([])
    await unmount()
    ITEM_WIDTH.files = 260
    try {
      await mount()
      expect(reads()).toBe(0)
      expect(hidden(), 'drawn from the kept fit first').toEqual([])
      await deliver()
      expect(hidden().length, 'the wider chip pushes the row\'s last ones into "..." before the frame paints').toBeGreaterThan(0)
      expect(frames.length).toBe(0)
    } finally {
      ITEM_WIDTH.files = 44
    }
  })

  it('drawn again in a commit its frame comes after (the row\'s own delivery first), waits for the read after the layout: nothing painted at once, nothing left for a later frame', async () => {
    __resetKeptFits()
    width = 500
    await mount()
    await unmount()
    await deliver(); await deliver()
    ITEM_WIDTH.files = 260
    try {
      await mount()
      expect(reads()).toBe(0)
      // The row's own first delivery before the read after the layout (that read waits for its frame).
      await deliver((o) => !o.els.includes(doc.documentElement) && o.els.some((e) => e.classList?.contains('session-meta-row-2')))
      expect(hidden(), 'not fitted in that delivery').toEqual([])
      expect(reads(), 'nothing measured there').toBe(0)
      expect(frames.length, 'no later fit asked: the read after the layout measures it').toBe(1)
      await deliver()
      expect(hidden().length, 'the read after the layout fits it').toBeGreaterThan(0)
    } finally {
      ITEM_WIDTH.files = 44
    }
  })

  it('drawn again hidden (no box), is fitted by its first delivery once it shows', async () => {
    __resetKeptFits()
    width = 500
    await mount()
    await unmount()
    await deliver(); await deliver()
    ITEM_WIDTH.files = 260
    width = 0
    const isHtml = (o: { els: Element[] }) => o.els.includes(doc.documentElement)
    const isRow = (o: { els: Element[] }) => !isHtml(o) && o.els.some((e) => e.classList?.contains('session-meta-row-2'))
    try {
      await mount()
      // Its frame: the read after the layout finds no box, so it fits nothing. A hidden row has no
      // delivery of its own.
      await runFrames()
      await deliver(isHtml)
      expect(hidden(), 'hidden: the kept fit stands').toEqual([])
      // Shown: its first delivery (the row and its items: an item resized with it) asks the next
      // frame's fit, and that frame fits it. No delivery comes after (nothing resizes again).
      width = 500
      await deliver(isRow)
      await runFrames()
      expect(hidden().length, 'fitted once it shows').toBeGreaterThan(0)
    } finally {
      ITEM_WIDTH.files = 44
    }
  })

  it('takes its kept start only as it mounts: shown for another session and back, it is measured', async () => {
    __resetKeptFits()
    width = 200
    await mount('s1')
    await unmount()
    await mount('s2')
    await unmount()
    await mount('s1')
    expect(reads(), 'kept start').toBe(0)
    rowReads = 0; itemReads = 0
    await act(async () => { root!.render(createElement(Row, { sessionId: 's2', chips: CHIPS })) })
    expect(reads(), 'another session on the same row: measured').toBeGreaterThan(0)
    rowReads = 0; itemReads = 0
    await act(async () => { root!.render(createElement(Row, { sessionId: 's1', chips: CHIPS })) })
    expect(reads(), 'back: its kept start was taken as it mounted').toBeGreaterThan(0)
  })

  it('at another width is fitted in its first delivery, before that frame paints', async () => {
    __resetKeptFits()
    width = 200
    await mount()
    await unmount()
    width = 500
    await mount()
    expect(reads()).toBe(0)
    await deliver()
    expect(itemReads, 'measured once its width is known to have moved').toBeGreaterThan(0)
    expect(hidden(), 'the wide row shows every chip in the same delivery').toEqual([])
    expect(frames.length, 'not a frame later').toBe(0)
  })

  it('drawn with other words on a chip it shows is not measured in its commit, and is fitted in its first delivery', async () => {
    __resetKeptFits()
    width = 500
    await mount('s1', CHIPS, ' 3')
    expect(hidden(), 'a wide row shows every chip').toEqual([])
    await unmount()
    await mount('s1', CHIPS, ' 12')
    expect(reads(), 'the same items: started from the kept fit').toBe(0)
    await deliver()
    expect(itemReads, 'the words moved: its items are measured, after the frame\'s layout').toBeGreaterThan(0)
    expect(frames.length, 'in that delivery, not a frame later').toBe(0)
  })

  it('drawn with other words on a chip it hid is measured in its commit: a hidden chip\'s width cannot be read again', async () => {
    __resetKeptFits()
    width = 200
    await mount('s1', CHIPS, ' 3')
    expect(hidden(), 'the narrow row hides Changed').toContain('changed')
    await unmount()
    await mount('s1', CHIPS, ' 12')
    expect(itemReads, 'measured as it mounts, every chip shown for it, as a first draw').toBeGreaterThan(0)
    expect(hidden()).toContain('changed')
  })

  it('drawn with other items is measured in its commit, as before', async () => {
    __resetKeptFits()
    width = 200
    await mount('s1', CHIPS)
    await unmount()
    await mount('s1', [...CHIPS, 'board'])
    expect(itemReads, 'a chip it was not fitted with: measured as it mounts').toBeGreaterThan(0)
    expect(hidden(), 'and fitted afresh: the new chip leaves before Changed').toContain('board')
  })

  it('keeps nothing for a row without a session, and one session\'s fit is not another\'s', async () => {
    __resetKeptFits()
    width = 200
    await mount(null)
    await unmount()
    await mount(null)
    expect(reads(), 'no session: measured each time').toBeGreaterThan(0)
    await unmount()
    await mount('s1')
    await unmount()
    await mount('s2')
    expect(reads(), 'another session: measured').toBeGreaterThan(0)
  })
})

describe('a tool row fitted as it mounts', () => {
  // Only a paint draws an item's short form (React renders data-hidden, not data-header-form): a fit
  // decided as the row mounted drew its short forms only once a resize changed the fit.
  it('draws the short forms the fit chose', async () => {
    __resetKeptFits()
    function Row() {
      const ref = useRef<HTMLDivElement | null>(null)
      const fit = useToolRowFit(ref)
      return createElement('div', { className: 'session-meta-row-2', ref },
        createElement('span', { 'data-header-id': 'slot:time', 'data-header-name': 'Time', 'data-hidden': fit.hidden.has('slot:time') ? 'true' : 'false' },
          createElement('i', null, 'icon'), createElement('span', { 'data-fit-label': '' }, 'You 2h')),
        ...['lock', 'expand', 'close'].map((id) => createElement('button', { key: id, type: 'button', 'data-header-id': id }, id)))
    }
    // The pill 120 px with its words, 100 without; the three buttons and their gaps 72, the group
    // gap 6: 198 with the words, 178 without, so a 190 px row shows the pill short.
    ITEM_WIDTH['slot:time'] = 120
    width = 190
    const at = doc.createElement('div'); doc.body.appendChild(at)
    const r = createRoot(at)
    try {
      await act(async () => { r.render(createElement(Row)) })
      expect(at.querySelector<HTMLElement>('[data-header-id="slot:time"]')?.dataset.headerForm).toBe('short')
    } finally {
      await act(async () => { r.unmount() })
      at.remove()
      delete ITEM_WIDTH['slot:time']
    }
  })
})
