/**
 * A full screen sheet never covers the Agenda or the Scratchpad: on every page each side bar pane
 * that shows stays beside the sheet and takes a press, like the rail (2026-12-14, the user, of a
 * full screen chat over Home's Scratchpad: "scratch pad should be there even if it is full screen",
 * "I said so many time"). Home's own column was missed: the edge the sheets read
 * (pageAreaLeft, --fullscreen-left) counted only the side bar beside other pages.
 *
 * One check for every sheet and every side bar column: no pane of a column on screen lies under
 * the sheet or its backdrop, and a press at each pane's middle reaches the pane. The sheets: a
 * Home session panel, the Org node's side bar, and the Agenda's and the Scratchpad's own full
 * screen, on Home and beside the Org page.
 */
import { expect, test, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, seedColumns } from './draft-helpers'

const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots/full-screen-beside-side-bars`
const agendaToggle = (page: Page) => page.getByTestId('sidebar-toggle-calendar')
const scratchToggle = (page: Page) => page.getByTestId('sidebar-toggle-scratchpad')

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

test.beforeEach(async ({ page }) => {
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1568, height: 861 })
})

interface Beside { sheet: string; sheetLeft: number; panes: { pane: string; right: number; hit: string }[] }

/** Each side bar pane on screen against the full screen sheet that shows, read in one frame. */
async function besideSheet(page: Page): Promise<Beside> {
  return page.evaluate(() => {
    const name = (el: Element | null) => el ? `${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : ''}.${[...el.classList].slice(0, 2).join('.')}` : 'nothing'
    const shown = (el: Element) => el.getClientRects().length > 0 && !el.closest('.main-page-wrapper-hidden')
    const sheet = [...document.querySelectorAll('.open-walnut-fullscreen, .fv-fullscreen, .notes-popup-sheet, .drawing-workspace[data-fullscreen="true"]')].find(shown)
    if (!sheet) return { sheet: 'none', sheetLeft: -1, panes: [] }
    const panes = [...document.querySelectorAll('[data-testid="home-companion"], [data-testid="page-side-bar"]')].filter(shown)
      .flatMap((column) => [...column.querySelectorAll<HTMLElement>(':scope > .side-bar-pane')])
            // The Agenda's pane in full screen is the sheet; the Scratchpad's stays beside its sheet.
      .filter((pane) => shown(pane) && !pane.contains(sheet) && !sheet.contains(pane))
    return {
      sheet: name(sheet),
      sheetLeft: Math.round(sheet.getBoundingClientRect().left),
      panes: panes.map((pane) => {
        const b = pane.getBoundingClientRect()
        const at = document.elementFromPoint(b.left + b.width / 2, b.top + Math.min(200, b.height / 2))
        return { pane: name(pane), right: Math.round(b.right), hit: pane.contains(at) ? 'pane' : name(at) }
      }),
    }
  })
}

/** The sheet's box once it has stopped moving (it fades in, and follows a column that moved). */
async function settledSheet(page: Page): Promise<Beside> {
  let last = ''
  let r = await besideSheet(page)
  await expect.poll(async () => {
    r = await besideSheet(page)
    const now = JSON.stringify(r)
    const same = now === last
    last = now
    return same
  }, { intervals: [150, 250, 400] }).toBe(true)
  return r
}

async function sheetWidth(page: Page): Promise<number> {
  return page.evaluate(() => {
    const sheet = [...document.querySelectorAll('.open-walnut-fullscreen, .fv-fullscreen, .notes-popup-sheet')].find((el) => el.getClientRects().length > 0 && !el.closest('.main-page-wrapper-hidden'))
    return sheet ? Math.round(sheet.getBoundingClientRect().width) : 0
  })
}

/** A sheet keeps at least this much room (FULLSCREEN_AREA_MIN, less its two 12px gutters). */
const SHEET_WIDTH_MIN = 400 - 24 - 2

async function expectBeside(page: Page, where: string, panes: number) {
  const r = await settledSheet(page)
  console.log(where, JSON.stringify(r))
  expect(r.sheet, `${where}: a full screen sheet shows`).not.toBe('none')
  expect(r.panes.length, `${where}: the side bar panes on screen (${JSON.stringify(r)})`).toBe(panes)
  for (const p of r.panes) {
    expect(r.sheetLeft, `${where}: the sheet lies right of ${p.pane} (${JSON.stringify(r)})`).toBeGreaterThanOrEqual(p.right)
    expect(p.hit, `${where}: a press on ${p.pane} reaches it`).toBe('pane')
  }
  expect(await sheetWidth(page), `${where}: the sheet keeps room beside the side bars`).toBeGreaterThanOrEqual(SHEET_WIDTH_MIN)
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-${where.replace(/\W+/g, '-')}.png` })
}

test('Home: a session panel, the Agenda and the Scratchpad in full screen leave the open side bars beside them', async ({ page }) => {
  await seedColumns(page, ['pw-normal-session'])
  await loadHome(page)
  const panel = page.locator('.main-page-session-column .session-panel[data-session-id="pw-normal-session"]')
  await expect(panel).toBeVisible({ timeout: 20_000 })
  await scratchToggle(page).click()
  await expect(page.getByTestId('home-companion-scratchpad')).toBeVisible()

  await panel.locator('.session-panel-expand').click()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  await expectBeside(page, 'home scratchpad, session full screen', 1)
  // A press on the Scratchpad beside the sheet reaches it and leaves the sheet full screen.
  await page.getByTestId('home-companion-scratchpad').click()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  await agendaToggle(page).click()
  await expect(page.getByTestId('home-companion-calendar')).toBeVisible()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  await expectBeside(page, 'home agenda and scratchpad, session full screen', 2)
  // A narrow window lays Home's column over the page: it still stays out from under the sheet.
  await agendaToggle(page).click()
  await page.setViewportSize({ width: 1000, height: 800 })
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  await expectBeside(page, 'home narrow window scratchpad, session full screen', 1)
  // No room beside both side bars there: the sheet covers them rather than shrink to a sliver.
  await agendaToggle(page).click()
  await expect(page.getByTestId('home-companion-calendar')).toBeVisible()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  const narrow = await settledSheet(page)
  console.log('home narrow window both side bars', JSON.stringify(narrow))
  expect(await sheetWidth(page), `a narrow window with both side bars: the sheet keeps its room (${JSON.stringify(narrow)})`).toBeGreaterThanOrEqual(SHEET_WIDTH_MIN)
  await page.setViewportSize({ width: 1568, height: 861 })
  await expectBeside(page, 'home agenda and scratchpad again in a wide window', 2)
  // The column sits right of the task panel: a drag of the panel's edge moves it, and the sheet follows.
  const handle = page.locator('.todo-resize-handle')
  const h = (await handle.boundingBox())!
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
  await page.mouse.down()
  await page.mouse.move(h.x + h.width / 2 - 90, h.y + h.height / 2, { steps: 8 })
  await page.mouse.up()
  await expectBeside(page, 'home task panel narrowed, session full screen', 2)
  await panel.locator('.session-panel-expand').click()
  await expect(panel).not.toHaveClass(/open-walnut-fullscreen/)

  await page.getByTestId('home-companion-calendar').getByRole('button', { name: 'Full screen' }).click()
  await expectBeside(page, 'home agenda full screen', 1)
  await page.keyboard.press('Escape')
  await page.getByTestId('home-companion-scratchpad').getByRole('button', { name: 'Full screen' }).click()
  await expectBeside(page, 'home scratchpad full screen', 2)
  await page.keyboard.press('Escape')
  await agendaToggle(page).click()
  await scratchToggle(page).click()
})

test('Org: the node side bar, the Agenda and the Scratchpad in full screen leave the open side bars beside them', async ({ page }) => {
  await page.goto('/org')
  await expect(page.locator('.org-page')).toBeVisible({ timeout: 30_000 })
  await agendaToggle(page).click()
  await scratchToggle(page).click()
  await expect(page.getByTestId('page-side-bar-scratchpad')).toBeVisible()
  const full = page.getByTestId('org-rail-fullscreen')
  const channels = page.getByTestId('org-channel')
  for (let i = 0; i < await channels.count() && !(await full.isVisible()); i++) {
    await channels.nth(i).click()
    await full.waitFor({ timeout: 3_000 }).catch(() => {})
  }
  await full.click()
  await expectBeside(page, 'org agenda and scratchpad, node side bar full screen', 2)
  await page.keyboard.press('Escape')
  await page.getByTestId('page-side-bar-calendar').getByRole('button', { name: 'Full screen' }).click()
  await expectBeside(page, 'org agenda full screen', 1)
  await page.keyboard.press('Escape')
  await page.getByTestId('page-side-bar-scratchpad').getByRole('button', { name: 'Full screen' }).click()
  await expectBeside(page, 'org scratchpad full screen', 2)
  await page.keyboard.press('Escape')
  await agendaToggle(page).click()
  await scratchToggle(page).click()
})
