/**
 * A composer's text box drawn again (an Org page visited again draws every composer anew) with the
 * text it was left with starts at the height it was left at and is not fitted inside the commit that
 * draws it, nor in the microtask after it: once the frame has laid the page out (after-layout.ts) it
 * reads its width and room, and only a box at another width, or short of room, is fitted, on the next
 * frame. Fitted after its commit, its read laid out the whole page the commit drew (2026-12-12,
 * WebKit). Its width is not read before the frame either: its width observer read it in an effect
 * that can run before the frame. A box drawn the first time, or with other text, still fits after its
 * commit, so its first frame shows the height it fits to. One left with a fit still to run keeps nothing.
 *
 * The real ChatInput on a linkedom document, its leaf popups and mic stubbed (as
 * chat-input-away-draft.test.ts), with a ResizeObserver that delivers only when the test says.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }))
vi.mock('../../web/src/components/chat/MentionPalette', () => ({ MentionPalette: () => null }))
vi.mock('../../web/src/components/chat/FileMentionPopup', () => ({ FileMentionPopup: () => null }))
vi.mock('../../web/src/components/chat/CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('@/commands/index', () => ({ searchCommands: () => [], getCommand: () => undefined }))
vi.mock('@/hooks/useChat', () => ({ MAX_QUEUE_SIZE: 10 }))

import { ChatInput } from '../../web/src/components/chat/ChatInput'
import { __resetKeptFits } from '../../web/src/components/common/kept-fit'

class MemoryStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}

let doc: Document
let reads: string[] = []
let boxWidth = 300
let observers: Array<{ cb: ResizeObserverCallback; els: Element[] }> = []
let frames: Array<() => void> = []
/** A text box's style written while it is on the page: after a read of the commit, the next read lays the page out again. */
let onPageWrites: string[] = []

class HeldResizeObserver {
  private o: { cb: ResizeObserverCallback; els: Element[] }
  constructor(cb: ResizeObserverCallback) { this.o = { cb, els: [] }; observers.push(this.o) }
  observe(el: Element) { if (!this.o.els.includes(el)) this.o.els.push(el) }
  unobserve(el: Element) { this.o.els = this.o.els.filter((e) => e !== el) }
  disconnect() { observers = observers.filter((o) => o !== this.o) }
}

/** A frame: its callbacks, then (after its layout) the observers of <html>, as its first pass does. */
const deliver = async () => {
  await act(async () => {
    for (const f of frames.splice(0)) f()
    for (const o of [...observers]) {
      if (o.els.includes(doc.documentElement)) o.cb(o.els.map((target) => ({ target })) as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver)
    }
  })
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
  // Two lines of text measure 52 px (each wraps in two below 250 px wide); every read is counted.
  const area = (dom.window as unknown as { HTMLTextAreaElement: { prototype: object } }).HTMLTextAreaElement.prototype
  // linkedom's text area keeps what React gives it as defaultValue; a value of its own, as a browser's.
  const values = new WeakMap<object, string>()
  Object.defineProperty(area, 'value', {
    configurable: true,
    get(this: HTMLTextAreaElement) { return values.get(this) ?? (this as unknown as { defaultValue?: string }).defaultValue ?? '' },
    set(this: HTMLTextAreaElement, v: string) { values.set(this, String(v)) },
  })
  const lines = (el: HTMLTextAreaElement) => Math.max(1, (el.value || '').split('\n').length)
  Object.defineProperty(area, 'scrollHeight', { configurable: true, get(this: HTMLTextAreaElement) { reads.push('scrollHeight'); return lines(this) * (boxWidth < 250 ? 2 : 1) * 20 + 12 } })
  Object.defineProperty(area, 'clientHeight', { configurable: true, get(this: HTMLTextAreaElement) { reads.push('clientHeight'); return parseFloat(this.style.height) || 32 } })
  Object.defineProperty(area, 'clientWidth', { configurable: true, get() { reads.push('clientWidth'); return boxWidth } })
  let proto: object | null = area
  while (proto && !Object.getOwnPropertyDescriptor(proto, 'style')) proto = Object.getPrototypeOf(proto)
  const style = Object.getOwnPropertyDescriptor(proto!, 'style')!
  Object.defineProperty(area, 'style', {
    configurable: true,
    get(this: HTMLTextAreaElement) {
      const real = style.get!.call(this) as CSSStyleDeclaration
      const el = this
      return new Proxy(real, {
        set(t, k, v) { if (el.isConnected && typeof k === 'string') onPageWrites.push(k); (t as unknown as Record<string, unknown>)[k] = v; return true },
        get(t, k) { const v = Reflect.get(t, k, t); return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v },
      })
    },
  })
})

let storage: MemoryStorage
beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', HeldResizeObserver)
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('getComputedStyle', () => ({ maxHeight: 'none', paddingTop: '0px', paddingBottom: '0px' }))
  // A delivery a failed case left asked for runs first, so the next case's asks are its own.
  await deliver()
  storage = new MemoryStorage()
  vi.stubGlobal('localStorage', storage)
  __resetKeptFits()
  reads = []
  frames = []
  onPageWrites = []
  boxWidth = 300
})

afterEach(() => { vi.unstubAllGlobals() })

const widthReads = (from = 0) => reads.slice(from).filter((r) => r === 'clientWidth').length

type Props = Parameters<typeof ChatInput>[0]

/** The React props on a DOM node (react-dom keeps them there), to call its own handlers. */
function reactProps(node: Element): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  if (!key) throw new Error('no React props on the node')
  return (node as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key]!
}

async function mount(props: Partial<Props>) {
  const el = doc.createElement('div')
  doc.body.appendChild(el)
  const root: Root = createRoot(el as unknown as Element)
  await act(async () => { root.render(createElement(ChatInput, { onSend: vi.fn(), ...props } as Props)) })
  const box = el.querySelector('textarea') as unknown as HTMLTextAreaElement
  return { box, unmount: async () => { await act(async () => { root.unmount() }); el.remove() } }
}

const DRAFT = 'first line\nsecond line'

/** Drawn, shown for a frame (where its width is read), and left: what it keeps. */
async function drawnAndLeft(draftKey: string) {
  const first = await mount({ draftKey })
  await deliver()
  await first.unmount()
  reads = []
  onPageWrites = []
}

describe('a composer box drawn again', () => {
  it('drawn the first time, fits after its commit, before any frame', async () => {
    storage.setItem('draft:session:kept-a', DRAFT)
    const { box, unmount } = await mount({ draftKey: 'draft:session:kept-a' })
    try {
      expect(reads, 'read after its commit (a microtask, before the frame)').toContain('scrollHeight')
      expect(widthReads(), 'its width is not read before the frame').toBe(0)
      expect(box.style.height).toBe('52px')
      await deliver()
      expect(widthReads(), 'read once the frame has laid the page out').toBe(1)
      expect(frames, 'and nothing more is asked').toEqual([])
    } finally { await unmount() }
  })

  it('with the text it was left with, starts at its height with no fit in its commit and confirms it after the frame\'s layout', async () => {
    storage.setItem('draft:session:kept-b', DRAFT)
    await drawnAndLeft('draft:session:kept-b')
    const { box, unmount } = await mount({ draftKey: 'draft:session:kept-b' })
    try {
      await Promise.resolve()
      expect(reads, 'no read in the commit that draws it again, nor in a microtask after it').toEqual([])
      expect(box.style.height, 'the height it was left at, before any frame').toBe('52px')
      expect(onPageWrites, 'made at that height with the box, not written once the box is on the page').toEqual([])
      await deliver()
      expect(reads, 'its room read once the frame has laid the page out').toContain('scrollHeight')
      expect(widthReads(), 'and its width: once for the kept height, once for its width observer').toBe(2)
      expect(frames, 'at the width it was fitted to, nothing more is asked').toEqual([])
      expect(box.style.height).toBe('52px')
    } finally { await unmount() }
  })

  it('drawn again at another width, is fitted on the next frame, not inside the delivery', async () => {
    storage.setItem('draft:session:kept-w', DRAFT)
    await drawnAndLeft('draft:session:kept-w')
    boxWidth = 500
    const { box, unmount } = await mount({ draftKey: 'draft:session:kept-w' })
    try {
      expect(reads).toEqual([])
      box.style.height = '80px' // as kept at the narrower width (a fit there wrapped more)
      await deliver()
      expect(box.style.height, 'nothing written inside the delivery').toBe('80px')
      expect(frames.length, 'a fit asked for the next frame').toBeGreaterThan(0)
      await act(async () => { for (const f of frames.splice(0)) f() })
      expect(box.style.height, 'fitted in full there (wider)').toBe('52px')
    } finally { await unmount() }
  })

  it('drawn again narrower, only grows, on the next frame', async () => {
    storage.setItem('draft:session:kept-n', DRAFT)
    await drawnAndLeft('draft:session:kept-n')
    boxWidth = 200
    const { box, unmount } = await mount({ draftKey: 'draft:session:kept-n' })
    try {
      expect(reads).toEqual([])
      expect(box.style.height).toBe('52px')
      await deliver()
      expect(box.style.height, 'nothing written inside the delivery').toBe('52px')
      await act(async () => { for (const f of frames.splice(0)) f() })
      expect(box.style.height, 'grown there to its wrapped lines').toBe('92px')
    } finally { await unmount() }
  })

  it('kept at its max and scrolling, with that max still its max, asks no fit', async () => {
    const long = Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n')
    storage.setItem('draft:session:kept-max', long)
    await drawnAndLeft('draft:session:kept-max')
    const { box, unmount } = await mount({ draftKey: 'draft:session:kept-max' })
    try {
      expect(box.style.height, 'its max (200 px), its text taller').toBe('200px')
      expect(box.style.overflowY).toBe('auto')
      await deliver()
      expect(frames, 'it stands: no fit asked on every visit for a text taller than its room').toEqual([])
      expect(box.style.height).toBe('200px')
    } finally { await unmount() }
  })

  it('kept taller than its max is now, shrinks to it on the next frame', async () => {
    storage.setItem('draft:session:kept-low', DRAFT)
    boxWidth = 200
    await drawnAndLeft('draft:session:kept-low')
    vi.stubGlobal('getComputedStyle', () => ({ maxHeight: '60px', paddingTop: '0px', paddingBottom: '0px' }))
    const { box, unmount } = await mount({ draftKey: 'draft:session:kept-low' })
    try {
      expect(box.style.height, 'kept at its wrapped lines, before its max came down').toBe('92px')
      await deliver()
      expect(box.style.height, 'nothing written inside the delivery').toBe('92px')
      await act(async () => { for (const f of frames.splice(0)) f() })
      expect(box.style.height, 'fitted to its max, scrolling past it').toBe('60px')
      expect(box.style.overflowY).toBe('auto')
    } finally { await unmount() }
  })

  it('typed into before its check, is fitted in full, not only grown from its kept height', async () => {
    storage.setItem('draft:session:kept-t', DRAFT)
    boxWidth = 200
    await drawnAndLeft('draft:session:kept-t')
    boxWidth = 500
    const { box, unmount } = await mount({ draftKey: 'draft:session:kept-t' })
    try {
      expect(box.style.height, 'kept at 200 px wide').toBe('92px')
      // A key before the first frame: the check is called off with the commit it was asked in.
      await act(async () => { reactProps(box as unknown as Element).onChange!({ target: { value: `${DRAFT} x` } }) })
      await deliver()
      await act(async () => { for (const f of frames.splice(0)) f() })
      expect(box.style.height, 'at 500 px its two lines fit in 52, not the 92 it was kept at').toBe('52px')
    } finally { await unmount() }
  })

  it('left with a fit still to run, keeps nothing: drawn again it starts from the height it was last fitted to', async () => {
    storage.setItem('draft:session:kept-f', DRAFT)
    await drawnAndLeft('draft:session:kept-f')
    boxWidth = 500
    const moved = await mount({ draftKey: 'draft:session:kept-f' })
    await deliver()
    expect(frames.length, 'a fit asked for the next frame').toBeGreaterThan(0)
    moved.box.style.height = '80px'
    await moved.unmount()
    const { box, unmount } = await mount({ draftKey: 'draft:session:kept-f' })
    try {
      expect(box.style.height, 'kept at 300 px wide, not the height left with its fit due').toBe('52px')
    } finally { await unmount() }
  })

  it('with other text, or for another draft, fits after its commit as a first draw does', async () => {
    storage.setItem('draft:session:kept-c', DRAFT)
    await drawnAndLeft('draft:session:kept-c')
    storage.setItem('draft:session:kept-c', 'one line')
    const other = await mount({ draftKey: 'draft:session:kept-c' })
    try {
      expect(reads, 'other text').toContain('scrollHeight')
      expect(other.box.style.height).toBe('32px')
    } finally { await other.unmount() }
    storage.setItem('draft:session:kept-d', DRAFT)
    reads = []
    const fresh = await mount({ draftKey: 'draft:session:kept-d' })
    try { expect(reads, 'another draft').toContain('scrollHeight') } finally { await fresh.unmount() }
  })
})
