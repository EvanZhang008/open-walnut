/** Geometry of the one-row top of a chat (top-thread-row.spec.ts): where its parts stand and what they take. */
import { expect, type Locator, type Page } from '@playwright/test'

export const scrollOf = (hist: Locator) => hist.evaluate((el) => Math.round(el.scrollTop))
export const heightOf = (el: Locator) => el.evaluate((e) => Math.round(e.getBoundingClientRect().height))

/** Scrolls the chat up from its end with the wheel, as he reads an older reply. */
export async function readHigher(page: Page, hist: Locator): Promise<void> {
  await hist.hover()
  await page.mouse.wheel(0, 20_000)
  await page.waitForTimeout(300)
  await page.mouse.wheel(0, -500)
  await page.waitForTimeout(700)
}

/** Every part of `el` lies inside the box of `within` (to the pixel). */
export async function inside(el: Locator, within: Locator): Promise<void> {
  const a = (await el.boundingBox())!
  const b = (await within.boundingBox())!
  expect(a.x, 'left edge').toBeGreaterThanOrEqual(b.x - 1)
  expect(a.x + a.width, 'right edge').toBeLessThanOrEqual(b.x + b.width + 1)
  expect(a.y + a.height, 'bottom edge').toBeLessThanOrEqual(b.y + b.height + 1)
}

/** The row inside its panel, every key of it whole, nothing past its edge. */
export async function rowFits(row: Locator, panel: Locator): Promise<void> {
  await inside(row, panel)
  // The parts its level shows (top-row-fit.ts: a narrow row drops the pager's "1 / N", and so on).
  for (const id of ['top-thread-prev', 'top-thread-pos', 'top-thread-next', 'top-thread-row-title', 'top-thread-elsewhere', 'top-thread-whole']) {
    const part = row.getByTestId(id)
    if (await part.count() && await part.isVisible()) await inside(part, row)
  }
  // Show all, and both keys that page (on and back), always there.
  await expect(row.getByTestId('top-thread-whole')).toBeVisible()
  await expect(row.getByTestId('top-thread-next')).toBeVisible()
  await expect(row.getByTestId('top-thread-prev')).toBeVisible()
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'nothing overflows the row').toBe(true)
  // Show all is never cut: its words fit its own box.
  expect(await row.getByTestId('top-thread-whole').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
}

/** What each part of the row takes, for the log (how it gives way as it narrows). */
export const widths = (row: Locator) => row.evaluate((el) => {
  const w = (sel: string) => { const x = el.querySelector(sel); return x ? Math.round(x.getBoundingClientRect().width) : null }
  return { row: Math.round(el.getBoundingClientRect().width), fit: el.getAttribute('data-fit'), pager: w('.top-row-pager'), pos: w('.top-row-pager .top-thread-pos'), title: w('.top-row-title'), words: w('.top-row-title-words'), counts: w('.top-row-counts'), key: w('.top-thread-elsewhere'), whole: w('.top-row-whole') }
})

/**
 * The `ui` a page's own config reads answer with (pinPageFlags' `ui`) for a panel count of `n`: read
 * by that page only, never written to the fixture's shared config, so no panel count lock is needed
 * (panel-count-lock-guard.test.ts reads the specs for writes).
 */
export const pagePanelCount = (n: '3' | '4') => ({ session_panels: n })
