/**
 * The page the close motion's linkedom tests run on (web/src/components/org/leave-motion.ts):
 * tests/web/leave-motion-costs.test.ts and tests/web/leave-motion-hold.test.ts. A small layout of its
 * own: each list item is 50 px tall (or its data-h) with a 10 px gap, one placed out of the flow
 * (position absolute) takes no room, and every animation is recorded instead of played: a test ends
 * an animation's clock itself (runTimers), one paused (a fade waiting for the page's work) never
 * ends until it plays again, and one cancelled rejects its `finished`, as in a browser. Frames (requestAnimationFrame) run a microtask later, or wait in
 * `heldFrames` while a test holds them.
 *
 * Its MutationObserver is this file's own (linkedom's names the observed root as the target of a
 * change deep under it, with no siblings, so a row removed inside a card could not be put back): each
 * child added or removed through the DOM's own methods is one record, its target and siblings as a
 * browser writes them, delivered a microtask later.
 *
 * Each test file mocks '@/utils/log' (into `logged`) and '@/utils/motion' (motionMode 'full') itself.
 */
import { afterAll, beforeAll, beforeEach } from 'vitest'
// linkedom is in the repo root's node_modules (a transitive dependency), as dom-setup.ts reads it.
import { parseHTML } from '../../node_modules/linkedom/esm/index.js'

export const CARD_H = 50
export const GAP = 10
export const VIEW_H = 800

export interface Played {
  el: Element
  frames: Keyframe[]
  duration: number
  done: () => void
  cancelled: boolean
  paused: boolean
  /** It ended (done). */
  ended: boolean
  /** A play state it reports whatever happens to it (an animation a browser left stuck). */
  stuck: AnimationPlayState | null
  /** Its `finished` never settles, ended or cancelled (an animation paused for good). */
  hang: boolean
  opts: KeyframeAnimationOptions
  anim: { startTime: number | null; currentTime: number | null; readonly playState: AnimationPlayState; effect: { target: Element; getTiming: () => EffectTiming } }
}

export const dom = parseHTML('<!DOCTYPE html><html><head></head><body><main id="app"></main></body></html>')
const { window, document } = dom

/** What a test sets and reads: the page's state and what the code did. */
export const page = {
  hidden: false,
  /** Frames held back: requestAnimationFrame's callbacks wait here until the test lets them run. */
  heldFrames: null as FrameRequestCallback[] | null,
  /** How many frames were asked for. */
  frameAsks: 0,
  styleReads: 0,
  pointAt: null as Element | null,
  /** The card the browser says is hovered (`:hover`). */
  hoverOn: null as Element | null,
  played: [] as Played[],
}

/** The style the code reads: every box in the flow, nothing scrolls (but a box marked data-scrolls), nothing is a flex list. */
function styleOf(el: HTMLElement): Record<string, string> {
  page.styleReads += 1
  return { overflowY: el.hasAttribute('data-scrolls') ? 'auto' : 'visible', display: el.style.display || 'block', position: el.style.position || 'static', rowGap: '0', flexGrow: '0', opacity: '1', paddingBottom: '0' }
}

/**
 * An item's place: 10 px under the item before it in the flow (50 px tall, or its data-h; a box that
 * is no item, or the motion's keeper, as tall as its style says); out of the flow, where it was put.
 */
function rectOf(el: HTMLElement): DOMRect {
  const box = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 400, width: 400, height, x: 0, y: top, toJSON() {} }) as DOMRect
  const h = (e: HTMLElement) => Number(e.getAttribute('data-h')) || (e.hasAttribute('data-leaving') && e.style.height ? parseFloat(e.style.height) : e.tagName === 'LI' ? CARD_H : parseFloat(e.style.height) || 0)
  if (el.tagName !== 'LI') return box(0, 100_000)
  if (el.style.display === 'none') return box(0, 0)
  if (el.style.position === 'absolute') return box(parseFloat(el.style.top) || 0, h(el))
  let top = 0
  for (let s = el.previousElementSibling as HTMLElement | null; s; s = s.previousElementSibling as HTMLElement | null) {
    if (s.style.position !== 'absolute' && s.style.display !== 'none') top += h(s) + GAP
  }
  return box(top, h(el))
}

/** A list of `n` cards (ids `<prefix><i>`), in the page. */
export function list(n: number, prefix = 't'): HTMLElement {
  const ul = document.createElement('ul')
  for (let i = 0; i < n; i++) {
    const li = document.createElement('li')
    li.setAttribute('data-testid', 'org-thread')
    li.setAttribute('data-thread-id', `${prefix}${i}`)
    li.textContent = `card ${i}`
    ul.appendChild(li)
  }
  document.getElementById('app')!.appendChild(ul)
  return ul as unknown as HTMLElement
}

export const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
/** Draws `n` frames while frames are held: each callback asked for runs once (what it asks for next waits). */
export async function frames(n = 1) {
  for (let i = 0; i < n; i++) {
    for (const cb of page.heldFrames?.splice(0) ?? []) cb(performance.now())
    await flush()
  }
}
/** The glides played and still on. */
export const glides = () => page.played.filter((a) => !a.cancelled && a.frames.some((k) => 'translate' in k))
/** End every empty clock animation of this length that is not paused (the close's own clocks). */
export async function runTimers(duration: (ms: number) => boolean) {
  for (const a of [...page.played]) if (!a.frames.length && !a.paused && !a.cancelled && duration(a.duration)) a.done()
  await flush()
}

interface Rec { type: 'childList'; target: Node; addedNodes: Node[]; removedNodes: Node[]; previousSibling: Node | null; nextSibling: Node | null }
const observers = new Set<{ mo: ShimObserver; target: Node; subtree: boolean }>()
class ShimObserver {
  queue: Rec[] = []
  private due = false
  constructor(private cb: (records: Rec[], mo: ShimObserver) => void) {}
  observe(target: Node, o: { subtree?: boolean } = {}) { observers.add({ mo: this, target, subtree: !!o.subtree }) }
  disconnect() { for (const x of [...observers]) if (x.mo === this) observers.delete(x); this.queue = [] }
  takeRecords() { return this.queue.splice(0) }
  push(r: Rec) {
    this.queue.push(r)
    if (this.due) return
    this.due = true
    queueMicrotask(() => { this.due = false; const recs = this.queue.splice(0); if (recs.length) this.cb(recs, this) })
  }
}
function notify(r: Rec): void {
  for (const x of observers) if (x.target === r.target || (x.subtree && x.target.contains(r.target))) x.mo.push(r)
}
let inside = false
/** The DOM's own child methods, each telling the observers once (a method that calls another inside it tells only once). */
function patchChildMethods(): void {
  // Each on the prototype an element finds it on (linkedom keeps some on its own classes between Node and Element).
  const ownerOf = (name: string): Record<string, (...a: unknown[]) => unknown> => {
    for (let p: object | null = window.HTMLElement.prototype; p; p = Object.getPrototypeOf(p)) if (Object.prototype.hasOwnProperty.call(p, name)) return p as Record<string, (...a: unknown[]) => unknown>
    throw new Error(`no ${name} on an element`)
  }
  const wrap = <T extends unknown[]>(fn: (...a: T) => unknown, before: (self: Node, ...a: T) => (() => void) | null) => function (this: Node, ...a: T) {
    if (inside) return fn.apply(this, a)
    const after = before(this, ...a)
    inside = true
    try { return fn.apply(this, a) } finally { inside = false; after?.() }
  }
  const removing = (parent: Node, child: Node) => {
    const prev = child.previousSibling, next = child.nextSibling
    return () => notify({ type: 'childList', target: parent, addedNodes: [], removedNodes: [child], previousSibling: prev, nextSibling: next })
  }
  const adding = (parent: Node, child: Node) => () => {
    if (child.parentNode !== parent) return
    notify({ type: 'childList', target: parent, addedNodes: [child], removedNodes: [], previousSibling: child.previousSibling, nextSibling: child.nextSibling })
  }
  const patch = (name: string, before: (self: Node, ...a: unknown[]) => (() => void) | null) => { const o = ownerOf(name); o[name] = wrap(o[name]!, before) }
  patch('removeChild', (self, child) => removing(self, child as Node))
  patch('appendChild', (self, child) => adding(self, child as Node))
  patch('insertBefore', (self, child) => adding(self, child as Node))
  patch('remove', (self) => (self.parentNode ? removing(self.parentNode, self) : null))
  patch('prepend', (self, child) => (child instanceof window.Node ? adding(self, child as Node) : null))
}

const saved: Record<string, unknown> = {}
const setGlobal = (name: string, value: unknown) => {
  saved[name] = (globalThis as Record<string, unknown>)[name]
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}

/** Installs the page for the test file (its globals put back after it), each test on a fresh page. */
export function installPage(): void {
  beforeAll(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => page.hidden })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: VIEW_H })
    const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>
    proto.getBoundingClientRect = function (this: HTMLElement) { return rectOf(this) }
    proto.getClientRects = function (this: HTMLElement) { return [rectOf(this)] }
    proto.animate = function (this: Element, frames: Keyframe[], o: KeyframeAnimationOptions | number) {
      let done = () => {}
      let abort = () => {}
      // As a browser does: cancelled, its `finished` is rejected (AbortError).
      const finished = new Promise<void>((resolve, reject) => { done = () => { if (!rec.hang) resolve() }; abort = () => { if (!rec.hang) reject(new Error('AbortError')) } })
      finished.catch(() => {})
      const opts = typeof o === 'number' ? { duration: o } : (o ?? {})
      const anim = {
        finished, startTime: null as number | null, currentTime: 0 as number | null,
        get playState(): AnimationPlayState { return rec.stuck ?? (rec.cancelled ? 'idle' : rec.paused ? 'paused' : rec.ended ? 'finished' : 'running') },
        effect: { target: this, getTiming: (): EffectTiming => ({ duration: Number(opts.duration ?? 0), delay: Number(opts.delay ?? 0) }) },
        cancel() { rec.cancelled = true; if (!rec.ended) abort() },
        pause() { rec.paused = true },
        play() { rec.paused = false },
      }
      const rec: Played = { el: this, frames, duration: Number(opts.duration ?? 0), done: () => { rec.ended = true; done() }, cancelled: false, paused: false, ended: false, stuck: null, hang: false, anim, opts }
      page.played.push(rec)
      return anim
    }
    // Tree order as a browser reads it (linkedom answers wrongly across depths).
    proto.compareDocumentPosition = function (this: Node, other: Node) {
      if (this === other) return 0
      const chain = (n: Node) => { const out: Node[] = []; for (let x: Node | null = n; x; x = x.parentNode) out.unshift(x); return out }
      const a = chain(this), b = chain(other)
      if (a[0] !== b[0]) return 1
      let i = 0
      while (i < a.length && i < b.length && a[i] === b[i]) i++
      if (i === a.length) return 16 | 4
      if (i === b.length) return 8 | 2
      const kids = Array.from(a[i - 1]!.childNodes)
      return kids.indexOf(a[i] as ChildNode) < kids.indexOf(b[i] as ChildNode) ? 4 : 2
    }
    document.elementFromPoint = () => page.pointAt
    const matches = proto.matches as (this: Element, sel: string) => boolean
    proto.matches = function (this: Element, sel: string) { return sel === ':hover' ? !!page.hoverOn && this.contains(page.hoverOn) : matches.call(this, sel) }
    setGlobal('window', window)
    setGlobal('document', document)
    for (const k of ['HTMLElement', 'Element', 'Node', 'Event']) setGlobal(k, (window as unknown as Record<string, unknown>)[k])
    patchChildMethods()
    setGlobal('MutationObserver', ShimObserver)
    // linkedom compares positions but has no names for the bits.
    Object.assign(window.Node, { DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 })
    setGlobal('CSS', { escape: (s: string) => s })
    setGlobal('getComputedStyle', styleOf)
    setGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      page.frameAsks += 1
      if (page.heldFrames) page.heldFrames.push(cb)
      else void Promise.resolve().then(() => cb(performance.now()))
      return 1
    })
    setGlobal('cancelAnimationFrame', () => {})
  })
  afterAll(() => {
    for (const [name, value] of Object.entries(saved)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  })
  beforeEach(() => {
    document.getElementById('app')!.innerHTML = ''
    page.played = []
    page.hidden = false
    page.heldFrames = null
    page.frameAsks = 0
    page.pointAt = null
    page.hoverOn = null
    page.styleReads = 0
  })
}
