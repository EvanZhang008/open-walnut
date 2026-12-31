/**
 * The list of places of a Threads list (web/src/components/org/ThreadPlaces.tsx, experiment threads_by_place): where its threads
 * come from, each with how many there need him. It stands in a column at the left of a wide pane, else in a popover of the bar's
 * Filter key. These read and press it wherever it stands.
 */
import { expect, type Locator, type Page } from '@playwright/test'

/** The threads a node asked itself, and those of a task below it. */
export const OWN_PLACE = 'own'
export const taskPlace = (id: string): string => `t:${id}`

// A popover he closed fades out as a copy (utils/overlay-exit.ts): its rows are no rows to press.
const menuOf = (root: Locator): Locator => root.page().locator('[data-testid="thread-places-menu"]:not([data-overlay-exit])')

/** The list, opened from the Filter key where no column stands. */
export async function openPlaces(root: Locator): Promise<Locator> {
  const column = root.getByTestId('thread-places-column'), menu = menuOf(root)
  await expect(column.or(root.getByTestId('thread-places-key')).first()).toBeVisible({ timeout: 30_000 })
  if (await column.count()) return column
  if (!(await menu.count())) await root.getByTestId('thread-places-key').click()
  await expect(menu).toBeVisible()
  return menu
}

/** The popover put away; a column stays. */
export async function closePlaces(page: Page): Promise<void> {
  const menu = page.locator('[data-testid="thread-places-menu"]:not([data-overlay-exit])')
  if (await menu.count()) await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
}

/** The row of `place` in an open list, the levels over it opened. */
export async function placeRow(list: Locator, place: string): Promise<Locator> {
  const row = list.locator(`[data-testid="thread-place"][data-place="${place}"], [data-testid="thread-place"][data-place$="/${place}"]`)
  await expect(list.getByTestId('thread-place').first()).toBeVisible()
  for (let level = 0; level < 3 && !(await row.count()); level++) {
    for (const key of await list.locator('.thread-place-open > button[aria-expanded="false"]').all()) await key.click()
  }
  await expect(row, `one row for the place ${place}`).toHaveCount(1)
  return row
}

/** How many threads need him: under All, and in each row of the first level. */
export const placeNumbers = (list: Locator): Promise<{ all: number; rows: number[] }> => list.evaluate((el) => {
  const n = (row: Element | null) => Number(row?.querySelector('.thread-place-count')?.textContent || 0)
  return { all: n(el.querySelector('[data-testid="thread-place-all"]')), rows: [...el.querySelectorAll('[data-testid="thread-place"][data-depth="0"]')].map(n) }
})

/** Only the threads of `place` (null: of every place), chosen as he does it; the popover is put away. */
export async function showPlace(root: Locator, place: string | null): Promise<void> {
  const list = await openPlaces(root)
  const key = place === null ? list.getByTestId('thread-place-all') : (await placeRow(list, place)).getByTestId('thread-place-name')
  await key.click()
  await expect(key).toHaveAttribute('aria-current', 'page')
  await closePlaces(root.page())
}
