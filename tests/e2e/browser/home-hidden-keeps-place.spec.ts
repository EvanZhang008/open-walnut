/**
 * Home, hidden behind another page, comes back as it was left: each chat column where its reader
 * was, the same row at the top of the box.
 *
 * In either engine nothing of hidden Home is read while it is away (useScrollAnchor,
 * SessionChatHistory). That must cost nothing he sees: the boxes keep their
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

/** This page only: the experiment stable_chat_scrollers on (the fixture's config is never written). */
async function keepScrollers(page: Page) {
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const body = await res.json() as { config: { experimental?: Record<string, boolean> } }
    body.config.experimental = { ...(body.config.experimental ?? {}), stable_chat_scrollers: true }
    await route.fulfill({ response: res, json: body })
  })
}

/** How hidden Home looks to the engine and to the reader while another page shows. */
const awayState = (page: Page) => page.evaluate((box) => {
  const wrapper = document.querySelector<HTMLElement>('.main-page-wrapper')!
  const el = document.querySelector<HTMLElement>(box)!
  const ws = getComputedStyle(wrapper)
  // Every point of the window lands on the page in front, never on Home.
  const hits = [[0.5, 0.5], [0.25, 0.3], [0.75, 0.7]].map(([x, y]) => document.elementFromPoint(innerWidth * x!, innerHeight * y!))
  return {
    wrapperVisibility: ws.visibility, wrapperOpacity: ws.opacity, inert: wrapper.inert,
    boxVisibility: getComputedStyle(el).visibility, boxOverflows: el.scrollHeight > el.clientHeight,
    sameBox: (el as HTMLElement & { keptMark?: number }).keptMark === 1,
    homeHit: hits.some((h) => !!h && wrapper.contains(h)),
  }
}, BOX)

/** The Mac app's engine names itself so: the kept way runs on Mac desktop WebKit only (App.tsx). */
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'

test.describe('as the Mac app', () => {
test.use({ userAgent: MAC_SAFARI })
test('with stable_chat_scrollers, hidden Home keeps its scroll boxes through a visit to Org, unseen and inert', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', 'the kept way is the Mac app engine\'s (WebKit)')
  await keepScrollers(page)
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [SID])
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
  const box = page.locator(BOX)
  await expect.poll(() => box.evaluate((el) => el.scrollHeight), { timeout: 30_000 }).toBeGreaterThan(8_000)
  await page.waitForTimeout(2_000)
  await box.hover()
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -900); await page.waitForTimeout(150) }
  await page.waitForTimeout(800)
  const before = await placeOf(page)
  expect(before.scrollTop, 'the reader is part way up').toBeGreaterThan(1_000)
  // A mark only the same element keeps.
  await box.evaluate((el) => { (el as HTMLElement & { keptMark?: number }).keptMark = 1 })

  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_500)
  const away = await awayState(page)
  expect(away, 'Home behind Org: see-through and inert, its box still a scroll box').toEqual({
    wrapperVisibility: 'visible', wrapperOpacity: '0', inert: true,
    boxVisibility: 'visible', boxOverflows: true, sameBox: true, homeHit: false,
  })
  // The keyboard never lands in hidden Home.
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => !!document.activeElement?.closest('.main-page-wrapper')), `Tab ${i + 1}`).toBe(false)
  }

  await page.locator('.sidebar-home-group a[href="/"]').click()
  await expect(box).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(800)
  const back = await page.evaluate((sel) => {
    const wrapper = document.querySelector<HTMLElement>('.main-page-wrapper')!
    return { inert: wrapper.inert, opacity: getComputedStyle(wrapper).opacity, sameBox: (document.querySelector(sel) as HTMLElement & { keptMark?: number }).keptMark === 1 }
  }, BOX)
  expect(back).toEqual({ inert: false, opacity: '1', sameBox: true })
  expect(await placeOf(page), `before: ${JSON.stringify(before)}`).toEqual(before)
})
})
