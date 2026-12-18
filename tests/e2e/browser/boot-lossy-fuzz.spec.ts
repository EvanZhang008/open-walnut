/**
 * Fuzz: the console and a session page opened again and again over a slow link that loses requests
 * (web/src/boot-guard-inline.ts, boot-lost-file.spec.ts for the single cases).
 *
 * Each round is a fresh browser context (nothing cached), every file of the app is late by a random
 * 0 to 600 ms and lost (connection reset) with probability LOSS, and every /api answer is late by
 * 0 to 400 ms. Rounds alternate between opening Home and opening a session from it. A round passes
 * when the page ends on what it was opened for, styled (every stylesheet link has its sheet), and
 * never on React's error boundary or a blank page; a start that lost too much may show the guard's
 * "could not finish loading" screen, whose Try again (with the link still lossy) must then get there.
 *
 * Runs only when asked (it takes minutes and its outcome depends on chance):
 *   WALNUT_BOOT_FUZZ=1 [WALNUT_BOOT_FUZZ_ROUNDS=12] [WALNUT_BOOT_FUZZ_LOSS=0.05] [WALNUT_BOOT_FUZZ_SEED=1]
 * The seed of a failed round is in its error, to run it again.
 */
import { test, expect, type Browser, type Page } from '@playwright/test'
import { openSessionFromTaskSearch } from './home-search-open'

const ON = process.env.WALNUT_BOOT_FUZZ === '1'
const ROUNDS = Number(process.env.WALNUT_BOOT_FUZZ_ROUNDS ?? 12)
const LOSS = Number(process.env.WALNUT_BOOT_FUZZ_LOSS ?? 0.05)
const SEED = Number(process.env.WALNUT_BOOT_FUZZ_SEED ?? Date.now() % 100_000)
const SESSION_ID = 'pw-vscode-session'
const TASK_ID = 'pw-task-vscode'
const SHELL = '.app-shell .sidebar-link'
const ROUND_MS = 150_000

test.use({ viewport: { width: 1440, height: 900 } })
test.setTimeout(ROUNDS * ROUND_MS)

/** mulberry32: a small seeded generator, so a round can be run again by its seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface RoundResult { seed: number; target: 'home' | 'session'; lost: number; loads: number; screen: boolean; ms: number }

async function lossyPage(browser: Browser, baseURL: string, seed: number): Promise<{ page: Page; lost: () => number; loads: () => number; close: () => Promise<void> }> {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  const rand = rng(seed)
  let lost = 0
  let loads = 0
  page.on('request', (r) => { if (r.resourceType() === 'document' && r.frame() === page.mainFrame()) loads++ })
  await page.route(/\/assets\//, async (route) => {
    await new Promise((r) => setTimeout(r, Math.floor(rand() * 600)))
    if (rand() < LOSS) { lost++; return route.abort('connectionreset') }
    return route.continue().catch(() => {})
  })
  await page.route(/\/api\//, async (route) => {
    await new Promise((r) => setTimeout(r, Math.floor(rand() * 400)))
    return route.continue().catch(() => {})
  })
  return { page, lost: () => lost, loads: () => loads, close: () => context.close() }
}

/** Every stylesheet link of the page has its sheet (none failed and left behind), after the retries settle. */
async function allStyled(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
    .filter((l) => !l.sheet).map((l) => l.href))
}

test('the console and a session page come up over a slow lossy link, round after round', async ({ browser, baseURL }) => {
  test.skip(!ON, 'fuzz: run with WALNUT_BOOT_FUZZ=1')
  const results: RoundResult[] = []
  for (let round = 0; round < ROUNDS; round++) {
    const seed = SEED * 1000 + round
    const target = round % 2 === 0 ? 'home' : 'session'
    const started = Date.now()
    const { page, lost, loads, close } = await lossyPage(browser, baseURL!, seed)
    const where = `round ${round} (seed ${seed}, ${target})`
    let screen = false
    try {
      await page.goto('/')
      const shell = page.locator(SHELL).first()
      const failed = page.getByTestId('boot-failed')
      // The console, or the guard's screen; Try again (still lossy) until the console.
      await expect(async () => {
        if (await failed.isVisible()) {
          screen = true
          await failed.getByRole('button', { name: 'Try again' }).click({ timeout: 5_000 })
        }
        await expect(shell).toBeVisible({ timeout: 10_000 })
      }, where).toPass({ timeout: 120_000 })
      await expect(page.getByText('Something went wrong rendering the page.'), where).toHaveCount(0)
      if (target === 'session') {
        const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${SESSION_ID}"]`)
        // A session chunk lost after the start reloads the page (stale-assets.ts); the address keeps the panel.
        await openSessionFromTaskSearch(page, SESSION_ID, TASK_ID, panel, { readyMs: 90_000 })
        await expect(panel.locator('.session-msg').first(), where).toBeVisible({ timeout: 60_000 })
      }
      // Retries settle (500 ms + 1.5 s + 4 s at most each), then nothing is left unstyled.
      await expect.poll(() => allStyled(page), { message: `${where}: stylesheets without their sheet`, timeout: 20_000 }).toEqual([])
      results.push({ seed, target, lost: lost(), loads: loads(), screen, ms: Date.now() - started })
    } finally {
      await close()
    }
  }
  console.log(`boot fuzz (loss ${LOSS}, seed ${SEED}):\n${results.map((r) => JSON.stringify(r)).join('\n')}`)
  const totalLost = results.reduce((n, r) => n + r.lost, 0)
  // The fuzz lost requests at all, or it proved nothing.
  expect(totalLost).toBeGreaterThan(0)
})
