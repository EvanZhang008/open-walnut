/**
 * Find a setting lands on the row it found (2026-12-20 QA, at 1256x775: "thread" listed Experimental,
 * and a click opened the pane at its top with nothing marked, 85 switches down to search by eye),
 * and while the words are set the pane draws only the rows they name (2026-12-21 QA: the 86 others
 * were still drawn around it).
 * A hit that came from one row of a pane opens that pane scrolled to the row and flashes it, for any
 * row of Experimental (its rows are indexed from the list it draws, ExperimentalSection.tsx), the
 * Threads row the user asked about first. Real typing and real clicks only; nothing is saved.
 */
import { test, expect, type Page } from '@playwright/test'

// QA's window was 1256x775; 1280 wide keeps the same desktop layout and is the proof shot's width.
test.use({ viewport: { width: 1280, height: 775 }, deviceScaleFactor: 1 })
test.setTimeout(120_000)
const SHOTS = process.env.SETTINGS_SEARCH_SHOTS
  ?? (process.env.WALNUT_TASK_DIR ? `${process.env.WALNUT_TASK_DIR}/evidence` : '/tmp/settings-search')

async function openSettings(page: Page) {
  await page.goto('/settings')
  await expect(page.locator('#general.settings-section')).toBeVisible({ timeout: 30_000 })
}

/**
 * Record every row that gets the Find a setting flash from now on, by the switch inside it: the flash
 * lasts 1.3 s (hold-anchor.ts flashRow), so a check after other waits could miss it on a busy host.
 */
async function recordFlashes(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __flashed: string[]; __flashWatch?: MutationObserver }
    w.__flashed = []
    w.__flashWatch?.disconnect()
    w.__flashWatch = new MutationObserver((records) => {
      for (const r of records) {
        const el = r.target as HTMLElement
        if (el.classList?.contains('settings-anchor-flash')) w.__flashed.push(el.querySelector('[role="switch"]')?.id ?? '')
      }
    })
    w.__flashWatch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] })
  })
}

/** Type the query as a person does, then click the Experimental hit in the nav. */
async function findAndOpen(page: Page, query: string) {
  const filter = page.getByTestId('settings-filter')
  await filter.click()
  await filter.fill('')
  await filter.pressSequentially(query, { delay: 30 })
  const hit = page.getByTestId('settings-nav-experimental')
  await expect(hit).toBeVisible()
  await recordFlashes(page)
  await hit.click()
  await expect(hit).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('#experimental.settings-section')).toBeVisible({ timeout: 20_000 })
}

/** The settings row holding `controlId`, checked in view of the pane and flashed. */
async function expectRowLanded(page: Page, controlId: string) {
  const row = page.locator('.settings-pane .settings-row').filter({ has: page.locator(`#${controlId}`) })
  await expect(row).toHaveCount(1)
  // The flash is the highlight a Find a setting hit gives its row (hold-anchor.ts flashRow).
  await expect.poll(() => page.evaluate(() => (window as unknown as { __flashed: string[] }).__flashed), { timeout: 5_000 })
    .toContain(controlId)
  await expect.poll(async () => row.evaluate((el) => {
    const pane = el.closest('.settings-pane')!.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    return r.top >= pane.top && r.bottom <= pane.bottom
  }), { timeout: 5_000 }).toBe(true)
  await expect(row).toBeInViewport()
  return row
}

/** Switches drawn in the open pane and visible (a row the search left out is not drawn at all). */
const visibleSwitches = (page: Page) => page.locator('.settings-pane [role="switch"]:visible').count()

/** The row holding `controlId` sits inside the pane's visible box. */
async function expectInPane(page: Page, controlId: string) {
  const row = page.locator('.settings-pane .settings-row').filter({ has: page.locator(`#${controlId}`) })
  await expect.poll(async () => row.evaluate((el) => {
    const pane = el.closest('.settings-pane')!.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    return r.top >= pane.top && r.bottom <= pane.bottom
  }), { timeout: 5_000 }).toBe(true)
}

test('"thread" opens Experimental with only the Threads row, flashed; Clear search brings every row back', async ({ page }) => {
  await openSettings(page)
  const filter = page.getByTestId('settings-filter')
  await filter.click()
  await filter.pressSequentially('thread', { delay: 30 })
  // One hit, and it names the row it found.
  await expect(page.locator('.settings-nav-list .settings-nav-item')).toHaveCount(1)
  await expect(page.getByTestId('settings-nav-experimental')).toContainText('Matches "Threads"')
  await recordFlashes(page)
  await page.getByTestId('settings-nav-experimental').click()
  // The proof shot as soon as the row flashes (the flash fades after 1.3 s), then the checks.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __flashed: string[] }).__flashed), { timeout: 5_000 })
    .toContain('experimental-threads')
  await page.screenshot({ scale: 'css', path: `${SHOTS}/filtered.png` })
  await expect(page.getByTestId('settings-nav-experimental')).toHaveAttribute('aria-current', 'page')
  const row = await expectRowLanded(page, 'experimental-threads')
  await expect(row).toContainText('Threads')
  // 2026-12-21 QA: only what the search names is left, at most 2 switches, with the rest counted.
  expect(await visibleSwitches(page)).toBeLessThanOrEqual(2)
  const note = page.getByTestId('settings-row-filter-note')
  await expect(note).toHaveText(/^\d+ more settings hidden by the search\. Clear search$/)
  const left = Number((await note.textContent())!.match(/^\d+/)![0])
  expect(left).toBeGreaterThan(80)

  // Clear search: every row is back, Threads stays in view and has the keys, the nav box is empty.
  await page.getByTestId('settings-row-filter-clear').click()
  await expect(note).toHaveCount(0)
  await expect.poll(() => visibleSwitches(page)).toBe(left + 1)
  await expectInPane(page, 'experimental-threads')
  await expect(page.locator('#experimental-threads')).toBeFocused()
  await expect(filter).toHaveValue('')

  // Again from the open pane, cleared with Escape in the box this time.
  await filter.click()
  await filter.pressSequentially('thread', { delay: 30 })
  await expect.poll(() => visibleSwitches(page)).toBeLessThanOrEqual(2)
  await expect(note).toBeVisible()
  await filter.press('Escape')
  await expect(filter).toHaveValue('')
  await expect.poll(() => visibleSwitches(page)).toBe(left + 1)
  await expectInPane(page, 'experimental-threads')
  await expect(filter).toBeFocused()
})

test('any Experimental row: a search by its name lands on it, again from the same pane', async ({ page }) => {
  await openSettings(page)
  await findAndOpen(page, 'glass edges')
  await expectRowLanded(page, 'experimental-chat_glass_edges')
  // Second round from the open pane: a new query moves to its own row.
  await findAndOpen(page, 'reply language')
  await expectRowLanded(page, 'experimental-reply_language_gate')
  // And back to Threads, the third search in a row.
  await findAndOpen(page, 'thread')
  await expectRowLanded(page, 'experimental-threads')
})

test('words that name no row of the open pane leave it whole and in place, typed and cleared', async ({ page }) => {
  await openSettings(page)
  await page.getByTestId('settings-nav-sessions').click()
  await expect(page.getByTestId('settings-nav-sessions')).toHaveAttribute('aria-current', 'page')
  const pane = page.locator('.settings-pane')
  await pane.evaluate((el) => { el.scrollTop = 300 })
  const before = await pane.evaluate((el) => el.scrollTop)
  expect(before).toBeGreaterThan(100)
  const filter = page.getByTestId('settings-filter')
  await filter.click()
  await filter.pressSequentially('model', { delay: 30 })
  await filter.press('Escape')
  await expect(filter).toHaveValue('')
  await expect(page.getByTestId('settings-row-filter-note')).toHaveCount(0)
  // Nothing was narrowed, so nothing is held: the pane stays where the person left it.
  await page.waitForTimeout(600)
  expect(Math.abs((await pane.evaluate((el) => el.scrollTop)) - before)).toBeLessThanOrEqual(2)

  // On the way to Experimental by its own name, its rows all stay.
  await filter.pressSequentially('exper', { delay: 30 })
  await page.getByTestId('settings-nav-experimental').click()
  await expect(page.locator('#experimental.settings-section')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('settings-row-filter-note')).toHaveCount(0)
  expect(await visibleSwitches(page)).toBeGreaterThan(80)
})
