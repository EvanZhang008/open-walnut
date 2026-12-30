/** He leaves the page and comes back to it, as the page itself hears it. */
import type { Page } from '@playwright/test'

/**
 * He switches away and comes back: the page hidden and the window blurred, `between` (what happens
 * while he is away), then the page shown and the window focused again.
 */
export async function awayAndBack(page: Page, between: () => Promise<void> = async () => {}): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('blur'))
  })
  await between()
  await page.waitForTimeout(400)
  await page.evaluate(() => {
    delete (document as unknown as Record<string, unknown>).visibilityState
    delete (document as unknown as Record<string, unknown>).hidden
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
}
