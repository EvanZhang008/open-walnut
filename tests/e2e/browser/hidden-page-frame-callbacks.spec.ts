/**
 * A hidden page holds no growing pile of frame callbacks (requestAnimationFrame).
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
    env: { ...process.env, PW_SOAK_PORT: String(port), PW_SOAK_ORG: '1', PW_SOAK_TASKS: '1227' },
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

test('the Org page, hidden, holds no more frame callbacks per tick or per push', async ({ page }) => {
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
  console.log(`[hidden-frames] pushes ${JSON.stringify(counts)}; held frame callbacks ${held.n}`)
  expect(held.n, `frame callbacks a hidden page holds after ${REPLAY_HOURS} h of pushes; by who asked: ${JSON.stringify(held.top)}`).toBeLessThanOrEqual(HELD_BUDGET)
})
