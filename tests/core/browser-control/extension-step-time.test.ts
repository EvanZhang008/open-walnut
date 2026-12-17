/**
 * A browser step answers before Walnut stops waiting, and says where its time went
 * (packages/browser-extension/src/step-time.ts, tab-turn.ts, agent-replay.ts; src/core/browser-control/hub.ts).
 * 2026-12-16: steps on one heavy site came back as "The browser did not answer within 30 s"; the
 * extension's answer reached Walnut a second after it gave up, and nothing said what took the time.
 * Guards:
 *   - every command a poll hands over carries the time Walnut still waits for it (`ms`);
 *   - the extension's own "out of time" answer is a 504 browser_timeout, with each part's time;
 *   - it names the part it was in: the turn (and what held it: the step before, or its replay
 *     picture), or the page it waits on;
 *   - a replay picture gives the tab's turn up to a step that waited REPLAY_YIELD_MS for it;
 *   - every agent command in the extension goes through inTime.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as hub from '../../../src/core/browser-control/hub'

const ev = () => ({ addListener() {}, removeListener() {} })
const fake = { hang: false, session: {} as Record<string, unknown> }
;(globalThis as any).chrome = {
  runtime: { id: 'test', getURL: (p: string) => p, onMessage: ev() },
  storage: {
    // `hang`: a read that never answers (a replay picture stuck on it).
    session: { get: async (k: string) => (fake.hang ? new Promise(() => {}) : { [k]: fake.session[k] }), set: async (o: Record<string, unknown>) => { Object.assign(fake.session, o) } },
    local: { get: async () => ({}), set: async () => {} },
    onChanged: ev(),
  },
  tabs: { onRemoved: ev(), onUpdated: ev(), get: async (id: number) => ({ id, windowId: 3, active: true, url: 'https://hr.example.test/' }), query: async () => [] },
  windows: { get: async () => ({ state: 'normal' }), onRemoved: ev() },
  permissions: { contains: async () => true },
}

const turns = await import('../../../packages/browser-extension/src/tab-turn')
const st = await import('../../../packages/browser-extension/src/step-time')
const { replayStep, REPLAY_YIELD_MS } = await import('../../../packages/browser-extension/src/agent-replay')

const info = (device = 'extension-aaaaaa'): hub.ControllerInfo => ({ device, label: 'Walnut extension (Chrome on Mac)', browser: 'chrome', version: '1', caps: [] })
const ALLOW = { any: false, sites: ['example.test'] }
const SRC = path.resolve(__dirname, '../../../packages/browser-extension/src')

afterEach(() => { hub._resetBrowserHubForTesting(); turns._resetTurnsForTesting(); st._resetClocksForTesting(); fake.hang = false; fake.session = {}; vi.useRealTimers() })

describe('the time a step has goes with it', () => {
  it('a command a poll hands over says how long Walnut still waits for it, from a waiting poll and from the queue', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const polled = hub.poll(info(), 5000)
    void hub.send('extension-aaaaaa', 'click', { tab: 3 }, ALLOW, 30_000).catch(() => undefined)
    expect((await polled)[0].ms).toBe(30_000)
    // Sent between polls: the time it waited in the queue is not the step's any more.
    void hub.send('extension-aaaaaa', 'evaluate', { tab: 3 }, ALLOW, 30_000).catch(() => undefined)
    vi.setSystemTime(Date.now() + 7000)
    expect((await hub.poll(info(), 5000))[0].ms).toBe(23_000)
  })

  it('the extension\'s "out of time" answer is a 504 browser_timeout that keeps where the time went', async () => {
    const polled = hub.poll(info(), 5000)
    const done = hub.send('extension-aaaaaa', 'evaluate', { tab: 3 }, ALLOW)
    const [cmd] = await polled
    hub.answer('extension-aaaaaa', cmd.id, false, undefined, { code: 'browser_timeout', message: 'The step ran out of time after 27 s, ...', extra: { phase: 'act', ms: { turn: 12000, act: 15000 } } })
    await expect(done).rejects.toMatchObject({ status: 504, code: 'browser_timeout', extra: { phase: 'act', ms: { turn: 12000, act: 15000 } } })
  })
})

describe('the step says where its time went', () => {
  it('still waiting for its turn behind the replay picture: names it, and says the step was not done', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    let release!: () => void
    void turns.inTurn(9, () => new Promise<void>((r) => { release = r }), 60_000, 'replay')
    const clk = st.startClock()
    const work = turns.inTurn(9, async () => { if (clk.gaveUp) throw new Error('never runs late'); return 'done' }, 60_000, 'click')
    const answer = st.inTime(work, 10_000, clk, 9, (a) => Object.assign(new Error(a.message), a))
    // It rejects while the clock moves, before the expects below hold it: held now, or vitest counts an unhandled rejection.
    answer.catch(() => undefined)
    // A tenth of a 10 s wait before it runs out (0.5 to 2.5 s).
    expect(st.earlyMs(10_000)).toBe(1000)
    // Async: the turns start (a microtask) before the clock moves, as they do in the browser.
    await vi.advanceTimersByTimeAsync(9000)
    await expect(answer).rejects.toMatchObject({ code: 'page_not_ready', extra: { phase: 'turn', held_by: 'replay', ms: { turn: 9000 } } })
    await expect(answer).rejects.toThrow(/replay picture of the step before.*It was not done/)
    release()
    await expect(work).rejects.toThrow('never runs late')
  })

  it('in the page, waiting for it to load: says so, and that the step may still finish', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const clk = st.startClock()
    st.bindClock(4, clk)
    vi.setSystemTime(Date.now() + 2000)
    st.enter(clk, 'act')
    st.noteWait(4, 'page_load')
    vi.setSystemTime(Date.now() + 20_000)
    const a = st.slowAnswer(clk, undefined)
    expect(a.code).toBe('browser_timeout')
    expect(a.message).toMatch(/after 22 s, doing the step in the page, waiting for the page to finish loading for 20 s\. It may still finish/)
    expect(a.extra).toMatchObject({ phase: 'act', waiting: 'page_load', ms: { turn: 2000, act: 20_000 } })
  })

  it('the time counts from the command\'s arrival, and the margin scales with the wait', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    expect([st.earlyMs(5000), st.earlyMs(8000), st.earlyMs(30_000), st.earlyMs(50_000)]).toEqual([500, 800, 2500, 2500])
    const clk = st.startClock()
    // The checks before the step's turn took 4 s: the answer still goes before Walnut's 30 s end.
    vi.setSystemTime(Date.now() + 4000)
    let settled = false
    const answer = st.inTime(new Promise(() => {}), 30_000, clk, undefined, (a) => Object.assign(new Error(a.message), a)).catch((e) => { settled = true; return e })
    vi.advanceTimersByTime(30_000 - 2500 - 4000 - 1)
    await Promise.resolve()
    expect(settled).toBe(false)
    vi.advanceTimersByTime(1)
    expect(await answer).toMatchObject({ code: 'page_not_ready' })
  })

  it('a step that answers in time answers as it is, and an older Walnut (no ms) waits for it whole', async () => {
    const clk = st.startClock()
    await expect(st.inTime(Promise.resolve('ok'), 10_000, clk, 1, () => new Error('no'))).resolves.toBe('ok')
    await expect(st.inTime(Promise.resolve('ok'), undefined, clk, 1, () => new Error('no'))).resolves.toBe('ok')
  })
})

describe('a replay picture never holds an agent\'s step for long', () => {
  it('gives the tab\'s turn up once a step has waited REPLAY_YIELD_MS behind it', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    fake.hang = true
    const posts: unknown[] = []
    void replayStep('tok', 5, { ok: true }, [], async (b) => { posts.push(b) }, turns.inTurn)
    await vi.advanceTimersByTimeAsync(10)
    expect(turns.turnHolder(5)).toBe('replay')
    let ran = false
    const step = turns.inTurn(5, async () => { ran = true }, 60_000, 'click')
    await vi.advanceTimersByTimeAsync(REPLAY_YIELD_MS - 200)
    expect(ran).toBe(false)
    await vi.advanceTimersByTimeAsync(400)
    await step
    expect(ran).toBe(true)
    // The picture it gave up on is never posted (it could show the next step's page).
    expect(posts).toEqual([])
  })
})

describe('a replay picture with no step waiting is taken and posted as before', () => {
  it('posts the step once its picture is done', async () => {
    fake.session = { agentTabs: { 6: { owner: 'task:A', grant: 'g' } } }
    const posts: unknown[] = []
    await replayStep('tok', 6, { ok: true }, [], async (b) => { posts.push(b) }, turns.inTurn)
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ token: 'tok', tab: 6, ok: true, url: 'https://hr.example.test/' })
  })
})

describe('every agent command answers in time', () => {
  it('run() races each command against the time Walnut gave it, and a step out of time never starts late', () => {
    const a = fs.readFileSync(path.join(SRC, 'agent.ts'), 'utf8')
    expect(a).toMatch(/result: await inTime\(work, c\.ms, clk,/)
    expect(a).toMatch(/if \(clk\.gaveUp \|\| Date\.now\(\) - queued > STALE_MS\) throw/)
    // Checked again right before it acts: one out of time in its set-up never acts late.
    expect(a).toMatch(/if \(clk\.gaveUp\) throw new AgentError\([^)]*'page_not_ready'\)\s*\n\s*enter\(clk, 'act'\)/)
    // One place runs agent commands in a tab's turn.
    expect([...a.matchAll(/\binTurn\(c\.args\.tab/g)].length).toBe(1)
  })

  it('the hub sets the time left on every way a command leaves for the browser', () => {
    const h = fs.readFileSync(path.resolve(__dirname, '../../../src/core/browser-control/hub.ts'), 'utf8')
    // A poll's queue, a waiting poll, a requeued command: each through withLeft.
    expect(h).toMatch(/return Promise\.resolve\(withLeft\(c\.queue\.splice\(0\)\)\)/)
    expect(h).toMatch(/w\.resolve\(withLeft\(\[cmd\]\)\)/)
    expect(h).toMatch(/w\.resolve\(withLeft\(live\)\)/)
    // Every other hand-over of a waiting poll gives it nothing ([]).
    expect([...h.matchAll(/\bw\.resolve\((?!\[\]\))/g)].length).toBe(2)
  })
})
