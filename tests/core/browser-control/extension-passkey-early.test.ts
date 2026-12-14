/**
 * The passkey hold before a page's own scripts, in an agent's tab only
 * (packages/browser-extension/src/page-open-early.ts, agent-passkey-page.ts `inPage` with `early`).
 *
 * The watch goes into an agent's page after its load began, so a page that asks for its passkey
 * the instant it loads could ask first (2026-12-14: main was red on it; the flow that matters is
 * the person at their computer, "ready", while the agent loads the page again). The watch leaves
 * the tab a note for the site in the tab's session storage; the early script, which runs in every
 * page of the person's browser before its scripts, reads it.
 * Guards:
 *   - with no note (every page of the person's own) the early script reads the note and does
 *     NOTHING else: no function replaced, nothing added to the page, nothing written. This fails
 *     the moment the early script replaces or adds anything without the note;
 *   - with a fresh note in the top frame the same hold is in before the page's scripts: a request
 *     made at once waits for the relay, is asked again as the relay arrives, and the watch takes
 *     the hold over (not late);
 *   - a note with no watch (the person's own tab from then on, a copy of the tab, a page that wrote
 *     the note itself): the request goes to the browser untouched after a moment, never lost or
 *     doubled, and the note is gone;
 *   - a frame, a page whose storage throws, a stale or unreadable note: nothing;
 *   - Walnut's own passkey wrapper put in after the early hold goes under it (the person has the
 *     tab before Walnut's window asks), as when the watch comes in after it.
 * The browser side is tests/e2e/browser/extension-agent-passkey.spec.ts (the redo that asks in the
 * page's first script, and the person's own tab that reads as the browser's own).
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOLD_MS, WATCH_NOTE, inPage as _inPageForTesting } from '../../../packages/browser-extension/src/agent-passkey-page'

const ROOT = path.resolve(__dirname, '../../..')
const src = (f: string) => fs.readFileSync(path.join(ROOT, 'packages/browser-extension/src', f), 'utf8')
const AGENTS_TAB = Number.MAX_SAFE_INTEGER
const KEY = { publicKey: { challenge: new Uint8Array(8), rpId: 'shop.example.test' } }
const tick = () => new Promise((r) => setTimeout(r, 0))

type Ask = { id: string; op: string }

/** A page before its own scripts ran: the browser's own get and create, the tab's session storage, and what was done to each. */
function page(o: { note?: string | null; frame?: boolean; storage?: 'throws' | 'no-remove'; fails?: boolean } = {}) {
  const native: Array<{ name: string; args: unknown[] }> = []
  const asks: Ask[] = []
  const store = new Map<string, string>()
  if (typeof o.note === 'string') store.set(WATCH_NOTE, o.note)
  const calls: string[] = []
  const sessionStorage = {
    getItem: (k: string) => { calls.push(`get ${k}`); if (o.storage === 'throws') throw new Error('SecurityError'); return store.get(k) ?? null },
    setItem: (k: string, v: string) => { calls.push(`set ${k}`); store.set(k, v) },
    removeItem: (k: string) => { calls.push(`remove ${k}`); if (o.storage === 'no-remove') throw new Error('SecurityError'); store.delete(k) },
  }
  const doc = new EventTarget() as EventTarget & Record<string, unknown>
  Object.assign(doc, { visibilityState: 'visible', hasFocus: () => true, readyState: 'loading', scripts: [] })
  const state = (st: Record<string, unknown>) => doc.dispatchEvent(new CustomEvent('walnut-agent-passkey-state', { detail: JSON.stringify(st) }))
  /** The relay comes into the page (inBridge): it hears from now on, and says it is here. */
  const relay = (answer: 'hold' | 'go') => {
    doc.addEventListener('walnut-agent-passkey', (e) => {
      const ask = JSON.parse(String((e as CustomEvent).detail)) as Ask
      asks.push(ask)
      state(answer === 'go' ? { id: ask.id, go: true } : { id: ask.id, hold: true, ms: HOLD_MS })
    })
    state({ relay: true })
  }
  class Container {
    get(...args: unknown[]) { native.push({ name: 'get', args }); return o.fails ? Promise.reject(new Error('NotAllowedError')) : Promise.resolve('credential') }
    create(...args: unknown[]) { native.push({ name: 'create', args }); return Promise.resolve('created') }
  }
  const credentials = new Container()
  const listened: string[] = []
  const w = new EventTarget() as EventTarget & Record<string | symbol, unknown>
  const add = w.addEventListener.bind(w)
  w.addEventListener = ((type: string, ...rest: [EventListener, boolean?]) => { listened.push(type); add(type, ...rest) }) as typeof w.addEventListener
  const top = new EventTarget()
  // A frame's top is another window; a top frame's is itself.
  Object.defineProperty(w, 'top', { value: o.frame ? top : w })
  Object.defineProperty(w, 'parent', { value: o.frame ? top : w })
  return { w, doc, native, asks, state, relay, credentials, Container, store, calls, listened, sessionStorage }
}
type P = ReturnType<typeof page>

/** Run with the page as the world a page script sees. */
function inWorld<T>(p: P, run: () => T): T {
  const g = globalThis as Record<string, unknown>
  const had = { window: g.window, document: g.document, sessionStorage: Object.getOwnPropertyDescriptor(g, 'sessionStorage'), navigator: Object.getOwnPropertyDescriptor(g, 'navigator') }
  g.window = p.w; g.document = p.doc
  Object.defineProperty(g, 'sessionStorage', { value: p.sessionStorage, configurable: true, writable: true })
  Object.defineProperty(g, 'navigator', { value: { credentials: p.credentials }, configurable: true, writable: true })
  try { return run() } finally {
    g.window = had.window; g.document = had.document
    if (had.sessionStorage) Object.defineProperty(g, 'sessionStorage', had.sessionStorage); else delete g.sessionStorage
    if (had.navigator) Object.defineProperty(g, 'navigator', had.navigator); else delete g.navigator
  }
}
/** The early script itself, as the browser runs it in a page before the page's scripts. */
async function earlyScript(p: P): Promise<void> {
  vi.resetModules()
  const g = globalThis as Record<string, unknown>
  const had = { window: g.window, document: g.document, sessionStorage: Object.getOwnPropertyDescriptor(g, 'sessionStorage'), navigator: Object.getOwnPropertyDescriptor(g, 'navigator') }
  g.window = p.w; g.document = p.doc
  Object.defineProperty(g, 'sessionStorage', { value: p.sessionStorage, configurable: true, writable: true })
  Object.defineProperty(g, 'navigator', { value: { credentials: p.credentials }, configurable: true, writable: true })
  try { await import('../../../packages/browser-extension/src/page-open-early') } finally {
    g.window = had.window; g.document = had.document
    if (had.sessionStorage) Object.defineProperty(g, 'sessionStorage', had.sessionStorage); else delete g.sessionStorage
    if (had.navigator) Object.defineProperty(g, 'navigator', had.navigator); else delete g.navigator
  }
}

/** Everything a page could read of what was done to it. */
function looks(p: P) {
  return {
    get: p.Container.prototype.get, create: p.Container.prototype.create,
    ownOnCredentials: Reflect.ownKeys(p.credentials), ownOnPrototype: Reflect.ownKeys(p.Container.prototype),
    ownOnWindow: Reflect.ownKeys(p.w), ownOnDocument: Reflect.ownKeys(p.doc),
  }
}
const fresh = () => String(Date.now())
const get = (p: P, o: unknown = KEY) => (p.credentials.get as (o: unknown) => Promise<unknown>)(o)

afterEach(() => { vi.useRealTimers() })

describe('the early script in a page of the person\'s own (no note)', () => {
  it('reads the note and does nothing else: no function replaced, nothing added, nothing written', async () => {
    const p = page()
    const before = looks(p)
    await earlyScript(p)
    const after = looks(p)
    // The very same functions, where they were.
    expect(after.get).toBe(before.get)
    expect(after.create).toBe(before.create)
    expect(after).toEqual(before)
    // Its click and submit listeners (page-open-early.ts, as before) and no other.
    expect(p.listened).toEqual(['click', 'auxclick', 'submit'])
    // The tab's storage: one read, no write, no removal.
    expect(p.calls).toEqual([`get ${WATCH_NOTE}`])
    // A passkey request there is the browser's own, with nothing asked of the extension.
    p.relay('hold')
    expect(await get(p)).toBe('credential')
    expect(p.asks).toEqual([])
    expect(p.native).toEqual([{ name: 'get', args: [KEY] }])
  })

  it('the same for every note that is not a fresh one of the watch\'s, for a frame, and for storage that throws', async () => {
    const cases: Array<{ name: string; o: Parameters<typeof page>[0]; calls: string[] }> = [
      { name: 'an empty note', o: { note: '' }, calls: [`get ${WATCH_NOTE}`] },
      { name: 'a note that is no time', o: { note: 'yes' }, calls: [`get ${WATCH_NOTE}`] },
      { name: 'a zero', o: { note: '0' }, calls: [`get ${WATCH_NOTE}`] },
      // A stale note is taken out, and that is all.
      { name: 'a note older than the tab\'s half hour', o: { note: String(Date.now() - 31 * 60_000) }, calls: [`get ${WATCH_NOTE}`, `remove ${WATCH_NOTE}`] },
      // A frame never reads the note at all.
      { name: 'a frame, with a fresh note', o: { note: fresh(), frame: true }, calls: [] },
      { name: 'storage that throws', o: { note: fresh(), storage: 'throws' }, calls: [`get ${WATCH_NOTE}`] },
      { name: 'a note that cannot be taken out', o: { note: fresh(), storage: 'no-remove' }, calls: [`get ${WATCH_NOTE}`, `remove ${WATCH_NOTE}`] },
    ]
    for (const c of cases) {
      const p = page(c.o)
      const before = looks(p)
      await earlyScript(p)
      expect(looks(p), c.name).toEqual(before)
      expect(p.Container.prototype.get, c.name).toBe(before.get)
      expect(p.calls, c.name).toEqual(c.calls)
      p.relay('hold')
      expect(await get(p), c.name).toBe('credential')
      expect(p.asks, c.name).toEqual([])
    }
  })

  it('called before a page\'s scripts with no note, the hold function itself answers false and touches nothing', () => {
    const p = page()
    const before = looks(p)
    expect(inWorld(p, () => _inPageForTesting(0, WATCH_NOTE, true))).toBe(false)
    expect(looks(p)).toEqual(before)
  })
})

describe('the early script in an agent\'s tab (the watch left its note for the site)', () => {
  it('holds a request the page makes in its first script, asks again as the relay arrives, and the watch takes the hold over', async () => {
    const p = page({ note: fresh() })
    await earlyScript(p)
    // The note is taken out as it is read: only the watch writes it again.
    expect(p.calls).toEqual([`get ${WATCH_NOTE}`, `remove ${WATCH_NOTE}`])
    expect(p.store.has(WATCH_NOTE)).toBe(false)
    // The page's first script asks; no relay is in the page yet.
    let done = false
    const wait = get(p).then((v) => { done = true; return v })
    await tick()
    expect(p.native).toEqual([])
    // The watch brings the relay (inBridge), then itself (inPage): the request is asked again and held.
    p.relay('hold')
    expect(p.asks).toEqual([{ id: expect.any(String), op: 'get' }])
    expect(inWorld(p, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toBe(true)
    expect(p.store.has(WATCH_NOTE)).toBe(true)
    await tick()
    expect(done).toBe(false)
    expect(p.native).toEqual([])
    // The person takes the tab: the request goes to the browser, once, as the page made it.
    p.state({ all: true, go: true, taken: true })
    expect(await wait).toBe('credential')
    expect(p.native).toEqual([{ name: 'get', args: [KEY] }])
    expect(p.asks).toHaveLength(1)
  })

  it('reads as the browser\'s own function does, as the watch\'s hold does', async () => {
    const p = page({ note: fresh() })
    const own = Function.prototype.toString.call(p.Container.prototype.get)
    await earlyScript(p)
    expect(p.Container.prototype.get.toString()).toBe(own)
    expect(String(p.Container.prototype.get)).toBe(own)
    expect(Object.prototype.hasOwnProperty.call(p.credentials, 'get')).toBe(false)
  })

  it('a request the early hold took that no relay heard in time went to the browser unheld: the watch says so as it lands', async () => {
    vi.useFakeTimers()
    const p = page({ note: fresh() })
    await earlyScript(p)
    const wait = get(p)
    await vi.advanceTimersByTimeAsync(1600)
    expect(await wait).toBe('credential')
    // The watch lands after that: late, said once.
    expect(inWorld(p, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toEqual({ lateMs: expect.any(Number) })
    expect(inWorld(p, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toBe(true)
  })
})

describe('a note with no watch after it (the person\'s tab from then on, a copy of the tab, a page that wrote the note itself)', () => {
  it('the request goes to the browser untouched after a moment: same options, same answer, asked once, and the note is gone', async () => {
    vi.useFakeTimers()
    const p = page({ note: fresh() })
    await earlyScript(p)
    expect(p.store.has(WATCH_NOTE)).toBe(false)
    const wait = get(p)
    await vi.advanceTimersByTimeAsync(1000)
    expect(p.native).toEqual([])
    await vi.advanceTimersByTimeAsync(600)
    expect(await wait).toBe('credential')
    expect(p.native).toEqual([{ name: 'get', args: [KEY] }])
    // A new passkey the same way.
    const make = { publicKey: { challenge: new Uint8Array(8), rp: { id: 'shop.example.test', name: 'Shop' }, user: {} } }
    const made = (p.credentials.create as (o: unknown) => Promise<unknown>)(make)
    await vi.advanceTimersByTimeAsync(1600)
    expect(await made).toBe('created')
    expect(p.native).toHaveLength(2)
    // Past the early hold's own time the page's requests are not even delayed.
    await vi.advanceTimersByTimeAsync(3000)
    expect(await get(p)).toBe('credential')
    expect(p.native).toHaveLength(3)
  })

  it('the browser\'s refusal reaches the page as it is, and a request the page gave up is not waited for', async () => {
    vi.useFakeTimers()
    const refused = page({ note: fresh(), fails: true })
    await earlyScript(refused)
    const wait = get(refused).then(() => 'answered', (e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(1600)
    expect(await wait).toBe('NotAllowedError')
    expect(refused.native).toHaveLength(1)
    // Given up before it asked: straight to the browser's own, which answers an aborted request itself.
    const p = page({ note: fresh() })
    await earlyScript(p)
    const ac = new AbortController()
    ac.abort()
    const o = { ...KEY, signal: ac.signal }
    await get(p, o)
    expect(p.native).toEqual([{ name: 'get', args: [o] }])
    // Given up while it waited: the browser's own answers at once.
    const ac2 = new AbortController()
    const o2 = { ...KEY, signal: ac2.signal }
    const gave = get(p, o2)
    await vi.advanceTimersByTimeAsync(100)
    ac2.abort()
    await gave
    expect(p.native).toEqual([{ name: 'get', args: [o] }, { name: 'get', args: [o2] }])
  })
})

describe('Walnut\'s own passkey wrapper put in after the early hold', () => {
  it('goes under it: the person has the tab before Walnut\'s passkey is asked, and the request is asked of the extension once', async () => {
    const p = page({ note: fresh() })
    await earlyScript(p)
    // passkey-page.ts: binds what is there, puts its own on navigator.credentials, then calls the hold back on top.
    const seen: string[] = []
    const under = (p.credentials.get as (o: unknown) => Promise<unknown>).bind(p.credentials)
    Object.defineProperty(p.credentials, 'get', { value: (o: unknown) => { seen.push('walnut passkeys'); return under(o) }, configurable: true, writable: true })
    const top = p.w[Symbol.for('walnut.passkey-top')]
    expect(typeof top).toBe('function')
    inWorld(p, () => (top as () => void)())
    p.relay('hold')
    const wait = get(p)
    await tick()
    // Held before Walnut's own wrapper saw it.
    expect(seen).toEqual([])
    expect(p.asks).toHaveLength(1)
    p.state({ all: true, go: true, taken: true })
    expect(await wait).toBe('credential')
    expect(seen).toEqual(['walnut passkeys'])
    // The hold underneath stood aside: one ask, one request to the browser.
    expect(p.asks).toHaveLength(1)
    expect(p.native).toEqual([{ name: 'get', args: [KEY] }])
    const walnuts = src('passkey-page.ts')
    expect(walnuts.indexOf('Symbol.for(\'walnut.passkey-top\')')).toBeGreaterThan(walnuts.indexOf('Object.defineProperty(cc, \'get\''))
  })
})

describe('the tab\'s note', () => {
  it('is written by the watch in the top frame only, and taken out when the tab is let go or taken', () => {
    const top = page()
    Object.assign(top.doc, { readyState: 'loading', scripts: [] })
    inWorld(top, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))
    expect(Number(top.store.get(WATCH_NOTE))).toBeGreaterThan(0)
    // Let go, or the person took it: the watch's time is 0 and the note is gone.
    inWorld(top, () => _inPageForTesting(0, WATCH_NOTE))
    expect(top.store.has(WATCH_NOTE)).toBe(false)
    const frame = page({ frame: true })
    inWorld(frame, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))
    expect(frame.calls).toEqual([])
    // A page with no storage of its own is watched all the same.
    const none = page({ storage: 'throws' })
    expect(inWorld(none, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toBe(true)
  })

  it('goes into every watched page by the watch, and out with the watch (agent-passkey.ts); the early script is Chrome\'s only', () => {
    const bg = src('agent-passkey.ts')
    expect(bg).toMatch(/func: inPage, args: \[AGENTS_TAB, WATCH_NOTE\]/)
    const off = /export async function passkeysOff\([\s\S]*?\n}\n/.exec(bg)?.[0] ?? ''
    expect(off).toMatch(/args: \[0, WATCH_NOTE\]/)
    expect(off).toMatch(/if \(window\.top === window\) sessionStorage\.removeItem\(note\)/)
    expect(src('page-open-early.ts')).toMatch(/try \{ inPage\(0, WATCH_NOTE, true\) \} catch/)
    const build = fs.readFileSync(path.join(ROOT, 'scripts/build-extension.mjs'), 'utf8')
    expect(build).toMatch(/\.\.\.\(browser === 'chrome' \? \[\{ matches: SITES, js: \['page-open-early\.js'\]/)
  })
})
