/**
 * The page's text boxes are fitted together (web/src/components/common/textarea-fit.ts).
 *
 * A fit writes a box's height to auto and reads its scroll height: a write then a read, so boxes
 * fitted one by one laid the whole page out once each. On the user's Home (43 to 45 composers and
 * answer boxes mounted) that was 138 ms at boot and again for each composer a column opening
 * narrowed (2026-12-10, a profile of his data). Asked together, every write comes before every read.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useLayoutEffect, useRef } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'
import { MemoryRouter } from '../../web/node_modules/react-router-dom'
import { afterCommitFits, dropFitNextFrame, fitAfterCommit, fitDue, fitNextFrame } from '../../web/src/components/common/textarea-fit'
import { fitRowsAfterCommit } from '../../web/src/components/common/fit-rows'
import { AnswerBox } from '../../web/src/components/common/AnswerBox'
import { useHeightVar } from '../../web/src/hooks/useHeightVar'

type Op = `w:${string}=${string}` | `r:${string}`
let log: Op[] = []

/** A text box whose height writes and size reads go in the log; its text is `lines` lines of 20 px. */
function box(name: string, lines: number, client = 20) {
  const style: Record<string, string> = {}
  const el = {
    isConnected: true,
    style: new Proxy(style, { set(t, k, v) { log.push(`w:${name}.${String(k)}=${String(v)}`); t[k as string] = v; return true } }),
    get scrollHeight() { log.push(`r:${name}`); return lines * 20 },
    get clientHeight() { log.push(`r:${name}`); return client },
    get clientWidth() { log.push(`r:${name}`); return 300 },
  }
  return { el: el as unknown as HTMLTextAreaElement, style }
}

const g = globalThis as unknown as Record<string, unknown>
const computed = () => ({ maxHeight: '100px', paddingTop: '6px', paddingBottom: '6px' })
beforeEach(() => {
  log = []
  g.getComputedStyle = computed
  g.requestAnimationFrame = (cb: () => void) => { queueMicrotask(cb); return 1 }
  g.cancelAnimationFrame = () => {}
})
afterEach(() => { delete g.getComputedStyle; delete g.requestAnimationFrame; delete g.cancelAnimationFrame })

/** Each read after a write means the page was laid out again for it. */
const layouts = (ops: Op[]) => {
  let n = 0
  let dirty = false
  for (const op of ops) {
    if (op.startsWith('w')) dirty = true
    else if (dirty) { n += 1; dirty = false }
  }
  return n
}

describe('boxes fitted together', () => {
  it('lays the page out once for every box asked in one commit', async () => {
    const boxes = Array.from({ length: 12 }, (_, i) => box(`b${i}`, (i % 4) + 1))
    for (const b of boxes) fitAfterCommit(b.el, 'fit')
    expect(log).toEqual([]) // nothing before the commit's effects are done
    await Promise.resolve()
    expect(layouts(log)).toBe(1)
    expect(boxes.map((b) => b.style.height)).toEqual(boxes.map((_, i) => `${Math.min(((i % 4) + 1) * 20, 100)}px`))
  })

  it('grows a narrowed box only when its text wraps past it, never collapsing it first', async () => {
    const wraps = box('wraps', 3, 40)
    const fits = box('fits', 1, 40)
    fitNextFrame(wraps.el, 'grow')
    fitNextFrame(fits.el, 'grow')
    await Promise.resolve()
    expect(log.filter((op) => op.startsWith('w:wraps.height'))).toEqual(['w:wraps.height=60px'])
    expect(log.filter((op) => op.startsWith('w:fits'))).toEqual([])
  })

  it('works out every mode a box was asked with once, and a full fit wins', async () => {
    const b = box('b', 2, 40)
    let asked = 0
    const mode = () => { asked += 1; return 'fit' as const }
    fitNextFrame(b.el, mode)
    fitNextFrame(b.el, 'grow')
    fitNextFrame(b.el, mode)
    await Promise.resolve()
    expect(asked).toBe(1)
    expect(log.filter((op) => op.startsWith('w:b.height'))).toEqual(['w:b.height=auto', 'w:b.height=40px'])
  })

  it('fits answer boxes with the composers, to their rows, scrolling as before', async () => {
    const answer = box('answer', 9)
    const composer = box('composer', 2)
    fitRowsAfterCommit(answer.el, 5)
    fitAfterCommit(composer.el, 'fit')
    await Promise.resolve()
    expect(layouts(log)).toBe(1)
    expect(answer.style.height).toBe('112px') // five 20 px rows and their padding
    expect(answer.style.overflowY).toBeUndefined()
    expect(composer.style.overflowY).toBe('hidden')
  })

  it('keeps a commit\'s asks and a frame\'s apart', async () => {
    const resized = box('resized', 2)
    const mounted = box('mounted', 3)
    const frames: Array<() => void> = []
    g.requestAnimationFrame = (cb: () => void) => { frames.push(cb); return frames.length }
    fitNextFrame(resized.el, 'fit')
    fitAfterCommit(mounted.el, 'fit')
    await Promise.resolve()
    expect(mounted.style.height).toBe('60px')
    expect(resized.style.height).toBeUndefined() // still waits for its frame
    expect(frames.length).toBe(1)
    frames[0]!()
    expect(resized.style.height).toBe('40px')
  })

  it('asks for no frame once the only box in it took its ask back', () => {
    const b = box('b', 2)
    const asked: number[] = []
    const cancelled: number[] = []
    g.requestAnimationFrame = () => { asked.push(asked.length + 1); return asked.length }
    g.cancelAnimationFrame = (id: number) => { cancelled.push(id) }
    fitNextFrame(b.el, 'fit')
    dropFitNextFrame(b.el)
    expect(cancelled).toEqual(asked)
    fitNextFrame(b.el, 'fit') // a new ask asks for a new frame
    expect(asked.length).toBe(2)
    dropFitNextFrame(b.el)
  })

  it('fits nothing that left the page', () => {
    const gone = box('gone', 2)
    ;(gone.el as unknown as { isConnected: boolean }).isConnected = false
    fitAfterCommit(gone.el, 'fit')
    fitDue()
    expect(log).toEqual([])
  })

  it('reads a measure asked after the fits, after every box\'s height is written', async () => {
    const b = box('b', 2)
    let seen = ''
    afterCommitFits(() => { seen = 'early' }) // nothing asked yet: not kept
    fitAfterCommit(b.el, 'fit')
    afterCommitFits(() => { seen = b.style.height ?? ''; return () => log.push('w:host.var=x') })
    await Promise.resolve()
    expect(seen).toBe('40px')
    expect(log.at(-1)).toBe('w:host.var=x')
  })
})

describe('the real boxes, mounted together', () => {
  let root: Root | null = null
  let window: Window & typeof globalThis
  /** Box writes since the last size read: a read then is a layout of the page. */
  let snapshot = ''
  let reads = 0
  let relayouts = 0
  /** A box's text, however React put it there (linkedom has no defaultValue of its own: React's lands as a plain field). */
  const textOf = (t: HTMLTextAreaElement) => t.value || (t as unknown as { defaultValue?: string }).defaultValue || ''
  const boxes = () => [...window.document.querySelectorAll('textarea')] as HTMLTextAreaElement[]
  const heights = () => boxes().map((t) => t.style.height).join('|')
  const read = () => {
    reads += 1
    const now = heights()
    if (now !== snapshot) { relayouts += 1; snapshot = now }
  }

  beforeAll(() => {
    const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
    window = dom.window as unknown as Window & typeof globalThis
    g.window = dom.window
    g.document = dom.document
    g.Node = dom.window.Node
    g.HTMLElement = dom.window.HTMLElement
    g.IS_REACT_ACT_ENVIRONMENT = true
    g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    const area = dom.window.HTMLTextAreaElement.prototype as unknown as object
    Object.defineProperty(area, 'scrollHeight', { configurable: true, get(this: HTMLTextAreaElement) { read(); return textOf(this).split('\n').length * 20 + 12 } })
    Object.defineProperty(area, 'clientHeight', { configurable: true, get(this: HTMLTextAreaElement) { read(); return parseFloat(this.style.height) || 32 } })
    // A wrapper's height is its box's (useHeightVar reads it); nothing else has a box here.
    const el = dom.window.HTMLElement.prototype as unknown as object
    Object.defineProperty(el, 'getClientRects', { configurable: true, value: () => [] })
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get(this: HTMLElement) { read(); const t = this.querySelector('textarea'); return t ? parseFloat(t.style.height) || 0 : 0 } })
  })
  beforeEach(() => { snapshot = ''; reads = 0; relayouts = 0 })
  afterEach(async () => { if (root) { await act(async () => { root!.unmount() }); root = null } })

  async function mount(node: unknown) {
    const host = window.document.createElement('div')
    window.document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => { root!.render(node as never) })
    snapshot = heights()
  }

  it('twelve answer boxes mounted in one commit are fitted with one layout, each to its text', async () => {
    const texts = Array.from({ length: 12 }, (_, i) => Array.from({ length: (i % 4) + 1 }, (_, l) => `line ${l}`).join('\n'))
    snapshot = ''
    const host = window.document.createElement('div')
    window.document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(createElement(MemoryRouter, null, createElement('div', null, texts.map((t, i) => createElement(AnswerBox, { key: i, value: t, onChange: () => {}, maxRows: 5 })))) as never)
    })
    expect(boxes().map((b) => b.style.height)).toEqual(texts.map((t) => `${t.split('\n').length * 20 + 12}px`))
    expect(reads).toBeGreaterThan(0)
    expect(relayouts).toBe(1)
  })

  it('a panel padding by its composer\'s height reads the fitted height in the same commit', async () => {
    function Composer() {
      const ref = useRef<HTMLTextAreaElement>(null)
      useLayoutEffect(() => { if (ref.current) fitAfterCommit(ref.current, 'fit') }, [])
      return createElement('textarea', { ref, defaultValue: 'one\ntwo\nthree' })
    }
    function Panel() {
      const panel = useRef<HTMLDivElement>(null)
      const wrap = useRef<HTMLDivElement>(null)
      useHeightVar(panel, '--sp-composer-h', wrap)
      return createElement('div', { ref: panel, className: 'panel' }, createElement('div', { ref: wrap }, createElement(Composer)))
    }
    await mount(createElement(Panel))
    const panel = window.document.querySelector('.panel') as HTMLElement
    expect(panel.style.getPropertyValue('--sp-composer-h')).toBe('72px')
  })
})
