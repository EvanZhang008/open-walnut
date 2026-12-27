/**
 * The forced-layout count of a page switch (tests/e2e/browser/home-to-org-commit-reads.ts), as
 * an init script: every layout read the page makes is hooked, and a read made while the page holds a
 * change not yet laid out is one forced update right then: a layout (a box read) or, for a read of
 * style alone, a style update (on a page this heavy, a cost of its own).
 *
 * Two marks: a change is due for the layout (`pending`) and for the style (`styleDue`). A box read
 * (a size, a place, a scroll, a computed size or place) lays out both: it counts when the layout is
 * due and clears both. A style read (a visibility check, a computed style no box decides) brings
 * only the style up to date: it counts when the style is due, clears only that, and the box read
 * after it counts too. Measured per engine (2026-12-14: each read timed right after a width change
 * of a box of 20,000 wrapped rows, then a box read after it): the window's size
 * and a media query's answer lay nothing out in either engine (not hooked); its scroll offset lays
 * the page out in Chromium only; a computed padding of a fixed length is a style read in both, a
 * computed margin a box read in WebKit only (a percentage padding or margin then counts once more,
 * never less).
 *
 * A change is any mutation record (an inline style write is one), a text field's value written, an
 * animation started, a popover shown or hidden, a style sheet's rules changed. Not seen: an image or
 * a font that loads.
 *
 * Two windows, from a trusted pointerdown, or from a push (`__commitReads(sel, 'push', taskId)`: the
 * WebSocket message that brings the next task:updated of that task, as it is handed to the page):
 * - `forced`: the reads of tasks and commits up to the first ResizeObserver delivery of the frame
 *   that draws the new page (its root has boxes), not those of frame callbacks, scroll events and
 *   observers. From a push, the first such delivery after the push's commit: the first React commit
 *   after which no transition is pending (the push sets its list in a transition, drawn over as many
 *   frames as its render takes; an unrelated commit before it leaves the transition pending), every
 *   commit before it counted too (`commits`); a push that commits nothing within 3 s ends with
 *   `noCommit`. A read in the callback of a timer (setTimeout, setInterval) set before the window,
 *   or by such a callback, is marked `timer`: a pass of its own that came due in the window. One in
 *   the window's own work is marked `own`: a task posted to a MessagePort (React's scheduler: a
 *   render's slices, a transition's passive effects), the push frame's own handler, the microtasks
 *   right after either (three deep: a `.then`, an observer of what it wrote), and the callback of a
 *   timer or a frame that such work asked for, in the window, with the microtasks right after it.
 * - `paint`: on to that frame's paint, every phase: the reads of every frame callback, scroll event
 *   and observer from the press to that paint, and those of the microtasks that run right after that
 *   frame's observers (phase `late`). It ends as the next frame starts, or at a task posted from that
 *   delivery, whichever comes first; a task's read after the paint is not in it. `dirtyAtPaint`: the
 *   page still held a change after the last of that frame's observers (the paint laid it out once
 *   more); `frameHadWork`: the frame's own layout had a change to lay out (no read had done it).
 */
import type { Page } from '@playwright/test'

/**
 * `reader`: what was read and the element; `where`: the file and function that read it (for the log);
 * `ms`: how long the read took on the page's clock (its forced update), `at` when it started (a
 * call that runs the page's handlers inside it, focus, is not timed).
 */
export interface Read { reader: string; where: string; phase: string; stack: string; ms?: number; at?: number; timer?: boolean; own?: boolean }
/**
 * `pressAt`: the press (or the push) on the page's clock; `commitAt`: the first React commit after it
 * that put the new page's drawn part in (from a push: its own commit, see above; 0: none seen);
 * `commits`: the React commits in the forced window; `drawnAt`: the drawn frame's first observer delivery. `spans`: every hooked read's start and end in the window
 * (to tell a trace's layouts made in a read from the frame's own). `frameGaps`: per frame from the
 * press to the drawn one, the time from its last frame callback (and the microtasks right after it)
 * to its first observer delivery, less the hooked reads in between: the frame's own style and layout.
 */
export interface Counted {
  forced: Read[]; all: number; paint: Read[]; dirtyAtPaint: boolean; frameHadWork: boolean; neverDrawn?: boolean; noCommit?: boolean
  commits?: number; pressAt?: number; commitAt?: number; drawnAt?: number; spans?: Array<[number, number]>; frameGaps?: number[]
  /** A push's window: where it started, a message listener of the page's socket or its onmessage. */
  armedBy?: string
  /** A window that never ended (`neverDrawn`): whether it started (the press, or the push's frame
   *  reached the page), the commits in it and its own commit's time from the start (`commitAt`'s: the
   *  press's that put the new page in, the push's after which no transition is pending; null: none),
   *  the frames it ran and the probe's observer deliveries in them (one a frame while the probe is
   *  resized), and whether the page it waits for was drawn at the end. */
  timedOut?: TimedOut
}

export interface TimedOut { started: boolean; commits: number; commitMs: number | null; frames: number; delivered: number; drawn: boolean }

/** A window that never ended, said as what was seen (for a guard's failure message). */
export const timedOutSays = (t: TimedOut | undefined): string => (!t ? 'no account' : !t.started
  ? 'it never started'
  : `it started; ${t.commits} commits, ${t.commitMs === null ? 'none its own' : `its own ${t.commitMs} ms in`}; ${t.frames} frames, ${t.delivered} probe deliveries in them; the page it waits for ${t.drawn ? 'drawn' : 'not drawn'}`)

/** A read's phase as the to-paint count names it: a frame's, an observer's, a late microtask's, or a task's. */
export const paintPhaseOf = (r: Read): string => (r.phase === 'frame' || r.phase === 'observer' || r.phase === 'late' ? r.phase : 'task')

export async function instrument(page: Page): Promise<void> {
  await page.addInitScript(() => { try {
    type R = { reader: string; where: string; phase: string; stack: string; ms?: number; at?: number; timer?: boolean; own?: boolean }
    type C = { forced: R[]; all: number; paint: R[]; dirtyAtPaint: boolean; frameHadWork: boolean; neverDrawn?: boolean; noCommit?: boolean; commits?: number; pressAt?: number; commitAt?: number; drawnAt?: number; spans?: Array<[number, number]>; frameGaps?: number[]; armedBy?: string; timedOut?: { started: boolean; commits: number; commitMs: number | null; frames: number; delivered: number; drawn: boolean } }
    const w = window as unknown as Record<string, unknown>
    let on = false
    let forced: R[] = []
    let all = 0
    let toPaint = false
    let paint: R[] = []
    // The reads of the synchronous run in progress: React's commit hook marks them as the commit's.
    let run: R[] = []
    let runOpen = false
    let phase = 'task'
    let afterCommit = false
    // An observer's callback and the microtasks right after it (a commit it set off).
    let observerTurn = false
    let stop: ((c: C) => void) | null = null
    let shownSel = ''
    let dirtyAtPaint = false
    let frameHadWork = false
    let pressAt = 0
    let drawnAt = 0
    let commitAt = 0
    // Counted from a push, not a press; one that committed nothing; the commits in the window.
    let fromPush = false
    let noCommit = false
    let commits = 0
    let armPush: (() => void) | null = null
    // The push counted: the task:updated frame of this task (any task's when none is given).
    let pushTask = ''
    // Inside the callback of a timer of its own (setTimeout, setInterval: see below).
    let inTimer = false
    // After the microtasks right after this one (three deep: a `.then` of a `.then`, an observer of
    // what one wrote).
    const afterMicrotasks = (fn: () => void) => { queueMicrotask(() => queueMicrotask(() => queueMicrotask(fn))) }
    // Inside the window's own work (see the header), and in the microtasks right after it. `gen`
    // numbers the windows: a timer or a frame asked for in one is no other's.
    let inOwn = false
    let ownTail = false
    let gen = 0
    const ownNow = () => on && (inOwn || ownTail)
    const ownRun = <T>(mine: boolean, fn: () => T): T => {
      if (!mine || inOwn) return fn()
      inOwn = true
      try { return fn() } finally {
        inOwn = false
        ownTail = true
        afterMicrotasks(() => { ownTail = false })
      }
    }
    // Asked for now: the window's own work's when it is, as the number of its window.
    const askedBy = () => (ownNow() ? gen : -1)
    const stillOwn = (by: number) => by === gen && on
    let spans: Array<[number, number]> = []
    let frameGaps: number[] = []
    // The end of the frame's last callback so far, and of the microtasks right after it.
    let cbEnd = 0
    // The window's frames (the probe's tick ran in them) and the probe's observer deliveries in it.
    let ticked = 0
    let delivered = 0
    let started = false
    const cbDone = () => { cbEnd = performance.now(); afterMicrotasks(() => { cbEnd = performance.now() }) }
    const probe = document.createElement('div')
    // A change since the page was last laid out (a box read, or a frame): the next box read lays it out.
    let pending = false
    // A change since the page's style was last brought up to date (any read, or a frame).
    let styleDue = false
    // Records delivered before a read (at a microtask checkpoint) count as taken at it.
    const changes = new MutationObserver((ms) => { if (ms.some((m) => m.target !== probe)) { pending = true; styleDue = true } })
    const changed = () => {
      if (changes.takeRecords().some((m) => m.target !== probe)) { pending = true; styleDue = true }
      return pending
    }
    const clean = () => { pending = false; styleDue = false }
    const chromium = /Chrome\//.test(navigator.userAgent)
    const dirty = () => { if (on || toPaint) { pending = true; styleDue = true } }
    const frames = (stack: string) => stack.split('\n').map((l) => l.trim()).filter(Boolean)
    // The first frame in the app's own sources (the dev server serves them under /src/; a built bundle
    // under /assets/, its chunk named without its hash), and the nearest named function in that file.
    const readerOf = (stack: string): string => {
      const parsed = frames(stack).map((l) => {
        const m = /^(?:at\s+)?(?:(.*?)\s+\(|(.*?)@)?(https?:\/\/[^\s)]+?):\d+:\d+\)?$/.exec(l)
        if (!m) return null
        const url = m[3]!.replace(/\?[^/]*$/, '')
        const src = url.indexOf('/src/')
        const asset = url.indexOf('/assets/')
        const file = url.includes('/node_modules/') ? '' : src >= 0 ? url.slice(src + 5) : asset >= 0 ? url.slice(asset + 8).replace(/-[0-9a-f]{12}\.js$/, '.js') : ''
        return { fn: (m[1] ?? m[2] ?? '').replace(/^async\s+/, '').trim(), file }
      }).filter((f): f is { fn: string; file: string } => !!f)
      const first = parsed.find((f) => f.file)
      if (!first) return '(no app frame)'
      const named = parsed.find((f) => f.file === first.file && f.fn && !/^(Object\.|Array\.)/.test(f.fn))
      return `${first.file} ${named?.fn.replace(/^.*\./, '') || '(effect)'}`
    }
    // The element read, by its tag, first classes and test id: names a reader the same way in a
    // minified build (the one CI serves) as in any other.
    // State classes (is-*, has-*) and the forms of its first class (`session-panel-unread` of
    // `session-panel`) are left out: one set late (a task turned unread) would rename a known reader.
    const nameOf = (el: unknown): string => {
      if (el instanceof Range) { const n = el.commonAncestorContainer; return `range in ${nameOf(n.nodeType === 1 ? n : n.parentElement)}` }
      if (el instanceof Document) return 'document'
      if (el === window) return 'window'
      const e = el as Element | null
      if (!e || !e.tagName) return '?'
      const classes = typeof e.className === 'string' ? e.className.split(' ').filter((k) => k && !/^(is|has)-/.test(k)) : []
      const c = classes.filter((k, i) => i === 0 || !k.startsWith(`${classes[0]}-`)).slice(0, 2).join('.')
      const id = e.getAttribute?.('data-testid')
      return `${e.tagName.toLowerCase()}${c ? '.' + c : ''}${id ? `[${id}]` : ''}`
    }
    const note = (what: string, isDirty: boolean, el: unknown, ms?: number, at?: number) => {
      // Past the drawn frame's first observer delivery, a task's read is after the paint unless it
      // runs right after one of that frame's observers.
      const late = !on && toPaint && phase === 'task'
      if (late && !observerTurn) return
      const stack = new Error().stack ?? ''
      // Right after a commit, a task's read is labelled the commit's (for the log); a read inside a
      // frame's callback or observer stays the frame's even when a commit ran in it.
      const ph = late ? 'late' : phase === 'task' && afterCommit ? 'after-commit' : phase
      const r: R = { reader: `${what} ${nameOf(el)}`, where: readerOf(stack), phase: ph, stack: frames(stack).slice(1, 8).join(' < '), ms, at, ...(inTimer ? { timer: true } : {}), ...(inOwn || ownTail ? { own: true } : {}) }
      if (isDirty && toPaint) paint.push(r)
      if (!on) return
      if (r.phase === 'frame' || r.phase === 'observer') return
      all++
      if (!isDirty) return
      // A commit's synchronous run is marked when it ends (the commit hook), the rest as they are.
      run.push(r)
      if (!runOpen) { runOpen = true; queueMicrotask(() => { runOpen = false; for (const x of run) forced.push(x); run = [] }) }
    }
    let inner = false
    const timed = <T>(what: string, fn: () => T, el: unknown, style = what === 'checkVisibility'): T => {
      if (!(on || toPaint) || inner) return fn()
      inner = true
      changed()
      const isDirty = style ? styleDue : pending
      const t0 = performance.now()
      try { return fn() } finally {
        const t1 = performance.now()
        inner = false
        if (style) styleDue = false; else clean()
        spans.push([t0, t1])
        note(what, isDirty, el, t1 - t0, t0)
      }
    }
    // A call that runs the page's handlers inside it (focus runs focus and blur handlers at once) is
    // counted as it starts, and their reads are counted as their own.
    const timedFirst = <T>(what: string, fn: () => T, el: unknown): T => {
      if (!(on || toPaint) || inner) return fn()
      const isDirty = changed()
      clean()
      note(what, isDirty, el)
      return fn()
    }
    // What an engine lacks is listed, and the test fails on it: a hook not installed counts nothing.
    const missing: string[] = []
    // A scroll position written lays the page out to clamp it, as a read does.
    const writesRead = new Set(['scrollTop', 'scrollLeft'])
    for (const [proto, names] of [[Element.prototype, ['clientWidth', 'clientHeight', 'clientTop', 'clientLeft', 'scrollWidth', 'scrollHeight', 'scrollTop', 'scrollLeft']], [HTMLElement.prototype, ['offsetWidth', 'offsetHeight', 'offsetTop', 'offsetLeft', 'offsetParent', 'innerText']]] as const) {
      for (const name of names) {
        const d = Object.getOwnPropertyDescriptor(proto, name)
        if (!d?.get) { missing.push(name); continue }
        const set = d.set && (writesRead.has(name)
          ? function (this: Element, v: unknown) { timed(`${name}=`, () => d.set!.call(this, v), this) }
          : function (this: Element, v: unknown) { d.set!.call(this, v) })
        Object.defineProperty(proto, name, { configurable: true, get() { return timed(name, () => d.get!.call(this), this) }, set })
      }
    }
    const wrap = (proto: object, name: string, count = timed) => {
      const f = (proto as Record<string, ((...a: unknown[]) => unknown) | undefined>)[name]
      if (typeof f !== 'function') { missing.push(name); return }
      ;(proto as Record<string, unknown>)[name] = function (this: unknown, ...a: unknown[]) { return count(name, () => f.apply(this, a), this) }
    }
    for (const name of ['getBoundingClientRect', 'getClientRects', 'checkVisibility', 'scrollIntoView', 'scrollTo', 'scrollBy']) wrap(Element.prototype, name)
    wrap(HTMLElement.prototype, 'focus', timedFirst)
    for (const proto of [HTMLInputElement.prototype, HTMLTextAreaElement.prototype]) wrap(proto, 'select', timedFirst)
    // A range's box (a text run's), an SVG shape's, and what sits at a point.
    for (const name of ['getBoundingClientRect', 'getClientRects']) wrap(Range.prototype, name)
    wrap(SVGGraphicsElement.prototype, 'getBBox')
    for (const name of ['elementFromPoint', 'elementsFromPoint']) wrap(Document.prototype, name)
    // The window scrolled, and its scroll offset read (Chromium lays the page out for it, WebKit does
    // not). Its size (innerWidth, innerHeight) lays nothing out in either engine: not hooked.
    for (const name of ['scrollTo', 'scroll', 'scrollBy']) wrap(window, name)
    for (const name of chromium ? ['scrollX', 'scrollY', 'pageXOffset', 'pageYOffset'] : []) {
      const d = Object.getOwnPropertyDescriptor(window, name) ?? Object.getOwnPropertyDescriptor(Window.prototype, name)
      if (!d?.get) { missing.push(`window.${name}`); continue }
      try {
        Object.defineProperty(window, name, { configurable: true, get() { return timed(name, () => d.get!.call(window), window) }, set: d.set })
      } catch { missing.push(`window.${name}`) }
    }
    // An image's drawn size.
    for (const name of ['width', 'height']) {
      const d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, name)
      if (!d?.get) { missing.push(`img.${name}`); continue }
      Object.defineProperty(HTMLImageElement.prototype, name, { configurable: true, get() { return timed(name, () => d.get!.call(this), this) }, set: d.set })
    }
    // Changes no mutation record shows: a text field's value written, an animation started, a popover
    // shown or hidden, a style sheet's rules changed.
    for (const proto of [HTMLInputElement.prototype, HTMLTextAreaElement.prototype]) {
      const d = Object.getOwnPropertyDescriptor(proto, 'value')
      if (!d?.set) { missing.push('value'); continue }
      Object.defineProperty(proto, 'value', { configurable: true, get: d.get, set(this: HTMLElement, v: unknown) { d.set!.call(this, v); dirty() } })
    }
    const dirties = (proto: object | undefined, name: string) => {
      const f = proto && (proto as Record<string, ((...a: unknown[]) => unknown) | undefined>)[name]
      // An engine without it (popovers in an older WebKit) has nothing to miss.
      if (typeof f !== 'function') return
      ;(proto as Record<string, unknown>)[name] = function (this: unknown, ...a: unknown[]) { try { return f.apply(this, a) } finally { dirty() } }
    }
    dirties(Element.prototype, 'animate')
    for (const name of ['showPopover', 'hidePopover', 'togglePopover']) dirties(HTMLElement.prototype, name)
    for (const name of ['insertRule', 'deleteRule', 'addRule', 'removeRule', 'replace', 'replaceSync']) dirties(CSSStyleSheet.prototype, name)
    w.__commitReadsMissing = missing
    const gcs = window.getComputedStyle.bind(window)
    // A computed style costs on its property's read: a box's size, place or transform lays the page
    // out (its used value), and in WebKit its margin; any other property only brings the style up to date.
    const BOX = new RegExp(`^(width|height|inline-?size|block-?size|top|left|right|bottom|inset(-?(block|inline)(-?(start|end))?)?|transform|transform-?origin|perspective-?origin|grid-?template-?(columns|rows)${chromium ? '' : '|margin(-?(top|right|bottom|left|block|inline)(-?(start|end))?)?'})$`, 'i')
    window.getComputedStyle = ((el: Element, p?: string | null) => {
      const cs = gcs(el, p)
      if (!(on || toPaint)) return cs
      return new Proxy(cs, { get(t, k) {
        if (k === 'getPropertyValue') return (name: string) => timed('getComputedStyle', () => t.getPropertyValue(name), el, !BOX.test(name))
        const v = timed('getComputedStyle', () => Reflect.get(t, k, t), el, typeof k !== 'string' || !BOX.test(k))
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
      } })
    }) as typeof window.getComputedStyle
    // The to-paint window ends as the next frame starts, or at the task the drawn frame posted.
    const finish = () => {
      if (on || !toPaint || !stop) return
      toPaint = false
      const done = stop; stop = null
      try { console.timeStamp('commit-reads-end') } catch { /* an engine without it */ }
      done({ forced, all, paint, dirtyAtPaint, frameHadWork, noCommit, commits, pressAt, commitAt, drawnAt, spans, frameGaps, armedBy })
    }
    // A timer's callback set before the window (or in an earlier one), or by such a callback (a poll
    // that sets itself again): its reads are marked as a timer's, a pass of its own. One the window's
    // own work set is that work's (`own`).
    for (const k of ['setTimeout', 'setInterval'] as const) {
      const set = window[k].bind(window) as (fn: unknown, ms?: number, ...rest: unknown[]) => number
      ;(window as unknown as Record<string, unknown>)[k] = (fn: unknown, ms?: number, ...rest: unknown[]) => {
        const pass = !on || inTimer
        const by = askedBy()
        const setIn = gen
        return set(typeof fn !== 'function' ? fn : function (this: unknown, ...a: unknown[]) {
          // Set in an earlier window, it came due in this one: a pass of its own too.
          const was = inTimer; inTimer = pass || setIn !== gen
          try { return ownRun(stillOwn(by), () => (fn as (...x: unknown[]) => unknown).apply(this, a)) } finally { inTimer = was }
        }, ms, ...rest)
      }
    }
    // A frame's callbacks and its observers: the frame's own reads; a callback the window's own work
    // asked for is that work's too.
    const raf = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const by = askedBy()
      return raf((t) => { finish(); const was = phase; phase = 'frame'; try { ownRun(stillOwn(by), () => cb(t)) } finally { phase = was; cbDone() } })
    }
    // A scroll event is dispatched in the frame's rendering steps, before its callbacks: its reads are
    // the frame's, as theirs are.
    const wrapped = new WeakMap<object, EventListener>()
    // A message listener of the page's socket (see the push, below): the push frame's handler.
    const onFrames = new WeakMap<object, EventListener>()
    // The page's socket: one of window.WebSocket as it is when asked, the test's mock when one
    // replaced it (see the push, below), never the native socket under that mock.
    const socketOfPage = (t: unknown): boolean => typeof window.WebSocket === 'function' && t instanceof window.WebSocket
    let onSocketMessage: <T>(e: Event, run: () => T, by: string) => T = (_e, run) => run()
    let armedBy = ''
    const add = EventTarget.prototype.addEventListener
    const remove = EventTarget.prototype.removeEventListener
    EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) {
      if (type === 'message' && fn && socketOfPage(this)) {
        let onFrame = onFrames.get(fn)
        if (!onFrame) {
          const f = fn
          onFrame = function (this: unknown, e: Event) { return onSocketMessage(e, () => (typeof f === 'function' ? f.call(this, e) : f.handleEvent(e)), 'listener') } as EventListener
          onFrames.set(fn, onFrame)
        }
        return add.call(this, type, onFrame, opts)
      }
      if (type !== 'scroll' || !fn) return add.call(this, type, fn, opts)
      let inFrame = wrapped.get(fn)
      if (!inFrame) {
        const f = fn
        inFrame = function (this: unknown, e: Event) { finish(); const was = phase; phase = 'frame'; try { return typeof f === 'function' ? f.call(this, e) : f.handleEvent(e) } finally { phase = was } } as EventListener
        wrapped.set(fn, inFrame)
      }
      return add.call(this, type, inFrame, opts)
    }
    EventTarget.prototype.removeEventListener = function (this: EventTarget, type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | EventListenerOptions) {
      return remove.call(this, type, (type === 'scroll' && fn && wrapped.get(fn)) || (type === 'message' && fn && socketOfPage(this) && onFrames.get(fn)) || fn, opts)
    }
    // An observer's callback, then the microtasks right after it (a commit it set off): after the last
    // of the drawn frame's, whether the page still holds a change is what the paint has to lay out.
    const turnEnds = () => {
      afterMicrotasks(() => {
        observerTurn = false
        if (!on && toPaint) dirtyAtPaint = changed()
      })
    }
    const RO = window.ResizeObserver
    window.ResizeObserver = class extends RO {
      constructor(cb: ResizeObserverCallback) {
        super((e, o) => { const was = phase; phase = 'observer'; observerTurn = true; try { cb(e, o) } finally { phase = was; turnEnds() } })
      }
    }
    // After each frame's layout (a box resized every frame): the page is laid out; the first such
    // moment with the new page drawn ends the forced count.
    probe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;opacity:0;contain:strict'
    const after = new RO(() => {
      if (on) {
        delivered++
        const now = performance.now()
        let inReads = 0
        for (const [a, b] of spans) if (a >= cbEnd && b <= now) inReads += b - a
        frameGaps.push(now - cbEnd - inReads)
      }
      const hadWork = changed()
      clean()
      if (!on || !stop) return
      const root = document.querySelector(shownSel)
      // The count's own read, not the page's.
      inner = true
      const drawn = !!root && root.getClientRects().length > 0
      inner = false
      if (drawn && (!fromPush || commitAt || performance.now() - pressAt > 3_000)) {
        noCommit = fromPush && !commitAt
        on = false
        drawnAt = performance.now()
        frameHadWork = hadWork
        dirtyAtPaint = false
        observerTurn = true
        turnEnds()
        for (const x of run) forced.push(x)
        run = []
        const end = new MessageChannel()
        end.port1.onmessage = finish
        end.port2.postMessage(0)
      }
    })
    // The frame tick, one at a time: a window that starts while the last one's next tick is still to
    // run takes that tick on. Two would resize the probe twice a frame, back to the size its observer
    // saw last: no delivery, and the window never ends (WebKit, 2026-12-16: a push's window started
    // and committed, then ran 30 s of frames with no delivery, on trunk as on the stack).
    let ticking = false
    const tick = () => { ticking = false; if (!on) return; ticked++; probe.style.width = probe.style.width === '1px' ? '2px' : '1px'; ticking = true; raf(tick); cbDone() }
    const startTick = () => { if (ticking) return; ticking = true; raf(tick) }
    // React's commit hook labels the reads of the synchronous run it ends as the commit's, for the log
    // (the count is the same without it).
    const hook = (w.__REACT_DEVTOOLS_GLOBAL_HOOK__ as Record<string, unknown> | undefined) ?? {
      supportsFiber: true, isDisabled: false, renderers: new Map(),
      inject(this: { renderers: Map<number, unknown> }, r: unknown) { const id = this.renderers.size + 1; this.renderers.set(id, r); w.__commitReadsReact = (r as { version?: string }).version ?? ''; return id },
      checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {},
    }
    const prior = hook.onCommitFiberRoot as ((...a: unknown[]) => void) | undefined
    // react-dom 19's TransitionLanes (its production build tests `lanes & 4194048`).
    const TRANSITION_LANES = 0x3fff00
    hook.onCommitFiberRoot = (...a: unknown[]) => {
      prior?.(...a)
      if (!on) return
      commits++
      // The switch's commit: the first after the press that put the new page's drawn part in. A
      // push's: the first after which no transition is pending (React 19's transition lanes, the
      // root's pendingLanes once it committed: the push set its list in one).
      const root = a[1] as { pendingLanes?: number } | undefined
      const settled = !fromPush || ((root?.pendingLanes ?? 0) & TRANSITION_LANES) === 0
      if (!commitAt && settled && shownSel && document.querySelector(shownSel)) commitAt = performance.now()
      for (const r of run) if (r.phase === 'task') r.phase = 'commit'
      afterCommit = true
      queueMicrotask(() => { afterCommit = false })
    }
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook
    const box = () => { const b = document.createElement('div'); b.className = 'commit-reads-box'; document.body.appendChild(b); return b }
    const watch = () => { changes.observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); changes.takeRecords(); clean() }
    // The positive control, in a task: a write then a read is counted, and a read right after it is
    // not (the page was laid out by the first); style reads and box reads as the header says.
    w.__commitReadsSelfTest = () => {
      const b = box()
      watch()
      const was = { on, forced, run, all }
      on = true; forced = []; run = []; all = 0
      b.style.width = '7px'
      void b.offsetWidth
      void b.offsetHeight
      // A style read after a write is counted, a second one is not, and the box read after them is.
      b.style.width = '8px'
      void window.getComputedStyle(b).display
      void window.getComputedStyle(b).getPropertyValue('color')
      void b.offsetWidth
      // A visibility check is a style read too.
      b.style.width = '9px'
      void b.checkVisibility()
      void b.offsetWidth
      // A computed size is a box read: counted, and the box read after it is not.
      b.style.width = '10px'
      void window.getComputedStyle(b).getPropertyValue('width')
      void b.offsetWidth
      // A computed padding is a style read; an animation started is a change.
      b.style.width = '11px'
      void window.getComputedStyle(b).paddingTop
      void b.offsetWidth
      b.animate([{ opacity: 0 }, { opacity: 1 }], 10)
      void b.offsetWidth
      // Named by its base class: a form of it, or a state, set on it renames nothing.
      b.className = 'commit-reads-box commit-reads-box-wide is-shown'
      void b.offsetWidth
      const counted = run.map((r) => r.reader)
      on = was.on; forced = was.forced; run = was.run; all = was.all
      changes.disconnect()
      b.remove()
      return counted
    }
    // The positive control of the to-paint window: a frame callback's read, an observer's, a read in
    // a microtask right after the observer, and none from a task after it. Each writes right before it
    // reads: the page's own reads in between would lay the change out first.
    w.__commitReadsSelfTestLate = () => new Promise<string[]>((resolve) => {
      const b = box()
      watch()
      const was = { on, toPaint, paint }
      on = false; toPaint = true; paint = []
      window.requestAnimationFrame(() => {
        b.style.width = '7px'
        void b.offsetWidth
        const ro = new window.ResizeObserver(() => {
          ro.disconnect()
          b.style.width = '8px'
          void b.offsetHeight
          queueMicrotask(() => {
            b.style.width = '9px'
            void b.offsetWidth
            setTimeout(() => {
              b.style.width = '10px'
              void b.offsetWidth
              // Its own box's reads only: the page's frames read too meanwhile.
              const got = paint.filter((r) => r.reader.endsWith(' div.commit-reads-box')).map((r) => `${r.phase} ${r.reader.split(' ')[0]}`)
              on = was.on; toPaint = was.toPaint; paint = was.paint
              changes.disconnect()
              b.remove()
              resolve(got)
            }, 0)
          })
        })
        ro.observe(b)
      })
    })
    // The positive control of the window's own work (`own`): a task posted to a port, a microtask
    // right after it, and a timer and a frame it asked for are its own. Not its own: a timer set
    // before the window, one that timer's callback sets in the window, and one the own work of an
    // earlier window asked for that comes due in this one (these three a timer's: a pass of its own).
    // Each writes right before it reads, a read of its own kind; the result once every one has read
    // (or what read by 5 s).
    w.__commitReadsSelfTestOwn = () => new Promise<string[]>((resolve) => {
      const b = box()
      watch()
      const was = { on, toPaint, forced, paint, run, all }
      const read = (px: number, what: () => unknown) => { b.style.width = `${px}px`; void what() }
      let left = 7
      let finished = false
      const done = () => {
        if (finished) return
        finished = true
        clearTimeout(cap)
        // The task reads reach `forced` a microtask after them.
        setTimeout(() => {
          const ours = (r: R) => r.reader.endsWith(' div.commit-reads-box')
          const got = [...forced.filter(ours), ...paint.filter((r) => ours(r) && r.phase === 'frame')].map((r) => `${r.reader.split(' ')[0]} ${r.own ? 'own' : 'not own'}${r.timer ? ' timer' : ''}`).sort()
          on = was.on; toPaint = was.toPaint; forced = was.forced; paint = was.paint; run = was.run; all = was.all
          ch.port1.onmessage = null
          changes.disconnect()
          b.remove()
          resolve(got)
        }, 0)
      }
      const cap = setTimeout(done, 5_000)
      const counted = (px: number, what: () => unknown) => { read(px, what); if (--left === 0) done() }
      // An earlier window's own work asks for a timer that comes due in the next window.
      on = true; gen++
      ownRun(true, () => setTimeout(() => counted(7, () => b.scrollHeight), 30))
      on = false
      setTimeout(() => { counted(8, () => b.offsetLeft); setTimeout(() => counted(9, () => b.offsetTop), 0) }, 10)
      on = true; toPaint = true; forced = []; paint = []; run = []; all = 0; gen++
      const ch = new MessageChannel()
      ch.port1.onmessage = () => {
        counted(10, () => b.offsetWidth)
        queueMicrotask(() => counted(11, () => b.offsetHeight))
        setTimeout(() => counted(12, () => b.clientWidth), 0)
        window.requestAnimationFrame(() => counted(13, () => b.scrollWidth))
      }
      ch.port2.postMessage(0)
    })
    // The positive control of the frame tick: a window that starts while the last one's next tick is
    // still to run (the window ended in that frame) has the probe resized every frame after, each frame
    // an observer delivery. The deliveries to an observer of its own in the 5 frames after the second
    // start (two ticks a frame: none); -1 when a window is armed (it would end that window).
    w.__commitReadsSelfTestTick = () => new Promise<number>((resolve) => {
      if (stop) { resolve(-1); return }
      if (!probe.isConnected) { document.body.appendChild(probe); after.observe(probe) }
      const was = { on, forced, paint, run, all, spans, frameGaps, ticked, delivered, commits, commitAt }
      forced = []; paint = []; run = []; spans = []; frameGaps = []
      // Its first delivery is the observer's start, not a resize.
      let seen = -1
      const mine = new RO(() => { seen++ })
      let finished = false
      const done = () => {
        if (finished) return
        finished = true
        clearTimeout(cap)
        mine.disconnect()
        ;({ on, forced, paint, run, all, spans, frameGaps, ticked, delivered, commits, commitAt } = was)
        resolve(Math.max(0, seen))
      }
      const cap = setTimeout(done, 5_000)
      on = true
      startTick()
      raf(() => {
        // In the frame the first tick ran in, after it: the next window starts, its tick still to run.
        startTick()
        mine.observe(probe)
        let left = 6
        const frame = () => { if (--left === 0) done(); else raf(frame) }
        raf(frame)
      })
    })
    // A push: the frame that brings the next task:updated of the task starts a count armed for it,
    // before the page's own handler of it runs, and that handler is the window's own work. The page's
    // socket hands each frame to its onmessage or its message listeners. Under the test's socket route
    // (routeWebSocket, task-list-stub.ts) the page's socket is Playwright's mock, which replaced
    // window.WebSocket and dispatches each frame to its listeners once the test passed it on: the
    // native socket under it only hands frames to the test.
    const pushFrame = (e: Event): boolean => {
      const data = (e as MessageEvent).data
      if (!armPush || typeof data !== 'string' || !data.includes('"task:updated"')) return false
      let task: { id?: string } | undefined
      try { const m = JSON.parse(data) as { name?: string; data?: { task?: { id?: string } } }; task = m.name === 'task:updated' ? m.data?.task : undefined } catch { /* not ours */ }
      return !!task && (!pushTask || task.id === pushTask)
    }
    onSocketMessage = (e, run, by) => {
      if (!pushFrame(e)) return run()
      armPush!()
      armedBy = by
      return ownRun(true, run)
    }
    const onmessage = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage')
    if (!onmessage?.set) missing.push('WebSocket.onmessage')
    else {
      Object.defineProperty(WebSocket.prototype, 'onmessage', {
        configurable: true, get: onmessage.get,
        set(this: WebSocket, fn: ((e: MessageEvent) => unknown) | null) {
          const page = socketOfPage(this)
          onmessage.set!.call(this, fn && (page ? function (this: WebSocket, e: MessageEvent) { return onSocketMessage(e, () => fn.call(this, e), 'onmessage') } : fn))
        },
      })
    }
    // A task posted to a port: React's scheduler runs a render's slices and a transition's passive
    // effects in such tasks (its MessageChannel), the window's own work.
    const portMessage = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage')
    if (!portMessage?.set) missing.push('MessagePort.onmessage')
    else {
      Object.defineProperty(MessagePort.prototype, 'onmessage', {
        configurable: true, get: portMessage.get,
        set(this: MessagePort, fn: ((e: MessageEvent) => unknown) | null) {
          portMessage.set!.call(this, fn && function (this: MessagePort, e: MessageEvent) { return ownRun(true, () => fn.call(this, e)) })
        },
      })
    }
    w.__commitReads = (sel: string, from: 'press' | 'push' = 'press', taskId = '') => new Promise<C>((resolve) => {
      if (!probe.isConnected) { document.body.appendChild(probe); after.observe(probe) }
      changes.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
      forced = []; all = 0; run = []; paint = []; shownSel = sel; spans = []; frameGaps = []
      fromPush = from === 'push'; noCommit = false; commits = 0; armedBy = ''; started = false; ticked = 0; delivered = 0
      const timer = setTimeout(() => {
        // The count's own read, not the page's.
        inner = true
        const drawn = !!document.querySelector(sel)?.getClientRects().length
        inner = false
        const timedOut = { started, commits, commitMs: started && commitAt ? Math.round(commitAt - pressAt) : null, frames: ticked, delivered, drawn }
        on = false; toPaint = false; stop = null; armPush = null; changes.disconnect()
        resolve({ forced: [], all, paint: [], dirtyAtPaint: false, frameHadWork: false, neverDrawn: true, armedBy, timedOut })
      }, 30_000)
      stop = (c) => { clearTimeout(timer); changes.disconnect(); resolve(c) }
      // From the press (a trusted pointerdown) or the push, with the page as it was laid out last.
      const start = () => {
        changes.takeRecords(); clean(); on = true; toPaint = true; gen++
        pressAt = performance.now()
        commitAt = 0
        started = true; ticked = 0; delivered = 0
        try { console.timeStamp('commit-reads-press') } catch { /* an engine without it */ }
        startTick()
      }
      if (fromPush) {
        pushTask = taskId
        armPush = () => { armPush = null; start() }
        return
      }
      const press = (e: PointerEvent) => {
        if (!e.isTrusted) return
        document.removeEventListener('pointerdown', press, true)
        start()
      }
      document.addEventListener('pointerdown', press, true)
    })
  } catch (e) { (window as unknown as { __commitReadsError: string }).__commitReadsError = String(e) } })
}
