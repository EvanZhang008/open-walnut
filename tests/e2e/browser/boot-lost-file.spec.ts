/**
 * A start that loses one of its files asks again and comes up; one that keeps losing it says so,
 * with Try again (web/src/boot-guard-inline.ts).
 *
 * 2026-12-18: a fresh browser opened the console through an SSH tunnel and one request for
 * `global-styles-*.css` (and one for `SessionTerminal-*.css`) did not come back. Vite's loader
 * rejected the App with "Unable to preload CSS", and the start ended on the error boundary, while
 * the same file fetched a moment later was fine.
 *
 * Each test loses requests for one file of the build the fixture serves (its hashed name matched by
 * prefix), then lets them through:
 *   stylesheet at start    the first two asks for the global stylesheets fail: asked again in place,
 *                          the console comes up styled, the page never reloads
 *   script at start        the first ask for the App chunk fails: the page loads again once and comes up
 *   the page's entry       the first ask for index.html's own module script fails: the same
 *   stylesheet on demand   after the start, the first two asks for KaTeX's stylesheet (loaded the
 *                          first time a note shows math) fail: it loads, applied, with no reload
 *   script on demand       after the start, the first ask for the file viewer's chunk (a file link
 *                          clicked in a session) fails: the page he looks at stays, with the file's
 *                          text, and loads again once he is away from it (nothing typed); the file
 *                          then opens on the next click (stale-assets.ts, since 2026-12-29)
 *   never comes            every ask for the global stylesheets fails: after its reloads the page shows
 *                          "Walnut could not finish loading" and Try again; with the file back, Try
 *                          again brings the console up
 */
import { test, expect, type Browser, type Page, type Route } from '@playwright/test'
import { openSessionFromTaskSearch } from './home-search-open'

test.use({ viewport: { width: 1280, height: 860 } })
test.setTimeout(180_000)

const SHELL = '.app-shell .sidebar-link'
const SHOWN_MS = 60_000

/** A file of the build by its name before the hash: `/assets/<name>-<hash><ext>`. */
const asset = (name: string, ext: '.css' | '.js'): RegExp => new RegExp(`/assets/${name}-[0-9a-f]{12}\\${ext}(\\?.*)?$`)

/** Fails the first `times` requests for the file (Infinity: all of them, until `heal`). */
async function loseFirst(page: Page, file: RegExp, times: number): Promise<{ asked: () => number; heal: () => void }> {
  let asked = 0
  let healed = false
  await page.route(file, async (route: Route) => {
    asked++
    if (!healed && asked <= times) return route.abort('connectionreset')
    return route.continue()
  })
  return { asked: () => asked, heal: () => { healed = true } }
}

/** How many times the page itself was loaded (a reload is one more); `at` holds when each was asked for. */
function countPageLoads(page: Page): (() => number) & { at: number[] } {
  const at: number[] = []
  page.on('request', (r) => { if (r.resourceType() === 'document' && r.frame() === page.mainFrame()) at.push(Date.now()) })
  return Object.assign(() => at.length, { at })
}

/** The page's own module script (index.html's entry), exactly; skips on the dev server, which has no hashed chunks. */
async function builtOrSkip(page: Page): Promise<RegExp> {
  const html = await (await page.request.get('/')).text()
  const entry = /<script type="module"[^>]*src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1]
  // The specs run on a build unless PW_DEV_SPA=1 (test-spa.ts): there, no entry is a broken fixture, never a skip.
  if (process.env.PW_DEV_SPA !== '1') expect(entry, 'the built page names its entry script').toBeTruthy()
  test.skip(!entry, 'needs the built SPA: the dev server has no hashed chunks')
  return new RegExp(`${entry!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
}

/** The rule of global.css that gives every scrollbar its 6 px track (styles/global-styles.ts). */
async function globalStylesApplied(page: Page): Promise<boolean> {
  return page.evaluate(() => [...document.styleSheets].some((s) => {
    try { return /global-styles-/.test(s.href ?? '') && s.cssRules.length > 0 } catch { return false }
  }))
}

/** The page's stylesheet links in document order, by their names before the hash. */
async function stylesheetOrder(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
    .map((l) => /\/assets\/(.+)-[0-9a-f]{12}\.css/.exec(l.href)?.[1] ?? l.href))
}

test('a start whose global and App stylesheets are lost twice asks again in place and comes up styled, in the same order, with no reload', async ({ page, browser, baseURL }) => {
  await builtOrSkip(page)
  // The order a start with nothing lost gives its stylesheets (the cascade's), from a page of its own.
  const context = await browser.newContext({ baseURL })
  const healthy = await context.newPage()
  await healthy.goto('/')
  await expect(healthy.locator(SHELL).first()).toBeVisible({ timeout: SHOWN_MS })
  const expected = await stylesheetOrder(healthy)
  await context.close()
  expect(expected.indexOf('App')).toBeGreaterThanOrEqual(0)
  expect(expected.indexOf('global-styles')).toBeGreaterThan(expected.indexOf('App'))

  const loads = countPageLoads(page)
  const lostGlobal = await loseFirst(page, asset('global-styles', '.css'), 2)
  const lostApp = await loseFirst(page, asset('App', '.css'), 2)
  await page.goto('/')
  await expect(page.locator(SHELL).first()).toBeVisible({ timeout: SHOWN_MS })
  expect(lostGlobal.asked()).toBeGreaterThanOrEqual(3)
  expect(lostApp.asked()).toBeGreaterThanOrEqual(3)
  expect(await globalStylesApplied(page)).toBe(true)
  // Each retry took its failed link's place: the cascade keeps the order a healthy start has.
  expect(await stylesheetOrder(page)).toEqual(expected)
  expect(await page.locator('link[data-walnut-retry]').count()).toBeGreaterThanOrEqual(2)
  expect(loads()).toBe(1)
  await expect(page.getByTestId('boot-failed')).toHaveCount(0)
})

test('a start whose App chunk is lost once loads the page again and comes up', async ({ page }) => {
  await builtOrSkip(page)
  const loads = countPageLoads(page)
  let reloadSaid = 0
  const said: string[] = []
  // When each file of the page came in, to tell a file still downloading from one that is in.
  const finishedAt = new Map<string, number>()
  page.on('requestfinished', (r) => { if (!finishedAt.has(r.url())) finishedAt.set(r.url(), Date.now()) })
  const waitedForArrived: string[] = []
  page.on('console', (m) => {
    const text = m.text()
    if (text.startsWith('[boot]')) said.push(text.slice(0, 600))
    if (!reloadSaid && text.startsWith('[boot] loading the page again')) reloadSaid = Date.now()
    const waiting = /^\[boot\] waiting for files still loading: (.*)$/.exec(text)
    // In before the guard said it would reload (its wait comes after): it heard that file's end.
    if (waiting) for (const href of waiting[1]!.split(' ')) if (reloadSaid && (finishedAt.get(href) ?? Infinity) <= reloadSaid) waitedForArrived.push(href)
  })
  const lost = await loseFirst(page, asset('App', '.js'), 1)
  await page.goto('/')
  await expect(page.locator(SHELL).first()).toBeVisible({ timeout: SHOWN_MS })
  expect(lost.asked()).toBeGreaterThanOrEqual(2)
  expect(loads()).toBe(2)
  // The guard's reload, after its 1 s wait: not the stale-build recovery's at once, which spent
  // every try of a lossy link within a second.
  expect(loads.at[1]! - loads.at[0]!).toBeGreaterThanOrEqual(900)
  // Before it, the guard waits only for files still downloading (a lost one's error may be late),
  // never for one that is in (2026-12-18 review: a load listener on the window heard nothing, and
  // every reload sat 3 s more). How long the downloads take is the machine's: no time is held.
  expect(reloadSaid).toBeGreaterThan(0)
  expect(waitedForArrived, `the guard's lines:\n${said.join('\n')}`).toEqual([])
  await expect(page.getByTestId('boot-failed')).toHaveCount(0)
})

test('a start whose entry script is lost once loads the page again and comes up', async ({ page }) => {
  const entry = await builtOrSkip(page)
  const loads = countPageLoads(page)
  const lost = await loseFirst(page, entry, 1)
  await page.goto('/')
  await expect(page.locator(SHELL).first()).toBeVisible({ timeout: SHOWN_MS })
  expect(lost.asked()).toBeGreaterThanOrEqual(2)
  expect(loads()).toBe(2)
})

const SESSION_ID = 'pw-vscode-session'
const TASK_ID = 'pw-task-vscode'
const sessionPanel = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${SESSION_ID}"]`)

/** Opens the session's `lazy-grammar.go` link: the file viewer is a chunk (and stylesheet) of its own, asked for at the click. */
async function openTheGoFile(page: Page): Promise<void> {
  const panel = sessionPanel(page)
  await openSessionFromTaskSearch(page, SESSION_ID, TASK_ID, panel, { readyMs: SHOWN_MS })
  await expect(async () => {
    if (await panel.getByText('LAZY_GRAMMAR_MARKER').isVisible()) return
    await panel.locator('a.file-link', { hasText: 'lazy-grammar.go' }).first().click({ timeout: 10_000 })
    await expect(panel.getByText('LAZY_GRAMMAR_MARKER')).toBeVisible({ timeout: 20_000 })
  }).toPass({ timeout: SHOWN_MS })
}

/**
 * The files the console asks for only at that click, none of its start's: found in a page of its
 * own, so the test follows whatever the build splits off.
 */
async function filesOfTheClick(browser: Browser, baseURL: string): Promise<{ css: string[]; js: string[] }> {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 860 } })
  try {
    const page = await context.newPage()
    const asked: string[] = []
    let on = false
    page.on('request', (r) => { const m = /\/assets\/([A-Za-z0-9_.-]+)$/.exec(new URL(r.url()).pathname); if (m && on) asked.push(m[1]!) })
    await page.goto('/')
    await openSessionFromTaskSearch(page, SESSION_ID, TASK_ID, sessionPanel(page), { readyMs: SHOWN_MS })
    await page.waitForLoadState('networkidle')
    on = true
    await openTheGoFile(page)
    await page.waitForLoadState('networkidle')
    // Whole file names, hash and all: many chunks share a name (two dozen `index-*.js`).
    const out = { css: asked.filter((f) => f.endsWith('.css')), js: asked.filter((f) => f.endsWith('.js')) }
    console.log('files asked for at the click', JSON.stringify(out))
    return out
  } finally {
    await context.close()
  }
}

test('a stylesheet asked for after the start and lost twice is asked again in place, with no reload', async ({ page }) => {
  // KaTeX's stylesheet: a chunk of its own, asked for only when a note first shows math
  // (components/notes/extensions/math-katex.ts), through the same loader as every lazy chunk.
  await builtOrSkip(page)
  const loads = countPageLoads(page)
  await page.goto('/')
  await expect(page.locator(SHELL).first()).toBeVisible({ timeout: SHOWN_MS })
  const lost = await loseFirst(page, asset('katex', '.css'), 2)
  const loaded = await page.evaluate(async () => {
    const math = await window.__walnutPageModules!['/src/components/notes/extensions/math-katex.ts']()
    return math.loadMath()
  })
  expect(loaded).toBe(true)
  await expect.poll(() => page.evaluate(() => [...document.styleSheets].some((s) => {
    try { return /\/assets\/katex-/.test(s.href ?? '') && s.cssRules.length > 0 } catch { return false }
  })), { timeout: SHOWN_MS, message: 'katex.css applied' }).toBe(true)
  expect(lost.asked()).toBeGreaterThanOrEqual(3)
  expect(loads()).toBe(1)
})

test('a file opened after the start whose chunk is lost once leaves the page he looks at, loads it again once hidden, then opens', async ({ page, browser, baseURL }) => {
  await builtOrSkip(page)
  const { js } = await filesOfTheClick(browser, baseURL!)
  expect(js.length, 'opening the file asks for a chunk of its own').toBeGreaterThan(0)
  const loads = countPageLoads(page)
  await page.goto('/')
  await openSessionFromTaskSearch(page, SESSION_ID, TASK_ID, sessionPanel(page), { readyMs: SHOWN_MS })
  const lost = await loseFirst(page, new RegExp(`/assets/${js[0]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), 1)
  // The file's text shows at once; its Go grammar is the lost chunk. The recovery puts the page's load
  // off while he looks at it, and says so in the log.
  const putOff = page.waitForEvent('console', { predicate: (m) => /\[assets\] .*failed to load.*deferred: ?true/.test(m.text()), timeout: SHOWN_MS })
  await openTheGoFile(page)
  await putOff
  expect(loads(), 'the page he looks at is not loaded again').toBe(1)
  await expect(sessionPanel(page).getByText('LAZY_GRAMMAR_MARKER')).toBeVisible()
  // Away from it, with nothing typed, the recovery's next look (stale-assets.ts RETRY_MS) loads it again, and the file opens with its grammar.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => loads(), { timeout: SHOWN_MS, message: 'the hidden page loaded again' }).toBe(2)
  await openTheGoFile(page)
  // The reloaded page gets the chunk (WebKit keeps a failed one failed across a reload unless it was
  // asked for past the cache first, boot-guard-inline.ts).
  const chunk = new URL(`/assets/${js[0]!}`, page.url()).href
  // A module script of that address goes through the page's module map, as the app's own import does.
  const asModule = (u: string) => new Promise<string>((done) => {
    const s = document.createElement('script')
    s.type = 'module'
    s.onload = () => done('loaded')
    s.onerror = () => done('failed')
    s.src = u
    document.head.append(s)
  })
  await expect.poll(() => page.evaluate(asModule, chunk), { timeout: SHOWN_MS }).toBe('loaded')
  expect(lost.asked()).toBeGreaterThanOrEqual(2)
  expect(loads()).toBe(2)
})

test('a start that never gets its stylesheet says so with Try again, which brings the console up once the file is back', async ({ page }) => {
  await builtOrSkip(page)
  const loads = countPageLoads(page)
  const lost = await loseFirst(page, asset('global-styles', '.css'), Infinity)
  await page.goto('/')
  const failed = page.getByTestId('boot-failed')
  await expect(failed).toBeVisible({ timeout: 120_000 })
  await expect(failed).toContainText('Walnut could not finish loading.')
  await expect(failed).toContainText('Part of the app did not download. Check the connection, then try again.')
  await page.screenshot({ path: test.info().outputPath('boot-failed.png') })
  // The start's three reloads, then the screen: never a loop.
  expect(loads()).toBe(4)
  await expect(page.locator(SHELL)).toHaveCount(0)
  lost.heal()
  await failed.getByRole('button', { name: 'Try again' }).click()
  await expect(page.locator(SHELL).first()).toBeVisible({ timeout: SHOWN_MS })
  expect(await globalStylesApplied(page)).toBe(true)
  await expect(page.getByTestId('boot-failed')).toHaveCount(0)
  expect(loads()).toBe(5)
})
