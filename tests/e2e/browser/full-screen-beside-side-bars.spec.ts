/**
 * A full screen sheet covers the task panel and the side bars by default; a click on a side bar's
 * rail icon while the sheet shows brings that side bar out beside it, at the page's left edge, and
 * another click puts it back (2026-12-17, the user, of a full screen chat with Home's task list
 * and Scratchpad beside it: "the full screen need to not show the task... default don't show
 * anything, but if user click one more time for the side bar icon of that, show it"). It replaced
 * the 12-14 rule that kept every open side bar beside the sheet.
 *
 * One check for every sheet and every side bar column, read in one frame: which panes take a press
 * (the ones out beside the sheet, no other), that each lies left of the sheet, and that the sheet
 * keeps its room. The sheets: a Home session panel, the Org node's side bar, and the Agenda's and
 * the Scratchpad's own full screen, on Home and beside the Org page; then a random walk of icon
 * clicks and full screen turns on Home against a model of what should show.
 */
import { expect, test, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, seedColumns } from './draft-helpers'

const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots/full-screen-beside-side-bars`
const agendaToggle = (page: Page) => page.getByTestId('sidebar-toggle-calendar')
const scratchToggle = (page: Page) => page.getByTestId('sidebar-toggle-scratchpad')
type Kind = 'agenda' | 'scratchpad'

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeEach(async ({ page }) => {
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1568, height: 861 })
})

interface Layout {
  sheet: string; sheetLeft: number; sheetWidth: number; mainLeft: number
  /** The side bar panes a press reaches, with their edges. */
  hit: { kind: Kind; left: number; right: number }[]
  /** What a press just right of the rail reaches. */
  atPageEdge: string
  /** A press at the sheet's middle reaches the sheet (no layer lies over it). */
  sheetTakesPress: boolean
  /** The side bar that is itself the sheet (its own full screen), if any. */
  sheetKind: Kind | null
}

async function layout(page: Page): Promise<Layout> {
  return page.evaluate(() => {
    const name = (el: Element | null) => el ? `${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : ''}.${[...el.classList].slice(0, 2).join('.')}` : 'nothing'
    const shown = (el: Element) => el.getClientRects().length > 0 && !el.closest('.main-page-wrapper-hidden')
    const sheet = [...document.querySelectorAll('.open-walnut-fullscreen, .fv-fullscreen, .notes-popup-sheet, .drawing-workspace[data-fullscreen="true"]')].find(shown)
    const main = document.querySelector('.main-content-row')!.getBoundingClientRect()
    const panes = [...document.querySelectorAll('[data-testid="home-companion"], [data-testid="page-side-bar"]')].filter(shown)
      .flatMap((column) => [...column.querySelectorAll<HTMLElement>(':scope > .side-bar-pane')])
      .filter((pane) => shown(pane) && (!sheet || (!pane.contains(sheet) && !sheet.contains(pane))))
    const hit = panes.flatMap((pane) => {
      const b = pane.getBoundingClientRect()
      const at = document.elementFromPoint(b.left + b.width / 2, b.top + Math.min(200, b.height / 2))
      if (!pane.contains(at)) return []
      return [{ kind: (pane.classList.contains('side-bar-pane-agenda') ? 'agenda' : 'scratchpad') as 'agenda' | 'scratchpad', left: Math.round(b.left), right: Math.round(b.right) }]
    })
    const s = sheet?.getBoundingClientRect()
    return {
      sheet: sheet ? name(sheet) : 'none', sheetLeft: s ? Math.round(s.left) : -1, sheetWidth: s ? Math.round(s.width) : 0,
      mainLeft: Math.round(main.left), hit, atPageEdge: name(document.elementFromPoint(main.left + 6, 300)),
      sheetKind: sheet?.classList.contains('side-bar-pane-agenda') ? 'agenda' as const : sheet?.classList.contains('notes-popup-sheet') ? 'scratchpad' as const : null,
      sheetTakesPress: !!s && !!sheet && sheet.contains(document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2)),
    }
  })
}

/** The layout once it has stopped moving (a sheet fades in, and follows a side bar that moved). */
async function settled(page: Page): Promise<Layout> {
  let last = ''
  let r = await layout(page)
  await expect.poll(async () => {
    r = await layout(page)
    const now = JSON.stringify(r)
    const same = now === last
    last = now
    return same
  }, { intervals: [150, 250, 400] }).toBe(true)
  return r
}

/** A sheet keeps at least this much room (FULLSCREEN_AREA_MIN, less its two 12px gutters). */
const SHEET_WIDTH_MIN = 400 - 24 - 2

/** Exactly `kinds` show beside the sheet, left of it, from the page's left edge; nothing else does. */
async function expectShown(page: Page, where: string, kinds: Kind[]) {
  const r = await settled(page)
  console.log(where, JSON.stringify(r))
  expect(r.sheet, `${where}: a full screen sheet shows`).not.toBe('none')
  expect(r.sheetTakesPress, `${where}: a press on the sheet reaches it (${JSON.stringify(r)})`).toBe(true)
  expect(r.hit.map((p) => p.kind).sort(), `${where}: the side bars a press reaches (${JSON.stringify(r)})`).toEqual([...kinds].sort())
  for (const p of r.hit) expect(r.sheetLeft, `${where}: the sheet lies right of the ${p.kind} (${JSON.stringify(r)})`).toBeGreaterThanOrEqual(p.right)
  if (kinds.length) {
    expect(Math.min(...r.hit.map((p) => p.left)), `${where}: the side bars start at the page's left edge`).toBeLessThanOrEqual(r.mainLeft + 1)
    expect(r.atPageEdge, `${where}: nothing of the page shows beside the rail`).toMatch(/side-bar-pane|home-companion|page-side-bar|cal-|global-notes|tiptap|notes/)
  } else {
    expect(r.sheetLeft - r.mainLeft, `${where}: the sheet's area starts at the rail (${JSON.stringify(r)})`).toBeLessThanOrEqual(r.sheetWidth * 0.25)
  }
  expect(r.sheetWidth, `${where}: the sheet keeps its room`).toBeGreaterThanOrEqual(SHEET_WIDTH_MIN)
  for (const [kind, toggle] of [['agenda', agendaToggle(page)], ['scratchpad', scratchToggle(page)]] as const) {
    await expect(toggle, `${where}: the ${kind} icon reads pressed only while it shows`).toHaveAttribute('aria-pressed', String(kinds.includes(kind) || r.sheetKind === kind))
  }
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-${where.replace(/\W+/g, '-')}.png` })
}

async function homeWithSession(page: Page) {
  await seedColumns(page, ['pw-normal-session'])
  await loadHome(page)
  const panel = page.locator('.main-page-session-column .session-panel[data-session-id="pw-normal-session"]')
  await expect(panel).toBeVisible({ timeout: 20_000 })
  return panel
}

test('Home: a full screen sheet covers the task panel and side bars until an icon brings one out', async ({ page }) => {
  const panel = await homeWithSession(page)
  await scratchToggle(page).click()
  await expect(page.getByTestId('home-companion-scratchpad')).toBeVisible()

  await panel.locator('.session-panel-expand').click()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  await expectShown(page, 'home session full screen, by default', [])
  // One more click on the Scratchpad's icon brings it out beside the sheet, over the task panel.
  await scratchToggle(page).click()
  await expectShown(page, 'home scratchpad brought out', ['scratchpad'])
  await page.getByTestId('home-companion-scratchpad').click()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  // A shut Agenda opens straight beside it.
  await agendaToggle(page).click()
  await expectShown(page, 'home agenda opened beside', ['agenda', 'scratchpad'])
  // The Scratchpad's icon again puts it back; it stays open behind the sheet.
  await scratchToggle(page).click()
  await expectShown(page, 'home scratchpad put back', ['agenda'])
  // In a narrow window the Scratchpad beside the Agenda would leave the sheet no room: its icon
  // leaves it covered, and reads so.
  await page.setViewportSize({ width: 1000, height: 800 })
  await expectShown(page, 'home narrow window, agenda out', ['agenda'])
  await scratchToggle(page).click()
  await expectShown(page, 'home narrow window, no room for the scratchpad', ['agenda'])
  // Both out in a wide window, then narrowed: the sheet covers them rather than shrink.
  await page.setViewportSize({ width: 1568, height: 861 })
  await scratchToggle(page).click()
  await expectShown(page, 'home both out', ['agenda', 'scratchpad'])
  await page.setViewportSize({ width: 1000, height: 800 })
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  const narrow = await settled(page)
  expect(narrow.sheetWidth, `a narrow window keeps the sheet's room (${JSON.stringify(narrow)})`).toBeGreaterThanOrEqual(SHEET_WIDTH_MIN)
  await page.setViewportSize({ width: 1568, height: 861 })
  await expectShown(page, 'home both out again in a wide window', ['agenda', 'scratchpad'])

  // Leaving full screen puts the column back in its place, both open.
  await panel.locator('.session-panel-expand').click()
  await expect(panel).not.toHaveClass(/open-walnut-fullscreen/)
  await expect(page.getByTestId('home-companion')).not.toHaveAttribute('data-beside', /.*/)
  await expect(page.getByTestId('home-companion-calendar')).toBeVisible()
  await expect(page.getByTestId('home-companion-scratchpad')).toBeVisible()
  await expect(agendaToggle(page)).toHaveAttribute('aria-pressed', 'true')
  await expect(scratchToggle(page)).toHaveAttribute('aria-pressed', 'true')
  // The next full screen starts covered again.
  await panel.locator('.session-panel-expand').click()
  await expectShown(page, 'home second full screen, by default', [])
  await panel.locator('.session-panel-expand').click()

  // The Agenda's own full screen covers the Scratchpad until its icon brings it out.
  await page.getByTestId('home-companion-calendar').getByRole('button', { name: 'Full screen' }).click()
  await expectShown(page, 'home agenda full screen, by default', [])
  await scratchToggle(page).click()
  await expectShown(page, 'home agenda full screen, scratchpad brought out', ['scratchpad'])
  await page.keyboard.press('Escape')
  await agendaToggle(page).click()
  await scratchToggle(page).click()
})

test('Org: the node side bar and the side bars\' own full screen cover them until an icon brings one out', async ({ page }) => {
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
  await expectShown(page, 'org node side bar full screen, by default', [])
  await scratchToggle(page).click()
  await expectShown(page, 'org scratchpad brought out', ['scratchpad'])
  await agendaToggle(page).click()
  await expectShown(page, 'org agenda brought out too', ['agenda', 'scratchpad'])
  await page.keyboard.press('Escape')
  await page.getByTestId('page-side-bar-scratchpad').getByRole('button', { name: 'Full screen' }).click()
  await expectShown(page, 'org scratchpad full screen, by default', [])
  await agendaToggle(page).click()
  await expectShown(page, 'org scratchpad full screen, agenda brought out', ['agenda'])
  await page.keyboard.press('Escape')
  await agendaToggle(page).click()
  await scratchToggle(page).click()
})

test('a full screen kept behind Home covers nothing on another page, and comes back covered', async ({ page }) => {
  const panel = await homeWithSession(page)
  await panel.locator('.session-panel-expand').click()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  await scratchToggle(page).click()
  await expectShown(page, 'home scratchpad out before leaving', ['scratchpad'])
  await page.getByTestId('sidebar-org').click()
  await expect(page.locator('.org-page')).toBeVisible({ timeout: 30_000 })
  // No sheet shows here: the rail opens and shuts the side bars as it always does.
  for (const [kind, toggle, pane] of [['agenda', agendaToggle(page), 'page-side-bar-calendar'], ['scratchpad', scratchToggle(page), 'page-side-bar-scratchpad']] as const) {
    await toggle.click()
    await expect(page.getByTestId(pane), `org: the ${kind} opens`).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  }
  await expect(page.getByTestId('page-side-bar')).not.toHaveAttribute('data-beside', /.*/)
  await agendaToggle(page).click()
  await expect(page.getByTestId('page-side-bar-calendar'), 'org: the agenda shuts').toBeHidden()
  await expect(page.getByTestId('page-side-bar-scratchpad')).toBeVisible()
  await expect(agendaToggle(page)).toHaveAttribute('aria-pressed', 'false')
  await scratchToggle(page).click()
  await expect(page.getByTestId('page-side-bar-scratchpad')).toBeHidden()
  // Back on Home the kept sheet is full screen again, covering the side bars as a new one would.
  await page.getByTestId('sidebar-core-app-home').click()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/, { timeout: 20_000 })
  await expectShown(page, 'home kept sheet back, by default', [])
  await panel.locator('.session-panel-expand').click()
})

test('Home: a random walk of icon clicks and full screen turns always shows what the user brought out', async ({ page }) => {
  const panel = await homeWithSession(page)
  // A fixed seed, so a failure replays: a small LCG.
  let seed = 20261217
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
  const open = { agenda: false, scratchpad: false }
  const out = new Set<Kind>()
  let full = false
  for (let step = 0; step < 30; step++) {
    const move = rand(3)
    const where = `step ${step}`
    if (move === 2) {
      await panel.locator('.session-panel-expand').click()
      full = !full
      out.clear()
      await expect(panel).toHaveClass(full ? /open-walnut-fullscreen/ : /^(?!.*open-walnut-fullscreen)/)
    } else {
      const kind: Kind = move === 0 ? 'agenda' : 'scratchpad'
      await (kind === 'agenda' ? agendaToggle(page) : scratchToggle(page)).click()
      if (!full) open[kind] = !open[kind]
      else if (open[kind] && out.has(kind)) out.delete(kind)
      else { open[kind] = true; out.add(kind) }
    }
    if (full) {
      await expectShown(page, `${where} (full screen, out: ${[...out].join(' ') || 'none'})`, [...out])
    } else {
      await expect(page.getByTestId('home-companion')).not.toHaveAttribute('data-beside', /.*/)
      for (const kind of ['agenda', 'scratchpad'] as const) {
        await expect((kind === 'agenda' ? agendaToggle(page) : scratchToggle(page)), `${where}: the ${kind} icon`).toHaveAttribute('aria-pressed', String(open[kind]))
      }
    }
  }
  if (full) await panel.locator('.session-panel-expand').click()
})
