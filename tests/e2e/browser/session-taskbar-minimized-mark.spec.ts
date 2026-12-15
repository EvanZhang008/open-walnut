/**
 * A minimized session keeps that mark when it is opened again (2026-12-15, the user: "a task 1
 * is minimized ... and then open, and then I open task 2, and 3 ... (assumeing max pannel I set
 * it 2) so task 1 is push to recent ... a minized item can pop back to minimized even if it was
 * squeezed by anotehr task"). On a two-panel strip: task 1 minimized, opened from its chip, then
 * tasks 2 and 3 opened push it out, and it is a chip again, not a Recent pill. Closed with × it
 * loses the mark and goes to Recent.
 */
import { test, expect, type Page } from '@playwright/test'
import { setPanelMode } from './draft-helpers'
import { holdPanelCountLock } from './panel-count-lock'
import { waitForBoardList } from './home-navigation-helpers'
import { pinTaskbarConfig } from './taskbar-settings-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

// Sets the fixture's panel count to 2; the lock puts it back after each test.
holdPanelCountLock('test')
test.describe.configure({ timeout: 180_000 })
// Wide enough for two panels beside the task list; the proof video records at this size.
test.use({ viewport: { width: 1440, height: 900 } })

const RECENT_KEY = 'open-walnut-layout:home-recent'
const CHIPS_KEY = 'open-walnut-layout:home-minimized'
const OPEN_KEY = 'open-walnut-layout:home-minimized-open'

/** A beat a person can follow, only while recording (PW_VIDEO). */
const beat = (page: Page) => (process.env.PW_VIDEO ? page.waitForTimeout(1500) : Promise.resolve())

const column = (page: Page, sid: string) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
const chip = (page: Page, sid: string) => page.locator(`.session-taskbar-chip[data-session-id="${sid}"]`)
const recentPill = (page: Page, sid: string) => page.locator(`.session-taskbar-recent-pill[data-session-id="${sid}"]`)

/** Three fixture tasks that have a session, in a fixed order (the known one first). */
async function threeTasks(page: Page): Promise<Array<{ taskId: string; sid: string }>> {
  const res = await page.request.get('/api/tasks')
  const { tasks } = await res.json() as { tasks: Array<{ id: string; session_id?: string; phase?: string }> }
  const withSession = tasks.filter((t) => t.session_id && t.phase !== 'COMPLETE')
  const known = withSession.filter((t) => t.id === 'pw-task-vscode')
  const picked = [...known, ...withSession.filter((t) => t.id !== 'pw-task-vscode')].slice(0, 3)
  expect(picked.length, 'three fixture tasks with a session').toBe(3)
  return picked.map((t) => ({ taskId: t.id, sid: t.session_id! }))
}

/** Open a task's session from the task list, found by its task id (the search matches ids). */
async function openFromList(page: Page, t: { taskId: string; sid: string }) {
  await page.locator('.todo-search-input').fill(t.taskId)
  const row = page.locator(`.todo-panel-item[data-task-id="${t.taskId}"]`)
  await expect(row).toBeVisible({ timeout: 20_000 })
  // The list settles after the search narrows it; a click on a row still moving is retried.
  await expect(async () => {
    await row.locator('.todo-item-title').click({ timeout: 5_000 })
    await expect(column(page, t.sid)).toBeVisible({ timeout: 10_000 })
  }).toPass({ timeout: 45_000 })
  await page.locator('.todo-search-input').fill('')
}

async function setup(page: Page) {
  // This spec writes Home's columns and taskbar: they stay out of the fixture's shared UI prefs.
  await isolateUiPrefs(page)
  // Recent alone draws the bar too, so a Recent pill can be seen without a chip beside it.
  await pinTaskbarConfig(page, { taskbar_hide_recent_only: false })
  await page.addInitScript(({ r, c, o }) => {
    if (sessionStorage.getItem('pw-minimized-mark-seeded')) return
    sessionStorage.setItem('pw-minimized-mark-seeded', '1')
    localStorage.setItem(c, JSON.stringify({ v: 1, value: [] }))
    localStorage.setItem(r, JSON.stringify({ v: 1, value: null }))
    localStorage.setItem(o, JSON.stringify({ v: 1, value: null }))
    localStorage.setItem('open-walnut-layout:home-columns', JSON.stringify({ v: 1, value: [] }))
  }, { r: RECENT_KEY, c: CHIPS_KEY, o: OPEN_KEY })
  await setPanelMode(page, '2')
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await waitForBoardList(page)
}

async function minimizeThenReopen(page: Page, t1: { taskId: string; sid: string }) {
  await openFromList(page, t1)
  await beat(page)
  await column(page, t1.sid).getByRole('button', { name: 'Minimize session to the taskbar' }).click()
  await expect(column(page, t1.sid)).toHaveCount(0)
  await expect(chip(page, t1.sid)).toBeVisible()
  await beat(page)
  // Opened again from its chip.
  await chip(page, t1.sid).locator('.session-taskbar-open').click()
  await expect(column(page, t1.sid)).toBeVisible({ timeout: 20_000 })
  await expect(chip(page, t1.sid)).toHaveCount(0)
  await beat(page)
}

test('a minimized session opened again goes back to the chips when two more sessions push it out of a two-panel strip', async ({ page }) => {
  await setup(page)
  const [t1, t2, t3] = await threeTasks(page)
  await minimizeThenReopen(page, t1!)
  // A reload while it is open on the strip keeps its mark (the mark is saved, not only in memory).
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), OPEN_KEY)).toContain(t1!.sid)
  await page.reload()
  await waitForBoardList(page)
  await expect(column(page, t1!.sid)).toBeVisible({ timeout: 20_000 })
  await beat(page)
  await openFromList(page, t2!)
  await beat(page)
  await openFromList(page, t3!)
  // Task 1 was pushed out: a chip again, not a Recent pill.
  await expect(column(page, t1!.sid)).toHaveCount(0)
  await expect(chip(page, t1!.sid)).toBeVisible()
  await expect(recentPill(page, t1!.sid)).toHaveCount(0)
  await beat(page)
})

test('× on a minimized session opened again takes its mark away: it goes to Recent', async ({ page }) => {
  await setup(page)
  const [t1, t2, t3] = await threeTasks(page)
  await minimizeThenReopen(page, t1!)
  await column(page, t1!.sid).getByRole('button', { name: 'Close session panel' }).click()
  await expect(column(page, t1!.sid)).toHaveCount(0)
  await expect(recentPill(page, t1!.sid)).toBeVisible()
  await expect(chip(page, t1!.sid)).toHaveCount(0)
  await beat(page)
  // Opened again from Recent and pushed out, it stays a Recent session.
  await recentPill(page, t1!.sid).locator('.session-taskbar-open').click()
  await expect(column(page, t1!.sid)).toBeVisible({ timeout: 20_000 })
  await openFromList(page, t2!)
  await openFromList(page, t3!)
  await expect(column(page, t1!.sid)).toHaveCount(0)
  await expect(recentPill(page, t1!.sid)).toBeVisible()
  await expect(chip(page, t1!.sid)).toHaveCount(0)
  await beat(page)
})
