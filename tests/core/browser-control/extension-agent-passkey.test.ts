/**
 * A passkey request in a tab an agent holds waits for the person (packages/browser-extension/src/
 * agent-passkey-page.ts, agent-takeover.ts pagePasskey, agent-passkey.ts). On 2026-12-03 a task
 * told the person to press Touch ID while the page sat in the agent's window behind theirs, and
 * no Touch ID prompt showed in front of them. The browser puts a passkey prompt on the tab that
 * asked; in a tab behind the person's window nothing shows in front of them.
 * Guards:
 *   - the page's passkey request asks the extension first, is held when told so, and goes to the
 *     browser the moment the person takes the tab (or when the hold runs out, or no relay hears);
 *   - what needs no person (the passive offer on page load, a silent ask, a saved password) and a
 *     tab that is no agent's go to the browser untouched;
 *   - every kind of credential request the browser's own types name is decided (handed or left,
 *     with why): a new kind fails here until it is;
 *   - the watch is in every tab an agent holds, before each step and as each page loads; a
 *     take-over lets the held requests go; a release turns the watch off.
 * The browser side (a real page, a real request, the person's Take over) is the Chromium spec
 * tests/e2e/browser/extension-agent-passkey.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CREDENTIAL_KINDS, HOLD_MS, inBridge as _inBridgeForTesting, inPage as _inPageForTesting } from '../../../packages/browser-extension/src/agent-passkey-page'

const ROOT = path.resolve(__dirname, '../../..')
const DIR = path.join(ROOT, 'packages/browser-extension/src')
const src = (f: string) => fs.readFileSync(path.join(DIR, f), 'utf8')

type Ask = { id: string; op: string }

/** A page's world: navigator.credentials with the browser's own get and create, and the asks it sends out. */
function fakePage(o: { relay?: 'go' | 'hold' | 'none'; focused?: boolean } = {}) {
  const native: Array<{ name: string; args: unknown[] }> = []
  const asks: Ask[] = []
  const doc = new EventTarget() as EventTarget & { visibilityState: string; hasFocus: () => boolean }
  doc.visibilityState = 'visible'
  doc.hasFocus = () => o.focused !== false
  const state = (st: Record<string, unknown>) => doc.dispatchEvent(new CustomEvent('walnut-agent-passkey-state', { detail: JSON.stringify(st) }))
  // The extension's relay (inBridge) answers each ask as the background told it.
  doc.addEventListener('walnut-agent-passkey', (e) => {
    const ask = JSON.parse(String((e as CustomEvent).detail)) as Ask
    asks.push(ask)
    if (o.relay === 'go') state({ id: ask.id, go: true })
    if (o.relay === 'hold') state({ id: ask.id, hold: true, ms: HOLD_MS })
  })
  class Container {
    get(...args: unknown[]) { native.push({ name: 'get', args }); return Promise.resolve('credential') }
    create(...args: unknown[]) { native.push({ name: 'create', args }); return Promise.resolve('created') }
  }
  const credentials = new Container()
  const w = new EventTarget() as EventTarget & Record<string | symbol, unknown>
  return { w, doc, native, asks, state, credentials, Container }
}

function inPage<T>(p: ReturnType<typeof fakePage>, run: () => T): T {
  const g = globalThis as Record<string, unknown>
  const had = { window: g.window, document: g.document, navigator: Object.getOwnPropertyDescriptor(g, 'navigator') }
  g.window = p.w; g.document = p.doc
  Object.defineProperty(g, 'navigator', { value: { credentials: p.credentials }, configurable: true, writable: true })
  try { return run() } finally {
    g.window = had.window; g.document = had.document
    if (had.navigator) Object.defineProperty(g, 'navigator', had.navigator); else delete g.navigator
  }
}

const KEY = { publicKey: { challenge: new Uint8Array(8), rpId: 'shop.example.test' } }
const tick = () => new Promise((r) => setTimeout(r, 0))

afterEach(() => { vi.useRealTimers() })

describe('a passkey request in an agent\'s tab', () => {
  it('asks the extension first and goes to the browser at once when told the person sees the tab', async () => {
    const p = fakePage({ relay: 'go' })
    inPage(p, () => expect(_inPageForTesting(Date.now() + 60_000)).toBe(true))
    const got = await (p.credentials.get as (o: unknown) => Promise<unknown>)(KEY)
    expect(got).toBe('credential')
    // The ask says only that the page asks: no name of the page's goes to the person (the site is the tab's own address).
    expect(p.asks).toEqual([{ id: expect.any(String), op: 'get' }])
    expect(p.native).toEqual([{ name: 'get', args: [KEY] }])
  })

  it('is held when told so, with nothing sent to the browser, and goes the moment the person takes the tab', async () => {
    const p = fakePage({ relay: 'hold' })
    inPage(p, () => _inPageForTesting(Date.now() + 60_000))
    let done = false
    const wait = (p.credentials.get as (o: unknown) => Promise<unknown>)(KEY).then((v) => { done = true; return v })
    await tick()
    expect(p.asks).toHaveLength(1)
    expect(p.native).toEqual([])
    expect(done).toBe(false)
    // The take-over (agent-takeover.ts): every held request of the page goes.
    p.state({ all: true, go: true, taken: true })
    expect(await wait).toBe('credential')
    expect(p.native).toEqual([{ name: 'get', args: [KEY] }])
  })

  it('a new passkey (create) is held the same way', async () => {
    const p = fakePage({ relay: 'hold' })
    inPage(p, () => _inPageForTesting(Date.now() + 60_000))
    const make = { publicKey: { challenge: new Uint8Array(8), rp: { id: 'shop.example.test', name: 'Shop' }, user: {} } }
    const wait = (p.credentials.create as (o: unknown) => Promise<unknown>)(make)
    await tick()
    expect(p.asks).toEqual([{ id: expect.any(String), op: 'create' }])
    expect(p.native).toEqual([])
    p.state({ id: p.asks[0].id, go: true })
    expect(await wait).toBe('created')
  })

  it('the hold runs out: the browser answers as it would have, never a request lost', async () => {
    vi.useFakeTimers()
    const p = fakePage({ relay: 'hold' })
    inPage(p, () => _inPageForTesting(Date.now() + 10 * HOLD_MS))
    const wait = (p.credentials.get as (o: unknown) => Promise<unknown>)(KEY)
    await vi.advanceTimersByTimeAsync(HOLD_MS - 1000)
    expect(p.native).toEqual([])
    await vi.advanceTimersByTimeAsync(2000)
    expect(await wait).toBe('credential')
    expect(p.native).toHaveLength(1)
  })

  it('no relay hears (the extension reloaded): the browser is asked after a moment', async () => {
    vi.useFakeTimers()
    const p = fakePage({ relay: 'none' })
    inPage(p, () => _inPageForTesting(Date.now() + 60_000))
    const wait = (p.credentials.get as (o: unknown) => Promise<unknown>)(KEY)
    await vi.advanceTimersByTimeAsync(1000)
    expect(p.native).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(await wait).toBe('credential')
  })

  it('the page gives up (its AbortSignal): the browser\'s own function answers, with the page\'s options', async () => {
    const p = fakePage({ relay: 'hold' })
    inPage(p, () => _inPageForTesting(Date.now() + 60_000))
    const ac = new AbortController()
    const o = { ...KEY, signal: ac.signal }
    const wait = (p.credentials.get as (o: unknown) => Promise<unknown>)(o)
    await tick()
    ac.abort()
    await wait
    expect(p.native).toEqual([{ name: 'get', args: [o] }])
  })

  it('what needs no person goes to the browser untouched, with no ask', async () => {
    const p = fakePage({ relay: 'hold' })
    inPage(p, () => _inPageForTesting(Date.now() + 60_000))
    const get = p.credentials.get as (o?: unknown) => Promise<unknown>
    const passive = [
      { ...KEY, mediation: 'conditional' },
      { ...KEY, mediation: 'silent' },
      { password: true },
      { identity: { providers: [] } },
      { otp: { transport: ['sms'] } },
      { digital: { requests: [] } },
      undefined,
    ]
    for (const o of passive) await get(o)
    expect(p.asks).toEqual([])
    expect(p.native).toHaveLength(passive.length)
  })

  it('a tab the agent let go, or the person took, is the browser\'s own again', async () => {
    const p = fakePage({ relay: 'hold' })
    inPage(p, () => _inPageForTesting(Date.now() + 60_000))
    // The release, or the take-over, sets the watch's time to 0 (agent-passkey.ts passkeysOff; what it puts
    // into the page is tested in extension-passkey-early.test.ts).
    inPage(p, () => _inPageForTesting(0))
    await (p.credentials.get as (o: unknown) => Promise<unknown>)(KEY)
    expect(p.asks).toEqual([])
    expect(p.native).toHaveLength(1)
  })

  it('wraps once, where the page finds the functions, and they still read as the browser\'s own', () => {
    const p = fakePage()
    const before = p.Container.prototype.get
    inPage(p, () => { _inPageForTesting(Date.now() + 60_000); _inPageForTesting(Date.now() + 60_000) })
    expect(Object.prototype.hasOwnProperty.call(p.credentials, 'get')).toBe(false)
    expect(p.Container.prototype.get).not.toBe(before)
    // Printed as a page (or its bot check) prints a function, it reads as the browser's own did, name and all.
    const own = Function.prototype.toString.call(before)
    expect(String(p.Container.prototype.get)).toBe(own)
    expect(p.Container.prototype.get.toString()).toBe(own)
    expect(`${p.Container.prototype.get}`).toBe(own)
    // Another function printed through it prints as itself, not as the passkey function.
    const other = function elsewhere() { return 1 }
    expect(p.Container.prototype.get.toString.call(other)).toBe(Function.prototype.toString.call(other))
    // And no source of Walnut's is there to read, however it is printed (a Proxy prints as native code).
    expect(Function.prototype.toString.call(p.Container.prototype.get)).toMatch(/\[native code\]/)
    expect(Function.prototype.toString.call(p.Container.prototype.get)).not.toMatch(/walnut|Reflect|ask\(/)
    expect(p.Container.prototype.get.name).toBe('get')
    expect(p.Container.prototype.get.length).toBe(before.length)
  })
})

describe('the relay', () => {
  it('tells the page it was heard, then what the background answered; the take-over lets every request go', async () => {
    const doc = new EventTarget()
    const told: Array<Record<string, unknown>> = []
    doc.addEventListener('walnut-agent-passkey-state', (e) => told.push(JSON.parse(String((e as CustomEvent).detail))))
    const sent: unknown[] = []
    let answer: Record<string, unknown> = { ok: true, hold: true, ms: 1234 }
    const listeners: Array<(m: unknown) => void> = []
    const g = globalThis as Record<string, unknown>
    const had = { document: g.document, chrome: g.chrome }
    g.document = doc
    g.chrome = { runtime: { sendMessage: (m: unknown) => { sent.push(m); return Promise.resolve(answer) }, onMessage: { addListener: (f: (m: unknown) => void) => listeners.push(f) } } }
    try {
      delete g.__walnutAgentPasskey
      expect(_inBridgeForTesting()).toBe(true)
      doc.dispatchEvent(new CustomEvent('walnut-agent-passkey', { detail: JSON.stringify({ id: 'a1', op: 'get', rpId: 'accounts.example.test', site: 'accounts.example.test' }) }))
      await tick()
      // A page can fire the ask itself, with any name in it: none is passed on.
      expect(sent).toEqual([{ type: 'agent-passkey', id: 'a1', op: 'get' }])
      // As it goes in it says it is here: a request the early hold took before it is asked again (extension-passkey-early.test.ts).
      expect(told).toEqual([{ relay: true }, { id: 'a1', hold: true, ms: 10_000 }, { id: 'a1', hold: true, ms: 1234 }])
      answer = { ok: true }
      doc.dispatchEvent(new CustomEvent('walnut-agent-passkey', { detail: JSON.stringify({ id: 'a2', op: 'create' }) }))
      await tick()
      expect(told.at(-1)).toEqual({ id: 'a2', go: true })
      // Not a passkey request: not sent on.
      doc.dispatchEvent(new CustomEvent('walnut-agent-passkey', { detail: JSON.stringify({ id: 'a3', op: 'steal' }) }))
      expect(sent).toHaveLength(2)
      for (const f of listeners) f({ type: 'agent-passkey-go' })
      expect(told.at(-1)).toEqual({ all: true, go: true, taken: true })
    } finally {
      g.document = had.document; g.chrome = had.chrome
      delete g.__walnutAgentPasskey
    }
  })
})

describe('every kind of credential request is decided', () => {
  /** The members the browser's own types give a request's options (the TypeScript DOM library the repo builds with). */
  function domMembers(iface: string): string[] {
    const lib = fs.readFileSync(path.join(ROOT, 'node_modules/typescript/lib/lib.dom.d.ts'), 'utf8')
    const body = new RegExp(`interface ${iface} \\{([^}]*)\\}`).exec(lib)?.[1] ?? ''
    return [...body.matchAll(/^\s*(\w+)\??:/gm)].map((m) => m[1])
  }

  it('each option the browser\'s types name is handed to the person or left, with why', () => {
    const named = [...new Set([...domMembers('CredentialRequestOptions'), ...domMembers('CredentialCreationOptions')])]
    expect(named).toEqual(expect.arrayContaining(['publicKey', 'mediation', 'signal']))
    const undecided = named.filter((k) => !(k in CREDENTIAL_KINDS))
    expect(undecided, `decide these in CREDENTIAL_KINDS (agent-passkey-page.ts): hand them to the person, or leave them with why`).toEqual([])
    for (const [kind, what] of Object.entries(CREDENTIAL_KINDS)) expect(what === 'handed' || /^left: \S/.test(what), kind).toBe(true)
  })

  it('a passkey is the kind handed over, and the page function holds exactly that', () => {
    expect(Object.entries(CREDENTIAL_KINDS).filter(([, what]) => what === 'handed').map(([k]) => k)).toEqual(['publicKey'])
    const page = src('agent-passkey-page.ts')
    expect(page).toMatch(/mediation === 'conditional'/)
    expect(page).toMatch(/mediation === 'silent'/)
  })
})

describe('the watch is where an agent holds a tab', () => {
  it('before each step in any tab an agent holds, and as each of its pages starts loading', () => {
    const step = /async function beforeStep\([\s\S]*?\n}\n/.exec(src('agent.ts'))?.[0] ?? ''
    expect(step).toMatch(/watchPasskeys\(tabId\)/)
    // Not only in the agent window: a tab the person handed over is watched too.
    expect(step.indexOf('watchPasskeys(tabId)')).toBeLessThan(step.indexOf('agentsOwnHere(tabId)'))
    const loading = /function watchPageOpened\(\)[\s\S]*?\n}\n/.exec(src('agent-opened.ts'))?.[0] ?? ''
    expect(loading).toMatch(/change\.status === 'loading' \|\| change\.url\) void agentTabs\.get\(tabId\)\.then\(\(rec\) => rec && typeof rec\.driving !== 'number' \? watchPasskeys\(tabId, \{ at: 'load', owner: rec\.owner \}\)/)
  })

  it('a watch that goes in after the page\'s scripts began says so once, with how long the page had run', () => {
    // Before any script of the page's: nothing it asks can have gone unheard.
    const early = fakePage()
    Object.assign(early.doc, { readyState: 'loading', scripts: [] })
    expect(inPage(early, () => _inPageForTesting(Date.now() + 60_000))).toBe(true)
    // A script is in the document already, or the document is past loading: a request before now was not held.
    const ran = fakePage()
    Object.assign(ran.doc, { readyState: 'loading', scripts: [{}] })
    expect(inPage(ran, () => _inPageForTesting(Date.now() + 60_000))).toEqual({ lateMs: expect.any(Number) })
    // Said once: the watch is in from then on.
    expect(inPage(ran, () => _inPageForTesting(Date.now() + 60_000))).toBe(true)
    const done = fakePage()
    Object.assign(done.doc, { readyState: 'complete', scripts: [] })
    expect(inPage(done, () => _inPageForTesting(Date.now() + 60_000))).toEqual({ lateMs: expect.any(Number) })
    // How late: counted from the document's first bytes, not from the start of its request.
    const timed = fakePage()
    Object.assign(timed.doc, { readyState: 'interactive', scripts: [] })
    const now = vi.spyOn(performance, 'now').mockReturnValue(900)
    const entries = vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ responseStart: 840 }] as unknown as PerformanceEntryList)
    try {
      expect(inPage(timed, () => _inPageForTesting(Date.now() + 60_000))).toEqual({ lateMs: 60 })
    } finally { now.mockRestore(); entries.mockRestore() }
    // Late or not, the watch holds what the page asks from then on.
    const held = fakePage({ relay: 'hold' })
    Object.assign(held.doc, { readyState: 'complete', scripts: [] })
    inPage(held, () => _inPageForTesting(Date.now() + 60_000))
    void (held.credentials.get as (o: unknown) => Promise<unknown>)(KEY)
    expect(held.asks).toHaveLength(1)
    expect(held.native).toEqual([])
  })

  it('Walnut is told of a late watch: for a load, an open, and before a step for a page whose own load was missed', async () => {
    vi.resetModules()
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    let top: unknown = true
    vi.doMock('../../../packages/browser-extension/src/walnut-api', () => ({ call: (_m: string, p: string, body: Record<string, unknown>) => { calls.push({ path: p, body }); return Promise.resolve({}) } }))
    vi.doMock('../../../packages/browser-extension/src/agent-api', () => ({ more: { scripting: { executeScript: (o: { world?: string }) => Promise.resolve([{ frameId: 0, result: o.world === 'MAIN' ? top : true }]) } } }))
    vi.doMock('../../../packages/browser-extension/src/ext', () => ({ isFirefox: false, isSafari: false, isChrome: true, browserName: 'chrome', ext: { tabs: { get: () => Promise.resolve({ url: 'https://login.example.test/start' }), sendMessage: () => Promise.resolve() } } }))
    // The clock is set by hand: when a page began is compared with since when the tab is watched.
    const began = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(began)
    try {
      const { watchPasskeys, passkeysOff } = await import('../../../packages/browser-extension/src/agent-passkey')
      // In time: nothing is told.
      expect(await watchPasskeys(7, { at: 'open', owner: 'task:t-1' })).toBe(true)
      await tick()
      expect(calls).toEqual([])
      // Late on a load: told, with the task and the address as the browser has them; the watch is in all the same.
      top = { lateMs: 300 }
      expect(await watchPasskeys(7, { at: 'load', owner: 'task:t-1' })).toBe(true)
      await tick(); await tick()
      expect(calls).toEqual([{ path: '/browser/passkey-watch', body: { tab: 7, late: true, at: 'load', ms: 300, owner: 'task:t-1', url: 'https://login.example.test/start' } }])
      // Before a step, a page that began while the tab was watched: the watch of its load missed it.
      calls.length = 0
      top = { lateMs: 0 }
      clock.mockReturnValue(began + 1000)
      expect(await watchPasskeys(7)).toBe(true)
      await tick(); await tick()
      expect(calls.map((c) => c.body)).toEqual([{ tab: 7, late: true, at: 'step', ms: 0, url: 'https://login.example.test/start' }])
      // Before a step, a page that was there before the tab was watched (a tab handed over, or given back): nothing.
      calls.length = 0
      top = { lateMs: 60_000 }
      expect(await watchPasskeys(7)).toBe(true)
      await passkeysOff(7)
      top = { lateMs: 500 }
      expect(await watchPasskeys(7)).toBe(true)
      expect(await watchPasskeys(8)).toBe(true)
      await tick(); await tick()
      expect(calls).toEqual([])
      // The hold was in and a request still went to the browser unheld: told whenever it happens,
      // before a step too, with when the page made the request.
      top = { lateMs: 60_000, unheld: true }
      expect(await watchPasskeys(7)).toBe(true)
      await tick(); await tick()
      expect(calls.map((c) => c.body)).toEqual([{ tab: 7, late: true, at: 'step', ms: 60_000, unheld: true, url: 'https://login.example.test/start' }])
      calls.length = 0
      // No watch went in (a page the browser does not let in): not late, not watched.
      top = undefined
      expect(await watchPasskeys(7, { at: 'load', owner: 'task:t-1' })).toBe(false)
      expect(calls).toEqual([])
    } finally {
      clock.mockRestore()
      vi.doUnmock('../../../packages/browser-extension/src/walnut-api'); vi.doUnmock('../../../packages/browser-extension/src/agent-api'); vi.doUnmock('../../../packages/browser-extension/src/ext')
      vi.resetModules()
    }
  })

  it('a take-over lets the held requests go, after the tab came up; a release turns the watch off', () => {
    const take = /export async function takeOver\([\s\S]*?\n}\n/.exec(src('agent-takeover.ts'))?.[0] ?? ''
    expect(take.indexOf('revealForPerson')).toBeGreaterThan(0)
    expect(take.indexOf('releasePasskeys(tabId)')).toBeGreaterThan(take.indexOf('revealForPerson'))
    expect(take).toMatch(/await passkeysOff\(tabId\)/)
    expect(/async function letGo\([\s\S]*?\n}\n/.exec(src('agent-shared.ts'))?.[0]).toMatch(/await passkeysOff\(tabId\)/)
  })

  it('a tab the agent opens is watched from its first load, before the open is answered', () => {
    const open = src('agent.ts')
    const at = open.indexOf('void watchPasskeys(t.id, { at: \'open\', owner })')
    expect(at).toBeGreaterThan(0)
    // After the tab is this task's, before its page is waited for.
    expect(at).toBeGreaterThan(open.indexOf('const ours = await agentTabs.setIf(t.id'))
    expect(at).toBeLessThan(open.indexOf('await loaded(t.id)', at))
  })

  it('the person coming to the agent\'s tab themselves lets a held request go: its prompt shows where they look', () => {
    const came = /export async function personCameTo\([\s\S]*?\n}\n/.exec(src('agent-takeover.ts'))?.[0] ?? ''
    expect(came).toMatch(/!\(await agentTabs\.get\(tabId\)[^\n]*\|\| !\(await inFrontOfPerson\(tabId\)\)\) return/)
    expect(came).toMatch(/releasePasskeys\(tabId\)/)
    // The browser's own events of the person's click, never a step of Walnut's.
    expect(came).not.toMatch(/focused: true|windows\.update|tabs\.update/)
    const bg = src('background.ts')
    expect(bg).toMatch(/ext\.tabs\.onActivated\.addListener\(\(info\) => \{ void personCameTo\(\{ tabId: info\.tabId \}\)/)
    expect(bg).toMatch(/ext\.windows\.onFocusChanged\?\.addListener\(\(windowId\) => \{ void personCameTo\(\{ windowId \}\)/)
  })

  it('the page\'s ask is held only for an agent\'s tab the person neither has nor sees, and only once Walnut took the ask', () => {
    const ask = /export async function pagePasskey\([\s\S]*?\n}\n/.exec(src('agent-takeover.ts'))?.[0] ?? ''
    expect(ask).toMatch(/if \(!rec \|\| drivingSince\(rec\) !== undefined \|\| await inFrontOfPerson\(tabId\)\) return go/)
    expect(ask).toMatch(/'\/browser\/passkey'/)
    // The site the person reads is the tab's own address from the browser, and the task is the one
    // the browser holds the tab for: nothing of the page's message but get or create goes to Walnut.
    expect(ask).toMatch(/ext\.tabs\.get\(tabId\)/)
    expect(ask).toMatch(/owner: rec\.owner/)
    expect(ask.replace(/msg\.op === 'create'/, '')).not.toMatch(/msg\.|sender\.url/)
    expect(ask).toMatch(/if \(told\?\.asked !== true\) return go/)
    // A page's message reaches it only from a page (a content script's relay).
    expect(src('background.ts')).toMatch(/'agent-passkey': 'content'/)
    expect(src('background.ts')).toMatch(/if \(msg\.type === 'agent-passkey'\) return pagePasskey\(msg, sender\)/)
  })

  it('never brings a window forward: the person\'s Take over is still the only way a tab comes up', () => {
    for (const f of ['agent-passkey.ts', 'agent-passkey-page.ts']) {
      expect(src(f), f).not.toMatch(/focused: true|windows\.update|tabs\.update|windows\.create/)
    }
  })
})
