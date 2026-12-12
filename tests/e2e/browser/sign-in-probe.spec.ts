/**
 * Spec D5 (C87), as amended 2026-12-12: a sign-in probe that gets no answer (GET /api/v1/me
 * aborted, as on a slow cell network, while the Mac sleeps or its server stalls) is never read as
 * "signed out". The page keeps what this browser's last answer said (web/src/console-boot.ts):
 *   - last answer a refusal: the sign-in page with a line that says Walnut did not answer and a
 *     44 px Try again, never a half drawn console; the next answer decides;
 *   - no answer ever (a fresh browser): the launch logo, with the same words under it once it has
 *     waited 10 s, no sign-in form, no console; the first 200 boots the console, also without a tap.
 * (A browser last signed in mounts the console at once: boot-server-slow.spec.ts.)
 * iPhone 15 in the project's engine.
 */
import { devices, expect, test, type Page } from '@playwright/test'

const PHONE = devices['iPhone 15']
const NETWORK = 'Walnut did not answer. Check the connection, then try again.'

test.setTimeout(120_000)

function pageOptions() {
  const { defaultBrowserType: _engine, ...iphone } = PHONE
  return { ...iphone, baseURL: test.info().project.use.baseURL }
}

type Probe = 'abort' | 'refuse' | 'pass'

/** The token-less probe answered as the test says; every other request goes through. */
async function probeAs(page: Page, state: { mode: Probe }): Promise<void> {
  await page.route((url) => url.pathname === '/api/v1/me', (route) => {
    if (route.request().headers()['authorization']) return route.continue()
    if (state.mode === 'abort') return route.abort('failed')
    if (state.mode === 'refuse') return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'not paired', code: 'not_paired' }) })
    return route.continue()
  })
}

test('D5: a browser last refused gets, with no answer, the sign-in page with Try again and no console; the next refusal is the plain page', async ({ browser }) => {
  const ctx = await browser.newContext(pageOptions())
  const page = await ctx.newPage()
  const state = { mode: 'refuse' as Probe }
  await probeAs(page, state)
  // The start before: refused, so this browser's last answer is the sign-in page.
  await page.goto('/')
  await expect(page.getByTestId('unpaired-notice')).toBeVisible({ timeout: 60_000 })
  state.mode = 'abort'
  await page.reload()
  await expect(page.getByTestId('unpaired-probe-error')).toHaveText(NETWORK, { timeout: 60_000 })
  const retry = page.getByTestId('unpaired-probe-retry')
  const box = (await retry.boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(44)
  expect(await page.locator('.app-shell').count()).toBe(0)
  await page.screenshot({ path: `/tmp/mobile-web/sign-in-probe-${page.context().browser()?.browserType().name()}.png` })
  state.mode = 'refuse'
  await retry.tap()
  await expect(page.getByTestId('unpaired-probe-error')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByTestId('unpaired-notice')).toBeVisible()
  expect(await page.locator('.app-shell').count()).toBe(0)
  await ctx.close()
})

test('D5: a fresh browser with no answer keeps the launch logo and its words, never the sign-in page; the first 200 boots the console once', async ({ browser }) => {
  const ctx = await browser.newContext(pageOptions())
  const page = await ctx.newPage()
  const state = { mode: 'abort' as Probe }
  await probeAs(page, state)
  await page.goto('/')
  const splash = page.getByTestId('boot-splash')
  await expect.poll(() => splash.getAttribute('data-line'), { timeout: 30_000 }).toBe(NETWORK)
  await expect(splash).toBeVisible()
  await expect(page.getByTestId('unpaired-notice')).toHaveCount(0)
  expect(await page.locator('.app-shell').count()).toBe(0)
  state.mode = 'pass'
  await expect(page.locator('.app-shell')).toHaveCount(1, { timeout: 60_000 })
  await expect(page.getByTestId('unpaired-notice')).toHaveCount(0)
  await page.waitForTimeout(5_000)
  expect(await page.locator('.app-shell').count()).toBe(1)
  await ctx.close()
})
