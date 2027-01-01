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

test('"thread" opens Experimental with only the rows about threads, the Threads row flashed; Clear search brings every row back', async ({ page }) => {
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
  const drawn = await visibleSwitches(page)
  expect(drawn).toBeLessThanOrEqual(2)
  const note = page.getByTestId('settings-row-filter-note')
  await expect(note).toHaveText(/^\d+ more settings hidden by the search\. Clear search$/)
  const left = Number((await note.textContent())!.match(/^\d+/)![0])
  expect(left).toBeGreaterThan(80)

  // Clear search: every row is back, Threads stays in view and has the keys, the nav box is empty.
  await page.getByTestId('settings-row-filter-clear').click()
  await expect(note).toHaveCount(0)
  await expect.poll(() => visibleSwitches(page)).toBe(left + drawn)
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
  await expect.poll(() => visibleSwitches(page)).toBe(left + drawn)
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
  // "idle" finds Sessions alone (its Idle timeout row), the pane already open: nothing opens or narrows.
  await filter.pressSequentially('idle', { delay: 30 })
  await expect(page.locator('.settings-nav-list .settings-nav-item')).toHaveCount(1)
  // A hold on a row says so on window as it starts (settings-anchor-event.ts): count them from here.
  await page.evaluate(() => {
    const w = window as unknown as { __anchors: number }
    w.__anchors = 0
    window.addEventListener('walnut:settings-anchor', () => { w.__anchors += 1 })
  })
  await filter.press('Escape')
  await expect(filter).toHaveValue('')
  await expect(page.getByTestId('settings-row-filter-note')).toHaveCount(0)
  // Nothing was narrowed, so nothing is held: no hold started, and two frames later the pane is
  // where the person left it.
  const after = await page.evaluate(() => new Promise<{ anchors: number; top: number }>((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done({
      anchors: (window as unknown as { __anchors: number }).__anchors,
      top: document.querySelector('.settings-pane')!.scrollTop,
    })))
  }))
  expect(after.anchors).toBe(0)
  expect(Math.abs(after.top - before)).toBeLessThanOrEqual(2)

  // On the way to Experimental by its own name, its rows all stay.
  await filter.pressSequentially('exper', { delay: 30 })
  await page.getByTestId('settings-nav-experimental').click()
  await expect(page.locator('#experimental.settings-section')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('settings-row-filter-note')).toHaveCount(0)
  expect(await visibleSwitches(page)).toBeGreaterThan(80)
})

test('S1: typing opens the pane the highlight names; S2: the open pane stays marked and in view after the search', async ({ page }) => {
  await openSettings(page)
  await expect(page.getByTestId('settings-nav-general')).toHaveAttribute('aria-current', 'page')
  const filter = page.getByTestId('settings-filter')
  await filter.click()
  await filter.pressSequentially('thread', { delay: 30 })
  // S1: no click: the highlighted entry is the open pane, drawn narrowed beside the list.
  const experimental = page.getByTestId('settings-nav-experimental')
  await expect(experimental).toHaveClass(/is-highlighted/)
  await expect(experimental).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('#experimental.settings-section')).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('#general.settings-section')).toHaveCount(0)
  await expect(page.locator('#experimental-threads')).toBeVisible()
  expect(await visibleSwitches(page)).toBeLessThanOrEqual(2)
  // The keys stayed in the box.
  await expect(filter).toBeFocused()
  await page.screenshot({ scale: 'css', path: `${SHOTS}/s1-typing-opens-pane.png`, clip: { x: 0, y: 0, width: 1280, height: 320 } })

  // S2: cleared, the whole list is back and the open pane's entry is marked and in view in it.
  await filter.press('Escape')
  await expect(filter).toHaveValue('')
  const marked = page.locator('.settings-nav-list .settings-nav-item[aria-current="page"]')
  await expect(marked).toHaveCount(1)
  await expect(marked).toHaveAttribute('data-testid', 'settings-nav-experimental')
  await expect.poll(() => marked.evaluate((el) => {
    const list = el.closest('.settings-nav-list')!.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    return r.top >= list.top && r.bottom <= list.bottom
  }), { timeout: 5_000 }).toBe(true)
  await page.screenshot({ scale: 'css', path: `${SHOTS}/s2-open-pane-marked.png`, clip: { x: 0, y: 0, width: 1280, height: 775 } })

  // Arrows move the highlight; the pane follows it.
  await filter.pressSequentially('session', { delay: 30 })
  const first = page.locator('.settings-nav-list .settings-nav-item.is-highlighted')
  await expect(first).toHaveCount(1)
  const firstKey = (await first.getAttribute('data-testid'))!.replace('settings-nav-', '')
  await expect(page.locator(`.settings-pane[data-pane="${firstKey}"]`)).toHaveCount(1, { timeout: 20_000 })
  // Down to the next pane entry (a page link is passed over by the pane: it never opens one).
  const next = page.locator('.settings-nav-list .settings-nav-item.is-highlighted')
  for (let i = 0; i < 10; i += 1) {
    await filter.press('ArrowDown')
    if (!(await next.evaluate((el) => el.classList.contains('settings-nav-page-link')))) break
  }
  const nextKey = (await next.getAttribute('data-testid'))!.replace('settings-nav-', '')
  expect(nextKey).not.toBe(firstKey)
  await expect(page.locator(`.settings-pane[data-pane="${nextKey}"]`)).toHaveCount(1, { timeout: 20_000 })
  await expect(next).toHaveAttribute('aria-current', 'page')
})
