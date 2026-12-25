/**
 * Reads of the page's boxes made after the frame's layout, not inside the commit that changed them
 * (web/src/utils/after-layout.ts): a read in a layout effect laid out the whole page the commit drew
 * before the frame did, once more after each write (2026-12-12, WebKit, the Org page on every visit).
 * useHeightVar (web/src/hooks/useHeightVar.ts) drawn again from a kept height writes it without a read
 * and confirms it there; drawn the first time it still measures in its commit, so the first frame's
 * transcript is padded by the real height.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useLayoutEffect, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

// A page under linkedom whose ResizeObserver delivers only when the test says, as a frame after its layout would.
const g = globalThis as unknown as Record<string, unknown>
const saved: Record<string, unknown> = {}
const GLOBALS = ['window', 'document', 'HTMLElement', 'Element', 'Node', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT']
let doc: Document
let observers: Array<{ cb: ResizeObserverCallback; els: Element[] }> = []
let frames: Array<() => void> = []
let heightReads = 0
let height = 48
/** The text box's height each read of an element holding one saw ('' before its fit). */
let boxSeen: string[] = []

class HeldResizeObserver {
  private o: { cb: ResizeObserverCallback; els: Element[] }
  constructor(cb: ResizeObserverCallback) { this.o = { cb, els: [] }; observers.push(this.o) }
  observe(el: Element) { if (!this.o.els.includes(el)) this.o.els.push(el) }
  unobserve(el: Element) { this.o.els = this.o.els.filter((e) => e !== el) }
  disconnect() { observers = observers.filter((o) => o !== this.o) }
}

/** A frame: its callbacks, then (after its layout) the observers that watch <html>, as its first pass does. */
const deliver = async () => {
  await act(async () => {
    for (const f of frames.splice(0)) f()
    for (const o of [...observers]) {
      if (o.els.includes(doc.documentElement)) o.cb(o.els.map((target) => ({ target })) as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver)
    }
  })
}
const htmlObserved = () => observers.some((o) => o.els.includes(doc.documentElement))

let afterLayout: typeof import('../../web/src/utils/after-layout').afterLayout
let useHeightVar: typeof import('../../web/src/hooks/useHeightVar').useHeightVar
let resetKept: typeof import('../../web/src/components/common/kept-fit').__resetKeptFits
let fitAfterCommit: typeof import('../../web/src/components/common/textarea-fit').fitAfterCommit

beforeAll(async () => {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
  for (const k of GLOBALS) saved[k] = g[k]
  const w = window as unknown as Record<string, unknown>
  const proto = (w.HTMLElement as { prototype: object }).prototype
  // An element holding a text box is 20 px plus the box's height once fitted (before: `height`).
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      heightReads++
      const box = this.querySelector?.('textarea')
      if (!box) return height
      boxSeen.push(box.style.height)
      return box.style.height ? 20 + parseFloat(box.style.height) : height
    },
  })
  Object.defineProperty(proto, 'getClientRects', { configurable: true, value: () => [{}] })
  Object.assign(g, {
    window, document, HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node,
    ResizeObserver: HeldResizeObserver,
    requestAnimationFrame: (cb: () => void) => { frames.push(cb); return frames.length },
    cancelAnimationFrame: () => {},
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  doc = document as unknown as Document
  ;({ afterLayout } = await import('../../web/src/utils/after-layout'))
  ;({ useHeightVar } = await import('../../web/src/hooks/useHeightVar'))
  ;({ __resetKeptFits: resetKept } = await import('../../web/src/components/common/kept-fit'))
  ;({ fitAfterCommit } = await import('../../web/src/components/common/textarea-fit'))
})

afterAll(() => {
  for (const k of GLOBALS) g[k] = saved[k]
})

beforeEach(async () => {
  // A delivery a failed case left asked for runs first, so the next case's asks are its own.
  await deliver()
  frames = []
  heightReads = 0
  height = 48
  boxSeen = []
})

describe('afterLayout', () => {
  it('reads in the delivery of <html>, after the frame\'s layout, every read before any write', async () => {
    const ops: string[] = []
    afterLayout(() => { ops.push('read a'); return 'a' }, (v) => { ops.push(`write ${v}`) })
    afterLayout(() => { ops.push('read b'); return 'b' }, (v) => { ops.push(`write ${v}`) })
    await Promise.resolve()
    expect(ops, 'nothing in the commit, nor in a microtask after it').toEqual([])
    expect(htmlObserved(), 'not observed inside the commit').toBe(false)
    await act(async () => { for (const f of frames.splice(0)) f() })
    expect(htmlObserved(), 'observed by the frame callback: the shallowest box, delivered first').toBe(true)
    await deliver()
    expect(ops).toEqual(['read a', 'read b', 'write a', 'write b'])
    expect(htmlObserved(), 'and left once delivered').toBe(false)
  })

  it('runs one asked for inside its delivery in that same delivery', async () => {
    const ops: string[] = []
    afterLayout(() => { ops.push('read'); return 1 }, () => { afterLayout(() => { ops.push('again') }) })
    await deliver()
    expect(ops).toEqual(['read', 'again'])
    expect(htmlObserved()).toBe(false)
  })

  it('hands its write nothing when the read found nothing to write', async () => {
    const ops: string[] = []
    afterLayout(() => { ops.push('read'); return undefined }, () => { ops.push('write') })
    afterLayout(() => { ops.push('read 0'); return 0 }, (v) => { ops.push(`write ${v}`) })
    await deliver()
    expect(ops).toEqual(['read', 'read 0', 'write 0'])
  })

  it('asks for the next frame\'s delivery afresh each time', async () => {
    const ops: string[] = []
    afterLayout(() => { ops.push('one') })
    await deliver()
    afterLayout(() => { ops.push('two') })
    await deliver()
    expect(ops).toEqual(['one', 'two'])
  })

  it('runs the rest of a delivery past one that throws, and is asked for again after it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const ops: string[] = []
      afterLayout(() => { throw new Error('read') })
      afterLayout(() => { ops.push('read'); return 1 }, () => { throw new Error('write') })
      afterLayout(() => { ops.push('last'); return 1 }, () => { ops.push('last write') })
      await deliver()
      expect(ops).toEqual(['read', 'last', 'last write'])
      afterLayout(() => { ops.push('next') })
      await deliver()
      expect(ops.at(-1), 'not stuck behind the one that threw').toBe('next')
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})

describe('useHeightVar', () => {
  /** A composer's text box whose fit is asked in the commit that draws it (textarea-fit.ts). */
  function Box() {
    const ref = useRef<HTMLTextAreaElement | null>(null)
    useLayoutEffect(() => {
      const el = ref.current
      if (!el) return
      Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 40 })
      fitAfterCommit(el, 'fit', { max: () => 200, overflow: false })
    }, [])
    return createElement('textarea', { ref })
  }
  function Panel({ keepAs, boxFits }: { keepAs?: string; boxFits?: boolean }) {
    const host = useRef<HTMLDivElement | null>(null)
    const header = useHeightVar(host, '--x-h', undefined, true, keepAs)
    return createElement('div', { ref: host, className: 'panel' }, createElement('div', { ref: header }, 'header', boxFits ? createElement(Box) : null))
  }
  const mount = async (keepAs?: string, boxFits = false) => {
    const at = doc.createElement('div'); doc.body.appendChild(at)
    const root = createRoot(at)
    await act(async () => { root.render(createElement(Panel, { keepAs, boxFits })) })
    const panel = at.querySelector('.panel') as HTMLElement
    return { panel, unmount: async () => { await act(async () => { root.unmount() }); at.remove() } }
  }
  const varOf = (panel: HTMLElement) => panel.style.getPropertyValue('--x-h') || ''

  it('drawn the first time, is measured in the commit that mounts it: its first frame pads by the real height', async () => {
    resetKept()
    const { panel, unmount } = await mount('s1:org')
    try {
      expect(heightReads, 'read in the commit').toBeGreaterThan(0)
      expect(varOf(panel), 'before any frame').toBe('48px')
    } finally { await unmount() }
  })

  it('drawn again with the height it was left at, starts from it with no read in its commit and confirms it after the frame\'s layout', async () => {
    resetKept()
    await (await mount('s1:org')).unmount()
    heightReads = 0
    const { panel, unmount } = await mount('s1:org')
    try {
      expect(heightReads, 'no height read inside the commit that draws it again').toBe(0)
      expect(varOf(panel), 'the kept height, written before any frame').toBe('48px')
      await deliver()
      expect(heightReads, 'read once the frame has laid the page out').toBeGreaterThan(0)
      expect(varOf(panel)).toBe('48px')
    } finally { await unmount() }
  })

  it('drawn again after its height moved, writes the new one in that delivery, before the frame paints', async () => {
    resetKept()
    await (await mount('s1:org')).unmount()
    height = 60
    const { panel, unmount } = await mount('s1:org')
    try {
      expect(varOf(panel)).toBe('48px')
      await deliver()
      expect(varOf(panel)).toBe('60px')
    } finally { await unmount() }
  })

  it('drawn again while its composer\'s box fits after the commit, is read again after that fit, before any frame', async () => {
    resetKept()
    await (await mount('s1:org')).unmount()
    // A draft typed elsewhere: the box is not drawn from its kept height and fits after this commit
    // (to 40 px: its element is 60 px then, 48 before).
    heightReads = 0
    const { panel, unmount } = await mount('s1:org', true)
    try {
      expect(heightReads, 'read after the box\'s fit').toBeGreaterThan(0)
      expect(boxSeen, 'never before it').toEqual(boxSeen.map(() => '40px'))
      expect(varOf(panel), 'the height with the fitted box, not the kept one, before any frame').toBe('60px')
    } finally { await unmount() }
  })

  it('drawn again while a box elsewhere fits after the commit, reads nothing in it', async () => {
    resetKept()
    await (await mount('s1:org')).unmount()
    heightReads = 0
    const at = doc.createElement('div'); doc.body.appendChild(at)
    const root = createRoot(at)
    // A question's answer box beside the panel, its fit asked first in the commit.
    await act(async () => { root.render(createElement('div', null, createElement(Box), createElement(Panel, { keepAs: 's1:org' }))) })
    try {
      expect(heightReads, 'no box inside it fitted: nothing read before the frame').toBe(0)
      expect(varOf(at.querySelector('.panel') as HTMLElement)).toBe('48px')
    } finally { await act(async () => { root.unmount() }); at.remove() }
  })

  it('keeps nothing without keepAs, nor for another place: those are measured in their commit', async () => {
    resetKept()
    await (await mount()).unmount()
    heightReads = 0
    const plain = await mount()
    try { expect(heightReads, 'no keepAs').toBeGreaterThan(0) } finally { await plain.unmount() }
    await (await mount('s1:org')).unmount()
    heightReads = 0
    const other = await mount('s1:home-column')
    try { expect(heightReads, 'another place').toBeGreaterThan(0) } finally { await other.unmount() }
  })

  it('writes on the boxes of its own panel alone: a panel inside it keeps the height of its own composer', async () => {
    const READERS = '.session-panel-body, .session-panel-body .session-history'
    function Chat({ name, on = true, children }: { name: string; on?: boolean; children?: unknown }) {
      const host = useRef<HTMLDivElement | null>(null)
      const composer = useRef<HTMLDivElement | null>(null)
      useHeightVar(host, '--x-h', composer, on, undefined, READERS)
      return createElement('div', { ref: host, className: 'session-panel' },
        createElement('div', { className: 'session-panel-diff-col' }, children as never),
        createElement('div', { className: 'session-panel-body', id: `${name}-body` }, createElement('div', { className: 'session-history', id: `${name}-history` })),
        createElement('div', { ref: composer, id: `${name}-composer` }))
    }
    const at = doc.createElement('div'); doc.body.appendChild(at)
    const root = createRoot(at)
    const draw = (on: boolean) => act(async () => { root.render(createElement(Chat, { name: 'outer', on }, createElement(Chat, { name: 'inner' }))) })
    const held = () => ['outer-body', 'outer-history', 'inner-body', 'inner-history'].map((id) => (at.querySelector(`#${id}`) as HTMLElement).style.getPropertyValue('--x-h') || '')
    await draw(true)
    expect(held()).toEqual(['48px', '48px', '48px', '48px'])
    // The outer composer gains a line; the inner one does not change size, so nothing runs for it.
    height = 72
    const grown = observers.filter((o) => o.els.includes(at.querySelector('#outer-composer')!))
    expect(grown.length).toBeGreaterThan(0)
    await act(async () => { for (const o of grown) o.cb([], o as unknown as ResizeObserver) })
    await deliver()
    expect(held()).toEqual(['72px', '72px', '48px', '48px'])
    await draw(false)
    expect(held(), 'and drops its own alone').toEqual(['', '', '48px', '48px'])
    await act(async () => { root.unmount() })
    at.remove()
  })
})
