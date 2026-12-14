/**
 * A task panel the person closed stays closed until they open it.
 *
 * 2026-12-14, the user: "if I close the side bar it keep closed until I open it, or click the
 * thing like locate task right, other shouldn't auto open this" (a click on a task link and a
 * completion both opened it). The rule and the asks that do open the panel are in
 * web/src/pages/home-panel-flags.ts (TASK_PANEL_ASKS); tests/web/task-panel-opens-on-ask.test.ts
 * is the source guard that fails on a new writer of the flag. This spec walks what the page does
 * on its own with the panel hidden through its real rail toggle, a column open beside it:
 *   1. a task link opens that task's session and leaves the panel hidden; a Locate opens it;
 *   2. a completion goes on to the next task's open column, and its Undo comes back, with the
 *      panel hidden;
 *   3. a completion whose next task has no column goes nowhere out of sight: no "Next:", the
 *      caret in the column that is left;
 *   4. the last column closing draws the panel on the empty Home without writing its flag (its
 *      own Hide button included), so the next column opened takes its place again;
 *   5. a draft's Save as task leaves it hidden and says so on a toast with an Undo.
 */
import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { answerConfig, draftComposer, homeColumns, loadHome, openDraft, seedColumns, tasksTitled } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdPanelCountLock } from './panel-count-lock'
import { locateFromHeader } from './session-kebab-helpers'
import { endRunningTurn, interruptTurn, startRunningTurn } from './status-section-helpers'
import { openAllTurnFolds, revealCard } from './turn-fold-helpers'

test.use({ viewport: { width: 1440, height: 900 } })
test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)
// The page's own panel count (boot's answerConfig) beside the specs that write the fixture's.
holdPanelCountLock('test')

const FLAG = 'open-walnut-home-todo-visible'
const nav = (page: Page) => page.locator('#home-task-navigation')
const toggle = (page: Page) => page.locator('.sidebar-home-group .app-task-panel-toggle')
const stored = (page: Page) => page.evaluate((key) => localStorage.getItem(key), FLAG)
const column = (page: Page, sid: string) => page.locator(`.main-page-session-column[data-column-id="${sid}"]`)
const toast = (page: Page, title: string) => page.locator('.notification-toast', { has: page.locator('.notification-toast-title', { hasText: title }) })

const made: string[] = []
const sessions: string[] = []
test.afterEach(async ({ request }) => {
  for (const sid of sessions.splice(0)) await endRunningTurn(request, sid)
  for (const id of made.splice(0).reverse()) await request.delete(`/api/tasks/${id}?force=true`).catch(() => undefined)
})

/** A task of this spec's own (the fixture's tasks are shared with the files running beside it). */
async function newTask(request: APIRequestContext, title: string, project: string): Promise<string> {
  const res = await request.post('/api/tasks', { data: { title, source: 'local', project } })
  expect(res.ok(), await res.text()).toBe(true)
  const id = ((await res.json()) as { task: { id: string } }).task.id
  made.push(id)
  return id
}
/** Give the task a session of its own, its turn over. */
async function withSession(request: APIRequestContext, taskId: string): Promise<string> {
  const sid = await startRunningTurn(request, taskId, 2_000)
  sessions.push(sid)
  await interruptTurn(request, sid)
  return sid
}

/** This page's own panel count and the advance after a completion (on by default), never the fixture's. */
async function boot(page: Page, columns: readonly string[]): Promise<void> {
  await isolateUiPrefs(page)
  await answerConfig(page, { ui: { session_panels: '3', next_after_complete: true } })
  if (columns.length) await seedColumns(page, columns)
  await loadHome(page)
  await expect(homeColumns(page)).toHaveCount(columns.length, { timeout: 60_000 })
  await expect(nav(page)).not.toHaveAttribute('inert', '')
}

/** The person hides the panel with its rail toggle. */
async function hidePanel(page: Page): Promise<void> {
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
  await toggle(page).click()
  await expect(nav(page)).toHaveAttribute('inert', '')
  await expect(nav(page)).toHaveClass(/\bcollapsed\b/)
  await expect.poll(() => stored(page)).toBe('false')
}
/** Still as the person left it: not drawn, the toggle off, the flag hidden. */
async function expectStillHidden(page: Page): Promise<void> {
  await expect(nav(page)).toHaveAttribute('inert', '')
  await expect(nav(page)).toHaveClass(/\bcollapsed\b/)
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
  expect(await stored(page)).toBe('false')
}
/** A step the page takes after an answer comes: give it a beat to (wrongly) open the panel. */
async function expectStaysHidden(page: Page): Promise<void> {
  await expectStillHidden(page)
  await page.waitForTimeout(1_500)
  await expectStillHidden(page)
}

/** Keep the 5 s Undo up while the test reads the page (keyboard-triage.spec.ts). */
async function stretchUndoWindow(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = window.setTimeout.bind(window)
    window.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
      original(fn, delay === 5000 ? 120_000 : delay, ...args)) as typeof window.setTimeout
  })
}

test('a task link opens its session and leaves a hidden panel hidden; a Locate opens it', async ({ page }) => {
  // The fixture's transcript (test-server.ts `pw-provenance-session`): a notice whose sender chip
  // names pw-task-001, whose session is pw-mode-test-session.
  const SESSION = 'pw-provenance-session'
  const LINKED_SESSION = 'pw-mode-test-session'
  const LINKED_TASK = 'pw-task-001'
  await boot(page, [SESSION])
  const panel = column(page, SESSION)
  await expect(panel.locator('.provenance-card').first()).toBeVisible({ timeout: 30_000 })
  await hidePanel(page)

  await openAllTurnFolds(panel)
  const notice = panel.locator('.provenance-card[data-envelope-kind="peer-note"]').first()
  const fold = notice.locator('.op-card-main').first()
  await revealCard(page, panel, fold)
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click()
  const chip = notice.locator(`a.provenance-chip-task[data-task-id="${LINKED_TASK}"]`)
  await revealCard(page, panel, chip)
  await chip.click()

  await expect(column(page, LINKED_SESSION)).toBeVisible({ timeout: 30_000 })
  await expect(panel).toBeVisible()
  await expectStaysHidden(page)

  // The person asks where the task is: the panel opens, and says so everywhere.
  await locateFromHeader(column(page, LINKED_SESSION))
  await expect(nav(page)).not.toHaveAttribute('inert', '')
  await expect(nav(page)).not.toHaveClass(/\bcollapsed\b/)
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(() => stored(page)).toBe('true')
  // The row is selected, or the view on screen says where it is (home-navigation.spec.ts).
  const row = nav(page).locator(`:is(.task-focused, .todo-pinned-card-active)[data-task-id="${LINKED_TASK}"]`)
  await expect(row.or(nav(page).getByTestId('todo-offview-note')).first()).toBeVisible({ timeout: 30_000 })
})

test('a completion goes on to the next task, and its Undo comes back, with the panel still hidden', async ({ page, request }) => {
  const stamp = Date.now()
  const project = `PanelClosed${stamp}`
  const done = await newTask(request, `Closed panel done ${stamp}`, project)
  const beside = await newTask(request, `Closed panel beside ${stamp}`, project)
  const next = await newTask(request, `Closed panel next ${stamp}`, project)
  const doneSid = await withSession(request, done)
  const besideSid = await withSession(request, beside)
  const nextSid = await withSession(request, next)
  // The Needs you queue holds the task to complete and one more, its column open: the advance
  // selects it in the list (advance-after-complete.ts), which used to open the panel.
  for (const id of [next, done]) {
    expect((await request.patch(`/api/tasks/${id}`, { data: { phase: 'NEED_ACTION' } })).ok()).toBe(true)
  }
  await stretchUndoWindow(page)
  await boot(page, [doneSid, besideSid, nextSid])
  const ring = column(page, doneSid).locator('.task-quick-phase-btn')
  await expect(ring).toBeVisible({ timeout: 30_000 })
  await hidePanel(page)

  await ring.click()
  await expect(column(page, doneSid)).toHaveCount(0, { timeout: 20_000 })
  const completed = toast(page, 'Task completed')
  await expect(completed).toContainText('Next:', { timeout: 15_000 })
  await expect(column(page, besideSid)).toBeVisible()
  await expectStaysHidden(page)

  await completed.locator('.notification-toast-action', { hasText: 'Undo' }).click()
  await expect(column(page, doneSid)).toHaveCount(1, { timeout: 20_000 })
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${done}`)).json()) as { task?: { phase?: string } }).task?.phase, { timeout: 20_000 }).toBe('NEED_ACTION')
  await expectStaysHidden(page)
})

test('a completion whose next task has no column goes nowhere out of sight: no "Next:", the caret stays in a column', async ({ page, request }) => {
  const stamp = Date.now()
  const project = `PanelNoRow${stamp}`
  const done = await newTask(request, `Closed panel finish ${stamp}`, project)
  const beside = await newTask(request, `Closed panel stays ${stamp}`, project)
  const next = await newTask(request, `Closed panel unseen ${stamp}`, project)
  const doneSid = await withSession(request, done)
  const besideSid = await withSession(request, beside)
  // The next task that needs the person has no session: its only place is a row of the list.
  for (const id of [next, done]) {
    expect((await request.patch(`/api/tasks/${id}`, { data: { phase: 'NEED_ACTION' } })).ok()).toBe(true)
  }
  await stretchUndoWindow(page)
  await boot(page, [doneSid, besideSid])
  const ring = column(page, doneSid).locator('.task-quick-phase-btn')
  await expect(ring).toBeVisible({ timeout: 30_000 })
  await hidePanel(page)

  await ring.click()
  await expect(column(page, doneSid)).toHaveCount(0, { timeout: 20_000 })
  const completed = toast(page, 'Task completed')
  await expect(completed).toBeVisible({ timeout: 15_000 })
  // No row on screen to go to: the toast names no next task, and the keys stay in the column left.
  await expect(completed).not.toContainText('Next:')
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.main-page-session-column')?.getAttribute('data-column-id') ?? null), { timeout: 15_000 }).toBe(besideSid)
  await expectStaysHidden(page)
})

test('the last column closing draws the panel without writing its flag; the next column takes its place again', async ({ page, request }) => {
  const stamp = Date.now()
  const title = `Closed panel last ${stamp}`
  const task = await newTask(request, title, `PanelLast${stamp}`)
  const sid = await withSession(request, task)
  await boot(page, [sid])
  await expect(column(page, sid).locator('.session-panel')).toBeVisible({ timeout: 30_000 })
  await hidePanel(page)

  // Home never draws nothing: with the last column gone the panel is drawn, its flag untouched.
  await column(page, sid).getByRole('button', { name: 'Close session panel' }).click()
  await expect(homeColumns(page)).toHaveCount(0, { timeout: 20_000 })
  await expect(nav(page)).not.toHaveAttribute('inert', '')
  await expect(page.locator('.todo-panel').first()).toBeVisible()
  await page.waitForTimeout(1_500)
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
  expect(await stored(page)).toBe('false')
  // Its own Hide button means hide: pressed here it must not turn the flag on.
  await nav(page).getByRole('button', { name: 'Hide task panel' }).click()
  await page.waitForTimeout(500)
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
  expect(await stored(page)).toBe('false')
  await expect(nav(page)).not.toHaveAttribute('inert', '')

  // A task opened from it: its column takes the panel's place, as the person left things.
  const row = page.locator(`.todo-panel-item[data-task-id="${task}"]`)
  await expect(async () => {
    await page.locator('.todo-search-input').fill(title)
    await expect(row).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 30_000 })
  await row.locator('.todo-item-title').click()
  await expect(column(page, sid)).toBeVisible({ timeout: 30_000 })
  await expectStaysHidden(page)
})

test('Save as task leaves a hidden panel hidden and says the task was made, with an Undo', async ({ page }) => {
  const title = `Closed panel saved ${Date.now()}`
  // A fixture session beside the draft, so Home is not empty once the draft is saved and gone.
  await boot(page, ['pw-normal-session'])
  const draft: Locator = await openDraft(page)
  await hidePanel(page)

  await draftComposer(page).fill(title)
  await expect(draft.locator('.draft-later-btn')).toBeEnabled()
  await draft.locator('.draft-later-btn').click()

  try {
    await expect.poll(async () => (await tasksTitled(page, title)).length, { timeout: 30_000 }).toBe(1)
    // Out of sight, so its toast says it was made and offers the Undo (the UI standard's toast rule).
    const created = toast(page, 'Task created')
    await expect(created).toBeVisible({ timeout: 15_000 })
    await expect(created).toContainText(title)
    await expect(created.locator('.notification-toast-action', { hasText: 'Undo' })).toBeVisible()
    await expect(column(page, 'pw-normal-session')).toBeVisible()
    await expectStaysHidden(page)
  } finally {
    for (const t of await tasksTitled(page, title)) await page.request.delete(`/api/tasks/${t.id}?force=true`).catch(() => undefined)
  }
})
