/**
 * The panel menu's two pages on Mia's board (spec 6.2, 6.3): page one lists
 * the properties, then the display rows; page two one property's values, or
 * the views. Moving between them by pointer and keys (ArrowDown/Up through
 * every row, ArrowRight, Enter, Backspace, Back, ArrowLeft, Escape), the search
 * box filtering page two, what a pick does to the menu (a multi-select pick
 * keeps it, a single-select pick closes it), Clear in the Filter title, the
 * search hits ranked by use, and the chip menus that share the same rows.
 * Stubbed board (filter-bar-fixtures.ts); prefs isolated per test.
 */
import { expect, test, type Locator } from '@playwright/test'
import {
  addFilter, closeFilterMenu, filterButton, filterChip, filterDimRow, filterMenu, filterPage, filterRow, filterSearch,
  filterValue, openFilterMenu, openFilterPage, removeFilterChip, setStatus, VALUE_ROW, viewRow, viewsPage,
} from './filter-bar-helpers'
import { MIA, MIA_PINS, openHome, row, stubBoard } from './filter-bar-fixtures'

test.describe.configure({ timeout: 120_000 })

const attrs = (l: Locator, name: string) => l.evaluateAll((els, n) => els.map((e) => e.getAttribute(n)), name)
const storedRecent = (page: Parameters<typeof filterMenu>[0]) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('walnut-todo-filter-recent') ?? '[]') as { dim: string; value: unknown; uses?: number }[])

test.beforeEach(async ({ page }) => {
  await stubBoard(page, MIA, MIA_PINS)
  await openHome(page)
  await expect(row(page, 'fb-mia-h2')).toBeVisible({ timeout: 20_000 })
})

test('keys: ArrowDown/Up walk every row, ArrowRight and Enter open a page, Backspace, Back and ArrowLeft return, Escape clears then closes', async ({ page }) => {
  await openFilterMenu(page)
  const search = filterSearch(page)
  await expect(search).toBeFocused()
  // ArrowDown from the search box reaches the first row; ArrowUp off the first row goes back up.
  await search.press('ArrowDown')
  await expect(filterDimRow(page, 'status')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(filterDimRow(page, 'project')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(filterDimRow(page, 'status')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(search).toBeFocused()
  // ArrowRight on a property row opens its page, titled with the property, the search box renamed.
  await search.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowRight')
  await expect(filterMenu(page)).toHaveAttribute('data-page', 'project')
  const head = filterPage(page, 'project').locator('.fb-page-head')
  await expect(head.locator('.fb-page-title')).toHaveText('Project')
  await expect(head.locator('.fb-page-reset')).toHaveCount(0)
  await expect(search).toHaveAttribute('placeholder', 'Search projects')
  // Two projects: nothing to search, so the selected row, the default Any project, takes
  // focus; the arrows walk the rows.
  await expect(filterValue(page, 'project', 'Any project')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(filterValue(page, 'project', 'Garden')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(filterValue(page, 'project', 'Home')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(filterValue(page, 'project', 'Garden')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(filterValue(page, 'project', 'Any project')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(search).toBeFocused()
  // Backspace in the empty search box goes back; focus returns to the row that opened the page.
  await page.keyboard.press('Backspace')
  await expect(filterMenu(page)).toHaveAttribute('data-page', 'home')
  await expect(filterDimRow(page, 'project')).toBeFocused()
  await expect(search).toHaveAttribute('placeholder', 'Search filters and views')
  // Enter on a focused property row opens it too; the Back button returns.
  await page.keyboard.press('ArrowDown')
  await expect(filterDimRow(page, 'date')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(filterPage(page, 'date')).toBeVisible()
  await expect(filterValue(page, 'date', 'Available now')).toBeFocused()
  await filterMenu(page).getByRole('button', { name: 'Back to all filters' }).click()
  await expect(filterMenu(page)).toHaveAttribute('data-page', 'home')
  await expect(filterDimRow(page, 'date')).toBeFocused()
  // ArrowDown walks on past the filter rows into the display rows, one stop per segmented row.
  const activeSeg = (key: string) => filterMenu(page).locator(`[data-view-option="${key}"] .tp-seg-btn[tabindex="0"]`)
  await page.keyboard.press('ArrowDown')
  await expect(filterMenu(page).getByRole('button', { name: /^More filters/ })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(activeSeg('sort')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(activeSeg('group')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(viewRow(page)).toBeFocused()
  // ArrowRight on the View row opens the View page on the current view; ArrowLeft returns to the row.
  await page.keyboard.press('ArrowRight')
  await expect(filterMenu(page)).toHaveAttribute('data-page', 'view')
  await expect(viewsPage(page).locator('.fb-page-title')).toHaveText('View')
  await expect(search).toHaveAttribute('placeholder', 'Search views')
  await expect(viewsPage(page).locator('.dm-view[data-view-option="all"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(viewsPage(page).locator('.dm-view[data-view-option="all"]')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(viewsPage(page).locator('.dm-view[data-view-option="pinned"]')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(filterMenu(page)).toHaveAttribute('data-page', 'home')
  await expect(viewRow(page)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(filterMenu(page).locator('[data-view-option="quick-views"] [role="switch"]')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(filterMenu(page).locator('[data-view-option="status-lines"] [role="switch"]')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(activeSeg('session-panels')).toBeFocused()
  // Typing on page two filters its rows; Backspace with text left only deletes.
  await openFilterPage(page, 'status')
  await search.fill('work')
  await expect(filterPage(page, 'status').locator('.fb-opt-label')).toHaveText(['Working'])
  await search.fill('xyz')
  await expect(filterPage(page, 'status').getByTestId('fb-empty')).toHaveText('No match for \u201cxyz\u201d')
  await page.keyboard.press('Backspace')
  await expect(search).toHaveValue('xy')
  await expect(filterMenu(page)).toHaveAttribute('data-page', 'status')
  // Escape clears the text first and stays on the page, then closes the menu.
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('')
  await expect(filterMenu(page)).toHaveAttribute('data-page', 'status')
  await expect(filterPage(page, 'status').locator(VALUE_ROW)).toHaveCount(5)
  await page.keyboard.press('Escape')
  await expect(filterMenu(page)).toHaveCount(0)
  await expect(filterButton(page)).toBeFocused()
  // Every open starts on page one.
  await filterButton(page).click()
  await expect(filterMenu(page)).toHaveAttribute('data-page', 'home')
})

test('Enter in the search box picks the first row; a multi-select pick keeps the menu; the open Display button is drawn on, never the solid accent; outside click closes', async ({ page }) => {
  await openFilterPage(page, 'project')
  await filterSearch(page).fill('hom')
  await expect(filterPage(page, 'project').locator('.fb-opt-body')).toHaveCount(1)
  await filterSearch(page).press('Enter')
  await expect(filterChip(page, 'project')).toContainText('Home')
  await expect(filterMenu(page)).toHaveAttribute('data-page', 'project')
  await expect(filterValue(page, 'project', 'Home')).toHaveAttribute('aria-pressed', 'true')
  // The property is set: Reset appears in the page head.
  await expect(filterPage(page, 'project').locator('.fb-page-head .fb-page-reset')).toHaveText('Reset')
  // The Display button: is-active with its badge; while open, the family's on look (a tint and a
  // hairline), never the solid accent.
  await expect(filterButton(page)).toHaveClass(/is-active/)
  await expect(filterButton(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(filterButton(page).locator('.tp-badge[data-testid="filter-badge"]')).toHaveText('1')
  const look = await filterButton(page).evaluate((el) => {
    const probe = document.createElement('div')
    probe.style.background = 'var(--accent)'
    document.body.appendChild(probe)
    const accent = getComputedStyle(probe).backgroundColor
    probe.remove()
    const cs = getComputedStyle(el)
    return { bg: cs.backgroundColor, hairline: cs.borderTopColor, accent }
  })
  expect(look.bg).not.toBe(look.accent)
  expect(look.bg).not.toBe('rgba(0, 0, 0, 0)')
  expect(look.hairline).not.toBe('rgba(0, 0, 0, 0)')
  // A press outside closes the menu; the chip stays.
  const vp = page.viewportSize()!
  await page.mouse.click(vp.width - 4, vp.height - 4)
  await expect(filterMenu(page)).toHaveCount(0)
  await expect(filterChip(page, 'project')).toBeVisible()
})

test('single-select picks close the menu and return focus; Time presets keep their page with the basis; Reset, and Clear in the Filter title', async ({ page }) => {
  await openFilterPage(page, 'blocked')
  await expect(filterPage(page, 'blocked').locator('.fb-check-box, .fb-only')).toHaveCount(0)
  await filterValue(page, 'blocked', 'Blocked').click()
  await expect(filterMenu(page)).toHaveCount(0)
  await expect(filterButton(page)).toBeFocused()
  await expect(filterChip(page, 'blocked').locator('.fb-chip-body')).toHaveText('Blocked')
  await openFilterPage(page, 'time')
  const time = filterPage(page, 'time')
  await expect(time.locator('.fb-page-sub [data-time-basis][role="radio"]')).toHaveCount(3)
  await filterValue(page, 'time', '7d').click()
  await expect(filterMenu(page)).toHaveAttribute('data-page', 'time')
  await expect(filterValue(page, 'time', '7d')).toHaveAttribute('aria-pressed', 'true')
  await expect(filterChip(page, 'time').locator('.fb-chip-body')).toHaveText('Updated in 7d')
  await time.locator('[data-time-basis="created"]').click()
  await expect(filterChip(page, 'time').locator('.fb-chip-body')).toHaveText('Created in 7d')
  await expect(time.locator('.fb-custom-time')).toHaveCount(0)
  await filterValue(page, 'time', 'Custom').click()
  await expect(time.locator('.fb-custom-time')).toBeVisible()
  await expect(filterMenu(page)).toHaveAttribute('data-page', 'time')
  // Reset puts this one property back and leaves the others.
  await time.getByRole('button', { name: 'Reset' }).click()
  await expect(filterChip(page, 'time')).toHaveCount(0)
  await expect(filterChip(page, 'blocked')).toHaveCount(1)
  await expect(time.locator('.fb-page-reset, .fb-custom-time')).toHaveCount(0)
  // Clear in the Filter title clears everything and keeps the menu open on the search box.
  await openFilterMenu(page)
  await expect(page.getByTestId('filter-count')).toHaveText(/^\d+ tasks?$/)
  const clear = filterMenu(page).locator('.fb-home .fb-group-title .fb-group-action')
  await expect(clear).toHaveText('Clear')
  await clear.click()
  await expect(filterRow(page).locator('.fb-chip')).toHaveCount(0)
  await expect(clear).toHaveCount(0)
  await expect(filterMenu(page)).toBeVisible()
  await expect(filterSearch(page)).toBeFocused()
})

test('a short page focuses its first selected row', async ({ page }) => {
  await setStatus(page, ['Waiting'])
  await openFilterPage(page, 'status')
  await expect(filterValue(page, 'status', 'Waiting')).toBeFocused()
  await closeFilterMenu(page)
  await addFilter(page, 'date', 'Overdue')
  await openFilterPage(page, 'date')
  await expect(filterValue(page, 'date', 'Overdue')).toBeFocused()
})

test('search ranking: a value picked more often leads its hits; ties keep the list order; a click from the search counts too', async ({ page }) => {
  const search = filterSearch(page)
  // `project` names the property, so every project value is a hit.
  const projectHits = page.locator('.fb-search-results [role="option"][data-filter-dim="project"]')
  const hitFor = (name: string) => projectHits.and(page.locator(`[data-filter-value="${name}"]`))
  // No history: the values in list order.
  await openFilterMenu(page)
  await search.fill('project')
  await expect(projectHits).toHaveCount(2)
  expect(await attrs(projectHits, 'data-filter-value')).toEqual(['Garden', 'Home'])
  await closeFilterMenu(page)
  // Home twice (in two menu opens), then Garden, then Overdue: each pick closes and is removed.
  for (const name of ['Home', 'Home', 'Garden']) {
    await addFilter(page, 'project', name)
    await removeFilterChip(page, 'project')
  }
  await addFilter(page, 'date', 'Overdue')
  await removeFilterChip(page, 'date')
  expect(await storedRecent(page)).toEqual([
    { dim: 'date', value: 'overdue' },
    { dim: 'project', value: 'Garden' },
    { dim: 'project', value: 'Home', uses: 2 },
  ])
  // Home, picked twice, now leads although Garden was picked later and comes first in the list.
  await openFilterMenu(page)
  await search.fill('project')
  await expect(projectHits).toHaveCount(2)
  expect(await attrs(projectHits, 'data-filter-value')).toEqual(['Home', 'Garden'])
  // A click toggles a hit; the menu stays open.
  await hitFor('Home').click()
  await expect(hitFor('Home')).toHaveAttribute('aria-current', 'true')
  await expect(filterChip(page, 'project').locator('.fb-chip-val')).toHaveText('Home')
  await hitFor('Home').click()
  await expect(hitFor('Home')).not.toHaveAttribute('aria-current', 'true')
  await expect(filterChip(page, 'project')).toHaveCount(0)
  await expect(filterMenu(page)).toBeVisible()
  // Its own click counted: Home has three uses now and still leads.
  expect((await storedRecent(page)).find((e) => e.value === 'Home')?.uses).toBe(3)
  await closeFilterMenu(page)
  await openFilterMenu(page)
  await search.fill('project')
  await expect(projectHits.first()).toHaveAttribute('data-filter-value', 'Home')
})

test('chip menu: plain clicks toggle; it stays open over the panel menu; the last status stays on; removing the last value closes it', async ({ page }) => {
  await addFilter(page, 'project', 'Garden')
  const val = filterChip(page, 'project').locator('.fb-chip-val')
  await filterChip(page, 'project').locator('.fb-chip-body').click()
  const cm = page.locator('.fb-chip-menu[data-chip-menu-dim="project"]')
  await expect(cm).toBeVisible()
  // Two values: no search box; the selected row takes focus.
  await expect(cm.getByRole('textbox')).toHaveCount(0)
  await expect(cm.locator('.fb-opt-body[data-filter-value="Garden"]')).toBeFocused()
  await cm.locator('.fb-opt-body[data-filter-value="Home"]').click()
  await expect(val).toHaveText('Garden, Home')
  await expect(cm.locator('.fb-opt-body[data-filter-value="Home"]')).toHaveAttribute('aria-pressed', 'true')
  await cm.locator('.fb-opt-body[data-filter-value="Garden"]').click()
  await expect(val).toHaveText('Home')
  await expect(cm).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(cm).toHaveCount(0)
  await expect(filterChip(page, 'project').locator('.fb-chip-body')).toBeFocused()
  // With the panel menu open, a chip menu opens over it; a press inside keeps both; Escape takes the top one.
  // The row sits above the list, so the chip shows beside the open menu only in a panel
  // wider than the menu (a narrow panel's menu covers the row, as any dropdown would).
  await page.setViewportSize({ width: 2200, height: 900 })
  await openFilterMenu(page)
  await filterChip(page, 'project').locator('.fb-chip-body').click()
  await expect(cm).toBeVisible()
  await cm.locator('.fb-opt-body[data-filter-value="Garden"]').click()
  await expect(val).toHaveText('Home, Garden')
  await expect(filterMenu(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(cm).toHaveCount(0)
  await expect(filterMenu(page)).toBeVisible()
  await closeFilterMenu(page)
  // Status: the last value is locked here too; Only keeps one value.
  await setStatus(page, ['Waiting'])
  await filterChip(page, 'status').locator('.fb-chip-body').click()
  const sm = page.locator('.fb-chip-menu[data-chip-menu-dim="status"]')
  const waiting = sm.locator('.fb-opt-body[data-filter-value="Waiting"]')
  await expect(waiting).toHaveAttribute('aria-disabled', 'true')
  await expect(waiting).toBeFocused()
  await sm.locator('.fb-opt-body[data-filter-value="Not started"]').click()
  await expect(filterChip(page, 'status').locator('.fb-chip-val')).toHaveText('Not started, Waiting')
  const todoRow = sm.locator('.fb-opt').filter({ has: page.locator('[data-filter-value="Not started"]') })
  await todoRow.hover()
  await todoRow.getByRole('button', { name: 'Only Not started' }).click()
  await expect(filterChip(page, 'status').locator('.fb-chip-val')).toHaveText('Not started')
  await page.keyboard.press('Escape')
  await expect(sm).toHaveCount(0)
  // Unticking a chip's last value removes the chip, and its menu goes with it.
  await filterChip(page, 'project').locator('.fb-chip-body').click()
  await cm.locator('.fb-opt-body[data-filter-value="Home"]').click()
  await cm.locator('.fb-opt-body[data-filter-value="Garden"]').click()
  await expect(filterChip(page, 'project')).toHaveCount(0)
  await expect(cm).toHaveCount(0)
})

// 2026-12-18: a popover's Tab is walked by the overlay layer itself. A stop hidden by `visibility`
// (the way a row hides its action keys until it holds the focus) keeps its box and takes no focus:
// the walk stayed before it for good (Tab 0 > 1 > 1 > 1, Shift+Tab 4 > 3 > 3 > 3).
test('Tab and Shift+Tab pass over a stop that cannot take the focus and go round, never staying in one place', async ({ page }) => {
  await openFilterMenu(page)
  const menu = filterMenu(page)
  // Number the stops as the layer's walk counts them.
  const count = await menu.evaluate((root) => {
    const stops = Array.from(root.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href], [tabindex]'))
      .filter((el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && !el.closest('[hidden], [inert]') && el.getClientRects().length > 0)
    stops.forEach((el, i) => el.setAttribute('data-tab-stop', String(i)))
    return stops.length
  })
  expect(count).toBeGreaterThan(4)
  const at = () => page.evaluate(() => document.activeElement?.getAttribute('data-tab-stop') ?? 'outside')
  /** One round from stop 0: the stops the focus lands on, until it is back on stop 0. */
  const round = async (key: 'Tab' | 'Shift+Tab'): Promise<string[]> => {
    await menu.locator('[data-tab-stop="0"]').focus()
    const seen: string[] = []
    for (let i = 0; i < count + 2; i++) {
      await page.keyboard.press(key)
      seen.push(await at())
      if (seen[seen.length - 1] === '0') break
    }
    return seen
  }
  const forward = await round('Tab')
  const backward = await round('Shift+Tab')
  expect(forward[forward.length - 1], 'a round of Tab ends where it began').toBe('0')
  expect(new Set(forward).size, 'every stop once').toBe(forward.length)
  expect(backward).toEqual([...forward.slice(0, -1)].reverse().concat('0'))

  // Hide the second stop of the round: it keeps its box, and it cannot take the focus.
  const gone = forward[1]!
  await menu.locator(`[data-tab-stop="${gone}"]`).evaluate((el) => { (el as HTMLElement).style.visibility = 'hidden' })
  expect(await round('Tab'), 'Tab passes over the hidden stop and goes round').toEqual(forward.filter((s) => s !== gone))
  expect(await round('Shift+Tab'), 'Shift+Tab passes over it too').toEqual(backward.filter((s) => s !== gone))
})
