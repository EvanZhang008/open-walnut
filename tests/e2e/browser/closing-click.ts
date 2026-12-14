/**
 * A click on a key whose own handler closes its window.
 *
 * The handler answers and then closes the window, so the close can land while Playwright
 * still waits for the click's answer; the click then rejects with "Target page, context or
 * browser has been closed" although the key was pressed. This helper presses the key and
 * requires the window to close: a click that fails while the window stays open still fails.
 */
import type { Page } from '@playwright/test'

export async function clickThatCloses(w: Page, testId: string, timeout = 15_000): Promise<void> {
  const closed = w.waitForEvent('close', { timeout })
  const [clicked] = await Promise.allSettled([w.getByTestId(testId).click(), closed])
  if (clicked.status === 'rejected' && !w.isClosed()) throw clicked.reason
  await closed
}
