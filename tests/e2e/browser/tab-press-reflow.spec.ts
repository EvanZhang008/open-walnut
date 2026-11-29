/**
 * A tab pressed while its bar reflows opens the tab the press went down on (2026-11-29, Settings >
 * Phones & Cloud: the tabs' tags and counts arrived between the press and the release, the release
 * came up on the next tab, and the browser clicked neither, so no tab opened;
 * cloud-host-silent-link.spec.ts failed on it about one run in three). The shared Tab keeps its
 * press (web/src/components/controls/press-keeps-target.ts); guard:
 * tests/web/shared-controls-keep-press.test.ts.
 *
 * Every navigation is a click (the app is entered through a link).
 */
import { expect, test, type Page } from '@playwright/test'

test.setTimeout(120_000)

async function openPhonesCloud(page: Page, baseURL: string | undefined) {
  await page.setContent(`<a href="${new URL('/', baseURL).href}">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut' }).click()
  await page.waitForLoadState('domcontentloaded')
  await page.getByRole('link', { name: /settings/i }).first().click()
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('settings-nav-devices').click()
  await expect(page.getByTestId('pc-tabs')).toBeVisible({ timeout: 30_000 })
}

test('a press on a tab opens it though the bar reflows before the release', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await openPhonesCloud(page, baseURL)
  const devices = page.getByTestId('pc-tab-devices-phones')
  await expect(devices).toBeVisible({ timeout: 30_000 })
  // Wait for the landing to settle on a tab other than All devices, so the press must move it.
  await expect(page.locator('[data-testid^="pc-tab-"][aria-selected="true"]')).toHaveCount(1, { timeout: 30_000 })
  if ((await devices.getAttribute('aria-selected')) === 'true') {
    await page.getByTestId('pc-tab-cloud').click()
    await expect(page.locator('#cloud')).toBeVisible({ timeout: 30_000 })
  }
  const box = (await devices.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  // The bar reflows under the still pointer, as a tag arriving on an earlier tab does: the tab
  // the press went down on moves away and another takes its place.
  await page.evaluate(() => {
    const first = document.querySelector('[data-testid="pc-tabs"] [role="tab"]')
    const wide = document.createElement('span')
    wide.style.display = 'inline-block'
    wide.style.width = '400px'
    wide.textContent = 'Not answering'
    first?.appendChild(wide)
  })
  const under = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('[data-testid]')?.getAttribute('data-testid'), [x, y])
  expect(under, 'the tab moved out from under the pointer').not.toBe('pc-tab-devices-phones')
  await page.mouse.up()
  await expect(page.locator('#devices-phones')).toBeVisible({ timeout: 10_000 })
  await expect(devices).toHaveAttribute('aria-selected', 'true')
})

test('a press that slips off a small control onto its clickable row acts once', async ({ page, baseURL }) => {
  // The review of the change above (2026-11-29): the browser's click for a press that went down on
  // the project header's 13px fold chevron and came up beside it goes to the header row, which
  // folds too; a kept press that also clicked the chevron folded and unfolded in one press.
  await page.setViewportSize({ width: 1200, height: 900 })
  await page.setContent(`<a href="${new URL('/', baseURL).href}">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut' }).click()
  const chevron = page.locator('.todo-panel .collapse-chevron').first()
  await expect(chevron).toBeVisible({ timeout: 60_000 })
  const before = await chevron.getAttribute('aria-expanded')
  const box = (await chevron.boundingBox())!
  // Down just inside the chevron's right edge, up 5px to the right: off it, on its header row, and
  // within a press's slop (SLOP_PX, 6), so the chevron keeps the press.
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width - 2, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width + 3, y)
  expect(await page.evaluate(([px, py]) => !!document.elementFromPoint(px, py)?.closest('.collapse-chevron'), [box.x + box.width + 3, y]), 'the release is off the chevron').toBe(false)
  await page.mouse.up()
  await expect(chevron).toHaveAttribute('aria-expanded', before === 'true' ? 'false' : 'true')
  await page.waitForTimeout(500)
  await expect(chevron, 'one press folds once, never back').toHaveAttribute('aria-expanded', before === 'true' ? 'false' : 'true')
})

test('a press on a tab opens it though the pane swaps and draws the bar again before the release', async ({ page, baseURL }) => {
  // 2026-11-29: the page moved itself to the Cloud tab (Phones & Cloud's landing) just as a press
  // went down on All devices; the new pane drew its own tab bar, so the tab under the press was
  // gone at the release and nothing opened. The press goes to the tab drawn in its place.
  await page.setViewportSize({ width: 1200, height: 900 })
  await openPhonesCloud(page, baseURL)
  const devices = page.getByTestId('pc-tab-devices-phones')
  await expect(page.locator('[data-testid^="pc-tab-"][aria-selected="true"]')).toHaveCount(1, { timeout: 30_000 })
  if ((await devices.getAttribute('aria-selected')) === 'true') {
    await page.getByTestId('pc-tab-cloud').click()
    await expect(page.locator('#cloud')).toBeVisible({ timeout: 30_000 })
  }
  const box = (await devices.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  const pressed = await devices.elementHandle()
  // The page moves itself to another pane (as a landing does): its own tab bar replaces this one.
  await page.evaluate(() => { window.location.hash = '#devices-tailscale' })
  await expect(page.locator('#devices-tailscale')).toBeVisible({ timeout: 10_000 })
  expect(await pressed!.evaluate((el) => el.isConnected), 'the tab the press went down on is gone').toBe(false)
  await page.mouse.up()
  await expect(page.locator('#devices-phones')).toBeVisible({ timeout: 10_000 })
})

test('a press whose tab was drawn again somewhere else opens nothing', async ({ page, baseURL }) => {
  // The review of the change above (2026-11-29): the tab drawn in place of the pressed one gets the
  // press only when the release came up on it; one testid can name another control elsewhere.
  await page.setViewportSize({ width: 1200, height: 900 })
  await openPhonesCloud(page, baseURL)
  const devices = page.getByTestId('pc-tab-devices-phones')
  await expect(page.locator('[data-testid^="pc-tab-"][aria-selected="true"]')).toHaveCount(1, { timeout: 30_000 })
  if ((await devices.getAttribute('aria-selected')) === 'true') {
    await page.getByTestId('pc-tab-cloud').click()
    await expect(page.locator('#cloud')).toBeVisible({ timeout: 30_000 })
  }
  const box = (await devices.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.evaluate(() => { window.location.hash = '#devices-tailscale' })
  await expect(page.locator('#devices-tailscale')).toBeVisible({ timeout: 10_000 })
  // The new bar is drawn lower: what is under the still pointer now is not the tab.
  await page.evaluate(() => {
    const bar = document.querySelector('[data-testid="pc-tabs"]')
    const block = document.createElement('div')
    block.style.height = '400px'
    bar?.parentElement?.insertBefore(block, bar)
  })
  await page.mouse.up()
  await page.waitForTimeout(500)
  await expect(page.locator('#devices-tailscale')).toBeVisible()
  await expect(page.locator('#devices-phones')).toHaveCount(0)
})
