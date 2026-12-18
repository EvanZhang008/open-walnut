/**
 * The start's guard (web/src/boot-guard-inline.ts), run as the very text index.html carries
 * (web/boot-guard.ts bootGuardScript), on a stand-in window: the node tier has no DOM. That it
 * runs at all proves the text stands alone (it is a function's source, written into the page).
 *
 * The browser half (real lost requests, in Chromium and WebKit) is
 * tests/e2e/browser/boot-lost-file.spec.ts.
 */
import { describe, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { BOOT_GUARD_SOURCE, bootGuard as bootGuardPlugin, bootGuardScript } from '../../web/boot-guard'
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
  /** The links below it whose rel a `link[rel="..."]` list names: the only selector the guard asks with. */
  querySelectorAll(sel: string): FakeEl[] {
    const rels = [...sel.matchAll(/link\[rel="([^"]+)"\]/g)].map((m) => m[1])
    const out: FakeEl[] = []
    const walk = (e: FakeEl) => { for (const c of e.children) { if (c.tagName === 'LINK' && rels.includes(c.rel)) out.push(c); walk(c) } }
    walk(this)
    return out
  }
  contains(el: unknown): boolean { return !!this.find((e) => e === el) }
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
function page(store: Map<string, string> | null, clock = { t: 1_000_000 }, opts: { dark?: boolean } = {}) {
  const listeners: Record<string, { l: Listener; capture: boolean }[]> = {}
  const timers: { fn: () => void; ms: number; ran?: boolean }[] = []
  let reloads = 0
  const head = new FakeEl('head')
  const body = new FakeEl('body')
  const docListeners: Record<string, Listener[]> = {}
  const doc = {
    addEventListener: (t: string, l: Listener) => { (docListeners[t] ??= []).push(l) },
    documentElement: new FakeEl('html'),
    head,
    body,
    createElement: (tag: string) => new FakeEl(tag),
    // No document-wide querySelectorAll: the guard reads the head's links (a model's markup is in the body).
    querySelector: () => null,
  }
  const dispatched: FakeEvent[] = []
  const fetched: { url: string; cache?: string }[] = []
  const w = {
    fetch: (url: string, init?: { cache?: string }) => { fetched.push({ url, cache: init?.cache }); return Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) }) },
    document: doc,
    // null: storage turned off for the site (every access throws, as Chrome's SecurityError).
    sessionStorage: store
      ? { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } }
      : { getItem: () => { throw new Error('SecurityError') }, setItem: () => { throw new Error('SecurityError') }, removeItem: () => { throw new Error('SecurityError') } },
    location: { href: 'http://walnut.test/', origin: 'http://walnut.test', reload: () => { reloads++ } },
    setTimeout: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length },
    clearTimeout: (id: number) => { const t = timers[id - 1]; if (t) t.fn = () => {} },
    matchMedia: () => ({ matches: !!opts.dark }),
    addEventListener: (t: string, l: Listener, capture?: boolean) => { (listeners[t] ??= []).push({ l, capture: !!capture }) },
    dispatchEvent: (e: FakeEvent) => { dispatched.push(e); for (const { l } of listeners[e.type] ?? []) l(e); return !e.defaultPrevented },
  }
  // The guard reaches the clock through Date.now: pin it.
  const realNow = Date.now
  Date.now = () => clock.t
  try { new Function('window', bootGuardScript())(w) } finally { Date.now = realNow }
  const guard = (w as unknown as { __walnutBoot: BootGuard }).__walnutBoot
  return {
    w, doc, timers, dispatched, guard, clock, fetched,
    reloads: () => reloads,
    /** Run the timers set so far whose wait is at most `upTo` ms (the guard's waits), in order; the rest stay. */
    runTimers: (upTo = 10_000) => {
      const due = timers.filter((t) => t.ms <= upTo && !t.ran)
      for (const t of due) { t.ran = true; withClock(clock, t.fn) }
    },
    pendingTimers: () => timers.filter((t) => !t.ran),
    emit: (type: string, target?: unknown, payload?: unknown) => { const e = event(type, target, payload); w.dispatchEvent(e); return e },
    /** An element's load, as the browser sends it: to the document's capture listeners, never the window's. */
    loadOf: (el: FakeEl) => { for (const l of docListeners.load ?? []) l(event('load', el)); el.fire('load') },
    setFetch: (f: typeof w.fetch) => { w.fetch = f },
    screen: () => body.find((e) => e.attrs['data-testid'] === 'boot-failed'),
  }
}

/** Lets the guard's promise chains (its asks past the cache) run. */
const tick = () => new Promise((r) => setTimeout(r, 0))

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

describe('boot guard: the build knows it read the guard', () => {
  it('names its source as a file the build read, so the specs\' build is made again when it changes', () => {
    const watched: string[] = []
    const plugin = bootGuardPlugin() as unknown as { buildStart: (this: { addWatchFile: (f: string) => void }) => void }
    plugin.buildStart.call({ addWatchFile: (f) => watched.push(f) })
    expect(watched).toEqual([BOOT_GUARD_SOURCE])
    expect(existsSync(BOOT_GUARD_SOURCE)).toBe(true)
  })
})

describe('boot guard: where index.html carries it', () => {
  it('right after the charset, before any file is asked for', () => {
    const html = '<!DOCTYPE html>\n<html><head>\n<meta charset="UTF-8" />\n<link rel="icon" href="/i.png" /><script type="module" src="/src/boot.ts"></script></head><body></body></html>'
    const hook = bootGuardPlugin().transformIndexHtml as { handler: (h: string) => string }
    const out = hook.handler(html)
    const guardAt = out.indexOf('<script>(function')
    expect(guardAt).toBeGreaterThan(out.indexOf('<meta charset="UTF-8" />'))
    expect(guardAt).toBeLessThan(out.indexOf('<link'))
    expect(out.indexOf('<meta charset')).toBeLessThan(1024)
    expect(() => hook.handler('<html><head></head></html>')).toThrow(/charset/)
  })
})

describe('boot guard: a start whose code did not load', () => {
  it('loads the page again after 1 s, 3 s, then 8 s, then shows the screen, and Try again starts over', async () => {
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
      await tick()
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
    // One try at a time: the button says so, and a second click before the reload adds none.
    expect(again.textContent).toBe('Retrying\u2026')
    expect(again.getAttribute('aria-busy')).toBe('true')
    again.fire('click')
    await tick()
    expect(last.reloads()).toBe(1)
    // Try again starts a fresh count: the next start that fails reloads again.
    const next = page(store, clock)
    withClock(clock, () => next.guard.failed(LOST_CHUNK))
    expect(next.screen()).toBeNull()
    expect(next.timers[0]!.ms).toBe(1_000)
  })

  it('before it loads the page again, asks past the cache for every file of the page that failed (WebKit keeps the failure otherwise)', async () => {
    const p = page(new Map())
    const pre = new FakeEl('link'); pre.rel = 'modulepreload'; pre.href = 'http://walnut.test/assets/App-abcdefgh.js'
    p.doc.head.append(pre)
    p.emit('error', pre)
    const foreign = new FakeEl('link'); foreign.rel = 'modulepreload'; foreign.href = 'https://elsewhere.test/x.js'
    p.doc.head.append(foreign)
    p.emit('error', foreign)
    p.emit('vite:preloadError', undefined, new Error('Failed to fetch dynamically imported module: http://walnut.test/assets/main-abcdefgh.js'))
    expect(p.timers.map((t) => t.ms)).toEqual([1_000])
    p.runTimers()
    expect(p.reloads()).toBe(0)
    await tick()
    expect(p.fetched.map((f) => [f.url, f.cache])).toEqual([
      ['http://walnut.test/assets/App-abcdefgh.js', 'reload'],
      ['http://walnut.test/assets/main-abcdefgh.js', 'reload'],
    ])
    expect(p.reloads()).toBe(1)
  })

  it('waits for a preload link still loading before it asks past the cache: WebKit rejects the import first, then fails the link', async () => {
    const p = page(new Map())
    const pre = new FakeEl('link'); pre.rel = 'modulepreload'; pre.href = 'http://walnut.test/assets/g-abcdefgh.js'
    p.doc.head.append(pre)
    let done = false
    void p.guard.refreshFailed().then(() => { done = true })
    await tick()
    expect(done).toBe(false)
    p.emit('error', pre)
    pre.fire('error')
    await tick()
    expect(done).toBe(true)
    expect(p.fetched.map((f) => f.url)).toEqual(['http://walnut.test/assets/g-abcdefgh.js'])
  })

  it('a link in the body (a model\'s markup) is never waited for: the app\'s files are the head\'s', async () => {
    const p = page(new Map())
    const foreign = new FakeEl('link'); foreign.rel = 'modulepreload'; foreign.href = 'http://walnut.test/assets/m-abcdefgh.js'
    p.doc.body.append(foreign)
    let done = false
    void p.guard.refreshFailed().then(() => { done = true })
    await tick()
    expect(done).toBe(true)
  })

  it('a console that comes up while a reload is waiting keeps it from happening, keeps the count and hands the file to the stale-build recovery', async () => {
    const store = new Map<string, string>()
    // Every start: a lazy chunk fails, then the console mounts. Never a reload loop.
    for (let load = 0; load < 5; load++) {
      const p = page(store)
      p.emit('vite:preloadError', undefined, LOST_CHUNK)
      p.guard.done()
      p.runTimers()
      await tick()
      expect(p.reloads()).toBe(0)
      expect(p.screen()).toBeNull()
      expect(p.dispatched.filter((e) => e.type === 'walnut:file-gone')).toHaveLength(1)
    }
    // The count of those starts is kept (not cleared by the console coming up).
    expect(JSON.parse(store.get('walnut.bootReloads') ?? '[]').length).toBe(3)
  })

  it('a refresh whose answer breaks half way still lets the reload happen', async () => {
    const p = page(new Map())
    const pre = new FakeEl('link'); pre.rel = 'modulepreload'; pre.href = 'http://walnut.test/assets/App-abcdefgh.js'
    p.doc.head.append(pre)
    p.emit('error', pre)
    p.setFetch((() => Promise.resolve({ ok: true, arrayBuffer: () => Promise.reject(new TypeError('Load failed')) })) as never)
    p.guard.failed(LOST_CHUNK)
    p.runTimers()
    await tick(); await tick()
    expect(p.reloads()).toBe(1)
  })

  it('a link that loaded is not waited for: its load reaches the document, and the refresh starts at once', async () => {
    const p = page(new Map())
    const css = new FakeEl('link'); css.rel = 'stylesheet'; css.href = 'http://walnut.test/assets/App-abcdefgh.css'
    p.doc.head.append(css)
    p.loadOf(css)
    let done = false
    void p.guard.refreshFailed().then(() => { done = true })
    await tick()
    expect(done).toBe(true)
  })

  it('a link with an answer but no event yet is waited for: an error answer (a 503 from a relay) has its timing entry before the link\'s error', async () => {
    // WebKit rejects the import first; a refresh that did not wait asked for nothing (review, 9 of 12 reloads failed again).
    const p = page(new Map())
    const pre = new FakeEl('link') as FakeEl & { relList?: unknown }
    pre.rel = 'stylesheet'; pre.href = 'http://walnut.test/assets/App-abcdefgh.css'
    pre.relList = { supports: () => true }
    p.doc.head.append(pre)
    ;(p.w as unknown as { performance: unknown }).performance = { getEntriesByName: () => [{ responseEnd: 12 }] }
    let settled = false
    void p.guard.refreshFailed().then(() => { settled = true })
    await tick()
    expect(settled).toBe(false)
    // The browser's error: to the window's capture listeners, then to the link's own.
    p.emit('error', pre); pre.fire('error')
    await tick(); await tick()
    expect(settled).toBe(true)
    expect(p.fetched.map((f) => f.url)).toEqual([pre.href])
  })

  it('a link whose rel the browser does not know counts as ended once its file came in (it never fires an event)', async () => {
    const p = page(new Map())
    const pre = new FakeEl('link') as FakeEl & { relList?: unknown }
    pre.rel = 'stylesheet'; pre.href = 'http://walnut.test/assets/App-abcdefgh.css'
    pre.relList = { supports: () => false }
    p.doc.head.append(pre)
    ;(p.w as unknown as { performance: unknown }).performance = { getEntriesByName: () => [{ responseEnd: 12 }] }
    let settled = false
    void p.guard.refreshFailed().then(() => { settled = true })
    await tick()
    expect(settled).toBe(true)
  })

  it('a reload whose wait is over but whose files are still being asked for is dropped once the console comes up', async () => {
    const p = page(new Map())
    const pre = new FakeEl('link'); pre.rel = 'modulepreload'; pre.href = 'http://walnut.test/assets/App-abcdefgh.js'
    p.doc.head.append(pre)
    p.emit('error', pre)
    let answer: (v: unknown) => void = () => {}
    p.setFetch((() => new Promise((r) => { answer = r })) as never)
    p.guard.failed(LOST_CHUNK)
    p.runTimers()
    await tick()
    p.guard.done()
    answer({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) })
    await tick(); await tick(); await tick()
    expect(p.reloads()).toBe(0)
    expect(p.dispatched.filter((e) => e.type === 'walnut:file-gone')).toHaveLength(1)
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

  it('with storage turned off, a start that failed shows the screen at once instead of reloading for ever', () => {
    const p = page(null)
    p.guard.failed(LOST_CHUNK)
    expect(p.timers).toHaveLength(0)
    expect(p.reloads()).toBe(0)
    expect(p.screen()!.text()).toContain('Walnut could not finish loading.')
  })

  it('the screen follows the system\'s dark mode when no theme is set (the stylesheets may be missing)', () => {
    const p = page(new Map(), undefined, { dark: true })
    p.guard.failed(new Error('boom'))
    expect(p.screen()!.style.cssText).toContain('background:#000')
  })

  it('a module script of another origin (a browser extension\'s) failing is not the start', () => {
    const p = page(new Map())
    const script = new FakeEl('script')
    Object.assign(script, { type: 'module', src: 'chrome-extension://abc/inject.js' })
    p.emit('error', script)
    expect(p.timers).toHaveLength(0)
    expect(p.screen()).toBeNull()
  })

  it('a chunk Vite could not load during the start fails the start, wherever it was asked from; after it, it is not the guard\'s', () => {
    const during = page(new Map())
    const e = during.emit('vite:preloadError', undefined, LOST_CHUNK)
    expect(e.defaultPrevented).toBe(false)
    expect(during.timers.map((t) => t.ms)).toEqual([1_000])
    const after = page(new Map())
    after.guard.done()
    after.emit('vite:preloadError', undefined, LOST_CHUNK)
    expect(after.timers).toHaveLength(0)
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
    await tick()
    // Asked past the cache first: WebKit would hand the new link the old failure.
    expect(p.fetched).toEqual([{ url: link.href, cache: 'reload' }])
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
      waits.push(p.pendingTimers().find((t) => t.ms < 15_000)!.ms)
      p.runTimers()
      await tick()
      p.doc.head.children.find((c) => c.hasAttribute('data-walnut-retry'))!.fire('error')
    }
    expect(waits).toEqual([500, 1_500, 4_000])
    const error = await outcome
    expect(error).toBeInstanceOf(Error)
    expect(p.guard.isLoadError(error)).toBe(true)
    expect(p.dispatched.some((e) => e.type === 'walnut:file-gone')).toBe(false)
  })

  it('one in the body (a model\'s markup) is not the app\'s: never asked again, never a file gone', async () => {
    const p = page(new Map())
    p.guard.done()
    const timers = p.timers.length
    const link = new FakeEl('link'); link.rel = 'stylesheet'; link.href = 'http://walnut.test/assets/global-styles-abcdefgh.css'
    p.doc.body.append(link)
    p.emit('error', link)
    expect(p.timers).toHaveLength(timers)
    await p.guard.refreshFailed()
    expect(p.fetched).toEqual([])
    expect(p.dispatched.some((e) => e.type === 'walnut:file-gone')).toBe(false)
    expect(p.doc.body.children).toEqual([link])
    expect(p.doc.head.children).toEqual([])
  })

  it('after the start, one that never comes is told to the stale-build recovery', async () => {
    const p = page(new Map())
    p.guard.done()
    failedLink(p)
    for (let i = 0; i < 3; i++) {
      p.runTimers()
      await tick()
      p.doc.head.children.find((c) => c.hasAttribute('data-walnut-retry'))!.fire('error')
    }
    await tick()
    const gone = p.dispatched.find((e) => e.type === 'walnut:file-gone')
    expect(gone).toBeTruthy()
  })

  it('an ask that neither loads nor fails counts as failed after 15 s, so the start never waits forever', async () => {
    const p = page(new Map())
    failedLink(p)
    const outcome = p.guard.settled().then(() => 'loaded', (e: Error) => e)
    for (let i = 0; i < 3; i++) {
      p.runTimers()
      await tick()
      // The new ask hangs: only its 20 s limit ends it.
      p.runTimers(20_000)
    }
    expect(await outcome).toBeInstanceOf(Error)
    expect(p.doc.head.children.some((c) => c.hasAttribute('data-walnut-retry'))).toBe(false)
  })

  it('a stylesheet of another origin (a browser extension\'s) failing is not asked again and holds up nothing', async () => {
    const p = page(new Map())
    const link = new FakeEl('link'); link.rel = 'stylesheet'; link.href = 'chrome-extension://abc/inject.css'
    p.doc.head.append(link)
    p.emit('error', link)
    expect(p.timers).toHaveLength(0)
    await expect(p.guard.settled()).resolves.toBeUndefined()
  })

  it('Vite\'s error for a stylesheet nobody is asking for again is left as it is', () => {
    const p = page(new Map())
    const e = p.emit('vite:preloadError', undefined, new Error('Unable to preload CSS for /assets/nowhere-abcdefgh.css'))
    expect(e.defaultPrevented).toBe(false)
  })

  it('a preload link or a retry\'s own link failing starts no retry', () => {
    const p = page(new Map())
    const preload = new FakeEl('link'); preload.rel = 'preload'; preload.href = 'http://walnut.test/assets/a-abcdefgh.css'
    p.doc.head.append(preload)
    p.emit('error', preload)
    const retry = new FakeEl('link'); retry.rel = 'stylesheet'; retry.href = 'http://walnut.test/assets/b-abcdefgh.css'; retry.setAttribute('data-walnut-retry', '1')
    p.doc.head.append(retry)
    p.emit('error', retry)
    expect(p.timers).toHaveLength(0)
  })
})
