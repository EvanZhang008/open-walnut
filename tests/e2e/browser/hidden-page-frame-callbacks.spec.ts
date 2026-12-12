/**
 * A hidden page holds no growing pile of frame callbacks (requestAnimationFrame), and draws and
 * reads nothing per push (the budgets below).
 *
 * The Mac app's WKWebView draws no frame while its window is hidden or covered, and it keeps every
 * frame callback asked for meanwhile, with everything the callback closes over, until the window
 * shows again. WebKit has no requestIdleCallback either, so "when idle" code falls back to a frame.
 * Any timer or push handler that asks for a frame while hidden therefore grows the page for as long
 * as the window stays hidden. 2026-11-30: Evan's page sat hidden on the Org page for hours while its
 * JS memory grew from under 100 MB to 2.5 GB; in this fixture the held callbacks grew from 6 to 100
 * in three minutes, nearly all of them auto-animate's position poll of Home's session strip
 * (web/patches/@formkit%2Fauto-animate@0.9.0.patch now skips it while hidden).
 *
 * The page is opened as Evan keeps it (the Org page with Main's and a VP's chats, Home mounted under
 * it, a board of 1,227 tasks), hidden the way WKWebView hides it (visibilityState hidden, no
 * requestIdleCallback, frame callbacks held and never run), then the soak fixture's real push paths
 * replay a quarter hour of the measured push mix. Whatever asks for a frame per tick or per push
 * fails it, whichever component it is: the budget is the few callbacks a page asks for once.
 * Runs in Chromium (the hiding is emulated the same in both engines) and WebKit.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { expect, test } from '@playwright/test'
import { bunRuntime } from '../../helpers/bun-runtime.js'
import { reservePort } from './fixture-port'

/** Frame callbacks the hidden page may hold at the end: the fixed page held 9 throughout. */
const HELD_BUDGET = 25
/**
 * What the hidden page may draw and read over the replay (3 turns, 2,229 session events, 35 task
 * writes, 110 routine pushes). Nothing on it is seen, so what it draws or reads per push is waste:
 * 2026-12-12 the Mac app's page sat hidden on the Org page for an hour, every working chat drew
 * each streamed delta, and a tool result, a turn's end or a routine's push each read the server
 * again; its process grew from about 1.0 to 2.3 GB. Measured in this fixture (Chromium): before,
 * 462 chat history draws, 1,075 commits and 218 requests; after, 25, 767 and 31. A drawer per
 * session event adds about 2,000 commits, a reader per task write or routine push 35 or 110
 * requests: a new one of either fails these (the commit budget leaves room for a loaded runner's batching).
 */
const COMMIT_BUDGET = Number(process.env.PW_HIDDEN_COMMIT_BUDGET ?? 1_300)
const FETCH_BUDGET = Number(process.env.PW_HIDDEN_FETCH_BUDGET ?? 60)
/** The chat draws once a turn (its end reads the history), never per streamed delta. */
const HISTORY_DRAW_BUDGET = Number(process.env.PW_HIDDEN_HISTORY_DRAW_BUDGET ?? 60)
const REPLAY_HOURS = 0.25

interface Fixture { port: number; home: string; leadSessionId: string }
let fixture: Fixture | null = null
let child: ChildProcessWithoutNullStreams | null = null

test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1280, height: 860 } })

test.beforeAll(async () => {
  test.setTimeout(420_000)
  const port = await reservePort()
  let output = ''
  child = spawn(bunRuntime(), ['tests/e2e/browser/page-memory-soak-server.ts'], {
    cwd: process.cwd(),
    // The budgets judge the page with hidden_page_rests on (the user's every_experiment config).
    env: { ...process.env, PW_SOAK_PORT: String(port), PW_SOAK_ORG: '1', PW_SOAK_TASKS: '1227', PW_SOAK_EXPERIMENTS: 'hidden_page_rests' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (c) => { output = `${output}${String(c)}`.slice(-20_000) })
  child.stderr.on('data', (c) => { output = `${output}${String(c)}`.slice(-20_000) })
  fixture = await new Promise<Fixture>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error(`Soak fixture did not start\n${output.slice(-8000)}`)), 400_000)
    const timer = setInterval(() => {
      const match = /SOAK_READY (\{.*\})/.exec(output)
      if (match) { clearInterval(timer); clearTimeout(deadline); resolve(JSON.parse(match[1]!) as Fixture) }
      else if (child!.exitCode !== null) { clearInterval(timer); clearTimeout(deadline); reject(new Error(`Soak fixture exited\n${output.slice(-8000)}`)) }
    }, 250)
  })
})

test.afterAll(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise<void>((resolve) => child!.once('exit', () => resolve()))
    child.kill('SIGTERM')
    const graceful = await Promise.race([exited.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 20_000))])
    if (!graceful) child.kill('SIGKILL')
  }
  for (const dir of fixture ? [fixture.home, `${fixture.home}-web`] : []) await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

async function replay(hours: number): Promise<Record<string, number> | null> {
  const done = path.join(fixture!.home, 'soak-replay-done.json')
  await fs.rm(done, { force: true })
  await fs.writeFile(path.join(fixture!.home, 'soak-replay.json'), JSON.stringify({ hours }))
  const deadline = Date.now() + Math.max(120_000, hours * 8 * 60_000)
  while (Date.now() < deadline) {
    const counts = await fs.readFile(done, 'utf8').then((t) => JSON.parse(t) as Record<string, number>, () => null)
    if (counts) return counts
    await new Promise((r) => setTimeout(r, 1000))
  }
  return null
}

test('the Org page, hidden, holds no more frame callbacks, draws and reads per tick or per push', async ({ page }) => {
  test.setTimeout(30 * 60_000)
  await page.addInitScript(() => {
    // WebKit's shape: no requestIdleCallback, so "when idle" code falls back to a frame.
    try { delete (window as { requestIdleCallback?: unknown }).requestIdleCallback } catch { /* read-only */ }
    ;(window as { requestIdleCallback?: unknown }).requestIdleCallback = undefined
    const held: Array<{ cb: FrameRequestCallback; at: string } | null> = []
    const w = window as unknown as { __heldFrames: typeof held; __hide: () => void }
    w.__heldFrames = held
    w.__hide = () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      // A hidden WKWebView: every frame callback is kept, none runs.
      window.requestAnimationFrame = (cb) => {
        held.push({ cb, at: (new Error().stack ?? '').split('\n').slice(2, 4).join(' <- ').trim() })
        return held.length
      }
      window.cancelAnimationFrame = (id) => { if (id > 0 && id <= held.length) held[id - 1] = null }
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('blur'))
      tally.hiddenAt = { commits: tally.commits, fetches: { ...tally.fetches }, draws: { ...draws } }
    }
    // Every commit React makes, the production build's included (react-dom calls this hook when it is there).
    const tally = { commits: 0, fetches: {} as Record<string, number>, hiddenAt: null as null | { commits: number; fetches: Record<string, number>; draws: Record<string, number> } }
    // The largest components' draws (web/src/utils/render-count.ts).
    const draws: Record<string, number> = {}
    ;(window as unknown as Record<string, unknown>).__walnutRenderCounts = draws
    ;(window as unknown as Record<string, unknown>).__hiddenTally = tally
    ;(window as unknown as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      isDisabled: false, supportsFiber: true, renderers: new Map(),
      inject: () => 1, checkDCE: () => {}, onScheduleFiberRoot: () => {},
      onCommitFiberRoot: () => { tally.commits += 1 }, onCommitFiberUnmount: () => {}, onPostCommitFiberRoot: () => {},
    }
    const realFetch = window.fetch.bind(window)
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const at = new URL(url, location.href).pathname.replace(/\/(sess|t|rt)-soak-[a-z0-9-]+/g, '/<id>')
      tally.fetches[at] = (tally.fetches[at] ?? 0) + 1
      return realFetch(input, init)
    }
  })
  await page.goto(`http://127.0.0.1:${fixture!.port}/org?open=session:${fixture!.leadSessionId}`)
  await expect(page.locator('.session-panel').first()).toBeVisible({ timeout: 90_000 })
  await expect.poll(() => page.locator('.session-panel').count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(2)
  await expect.poll(() => page.locator('.session-msg').count(), { timeout: 60_000 }).toBeGreaterThan(10)

  await page.evaluate(() => (window as unknown as { __hide: () => void }).__hide())
  expect(await page.evaluate(() => document.visibilityState)).toBe('hidden')
  const counts = await replay(REPLAY_HOURS)
  expect(counts, 'the replay finished').not.toBeNull()
  await page.waitForTimeout(5_000)

  const held = await page.evaluate(() => {
    const live = (window as unknown as { __heldFrames: Array<{ at: string } | null> }).__heldFrames.filter(Boolean) as { at: string }[]
    const bySource: Record<string, number> = {}
    for (const h of live) bySource[h.at] = (bySource[h.at] ?? 0) + 1
    return { n: live.length, top: Object.entries(bySource).sort((a, b) => b[1] - a[1]).slice(0, 5) }
  })
  const work = await page.evaluate(() => {
    const w = window as unknown as { __walnutRenderCounts: Record<string, number>; __hiddenTally: { commits: number; fetches: Record<string, number>; hiddenAt: { commits: number; fetches: Record<string, number>; draws: Record<string, number> } } }
    const t = w.__hiddenTally
    const since = (now: Record<string, number>, then: Record<string, number>) => Object.entries(now).map(([k, v]) => [k, v - (then[k] ?? 0)] as const).filter(([, d]) => d > 0).sort((a, b) => b[1] - a[1])
    const fetches = since(t.fetches, t.hiddenAt.fetches)
    const draws = Object.fromEntries(since(w.__walnutRenderCounts, t.hiddenAt.draws))
    return { commits: t.commits - t.hiddenAt.commits, fetchCount: fetches.reduce((n, [, d]) => n + d, 0), fetches, draws }
  })
  console.log(`[hidden-frames] pushes ${JSON.stringify(counts)}; held frame callbacks ${held.n}; commits ${work.commits}; requests ${work.fetchCount} ${JSON.stringify(work.fetches)}; draws ${JSON.stringify(work.draws)}`)
  expect(held.n, `frame callbacks a hidden page holds after ${REPLAY_HOURS} h of pushes; by who asked: ${JSON.stringify(held.top)}`).toBeLessThanOrEqual(HELD_BUDGET)
  expect(work.draws.SessionChatHistory ?? 0, `chat history draws while hidden over ${counts!.turns} turns; draws: ${JSON.stringify(work.draws)}`).toBeLessThanOrEqual(HISTORY_DRAW_BUDGET)
  expect(work.commits, `React commits a hidden page made over ${REPLAY_HOURS} h of pushes; draws: ${JSON.stringify(work.draws)}`).toBeLessThanOrEqual(COMMIT_BUDGET)
  expect(work.fetchCount, `requests a hidden page made over ${REPLAY_HOURS} h of pushes, by path: ${JSON.stringify(work.fetches)}`).toBeLessThanOrEqual(FETCH_BUDGET)
})
