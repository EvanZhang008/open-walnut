/**
 * The start's guard (web/src/boot-guard-inline.ts), run as the very text index.html carries
 * (web/boot-guard.ts bootGuardScript), on a stand-in window: the node tier has no DOM. That it
 * runs at all proves the text stands alone (it is a function's source, written into the page).
 *
 * The browser half (real lost requests, in Chromium and WebKit) is
 * tests/e2e/browser/boot-lost-file.spec.ts.
 */
import { describe, it, expect } from 'vitest'
import { bootGuardScript } from '../../web/boot-guard'
import type { BootGuard } from '../../web/src/utils/boot-guard'

type Listener = (e: FakeEvent) => void
interface FakeEvent { type: string; target?: unknown; payload?: unknown; detail?: unknown; defaultPrevented: boolean; preventDefault(): void }

class FakeEl {
  tagName: string
  attrs: Record<string, string> = {}
  style = { cssText: '', fontWeight: '' }
  children: FakeEl[] = []
  listeners: Record<string, Listener[]> = {}
  parentNode: FakeEl | null = null
  textContent = ''
  rel = ''
  href = ''
  media = ''
  removed = false
  constructor(tag: string) { this.tagName = tag.toUpperCase() }
  setAttribute(k: string, v: string) { this.attrs[k] = v }
  getAttribute(k: string) { return this.attrs[k] ?? null }
  hasAttribute(k: string) { return k in this.attrs }
  addEventListener(t: string, l: Listener) { (this.listeners[t] ??= []).push(l) }
  fire(t: string) { for (const l of this.listeners[t] ?? []) l(event(t, this)) }
  append(...c: FakeEl[]) { for (const x of c) this.appendChild(x) }
  appendChild(c: FakeEl) { c.parentNode = this; this.children.push(c) }
  insertBefore(c: FakeEl, ref: FakeEl) { c.parentNode = this; this.children.splice(Math.max(0, this.children.indexOf(ref)), 0, c) }
  remove() { this.removed = true; if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((x) => x !== this); this.parentNode = null }
  text(): string { return [this.textContent, ...this.children.map((c) => c.text())].join(' ') }
  find(pred: (e: FakeEl) => boolean): FakeEl | null {
    if (pred(this)) return this
    for (const c of this.children) { const f = c.find(pred); if (f) return f }
    return null
  }
}

function event(type: string, target?: unknown, payload?: unknown): FakeEvent {
  return { type, target, payload, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
}

/** One page load: a window and its document, sharing the tab's sessionStorage with the loads before it. */
function page(store: Map<string, string>, clock = { t: 1_000_000 }) {
  const listeners: Record<string, { l: Listener; capture: boolean }[]> = {}
  const timers: { fn: () => void; ms: number }[] = []
  let reloads = 0
  const head = new FakeEl('head')
  const body = new FakeEl('body')
  const doc = {
    documentElement: new FakeEl('html'),
    head,
    body,
    createElement: (tag: string) => new FakeEl(tag),
    querySelector: () => null,
    querySelectorAll: () => head.children.filter((c) => c.tagName === 'LINK' && c.rel === 'stylesheet'),
  }
  const dispatched: FakeEvent[] = []
  const w = {
    document: doc,
    sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } },
    location: { href: 'http://walnut.test/', reload: () => { reloads++ } },
    setTimeout: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length },
    addEventListener: (t: string, l: Listener, capture?: boolean) => { (listeners[t] ??= []).push({ l, capture: !!capture }) },
    dispatchEvent: (e: FakeEvent) => { dispatched.push(e); for (const { l } of listeners[e.type] ?? []) l(e); return !e.defaultPrevented },
    getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)' }),
  }
  // The guard reaches the clock through Date.now: pin it.
  const realNow = Date.now
  Date.now = () => clock.t
  try { new Function('window', bootGuardScript())(w) } finally { Date.now = realNow }
  const guard = (w as unknown as { __walnutBoot: BootGuard }).__walnutBoot
  return {
    w, doc, timers, dispatched, guard, clock,
    reloads: () => reloads,
    /** Run the timers due now (the guard's waits), in order. */
    runTimers: () => { const due = timers.splice(0); for (const t of due) withClock(clock, t.fn) },
    emit: (type: string, target?: unknown, payload?: unknown) => { const e = event(type, target, payload); w.dispatchEvent(e); return e },
    screen: () => body.find((e) => e.attrs['data-testid'] === 'boot-failed'),
  }
}

function withClock(clock: { t: number }, fn: () => void) {
  const realNow = Date.now
  Date.now = () => clock.t
  try { fn() } finally { Date.now = realNow }
}

const LOST_CHUNK = new Error('Failed to fetch dynamically imported module: http://walnut.test/assets/App-abcdefgh.js')

describe('boot guard: the text index.html carries', () => {
  it('is one self-contained call: no import, no helper of the bundler', () => {
    const text = bootGuardScript()
    expect(text.startsWith('(function') || text.startsWith('(function walnutBootGuard')).toBe(true)
    expect(text).not.toMatch(/\bimport\b|\brequire\(|__name|__vite/)
    expect(() => new Function('window', text)).not.toThrow()
  })
})

describe('boot guard: a start whose code did not load', () => {
  it('loads the page again after 1 s, 3 s, then 8 s, then shows the screen, and Try again starts over', () => {
    const store = new Map<string, string>()
    const clock = { t: 1_000_000 }
    const waits: number[] = []
    for (let load = 0; load < 3; load++) {
      const p = page(store, clock)
      withClock(clock, () => p.guard.failed(LOST_CHUNK))
      expect(p.screen()).toBeNull()
      expect(p.timers).toHaveLength(1)
      waits.push(p.timers[0]!.ms)
      p.runTimers()
      expect(p.reloads()).toBe(1)
      clock.t += 5_000
    }
    expect(waits).toEqual([1_000, 3_000, 8_000])
    const last = page(store, clock)
    withClock(clock, () => last.guard.failed(LOST_CHUNK))
    expect(last.reloads()).toBe(0)
    expect(last.timers).toHaveLength(0)
    const screen = last.screen()
    expect(screen).not.toBeNull()
    expect(screen!.text()).toContain('Walnut could not finish loading.')
    expect(screen!.text()).toContain('Part of the app did not download. Check the connection, then try again.')
    const again = screen!.find((e) => e.tagName === 'BUTTON')!
    expect(again.textContent).toBe('Try again')
    again.fire('click')
    expect(last.reloads()).toBe(1)
    // Try again starts a fresh count: the next start that fails reloads again.
    const next = page(store, clock)
    withClock(clock, () => next.guard.failed(LOST_CHUNK))
    expect(next.screen()).toBeNull()
    expect(next.timers[0]!.ms).toBe(1_000)
  })

  it('forgets reloads older than three minutes', () => {
    const store = new Map<string, string>()
    const clock = { t: 1_000_000 }
    for (let load = 0; load < 3; load++) {
      const p = page(store, clock)
      withClock(clock, () => p.guard.failed(LOST_CHUNK))
      p.runTimers()
    }
    clock.t += 3 * 60_000 + 1
    const p = page(store, clock)
    withClock(clock, () => p.guard.failed(LOST_CHUNK))
    expect(p.screen()).toBeNull()
    expect(p.timers[0]!.ms).toBe(1_000)
  })

  it('shows code that threw at once, with its words, and never reloads for it', () => {
    const p = page(new Map())
    p.guard.failed(new Error('boom: x is not a function'))
    expect(p.timers).toHaveLength(0)
    expect(p.screen()!.text()).toContain('boom: x is not a function')
  })

  it('the page\'s own module script failing is a lost file too', () => {
    const p = page(new Map())
    const script = new FakeEl('script')
    script.setAttribute('type', 'module')
    Object.assign(script, { type: 'module', src: 'http://walnut.test/assets/index-abcdefgh.js' })
    p.emit('error', script)
    expect(p.timers.map((t) => t.ms)).toEqual([1_000])
  })

  it('a start that is up clears the count and leaves later failures to the stale-build recovery', () => {
    const store = new Map<string, string>()
    const first = page(store)
    first.guard.failed(LOST_CHUNK)
    expect(store.size).toBe(1)
    const second = page(store)
    second.guard.done()
    expect(store.size).toBe(0)
    expect(second.guard.isDone()).toBe(true)
    second.guard.failed(LOST_CHUNK)
    expect(second.timers).toHaveLength(0)
    expect(second.screen()).toBeNull()
  })

  it('tells a lost file from code that threw', () => {
    const { guard } = page(new Map())
    expect(guard.isLoadError(LOST_CHUNK)).toBe(true)
    expect(guard.isLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(guard.isLoadError(new Error('Unable to preload CSS for /assets/global-styles-abcdefgh.css'))).toBe(true)
    expect(guard.isLoadError(new TypeError('error loading dynamically imported module: /assets/x.js'))).toBe(true)
    expect(guard.isLoadError(new TypeError('Cannot read properties of undefined'))).toBe(false)
  })
})

describe('boot guard: a stylesheet that failed', () => {
  function failedLink(p: ReturnType<typeof page>, href = 'http://walnut.test/assets/global-styles-abcdefgh.css') {
    const before = new FakeEl('link'); before.rel = 'stylesheet'; before.href = 'http://walnut.test/assets/App-abcdefgh.css'
    const link = new FakeEl('link'); link.rel = 'stylesheet'; link.href = href; link.setAttribute('crossorigin', '')
    p.doc.head.append(before, link)
    p.emit('error', link)
    return { before, link }
  }

  it('is asked again in its own place, and the start waits for it', async () => {
    const p = page(new Map())
    const { before, link } = failedLink(p)
    let settled = false
    void p.guard.settled().then(() => { settled = true })
    expect(p.timers.map((t) => t.ms)).toEqual([500])
    p.runTimers()
    const fresh = p.doc.head.children[1]!
    expect(fresh).not.toBe(link)
    expect(fresh.href).toBe(link.href)
    expect(fresh.getAttribute('crossorigin')).toBe('')
    expect(p.doc.head.children.indexOf(before)).toBe(0)
    fresh.fire('load')
    await new Promise((r) => setTimeout(r, 0))
    expect(settled).toBe(true)
    expect(link.removed).toBe(true)
    expect(p.doc.head.children).toEqual([before, fresh])
  })

  it('Vite\'s error for it is cancelled, so the import goes on; a script chunk\'s is not', () => {
    const p = page(new Map())
    failedLink(p)
    const css = p.emit('vite:preloadError', undefined, new Error('Unable to preload CSS for /assets/global-styles-abcdefgh.css'))
    expect(css.defaultPrevented).toBe(true)
    expect(p.timers).toHaveLength(1)
    const js = p.emit('vite:preloadError', undefined, LOST_CHUNK)
    expect(js.defaultPrevented).toBe(false)
  })

  it('after 500 ms, 1.5 s and 4 s with no luck: the start\'s wait rejects with a lost file', async () => {
    const p = page(new Map())
    failedLink(p)
    const outcome = p.guard.settled().then(() => 'loaded', (e: Error) => e)
    const waits: number[] = []
    for (let i = 0; i < 3; i++) {
      waits.push(p.timers[0]!.ms)
      p.runTimers()
      p.doc.head.children.find((c) => c.hasAttribute('data-walnut-retry'))!.fire('error')
    }
    expect(waits).toEqual([500, 1_500, 4_000])
    const error = await outcome
    expect(error).toBeInstanceOf(Error)
    expect(p.guard.isLoadError(error)).toBe(true)
    expect(p.dispatched.some((e) => e.type === 'walnut:stylesheet-gone')).toBe(false)
  })

  it('after the start, one that never comes is told to the stale-build recovery', async () => {
    const p = page(new Map())
    p.guard.done()
    failedLink(p)
    for (let i = 0; i < 3; i++) {
      p.runTimers()
      p.doc.head.children.find((c) => c.hasAttribute('data-walnut-retry'))!.fire('error')
    }
    await new Promise((r) => setTimeout(r, 0))
    const gone = p.dispatched.find((e) => e.type === 'walnut:stylesheet-gone')
    expect(gone).toBeTruthy()
  })

  it('a preload link or a retry\'s own link failing starts no retry', () => {
    const p = page(new Map())
    const preload = new FakeEl('link'); preload.rel = 'preload'; preload.href = 'http://walnut.test/assets/a-abcdefgh.css'
    p.emit('error', preload)
    const retry = new FakeEl('link'); retry.rel = 'stylesheet'; retry.href = 'http://walnut.test/assets/b-abcdefgh.css'; retry.setAttribute('data-walnut-retry', '1')
    p.emit('error', retry)
    expect(p.timers).toHaveLength(0)
  })
})
