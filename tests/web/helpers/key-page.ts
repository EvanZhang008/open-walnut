/**
 * A page that says what one key in a text box costs it: how often a part drew, what was read of the layout, and
 * how often the page was laid out. A read lays the page out only when something changed since the last layout
 * (`layouts`, the forced ones); what is still changed when the key is over is laid out once more by the frame
 * itself (`frame`). Real React on a linkedom document; every size is worked out from the text and the style.
 */
import { parseHTML } from 'linkedom'

/** Characters in a line of the text box, the height of a line, and the room over and under the text. */
export const COLS = 40, LINE = 20, PAD = 12
/** The most lines the box shows; a longer text scrolls. */
export const MAX_LINES = 5
export const MAX = MAX_LINES * LINE + PAD

/** The lines `text` takes: words whole while they fit, a Han letter (two wide) a word of its own, a word longer than a line cut, spaces at a line's end over the edge. */
export function linesOf(text: string, cols = COLS): number {
  let lines = 0
  for (const para of text.split('\n')) {
    let at = 0
    lines++
    for (const word of para.match(/(?:\p{Script=Han}|[^\s\p{Script=Han}]+)?\s*/gu) ?? []) {
      const bare = word.trimEnd(), wide = /^\p{Script=Han}/u.test(bare) ? 2 : bare.length
      if (at && at + wide > cols) { lines++; at = 0 }
      const over = Math.max(0, Math.ceil(wide / cols) - 1)
      lines += over
      at += wide - over * cols + word.length - bare.length
    }
  }
  return lines
}

export interface Cost { reads: Record<string, number>; layouts: number; frame: 0 | 1 }
export interface KeyPage {
  doc: Document
  /** The width of the box, in characters. */
  cols: number
  /** Runs the next frame's callbacks. */
  frames: () => void
  /** What was asked and laid out since the last `start`. */
  start: () => void
  /** The browser puts `text` in the box: past React's own watch of the value, as a key does. */
  type: (box: HTMLTextAreaElement, text: string) => void
  cost: () => Cost
}

const SIZES = ['scrollHeight', 'scrollWidth', 'clientHeight', 'clientWidth', 'clientTop', 'clientLeft', 'offsetHeight', 'offsetWidth', 'offsetTop', 'offsetLeft', 'offsetParent'] as const

/** Puts the page in the globals (a test file of its own: they stay). */
export function keyPage(): KeyPage {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  const win = dom.window as unknown as Record<string, { prototype: object }>
  const doc = dom.document as unknown as Document
  // React hears a text box's input event only where the document says it has one (load react-dom after this).
  ;(doc as unknown as Record<string, unknown>).oninput = null
  let reads: Record<string, number> = {}, layouts = 0, changed = false
  let due: Array<() => void> = []
  const page = { cols: COLS }
  const read = (what: string) => { reads[what] = (reads[what] ?? 0) + 1; if (changed) { layouts++; changed = false } }
  // React writes an input's name and type off and on again at each draw (the composer's own, not drawn, takes files).
  const touch = (n: Node | null) => { if (n?.isConnected && (n as Element).tagName !== 'INPUT') changed = true }
  const isBox = (el: Element) => el.tagName === 'TEXTAREA'
  const natural = (el: Element) => linesOf((el as HTMLTextAreaElement).value, page.cols) * LINE + PAD
  const height = (el: Element) => (isBox(el) ? Math.min(MAX, parseFloat((el as HTMLElement).style.height) || LINE + PAD) : 100)
  const proto = win.HTMLElement!.prototype
  for (const k of SIZES) {
    Object.defineProperty(proto, k, { configurable: true, get(this: HTMLElement) {
      read(k)
      if (k === 'offsetParent') return this.parentElement
      if (k === 'scrollHeight') return isBox(this) ? Math.max(natural(this), height(this)) : 100
      return k === 'clientHeight' || k === 'offsetHeight' ? height(this) : k.endsWith('Width') ? page.cols * 8 : 0
    } })
  }
  const scrolled = new WeakMap<object, number>()
  for (const k of ['scrollTop', 'scrollLeft']) {
    Object.defineProperty(proto, k, { configurable: true, get(this: HTMLElement) { read(k); return scrolled.get(this) ?? 0 }, set(this: HTMLElement, v: number) { read(`${k}=`); scrolled.set(this, v) } })
  }
  const rect = (el: Element) => ({ top: 0, left: 0, right: 400, bottom: height(el), width: 400, height: height(el), x: 0, y: 0 })
  Object.defineProperty(proto, 'getBoundingClientRect', { configurable: true, value(this: Element) { read('getBoundingClientRect'); return rect(this) } })
  Object.defineProperty(proto, 'getClientRects', { configurable: true, value(this: Element) { read('getClientRects'); return [rect(this)] } })
  Object.defineProperty(proto, 'innerText', { configurable: true, get(this: Element) { read('innerText'); return this.textContent } })

  // linkedom's text area keeps what React gives it as defaultValue; a value and a caret of its own, as a browser's.
  const area = win.HTMLTextAreaElement!.prototype
  const values = new WeakMap<object, string>(), carets = new WeakMap<object, number>()
  Object.defineProperty(area, 'value', { configurable: true,
    get(this: HTMLTextAreaElement) { return values.get(this) ?? this.defaultValue ?? '' },
    set(this: HTMLTextAreaElement, v: string) { if (values.get(this) !== v) touch(this); values.set(this, String(v)) } })
  for (const k of ['selectionStart', 'selectionEnd']) Object.defineProperty(area, k, { configurable: true, get(this: HTMLTextAreaElement) { return carets.get(this) ?? this.value.length }, set(this: HTMLTextAreaElement, v: number) { carets.set(this, v) } })
  Object.defineProperty(area, 'setSelectionRange', { configurable: true, value(this: HTMLTextAreaElement, at: number) { carets.set(this, at) } })

  // A style written again as it stands changes nothing in a browser either.
  let up: object | null = proto
  while (up && !Object.getOwnPropertyDescriptor(up, 'style')) up = Object.getPrototypeOf(up)
  const style = Object.getOwnPropertyDescriptor(up!, 'style')!
  const styles = new WeakMap<object, object>()
  Object.defineProperty(proto, 'style', { configurable: true, get(this: HTMLElement) {
    const kept = styles.get(this)
    if (kept) return kept
    const real = style.get!.call(this) as Record<string, unknown>, el = this
    const seen = new Proxy(real, {
      set(t, k, v) { if (t[k as string] !== v) touch(el); t[k as string] = v; return true },
      get(t, k) { const v = Reflect.get(t, k, t) as unknown; return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v },
    })
    styles.set(this, seen)
    return seen
  } })
  // What React writes: nodes put in and taken out, words, attributes.
  const patched = new Set<object>()
  for (const name of ['HTMLElement', 'SVGElement', 'Text']) {
    for (let p: object | null = win[name]?.prototype ?? null; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      if (patched.has(p)) continue
      patched.add(p)
      for (const k of ['appendChild', 'insertBefore', 'removeChild', 'replaceChild', 'setAttribute', 'removeAttribute']) {
        const d = Object.getOwnPropertyDescriptor(p, k)
        if (typeof d?.value !== 'function') continue
        const was = d.value as (...a: unknown[]) => unknown
        Object.defineProperty(p, k, { ...d, value(this: Node, ...a: unknown[]) {
          // An attribute written again as it stands is no change.
          const el = this as Element, name = String(a[0])
          if (k === 'setAttribute' ? el.getAttribute(name) !== String(a[1]) : k !== 'removeAttribute' || el.hasAttribute(name)) touch(this)
          return was.apply(this, a)
        } })
      }
      for (const k of ['textContent', 'nodeValue', 'data', 'className', 'disabled', 'innerHTML']) {
        const d = Object.getOwnPropertyDescriptor(p, k)
        if (!d?.set) continue
        const was = d.set
        Object.defineProperty(p, k, { ...d, set(this: Node, v: unknown) { if (d.get?.call(this) !== v) touch(this); was.call(this, v) } })
      }
    }
  }
  class Storage { private m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null } setItem(k: string, v: string) { this.m.set(k, String(v)) } removeItem(k: string) { this.m.delete(k) } clear() { this.m.clear() } key() { return null } get length() { return this.m.size } }
  Object.assign(g, {
    window: dom.window, document: doc, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement, HTMLTextAreaElement: win.HTMLTextAreaElement,
    IS_REACT_ACT_ENVIRONMENT: true, localStorage: new Storage(), sessionStorage: new Storage(),
    requestAnimationFrame: (f: () => void) => due.push(f), cancelAnimationFrame: (n: number) => { if (due[n - 1]) due[n - 1] = () => {} },
    getComputedStyle: () => { read('getComputedStyle'); return { maxHeight: `${MAX}px`, minHeight: `${LINE + PAD}px`, lineHeight: `${LINE}px`, paddingTop: '6px', paddingBottom: '6px', borderLeftWidth: '0px', borderRightWidth: '0px', getPropertyValue: () => '' } },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  })
  return Object.assign(page, {
    doc,
    frames: () => { const run = due; due = []; for (const f of run) f() },
    start: () => { reads = {}; layouts = 0; changed = false },
    type: (box: HTMLTextAreaElement, text: string) => { Object.getOwnPropertyDescriptor(area, 'value')!.set!.call(box, text); changed = true },
    cost: (): Cost => ({ reads: { ...reads }, layouts, frame: changed ? 1 : 0 }),
  })
}
