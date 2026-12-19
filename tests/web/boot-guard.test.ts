/**
 * The start's guard (web/src/boot-guard-inline.ts), run as the very text index.html carries
 * (web/boot-guard.ts bootGuardScript), on a stand-in window: the node tier has no DOM. That it
 * runs at all proves the text stands alone (it is a function's source, written into the page).
 *
 * The browser half (real lost requests, in Chromium and WebKit) is
 * tests/e2e/browser/boot-lost-file.spec.ts.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import ts from 'typescript'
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
  /** What the browser made of a stylesheet link: one rule unless a test says otherwise. */
  sheet: { cssRules: { length: number } } | null = { cssRules: { length: 1 } }
  disabled = false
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

/** The server's answer for a file of the app: 200, with the type its name says (or the one given). */
function answer(url: string, type = /\.css(?:\?|$)/.test(url) ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8') {
  return { ok: true, headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? type : null) }, arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) }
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
    fetch: (url: string, init?: { cache?: string }) => { fetched.push({ url, cache: init?.cache }); return Promise.resolve(answer(url)) },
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

  // WebKit's words for an address answered with a page name no file, and its preload link for it
  // fires load: nothing is noted, and every reload got the same answer from WebKit's memory.
  const NO_SCRIPT = new TypeError("'text/html' is not a valid JavaScript MIME type.")
  function codeLinks(p: ReturnType<typeof page>, names: string[]) {
    const files = names.map((name) => `http://walnut.test/assets/${name}`)
    const links = files.map((href) => { const l = new FakeEl('link'); l.rel = 'modulepreload'; l.href = href; return l })
    const foreign = new FakeEl('link'); foreign.rel = 'modulepreload'; foreign.href = 'https://cdn.example/lib.js'
    const css = new FakeEl('link'); css.rel = 'stylesheet'; css.href = 'http://walnut.test/assets/App-abcdefgh.css'
    p.doc.head.append(...links, foreign, css)
    // Each fired load: also the one answered with a page.
    for (const l of [...links, foreign, css]) p.loadOf(l)
    return files
  }
  const THREE = ['main-abcdefgh.js', 'App-abcdefgh.js', 'SessionPanel-abcdefgh.js']
  /** The line under the launch logo while every code file is asked for. */
  const line = (p: ReturnType<typeof page>) => p.doc.body.find((e) => e.attrs['data-testid'] === 'boot-retrying')
  /** A fetch whose answers wait to be given: what was asked for, and the giving. */
  function heldFetch(p: ReturnType<typeof page>, type?: string) {
    const asked: string[] = []
    const give: Array<() => void> = []
    p.setFetch(((url: string) => { asked.push(url); return new Promise((resolve) => { give.push(() => resolve(answer(url, type))) }) }) as never)
    return { asked, giveAll: () => { for (const one of give.splice(0)) one() } }
  }

  it('words that name no file, in a page that noted none: every code file the head names is asked past the cache before the load again, once, with a line of text meanwhile', async () => {
    const store = new Map<string, string>()
    const p = page(store)
    const files = codeLinks(p, THREE)
    const held = heldFetch(p)
    p.guard.failed(NO_SCRIPT)
    p.runTimers()
    await tick()
    // This origin's code files only: not the stylesheet, not another origin's. In one order in
    // every document (by address), so a pass that runs out of time can be taken up later.
    expect(held.asked).toEqual([...files].sort())
    // The line is there while they are asked for, takes no click from what is under it, and goes
    // when the asking ends: the load again follows at once, or (below) does not come at all.
    expect(line(p)?.textContent).toBe('Loading the app again\u2026')
    expect(line(p)!.style.cssText).toContain('pointer-events:none')
    expect(p.reloads()).toBe(0)
    held.giveAll()
    await tick()
    expect(line(p)).toBeNull()
    expect(p.reloads()).toBe(1)
    // The next page of the same failure (the tab's storage is the same) asks for nothing.
    const next = page(store)
    codeLinks(next, THREE)
    next.guard.failed(NO_SCRIPT)
    next.runTimers()
    await tick()
    expect(next.fetched).toEqual([])
    expect(next.reloads()).toBe(1)
    // A start that lost nothing forgets it: the next failure is a new one.
    const fine = page(store)
    fine.guard.done()
    const later = page(store)
    const again = codeLinks(later, THREE)
    later.guard.failed(NO_SCRIPT)
    later.runTimers()
    await tick()
    expect(later.fetched).toHaveLength(again.length)
  })

  it('an answer that is still no script: the screen, and no load again that would fail the same way', async () => {
    const p = page(new Map())
    codeLinks(p, THREE)
    p.setFetch(((url: string) => Promise.resolve(answer(url, 'text/html; charset=utf-8'))) as never)
    p.guard.failed(NO_SCRIPT)
    p.runTimers()
    await tick()
    expect(p.reloads()).toBe(0)
    expect(p.screen()).not.toBeNull()
  })

  it('still no script, heard from Vite\'s event first and from the start itself after it: the screen all the same; from the event alone (a chunk the console can do without): nothing', async () => {
    const html = ((url: string) => Promise.resolve(answer(url, 'text/html; charset=utf-8'))) as never
    const p = page(new Map())
    codeLinks(p, THREE)
    p.setFetch(html)
    p.emit('vite:preloadError', undefined, NO_SCRIPT)
    p.guard.failed(NO_SCRIPT)
    p.runTimers()
    await tick()
    expect(p.reloads()).toBe(0)
    expect(p.screen()).not.toBeNull()

    const lazy = page(new Map())
    codeLinks(lazy, THREE)
    lazy.setFetch(html)
    lazy.emit('vite:preloadError', undefined, NO_SCRIPT)
    lazy.runTimers()
    await tick()
    expect(lazy.reloads()).toBe(0)
    expect(lazy.screen()).toBeNull()
  })

  it('the console comes up while every code file is asked for: no load again under it, and the line does not stay over it', async () => {
    const p = page(new Map())
    codeLinks(p, THREE)
    const held = heldFetch(p)
    // A chunk the console can do without (Vite's event alone).
    p.emit('vite:preloadError', undefined, NO_SCRIPT)
    p.runTimers()
    await tick()
    expect(line(p)).not.toBeNull()
    p.guard.done()
    held.giveAll()
    await tick()
    expect(p.reloads()).toBe(0)
    expect(line(p)).toBeNull()
  })

  it('still no script, and the start says only afterwards that it cannot run: the screen at once, not two more reloads that end on it', async () => {
    const p = page(new Map())
    codeLinks(p, THREE)
    p.setFetch(((url: string) => Promise.resolve(answer(url, 'text/html; charset=utf-8'))) as never)
    // Vite's event first, quietly; the start's own reader waits for the server's answer.
    p.emit('vite:preloadError', undefined, NO_SCRIPT)
    p.runTimers()
    await tick()
    expect(p.screen()).toBeNull()
    expect(p.reloads()).toBe(0)
    p.guard.failed(NO_SCRIPT)
    expect(p.screen()).not.toBeNull()
    // No load again was set for it.
    p.runTimers()
    await tick()
    expect(p.reloads()).toBe(0)
  })

  it('a stylesheet noted in the same page does not keep every code file from being asked for', async () => {
    // Something in between that answers a page for the app's addresses does so for stylesheets
    // and scripts alike: the stylesheet's preload link fails, the script's loads with a page.
    const p = page(new Map())
    const files = codeLinks(p, THREE)
    const pre = new FakeEl('link'); pre.rel = 'preload'; pre.href = 'http://walnut.test/assets/main-abcdefgh.css'
    p.doc.head.append(pre)
    p.emit('error', pre)
    p.guard.failed(NO_SCRIPT)
    p.runTimers()
    await tick()
    expect(p.fetched.map((f) => f.url)).toEqual([pre.href, ...[...files].sort()])
    expect(p.reloads()).toBe(1)
  })

  it('nor does a stylesheet that is empty by design, which is noted on every load', async () => {
    const p = page(new Map())
    const files = codeLinks(p, THREE)
    const empty = new FakeEl('link'); empty.rel = 'stylesheet'; empty.href = 'http://walnut.test/assets/empty-abcdefgh.css'; empty.sheet = { cssRules: { length: 0 } }
    p.doc.head.append(empty)
    p.loadOf(empty)
    p.guard.failed(NO_SCRIPT)
    p.runTimers()
    await tick()
    expect(p.fetched.map((f) => f.url).filter((url) => url.endsWith('.js'))).toEqual([...files].sort())
    expect(p.reloads()).toBe(1)
  })

  it('a code file noted in the page (its preload link failed) still does: that one is asked for alone', async () => {
    const p = page(new Map())
    codeLinks(p, THREE)
    const lost = new FakeEl('link'); lost.rel = 'modulepreload'; lost.href = 'http://walnut.test/assets/lost-abcdefgh.js'
    p.doc.head.append(lost)
    p.emit('error', lost)
    p.guard.failed(NO_SCRIPT)
    p.runTimers()
    await tick()
    expect(p.fetched.map((f) => f.url)).toEqual([lost.href])
  })

  const EIGHT = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((x) => `${x}-abcdefgh.js`)

  it('a pass the limit ended is gone on with from where it stopped, by the next load: not its first part again', async () => {
    const store = new Map<string, string>()
    // The timers' clock at the real time: the tab keeps when it asked, and the next document reads it.
    const clock = { t: Date.now() }
    const first = page(store, clock)
    const files = codeLinks(first, EIGHT)
    const asked: string[] = []
    // A slow link: the first three answer, the rest have not when the limit comes.
    first.setFetch(((url: string) => { asked.push(url); return files.indexOf(url) < 3 ? Promise.resolve(answer(url)) : new Promise(() => {}) }) as never)
    first.guard.failed(NO_SCRIPT)
    first.runTimers()
    await tick()
    expect(asked).toEqual(files)
    first.runTimers()
    await tick()
    expect(first.reloads()).toBe(1)
    // Kept beside when: the first address with no answer.
    expect(store.get('walnut.bootAskedAll')).toMatch(new RegExp(`^\\d+ ${files[3]!.replace(/[.]/g, '\\.')}$`))

    // The next document of the same failure asks from there on, and is through.
    const next = page(store, clock)
    codeLinks(next, EIGHT)
    next.guard.failed(NO_SCRIPT)
    next.runTimers()
    await tick()
    expect(next.fetched.map((f) => f.url)).toEqual(files.slice(3))
    expect(next.reloads()).toBe(1)
    expect(store.get('walnut.bootAskedAll')).toMatch(/^\d+$/)

    // And the one after it asks for nothing: once for one failure.
    const third = page(store, clock)
    codeLinks(third, EIGHT)
    third.guard.failed(NO_SCRIPT)
    third.runTimers()
    await tick()
    expect(third.fetched).toEqual([])
  })

  it.each([
    ['a pass that ran out of time: Try again goes on from where it stopped', (files: string[]) => `${Date.now()} ${files[5]}`, 5],
    ['a pass that was through: Try again starts over', (_files: string[]) => String(Date.now()), 0],
  ] as const)('%s', async (_what, kept, from) => {
    // The reloads are used up, so the start that fails again shows the screen.
    const store = new Map<string, string>([['walnut.bootReloads', JSON.stringify([Date.now(), Date.now(), Date.now()])]])
    const p = page(store)
    const files = codeLinks(p, EIGHT)
    store.set('walnut.bootAskedAll', kept(files))
    p.guard.failed(NO_SCRIPT)
    expect(p.fetched).toEqual([])
    p.screen()!.find((e) => e.tagName === 'BUTTON')!.fire('click')
    await tick()
    expect(p.fetched.map((f) => f.url)).toEqual(files.slice(from))
    expect(p.reloads()).toBe(1)
  })

  it('a file noted while the asks were out gets a pass of its own before anyone who waited loads the page again', async () => {
    const p = page(new Map())
    const early = new FakeEl('link'); early.rel = 'modulepreload'; early.href = 'http://walnut.test/assets/early-abcdefgh.js'
    const late = new FakeEl('link'); late.rel = 'modulepreload'; late.href = 'http://walnut.test/assets/late-abcdefgh.js'
    p.doc.head.append(early)
    p.emit('error', early)
    const held = heldFetch(p)
    p.guard.failed(new TypeError('Importing a module script failed.'))
    p.runTimers()
    await tick()
    expect(held.asked).toEqual([early.href])
    // Another file fails after the list was taken, and the stale-build recovery joins the pass.
    p.doc.head.append(late)
    p.emit('error', late)
    let second = false
    void p.guard.refreshFailed().then(() => { second = true })
    held.giveAll()
    await tick()
    expect(held.asked).toEqual([early.href, late.href])
    expect(second).toBe(false)
    expect(p.reloads()).toBe(0)
    held.giveAll()
    await tick()
    expect(second).toBe(true)
    expect(p.reloads()).toBe(1)
  })

  it('six of those asks at once, and a limit for all of them together: then the page loads again with what came', async () => {
    const p = page(new Map())
    codeLinks(p, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((x) => `${x}-abcdefgh.js`))
    let asked = 0
    p.setFetch((() => { asked++; return new Promise(() => {}) }) as never)
    p.guard.failed(NO_SCRIPT)
    p.runTimers()
    await tick()
    expect(asked).toBe(6)
    expect(p.reloads()).toBe(0)
    // The limit for all of them (8 s) runs out with none answered.
    p.runTimers()
    await tick()
    expect(asked).toBe(6)
    expect(p.reloads()).toBe(1)
  })

  it('a second refresh while those asks are on their way waits for them: the stale-build recovery\'s reload must not cut them off', async () => {
    const p = page(new Map())
    const files = codeLinks(p, THREE)
    const answers: Array<() => void> = []
    let asked = 0
    p.setFetch(((url: string) => { asked++; return new Promise((resolve) => { answers.push(() => resolve(answer(url))) }) }) as never)
    p.guard.failed(NO_SCRIPT)
    p.runTimers()
    await tick()
    expect(asked).toBe(files.length)
    let second = false
    void p.guard.refreshFailed().then(() => { second = true })
    await tick()
    expect(second).toBe(false)
    for (const give of answers) give()
    await tick()
    expect(second).toBe(true)
    expect(asked).toBe(files.length)
  })

  it('words that name the file (Chromium, Firefox) ask for that one alone, with the same links in the head', async () => {
    const p = page(new Map())
    codeLinks(p, THREE)
    p.guard.failed(LOST_CHUNK)
    p.emit('vite:preloadError', undefined, LOST_CHUNK)
    p.runTimers()
    await tick()
    expect(p.fetched).toEqual([{ url: 'http://walnut.test/assets/App-abcdefgh.js', cache: 'reload' }])
    expect(p.reloads()).toBe(1)
  })

  it('a failure the engine reports at the link is asked for alone, whatever its words name', async () => {
    const p = page(new Map())
    const good = new FakeEl('link'); good.rel = 'modulepreload'; good.href = 'http://walnut.test/assets/main-abcdefgh.js'
    const lost = new FakeEl('link'); lost.rel = 'modulepreload'; lost.href = 'http://walnut.test/assets/App-abcdefgh.js'
    p.doc.head.append(good, lost)
    p.loadOf(good)
    p.emit('error', lost)
    p.guard.failed(new TypeError('Importing a module script failed.'))
    p.runTimers()
    await tick()
    expect(p.fetched).toEqual([{ url: lost.href, cache: 'reload' }])
    // And a later refresh in the same page (Try again, the stale-build recovery) asks for nothing more.
    await p.guard.refreshFailed()
    expect(p.fetched).toHaveLength(1)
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
    // The guard's own words for a stylesheet past its retries, whole: a crash that only happens
    // to say "did not load after" is code that threw.
    expect(guard.isLoadError(new Error('Stylesheet did not load after 4 tries: http://walnut.test/assets/App-abcdefgh.css'))).toBe(true)
    expect(guard.isLoadError(new Error('The session did not load after 30 s'))).toBe(false)
  })

  // What each engine was heard to say in the browser matrix (tests/e2e/browser/boot-fault-matrix.spec.ts),
  // word for word. WebKit's words for an address that answered with a page were not on the list:
  // the start was taken for code that threw, and ended on a failure screen with no load again.
  it.each([
    ['Chromium, any failed answer', 'Failed to fetch dynamically imported module: http://walnut.test/assets/main-abcdefgh.js'],
    ['WebKit, no answer or an error answer', 'Importing a module script failed.'],
    ['WebKit, a page in the script\'s place', "'text/html' is not a valid JavaScript MIME type."],
    ['Firefox', 'error loading dynamically imported module: http://walnut.test/assets/main-abcdefgh.js'],
    ['Vite, a stylesheet', 'Unable to preload CSS for /assets/App-abcdefgh.css'],
    ['the guard, a stylesheet past its retries', 'Stylesheet did not load after 4 tries: http://walnut.test/assets/App-abcdefgh.css'],
  ])('%s: a lost file, and the start loads again', (_who, words) => {
    const p = page(new Map())
    expect(p.guard.isLoadError(new TypeError(words))).toBe(true)
    p.guard.failed(new TypeError(words))
    expect(p.timers.map((t) => t.ms)).toEqual([1_000])
    expect(p.screen()).toBeNull()
  })
})

describe('boot guard: every import() the start\'s own files make has a reader for its failure', () => {
  // A file of the start that does not load is the guard's: it hears Vite's event for it and loads
  // the page again. An import() whose promise nobody reads also reaches the window as a rejection
  // nobody handled, and the page's log sends that to the server as an error of the page, on a
  // start that recovered (2026-12-18, the browser matrix). So each import() the start's own files
  // make is listed here with who reads its failure, and the source is read as the compiler reads
  // it (not by a pattern over its text), which finds:
  //   - every import() call, whatever its specifier is written as. One that is not a plain string
  //     (a template, a name) fails: the list below cannot say which file it asks for;
  //   - what becomes of its promise. `caught`: its own chain ends in a catch (also where it is
  //     returned from a callback of that chain). `handed on`: it is returned, kept under a name
  //     or passed to a call, so its reader is elsewhere, and the entry here says where with a
  //     line of that reader's source that must be there. `dropped`: a statement of its own with
  //     no catch, which nobody reads, and which fails.
  // A new import() fails this test: give its promise a reader (one that leaves a lost file to the
  // guard and throws anything else on), list it here, and add its file to the browser matrix
  // (tests/e2e/browser/boot-fault-matrix.spec.ts FILES).
  type Fate = 'caught' | 'handed on' | 'dropped'
  type Proof = Array<[file: string, line: RegExp]>
  const SHELL_READY: Proof = [['web/src/boot-shell.ts', /return heldForItsReader\(Promise\.all\(\[app, styles\]\)/]]
  const PLUGIN_READER: Proof = [
    ['web/src/boot-shell.ts', /pluginLoader = heldForItsReader\(import\('\.\/plugins\/loader'\)\)/],
    ['web/src/boot-shell.ts', /pluginLoader \?\?= heldForItsReader\(import\('\.\/plugins\/loader'\)\)/],
    ['web/src/main.tsx', /loadPluginLoader\(\)\.then\(\(m\) => m\.initWebPlugins\(\)\)\.catch\(\(error: unknown\) => \{\s*if \(!bootGuard\(\)\.isLoadError\(error\)\) throw error;\s*\}\)/],
  ]
  const POPOUT_VIEW: Proof = [
    // Started once and read by its own catch, then by the two that ask for it: the start, which
    // joins it into shellReady, and the window's root, which draws it under React.lazy.
    ['web/src/popout/popout-views.ts', /p = LOADERS\[view\]\(\)\.then\(/],
    ['web/src/popout/popout-views.ts', /p\.catch\(\(\) => \{ started\.delete\(view\); \}\);/],
    ['web/src/boot-shell.ts', /const viewIn = view\?\.catch\(/],
    ['web/src/boot-shell.ts', /Promise\.all\(\[shell, viewIn\]\)/],
  ]
  const READERS: Record<string, Array<[specifier: string, fate: Fate, reader: string, proof?: Proof]>> = {
    'web/src/boot.ts': [
      ['./main', 'caught', 'the chain\'s own catch: bootGuard().failed'],
    ],
    'web/src/boot-shell.ts': [
      ['./popout/PopoutShell', 'handed on', 'joined into shellReady', [['web/src/boot-shell.ts', /Promise\.all\(\[shell, viewIn\]\)\.then\(\(\[s\]\) => s\) : shell;/], ...SHELL_READY]],
      ['./App', 'handed on', 'joined into shellReady', SHELL_READY],
      ['./plugins/loader', 'handed on', 'heldForItsReader; read by main.tsx startWebPlugins', PLUGIN_READER],
      ['./styles/global-styles', 'handed on', 'joined into shellReady (the dev server\'s order)', SHELL_READY],
      ['./styles/global-styles', 'handed on', 'joined into shellReady', SHELL_READY],
      ['./plugins/loader', 'handed on', 'heldForItsReader; read by main.tsx startWebPlugins', PLUGIN_READER],
    ],
    'web/src/main.tsx': [
      ['./api/ws', 'caught', 'its own catch: a lost file is the guard\'s, anything else is thrown on'],
    ],
    // The pop-out window's entry: the one view it shows, asked for by the start (boot-shell.ts).
    'web/src/popout/popout-views.ts': ['./PopoutAppView', './PopoutExtPanel', './PopoutExtTasks', './PopoutFileView', './PopoutGlobalNotes', './PopoutNote', './PopoutPhoneApps', './PopoutSession', './PopoutTask']
      .map((specifier): [string, Fate, string, Proof] => [specifier, 'handed on', 'returned to loadPopoutView, which the start joins into shellReady', POPOUT_VIEW]),
  }
  const source = (file: string): string => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')

  /** Every import() call of a source text, in order: its specifier (null when it is not a plain string) and what becomes of its promise. */
  function importsOf(file: string, text: string): Array<{ specifier: string | null; written: string; fate: Fate }> {
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const chainCall = (node: ts.Node): ts.CallExpression | null => {
      const member = node.parent
      return ts.isPropertyAccessExpression(member) && member.expression === node && ts.isCallExpression(member.parent) && member.parent.expression === member ? member.parent : null
    }
    /** The function whose value this expression is: an arrow's own body, or what a `return` gives. */
    const returnedBy = (node: ts.Node): ts.Node | null => {
      if (ts.isArrowFunction(node.parent) && node.parent.body === node) return node.parent
      if (!ts.isReturnStatement(node.parent)) return null
      let fn: ts.Node = node.parent
      while (fn.parent && !ts.isFunctionLike(fn)) fn = fn.parent
      return ts.isFunctionLike(fn) ? fn : null
    }
    const fateOf = (call: ts.Node): Fate => {
      let node = call
      let caught = false
      for (;;) {
        const next = chainCall(node)
        if (next) {
          const name = (next.expression as ts.PropertyAccessExpression).name.text
          if (name === 'catch' || (name === 'then' && next.arguments.length >= 2)) caught = true
          node = next
          continue
        }
        if (ts.isParenthesizedExpression(node.parent) || ts.isAsExpression(node.parent) || ts.isNonNullExpression(node.parent)) { node = node.parent; continue }
        // Returned from a callback of a chain: that chain's promise takes it on, and its later catch reads it.
        const fn = returnedBy(node)
        const of = fn && ts.isCallExpression(fn.parent) && fn.parent.arguments.some((a) => a === fn) && ts.isPropertyAccessExpression(fn.parent.expression) ? fn.parent : null
        if (of && ['then', 'catch', 'finally'].includes((of.expression as ts.PropertyAccessExpression).name.text)) { node = of; continue }
        break
      }
      if (caught) return 'caught'
      return ts.isVoidExpression(node.parent) || ts.isExpressionStatement(node.parent) ? 'dropped' : 'handed on'
    }
    const found: Array<{ specifier: string | null; written: string; fate: Fate }> = []
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const asked = node.arguments[0]
        found.push({ specifier: asked && ts.isStringLiteral(asked) ? asked.text : null, written: node.getText(tree), fate: fateOf(node) })
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
    return found
  }

  it.each(Object.keys(READERS))('%s: its import() calls are the listed ones, in order, each with a plain string and a promise somebody reads', (file) => {
    const found = importsOf(file, source(file))
    expect(found.filter((one) => one.specifier === null).map((one) => one.written), 'an import() whose specifier is not a plain string').toEqual([])
    expect(found.filter((one) => one.fate === 'dropped').map((one) => one.written), 'an import() whose promise nobody reads').toEqual([])
    expect(found.map((one) => [one.specifier, one.fate])).toEqual(READERS[file]!.map(([specifier, fate]) => [specifier, fate]))
  })

  it.each(Object.entries(READERS).flatMap(([file, list]) => list.filter(([, fate]) => fate === 'handed on').map(([specifier, , reader, proof]) => [`${file} ${specifier}`, reader, proof] as const)))('%s is handed on to a reader that is there: %s', (_which, _reader, proof) => {
    expect(proof?.length, 'an import() handed on is listed with where its reader is').toBeGreaterThan(0)
    for (const [file, line] of proof!) expect(source(file), `${file} no longer has ${line}`).toMatch(line)
  })

  it('reads what a text does with its import() calls: a template or a name for a specifier, and a promise dropped, are told from the rest', () => {
    const read = (text: string) => importsOf('sample.ts', text).map((one) => [one.specifier, one.fate])
    expect(read('void import(`./a`).catch(report)')).toEqual([[null, 'caught']])
    expect(read('const name = "./a"; void import(name).catch(report)')).toEqual([[null, 'caught']])
    expect(read('void import("./a").then(use)')).toEqual([['./a', 'dropped']])
    expect(read('import("./a")')).toEqual([['./a', 'dropped']])
    expect(read('void import("./a").then(use, report)')).toEqual([['./a', 'caught']])
    expect(read('void start().then(() => import("./a")).catch(report)')).toEqual([['./a', 'caught']])
    expect(read('void start().then(() => { return import("./a") })')).toEqual([['./a', 'dropped']])
    expect(read('const a = import("./a"); export const load = () => import("./b").then(use); keep(import("./c"))')).toEqual([['./a', 'handed on'], ['./b', 'handed on'], ['./c', 'handed on']])
    expect(read('let a: typeof import("./a") | null = null')).toEqual([])
  })

  it('shellReady and the plugin loader are held for their readers, and each reader leaves a lost file to the guard', () => {
    const shell = source('web/src/boot-shell.ts')
    expect(shell).toContain('return heldForItsReader(Promise.all([app, styles])')
    expect(shell.match(/heldForItsReader\(import\('\.\/plugins\/loader'\)\)/g)).toHaveLength(2)
    const main = source('web/src/main.tsx')
    // The plugin loader's reader, and the sign-out's: a lost file is not thrown on, the rest is.
    expect(main.match(/\.catch\(\(error: unknown\) => \{\s*if \(!bootGuard\(\)\.isLoadError\(error\)\) throw error;\s*\}\)/g)).toHaveLength(2)
    // The sign-in page's reader draws the page for code that threw, and says what threw: held
    // for its readers, shellReady's failure is reported by nobody else.
    expect(main).toMatch(/if \(!bootGuard\(\)\.isLoadError\(error\)\) \{\s*(?:\/\/[^\n]*\n\s*)*console\.error\('\[boot\] the app failed to load', \{ error: String\(\(error as Error\)\?\.stack \?\? error\) \}\);\s*return undefined;\s*\}/)
  })
})

describe('boot guard: a stylesheet that loaded with nothing in it', () => {
  // Chromium fires load, not error, for an answer that is no stylesheet (200 with a page's HTML):
  // Vite took the stylesheet for in, and the console came up without it with nothing said.
  const HREF = 'http://walnut.test/assets/global-styles-abcdefgh.css'
  function hollowLink(p: ReturnType<typeof page>, sheet: FakeEl['sheet'] = { cssRules: { length: 0 } }) {
    const before = new FakeEl('link'); before.rel = 'stylesheet'; before.href = 'http://walnut.test/assets/App-abcdefgh.css'
    const link = new FakeEl('link'); link.rel = 'stylesheet'; link.href = HREF; link.sheet = sheet
    p.doc.head.append(before, link)
    p.loadOf(link)
    return { before, link }
  }

  it.each([['no rule', { cssRules: { length: 0 } }], ['no sheet at all', null]] as const)('with %s: asked again in its place as one that failed, and the start waits for it', async (_what, sheet) => {
    const p = page(new Map())
    const { before, link } = hollowLink(p, sheet)
    let settled = false
    void p.guard.settled().then(() => { settled = true })
    // At once: its request was answered, so there is no connection to give a moment to.
    expect(p.timers.map((t) => t.ms)).toEqual([0])
    p.runTimers()
    await tick()
    expect(p.fetched).toEqual([{ url: HREF, cache: 'reload' }])
    const fresh = p.doc.head.children[1]!
    expect(fresh).not.toBe(link)
    expect(fresh.href).toBe(HREF)
    expect(settled).toBe(false)
    p.loadOf(fresh)
    await tick()
    expect(settled).toBe(true)
    expect(link.removed).toBe(true)
    expect(p.doc.head.children).toEqual([before, fresh])
    // And nothing more is waited for.
    expect(p.pendingTimers().filter((t) => t.ms <= 4_000)).toEqual([])
  })

  it('an address that keeps answering with a page is a lost stylesheet after its tries, with no link added for it', async () => {
    const p = page(new Map())
    let asks = 0
    p.setFetch(((url: string) => { asks++; return Promise.resolve(answer(url, 'text/html; charset=utf-8')) }) as never)
    hollowLink(p)
    const outcome = p.guard.settled().then(() => 'loaded', (e: Error) => e)
    for (let i = 0; i < 3; i++) { p.runTimers(); await tick() }
    const error = await outcome
    expect(String((error as Error).message)).toMatch(/did not load after 4 tries/)
    expect(p.guard.isLoadError(error)).toBe(true)
    expect(p.doc.head.children.some((c) => c.hasAttribute('data-walnut-retry'))).toBe(false)
    // Three asks (the rest of the timers are each ask's own time limit), and no reload by itself:
    // the start's wait takes the failure.
    expect(asks).toBe(3)
    expect(p.timers.map((t) => t.ms).filter((ms) => ms <= 4_000)).toEqual([0, 1_500, 4_000])
    expect(p.reloads()).toBe(0)
  })

  it('a stylesheet that really is empty (no rule, or comments only) costs one ask and ends there: no second ask, no reload, no screen', async () => {
    const p = page(new Map())
    const { link } = hollowLink(p)
    let settled = false
    void p.guard.settled().then(() => { settled = true })
    p.runTimers()
    await tick()
    const fresh = p.doc.head.children.find((c) => c.hasAttribute('data-walnut-retry'))!
    // The server's answer is a stylesheet, and the browser makes the same empty sheet of it.
    fresh.sheet = { cssRules: { length: 0 } }
    p.loadOf(fresh)
    await tick()
    expect(settled).toBe(true)
    expect(link.removed).toBe(true)
    // The retry's own link is not read for rules, and the address is not asked for twice in one
    // page, not even when another link for it loads empty later.
    const later = new FakeEl('link'); later.rel = 'stylesheet'; later.href = HREF; later.sheet = { cssRules: { length: 0 } }
    p.doc.head.append(later)
    p.loadOf(later)
    p.runTimers()
    await tick()
    expect(p.fetched).toEqual([{ url: HREF, cache: 'reload' }])
    expect(p.doc.head.children.filter((c) => c.hasAttribute('data-walnut-retry'))).toEqual([fresh])
    expect(p.pendingTimers().filter((t) => t.ms <= 4_000)).toEqual([])
    // The console comes up as a start that lost nothing: no reload, no screen, no file told gone.
    p.guard.done()
    p.runTimers()
    await tick()
    expect(p.reloads()).toBe(0)
    expect(p.screen()).toBeNull()
    expect(p.dispatched.filter((e) => e.type === 'walnut:file-gone')).toEqual([])
  })

  it('a stylesheet whose rules the page may not read (another origin answered it) is left alone, and the read\'s error goes nowhere', async () => {
    const p = page(new Map())
    // The page's own address, answered from another origin (a redirect away): reading its rules throws.
    let reads = 0
    const redirected = new FakeEl('link'); redirected.rel = 'stylesheet'; redirected.href = HREF
    redirected.sheet = { get cssRules(): { length: number } { reads++; throw Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' }) } }
    // Another origin's own link (a font, a plugin's, an extension's): its sheet is not even looked at.
    let foreignReads = 0
    const foreign = new FakeEl('link'); foreign.rel = 'stylesheet'; foreign.href = 'https://fonts.example/inter.css'
    Object.defineProperty(foreign, 'sheet', { get: () => { foreignReads++; throw Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' }) } })
    p.doc.head.append(redirected, foreign)
    expect(() => { p.loadOf(redirected); p.loadOf(foreign) }).not.toThrow()
    expect(reads).toBe(1)
    expect(foreignReads).toBe(0)
    await expect(p.guard.settled()).resolves.toBeUndefined()
    expect(p.timers).toHaveLength(0)
    expect(p.fetched).toEqual([])
    expect(p.doc.head.children.map((c) => c.href)).toEqual([HREF, 'https://fonts.example/inter.css'])
    p.guard.done()
    expect(p.reloads()).toBe(0)
    expect(p.screen()).toBeNull()
    expect(p.dispatched.filter((e) => e.type === 'walnut:file-gone')).toEqual([])
  })

  it('a link switched off has no sheet by design and is left alone', () => {
    const p = page(new Map())
    const off = new FakeEl('link'); off.rel = 'stylesheet'; off.href = HREF; off.sheet = null; off.disabled = true
    p.doc.head.append(off)
    p.loadOf(off)
    expect(p.timers).toHaveLength(0)
    expect(p.fetched).toEqual([])
  })

  it('one with a rule, one in the body (a model\'s markup) and one of another origin are left alone', () => {
    const p = page(new Map())
    const good = new FakeEl('link'); good.rel = 'stylesheet'; good.href = HREF
    const inBody = new FakeEl('link'); inBody.rel = 'stylesheet'; inBody.href = 'http://walnut.test/assets/x-abcdefgh.css'; inBody.sheet = null
    const foreign = new FakeEl('link'); foreign.rel = 'stylesheet'; foreign.href = 'chrome-extension://abc/inject.css'; foreign.sheet = null
    const preload = new FakeEl('link'); preload.rel = 'modulepreload'; preload.href = 'http://walnut.test/assets/App-abcdefgh.js'; preload.sheet = null
    p.doc.head.append(good, foreign, preload)
    p.doc.body.append(inBody)
    for (const link of [good, inBody, foreign, preload]) p.loadOf(link)
    expect(p.timers).toHaveLength(0)
    expect(p.fetched).toEqual([])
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
