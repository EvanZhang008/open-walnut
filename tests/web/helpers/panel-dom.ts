/**
 * A DOM a real session panel mounts on (linkedom), for tests that count its draws with real React.
 *
 * linkedom lays nothing out: every box is 0 by 0 unless a test gives it a size (`setBox`), and a
 * ResizeObserver fires only when a test says a box changed (`resize`). So what these tests can see
 * is what React draws for a state, a context or a store; a draw that follows a real layout change
 * is a browser spec's to measure.
 */
import { parseHTML } from 'linkedom'

type G = Record<string, unknown>

const ELEMENT_KINDS = ['Button', 'Input', 'TextArea', 'Anchor', 'Image', 'Div', 'Span', 'Select', 'IFrame', 'Canvas', 'Video', 'Audio', 'Details', 'Form', 'Label', 'Table', 'Pre', 'Paragraph', 'Heading', 'LI', 'UList', 'OList', 'Template', 'Dialog', 'Summary', 'Option', 'Media']
const WINDOW_NAMES = ['Node', 'Element', 'HTMLElement', 'DocumentFragment', 'Text', 'Range', 'navigator', 'DOMParser', 'NodeFilter', 'Document', 'ShadowRoot', 'CharacterData', 'Comment', 'SVGElement']
/** The DOM's own event classes, over the runtime's: linkedom sets an event's target as it dispatches it, which the runtime's own events refuse. */
const EVENT_NAMES = ['Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'InputEvent', 'UIEvent', 'FocusEvent', 'PointerEvent']

interface Observer { cb: (entries: unknown[], self: unknown) => void; targets: Set<Element> }
const observers = new Set<Observer>()
const boxes = new WeakMap<Element, { width: number; height: number }>()
const mediaListeners = new Map<string, Set<() => void>>()
const mediaMatches = new Map<string, boolean>()

/** The window's local store as it stands, under whatever the page made of its `setItem` (`otherWindowWrote`). */
let localStore: Map<string, string> | null = null

function memoryStorage(keep?: (m: Map<string, string>) => void) {
  const m = new Map<string, string>()
  keep?.(m)
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, String(v)) },
    removeItem: (k: string) => { m.delete(k) },
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size },
  }
}

const rectOf = (el: Element) => {
  const b = boxes.get(el) ?? { width: 0, height: 0 }
  return { x: 0, y: 0, top: 0, left: 0, right: b.width, bottom: b.height, width: b.width, height: b.height, toJSON: () => ({}) }
}

/** Install the DOM on globalThis. Call once, in beforeAll, before any web module is imported. */
export function installPanelDom(): void {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as G
  const w = dom.window as unknown as G
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  for (const k of WINDOW_NAMES) if (w[k] !== undefined) g[k] ??= w[k]
  for (const k of EVENT_NAMES) g[k] = w[k] ?? w.Event
  // Another tab's write to storage: a class of its own in a browser, which linkedom leaves out.
  const DomEvent = w.Event as new (type: string, init?: object) => object
  g.StorageEvent = class StorageEvent extends DomEvent {
    key: string | null
    newValue: string | null
    oldValue: string | null
    storageArea: unknown
    url: string
    constructor(type: string, init: { key?: string | null; newValue?: string | null; oldValue?: string | null; storageArea?: unknown; url?: string } = {}) {
      super(type, init)
      this.key = init.key ?? null
      this.newValue = init.newValue ?? null
      this.oldValue = init.oldValue ?? null
      this.storageArea = init.storageArea ?? null
      this.url = init.url ?? ''
    }
  }
  for (const k of ELEMENT_KINDS) {
    const name = `HTML${k}Element`
    g[name] ??= w[name] ?? class extends (w.HTMLElement as { new (): object }) {}
  }
  const proto = (w.Element as { prototype: G }).prototype
  proto.getClientRects = function (this: Element) { return boxes.has(this) ? [rectOf(this)] : [] }
  proto.getBoundingClientRect = function (this: Element) { return rectOf(this) }
  proto.scrollIntoView ??= () => {}
  proto.scrollTo ??= () => {}
  // No layout here, so no element under a point (a chat's window, growing, asks where its reader is: reader-row.ts).
  const doc = dom.document as unknown as G
  doc.elementFromPoint ??= () => null
  doc.elementsFromPoint ??= () => []
  proto.animate ??= () => ({ finished: Promise.resolve(), cancel() {}, finish() {}, addEventListener() {}, removeEventListener() {} })
  proto.getAnimations ??= () => []
  proto.setPointerCapture ??= () => {}
  proto.releasePointerCapture ??= () => {}
  // A text box's caret, as far as the composer asks: always at the end of what it holds.
  proto.focus ??= () => {}
  proto.blur ??= () => {}
  proto.select ??= () => {}
  proto.setSelectionRange ??= () => {}
  // A text box's text as a browser keeps it: `defaultValue` is its text content, and `value` is
  // that until the box is written (typed in, or set by a script), then what was written. React
  // sets `defaultValue` again on every draw of an uncontrolled box, which leaves a typed text
  // alone in a browser; linkedom keeps one text for both, so a draw wiped what was typed.
  const boxProto = (w.HTMLTextAreaElement as { prototype: G } | undefined)?.prototype
  if (boxProto) {
    const written = new WeakMap<object, string>()
    Object.defineProperty(boxProto, 'defaultValue', { configurable: true, get(this: Element) { return this.textContent ?? '' }, set(this: Element, v: string) { this.textContent = v } })
    Object.defineProperty(boxProto, 'value', {
      configurable: true,
      get(this: Element) { return written.has(this) ? written.get(this)! : this.textContent ?? '' },
      set(this: Element, v: string) { written.set(this, String(v ?? '')) },
    })
  }
  for (const edge of ['selectionStart', 'selectionEnd'] as const) {
    if (!(edge in proto)) Object.defineProperty(proto, edge, { configurable: true, get(this: { value?: string }) { return (this.value ?? '').length }, set() {} })
  }
  for (const dim of ['clientWidth', 'offsetWidth', 'scrollWidth'] as const) {
    Object.defineProperty(proto, dim, { configurable: true, get(this: Element) { return boxes.get(this)?.width ?? 0 } })
  }
  for (const dim of ['clientHeight', 'offsetHeight', 'scrollHeight'] as const) {
    Object.defineProperty(proto, dim, { configurable: true, get(this: Element) { return boxes.get(this)?.height ?? 0 } })
  }

  const selection = { rangeCount: 0, isCollapsed: true, anchorNode: null, focusNode: null, type: 'None', toString: () => '', getRangeAt: () => null, removeAllRanges: () => {}, addRange: () => {}, containsNode: () => false, collapse: () => {} }
  const location = { href: 'http://localhost/', pathname: '/', search: '', hash: '', origin: 'http://localhost', host: 'localhost', hostname: 'localhost', protocol: 'http:', port: '', reload: () => {}, assign: () => {}, replace: () => {} }
  const history = { state: null as unknown, length: 1, pushState: () => {}, replaceState: () => {}, back: () => {}, go: () => {}, forward: () => {}, scrollRestoration: 'auto' }
  const matchMedia = (q: string) => ({
    get matches() { return mediaMatches.get(q) ?? false },
    media: q,
    addEventListener: (_: string, fn: () => void) => { (mediaListeners.get(q) ?? mediaListeners.set(q, new Set()).get(q)!).add(fn) },
    removeEventListener: (_: string, fn: () => void) => { mediaListeners.get(q)?.delete(fn) },
    addListener: (fn: () => void) => { (mediaListeners.get(q) ?? mediaListeners.set(q, new Set()).get(q)!).add(fn) },
    removeListener: (fn: () => void) => { mediaListeners.get(q)?.delete(fn) },
  })
  const shims: G = {
    location, history, matchMedia, localStorage: memoryStorage((m) => { localStore = m }), sessionStorage: memoryStorage(),
    innerWidth: 1600, innerHeight: 900, devicePixelRatio: 1, scrollTo: () => {}, visualViewport: null,
    getSelection: () => selection,
    requestAnimationFrame: (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 4) as unknown as number,
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    requestIdleCallback: (cb: (d: { didTimeout: boolean; timeRemaining: () => number }) => void) => setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 10 }), 8) as unknown as number,
    cancelIdleCallback: (id: number) => clearTimeout(id),
    getComputedStyle: () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') }),
  }
  for (const [k, v] of Object.entries(shims)) { try { w[k] = v } catch { /* read-only on this window */ } g[k] = v }
  ;(dom.document as unknown as G).getSelection = shims.getSelection
  g.CSS = { supports: () => false, escape: (x: string) => x, registerProperty: () => {} }
  g.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return [] } }
  // No layout here, so nothing is ever pushed out of a box: what is watched inside one (`root`) is
  // within its reach. Of the window nothing is said.
  g.IntersectionObserver = class {
    private live = true
    constructor(private cb: (all: unknown[]) => void, private opts?: { root?: unknown }) {}
    observe(target: Element) { if (this.opts?.root) queueMicrotask(() => { if (this.live) this.cb([{ target, isIntersecting: true }]) }) }
    unobserve() {} disconnect() { this.live = false } takeRecords() { return [] }
  }
  g.ResizeObserver = class {
    private o: Observer
    constructor(cb: Observer['cb']) { this.o = { cb, targets: new Set() }; observers.add(this.o) }
    observe(el: Element) { this.o.targets.add(el) }
    unobserve(el: Element) { this.o.targets.delete(el) }
    disconnect() { this.o.targets.clear(); observers.delete(this.o) }
  }
}

/** Give a box a size, as a layout would; nothing is told until `resize`. */
export function setBox(el: Element, width: number, height: number): void {
  boxes.set(el, { width, height })
}

/** The boxes changed: every ResizeObserver watching one of them (or a box inside `root`) hears it. */
export function resize(root: Element): void {
  for (const o of [...observers]) {
    const hit = [...o.targets].filter((t) => t === root || root.contains(t))
    if (!hit.length) continue
    o.cb(hit.map((target) => ({ target, contentRect: rectOf(target), borderBoxSize: [{ inlineSize: rectOf(target).width, blockSize: rectOf(target).height }], contentBoxSize: [{ inlineSize: rectOf(target).width, blockSize: rectOf(target).height }] })), o)
  }
}

/** A media query flips, as a window crossing a breakpoint does. */
export function setMedia(query: string, matches: boolean): void {
  mediaMatches.set(query, matches)
  for (const fn of [...(mediaListeners.get(query) ?? [])]) fn()
}

/**
 * Another window of the same origin (a popout, another tab) wrote `key`: the store holds the new
 * text, and this window hears of it by a `storage` event, as a browser tells every window but
 * the one that wrote. The page's own `setItem` is not called: it did not write.
 */
export function otherWindowWrote(key: string, value: string | null): void {
  if (!localStore) throw new Error('otherWindowWrote: the DOM is not installed')
  const oldValue = localStore.get(key) ?? null
  if (value === null) localStore.delete(key)
  else localStore.set(key, value)
  const StorageEventNow = (globalThis as unknown as { StorageEvent: new (type: string, init: object) => Event }).StorageEvent
  window.dispatchEvent(new StorageEventNow('storage', { key, newValue: value, oldValue, storageArea: localStorage }))
}

/** A click as the browser sends it: bubbling, cancelable, on the element. */
export function click(el: Element): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

/**
 * The props React holds for an element (its handlers as written): for what linkedom cannot send as
 * the browser does (typed text: React reads an input's value through a tracker linkedom has not).
 */
export function reactProps(el: Element): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'))
  if (!key) throw new Error(`no React props on <${el.localName}>`)
  return (el as unknown as Record<string, Record<string, unknown>>)[key]!
}
