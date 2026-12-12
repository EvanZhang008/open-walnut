/**
 * A start never waits on the server for its first paint, and a slow server is never "Sign in to
 * Walnut" (web/src/console-boot.ts).
 *
 * 2026-12-12: the Mac app opened right after a wake from hibernate with the server stalling for
 * seconds; the window held the launch logo for 34 s. Measured on the built SPA with every /api and
 * /ws answer 8 s late: the page never reached the console (the sign-in probe's 5 s deadline turned
 * into "Sign in to Walnut / Walnut did not answer", asked again with the same deadline forever),
 * in Chromium and WebKit.
 *
 * Each test is one scenario of the sign-in matrix (the D5 cases are sign-in-probe.spec.ts):
 *   signed in + slow       the shell is up before any answer, within a healthy start's time + margin
 *   signed in + down       every request fails: the console stays, no sign-in page
 *   signed out + fast      the stored console goes at the refusal; nothing fetched or cached stays,
 *                          and the next start draws no console at all
 *   signed out + slow      the stored shell shows until the refusal 8 s in, then the sign-in page alone
 *   signed out mid-session the socket closed as signed out: the console goes at once
 *   slow storage + slow    IndexedDB answers after the history's 3 s give-up, the server 8 s in, the
 *                          socket closed at once: the stored chat rows still draw before any answer
 *   first run, no answer   the launch logo, its "did not answer" words after 10 s, then the console
 * Run on the built SPA (PW_BUILT_SPA=1 WALNUT_WEB_STATIC_DIR=<dist/web/static>) for the user's numbers.
 */
import { test, expect, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { seedColumns } from './draft-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'

test.use({ viewport: { width: 1440, height: 900 } })
test.setTimeout(180_000)

const LATE_MS = 8_000
/** A late start may take this much longer than a healthy one to show the shell (two of this host's slow frames). */
const MARGIN_MS = 1_500
const NO_ANSWER = 'Walnut did not answer. Check the connection, then try again.'
const NOT_PAIRED = JSON.stringify({ error: 'not paired', code: 'not_paired' })

/** Times in the page (ms from navigation): the first frame each part of the start was on screen. */
const PROBE = () => {
  const w = window as unknown as { __boot: Record<string, number>; __consoleEver: boolean }
  w.__boot = {}
  w.__consoleEver = false
  const at = (k: string) => { if (w.__boot[k] === undefined) w.__boot[k] = Math.round(performance.now()) }
  const shown = (sel: string) => { const el = document.querySelector<HTMLElement>(sel); return !!el && el.getClientRects().length > 0 }
  new MutationObserver(() => { if (document.querySelector('.app-shell')) w.__consoleEver = true }).observe(document, { childList: true, subtree: true })
  const tick = () => {
    if (shown('.app-shell .sidebar-link')) at('shell')
    if (shown('.main-page-session-column .session-panel')) at('column')
    if (shown('.main-page-session-column .session-msg')) at('chatRow')
    if (shown('[data-testid="unpaired-notice"]')) at('signIn')
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

type Mode = 'healthy' | 'late' | 'late-closed' | 'down' | 'refuse' | 'refuse-late'

/**
 * Every /api request and the socket, as `mode.now` says (`late-closed`: requests late, the socket
 * closed as soon as it opens, as a server that is not up yet). `firstAnswerAt`: the earliest any /api
 * answer of the current load could reach the page (ms after its navigation), so a test can show
 * the shell came before it.
 */
async function serverAs(page: Page, mode: { now: Mode }): Promise<{ firstAnswerAt: () => number | null; reset: () => void }> {
  let navAt = Date.now()
  let firstAnswer: number | null = null
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const m = mode.now
    if (m === 'down') return route.abort('failed')
    if (m === 'late' || m === 'late-closed' || m === 'refuse-late') await new Promise((r) => setTimeout(r, LATE_MS))
    // No answer reaches the page before this moment (the fixture's own answer comes after it).
    if (firstAnswer === null) firstAnswer = Date.now() - navAt
    if (m === 'refuse' || m === 'refuse-late') {
      await route.fulfill({ status: 401, contentType: 'application/json', body: NOT_PAIRED }).catch(() => {})
    } else {
      // The next handler (isolateUiPrefs' prefs) or the fixture.
      await route.fallback().catch(() => {})
    }
  })
  await page.routeWebSocket(/\/ws/, (ws) => {
    const m = mode.now
    if (m === 'down' || m === 'refuse' || m === 'late-closed') { void ws.close({ code: 1011 }); return }
    // A slow server that refuses: its socket answers as late as its requests, with the
    // signed-out close (api/ws.ts WS_SIGNED_OUT), as a server that removed this browser does.
    if (m === 'refuse-late') { setTimeout(() => { void ws.close({ code: 4401, reason: 'signed out' }).catch(() => {}) }, LATE_MS); return }
    setTimeout(() => {
      try {
        const server = ws.connectToServer()
        ws.onMessage((msg) => server.send(msg))
        server.onMessage((msg) => ws.send(msg))
      } catch { /* closed meanwhile */ }
    }, m === 'late' ? LATE_MS : 0)
  })
  return { firstAnswerAt: () => firstAnswer, reset: () => { navAt = Date.now(); firstAnswer = null } }
}

const boot = (page: Page) => page.evaluate(() => (window as unknown as { __boot: Record<string, number> }).__boot)
const consoleEver = (page: Page) => page.evaluate(() => (window as unknown as { __consoleEver: boolean }).__consoleEver)
const SEEDED = HEAVY_HOME_SESSIONS.slice(0, 2)

/** The sessions whose history this browser holds in IndexedDB (web/src/cache/history-idb.ts). */
const storedChats = (page: Page) => page.evaluate(() => new Promise<string[]>((resolve) => {
  const req = indexedDB.open('walnut-history-cache')
  req.onerror = () => resolve([])
  req.onsuccess = () => {
    const db = req.result
    try {
      const keys = db.transaction('history', 'readonly').objectStore('history').getAllKeys()
      keys.onsuccess = () => { db.close(); resolve((keys.result as string[]).sort()) }
      keys.onerror = () => { db.close(); resolve([]) }
    } catch { db.close(); resolve([]) }
  }
}))

/**
 * The next load's IndexedDB opens for the history copies answer this much later than the browser
 * gives them (a storage open that is slow at boot: WebKit's took 3.06 s on this host).
 */
const LATE_STORAGE = () => {
  const ms = Number(localStorage.getItem('pw.historyStorageLateMs') ?? 0)
  if (!ms) return
  const open = IDBFactory.prototype.open
  IDBFactory.prototype.open = function (this: IDBFactory, name: string, version?: number) {
    const req = open.call(this, name, version)
    if (!name.startsWith('walnut-history-cache')) return req
    const late: Record<string, unknown> = { onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null }
    Object.defineProperty(late, 'result', { get: () => req.result })
    Object.defineProperty(late, 'error', { get: () => req.error })
    const call = (k: string, e: Event) => (late[k] as ((e: Event) => void) | null)?.(e)
    req.onupgradeneeded = (e) => call('onupgradeneeded', e)
    req.onsuccess = (e) => { setTimeout(() => call('onsuccess', e), ms) }
    req.onerror = (e) => call('onerror', e)
    req.onblocked = (e) => call('onblocked', e)
    return late as unknown as IDBOpenDBRequest
  }
}

async function returning(page: Page, mode: { now: Mode }) {
  await isolateUiPrefs(page)
  await seedColumns(page, SEEDED)
  await page.addInitScript(PROBE)
  await page.addInitScript(LATE_STORAGE)
  const server = await serverAs(page, mode)
  // The run before: a healthy start that leaves its sign-in answer, prefs and cached chats.
  await page.goto('/')
  await expect(page.locator('.main-page-session-column .session-msg').first()).toBeVisible({ timeout: 60_000 })
  await page.waitForTimeout(2_000)
  // Its chats are in IndexedDB before the next start, which draws them from there. Rows on screen
  // are not enough: they can be the first screen's, which is not stored, and the copy made from the
  // full read is written 800 ms after it (history-idb.ts), so a reload before then finds none.
  await expect.poll(() => storedChats(page), { timeout: 30_000 }).toEqual(expect.arrayContaining([...SEEDED]))
  return server
}

test('signed in + slow: every answer 8 s late, the shell is up before the first answer and as soon as a healthy start\'s', async ({ page }) => {
  const mode = { now: 'healthy' as Mode }
  const server = await returning(page, mode)
  server.reset()
  await page.reload()
  await expect(page.locator('.app-shell .sidebar-link').first()).toBeVisible({ timeout: 30_000 })
  const healthy = (await boot(page)).shell!

  mode.now = 'late'
  server.reset()
  await page.reload({ waitUntil: 'commit' })
  await expect(page.locator('.main-page-session-column .session-panel').first()).toBeVisible({ timeout: LATE_MS })
  const late = await boot(page)
  const answered = server.firstAnswerAt()
  test.info().annotations.push({ type: 'boot', description: JSON.stringify({ healthyShell: healthy, late, firstAnswerAt: answered }) })
  expect(late.shell, 'the shell drew').toBeDefined()
  expect(answered === null || answered > late.shell!, `the shell (${late.shell} ms) came before any answer (${answered} ms)`).toBe(true)
  expect(late.shell!).toBeLessThanOrEqual(healthy + MARGIN_MS)
  expect(late.signIn, 'a slow server is never the sign-in page').toBeUndefined()
  // And it fills in when the server answers, with no sign-in page on the way.
  await expect(page.locator('.main-page-session-column .session-msg').first()).toBeVisible({ timeout: 30_000 })
  expect((await boot(page)).signIn).toBeUndefined()
})

test('signed in + server down: every request fails, the console stays and no sign-in page shows', async ({ page }) => {
  const mode = { now: 'healthy' as Mode }
  await returning(page, mode)
  mode.now = 'down'
  await page.reload({ waitUntil: 'commit' })
  await expect(page.locator('.app-shell .sidebar-link').first()).toBeVisible({ timeout: 15_000 })
  // Past the first probe's deadline and its retry.
  await page.waitForTimeout(12_000)
  await expect(page.locator('.app-shell')).toHaveCount(1)
  await expect(page.getByTestId('unpaired-notice')).toHaveCount(0)
})

test('signed out + fast: the stored console goes at the refusal with nothing of it left, and the next start draws none', async ({ page }) => {
  const mode = { now: 'healthy' as Mode }
  await returning(page, mode)
  mode.now = 'refuse'
  await page.reload({ waitUntil: 'commit' })
  await expect(page.getByTestId('unpaired-notice')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('.app-shell')).toHaveCount(0)
  // Nothing from the IndexedDB cache or the server stays on screen.
  await expect(page.locator('.session-msg, .todo-panel, .session-panel')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('walnut.signInAnswer'))).toBe('sign-in')
  // The next start of this browser: the refusal is its last answer, so no stored console is drawn.
  await page.reload({ waitUntil: 'commit' })
  await expect(page.getByTestId('unpaired-notice')).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(1_000)
  expect(await consoleEver(page), 'the console was never drawn on this start').toBe(false)
})

test('signed out + slow: the stored shell shows until the refusal 8 s in, then the sign-in page alone', async ({ page }) => {
  const mode = { now: 'healthy' as Mode }
  await returning(page, mode)
  mode.now = 'refuse-late'
  await page.reload({ waitUntil: 'commit' })
  await expect(page.locator('.app-shell .sidebar-link').first()).toBeVisible({ timeout: LATE_MS })
  // The stored chat rows (IndexedDB) are drawn before the refusal, so their removal below is a real check.
  await expect(page.locator('.main-page-session-column .session-msg').first()).toBeVisible({ timeout: LATE_MS })
  await expect(page.getByTestId('unpaired-notice')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('.app-shell')).toHaveCount(0)
  await expect(page.locator('.session-msg, .todo-panel, .session-panel')).toHaveCount(0)
})

test('signed out mid-session: the socket closed as signed out takes the console down at once', async ({ page }) => {
  await isolateUiPrefs(page)
  await seedColumns(page, HEAVY_HOME_SESSIONS.slice(0, 1))
  const sockets: Array<{ close: (o: { code: number; reason?: string }) => Promise<void> }> = []
  await page.routeWebSocket(/\/ws/, (ws) => {
    sockets.push(ws)
    const server = ws.connectToServer()
    ws.onMessage((msg) => server.send(msg))
    server.onMessage((msg) => ws.send(msg))
  })
  await page.goto('/')
  await expect(page.locator('.main-page-session-column .session-msg').first()).toBeVisible({ timeout: 60_000 })
  // The server's "this browser was removed" close (api/ws.ts WS_SIGNED_OUT).
  for (const ws of sockets) await ws.close({ code: 4401, reason: 'signed out' }).catch(() => {})
  await expect(page.getByTestId('unpaired-notice')).toBeVisible({ timeout: 10_000 })
  await expect(page.locator('.app-shell')).toHaveCount(0)
  await expect(page.locator('.session-msg')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('walnut.signInAnswer'))).toBe('sign-in')
})

test('slow storage + slow server: IndexedDB answers after the history gave up on it, the server 8 s in, the socket closed at once; the stored chat rows draw before any answer', async ({ page }) => {
  const mode = { now: 'healthy' as Mode }
  const server = await returning(page, mode)
  // Past the history's 3 s give-up on IndexedDB (useSessionHistory.ts IDB_GIVE_UP_MS, counted from
  // the same moment the open starts), well before the server's 8 s.
  await page.evaluate(() => localStorage.setItem('pw.historyStorageLateMs', '3500'))
  mode.now = 'late-closed'
  server.reset()
  await page.reload({ waitUntil: 'commit' })
  await expect(page.locator('.main-page-session-column .session-msg').first()).toBeVisible({ timeout: LATE_MS })
  const late = await boot(page)
  const answered = server.firstAnswerAt()
  test.info().annotations.push({ type: 'boot', description: JSON.stringify({ late, firstAnswerAt: answered }) })
  expect(answered === null || answered > late.chatRow!, `the stored rows (${late.chatRow} ms) came before any answer (${answered} ms)`).toBe(true)
  expect(late.signIn).toBeUndefined()
})

test('first run, no stored answer, every answer 8 s late: the launch logo with its words, never the sign-in page, then the console', async ({ page }) => {
  const mode = { now: 'late' as Mode }
  await isolateUiPrefs(page)
  await page.addInitScript(PROBE)
  await serverAs(page, mode)
  await page.goto('/', { waitUntil: 'commit' })
  const splash = page.getByTestId('boot-splash')
  await expect(splash).toBeVisible()
  // No answer for 10 s: the words under the logo, as the sign-in page would say them.
  await expect.poll(() => splash.getAttribute('data-line'), { timeout: 15_000 }).toBe(NO_ANSWER)
  expect(await page.locator('.app-shell').count()).toBe(0)
  // The second probe (10 s deadline) gets the 8 s answer: the console, the words gone with the logo.
  await expect(page.locator('.app-shell .sidebar-link').first()).toBeVisible({ timeout: 40_000 })
  expect((await boot(page)).signIn, 'a slow server is never the sign-in page').toBeUndefined()
})
