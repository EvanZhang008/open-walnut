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
 * The browser here follows that rule: it unloads the background 30 s after the last event, and
 * the only event it knows is the one the fix uses (a storage change the page listens for). The
 * real loop runs against it for five minutes. With agents off the loop sends nothing, so the
 * background is unloaded as it always was.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ev = <F extends (...a: any[]) => void>() => {
  const fns: F[] = []
  return { fns, addListener: (f: F) => { fns.push(f) }, removeListener: (f: F) => { const i = fns.indexOf(f); if (i >= 0) fns.splice(i, 1) } }
}

/** Safari's limit, not the extension's: a background page with no event for this long is unloaded. */
const SAFARI_UNLOAD_MS = 30_000

/** A background as Safari keeps it: unloaded 30 s after the last event delivered to it. */
const browser = {
  agentsOn: true,
  /** up: a poll held 25 s; down: no answer at all; refuses: this browser's token was removed. */
  walnut: 'up' as 'up' | 'down' | 'refuses',
  /** A storage.local read that never answers. */
  localHangs: false,
  /** A storage.local read that fails at once. */
  localFails: false,
  localReads: 0,
  alarm: ev<(a: { name: string }) => void>(),
  alarms: {} as Record<string, number>,
  cleared: [] as string[],
  store: {} as Record<string, unknown>,
  changed: ev<(changes: Record<string, unknown>, area: string) => void>(),
  unloadAt: 0,
  unloadedAt: 0,
  events: 0,
  platformCalls: 0,
  polls: [] as number[],
  /** An event reaches the background: Safari starts its 30 s again. */
  deliver() { this.events++; this.unloadAt = Date.now() + SAFARI_UNLOAD_MS },
  /** Safari's own clock: it never asks the page. */
  tick() { if (!this.unloadedAt && Date.now() >= this.unloadAt) this.unloadedAt = Date.now() },
  reset() { this.agentsOn = true; this.walnut = 'up'; this.localHangs = false; this.localFails = false; this.localReads = 0; this.alarm.fns.length = 0; this.changed.fns.length = 0; this.alarms = {}; this.cleared = []; this.store = {}; this.unloadAt = Date.now() + SAFARI_UNLOAD_MS; this.unloadedAt = 0; this.events = 0; this.platformCalls = 0; this.polls = [] },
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
    local: { get: () => (browser.localReads++, browser.localFails ? Promise.reject(new Error('storage failed')) : browser.localHangs ? new Promise<never>(() => {}) : Promise.resolve({ agentControl: browser.agentsOn })), set: async () => {}, remove: async () => {} },
    onChanged: browser.changed,
  },
  tabs: { onCreated: ev(), onRemoved: ev(), onUpdated: ev(), get: async () => { throw new Error('No tab') }, query: async () => [], sendMessage: async () => null },
  windows: { get: async () => ({}), onRemoved: ev() },
  permissions: { contains: async () => true, onRemoved: ev() },
  alarms: {
    create: async (name: string, o: { periodInMinutes?: number }) => { browser.alarms[name] = o.periodInMinutes ?? 0 },
    clear: async (name: string) => { browser.cleared.push(name); delete browser.alarms[name]; return true },
    onAlarm: browser.alarm,
  },
}
// A poll Walnut holds 25 s and answers with no work: a fetch in flight is no event.
;(globalThis as any).fetch = async (url: string) => {
  if (!String(url).endsWith('/browser/poll')) return { ok: true, status: 200, json: async () => ({}) }
  browser.polls.push(Date.now())
  if (browser.walnut === 'down') throw new TypeError('Load failed')
  if (browser.walnut === 'refuses') return { ok: false, status: 401, json: async () => ({ error: 'This browser was removed.', code: 'token_refused' }) }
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

beforeEach(() => { vi.useFakeTimers(); browser.reset() })
afterEach(() => { vi.useRealTimers() })

describe('the background outlives Safari\'s 30 s while the poll loop polls, and only then', () => {
  it('the browser here unloads a background kept only by an extension call (what broke)', async () => {
    const keep = setInterval(() => { void (globalThis as any).chrome.runtime.getPlatformInfo() }, 20_000)
    await run(61_000)
    clearInterval(keep)
    expect(browser.platformCalls).toBeGreaterThanOrEqual(3)
    expect(browser.unloadedAt).toBeGreaterThan(0)
  })

  it('agents on: five minutes of the real loop, never unloaded, one poll after another; off: it lets go', async () => {
    const start = Date.now()
    alive.watchBeat((globalThis as any).chrome, agent.agentLoop)
    void agent.agentLoop()
    await run(5 * 60_000)
    expect(browser.unloadedAt, `unloaded ${(browser.unloadedAt - start) / 1000} s in`).toBe(0)
    // A 25 s poll, then the next at once: no half minute with no poll open.
    expect(browser.polls.length).toBeGreaterThanOrEqual(11)
    const gaps = browser.polls.slice(1).map((t, i) => t - browser.polls[i])
    expect(Math.max(...gaps)).toBeLessThan(27_000)
    // An unloaded background would be back within Safari's own 30 s.
    expect(browser.alarms[alive.BACK_ALARM]).toBe(0.5)
    expect(browser.cleared).toEqual([])

    // The person turns agents off: the loop ends with the poll in flight, and nothing holds the background.
    browser.agentsOn = false
    await run(26_000)
    const polls = browser.polls.length
    expect(browser.alarms[alive.BACK_ALARM]).toBeUndefined()
    await run(SAFARI_UNLOAD_MS + 9000)
    expect(browser.polls.length).toBe(polls)
    expect(browser.unloadedAt).toBeGreaterThan(0)
  })

  it('agents off from the start: no beat, no early alarm, the background is unloaded as before', async () => {
    browser.agentsOn = false
    await agent.agentLoop()
    await run(SAFARI_UNLOAD_MS + 1000)
    expect(browser.store[alive.BEAT_KEY]).toBeUndefined()
    expect(browser.alarms[alive.BACK_ALARM]).toBeUndefined()
    expect(browser.cleared).toContain(alive.BACK_ALARM)
    expect(browser.polls).toEqual([])
    expect(browser.unloadedAt).toBeGreaterThan(0)
  })

  it('a background unloaded anyway: the early alarm, and only it, starts the loop again', () => {
    const loop = vi.fn()
    alive.watchBeat((globalThis as any).chrome, loop)
    for (const f of browser.alarm.fns) f({ name: 'walnut-agent' })
    expect(loop).not.toHaveBeenCalled()
    for (const f of browser.alarm.fns) f({ name: alive.BACK_ALARM })
    expect(loop).toHaveBeenCalledTimes(1)
    // The background hands it its own loop.
    expect(fs.readFileSync(path.join(SRC, 'agent.ts'), 'utf8')).toContain('watchBeat(ext, agentLoop)')
  })

  it('Walnut does not answer: the loop asks again at most 30 s apart and the background stays; off still lets go', async () => {
    alive.watchBeat((globalThis as any).chrome, agent.agentLoop)
    browser.walnut = 'down'
    void agent.agentLoop()
    await run(3 * 60_000)
    expect(browser.unloadedAt).toBe(0)
    expect(browser.polls.length).toBeGreaterThanOrEqual(6)
    const gaps = browser.polls.slice(1).map((t, i) => t - browser.polls[i])
    expect(Math.max(...gaps)).toBeLessThanOrEqual(31_000)
    expect(browser.alarms[alive.BACK_ALARM]).toBe(0.5)
    browser.agentsOn = false
    await run(31_000)
    expect(browser.alarms[alive.BACK_ALARM]).toBeUndefined()
    await run(SAFARI_UNLOAD_MS + 9000)
    expect(browser.unloadedAt).toBeGreaterThan(0)
  })

  it('Walnut refuses this browser (its token was removed): the loop ends and lets the background go', async () => {
    alive.watchBeat((globalThis as any).chrome, agent.agentLoop)
    browser.walnut = 'refuses'
    void agent.agentLoop()
    await run(5000)
    expect(browser.polls.length).toBe(1)
    expect(browser.cleared).toContain(alive.BACK_ALARM)
    expect(browser.alarms[alive.BACK_ALARM]).toBeUndefined()
    await run(SAFARI_UNLOAD_MS + 9000)
    expect(browser.polls.length).toBe(1)
    expect(browser.unloadedAt).toBeGreaterThan(0)
  })

  it('a read that does not answer ends the loop, which asks again by itself a few times, then leaves it to the early alarm', async () => {
    alive.watchBeat((globalThis as any).chrome, agent.agentLoop)
    void agent.agentLoop()
    await run(60_000)
    expect(browser.alarms[alive.BACK_ALARM]).toBe(0.5)
    browser.localHangs = true
    const reads = browser.localReads
    // The poll in flight ends, the read of the switch gives up after 10 s, and so does each loop that starts by itself.
    await run(26_000 + agent.UNREAD_AGAIN_MS.length * 16_000 + 16_000)
    const polls = browser.polls.length
    expect(browser.localReads - reads).toBeGreaterThanOrEqual(agent.UNREAD_AGAIN_MS.length)
    // Its own starts are used up: nothing asks until an alarm, so a background whose reads never answer is let go.
    const asked = browser.localReads
    await run(60_000)
    expect(browser.localReads).toBe(asked)
    expect(browser.polls.length).toBe(polls)
    expect(browser.alarms[alive.BACK_ALARM]).toBe(0.5)
    expect(browser.cleared).toEqual([])
    browser.localHangs = false
    for (const f of [...browser.alarm.fns]) f({ name: alive.BACK_ALARM })
    await run(3000)
    expect(browser.polls.length).toBe(polls + 1)
    browser.agentsOn = false
    await run(27_000)
    expect(browser.alarms[alive.BACK_ALARM]).toBeUndefined()
  })

  // 2026-12-23, the user's Chrome on a Mac at load 180 to 245: the background ran only when the
  // browser handed it an event. At an alarm its reads and their time limits were due together;
  // the alarm was handled first and found the loop running, the limit then ended the loop, and no
  // poll was open until the alarm after it.
  it('a background that got no time until an alarm polls again in that wake, not at the next alarm', async () => {
    alive.watchBeat((globalThis as any).chrome, agent.agentLoop)
    void agent.agentLoop()
    await run(60_000)
    // The poll in flight ends at 75 s and the loop reads the switch: no answer reaches it from here.
    browser.localHangs = true
    await run(20_000)
    const polls = browser.polls.length
    expect(Date.now() - browser.polls[polls - 1]).toBeGreaterThan(25_000)
    // The wake: the alarm first (a loop is running, so it starts nothing), then the reads answer again.
    for (const f of [...browser.alarm.fns]) f({ name: alive.BACK_ALARM })
    browser.localHangs = false
    const woke = Date.now()
    // The pending read's time limit (due 5 s on) ends the loop, which starts again at once.
    expect(agent.UNREAD_AGAIN_MS[0]).toBe(0)
    await run(5250)
    expect(browser.polls.length).toBe(polls + 1)
    expect(Date.now() - woke).toBeLessThanOrEqual(5250) // wall-clock-ok: Date is the fake clock run() moves, so this is how much of it passed.
    browser.agentsOn = false
    await run(27_000)
    expect(browser.alarms[alive.BACK_ALARM]).toBeUndefined()
  })

  it('reads that fail at once: a handful of loops by itself, one more per alarm, never a chain per alarm', async () => {
    alive.watchBeat((globalThis as any).chrome, agent.agentLoop)
    browser.localFails = true
    void agent.agentLoop()
    await run(30_000)
    // One loop from each alarm while its own starts wait or are used up.
    const before = browser.localReads
    for (let i = 0; i < 6; i++) { for (const f of [...browser.alarm.fns]) f({ name: alive.BACK_ALARM }); await run(500) }
    const perAlarm = (browser.localReads - before) / 6
    expect(perAlarm).toBeGreaterThan(0)
    expect(perAlarm).toBeLessThanOrEqual(3)
    // No alarm: nothing asks at all (a start left by each alarm would ask every few seconds for good).
    const asked = browser.localReads
    await run(5 * 60_000)
    expect(browser.localReads).toBe(asked)
    expect(browser.polls).toEqual([])
  })

  it('two lost beats still keep the page, and the early alarm is within Safari\'s 30 s', () => {
    expect(alive.BEAT_MS * 3).toBeLessThan(SAFARI_UNLOAD_MS)
    expect(alive.BACK_MINUTES * 60_000).toBeLessThanOrEqual(SAFARI_UNLOAD_MS)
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
