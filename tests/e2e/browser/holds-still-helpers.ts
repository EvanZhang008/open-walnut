/** What must not change, read frame after frame: a look after a fixed wait misses what moved and came back, and says nothing on a slow page. */
import type { Page } from '@playwright/test'

/** `check` holds at every frame it can be read in for `ms`; its first failure ends the test there. */
export async function holdsStill(page: Page, check: () => Promise<void>, ms = 500): Promise<void> {
  const until = Date.now() + ms
  do {
    await check()
    await page.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => done()) }))
  } while (Date.now() < until)
}
