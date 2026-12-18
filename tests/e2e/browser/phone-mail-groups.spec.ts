/**
 * C19 on the grouped inbox, phone sized: a group line's two buttons (Mark
 * read, Group actions) were 24 px boxes 4 px apart. On a phone each is a 32 px
 * box with its own 46 px target, and the two targets meet without overlapping.
 *
 * Runs on the mail grouping fixture (its own server, its own mail), never the
 * Playwright baseURL's data. Navigation is by taps after the first load.
 */
import { expect, test, type Page } from '@playwright/test'
import { ALL_INBOXES, startGroupsFixture, waitLabeled } from './mail-grouping-helpers'
import type { MailFixture, MailFixtureServer } from './mail-review-helpers'
import { PHONE, backButton, findSmallTargets, menuButton, openDrawer } from './phone-helpers'

test.use({
  viewport: PHONE.viewport,
  screen: PHONE.screen,
  deviceScaleFactor: PHONE.deviceScaleFactor,
  isMobile: true,
  hasTouch: true,
  userAgent: PHONE.userAgent,
})
test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

let server: MailFixtureServer | null = null
let fixture: MailFixture | null = null

test.beforeAll(async () => {
  test.setTimeout(300_000)
  ;({ server, fixture } = await startGroupsFixture())
})

test.afterAll(async () => {
  await server?.stop()
})

test('C19: a mail group line on a phone gives each of its two buttons a finger target', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`http://localhost:${fixture!.port}/`)
  await expect(menuButton(page)).toBeVisible({ timeout: 90_000 })
  await openDrawer(page)
  await page.locator('#primary-sidebar').getByTestId('sidebar-core-app-mail').click()
  const line = page.getByTestId('mail-group-row').first()
  await expect(line).toBeVisible({ timeout: 90_000 })
  // The buttons show while the line is hovered or focused (and while its menu is open).
  await line.hover()
  const icons = line.locator('.mail-group-icon')
  await expect(icons.first()).toBeVisible()
  const boxes = await icons.evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect()
    return { w: Math.round(r.width), h: Math.round(r.height), x: r.left }
  }))
  expect(boxes.length).toBeGreaterThan(0)
  for (const b of boxes) expect([b.w, b.h]).toEqual([32, 32])
  if (boxes.length > 1) expect(Math.round(boxes[1]!.x - boxes[0]!.x)).toBeGreaterThanOrEqual(46)
  await line.evaluate((el) => el.setAttribute('data-pw-scan', '1'))
  // What a finger 22 px off each icon's center lands on (for the report when one misses).
  const landed = await icons.evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect(); const cx = r.left + r.width / 2; const cy = r.top + r.height / 2
    return [[-21.5, 0], [21.5, 0], [0, -21.5], [0, 21.5]].map(([dx, dy]) => {
      const t = document.elementFromPoint(cx + dx, cy + dy)
      return t === el || el.contains(t) ? 'self' : `${t?.tagName}.${String(t?.className).split(' ')[0]}`
    })
  }))
  expect(await findSmallTargets(page, '[data-pw-scan]'), JSON.stringify(landed)).toEqual([])
  await page.screenshot({ path: `/tmp/mobile-web/phone-mail-groups-${test.info().project.name}.png` })
  expect(errors).toEqual([])
})

// 2026-12-18, the UI audit at 393 px: the correction card is portalled to the body with keys its two
// steps draw, so it stood outside the phone layer: choice rows 24 px tall and 2 px apart, Cancel and
// Next 28 px with no target, the `Show 1` links inside its sentences 24 px tall.
const CARD = '[data-testid="mail-correct"]'

/**
 * The card's small targets, read at every scroll stop of the card (it scrolls up and down, never
 * sideways). A control whose 44 px the card's top or bottom edge cuts is left to the stop that shows
 * it whole: every row passes through the middle of the card on the way down.
 */
async function smallInCard(page: Page): Promise<string[]> {
  const card = page.locator(CARD)
  const stops = await card.evaluate((el) => {
    const max = Math.max(0, el.scrollHeight - el.clientHeight)
    const step = Math.max(40, Math.floor(el.clientHeight / 3))
    const out: number[] = []
    for (let y = 0; y < max; y += step) out.push(y)
    out.push(max)
    return out
  })
  const found = new Set<string>()
  for (const stop of stops) {
    const box = await card.evaluate((el, top) => { el.scrollTop = top; const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom } }, stop)
    for (const t of await findSmallTargets(page, CARD, undefined, { covered: true })) {
      const mid = t.y + t.height / 2
      if (mid - 22 < box.top || mid + 22 > box.bottom) continue
      found.add(`${t.tag} "${t.label}" ${t.width}x${t.height}`)
    }
  }
  return [...found]
}

test('C19: the mail correction card on a phone gives every choice, key and sentence link a finger target', async ({ page }) => {
  await waitLabeled(fixture!, ALL_INBOXES, 120_000)
  await page.goto(`http://localhost:${fixture!.port}/`)
  await expect(menuButton(page)).toBeVisible({ timeout: 90_000 })
  await openDrawer(page)
  await page.locator('#primary-sidebar').getByTestId('sidebar-core-app-mail').click()
  await expect(page.getByTestId('mail-group-row').first()).toBeVisible({ timeout: 90_000 })
  const row = page.getByTestId('mail-row').first()
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.tap()
  const fix = page.getByTestId('mail-reader-sort-fix')
  await expect(fix).toBeVisible({ timeout: 30_000 })
  await fix.tap()
  const card = page.locator(CARD)
  await expect(card).toBeVisible({ timeout: 15_000 })
  await expect(card).toHaveClass(/is-phone-layer/)
  await expect(card.locator('[data-step="where"]')).toBeVisible({ timeout: 20_000 })
  // The card hangs under the top bar and takes the window's height (under its anchor, the reader's
  // sort line, it had 279 px of this 659 px window: 5 of 15 choices on show).
  await expect.poll(async () => {
    const bar = (await page.locator('.phone-topbar').boundingBox())!
    const box = (await card.boundingBox())!
    const windowHeight = await page.evaluate(() => window.innerHeight)
    return { underBar: box.y >= bar.y + bar.height - 0.5 && box.y <= bar.y + bar.height + 16, tall: box.height >= 480, inWindow: box.y + box.height <= windowHeight + 0.5 }
  }, { timeout: 15_000 }).toEqual({ underBar: true, tall: true, inWindow: true })
  // The card inside the window, never scrolling sideways.
  const reach = () => card.evaluate((el) => {
    const b = el.getBoundingClientRect()
    return { inWindow: b.left >= -0.5 && b.right <= window.innerWidth + 0.5 && b.top >= -0.5 && b.bottom <= window.innerHeight + 0.5, sideways: el.scrollWidth > el.clientWidth + 1 }
  })

  // Step 1: every choice row, the note's mic key, Cancel and Next.
  await expect.poll(() => smallInCard(page), { timeout: 30_000 }).toEqual([])
  const rowHeights = await card.locator('.mail-correct-choice').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))
  expect(rowHeights.length).toBeGreaterThan(2)
  expect(Math.min(...rowHeights), 'every choice row is 44 px tall').toBeGreaterThanOrEqual(43.5)
  expect(await reach()).toEqual({ inWindow: true, sideways: false })

  // New group: its name field and that field's mic key.
  await card.locator('[data-testid="mail-correct-choice"][data-group-id="new"]').scrollIntoViewIfNeeded()
  await card.locator('[data-testid="mail-correct-choice"][data-group-id="new"]').check()
  await expect(card.getByTestId('mail-correct-new-group')).toBeVisible()
  await expect.poll(() => smallInCard(page), { timeout: 30_000 }).toEqual([])

  // Step 2 (drafts only: nothing is written without Save rule, which this test never presses).
  await card.locator('[data-testid="mail-correct-choice"]:not([data-group-id="new"]):not([data-keep="true"])').first().check()
  await card.getByTestId('mail-correct-next').scrollIntoViewIfNeeded()
  await card.getByTestId('mail-correct-next').tap()
  await expect(card.locator('[data-step="rule"]')).toBeVisible({ timeout: 15_000 })
  await expect(card.getByTestId('mail-correct-rule').first()).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => smallInCard(page), { timeout: 30_000 }).toEqual([])
  expect(await reach()).toEqual({ inWindow: true, sideways: false })
  // A sentence link answers a tap, and the open samples leave every target whole.
  const samples = card.getByTestId('mail-correct-samples').first()
  await samples.scrollIntoViewIfNeeded()
  await expect(samples).toBeVisible()
  await samples.tap()
  await expect(card.getByTestId('mail-correct-sample-list').first()).toBeVisible()
  await expect.poll(() => smallInCard(page), { timeout: 30_000 }).toEqual([])

  // Leave without saving.
  await card.getByTestId('mail-correct-back').scrollIntoViewIfNeeded()
  await card.getByTestId('mail-correct-back').tap()
  await expect(card.locator('[data-step="where"]')).toBeVisible()
  await card.getByTestId('mail-correct-cancel').scrollIntoViewIfNeeded()
  await card.getByTestId('mail-correct-cancel').tap()
  await expect(card).toHaveCount(0)

  // The card covers the window, so what is outside it is the top bar. A tap there only closes the
  // card: Back does not also leave the mail.
  await fix.tap()
  await expect(card).toBeVisible({ timeout: 15_000 })
  await backButton(page).tap()
  await expect(card).toHaveCount(0)
  await expect(fix).toBeVisible()
})
