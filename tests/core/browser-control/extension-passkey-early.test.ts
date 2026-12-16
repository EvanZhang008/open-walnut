/**
 * The passkey hold before a page's own scripts, in an agent's tab only
 * (packages/browser-extension/src/page-open-early.ts, agent-passkey-page.ts `inPage` with `early`).
 *
 * The watch goes into an agent's page after its load began, so a page that asks for its passkey
 * the instant it loads could ask first (2026-12-14: main was red on it; the flow that matters is
 * the person at their computer, "ready", while the agent loads the page again). The watch leaves
 * the tab a note for the origin in the tab's session storage; the early script, which runs in
 * every page of the person's browser before its scripts, reads it.
 * Guards:
 *   - with no note (every page of the person's own) the early script reads the note and does
 *     NOTHING else: no function replaced, nothing added to the page (no key on the window, the
 *     document, navigator or the global object, no listener on the document), nothing written.
 *     This fails the moment the early script replaces or adds anything without the note;
 *   - with a fresh note in the top frame the same hold is in before the page's scripts: a request
 *     made at once waits for the relay, is asked again as the relay arrives, and the watch takes
 *     the hold over (not late);
 *   - a note is followed for two minutes, and one with a time to come or no time at all is taken
 *     out and not followed;
 *   - a note with no watch (the person's own tab from then on, a copy of the tab, a page that wrote
 *     the note itself): the request goes to the browser untouched after a moment, never lost or
 *     doubled, and the note is gone;
 *   - a request that went to the browser unheld while the hold was in (no relay in time, or the
 *     early hold's own time over before the watch came) is said by the watch as it lands, with
 *     when the page made it;
 *   - a frame, a page whose storage throws: nothing;
 *   - a function another script put on navigator.credentials after the hold goes under it as the
 *     watch lands; Walnut's own passkey wrapper goes under it as it goes in;
 *   - the note is written only where an early script reads it, and goes when the tab is let go.
 * The browser side is tests/e2e/browser/extension-agent-passkey.spec.ts (the redo that asks in the
 * page's first script, and the person's own tab that reads as the browser's own).
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOLD_MS, WATCH_NOTE, inPage as _inPageForTesting, offInPage as _offInPageForTesting } from '../../../packages/browser-extension/src/agent-passkey-page'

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
  /** Every listener put on the document through the page's own way. */
  const docListened: string[] = []
  const addToDoc = doc.addEventListener.bind(doc)
  doc.addEventListener = ((type: string, ...rest: [EventListener, boolean?]) => { docListened.push(type); addToDoc(type, ...rest) }) as typeof doc.addEventListener
  const state = (st: Record<string, unknown>) => doc.dispatchEvent(new CustomEvent('walnut-agent-passkey-state', { detail: JSON.stringify(st) }))
  /** The relay comes into the page (inBridge): it hears from now on, and says it is here. */
  const relay = (answer: 'hold' | 'go') => {
    addToDoc('walnut-agent-passkey', (e) => {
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
  const nav = { credentials }
  /** What the early script added to the global object itself (a plain global), read by `earlyScript`. */
  const globalsAdded: Array<string | symbol> = []
  const listened: string[] = []
  const w = new EventTarget() as EventTarget & Record<string | symbol, unknown>
  const add = w.addEventListener.bind(w)
  w.addEventListener = ((type: string, ...rest: [EventListener, boolean?]) => { listened.push(type); add(type, ...rest) }) as typeof w.addEventListener
  const top = new EventTarget()
  // A frame's top is another window; a top frame's is itself.
  Object.defineProperty(w, 'top', { value: o.frame ? top : w })
  Object.defineProperty(w, 'parent', { value: o.frame ? top : w })
  return { w, doc, nav, native, asks, state, relay, credentials, Container, store, calls, listened, docListened, globalsAdded, sessionStorage }
}
type P = ReturnType<typeof page>

/** Run with the page as the world a page script sees. */
function inWorld<T>(p: P, run: () => T): T {
  const g = globalThis as Record<string, unknown>
  const had = { window: g.window, document: g.document, sessionStorage: Object.getOwnPropertyDescriptor(g, 'sessionStorage'), navigator: Object.getOwnPropertyDescriptor(g, 'navigator') }
  g.window = p.w; g.document = p.doc
  Object.defineProperty(g, 'sessionStorage', { value: p.sessionStorage, configurable: true, writable: true })
  Object.defineProperty(g, 'navigator', { value: p.nav, configurable: true, writable: true })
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
  Object.defineProperty(g, 'navigator', { value: p.nav, configurable: true, writable: true })
  const globals = new Set(Reflect.ownKeys(g))
  try {
    await import('../../../packages/browser-extension/src/page-open-early')
    p.globalsAdded.push(...Reflect.ownKeys(g).filter((k) => !globals.has(k)))
  } finally {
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
    ownOnWindow: Reflect.ownKeys(p.w), ownOnDocument: Reflect.ownKeys(p.doc), ownOnNavigator: Reflect.ownKeys(p.nav),
    credentials: p.nav.credentials, listenersOnDocument: [...p.docListened], globalsAdded: [...p.globalsAdded],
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
    // Its click and submit listeners on the window (page-open-early.ts, as before) and no other;
    // none on the document, and no plain global.
    expect(p.listened).toEqual(['click', 'auxclick', 'submit'])
    expect(after.listenersOnDocument).toEqual([])
    expect(after.globalsAdded).toEqual([])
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
      // A note that is not the watch's fresh one is taken out, and that is all.
      { name: 'an empty note', o: { note: '' }, calls: [`get ${WATCH_NOTE}`, `remove ${WATCH_NOTE}`] },
      { name: 'a note that is no time', o: { note: 'yes' }, calls: [`get ${WATCH_NOTE}`, `remove ${WATCH_NOTE}`] },
      { name: 'a zero', o: { note: '0' }, calls: [`get ${WATCH_NOTE}`, `remove ${WATCH_NOTE}`] },
      { name: 'a time to come', o: { note: String(Date.now() + 60_000) }, calls: [`get ${WATCH_NOTE}`, `remove ${WATCH_NOTE}`] },
      { name: 'a time far ahead', o: { note: '9'.repeat(15) }, calls: [`get ${WATCH_NOTE}`, `remove ${WATCH_NOTE}`] },
      { name: 'a note older than two minutes', o: { note: String(Date.now() - 3 * 60_000) }, calls: [`get ${WATCH_NOTE}`, `remove ${WATCH_NOTE}`] },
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
      expect(p.store.has(WATCH_NOTE), c.name).toBe(c.o?.storage !== undefined || c.o?.frame === true)
      p.relay('hold')
      expect(await get(p), c.name).toBe('credential')
      expect(p.asks, c.name).toEqual([])
    }
  })

  it('a note is followed for two minutes from when the watch wrote it, and not a millisecond longer', async () => {
    // The clock is set by hand.
    const at = 1_800_000_000_000
    const clock = vi.spyOn(Date, 'now')
    try {
      const held = async (age: number) => {
        clock.mockReturnValue(at + age)
        const p = page({ note: String(at) })
        const before = p.Container.prototype.get
        await earlyScript(p)
        // Taken out either way.
        expect(p.store.has(WATCH_NOTE), String(age)).toBe(false)
        return p.Container.prototype.get !== before
      }
      expect(await held(0)).toBe(true)
      expect(await held(2 * 60_000 - 1)).toBe(true)
      expect(await held(2 * 60_000)).toBe(false)
      expect(await held(30 * 60_000)).toBe(false)
      // Written a millisecond after now (a clock that went back): not followed.
      expect(await held(-1)).toBe(false)
    } finally { clock.mockRestore() }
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

  it('a request the early hold took that no relay heard in time went to the browser unheld: the watch says so as it lands, with when the page made it', async () => {
    vi.useFakeTimers()
    // The page's clock is set by hand: its first bytes came at 1000.
    const now = vi.spyOn(performance, 'now').mockReturnValue(1400)
    const entries = vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ responseStart: 1000 }] as unknown as PerformanceEntryList)
    try {
      const p = page({ note: fresh() })
      await earlyScript(p)
      const wait = get(p)
      await vi.advanceTimersByTimeAsync(1600)
      expect(await wait).toBe('credential')
      // The watch lands seconds after that: said once, as unheld, with when the request was made
      // (400 ms after the first bytes), not with when the watch came.
      now.mockReturnValue(9000)
      expect(inWorld(p, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toEqual({ lateMs: 400, unheld: true })
      expect(inWorld(p, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toBe(true)
    } finally { now.mockRestore(); entries.mockRestore() }
  })

  it('a request made after the early hold\'s own time and before the watch came went to the browser unheld: the watch says so too', async () => {
    vi.useFakeTimers()
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    const entries = vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ responseStart: 1000 }] as unknown as PerformanceEntryList)
    try {
      const p = page({ note: fresh() })
      await earlyScript(p)
      // Past the early hold's 3 s, with no watch yet (a busy machine): the page asks.
      await vi.advanceTimersByTimeAsync(3100)
      now.mockReturnValue(4100)
      p.relay('hold')
      expect(await get(p)).toBe('credential')
      expect(p.asks).toEqual([])
      expect(p.native).toHaveLength(1)
      // A kind that is never held is no miss.
      now.mockReturnValue(4500)
      await get(p, { password: true })
      // The watch lands: the miss is on record, with when the page asked.
      now.mockReturnValue(6000)
      expect(inWorld(p, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toEqual({ lateMs: 3100, unheld: true })
      expect(inWorld(p, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toBe(true)
      // Held from here.
      void get(p)
      await vi.advanceTimersByTimeAsync(0)
      expect(p.asks).toHaveLength(1)
      expect(p.native).toHaveLength(2)
    } finally { now.mockRestore(); entries.mockRestore() }
  })

  it('no miss is said for a page with no request, for one the person took before the watch came, or for the watch\'s own tab given up', async () => {
    vi.useFakeTimers()
    // No request at all past the early hold's time.
    const quiet = page({ note: fresh() })
    await earlyScript(quiet)
    await vi.advanceTimersByTimeAsync(3100)
    expect(inWorld(quiet, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toBe(true)
    // The person took the tab while the early hold stood by itself: a request then is their own.
    const taken = page({ note: fresh() })
    await earlyScript(taken)
    inWorld(taken, () => _offInPageForTesting(WATCH_NOTE))
    expect(await get(taken)).toBe('credential')
    expect(inWorld(taken, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toBe(true)
    // A watched tab let go (never an early hold): a request then is the browser's own, and no miss.
    const let_go = page()
    inWorld(let_go, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))
    inWorld(let_go, () => _offInPageForTesting(WATCH_NOTE))
    expect(await get(let_go)).toBe('credential')
    expect(inWorld(let_go, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toBe(true)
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

describe('a function another script put on navigator.credentials after the hold', () => {
  /** Another extension's passkeys, or a site's own stand-in: binds what is there and puts its own on navigator.credentials. */
  const override = (p: P, seen: string[]) => {
    const under = (p.credentials.get as (o: unknown) => Promise<unknown>).bind(p.credentials)
    Object.defineProperty(p.credentials, 'get', { value: (o: unknown) => { seen.push('the other script'); return under(o) }, configurable: true, writable: true })
  }

  it('goes under the hold as the watch takes the early hold over: held before the other script sees it, asked once', async () => {
    const p = page({ note: fresh() })
    await earlyScript(p)
    const seen: string[] = []
    override(p, seen)
    p.relay('hold')
    expect(inWorld(p, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toBe(true)
    const wait = get(p)
    await tick()
    expect(seen).toEqual([])
    expect(p.asks).toHaveLength(1)
    p.state({ all: true, go: true, taken: true })
    expect(await wait).toBe('credential')
    expect(seen).toEqual(['the other script'])
    // The hold underneath stood aside: one ask, one request to the browser.
    expect(p.asks).toHaveLength(1)
    expect(p.native).toEqual([{ name: 'get', args: [KEY] }])
    // It still reads as the function that was there (the other script's own words).
    expect(String(p.credentials.get)).toContain('the other script')
  })

  it('and as the watch comes again before a step, in a page it was in already', async () => {
    const p = page()
    p.relay('hold')
    inWorld(p, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))
    const seen: string[] = []
    override(p, seen)
    // Until the next step the other script is asked first.
    await get(p, { password: true })
    expect(seen).toEqual(['the other script'])
    inWorld(p, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))
    const top = p.credentials.get
    const wait = get(p)
    await tick()
    expect(seen).toHaveLength(1)
    expect(p.asks).toHaveLength(1)
    p.state({ all: true, go: true, taken: true })
    expect(await wait).toBe('credential')
    expect(seen).toHaveLength(2)
    expect(p.asks).toHaveLength(1)
    // On top already: the next watch wraps nothing again.
    inWorld(p, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))
    expect(p.credentials.get).toBe(top)
    // A tab let go is never wrapped again.
    inWorld(p, () => _offInPageForTesting(WATCH_NOTE))
    override(p, seen)
    const theirs = p.credentials.get
    inWorld(p, () => _inPageForTesting(0, WATCH_NOTE))
    expect(p.credentials.get).toBe(theirs)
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
  it('is written by the watch in the top frame only, while the tab is the agent\'s', () => {
    const top = page()
    inWorld(top, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))
    expect(Number(top.store.get(WATCH_NOTE))).toBeGreaterThan(0)
    const frame = page({ frame: true })
    inWorld(frame, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))
    expect(frame.calls).toEqual([])
    // A page with no storage of its own is watched all the same.
    const none = page({ storage: 'throws' })
    expect(inWorld(none, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))).toBe(true)
    // No note asked for (a build with no early script): the watch goes in and the storage is never touched.
    const bare = page()
    expect(inWorld(bare, () => _inPageForTesting(AGENTS_TAB))).toBe(true)
    expect(bare.calls).toEqual([])
    // A watch whose time is over writes none.
    const over = page()
    inWorld(over, () => _inPageForTesting(0, WATCH_NOTE))
    expect(over.calls).toEqual([])
  })

  it('goes when the tab is let go or taken, and the hold stands aside (what passkeysOff puts into the page)', async () => {
    const p = page()
    p.relay('hold')
    inWorld(p, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))
    expect(p.store.has(WATCH_NOTE)).toBe(true)
    inWorld(p, () => _offInPageForTesting(WATCH_NOTE))
    expect(p.store.has(WATCH_NOTE)).toBe(false)
    expect(await get(p)).toBe('credential')
    expect(p.asks).toEqual([])
    // A frame's storage is left as it is; its hold stands aside all the same.
    const frame = page({ frame: true, note: fresh() })
    frame.relay('hold')
    inWorld(frame, () => _inPageForTesting(AGENTS_TAB, WATCH_NOTE))
    inWorld(frame, () => _offInPageForTesting(WATCH_NOTE))
    expect(frame.calls).toEqual([])
    expect(await get(frame)).toBe('credential')
    expect(frame.asks).toEqual([])
    // A page without the watch is left alone: nothing is put into it (the note, if one is there, goes).
    const own = page({ note: fresh() })
    const before = looks(own)
    inWorld(own, () => _offInPageForTesting(WATCH_NOTE))
    expect(looks(own)).toEqual(before)
    expect(own.calls).toEqual([`remove ${WATCH_NOTE}`])
    // No note to take out where none is written, and storage that throws is never the page's trouble.
    const bare = page()
    inWorld(bare, () => _offInPageForTesting())
    expect(bare.calls).toEqual([])
    const none = page({ storage: 'no-remove' })
    expect(() => inWorld(none, () => _offInPageForTesting(WATCH_NOTE))).not.toThrow()
  })

  /** agent-passkey.ts in a browser: what it puts into the tab's page runs in `p`. */
  async function background(p: P, firefox: boolean) {
    vi.resetModules()
    vi.doMock('../../../packages/browser-extension/src/walnut-api', () => ({ call: () => Promise.resolve({}) }))
    vi.doMock('../../../packages/browser-extension/src/agent-api', () => ({
      more: { scripting: { executeScript: (o: { world?: string; func: (...a: unknown[]) => unknown; args?: unknown[] }) => Promise.resolve([{ frameId: 0, result: o.world === 'MAIN' ? inWorld(p, () => o.func(...(o.args ?? []))) : true }]) } },
    }))
    vi.doMock('../../../packages/browser-extension/src/ext', () => ({ isFirefox: firefox, isSafari: false, isChrome: !firefox, browserName: firefox ? 'firefox' : 'chrome', ext: { tabs: { get: () => Promise.resolve({ url: 'https://shop.example.test/' }), sendMessage: () => Promise.resolve() } } }))
    try { return await import('../../../packages/browser-extension/src/agent-passkey') } finally {
      for (const m of ['walnut-api', 'agent-api', 'ext']) vi.doUnmock(`../../../packages/browser-extension/src/${m}`)
    }
  }

  it('the watch leaves it and passkeysOff takes it out, in the browser whose early script reads it', async () => {
    const p = page()
    p.relay('hold')
    const bg = await background(p, false)
    expect(await bg.watchPasskeys(7)).toBe(true)
    expect(Number(p.store.get(WATCH_NOTE))).toBeGreaterThan(0)
    void get(p)
    await tick()
    expect(p.asks).toHaveLength(1)
    await bg.passkeysOff(7)
    expect(p.store.has(WATCH_NOTE)).toBe(false)
    // The page's requests are the browser's own again.
    expect(await get(p)).toBe('credential')
    expect(p.asks).toHaveLength(1)
  })

  it('no note is written where no early script reads it (the Firefox build): the watch holds all the same', async () => {
    const p = page()
    p.relay('hold')
    const bg = await background(p, true)
    expect(await bg.watchPasskeys(7)).toBe(true)
    void get(p)
    await tick()
    expect(p.asks).toHaveLength(1)
    await bg.passkeysOff(7)
    expect(await get(p)).toBe('credential')
    expect(p.asks).toHaveLength(1)
    // The tab's storage was never read, written or cleared.
    expect(p.calls).toEqual([])
  })

  it('names nothing of who wrote it, and the early script that reads it is the Chrome build\'s only', () => {
    expect(WATCH_NOTE).not.toMatch(/walnut|agent/i)
    expect(src('page-open-early.ts')).toMatch(/try \{ inPage\(0, WATCH_NOTE, true\) \} catch/)
    const build = fs.readFileSync(path.join(ROOT, 'scripts/build-extension.mjs'), 'utf8')
    expect(build).toMatch(/\.\.\.\(browser === 'chrome' \? \[\{ matches: SITES, js: \['page-open-early\.js'\]/)
  })
})
