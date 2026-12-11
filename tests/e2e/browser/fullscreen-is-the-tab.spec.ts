/**
 * Full screen is full screen of the TAB, not the whole app (2026-10-27, the user:
 * "during full screen I can still go from home to org for example"). A session
 * panel in full screen fills the page area beside the sidebar; the sidebar stays
 * clickable, another page works as usual, and coming back the panel is still full
 * screen. The column-open yield still drops it (fullscreen-yields-to-column-open).
 * A second click on the open view's tab closes that view and stays full screen
 * (2026-10-27, the user: "it should make this file panel disappear but not exit
 * the full screen").
 * Run both engines: PW_WEBKIT=1 ... for the Mac app.
 */
import { devices, test, expect } from '@playwright/test'
import { enterFilesFullscreen, expectOnTop, openSessionPanel, prepareHome } from './fullscreen-yield-helpers'
import { expectNotShown } from './home-navigation-helpers'

if (process.env.PW_WEBKIT) test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })
test.beforeEach(async ({ page }) => { await prepareHome(page) })

test('the sidebar stays usable in full screen, and the tab is still full screen on the way back', async ({ page }) => {
  const panel = await openSessionPanel(page)
  await enterFilesFullscreen(page, panel)

  // The sheet sits in the page area, not over the sidebar, centred, each side
  // keeping about a tenth of the area (never past a 960px sheet, never under the
  // 12px gutter; 2026-10-31, the user: leave about 10% on the left and right).
  const org = page.getByTestId('sidebar-org')
  // Polled: the strip's 320ms slide-in (a transform on the column) holds the
  // sheet inside the column until it settles.
  await expect.poll(() => page.evaluate(() => {
    const side = document.querySelector('.sidebar')!.getBoundingClientRect().right
    const sheet = document.querySelector('.open-walnut-fullscreen')!.getBoundingClientRect()
    const area = window.innerWidth - side
    const want = Math.max(12, Math.min(area * 0.1, (area - 960) / 2))
    const left = sheet.left - side
    const right = window.innerWidth - sheet.right
    return Math.abs(left - want) <= 1 && Math.abs(right - want) <= 1 ? 'centred' : `left ${left} right ${right} want ${want}`
  })).toBe('centred')
  await expectOnTop(org)

  // Home -> Org by a real sidebar click: Org is on top and scrolls.
  await org.click()
  await expect.poll(() => new URL(page.url()).pathname).toBe('/org')
  const orgPage = page.getByTestId('org-page')
  await expect(orgPage).toBeVisible()
  await expect(page.locator('.open-walnut-fullscreen-backdrop')).toHaveCount(0)
  // Off show outright while away, descendants too: a fixed sheet goes with hidden Home's transform
  // (web/src/utils/home-away.ts), and nothing a child sets of its own brings it back.
  await expect(panel).toHaveClass(/open-walnut-fullscreen-away/)
  await expectNotShown(panel)
  await expectNotShown(panel.locator('*'), 'every part of the sheet is off show')
  await expectOnTop(orgPage)
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
  // Esc on another page is not taken by the hidden sheet.
  await page.keyboard.press('Escape')

  // Back to Home: the panel is full screen again, with its Files tree.
  await page.getByTestId('sidebar-core-app-home').click()
  await expect.poll(() => new URL(page.url()).pathname).toBe('/')
  await expect(panel).toBeVisible()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  await expect(panel).not.toHaveClass(/open-walnut-fullscreen-away/)
  await expect(panel.locator('.session-file-explorer')).toBeVisible()
  await expect(page.locator('.open-walnut-fullscreen-backdrop')).toHaveCount(1)
  await expectOnTop(panel)

  // A click on the backdrop strip beside the sheet still leaves full screen.
  const box = (await panel.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height + 6)
  await expect(panel).not.toHaveClass(/open-walnut-fullscreen/)
})

test('a second click on the open view\'s tab closes that view and stays full screen', async ({ page }) => {
  const panel = await openSessionPanel(page)
  const split = panel.locator('.session-panel-split')
  // Changed carries the count its tab lists ("Changed 3", 0 when none), so it is found by
  // its test id, never by an exact name (browser-spec-ratchets: the Changed chip).
  const tabs = [panel.getByRole('button', { name: 'Files', exact: true }), panel.getByTestId('session-changed-chip')]
  for (const tab of tabs) {
    await tab.click()
    await expect(split).toHaveClass(/is-changed-open/, { timeout: 15_000 })
    await expect(panel).toHaveClass(/open-walnut-fullscreen/)
    // The same tab again: the view goes, the chat fills the sheet, still full screen.
    await tab.click()
    await expect(split).not.toHaveClass(/is-changed-open/)
    await expect(panel.locator('.session-file-explorer')).toHaveCount(0)
    await expect(panel).toHaveClass(/open-walnut-fullscreen/)
    await expect(page.locator('.open-walnut-fullscreen-backdrop')).toHaveCount(1)
    await expect(panel.locator('.chat-input-textarea').first()).toBeVisible()
  }
  // Esc still leaves full screen.
  await page.keyboard.press('Escape')
  await expect(panel).not.toHaveClass(/open-walnut-fullscreen/)
})
