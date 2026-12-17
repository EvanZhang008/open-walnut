/**
 * The side bars open full screen too (2026-12-10, the user, of the rail's Side panels: "side bar need
 * ot be able to open in fiull screen also"). web/src/components/layout/HomeCompanionPanel.tsx (the
 * agenda's pane is promoted with useFullscreen), CalendarSidePanel.tsx (its Full screen key) and the
 * Scratchpad's own Full screen key (GlobalNotesSection), whose sheet is now as big as every sheet.
 *
 * Scenario matrix:
 *  1. Home: the agenda's Full screen key makes the pane a sheet over the page area (right of the rail,
 *     most of the window), keeping the day the user moved to; the key flips to Exit full screen;
 *     Escape, a click on the backdrop and the key itself each bring it back to a side bar that is
 *     still open; a second round works the same;
 *  2. closing the agenda while full screen closes it and leaves no backdrop; opening it again shows
 *     the side bar, not the sheet;
 *  3. Org with both side bars: the agenda's sheet covers the Scratchpad until its rail icon brings it
 *     out (2026-12-17), then lies right of it, which stays usable beside it; a move to another page
 *     ends the full screen;
 *  4. the Scratchpad's Full screen key opens a sheet named Scratchpad over the same area (right of
 *     the rail, which stays usable), whose words reach the side bar's note; Exit full screen closes it,
 *     and so does a move to another page;
 *  4b. on Org the Scratchpad's sheet covers its side bar, whose editor takes no typing meanwhile
 *     (two editors on one note lose words); one full screen at a time: the agenda's ends the
 *     Scratchpad's, and the Scratchpad's ends the agenda's;
 *  5. a narrow window (1024, where Home's side bars lie over the page in a layer of their own): the
 *     agenda's sheet is above its backdrop, so its own keys take the clicks.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'

const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots/side-bar-fullscreen`
const W = 1512
const H = 900

test.describe.configure({ mode: 'serial' })
test.setTimeout(120_000)

test.beforeAll(() => { fs.mkdirSync(SHOTS, { recursive: true }) })
test.beforeEach(async ({ page }) => {
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: W, height: H })
})

const fsKey = (page: Page, scope: string) => page.getByTestId(`${scope}-calendar`).getByTestId('cal-side-fullscreen')
const agendaBar = (page: Page, scope: string) => page.getByTestId(`${scope}-calendar-bar`)
const backdrop = (page: Page) => page.locator('.open-walnut-fullscreen-backdrop')

async function box(page: Page, testId: string) {
  return page.evaluate((id) => {
    const r = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right) }
  }, testId)
}

async function railRight(page: Page) {
  return page.evaluate(() => Math.round(document.querySelector('.main-content-row')!.getBoundingClientRect().left))
}

async function expectSheet(page: Page, scope: string) {
  await expect(agendaBar(page, scope)).toHaveClass(/open-walnut-fullscreen/)
  await expect(backdrop(page)).toBeVisible()
  await expect(fsKey(page, scope)).toHaveAttribute('aria-label', 'Exit full screen')
  const b = await box(page, `${scope}-calendar-bar`)
  expect(b.w, `the sheet takes most of the window (${JSON.stringify(b)})`).toBeGreaterThan(W * 0.6)
  expect(b.h, `and nearly all its height (${JSON.stringify(b)})`).toBeGreaterThan(H * 0.9)
  return b
}

async function expectSideBar(page: Page, scope: string) {
  await expect(agendaBar(page, scope)).not.toHaveClass(/open-walnut-fullscreen/)
  await expect(agendaBar(page, scope)).toBeVisible()
  await expect(backdrop(page)).toHaveCount(0)
  await expect(fsKey(page, scope)).toHaveAttribute('aria-label', 'Full screen')
  const b = await box(page, `${scope}-calendar-bar`)
  expect(b.w, 'back to a side bar').toBeLessThan(W * 0.5)
}

test('Home: the agenda opens full screen, keeps its day, and leaves it three ways', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('sidebar-toggle-calendar').click()
  const scope = 'home-companion'
  await expect(page.getByTestId(`${scope}-calendar`)).toBeVisible()
  // A day the user moved to stays across the full screen.
  await page.getByTestId(`${scope}-calendar`).getByRole('button', { name: 'Next day' }).click()
  const title = (await page.getByTestId(`${scope}-calendar`).locator('.cal-side-title').textContent())!.trim()
  expect(title).not.toBe('Today')

  for (const leave of ['Escape', 'backdrop', 'key'] as const) {
    await fsKey(page, scope).click()
    const b = await expectSheet(page, scope)
    expect(b.x, 'the sheet starts right of the rail').toBeGreaterThanOrEqual(await railRight(page))
    await expect(page.getByTestId(`${scope}-calendar`).locator('.cal-side-title')).toHaveText(title)
    if (leave === 'Escape') {
      await page.screenshot({ path: `${SHOTS}/home-agenda-fullscreen.png` })
      await page.keyboard.press('Escape')
    } else if (leave === 'backdrop') {
      // The backdrop's strip at the top, outside the sheet.
      await page.mouse.click(b.x + 40, 4)
    } else {
      await fsKey(page, scope).click()
    }
    await expectSideBar(page, scope)
    await expect(page.getByTestId(`${scope}-calendar`).locator('.cal-side-title')).toHaveText(title)
  }

  // Closing it while full screen closes it, with no backdrop left over the page.
  await fsKey(page, scope).click()
  await expectSheet(page, scope)
  await page.getByTestId(`${scope}-calendar`).getByRole('button', { name: 'Close calendar panel' }).click()
  await expect(agendaBar(page, scope)).toBeHidden()
  await expect(backdrop(page)).toHaveCount(0)
  await expect(page.getByTestId('sidebar-toggle-calendar')).toHaveAttribute('aria-pressed', 'false')
  await page.getByTestId('sidebar-toggle-calendar').click()
  await expectSideBar(page, scope)
})

test('Org: the agenda sheet lies beside the Scratchpad its icon brought out, and a page move ends it', async ({ page }) => {
  await page.goto('/org')
  await expect(page.locator('.org-page')).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('sidebar-toggle-calendar').click()
  await page.getByTestId('sidebar-toggle-scratchpad').click()
  const scope = 'page-side-bar'
  await expect(page.getByTestId(`${scope}-scratchpad`)).toBeVisible()
  await fsKey(page, scope).click()
  await expectSheet(page, scope)
  // The sheet covers the Scratchpad until its icon brings it out beside it (2026-12-17).
  await page.getByTestId('sidebar-toggle-scratchpad').click()
  await expect(page.getByTestId('sidebar-toggle-scratchpad')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await box(page, `${scope}-calendar-bar`)).x).toBeGreaterThanOrEqual((await box(page, `${scope}-scratchpad-bar`)).right)
  const sheet = await box(page, `${scope}-calendar-bar`)
  const pad = await box(page, `${scope}-scratchpad-bar`)
  expect(sheet.x, `the sheet starts right of the Scratchpad side bar (${JSON.stringify({ sheet, pad })})`).toBeGreaterThanOrEqual(pad.right)
  // The Scratchpad beside it still takes typing.
  const editor = page.getByTestId(`${scope}-scratchpad`).locator('.tiptap')
  // A click in the note's body (an empty note's cover hands the caret to the editor).
  await page.getByTestId(`${scope}-scratchpad`).locator('.global-notes-body').click()
  await page.keyboard.type('beside the sheet')
  await expect(editor).toContainText('beside the sheet')
  await expect(agendaBar(page, scope)).toHaveClass(/open-walnut-fullscreen/)
  await page.screenshot({ path: `${SHOTS}/org-agenda-fullscreen.png` })
  // Another page ends it; the agenda stays open there as that page keeps it.
  await page.getByTestId('sidebar-core-app-notes').click()
  await expect(page).toHaveURL(/\/notes/)
  await expect(backdrop(page)).toHaveCount(0)
  await expect(page.locator('.side-bar-pane.open-walnut-fullscreen')).toHaveCount(0)
})

test('the Scratchpad opens full screen as the same sheet beside the rail', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('sidebar-toggle-calendar').click()
  await page.getByTestId('sidebar-toggle-scratchpad').click()
  const pane = page.getByTestId('home-companion-scratchpad')
  await expect(pane.locator('.tiptap')).toBeVisible()
  // Docked, both side bars at their narrowest default: every key of the agenda's header is on screen.
  await expect(fsKey(page, 'home-companion')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/docked-both.png` })
  await pane.getByRole('button', { name: 'Full screen', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Scratchpad' })
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('.notes-popup-title')).toHaveText('Scratchpad')
  const b = (await sheet.locator('.notes-popup-container').boundingBox())!
  // It covers the task panel and the side bars, as every full screen sheet does by default (2026-12-17).
  const rail = await railRight(page)
  expect(b.x, `the sheet starts right of the rail (${JSON.stringify({ b, rail })})`).toBeGreaterThan(rail)
  expect(b.width, `most of the window (${JSON.stringify(b)})`).toBeGreaterThan(W * 0.6)
  expect(b.height, `nearly all its height (${JSON.stringify(b)})`).toBeGreaterThan(H * 0.9)
  const words = `full screen words ${Date.now()}`
  await sheet.locator('.tiptap').click()
  await page.keyboard.press('End')
  await page.keyboard.type(` ${words}`)
  await page.screenshot({ path: `${SHOTS}/scratchpad-fullscreen.png` })
  await sheet.getByRole('button', { name: 'Exit full screen' }).click()
  await expect(sheet).toHaveCount(0)
  await expect(pane.locator('.tiptap')).toContainText(words)
  // The rail stays usable: a page move from it ends the sheet.
  await pane.getByRole('button', { name: 'Full screen', exact: true }).click()
  await expect(sheet).toBeVisible()
  await page.getByTestId('sidebar-core-app-notes').click()
  await expect(page).toHaveURL(/\/notes/)
  await expect(sheet).toHaveCount(0)
})

test('a narrow window: the agenda sheet on Home takes its own clicks', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.goto('/')
  await page.getByTestId('sidebar-toggle-calendar').click()
  const scope = 'home-companion'
  await expect(page.getByTestId(`${scope}-calendar`)).toBeVisible()
  await fsKey(page, scope).click()
  await expect(agendaBar(page, scope)).toHaveClass(/open-walnut-fullscreen/)
  const b = await box(page, `${scope}-calendar-bar`)
  expect(b.w, JSON.stringify(b)).toBeGreaterThan(1024 * 0.6)
  // A real click on a key inside the sheet reaches it (under the backdrop it would leave full screen).
  await page.getByTestId(`${scope}-calendar`).getByRole('button', { name: 'Next day' }).click()
  await expect(agendaBar(page, scope)).toHaveClass(/open-walnut-fullscreen/)
  await expect(page.getByTestId(`${scope}-calendar`).locator('.cal-side-title')).not.toHaveText('Today')
  await page.screenshot({ path: `${SHOTS}/narrow-agenda-fullscreen.png` })
  await fsKey(page, scope).click()
  await expect(agendaBar(page, scope)).not.toHaveClass(/open-walnut-fullscreen/)
  await expect(backdrop(page)).toHaveCount(0)
  // With the Scratchpad open too, it waits out of view while the agenda is full screen (in that
  // layer it would show undimmed in the sheet's gutters), and is back after.
  await page.getByTestId('sidebar-toggle-scratchpad').click()
  await expect(page.getByTestId(`${scope}-scratchpad-bar`)).toBeVisible()
  await fsKey(page, scope).click()
  await expect(agendaBar(page, scope)).toHaveClass(/open-walnut-fullscreen/)
  await expect(page.getByTestId(`${scope}-scratchpad-bar`)).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(agendaBar(page, scope)).not.toHaveClass(/open-walnut-fullscreen/)
  await expect(page.getByTestId(`${scope}-scratchpad-bar`)).toBeVisible()
})

test('Org: the Scratchpad sheet leaves one editor typing, and one full screen at a time', async ({ page }) => {
  await page.goto('/org')
  await expect(page.locator('.org-page')).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('sidebar-toggle-calendar').click()
  await page.getByTestId('sidebar-toggle-scratchpad').click()
  const scope = 'page-side-bar'
  const pane = page.getByTestId(`${scope}-scratchpad`)
  await expect(pane.locator('.global-notes-body')).toBeVisible()
  await pane.getByRole('button', { name: 'Full screen', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Scratchpad' })
  await expect(sheet).toBeVisible()
  // The side bar's own editor, under the sheet, takes no typing.
  await expect(pane.locator('.global-notes-body')).toHaveAttribute('inert', '')
  await page.screenshot({ path: `${SHOTS}/org-scratchpad-fullscreen.png` })
  // Leaving the sheet gives the side bar's editor its typing back.
  await sheet.getByRole('button', { name: 'Exit full screen' }).click()
  await expect(sheet).toHaveCount(0)
  await expect(pane.locator('.global-notes-body')).not.toHaveAttribute('inert', '')
  await fsKey(page, scope).click()
  await expect(agendaBar(page, scope)).toHaveClass(/open-walnut-fullscreen/)
  // The Scratchpad brought out beside the agenda's sheet opens its own: the agenda's gives way.
  await page.getByTestId('sidebar-toggle-scratchpad').click()
  await expect(page.getByTestId('sidebar-toggle-scratchpad')).toHaveAttribute('aria-pressed', 'true')
  await pane.getByRole('button', { name: 'Full screen', exact: true }).click()
  await expect(sheet).toBeVisible()
  await expect(agendaBar(page, scope)).not.toHaveClass(/open-walnut-fullscreen/)
  await expect(backdrop(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
})
