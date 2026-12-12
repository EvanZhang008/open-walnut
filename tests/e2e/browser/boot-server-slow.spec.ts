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
 * A slow server here is one whose answers are HELD until the test lets them go, never one that is
 * late by a clock: "the shell came before any answer" is then true or false whatever the host's
 * speed. (2026-12-12, main's deep test: with answers 8 s late and the shell awaited for 8 s, five
 * tests failed on a CI runner, where one load of the dev mode fixture takes 12 to 14 s by itself.)
 *
 * Each test is one scenario of the sign-in matrix (the D5 cases are sign-in-probe.spec.ts):
 *   signed in + slow       the shell is up before any answer, past the first probe's deadline, and
 *                          (on the built SPA) within a healthy start's time + margin
 *   signed in + down       every request fails: the console stays, no sign-in page
 *   signed out + fast      the stored console goes at the refusal; nothing fetched or cached stays,
 *                          and the next start draws no console at all
 *   signed out + slow      the stored shell shows while the refusal is held, then the sign-in page alone
 *   signed out mid-session the socket closed as signed out: the console goes at once
 *   slow storage + slow    IndexedDB answers after the history's 3 s give-up, the server's answers
 *                          held, the socket closed at once: the stored chat rows still draw before any answer
 *   first run, no answer   the launch logo, its "did not answer" words after 10 s, then the console
 * Run on the built SPA (PW_BUILT_SPA=1 WALNUT_WEB_STATIC_DIR=<dist/web/static>) for the user's numbers:
 * the one comparison of times (a held start's shell against a healthy start's) is made only there.
 * No CI job runs this spec on the built SPA yet; the order checks run wherever it runs.
 */
import { test, expect, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { seedColumns } from './draft-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'

test.use({ viewport: { width: 1440, height: 900 } })
/**
 * The one clock here is the test's own. A wait for something to show asserts no time, so it may
 * take what the test has: a start of the dev mode fixture asks for about 3,200 module files, 12 to
 * 14 s on a CI runner, and on a dev host at load 130 one start took 17 s and another was not done
 * at 60 s. A test makes up to three starts.
 */
const TEST_MS = 300_000
test.setTimeout(TEST_MS)
const SHOWN_MS = TEST_MS
/** The built SPA, whose start times are the user's (the dev mode fixture loads about 1,700 modules a start). */
const BUILT = process.env.PW_BUILT_SPA === '1'
/** A held start may take this much longer than a healthy one to show the shell (two of this host's slow frames). */
const MARGIN_MS = 1_500
/** The request the sign-in probe makes (web/src/api/sign-in-gate.ts). At this width nothing else on a console's
 *  start asks it (the phone layout's resync does, usePhoneResync.ts). */
const PROBE_PATH = '/api/v1/me'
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

type Mode = 'healthy' | 'held' | 'held-closed' | 'down' | 'refuse' | 'refuse-held'

interface SlowServer {
  /** /api answers of the current load that have reached the page. */
  answered: () => number
  /** Times the current load asked the sign-in probe: a second one means the first got no answer by its deadline. */
  probes: () => number
  /** A new load: its answers are held again, and both counts start at zero. */
  hold: () => void
  /** Let every held answer of the current load go, and answer the ones asked from now on. */
  release: () => void
}

/**
 * Every /api request and the socket, as `mode.now` says. `held`: no answer and no socket until the
 * test calls `release` (a server that is slow, for as long as the test needs it to be);
 * `held-closed`: requests held, the socket closed as soon as it opens, as a server that is not up
 * yet; `refuse-held`: held, then refused.
 */
async function serverAs(page: Page, mode: { now: Mode }): Promise<SlowServer> {
  const newGate = () => { let open!: () => void; const opened = new Promise<void>((r) => { open = r }); return { opened, open } }
  let gate = newGate()
  let answered = 0
  let probes = 0
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const m = mode.now
    const mine = gate
    if (new URL(route.request().url()).pathname === PROBE_PATH) probes++
    if (m === 'down') return route.abort('failed')
    if (m === 'held' || m === 'held-closed' || m === 'refuse-held') await mine.opened
    // A request of the load before (its gate was let go by `hold`): its page is gone.
    if (mine !== gate) { await route.fallback().catch(() => {}); return }
    // No answer reaches the page before this line (the fixture's own answer comes after it).
    answered++
    if (m === 'refuse' || m === 'refuse-held') {
      await route.fulfill({ status: 401, contentType: 'application/json', body: NOT_PAIRED }).catch(() => {})
    } else {
      // The next handler (isolateUiPrefs' prefs) or the fixture.
      await route.fallback().catch(() => {})
    }
  })
  await page.routeWebSocket(/\/ws/, (ws) => {
    const m = mode.now
    const mine = gate
    if (m === 'down' || m === 'refuse' || m === 'held-closed') { void ws.close({ code: 1011 }); return }
    // A slow server that refuses: its socket answers when its requests do, with the
    // signed-out close (api/ws.ts WS_SIGNED_OUT), as a server that removed this browser does.
    if (m === 'refuse-held') { void mine.opened.then(() => ws.close({ code: 4401, reason: 'signed out' })).catch(() => {}); return }
    const connect = () => {
      try {
        const server = ws.connectToServer()
        ws.onMessage((msg) => server.send(msg))
        server.onMessage((msg) => ws.send(msg))
      } catch { /* closed meanwhile */ }
    }
    if (m === 'held') void mine.opened.then(connect)
    else connect()
  })
  return {
    answered: () => answered,
    probes: () => probes,
    hold: () => { const before = gate; gate = newGate(); answered = 0; probes = 0; before.open() },
    release: () => gate.open(),
  }
}

const boot = (page: Page) => page.evaluate(() => (window as unknown as { __boot: Record<string, number> }).__boot)

// A failed test says how far its page had come: still loading its code, or loaded and showing neither page.
test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus) return
  const reached = await page.evaluate(() => ({
    boot: (window as unknown as { __boot?: unknown }).__boot,
    consoleEver: (window as unknown as { __consoleEver?: unknown }).__consoleEver,
    signInAnswer: localStorage.getItem('walnut.signInAnswer'),
    readyState: document.readyState,
    filesLoaded: performance.getEntriesByType('resource').length,
    pageMs: Math.round(performance.now()),
  })).catch((error: unknown) => ({ error: String(error) }))
  await info.attach('reached', { body: JSON.stringify(reached), contentType: 'application/json' })
  info.annotations.push({ type: 'reached', description: JSON.stringify(reached) })
})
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
  await expect(page.locator('.main-page-session-column .session-msg').first()).toBeVisible({ timeout: SHOWN_MS })
  await page.waitForTimeout(2_000)
  // Its chats are in IndexedDB before the next start, which draws them from there. Rows on screen
  // are not enough: they can be the first screen's, which is not stored, and the copy made from the
  // full read is written 800 ms after it (history-idb.ts), so a reload before then finds none.
  await expect.poll(() => storedChats(page), { timeout: SHOWN_MS }).toEqual(expect.arrayContaining([...SEEDED]))
  return server
}

test('signed in + slow: every answer held, the shell and the chat column are up before any answer and past the first probe\'s deadline, never the sign-in page', async ({ page }) => {
  const mode = { now: 'healthy' as Mode }
  const server = await returning(page, mode)
  server.hold()
  await page.reload()
  await expect(page.locator('.app-shell .sidebar-link').first()).toBeVisible({ timeout: SHOWN_MS })
  // The page's own frame clock writes the time a frame after the shell shows.
  await expect.poll(async () => (await boot(page)).shell, { timeout: SHOWN_MS }).toBeDefined()
  const healthy = (await boot(page)).shell!

  mode.now = 'held'
  server.hold()
  await page.reload({ waitUntil: 'commit' })
  await expect(page.locator('.main-page-session-column .session-panel').first()).toBeVisible({ timeout: SHOWN_MS })
  expect(server.answered(), 'the shell and its chat column drew with every answer still held').toBe(0)
  await expect.poll(async () => (await boot(page)).shell, { timeout: SHOWN_MS }).toBeDefined()
  const held = await boot(page)
  test.info().annotations.push({ type: 'boot', description: JSON.stringify({ healthyShell: healthy, held, built: BUILT }) })
  // The user's bundle: as soon as a healthy start's. (The dev mode fixture's own load time says nothing of a wait.)
  if (BUILT) expect(held.shell!).toBeLessThanOrEqual(healthy + MARGIN_MS)
  // Past the first probe's deadline: it asked again, still unanswered, and that is never the sign-in page.
  await expect.poll(() => server.probes(), { timeout: SHOWN_MS }).toBeGreaterThanOrEqual(2)
  expect(server.answered()).toBe(0)
  await expect(page.locator('.app-shell')).toHaveCount(1)
  await expect(page.getByTestId('unpaired-notice')).toHaveCount(0)
  expect((await boot(page)).signIn, 'a slow server is never the sign-in page').toBeUndefined()
  // And it fills in when the server answers, with no sign-in page on the way.
  server.release()
  await expect.poll(() => server.answered(), { timeout: SHOWN_MS }).toBeGreaterThan(0)
  await expect(page.locator('.main-page-session-column .session-msg').first()).toBeVisible({ timeout: SHOWN_MS })
  expect((await boot(page)).signIn).toBeUndefined()
})

test('signed in + server down: every request fails, the console stays and no sign-in page shows', async ({ page }) => {
  const mode = { now: 'healthy' as Mode }
  const server = await returning(page, mode)
  mode.now = 'down'
  server.hold()
  await page.reload({ waitUntil: 'commit' })
  await expect(page.locator('.app-shell .sidebar-link').first()).toBeVisible({ timeout: SHOWN_MS })
  // Three probes failed: the first, its retry, and the one after.
  await expect.poll(() => server.probes(), { timeout: SHOWN_MS }).toBeGreaterThanOrEqual(3)
  await expect(page.locator('.app-shell')).toHaveCount(1)
  await expect(page.getByTestId('unpaired-notice')).toHaveCount(0)
})

test('signed out + fast: the stored console goes at the refusal with nothing of it left, and the next start draws none', async ({ page }) => {
  const mode = { now: 'healthy' as Mode }
  await returning(page, mode)
  mode.now = 'refuse'
  await page.reload({ waitUntil: 'commit' })
  await expect(page.getByTestId('unpaired-notice')).toBeVisible({ timeout: SHOWN_MS })
  await expect(page.locator('.app-shell')).toHaveCount(0)
  // Nothing from the IndexedDB cache or the server stays on screen.
  await expect(page.locator('.session-msg, .todo-panel, .session-panel')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('walnut.signInAnswer'))).toBe('sign-in')
  // The next start of this browser: the refusal is its last answer, so no stored console is drawn.
  await page.reload({ waitUntil: 'commit' })
  await expect(page.getByTestId('unpaired-notice')).toBeVisible({ timeout: SHOWN_MS })
  await page.waitForTimeout(1_000)
  expect(await consoleEver(page), 'the console was never drawn on this start').toBe(false)
})

test('signed out + slow: the stored shell shows while the refusal is held, then the sign-in page alone', async ({ page }) => {
  const mode = { now: 'healthy' as Mode }
  const server = await returning(page, mode)
  mode.now = 'refuse-held'
  server.hold()
  await page.reload({ waitUntil: 'commit' })
  await expect(page.locator('.app-shell .sidebar-link').first()).toBeVisible({ timeout: SHOWN_MS })
  // The stored chat rows (IndexedDB) are drawn before the refusal, so their removal below is a real check.
  await expect(page.locator('.main-page-session-column .session-msg').first()).toBeVisible({ timeout: SHOWN_MS })
  expect(server.answered(), 'the stored shell and its rows drew with the refusal still held').toBe(0)
  await expect(page.getByTestId('unpaired-notice')).toHaveCount(0)
  server.release()
  await expect(page.getByTestId('unpaired-notice')).toBeVisible({ timeout: SHOWN_MS })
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
  await expect(page.locator('.main-page-session-column .session-msg').first()).toBeVisible({ timeout: SHOWN_MS })
  // The server's "this browser was removed" close (api/ws.ts WS_SIGNED_OUT).
  for (const ws of sockets) await ws.close({ code: 4401, reason: 'signed out' }).catch(() => {})
  await expect(page.getByTestId('unpaired-notice')).toBeVisible({ timeout: 10_000 })
  await expect(page.locator('.app-shell')).toHaveCount(0)
  await expect(page.locator('.session-msg')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('walnut.signInAnswer'))).toBe('sign-in')
})

test('slow storage + slow server: IndexedDB answers after the history gave up on it, the server\'s answers held, the socket closed at once; the stored chat rows draw before any answer', async ({ page }) => {
  const mode = { now: 'healthy' as Mode }
  const server = await returning(page, mode)
  // Past the history's 3 s give-up on IndexedDB (useSessionHistory.ts IDB_GIVE_UP_MS, counted from
  // the same moment the open starts).
  await page.evaluate(() => localStorage.setItem('pw.historyStorageLateMs', '3500'))
  mode.now = 'held-closed'
  server.hold()
  await page.reload({ waitUntil: 'commit' })
  await expect(page.locator('.main-page-session-column .session-msg').first()).toBeVisible({ timeout: SHOWN_MS })
  const held = await boot(page)
  test.info().annotations.push({ type: 'boot', description: JSON.stringify({ held }) })
  expect(server.answered(), 'the stored rows drew with every answer still held').toBe(0)
  expect(held.signIn).toBeUndefined()
  server.release()
})

test('first run, no stored answer, every answer held: the launch logo with its words, never the sign-in page, then the console', async ({ page }) => {
  const mode = { now: 'held' as Mode }
  await isolateUiPrefs(page)
  await page.addInitScript(PROBE)
  const server = await serverAs(page, mode)
  await page.goto('/', { waitUntil: 'commit' })
  const splash = page.getByTestId('boot-splash')
  await expect(splash).toBeVisible({ timeout: SHOWN_MS })
  // No answer for 10 s (console-boot.ts NO_ANSWER_WORDS_MS): the words under the logo, as the sign-in page would say them.
  await expect.poll(() => splash.getAttribute('data-line'), { timeout: SHOWN_MS }).toBe(NO_ANSWER)
  expect(server.answered()).toBe(0)
  expect(await page.locator('.app-shell').count()).toBe(0)
  // The probe in flight (or the next one) gets its answer: the console, the words gone with the logo.
  server.release()
  await expect(page.locator('.app-shell .sidebar-link').first()).toBeVisible({ timeout: SHOWN_MS })
  expect((await boot(page)).signIn, 'a slow server is never the sign-in page').toBeUndefined()
})
