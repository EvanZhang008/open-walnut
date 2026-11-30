/**
 * A plugin App beside a session's chat (AppContribution.sessionPane, the split's App view).
 *
 * The fixture plugin (fixtures/plugin-session-pane-plugin/web.mjs) brings two Apps with a pane
 * (Sketch, Notes) and one without (Plain). The flow starts from the session's ⋮ menu (the header
 * has no chip for an App until it was opened; from then on its chip is its tab, like Files):
 *
 *   1. Open → Apps opens the App view in the split; the pane gets the session, its task, its own
 *      path, and the focus (a person opened it). Plain is never offered.
 *   2. The pane picks a document; a reload brings the same App on the same document back, and a
 *      restore does not take the focus.
 *   3. Tabs switch Apps; each App keeps its own document.
 *   4. The Apps row again closes the view (as every view row does); the chat stays.
 *   5. A pane that throws shows the plugin's error under the bar; Close works; reopening mounts
 *      it fresh.
 *   6. The pane's navigate(basePath) opens the standalone App.
 *
 * Runs on a Linux dev host (never the Mac): `walnut-dev webkit tests/e2e/browser/session-app-pane.spec.ts`,
 * or Chromium with `bun x playwright test tests/e2e/browser/session-app-pane.spec.ts`.
 */
import fs from 'node:fs/promises'
import { devices, expect, test, type Locator, type Page } from '@playwright/test'
import { usePluginFixture } from './plugin-fixture'
import { openKebabGroup } from './kebab-group-helpers'

if (process.env.PW_WEBKIT) test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })

const PLUGIN_ID = 'plugin-session-pane-fixture'
const SKETCH_PATH = `/apps/${PLUGIN_ID}~sketch`
const SHOTS = process.env.SESSION_APP_PANE_SHOTS ?? '/tmp/session-app-pane'

test.setTimeout(300_000)
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })

const fixture = usePluginFixture('session-pane')
test.beforeAll(async () => { await fs.mkdir(SHOTS, { recursive: true }) })

/** Home with the seeded session open in a column, the Ask slot off (the column has the room). */
async function openSession(page: Page): Promise<{ panel: Locator; errors: string[] }> {
  const errors: string[] = []
  page.on('pageerror', (error) => { if (!/due to access control checks/.test(error.message)) errors.push(error.message) })
  // Once per tab: a reload keeps the columns (the reload is what the first test checks).
  await page.addInitScript(() => {
    try {
      if (sessionStorage.getItem('pw-session-app-pane-seeded')) return
      sessionStorage.setItem('pw-session-app-pane-seeded', '1')
      localStorage.setItem('open-walnut-home-chat-visible', '0')
      sessionStorage.removeItem('open-walnut-home-session-columns')
      localStorage.removeItem('open-walnut-layout:home-columns')
    } catch { /* storage off */ }
  })
  await page.goto(`${fixture.base()}/`)
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 60_000 })
  const panel = page.locator('.main-page-session-column .session-panel[data-session-id="pw-home-session"]')
  if (!(await panel.isVisible())) {
    await page.locator('.todo-search-input').fill('Home column round')
    await page.locator('.todo-panel-item[data-task-id="pw-task-home-session"] .todo-item-title').click()
  }
  await expect(panel).toBeVisible({ timeout: 30_000 })
  return { panel, errors }
}

const menuOf = (page: Page): Locator => page.locator('.task-kebab-menu:visible')

async function openViewsMenu(panel: Locator): Promise<Locator> {
  await panel.getByRole('button', { name: 'More actions' }).click()
  const menu = menuOf(panel.page())
  await expect(menu).toBeVisible({ timeout: 15_000 })
  return openKebabGroup(menu, 'session-kebab-open')
}

const pane = (page: Page) => page.getByTestId('session-app-pane')
const insidePane = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[data-testid="session-app-pane"]'))

async function shot(page: Page, name: string): Promise<void> {
  const engine = page.context().browser()?.browserType().name() ?? 'browser'
  await page.screenshot({ path: `${SHOTS}/${engine}-${name}.png` })
}

test('the ⋮ menu opens a plugin App beside the chat, kept across a reload, per App', async ({ page }) => {
  const { panel, errors } = await openSession(page)

  // No chip before the first open: the header offers nothing for Apps.
  await expect(panel.locator('.session-panel-header').getByText(/Sketch Fixture|Apps/)).toHaveCount(0)
  await expect(panel.getByTestId('session-app-chip')).toHaveCount(0)

  const group = await openViewsMenu(panel)
  // The row shows once the plugin's Apps have registered (the menu follows the registry).
  const row = group.getByTestId('session-menu-apps')
  await expect(row).toHaveText(/Apps/, { timeout: 60_000 })
  await expect(group.getByText('Plain Fixture')).toHaveCount(0)
  await row.click()

  await expect(pane(page)).toBeVisible({ timeout: 30_000 })
  const sketch = page.getByTestId('pane-fixture-sketch')
  await expect(sketch).toBeVisible()
  await expect(sketch).toHaveAttribute('data-session-id', 'pw-home-session')
  await expect(sketch).toHaveAttribute('data-task-id', 'pw-task-home-session')
  await expect(sketch).toHaveAttribute('data-base-path', SKETCH_PATH)
  await expect(page.getByTestId('pane-fixture-doc')).toHaveText('none')
  // The person opened it: the focus is in the pane.
  await expect.poll(() => insidePane(page)).toBe(true)
  // The chat is still there beside it.
  await expect(panel.locator('.session-panel-chat-col')).toBeVisible()
  await shot(page, '1-sketch-open')

  // A document, then a reload: the same App on the same document, and the focus left alone.
  await page.getByTestId('pane-fixture-pick-b').click()
  await expect(page.getByTestId('pane-fixture-doc')).toHaveText('plans/b.sketch')
  await page.reload()
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('pane-fixture-doc')).toHaveText('plans/b.sketch', { timeout: 60_000 })
  await page.waitForTimeout(500)
  expect(await insidePane(page)).toBe(false)
  await shot(page, '2-restored-after-reload')

  // Tabs: Notes, then back to Sketch, whose document is still b.
  const tabs = pane(page).getByRole('tab')
  await expect(tabs).toHaveText(['Sketch Fixture', 'Notes Fixture'])
  await tabs.nth(1).click()
  await expect(page.getByTestId('pane-fixture-notes')).toHaveText('Notes for pw-home-session')
  await tabs.nth(0).click()
  await expect(page.getByTestId('pane-fixture-doc')).toHaveText('plans/b.sketch')

  // The Apps row again closes the view; the chat stays.
  const again = await openViewsMenu(panel)
  await expect(again.getByTestId('session-menu-apps')).toHaveAttribute('aria-pressed', 'true')
  await again.getByTestId('session-menu-apps').click()
  await expect(pane(page)).toHaveCount(0)
  await expect(panel.locator('.session-panel-chat-col')).toBeVisible()

  // Opened once, the App has its tab in the header (2026-11-20: "open an like file tab kind of
  // thing"): it brings the same App back on its document, and again closes it, never a second one.
  const chip = panel.getByTestId('session-app-chip')
  await expect(chip).toHaveText('Sketch Fixture')
  await chip.click()
  await expect(pane(page)).toHaveCount(1)
  await expect(page.getByTestId('pane-fixture-doc')).toHaveText('plans/b.sketch')
  await expect(chip).toHaveAttribute('aria-pressed', 'true')
  await expect(panel.locator('.session-panel-chat-col')).toBeVisible()
  await shot(page, '3-chip-brings-it-back')
  await chip.click()
  await expect(pane(page)).toHaveCount(0)
  expect(errors).toEqual([])
})

test('a pane that throws stays in its box, closes, and reopens fresh; navigate opens the standalone App', async ({ page }) => {
  const { panel } = await openSession(page)
  const group = await openViewsMenu(panel)
  await group.getByTestId('session-menu-apps').click({ timeout: 60_000 })
  await expect(page.getByTestId('pane-fixture-sketch')).toBeVisible({ timeout: 30_000 })

  await page.getByTestId('pane-fixture-crash').click()
  await expect(pane(page).locator('.plugin-error-boundary')).toContainText('fixture pane crashed')
  // The rest of Walnut is untouched: the chat column still renders.
  await expect(panel.locator('.session-panel-chat-col')).toBeVisible()
  await shot(page, '3-crash-in-box')
  await page.getByTestId('session-app-pane-close').click()
  await expect(pane(page)).toHaveCount(0)

  const reopen = await openViewsMenu(panel)
  await reopen.getByTestId('session-menu-apps').click()
  await expect(page.getByTestId('pane-fixture-sketch')).toBeVisible({ timeout: 30_000 })
  await expect(pane(page).locator('.plugin-error-boundary')).toHaveCount(0)

  await page.getByTestId('pane-fixture-standalone').click()
  await expect.poll(() => new URL(page.url()).pathname).toBe(SKETCH_PATH)
  await expect(page.getByTestId('pane-fixture-sketch-page')).toBeVisible({ timeout: 30_000 })
})

test('in full screen an App beside the chat takes the whole page area by default and keeps a width of its own', async ({ page }) => {
  // 2026-11-30, the user, on full screen with Drawing open: "the drawing default 100% or 99% so
  // drawing really need a lot of sc pae". components/sessions/SheetWidthEdges.tsx.
  await page.setViewportSize({ width: 2560, height: 1400 })
  const { panel } = await openSession(page)
  await page.evaluate(() => { localStorage.removeItem('walnut:session-sheet-width'); localStorage.removeItem('walnut:session-sheet-width:app') })
  await panel.getByRole('button', { name: 'Expand session to full screen' }).click()
  const sheet = page.locator('.session-panel.open-walnut-fullscreen[data-session-id="pw-home-session"]')
  await expect(sheet).toBeVisible()
  const geo = () => sheet.evaluate((p) => {
    const r = p.getBoundingClientRect()
    return { left: r.left, right: r.right, width: r.width, view: window.innerWidth, area: window.innerWidth - parseFloat(getComputedStyle(p).getPropertyValue('--fullscreen-left') || '0') }
  })
  const chat = await geo()
  const row = (await openViewsMenu(sheet)).getByTestId('session-menu-apps')
  await expect(row).toHaveText(/Apps/, { timeout: 60_000 })
  await row.click()
  await expect(pane(page)).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(300)
  const app = await geo()
  expect(app.width, 'the App opens the sheet to the page area, less the gutter').toBeGreaterThan(app.area - 2 * 12 - 2)
  expect(app.view - app.right, 'the backdrop strip stays on the right').toBeGreaterThanOrEqual(11)
  expect(app.width).toBeGreaterThan(chat.width + 200)
  // A drag gives the App sheet its own width; the chat's is untouched.
  const right = sheet.getByTestId('sheet-width-edge-right')
  const b = (await right.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + 300)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2 - 150, b.y + 300, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(200)
  const dragged = await geo()
  expect(dragged.width, 'dragging the edge in narrows the App sheet').toBeLessThan(app.width - 200)
  expect(await page.evaluate(() => localStorage.getItem('walnut:session-sheet-width'))).toBeNull()
  // Back to the chat alone: its own default width.
  await page.getByTestId('session-app-chip').click()
  await expect(pane(page)).toHaveCount(0)
  await page.waitForTimeout(200)
  expect(Math.abs((await geo()).width - chat.width), 'the chat keeps its own width').toBeLessThanOrEqual(1)
  // The App again: the width it was dragged to; a double-click puts back the whole area.
  await page.getByTestId('session-app-chip').click()
  await expect(pane(page)).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(200)
  expect(Math.abs((await geo()).width - dragged.width), 'the App sheet keeps its dragged width').toBeLessThanOrEqual(1)
  await sheet.getByTestId('sheet-width-edge-left').dblclick()
  await page.waitForTimeout(200)
  expect(Math.abs((await geo()).width - app.width), 'a double-click puts back the whole page area').toBeLessThanOrEqual(1)
})
