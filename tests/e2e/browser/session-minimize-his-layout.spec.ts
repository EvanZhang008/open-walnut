/**
 * Minimize stays reachable in a narrow window with several panels open. With the task list hidden,
 * a panel count of 5 and three panels on the strip (one locked), each header is narrow enough that
 * Minimize could fold into "...", so it must be kept on the header row.
 * Here: every panel header shows Minimize at that size, and a minimized session opened again keeps
 * its mark on a five-panel strip: pushed out by later opens it goes back to the chips, while a
 * session that was never minimized goes to Recent.
 */
import { test, expect, type Page } from '@playwright/test'
import { setPanelMode } from './draft-helpers'
import { holdPanelCountLock } from './panel-count-lock'
import { waitForBoardList } from './home-navigation-helpers'
import { pinTaskbarConfig } from './taskbar-settings-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { taskRowFromSearch } from './home-search-open'

holdPanelCountLock('test')
test.describe.configure({ timeout: 300_000 })
// A narrow desktop viewport, so that several open panels leave little room in each header.
test.use({ viewport: { width: 1320, height: 750 } })

const beat = (page: Page) => (process.env.PW_VIDEO ? page.waitForTimeout(1500) : Promise.resolve())
const column = (page: Page, sid: string) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
const chip = (page: Page, sid: string) => page.locator(`.session-taskbar-chip[data-session-id="${sid}"]`)
const recentPill = (page: Page, sid: string) => page.locator(`.session-taskbar-recent-pill[data-session-id="${sid}"]`)
type T = { taskId: string; sid: string }

async function tasksWithSession(page: Page, n: number): Promise<T[]> {
  const { tasks } = await (await page.request.get('/api/tasks')).json() as { tasks: Array<{ id: string; session_id?: string; phase?: string }> }
  // The fixture task known to open first (as session-taskbar-minimized-mark.spec.ts does).
  const withSession = tasks.filter((t) => t.session_id && t.phase !== 'COMPLETE')
  const picked = [...withSession.filter((t) => t.id === 'pw-task-vscode'), ...withSession.filter((t) => t.id !== 'pw-task-vscode')].slice(0, n)
  expect(picked.length, `${n} fixture tasks with a session`).toBe(n)
  return picked.map((t) => ({ taskId: t.id, sid: t.session_id! }))
}

async function taskList(page: Page, shown: boolean) {
  const search = page.locator('.todo-search-input')
  if ((await search.isVisible()) !== shown) await page.getByRole('button', { name: shown ? 'Show task panel' : 'Hide task panel' }).first().click()
  if (shown) await expect(search).toBeVisible()
  else await expect(search).toBeHidden()
}

async function openFromList(page: Page, t: T) {
  await taskList(page, true)
  const row = await taskRowFromSearch(page, t.taskId, t.taskId)
  await expect(async () => {
    await row.locator('.todo-item-title').click({ timeout: 5_000 })
    await expect(column(page, t.sid)).toBeVisible({ timeout: 10_000 })
  }).toPass({ timeout: 45_000 })
  await page.locator('.todo-search-input').fill('')
  await taskList(page, false)
}

/** Every panel on the strip shows its Minimize key on the header row (not folded into "..."). */
async function expectMinimizeOnEveryPanel(page: Page) {
  const panels = page.locator('.main-page-session-column .session-panel')
  const n = await panels.count()
  expect(n).toBeGreaterThan(0)
  for (let i = 0; i < n; i++) {
    const key = panels.nth(i).locator('.session-panel-window-controls [data-header-id="minimize"]')
    await expect(key, `panel ${i + 1} of ${n}`).toBeVisible()
    await expect(key).not.toHaveAttribute('data-hidden', 'true')
  }
}

test('narrow layout: Minimize on every panel; a minimized session opened again goes back to the chips when five panels push it out', async ({ page }) => {
  await isolateUiPrefs(page)
  await pinTaskbarConfig(page, { taskbar_hide_recent_only: false })
  await page.addInitScript(() => {
    if (sessionStorage.getItem('pw-narrow-layout-seeded')) return
    sessionStorage.setItem('pw-narrow-layout-seeded', '1')
    for (const k of ['home-minimized', 'home-columns']) localStorage.setItem(`open-walnut-layout:${k}`, JSON.stringify({ v: 1, value: [] }))
    for (const k of ['home-recent', 'home-minimized-open']) localStorage.setItem(`open-walnut-layout:${k}`, JSON.stringify({ v: 1, value: null }))
  })
  await setPanelMode(page, '5')
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await waitForBoardList(page)
  const [pinned, a, t1, c, d, e, f] = await tasksWithSession(page, 7)
  // The starting strip: three panels, the rightmost locked.
  await openFromList(page, pinned!)
  await column(page, pinned!.sid).getByRole('button', { name: 'Lock session panel to the right' }).click()
  await openFromList(page, t1!)
  await openFromList(page, a!)
  await expectMinimizeOnEveryPanel(page)
  await beat(page)
  // Task 1 minimized, then opened again from its chip.
  await column(page, t1!.sid).getByRole('button', { name: 'Minimize session to the taskbar' }).click()
  await expect(column(page, t1!.sid)).toHaveCount(0)
  await expect(chip(page, t1!.sid)).toBeVisible()
  await beat(page)
  await chip(page, t1!.sid).locator('.session-taskbar-open').click()
  await expect(column(page, t1!.sid)).toBeVisible({ timeout: 20_000 })
  await expect(chip(page, t1!.sid)).toHaveCount(0)
  await beat(page)
  // Four more opens on a five-panel strip: the first one pushed out was never minimized (Recent),
  // the next is task 1 (back to the chips).
  for (const t of [c!, d!]) { await openFromList(page, t); await beat(page) }
  await expectMinimizeOnEveryPanel(page)
  await openFromList(page, e!)
  await expect(column(page, a!.sid)).toHaveCount(0)
  await expect(recentPill(page, a!.sid)).toBeVisible()
  await beat(page)
  await openFromList(page, f!)
  await expect(column(page, t1!.sid)).toHaveCount(0)
  await expect(chip(page, t1!.sid)).toBeVisible()
  await expect(recentPill(page, t1!.sid)).toHaveCount(0)
  await expectMinimizeOnEveryPanel(page)
  await beat(page)
})
