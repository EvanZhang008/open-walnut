/**
 * The extension's background stays loaded while its poll loop runs, in a browser that unloads it
 * the way Safari does (packages/browser-extension/src/agent-alive.ts).
 *
 * 2026-12-22, the user's Safari 27.3: an agent's `open` never made a window. Read in a trace of
 * that browser: the background page was unloaded 30 s after the last event delivered to it, with
 * a poll in flight and the keep-alive call (`runtime.getPlatformInfo` every 20 s) running, and
 * came back only with the next agent alarm, so it lived half of every minute. Safari counts only
 * an event it delivers to the page; a fetch, a timer and an extension call do not count.
 *
 * The browser here follows that rule: it unloads the background UNLOAD_AFTER_MS after the last
 * event, and the only events are the ones Safari has (a storage change the page listens for, an
 * alarm). The real loop runs against it for five minutes.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ev = <F extends (...a: any[]) => void>() => {
  const fns: F[] = []
  return { fns, addListener: (f: F) => { fns.push(f) }, removeListener: (f: F) => { const i = fns.indexOf(f); if (i >= 0) fns.splice(i, 1) } }
}

/** A background as Safari keeps it: unloaded 30 s after the last event delivered to it. */
const browser = {
  store: {} as Record<string, unknown>,
  changed: ev<(changes: Record<string, unknown>, area: string) => void>(),
  unloadAt: 0,
  unloadedAt: 0,
  events: 0,
  platformCalls: 0,
  polls: [] as number[],
  /** An event reaches the background: Safari starts its 30 s again. */
  deliver() { this.events++; this.unloadAt = Date.now() + 30_000 },
  /** Safari's own clock: it never asks the page. */
  tick() { if (!this.unloadedAt && Date.now() >= this.unloadAt) this.unloadedAt = Date.now() },
  reset() { this.store = {}; this.unloadAt = Date.now() + 30_000; this.unloadedAt = 0; this.events = 0; this.platformCalls = 0; this.polls = [] },
}

const session = {
  get: async (k: string | string[] | null) => {
    const keys = k === null ? Object.keys(browser.store) : Array.isArray(k) ? k : [k]
    return Object.fromEntries(keys.filter((x) => x in browser.store).map((x) => [x, browser.store[x]]))
  },
  set: async (o: Record<string, unknown>) => {
    const changes: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(o)) {
      // Safari fires storage.onChanged only for a value that changed.
      if (JSON.stringify(browser.store[k]) !== JSON.stringify(v)) changes[k] = { oldValue: browser.store[k], newValue: v }
      browser.store[k] = v
    }
    // ... and wakes the background only for an event it has a listener for.
    if (Object.keys(changes).length && browser.changed.fns.length) { browser.deliver(); for (const f of [...browser.changed.fns]) f(changes, 'session') }
  },
  remove: async (k: string | string[]) => { for (const x of Array.isArray(k) ? k : [k]) delete browser.store[x] },
}

;(globalThis as any).chrome = {
  runtime: {
    id: 'test', getURL: (p: string) => `safari-web-extension://test/${p}`, getManifest: () => ({ version: '0' }), onMessage: ev(),
    // Answered inside the page's own process in Safari: no event, the 30 s run on.
    getPlatformInfo: async () => { browser.platformCalls++; return {} },
  },
  storage: {
    session,
    local: { get: async () => ({ agentControl: true }), set: async () => {}, remove: async () => {} },
    onChanged: browser.changed,
  },
  tabs: { onCreated: ev(), onRemoved: ev(), onUpdated: ev(), get: async () => { throw new Error('No tab') }, query: async () => [], sendMessage: async () => null },
  windows: { get: async () => ({}), onRemoved: ev() },
  permissions: { contains: async () => true, onRemoved: ev() },
}
// A poll Walnut holds 25 s and answers with no work: a fetch in flight is no event.
;(globalThis as any).fetch = async (url: string) => {
  if (!String(url).endsWith('/browser/poll')) return { ok: true, status: 200, json: async () => ({}) }
  browser.polls.push(Date.now())
  await new Promise((r) => setTimeout(r, 25_000))
  return { ok: true, status: 200, json: async () => ({ commands: [] }) }
}

vi.mock('../../../packages/browser-extension/src/secret-store', () => ({
  secrets: { get: async (k: string) => (k === 'connection' ? { serverUrl: 'http://localhost:1', token: 't', device: 'd' } : undefined), set: async () => {}, delete: async () => {} },
}))

const agent = await import('../../../packages/browser-extension/src/agent')
const alive = await import('../../../packages/browser-extension/src/agent-alive')

const SRC = path.join(process.cwd(), 'packages/browser-extension/src')

/** Safari's clock and the page's timers move together, a quarter second at a time. */
async function run(ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 250) { await vi.advanceTimersByTimeAsync(250); browser.tick() }
}

beforeEach(() => { vi.useFakeTimers(); browser.reset(); alive._resetAliveForTesting() })
afterEach(() => { vi.useRealTimers() })

describe('the background outlives Safari\'s 30 s while the poll loop runs', () => {
  it('the browser here unloads a background kept only by an extension call (what broke)', async () => {
    const keep = setInterval(() => { void (globalThis as any).chrome.runtime.getPlatformInfo() }, 20_000)
    await run(61_000)
    clearInterval(keep)
    expect(browser.platformCalls).toBeGreaterThanOrEqual(3)
    expect(browser.unloadedAt).toBeGreaterThan(0)
  })

  it('five minutes of the real loop: never unloaded, one poll after another', async () => {
    const start = Date.now()
    alive.watchBeat((globalThis as any).chrome)
    void agent.agentLoop()
    await run(5 * 60_000)
    expect(browser.unloadedAt, `unloaded ${(browser.unloadedAt - start) / 1000} s in`).toBe(0)
    // A 25 s poll, then the next at once: no half minute with no poll open.
    expect(browser.polls.length).toBeGreaterThanOrEqual(11)
    const gaps = browser.polls.slice(1).map((t, i) => t - browser.polls[i])
    expect(Math.max(...gaps)).toBeLessThan(27_000)
    // The background got its own beat back as an event.
    expect(alive.beatSeen()).toBeGreaterThan(start)
  })

  it('the beat leaves room for two late ones, and an unloaded background is back within Safari\'s 30 s', () => {
    expect(alive.BEAT_MS * 3).toBeLessThanOrEqual(alive.UNLOAD_AFTER_MS)
    expect(alive.ALARM_MINUTES * 60_000).toBeLessThanOrEqual(alive.UNLOAD_AFTER_MS)
    const src = fs.readFileSync(path.join(SRC, 'agent.ts'), 'utf8')
    expect(src).toMatch(/alarms\.create\('walnut-agent', \{ periodInMinutes: ALARM_MINUTES \}\)/)
    expect(src).toMatch(/watchBeat\(ext\)/)
  })

  it('no other keep-alive by an extension call: getPlatformInfo is called only where listed', () => {
    // A timer that calls getPlatformInfo keeps Chrome's worker and nothing else: a new one belongs in agent-alive.ts.
    const allowed: Record<string, string> = {
      'agent-alive.ts': 'the beat: beside the storage event, for Chrome',
      'ext.ts': 'the type of the call',
      'profile-keeper.ts': 'reads the operating system once (a keeper window is minimized on macOS only)',
    }
    const found = fs.readdirSync(SRC).filter((f) => f.endsWith('.ts') && /getPlatformInfo/.test(fs.readFileSync(path.join(SRC, f), 'utf8')))
    expect(found.sort()).toEqual(Object.keys(allowed).sort())
  })
})
