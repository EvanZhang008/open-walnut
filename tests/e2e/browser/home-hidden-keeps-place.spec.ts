/**
 * Home, hidden behind another page, comes back as it was left: each chat column where its reader
 * was, the same row at the top of the box.
 *
 * Off WebKit, hidden Home skips its layout and paint while away (`.main-page-wrapper-skipped`,
 * content-visibility: hidden; 2026-12-10, on the user's page weight every layout of the page in
 * front laid out Home's 17k nodes too), and in either engine nothing of it is read while away
 * (useScrollAnchor, SessionChatHistory). That must cost nothing he sees: the boxes keep their
 * scroll places, in both engines (the Mac app is WebKit).
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'

test.use({ viewport: { width: 1600, height: 900 } })

const SID = HEAVY_HOME_SESSIONS[0]
const BOX = `.main-page-session-column[data-column-id="${SID}"] .session-history`

/** The box's scroll place and the message row at its top edge. */
const placeOf = (page: Page) => page.locator(BOX).evaluate((box) => {
  const top = box.getBoundingClientRect().top
  const row = [...box.querySelectorAll<HTMLElement>('[data-msg-index]')].find((r) => r.getBoundingClientRect().bottom > top + 1)
  return { scrollTop: Math.round(box.scrollTop), row: row?.dataset.msgIndex ?? null, offset: row ? Math.round(row.getBoundingClientRect().top - top) : null }
})

test('a Home chat scrolled up keeps its place and its top row through a visit to Org', async ({ page }) => {
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [SID])
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
  const box = page.locator(BOX)
  // Its window fully drawn first (it grows a step a frame), then read from part way up, as a person does.
  await expect.poll(() => box.evaluate((el) => el.scrollHeight), { timeout: 30_000 }).toBeGreaterThan(8_000)
  await page.waitForTimeout(2_000)
  await box.hover()
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -900); await page.waitForTimeout(150) }
  await page.waitForTimeout(800)
  const before = await placeOf(page)
  expect(before.row, 'a row is at the top of the box').not.toBeNull()
  expect(before.scrollTop, 'the reader is part way up').toBeGreaterThan(1_000)

  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_500)
  await page.locator('.sidebar-home-group a[href="/"]').click()
  await expect(box).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(800)

  const after = await placeOf(page)
  expect(after, `before: ${JSON.stringify(before)}`).toEqual(before)
})
