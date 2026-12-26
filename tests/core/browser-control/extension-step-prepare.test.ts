/**
 * A step's set-up never takes the step's time (packages/browser-extension/src/agent.ts beforeStep,
 * within.ts, agent-popups.ts, agent-passkey.ts, step-time.ts timePart).
 * 2026-12-21, the user's Mac at load 270 on 14 cores: 39 of 153 browser steps in an hour came back
 * 504 after 30 s, and the extension's own answers said 5 to 20 s of each went to "prepare", the
 * page injections Walnut makes for itself before the step acts. One of them (the count of the
 * page's window.open calls, taken before every step) had no deadline at all.
 * 2026-12-23 to 12-26: 12 more steps out of time spent 2 to 21 s in the "popups" part while the
 * passkey watch beside it was done in under half a second: before its injection, that part asked
 * the browser whose tab it was (the store, the tab, its window, the agent window) with no deadline.
 * Guards:
 *   - every part of the set-up before a step is bounded as a whole, what it asks the browser too;
 *   - every injection around a step answers within its share (PATCH_MS) when the page never does;
 *   - nothing is read from the page before the step to tell whether it opened a window: the patch
 *     notes when the page last asked for one, read after the step (lastOpenCall);
 *   - an answer out of time names each set-up part's time, the one still running too (parts);
 *   - every page injection in the extension is a known one: a new call site fails here until it
 *     is bounded (within.ts) or named as the step's own work.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const ev = () => ({ addListener() {}, removeListener() {} })
/** What the page does with an injection: answer (with these results) or never. */
const page = { hang: false, results: [] as Array<{ frameId: number; result?: unknown }>, calls: 0 }
/** The browser's own answers to the extension (the store, a tab, a window): given, or never. */
const browser = { hang: false, asked: 0 }
const answer = <T>(v: T): Promise<T> => { browser.asked++; return browser.hang ? new Promise<T>(() => {}) : Promise.resolve(v) }
;(globalThis as any).chrome = {
  runtime: { id: 'test', getURL: (p: string) => p, onMessage: ev(), sendMessage: async () => undefined },
  storage: {
    session: { get: () => answer({}), set: async () => {} },
    local: { get: async () => ({}), set: async () => {} },
    onChanged: ev(),
  },
  tabs: { onRemoved: ev(), onUpdated: ev(), onCreated: ev(), get: (id: number) => answer({ id, windowId: 3, active: true, url: 'https://shop.example.test/' }), query: () => answer([]), sendMessage: async () => undefined },
  windows: { get: () => answer({ state: 'normal' }), onRemoved: ev() },
  permissions: { contains: async () => true },
  scripting: {
    executeScript: async () => { page.calls++; return page.hang ? new Promise(() => {}) : page.results },
  },
}

const popups = await import('../../../packages/browser-extension/src/agent-popups')
const passkey = await import('../../../packages/browser-extension/src/agent-passkey')
const st = await import('../../../packages/browser-extension/src/step-time')
const { within } = await import('../../../packages/browser-extension/src/within')

const SRC = path.resolve(__dirname, '../../../packages/browser-extension/src')

afterEach(() => { page.hang = false; page.results = []; page.calls = 0; browser.hang = false; browser.asked = 0; vi.useRealTimers() })

/** How long `p` took to settle on fake timers, stepping 100 ms at a time up to `max`. */
async function settleTime<T>(p: Promise<T>, max = 10_000): Promise<{ value: T; ms: number }> {
  let done = false
  let value!: T
  void p.then((v) => { done = true; value = v })
  let ms = 0
  while (!done && ms < max) { await vi.advanceTimersByTimeAsync(100); ms += 100 }
  return { value, ms }
}

describe('the set-up of a step answers within its share when the page never does', () => {
  it('within: the answer, or the fallback once the time is out or the promise fails', async () => {
    expect(await within(Promise.resolve(7), 1000, null)).toBe(7)
    expect(await within(Promise.reject(new Error('gone')), 1000, null)).toBe(null)
    vi.useFakeTimers()
    const { value, ms } = await settleTime(within(new Promise<number>(() => {}), 1500, null))
    expect(value).toBe(null)
    expect(ms).toBeLessThanOrEqual(1600) // wall-clock-ok: fake timers, ms counts the fake time advanced
  })

  it('when the page last asked for a window (lastOpenCall) says "unknown" in 1.5 s, never waits on the page', async () => {
    vi.useFakeTimers()
    page.hang = true
    const { value, ms } = await settleTime(popups.lastOpenCall(9))
    expect(value).toBe(undefined)
    expect(ms).toBeLessThanOrEqual(1600) // wall-clock-ok: fake timers, ms counts the fake time advanced
    // A page that answers: the latest of every frame; one with no patch, or no call yet (0): none.
    page.hang = false
    page.results = [{ frameId: 0, result: 2000 }, { frameId: 4, result: 5000 }, { frameId: 5, result: 0 }]
    expect(await popups.lastOpenCall(9)).toBe(5000)
    page.results = [{ frameId: 0 }, { frameId: 2, result: 0 }]
    expect(await popups.lastOpenCall(9)).toBe(undefined)
  })

  it('the patch notes the time of each ask on its own clock, so a page\'s Date.now later never hides one', async () => {
    const pg = await import('../../../packages/browser-extension/src/agent-popups-page')
    const text = pg.inPage.toString()
    expect(text).toMatch(/const clock = Date\.now\.bind\(Date\)/)
    expect(text).toMatch(/\[lastAt\] = clock\(\)/)
  })

  it('the popup patch and the passkey watch give up in 1.5 s each', async () => {
    vi.useFakeTimers()
    page.hang = true
    for (const p of [popups.popupsAsTabs(9, Number.MAX_SAFE_INTEGER), passkey.watchPasskeys(9)]) {
      const { value, ms } = await settleTime(p)
      expect(value).toBe(false)
      expect(ms).toBeLessThanOrEqual(1600) // wall-clock-ok: fake timers, ms counts the fake time advanced
    }
    for (const p of [popups.popupsLive(9, 0), passkey.passkeysOff(9)]) expect((await settleTime(p)).ms).toBeLessThanOrEqual(1600) // wall-clock-ok: fake timers, ms counts the fake time advanced
  })

  it('the whole set-up before a step gives up in 1.5 s when the browser answers nothing it is asked', async () => {
    const agent = await import('../../../packages/browser-extension/src/agent')
    vi.useFakeTimers()
    // Neither the page nor the browser answers: the store, the tab, its window.
    page.hang = true
    browser.hang = true
    const clk = st.startClock()
    const { ms } = await settleTime(agent.beforeStep('click', 9, undefined, clk))
    expect(browser.asked).toBeGreaterThan(0)
    expect(ms).toBeLessThanOrEqual(1600) // wall-clock-ok: fake timers, ms counts the fake time advanced
    // Each part's time is in the step's answer, none past its share.
    for (const part of ['passkeys', 'popups']) expect(clk.parts?.[part], part).toBeLessThanOrEqual(1600) // wall-clock-ok: fake timers
  })

  it('every part of the set-up before a step is bounded as a whole: a new part fails here until it is', () => {
    const agent = fs.readFileSync(path.join(SRC, 'agent.ts'), 'utf8')
    const body = agent.slice(agent.indexOf('async function beforeStep('), agent.indexOf('async function run(c: WireCommand)'))
    const parts = [...body.matchAll(/timePart\(clk, '([a-z_]+)', ([A-Za-z]+)\(/g)].map((m) => [m[1], m[2]])
    expect(parts.map((x) => x[0]).sort()).toEqual(['passkeys', 'popups'])
    // What a part starts with: the time limit itself, or a call bounded as a whole inside (tested above).
    const bounded = new Set(['within', 'watchPasskeys'])
    for (const [part, starts] of parts) expect(bounded.has(starts), `the "${part}" part starts with ${starts}(, which has no time limit of its own`).toBe(true)
    expect(body.match(/timePart\(/g)?.length).toBe(parts.length)
    // The limit is the set-up's own share, and the step waits on nothing else here: one await, of the parts together.
    expect(body).toMatch(/\}\)\(\), PATCH_MS, undefined\)\)/)
    const waits = body.replace(/within\(\(async \(\) => \{[^\n]*\}\)\(\), PATCH_MS, undefined\)/g, '').match(/\bawait\b[^\n]*/g) ?? []
    expect(waits).toEqual(['await Promise.all([passkeys, popups])'])
  })

  it('beforeStep reads nothing from the page to count, runs its parts side by side, and openedSince reads the time after', () => {
    const agent = fs.readFileSync(path.join(SRC, 'agent.ts'), 'utf8')
    const body = agent.slice(agent.indexOf('async function beforeStep('), agent.indexOf('async function run(c: WireCommand)'))
    expect(body).toMatch(/await Promise\.all\(\[passkeys, popups\]\)/)
    expect(body).not.toMatch(/lastOpenCall|openCalls/)
    expect(agent).toMatch(/beforeStep\(c\.action, c\.args\.tab, c\.allow, clk\)/)
    const opened = fs.readFileSync(path.join(SRC, 'agent-opened.ts'), 'utf8')
    expect(opened).toMatch(/\(\(await lastOpenCall\(tabId\)\) \?\? 0\) >= started/)
  })
})

describe('an answer out of time names the set-up parts', () => {
  it('timePart notes each part as it ends, and slowAnswer carries them', async () => {
    const clk = st.startClock(0)
    let t = 0
    const now = () => t
    const a = st.timePart(clk, 'passkeys', new Promise<void>((r) => setTimeout(r, 0)), now)
    t = 1500
    await a
    await st.timePart(clk, 'popups', Promise.resolve(), () => 9000)
    expect(clk.parts).toEqual({ passkeys: 1500, popups: 0 })
    st.enter(clk, 'prepare', 0)
    const ans = st.slowAnswer(clk, undefined, 2000)
    expect(ans.extra.parts).toEqual({ passkeys: 1500, popups: 0 })
    // No clock (an older caller): the part runs as it is.
    expect(await st.timePart(undefined, 'x', Promise.resolve(5))).toBe(5)
  })

  it('a part still running when the time runs out is named with its time so far', () => {
    const clk = st.startClock(0)
    void st.timePart(clk, 'popups', new Promise(() => {}), () => 1000)
    st.enter(clk, 'prepare', 500)
    expect(st.slowAnswer(clk, undefined, 28_000).extra.parts).toEqual({ popups: 27_000 })
  })
})

/**
 * Every page injection (chrome.scripting.executeScript) in the extension, by file: how many, and
 * why each may take what it takes. A page can hold an injection as long as it likes (a busy
 * script, a frame still loading, a loaded machine), so one on a step's path has a deadline.
 */
const INJECTIONS: Record<string, { count: number; why: string; bounded: boolean }> = {
  'agent-popups.ts': { count: 4, bounded: true, why: 'the popup patch, its take-over word and when the page last asked for a window: within PATCH_MS' },
  'agent-passkey.ts': { count: 3, bounded: true, why: 'the passkey watch and its end: within PATCH_MS' },
  'agent-page.ts': { count: 1, bounded: true, why: 'the look at every frame: raced with 3 s' },
  'page-reach.ts': { count: 1, bounded: true, why: 'the content script into a tab with none: raced' },
  'page-leave-ask.ts': { count: 1, bounded: true, why: 'the leave-page ask: raced' },
  'person-in.ts': { count: 1, bounded: true, why: 'Safari: whether a window\'s front page has the focus, where its own script does not answer: within FOCUS_ASK_MS' },
  'agent-keep.ts': { count: 1, bounded: true, why: 'Safari: the mark of an agents\' page, written at each mirror and read once after an update: within MARK_MS' },
  'agent-media.ts': { count: 1, bounded: false, why: 'autoplay hold on a tab\'s load: fire and forget, never on a step\'s path' },
  'agent-opened.ts': { count: 2, bounded: false, why: 'a new tab\'s opener check (openedSince races its checks with 8 s) and the form a step sends in the tab it made (the step\'s own work)' },
}

/** The top-level declaration around `at` in `text`: from the line that starts it to the next one. */
function declarationAround(text: string, at: number): string {
  const top = /^(export |async |function |const |let )/gm
  let start = 0
  let end = text.length
  for (const m of text.matchAll(top)) {
    if (m.index! <= at) start = m.index!
    else { end = m.index!; break }
  }
  return text.slice(start, end)
}

describe('every page injection in the extension is a known one', () => {
  it('a new executeScript call site fails here until it is bounded or named', () => {
    const found: Record<string, number> = {}
    for (const f of fs.readdirSync(SRC).filter((n) => n.endsWith('.ts'))) {
      const n = (fs.readFileSync(path.join(SRC, f), 'utf8').match(/\.executeScript\(/g) ?? []).length
      if (n) found[f] = n
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(INJECTIONS).map(([f, v]) => [f, v.count])))
    // In a bounded file, each call site's own function has the deadline.
    for (const [f, v] of Object.entries(INJECTIONS)) {
      if (!v.bounded) continue
      const text = fs.readFileSync(path.join(SRC, f), 'utf8')
      for (const m of text.matchAll(/\.executeScript\(/g)) {
        const decl = declarationAround(text, m.index!)
        expect(decl, `${f}: ${v.why}\n${decl.slice(0, 200)}`).toMatch(/\bwithin\(|Promise\.race\(/)
      }
    }
  })
})
