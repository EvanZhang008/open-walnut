/**
 * Task status you can see and change, Waiting as one of them, and "Snooze until
 * something happens" (user asks 2026-09-28 to 2026-09-30):
 *
 *  1. The task menu has ONE collapsed Status row ("Status: To Do"); a click opens
 *     the five statuses, the lit one is the current status, a click sets another.
 *     Its first row is "Snooze until" (a time or something happening); Dates keep Start.
 *  2. The detail pane's status badge is a button that opens the same five.
 *  3. Waiting IS a status (2026-09-30). Picking it keeps the menu open and shows an
 *     optional "Until" row (the date picker the date rows use); the collapsed row
 *     says "Status: Waiting · until <time>", the task row swaps its circle for an
 *     hourglass and carries an "until" chip, the detail pane says "Waiting until",
 *     and the session's composer has one line about it. A Waiting task stays in
 *     its board tier (Focus stays Focus). A message into the session moves it to
 *     In Progress, and the turn ends as Need Action like any other. Picking a
 *     status by hand ends it and drops the time.
 *  4. The TRIGGER pill is a plain trigger pill again (no SNOOZED mode).
 *  5. "Something happens…" never asks the human to fill a form: it starts a
 *     message to the task's AI that names the skill (/walnut-trigger), and the AI
 *     writes the trigger and sets the task to Waiting. With a session it leads
 *     that session's composer (menu row and the composer's "+" menu, both
 *     idempotent); without one it opens a draft bound to the task, seeded the
 *     same way.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { isolateUiPrefs, presetPanelView } from './todo-panel-helpers'
import { filterChip, removeFilterChip, setStatus } from './filter-bar-helpers'
import { DRAFT_PANEL } from './draft-helpers'
import { endRunningTurn, interruptTurn, presetPanelDesign, setStatusSectionOpen, showSectionCard, startRunningTurn, statusSection, statusSectionCountOf, statusSectionToggle } from './status-section-helpers'
import { composerTextarea, openPanels, openPlusMenu } from './engine-settings-popover-helpers'
import { DEFAULT_WAIT_HOURS } from '../../../src/core/types'
import { TRIGGER_ACTION_LABEL } from '../../../web/src/components/sessions/trigger-picker-model'
import { openKebabGroup } from './kebab-group-helpers'
import { waitForBoardList } from './home-navigation-helpers'
import { taskRowFromSearch } from './home-search-open'

const API = `http://localhost:${process.env.PW_TEST_PORT ?? 3457}`
const SHOTS = '/tmp/waiting-status/shots'
const PREFIX = '/walnut-trigger Snooze this task until: '

test.setTimeout(150_000)
test.describe.configure({ mode: 'serial' })

const litterTasks: string[] = []
const litterRoutines: string[] = []
const litterTurns: string[] = []

test.beforeEach(async ({ page }) => {
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all' })
  await page.setViewportSize({ width: 1280, height: 860 })
})

test.afterEach(async ({ request }) => {
  for (const sid of litterTurns.splice(0)) await endRunningTurn(request, sid)
  for (const id of litterRoutines.splice(0)) await fetch(`${API}/api/routines/${id}`, { method: 'DELETE' }).catch(() => undefined)
  for (const id of litterTasks.splice(0)) await fetch(`${API}/api/tasks/${id}`, { method: 'DELETE' }).catch(() => undefined)
})

async function shot(target: Page | Locator, name: string, browserName: string): Promise<void> {
  await fs.mkdir(SHOTS, { recursive: true })
  await target.screenshot({ path: `${SHOTS}/${browserName}-${name}.png` })
}

async function api(method: string, p: string, body?: unknown): Promise<any> {
  const res = await fetch(`${API}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${text}`)
  return text ? JSON.parse(text) : null
}

async function createTask(title: string): Promise<{ id: string; title: string }> {
  const uniqueTitle = `${title} ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const body = await api('POST', '/api/tasks', { title: uniqueTitle, source: 'local' })
  litterTasks.push(body.task.id)
  return body.task
}

async function taskOf(id: string): Promise<any> {
  return (await api('GET', `/api/tasks/${id}`)).task
}

async function openRowKebab(page: Page, task: { id: string; title: string }): Promise<Locator> {
  const row = await taskRowFromSearch(page, task.title, task.id)
  await row.getByRole('button', { name: 'More actions' }).click()
  const menu = page.locator('.task-kebab-menu:visible')
  await expect(menu).toBeVisible()
  return menu
}

async function openDetail(page: Page, task: { id: string; title: string }): Promise<Locator> {
  const menu = await openRowKebab(page, task)
  await menu.getByText('Task details', { exact: true }).click()
  const detail = page.locator('.todo-detail-pane').filter({ hasText: task.title })
  await expect(detail).toBeVisible()
  return detail
}

const statusPill = (scope: Locator, label: string): Locator => scope.getByRole('radio', { name: label, exact: true })

const ROW_PARTS = {
  'task-status-row': { toggle: '.task-kebab-status-toggle', label: '.task-kebab-status-value' },
  'task-snooze-row': { toggle: '.task-kebab-date-toggle', label: '.task-kebab-date-label' },
} as const
type RowId = keyof typeof ROW_PARTS

/** Open one of the menu's collapsed rows (Status, Snooze until) and return it. */
async function expandRow(menu: Locator, testId: RowId): Promise<Locator> {
  const row = menu.getByTestId(testId)
  const toggle = row.locator(ROW_PARTS[testId].toggle)
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  return row
}
const statusRow = (menu: Locator) => expandRow(menu, 'task-status-row')
const snoozeRow = (menu: Locator) => expandRow(menu, 'task-snooze-row')
/** The collapsed row's words (the caret glyph sits outside them). */
const toggleOf = (menu: Locator, testId: RowId) => menu.getByTestId(testId).locator(ROW_PARTS[testId].label)

async function expectInViewport(page: Page, box: Locator): Promise<void> {
  const b = await box.boundingBox()
  const vp = page.viewportSize()!
  expect(b).toBeTruthy()
  expect(b!.y).toBeGreaterThanOrEqual(0)
  expect(b!.x).toBeGreaterThanOrEqual(0)
  expect(b!.y + b!.height).toBeLessThanOrEqual(vp.height + 1)
  expect(b!.x + b!.width).toBeLessThanOrEqual(vp.width + 1)
}

test('the task menu shows and sets the status; Snooze until is its first row', async ({ page, browserName }) => {
  const task = await createTask('Status row')
  await page.goto('/')
  await page.waitForLoadState('networkidle')

  let menu = await openRowKebab(page, task)
  // Collapsed by default: one row that says the status, no options until clicked.
  // It is not a date row: the menu's first level has one (Snooze until); Start and Due wait in Dates.
  await expect(menu.locator('.task-kebab-date-toggle')).toHaveCount(1)
  await expect(toggleOf(menu, 'task-status-row')).toHaveText(/^Status: Not started/)
  await expect(menu.getByTestId('task-status-row').getByRole('radio')).toHaveCount(0)
  // Snooze until is the menu's first row (2026-11-02, the user: "snooze until should be top").
  await expect(toggleOf(menu, 'task-snooze-row')).toHaveText(/^Snooze until$/)
  await expect(menu.locator('> *').first()).toHaveAttribute('data-testid', 'task-snooze-row')
  await expect((await openKebabGroup(menu, 'kebab-group-dates')).getByTestId('task-start-row').locator('.task-kebab-date-label')).toHaveText(/^Start$/)
  await menu.getByTestId('kebab-group-dates').locator('.task-kebab-group-toggle').click()
  await expect(menu.getByTestId('task-wait-until')).toHaveCount(0)
  await expect(menu.getByTestId('task-status-until')).toHaveCount(0)
  await shot(menu, 'menu-collapsed', browserName)

  let row = await statusRow(menu)
  await expect(row.getByRole('radio')).toHaveText(['Not started', 'Waiting', 'Working', 'Needs you', 'Completed'])
  // The until row belongs to Waiting alone.
  await expect(row.getByTestId('task-status-until')).toHaveCount(0)
  await expect(statusPill(row, 'Not started')).toHaveAttribute('aria-checked', 'true')
  await expect(statusPill(row, 'Needs you')).toHaveAttribute('aria-checked', 'false')
  await expectInViewport(page, menu)
  await shot(menu, 'menu-status-row', browserName)
  // Clicking the row again folds it back.
  await toggleOf(menu, 'task-status-row').click()
  await expect(row.getByRole('radio')).toHaveCount(0)

  row = await statusRow(menu)
  await statusPill(row, 'Needs you').click()
  await expect(page.locator('.task-kebab-menu')).toHaveCount(0)
  await expect.poll(async () => (await taskOf(task.id)).phase, { timeout: 10_000 }).toBe('NEED_ACTION')

  // Reopened: the row says the new status, and it is the lit one.
  menu = await openRowKebab(page, task)
  await expect(toggleOf(menu, 'task-status-row')).toHaveText(/^Status: Needs you/)
  row = await statusRow(menu)
  await expect(statusPill(row, 'Needs you')).toHaveAttribute('aria-checked', 'true')
  await statusPill(row, 'Working').click()
  await expect.poll(async () => (await taskOf(task.id)).phase, { timeout: 10_000 }).toBe('IN_PROGRESS')

  // A lit pill is a no-op that only closes the menu.
  menu = await openRowKebab(page, task)
  await statusPill(await statusRow(menu), 'Working').click()
  await expect(page.locator('.task-kebab-menu')).toHaveCount(0)
  expect((await taskOf(task.id)).phase).toBe('IN_PROGRESS')

  // Snooze from the first row: 8h writes the start date and the row says it.
  menu = await openRowKebab(page, task)
  await (await snoozeRow(menu)).getByRole('button', { name: '8h', exact: true }).click()
  await expect(page.locator('.task-kebab-menu')).toHaveCount(0)
  await expect.poll(async () => Date.parse((await taskOf(task.id)).start_date ?? '') > Date.now(), { timeout: 10_000 }).toBe(true)
  menu = await openRowKebab(page, task)
  await expect(toggleOf(menu, 'task-snooze-row')).toHaveText(/^Snoozed until: \S/)
  await (await snoozeRow(menu)).getByRole('button', { name: 'Clear date' }).click()
  await expect.poll(async () => (await taskOf(task.id)).start_date ?? '', { timeout: 10_000 }).toBe('')

  // Complete from the menu, then back to To Do: a completed task has nothing to snooze.
  menu = await openRowKebab(page, task)
  await statusPill(await statusRow(menu), 'Completed').click()
  await expect.poll(async () => (await taskOf(task.id)).phase, { timeout: 10_000 }).toBe('COMPLETE')
  menu = await openRowKebab(page, task)
  await expect(menu.getByTestId('task-snooze-row')).toHaveCount(0)
  await statusPill(await statusRow(menu), 'Not started').click()
  await expect.poll(async () => (await taskOf(task.id)).phase, { timeout: 10_000 }).toBe('TODO')
})

test('Snooze until offers tomorrow 8 AM, 12 PM and 6 PM on one row', async ({ page, browserName }) => {
  // 2026-11-11, the user: "snooze until should have more options, like tomorrow 8am, 12pm, 6pm".
  const task = await createTask('Tomorrow times')
  await page.goto('/')
  await page.waitForLoadState('networkidle')

  let menu = await openRowKebab(page, task)
  let row = await snoozeRow(menu)
  const tomorrow = row.getByRole('group', { name: 'Tomorrow at' })
  await expect(tomorrow).toHaveText(/^Tomorrow\s*8 AM\s*12 PM\s*6 PM$/)
  // The existing chips stay.
  for (const name of ['30m', '2h', '4h', '8h']) await expect(row.getByRole('button', { name, exact: true })).toBeVisible()
  // One row inside the panel: the label and the three chips share a line, none past the menu's edge.
  const menuBox = (await menu.boundingBox())!
  const tops = new Set<number>()
  for (const el of await tomorrow.locator('.dp-pills-label, .dp-pill').all()) {
    const b = (await el.boundingBox())!
    tops.add(Math.round(b.y + b.height / 2))
    expect(b.x + b.width).toBeLessThanOrEqual(menuBox.x + menuBox.width)
  }
  expect(tops.size).toBe(1)
  await shot(menu, 'snooze-tomorrow-times', browserName)

  // 12 PM writes tomorrow at 12:00 local time as the start date, and the row says it.
  await tomorrow.getByRole('button', { name: 'Tomorrow 12 PM' }).click()
  await expect(page.locator('.task-kebab-menu')).toHaveCount(0)
  const expected = await page.evaluate(() => {
    const n = new Date()
    return new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 12).getTime()
  })
  await expect.poll(async () => Date.parse((await taskOf(task.id)).start_date ?? ''), { timeout: 10_000 }).toBe(expected)
  menu = await openRowKebab(page, task)
  await expect(toggleOf(menu, 'task-snooze-row')).toHaveText(/^Snoozed until: \S/)

  // A second pick replaces it: 6 PM.
  row = await snoozeRow(menu)
  await row.getByRole('button', { name: 'Tomorrow 6 PM' }).click()
  await expect.poll(async () => Date.parse((await taskOf(task.id)).start_date ?? ''), { timeout: 10_000 }).toBe(expected + 6 * 3_600_000)
})

test('Snooze until picks a day at an hour of your own', async ({ page, browserName }) => {
  // 2026-11-11, the user: "可以加一个customized date和hours 啥的吗 ... 现在只有date 没有hours".
  const task = await createTask('Custom hour')
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const localAt = (ymd: string, h: number, m: number) => page.evaluate(([d, hh, mm]) => {
    const [y, mo, da] = (d as string).split('-').map(Number)
    return new Date(y, mo - 1, da, hh as number, mm as number).getTime()
  }, [ymd, h, m] as const)

  // With no hour typed, a day stays a date, as before.
  let menu = await openRowKebab(page, task)
  let row = await snoozeRow(menu)
  await expect(row.getByLabel('Snooze time')).toBeVisible()
  await expect(row.locator('.dp-time-set')).toHaveCount(0)
  const day = await row.locator('.dp-pills > [data-date]').nth(2).getAttribute('data-date')
  await row.locator(`.dp-pills > [data-date="${day}"]`).click()
  await expect.poll(async () => (await taskOf(task.id)).start_date ?? '', { timeout: 10_000 }).toBe(day)

  // Type an hour, then pick a day: that day at that hour.
  menu = await openRowKebab(page, task)
  row = await snoozeRow(menu)
  await row.getByLabel('Snooze time').fill('15:30')
  // The day and its clock as every screen writes them (the one way to write a time, utils/time.ts pointInTime): no weekday.
  await expect(row.locator('.dp-time-set')).toHaveText(/^Set (today|tomorrow|[A-Z][a-z]{2} \d{1,2}(, \d{4})?,) 3:30 PM$/)
  await shot(menu, 'snooze-custom-hour', browserName)
  const later = await row.locator('.dp-pills > [data-date]').nth(4).getAttribute('data-date')
  await row.locator(`.dp-pills > [data-date="${later}"]`).click()
  await expect(page.locator('.task-kebab-menu')).toHaveCount(0)
  await expect.poll(async () => Date.parse((await taskOf(task.id)).start_date ?? ''), { timeout: 10_000 }).toBe(await localAt(later!, 15, 30))

  // The closed row says the hour it was snoozed to, never "4d".
  menu = await openRowKebab(page, task)
  await expect(toggleOf(menu, 'task-snooze-row')).toHaveText(/^Snoozed until: (today|tomorrow|[A-Z][a-z]{2} \d{1,2}(, \d{4})?,) 3:30 PM$/)
  await page.keyboard.press('Escape')
  await expect(page.locator('.task-kebab-menu')).toHaveCount(0)

  // Set keeps the snoozed day and changes only its hour; Enter in the field does the same.
  menu = await openRowKebab(page, task)
  row = await snoozeRow(menu)
  await row.getByLabel('Snooze time').fill('07:05')
  await row.locator('.dp-time-set').click()
  await expect.poll(async () => Date.parse((await taskOf(task.id)).start_date ?? ''), { timeout: 10_000 }).toBe(await localAt(later!, 7, 5))
  menu = await openRowKebab(page, task)
  row = await snoozeRow(menu)
  const field = row.getByLabel('Snooze time')
  await field.fill('18:45')
  await field.press('Enter')
  await expect.poll(async () => Date.parse((await taskOf(task.id)).start_date ?? ''), { timeout: 10_000 }).toBe(await localAt(later!, 18, 45))

  // Reopened, the field starts empty again, so a plain day click stays a date.
  menu = await openRowKebab(page, task)
  row = await snoozeRow(menu)
  await expect(row.getByLabel('Snooze time')).toHaveValue('')

  // An hour already gone by today is refused with a line and writes nothing, from the month and from Set.
  const before = (await taskOf(task.id)).start_date
  await row.getByLabel('Snooze time').fill('00:00')
  const today = await page.evaluate(() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}` })
  // The grid opens on the snoozed day's month (MonthGrid.tsx), and `later` is the fifth day chip:
  // in a month's last days that is next month, with today one step back (2026-11-26: the
  // spec of b5df22551f timed out on a today cell the December grid did not draw).
  if (later!.slice(0, 7) !== today.slice(0, 7)) {
    await expect(row.getByTestId('dp-month')).toHaveAttribute('data-month', later!.slice(0, 7))
    await row.getByTestId('dp-month-prev').click()
  }
  await expect(row.getByTestId('dp-month')).toHaveAttribute('data-month', today.slice(0, 7))
  await row.locator(`.dp-month [data-date="${today}"]`).click()
  await expect(row.getByRole('alert')).toHaveText(/already gone by/)
  await expect(menu).toBeVisible()
  expect((await taskOf(task.id)).start_date).toBe(before)
})

test('the snooze hour takes real keystrokes, in words a person types', async ({ page, browserName }) => {
  const task = await createTask('Typed hour')
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const menu = await openRowKebab(page, task)
  const row = await snoozeRow(menu)
  const field = row.getByLabel('Snooze time')
  await field.click()
  await page.keyboard.type('3:30 pm', { delay: 60 })
  await expect(field).toHaveValue('3:30 pm')
  await expect(row.locator('.dp-time-set')).toHaveText(/3:30 PM$/)
  // Not a time: a day click writes nothing and says how to type one.
  await field.fill('soon')
  await row.locator('.dp-pills > [data-date]').first().click()
  await expect(row.getByRole('alert')).toHaveText(/like 3:30 PM/)
  await field.fill('')
  await field.click()
  await page.keyboard.type('330p', { delay: 60 })
  await shot(menu, 'snooze-typed-hour', browserName)
  const day = await row.locator('.dp-pills > [data-date]').nth(1).getAttribute('data-date')
  await row.locator(`.dp-pills > [data-date="${day}"]`).click()
  const expected = await page.evaluate((d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd, 15, 30).getTime() }, day!)
  await expect.poll(async () => Date.parse((await taskOf(task.id)).start_date ?? ''), { timeout: 10_000 }).toBe(expected)
})

test('the detail pane badge shows the status and changes it', async ({ page, browserName }) => {
  const task = await createTask('Status badge')
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const detail = await openDetail(page, task)
  const badge = detail.getByTestId('task-status-badge')
  await expect(badge).toHaveText(/Not started/)
  await expect(badge).toHaveAttribute('aria-expanded', 'false')

  await badge.click()
  const menu = page.locator('.task-status-menu')
  await expect(menu).toBeVisible()
  await expect(badge).toHaveAttribute('aria-expanded', 'true')
  await expect(menu.getByRole('radio')).toHaveCount(5)
  await expectInViewport(page, menu)
  await shot(detail.locator('.todo-detail-meta'), 'detail-badge', browserName)
  await shot(page, 'detail-badge-menu', browserName)

  // The menu sets the phase; the badge reads the task's user status, which a person's
  // NEED_ACTION makes Needs you once the server has derived it.
  await statusPill(menu, 'Needs you').click()
  await expect(menu).toHaveCount(0)
  await expect.poll(async () => (await taskOf(task.id)).phase, { timeout: 10_000 }).toBe('NEED_ACTION')
  await expect(badge).toHaveText(/Needs you/, { timeout: 10_000 })

  // Escape and an outside click both close it without a change.
  await badge.click()
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  // Escape closed the status menu only, not the detail around it.
  await expect(detail).toBeVisible()
  await badge.click()
  await expect(menu).toBeVisible()
  await detail.locator('.todo-detail-title').click()
  await expect(menu).toHaveCount(0)
  expect((await taskOf(task.id)).phase).toBe('NEED_ACTION')
})

test('Waiting from the menu: the until row, the collapsed row, the task row and the detail pane all say it', async ({ page, browserName }) => {
  const task = await createTask('Waiting on review')
  // Pinned to Focus: a Waiting task stays where it is.
  await api('POST', `/api/focus/tasks/${task.id}`)
  await api('PUT', `/api/focus/tasks/${task.id}/tier`, { tier: 'focus' })
  await page.goto('/')
  await page.waitForLoadState('networkidle')

  let menu = await openRowKebab(page, task)
  let row = await statusRow(menu)
  await statusPill(row, 'Waiting').click()
  // The menu stays open for the optional time; the status is already written.
  await expect(menu).toBeVisible()
  await expect(statusPill(row, 'Waiting')).toHaveAttribute('aria-checked', 'true', { timeout: 10_000 })
  await expect.poll(async () => (await taskOf(task.id)).phase, { timeout: 10_000 }).toBe('WAITING')
  // No time named: the server (and the optimistic row) put the default clock on
  // it, DEFAULT_WAIT_HOURS out, and the until row already shows it with the
  // no-limit button.
  const until = row.getByTestId('task-status-until')
  await expect(until).toBeVisible()
  await expect(until.getByTestId('task-status-until-toggle')).toHaveText(/^Until: /)
  await expect(until.getByTestId('task-status-until-clear')).toHaveText('No limit')
  await expect.poll(async () => (await taskOf(task.id)).wait_until, { timeout: 10_000 }).toBeTruthy()
  const parked = await taskOf(task.id)
  const defaultHoursAhead = (Date.parse(parked.wait_until) - Date.now()) / 3_600_000
  expect(defaultHoursAhead).toBeGreaterThan(DEFAULT_WAIT_HOURS - 0.1)
  expect(defaultHoursAhead).toBeLessThan(DEFAULT_WAIT_HOURS + 0.1)
  await expectInViewport(page, menu)
  await shot(menu, 'menu-waiting-open', browserName)

  // Pick a time: 2 hours from now, through the same picker the date rows use.
  await until.getByTestId('task-status-until-toggle').click()
  await expect(until.locator('.dp-content')).toBeVisible()
  await expectInViewport(page, menu)
  await shot(menu, 'menu-waiting-picker', browserName)
  await until.locator('.dp-pill', { hasText: /^2h$/ }).click()
  await expect(page.locator('.task-kebab-menu')).toHaveCount(0)
  // Wait for the pick itself to be stored: the default clock is already there, so a
  // read before the pick's write lands still sees DEFAULT_WAIT_HOURS.
  const hoursOut = async () => (Date.parse((await taskOf(task.id)).wait_until) - Date.now()) / 3_600_000
  await expect.poll(hoursOut, { timeout: 10_000 }).toBeLessThan(2.1)
  const waiting = await taskOf(task.id)
  expect(waiting.phase).toBe('WAITING')
  expect(waiting.unread).toBeFalsy()
  const hoursAhead = (Date.parse(waiting.wait_until) - Date.now()) / 3_600_000
  expect(hoursAhead).toBeGreaterThan(1.9)
  expect(hoursAhead).toBeLessThan(2.1)
  // Still pinned to Focus: the status did not move it.
  expect(waiting.pinned).toBe(true)
  expect(waiting.focus_tier).toBe('focus')

  // The row: an hourglass instead of the circle, no red dot, an until chip.
  const rowEl = page.locator(`.todo-panel-item[data-task-id="${task.id}"]`)
  await expect(rowEl).toBeVisible()
  await expect(rowEl.locator('.task-unread-dot')).toHaveCount(0)
  await expect(rowEl.getByTitle('Waiting: click to complete')).toBeVisible()
  await expect(rowEl.getByTestId('task-row-wait-until')).toHaveText(/^until /)
  await expect(rowEl.getByTestId('task-trigger-pill')).toHaveCount(0)
  await shot(rowEl, 'row-waiting', browserName)

  // Reopened: the collapsed row says the status and the time; "No limit" drops
  // the clock on purpose (an explicit empty value, not the default again).
  menu = await openRowKebab(page, task)
  await expect(toggleOf(menu, 'task-status-row')).toHaveText(/^Status: Waiting · until /)
  row = await statusRow(menu)
  await expect(row.getByTestId('task-status-until-toggle')).toHaveText(/^Until: /)
  await shot(menu, 'menu-waiting-until', browserName)
  await row.getByTestId('task-status-until-clear').click()
  await expect(page.locator('.task-kebab-menu')).toHaveCount(0)
  await expect.poll(async () => (await taskOf(task.id)).wait_until, { timeout: 10_000 }).toBeUndefined()
  expect((await taskOf(task.id)).phase).toBe('WAITING')
  await expect(rowEl.getByTestId('task-row-wait-until')).toHaveCount(0)
  menu = await openRowKebab(page, task)
  row = await statusRow(menu)
  await expect(row.getByTestId('task-status-until-toggle')).toHaveText(/^Until: no time limit/)
  await page.keyboard.press('Escape')

  // The detail pane: the badge reads Waiting; with a time it says so in the meta line.
  await api('PATCH', `/api/tasks/${task.id}`, { wait_until: new Date(Date.now() + 3 * 3_600_000).toISOString() })
  const detail = await openDetail(page, task)
  await expect(detail.getByTestId('task-status-badge')).toHaveText(/Waiting/)
  await expect(detail.getByTestId('task-detail-wait-until')).toContainText('Waiting until', { timeout: 10_000 })
  await shot(detail.locator('.todo-detail-meta'), 'detail-waiting', browserName)

  // Picking another status by hand ends the wait and drops the time.
  await detail.getByTestId('task-status-badge').click()
  await statusPill(page.locator('.task-status-menu'), 'Not started').click()
  await expect.poll(async () => (await taskOf(task.id)).phase, { timeout: 10_000 }).toBe('TODO')
  expect((await taskOf(task.id)).wait_until).toBeUndefined()
  await expect(detail.getByTestId('task-detail-wait-until')).toHaveCount(0)
})

test('Waiting tasks are out of the list and the tiers by default; Status Waiting brings them back; parking a card fades it out', async ({ page, request, browserName }) => {
  // The folded Waiting and Completed sections under the list are Flat's (the
  // product default); By project folds them inside each project instead.
  await presetPanelDesign(page, 'status')
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  // Both are born pinned (Satellite) like every interactive create; the parked
  // one moves to Focus: a Waiting pin keeps its tier but is not drawn there.
  const parked = await createTask(`Hidewait ${stamp} parked`)
  const plain = await createTask(`Hidewait ${stamp} plain`)
  await api('PUT', `/api/focus/tasks/${parked.id}/tier`, { tier: 'focus' })
  await api('PATCH', `/api/tasks/${parked.id}`, { phase: 'WAITING' })
  expect((await taskOf(parked.id)).focus_tier).toBe('focus')
  // The plain card is open work: a turn runs on it, so it reads Working (a to-do nobody
  // started waits).
  const plainTurn = await startRunningTurn(request, plain.id)
  litterTurns.push(plainTurn)
  await page.goto('/')
  await page.waitForLoadState('networkidle')

  const anyParked = page.locator(`[data-task-id="${parked.id}"]`)
  const plainCard = page.locator(`.todo-pinned-card[data-task-id="${plain.id}"]`)
  // Working folds by default (section-fold-rule.ts): open it, the way a user does.
  await setStatusSectionOpen(page, 'working', true)
  await expect(plainCard).toBeVisible({ timeout: 15_000 })
  await expect(anyParked).toHaveCount(0)
  await shot(page.locator('.todo-panel'), 'show-waiting-off', browserName)

  // The folded "Waiting" section under the list says what the view holds
  // back; opening it draws the parked task there, with the hourglass. (The footer
  // that used to say "N Waiting hidden" became these sections.)
  const waitingHeading = statusSection(page, 'waiting')
  await expect(waitingHeading).toBeVisible({ timeout: 15_000 })
  await expect(statusSectionToggle(page, 'waiting')).toHaveAttribute('aria-expanded', 'false')
  expect(await statusSectionCountOf(page, 'waiting')).toBeGreaterThanOrEqual(1)
  await expect(statusSection(page, 'done')).toBeVisible()
  await expect(statusSectionToggle(page, 'done')).toHaveAttribute('aria-expanded', 'false')
  await shot(waitingHeading, 'waiting-section-folded', browserName)
  await setStatusSectionOpen(page, 'waiting', true)
  // Opening a section is not a filter: no Status chip appears.
  await expect(filterChip(page, 'status')).toHaveCount(0)
  const sectionCard = await showSectionCard(page, 'waiting', parked.id)
  await expect(anyParked).toHaveCount(1)
  await expect(sectionCard.getByTitle('Waiting: click to complete')).toBeVisible()
  await shot(page.locator('.todo-panel'), 'show-waiting-on', browserName)
  await setStatusSectionOpen(page, 'waiting', false)
  await expect(anyParked).toHaveCount(0)

  // Open + Waiting holds every open phase, so it keeps the sections: the parked task
  // stays in the folded Waiting section, not in the list or its tier.
  await setStatus(page, ['Not started', 'Working', 'Needs you', 'Waiting'])
  await expect(filterChip(page, 'status')).toContainText('Open, Waiting')
  await expect(waitingHeading).toBeVisible()
  await expect(statusSectionToggle(page, 'waiting')).toHaveAttribute('aria-expanded', 'false')
  await expect(anyParked).toHaveCount(0)

  // The Status filter is the other way in: Waiting alone (narrower than Open) draws it
  // in its own tier, with no sections. Removing the chip hides it again.
  await setStatus(page, ['Waiting'])
  await expect(filterChip(page, 'status')).toHaveText(/Waiting/)
  await expect(anyParked).toHaveCount(1, { timeout: 15_000 })
  await expect(anyParked).toBeVisible()
  await expect(anyParked.getByTitle('Waiting: click to complete')).toBeVisible()
  await expect(statusSection(page, 'waiting')).toHaveCount(0)
  await removeFilterChip(page, 'status')
  await expect(anyParked).toHaveCount(0)
  await expect(waitingHeading).toBeVisible()

  // Search finds it: the default Status is bypassed while searching (5.7), and a
  // search is one ranked list with no sections.
  await page.locator('.todo-search-input').fill(`Hidewait ${stamp}`)
  await expect(page.locator(`.todo-panel-item[data-task-id="${parked.id}"]`)).toBeVisible({ timeout: 15_000 })
  await expect(statusSection(page, 'waiting')).toHaveCount(0)
  await page.locator('.todo-search-input').fill('')
  await expect(anyParked).toHaveCount(0)
  await expect(waitingHeading).toBeVisible()

  // Parking a visible card from its menu: it holds for the grace, fades, then leaves.
  await plainCard.getByRole('button', { name: 'More actions' }).click()
  const menu = page.locator('.task-kebab-menu:visible')
  const row = await statusRow(menu)
  await statusPill(row, 'Waiting').click()
  await expect(plainCard).toBeVisible()
  await expect.poll(async () => (await taskOf(plain.id)).phase, { timeout: 10_000 }).toBe('WAITING')
  await page.keyboard.press('Escape')
  // Its turn still runs, so it is still Working (Working is a turn that runs now); once
  // the turn ends it waits, and the card leaves Working.
  await page.waitForTimeout(1_200)
  await expect(plainCard).toBeVisible()
  await interruptTurn(request, plainTurn)
  await expect.poll(async () => (await taskOf(plain.id)).phase, { timeout: 10_000 }).toBe('WAITING')
  // The server derives Waiting a moment after the turn ends, inside the echo window of the
  // park this page wrote: the row must still follow it (useTasks takeServerOwned).
  await expect.poll(async () => (await taskOf(plain.id)).user_status?.state, { timeout: 30_000 }).toBe('waiting')
  await expect(plainCard).toHaveCount(0, { timeout: 20_000 })
  // It went to the folded Waiting section.
  await setStatusSectionOpen(page, 'waiting', true)
  await showSectionCard(page, 'waiting', plain.id)
  await setStatusSectionOpen(page, 'waiting', false)
  // A message-free way back: the status by hand. Need Action brings it under Needs you.
  await api('PATCH', `/api/tasks/${plain.id}`, { phase: 'NEED_ACTION' })
  // (A hand-back of a task with a session settles HANDBACK_SETTLE_MS, 20 s, before it is stored.)
  await expect.poll(async () => (await taskOf(plain.id)).user_status?.state, { timeout: 60_000 }).toBe('needs')
  await showSectionCard(page, 'needs', plain.id)
})

test('the status sections count the current view: a tier tab counts its own tier, and Completed shows a tier\'s done pin', async ({ page, browserName }) => {
  // The view-wide Waiting and Completed sections are Flat's.
  await presetPanelDesign(page, 'status')
  // Every tier tab on the bar, so the view can be switched by clicking. "Hide empty
  // tabs" stays at its default (on): a tier whose only tasks are parked is not empty.
  await page.addInitScript(() => {
    localStorage.setItem('walnut-todo-quick-views-visible', 'true')
    localStorage.setItem('walnut-todo-tab-bar-hidden-tabs', '[]')
  })
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  // Born pinned (Satellite): one parked there, one parked in Focus, one done in Focus.
  const parkedSat = await createTask(`Scopewait ${stamp} satellite`)
  const parkedFocus = await createTask(`Scopewait ${stamp} focus`)
  const doneFocus = await createTask(`Scopewait ${stamp} done`)
  await api('PUT', `/api/focus/tasks/${parkedFocus.id}/tier`, { tier: 'focus' })
  await api('PUT', `/api/focus/tasks/${doneFocus.id}/tier`, { tier: 'focus' })
  await api('PATCH', `/api/tasks/${parkedSat.id}`, { phase: 'WAITING' })
  await api('PATCH', `/api/tasks/${parkedFocus.id}`, { phase: 'WAITING' })
  await api('PATCH', `/api/tasks/${doneFocus.id}`, { phase: 'COMPLETE' })
  await page.goto('/')
  await waitForBoardList(page)

  const tab = (name: string) => page.locator('.todo-section-tabs [role="tab"]', { hasText: name }).first()
  // The board shares the fixture with other specs, so the assertions are relative:
  // All counts both parked tasks, the tiers count only their own.
  // The count is kept only once Waiting draws the two tasks parked above. A task parked a moment
  // ago is held out of Waiting for its exit grace (TodoPanel.tsx GRACE_MS, about 3 s; a page that
  // never drew it holds it under Working), so a count read as soon as the list was in came out
  // two short of the one this test ends on whenever the page loaded inside that grace (2026-12-18).
  await setStatusSectionOpen(page, 'waiting', true)
  await showSectionCard(page, 'waiting', parkedSat.id)
  await showSectionCard(page, 'waiting', parkedFocus.id)
  await setStatusSectionOpen(page, 'waiting', false)
  const allWaiting = await statusSectionCountOf(page, 'waiting')
  expect(allWaiting).toBeGreaterThanOrEqual(2)

  await tab('Focus').click()
  await expect(tab('Focus')).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => statusSectionCountOf(page, 'waiting')).toBeLessThanOrEqual(allWaiting - 1)
  const focusWaiting = await statusSectionCountOf(page, 'waiting')
  expect(focusWaiting).toBeGreaterThanOrEqual(1)
  await shot(page.locator('.todo-panel'), 'sections-scope-focus', browserName)
  // Open: the Focus pin is there, the Satellite pin is not (it is not in this view).
  await setStatusSectionOpen(page, 'waiting', true)
  await showSectionCard(page, 'waiting', parkedFocus.id)
  await expect(page.locator(`[data-task-id="${parkedSat.id}"]`)).toHaveCount(0)
  await setStatusSectionOpen(page, 'waiting', false)
  await expect(page.locator(`[data-task-id="${parkedFocus.id}"]`)).toHaveCount(0)
  // The done Focus pin: counted here, and the Completed section draws it.
  const doneCard = page.locator(`[data-task-id="${doneFocus.id}"]`)
  await expect(doneCard).toHaveCount(0)
  expect(await statusSectionCountOf(page, 'done')).toBeGreaterThanOrEqual(1)
  await setStatusSectionOpen(page, 'done', true)
  const doneInSection = await showSectionCard(page, 'done', doneFocus.id)
  await expect(doneInSection).toHaveClass(/todo-pinned-card-done/)
  await shot(page.locator('.todo-panel'), 'sections-scope-focus-completed', browserName)
  await setStatusSectionOpen(page, 'done', false)
  await expect(doneCard).toHaveCount(0)

  await tab('Satellite').click()
  await expect(tab('Satellite')).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => statusSectionCountOf(page, 'waiting')).toBeLessThanOrEqual(allWaiting - 1)
  const satWaiting = await statusSectionCountOf(page, 'waiting')
  expect(satWaiting).toBeGreaterThanOrEqual(1)
  expect(focusWaiting + satWaiting).toBeLessThanOrEqual(allWaiting)
  await setStatusSectionOpen(page, 'waiting', true)
  await showSectionCard(page, 'waiting', parkedSat.id)
  await expect(page.locator(`[data-task-id="${parkedFocus.id}"]`)).toHaveCount(0)
  await setStatusSectionOpen(page, 'waiting', false)

  // Back on All the whole board is counted again.
  await tab('All').click()
  await expect(tab('All')).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => statusSectionCountOf(page, 'waiting')).toBe(allWaiting)
})

test('the Projects view keeps only Running and Collapse; Waiting comes back through Status', async ({ page, browserName }) => {
  // The minibar lives on the Projects view of the tab bar (off by default in this fixture).
  await page.addInitScript(() => localStorage.setItem('walnut-todo-quick-views-visible', 'true'))
  await presetPanelView(page, { section: 'tasks' })
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const parked = await createTask(`Minibarwait ${stamp}`)
  await api('PATCH', `/api/tasks/${parked.id}`, { phase: 'WAITING' })
  await page.goto('/')
  await waitForBoardList(page)
  const rowEl = page.locator(`.todo-panel-item[data-task-id="${parked.id}"]`)
  const bar = page.locator('.todo-minibar')
  await expect(bar).toBeVisible({ timeout: 15_000 })
  // Spec 5.6: no Done, Waiting, Sort or Date buttons, no text glyphs, no View panel hint.
  await expect(page.getByTestId('todo-minibar-waiting')).toHaveCount(0)
  await expect(bar.getByRole('button')).toHaveCount(await bar.locator('.todo-minibar-running').count() + 1)
  await expect(bar.getByRole('button', { name: /(Collapse|Expand) all projects/ })).toBeVisible()
  expect((await bar.innerText()) + (await bar.innerHTML())).not.toMatch(/[\u2713\u29D7\u2195\u25F7\u2303\u2304]|View panel/)
  await expect(rowEl).toHaveCount(0)
  // By project folds a parked task into its project's "Waiting" line: folded,
  // it is drawn nowhere; opened, its row is there, never in the list too.
  const fold = page.locator('[data-testid="project-status-folds"][data-project=""] [data-testid="project-status-fold-waiting"]').first()
  const anyParked = page.locator(`[data-task-id="${parked.id}"]`)
  await expect(fold).toBeVisible({ timeout: 15_000 })
  await expect(anyParked).toHaveCount(0)
  await fold.click()
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  await expect(anyParked).toHaveCount(1, { timeout: 15_000 })
  await expect(rowEl).toHaveCount(0)
  await fold.click()
  await expect(anyParked).toHaveCount(0)
  // Waiting alone (narrower than Open) is a plain filter: the parked task is in the list.
  await setStatus(page, ['Waiting'])
  await expect(rowEl).toBeVisible({ timeout: 15_000 })
  await shot(page.locator('.todo-panel'), 'projects-waiting-on', browserName)
  await setStatus(page, ['Not started', 'Working', 'Needs you'])
  await expect(rowEl).toHaveCount(0)
})

test('the Status filter can show only Waiting tasks; a Waiting task keeps a plain TRIGGER pill', async ({ page, browserName }) => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const waiting = await createTask(`Waitfilter ${stamp} hit`)
  const plain = await createTask(`Waitfilter ${stamp} miss`)
  await api('PATCH', `/api/tasks/${waiting.id}`, { phase: 'WAITING' })
  const trigger = await api('POST', '/api/v1/routines/trigger', {
    run: 'bash ~/.open-walnut/triggers/cr/check.sh', every: '5m', session: waiting.id,
    prompt: 'Tell the user what the review said.',
    description: 'Checks CR 1234 every 5 minutes; fires once when it is approved.',
  })
  litterRoutines.push(trigger.job.id)
  await page.goto('/')
  await waitForBoardList(page)

  const rowEl = page.locator(`.todo-panel-item[data-task-id="${waiting.id}"]`)
  const plainRow = page.locator(`.todo-panel-item[data-task-id="${plain.id}"]`)
  await page.locator('.todo-search-input').fill(`Waitfilter ${stamp}`)
  await expect(rowEl).toBeVisible({ timeout: 15_000 })
  await expect(plainRow).toBeVisible()
  const pill = rowEl.getByTestId('task-trigger-pill')
  await expect(pill).toHaveText('Trigger')
  await expect(pill).not.toHaveAttribute('data-snoozed', 'true')
  await shot(rowEl, 'row-waiting-trigger', browserName)

  // The Status filter offers Waiting and, during a search, a Status chip the user
  // added narrows the results (spec 5.7: search honors added chips).
  await setStatus(page, ['Waiting'])
  await expect(filterChip(page, 'status')).toHaveText(/Waiting/)
  await expect(rowEl).toBeVisible({ timeout: 15_000 })
  await expect(plainRow).toHaveCount(0)
  await shot(page.locator('.todo-panel'), 'filter-waiting-only', browserName)
  // Chip off: both again.
  await removeFilterChip(page, 'status')
  await expect(rowEl).toBeVisible({ timeout: 15_000 })
  await expect(plainRow).toBeVisible()
})

test('"Something happens…" on a task with no session opens a draft bound to it, seeded with the skill', async ({ page, browserName }) => {
  const task = await createTask('Wait no session')
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const menu = await openRowKebab(page, task)
  await snoozeRow(menu)
  await expect(menu.getByTestId('task-wait-until')).toHaveText('Something happens…')
  await shot(menu, 'menu-snooze-open', browserName)
  await menu.getByTestId('task-wait-until').click()
  await expect(page.locator('.task-kebab-menu')).toHaveCount(0)

  const draft = page.locator(DRAFT_PANEL).last()
  await expect(draft).toBeVisible({ timeout: 10_000 })
  await expect(draft).toContainText(task.title)
  const box = draft.locator('.chat-input-textarea')
  await expect(box).toHaveValue(PREFIX)
  await expect(box).toBeFocused()
  await page.keyboard.type('CR 1234 is approved')
  await expect(box).toHaveValue(`${PREFIX}CR 1234 is approved`)
  await shot(draft, 'draft-seeded', browserName)
})

test('"Snooze until something happens" leads the task session\'s composer, from the task menu and from the "+" menu', async ({ page, request, browserName }) => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'pw-wait-until-'))
  const started = await request.post('/api/sessions/quick-start', { data: { cwd, message: '' } })
  expect(started.ok(), await started.text()).toBeTruthy()
  const { sessionId: sid, taskId } = await started.json() as { sessionId: string; taskId: string }
  litterTasks.push(taskId)
  const task = await taskOf(taskId)

  const [panel] = await openPanels(page, [sid])
  const box = composerTextarea(panel)
  await box.fill('ship it')

  // From the task row's menu.
  let menu = await openRowKebab(page, { id: taskId, title: task.title })
  await snoozeRow(menu)
  await menu.getByTestId('task-wait-until').click()
  await expect(box).toHaveValue(`${PREFIX}ship it`)
  await expect(box).toBeFocused()
  // Twice does not stack the words.
  menu = await openRowKebab(page, { id: taskId, title: task.title })
  await snoozeRow(menu)
  await menu.getByTestId('task-wait-until').click()
  await expect(box).toHaveValue(`${PREFIX}ship it`)

  // From the composer's "+" menu itself (one click, not its More flyout), next to
  // "Add a trigger…" (trigger-picker-model.ts).
  await box.fill('the build is green')
  const plus = await openPlusMenu(panel)
  const row = plus.locator('[data-action-id="wait-until"]')
  await expect(row).toBeVisible()
  await expect(row).toHaveText(/Snooze until something happens…/)
  await expect(plus.locator('[data-action-id="trigger"]')).toHaveText(new RegExp(TRIGGER_ACTION_LABEL))
  await shot(plus, 'plus-menu', browserName)
  await row.click()
  await expect(page.locator('.chat-plus-menu')).toHaveCount(0)
  await expect(box).toHaveValue(`${PREFIX}the build is green`)
  await expect(box).toBeFocused()
  await (await openPlusMenu(panel)).locator('[data-action-id="wait-until"]').click()
  await expect(box).toHaveValue(`${PREFIX}the build is green`)
  await shot(panel.locator('.chat-input-container'), 'composer-seeded', browserName)
  await box.fill('')
})

test('a Waiting task\'s header chip says until when and why, and a message moves it to Working, then Needs you', async ({ page, request, browserName }) => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'pw-waiting-session-'))
  const started = await request.post('/api/sessions/quick-start', { data: { cwd, message: '' } })
  expect(started.ok(), await started.text()).toBeTruthy()
  const { sessionId: sid, taskId } = await started.json() as { sessionId: string; taskId: string }
  litterTasks.push(taskId)
  const until = new Date(Date.now() + 2 * 3_600_000).toISOString()
  await api('PATCH', `/api/tasks/${taskId}`, { phase: 'WAITING', wait_until: until })

  const [panel] = await openPanels(page, [sid])
  // The wait is a chip on the header's title row, beside the title (only link tags fold
  // into the tags control), never a bar above the composer.
  const line = panel.locator('.session-panel-title-meta').getByTestId('session-waiting-chip')
  await expect(line).toBeVisible({ timeout: 15_000 })
  await expect(line).toHaveText(/^Wait until /)
  await expect(panel.locator('.session-panel-input .task-waiting-line')).toHaveCount(0)
  // Hover shows the details: the clock, and that a message here ends the wait.
  await line.hover()
  const card = page.getByTestId('session-waiting-card')
  await expect(card).toBeVisible()
  await expect(card).toContainText('Wakes by itself')
  await expect(card).toContainText('A message here moves it to Working.')
  await shot(panel.locator('.session-panel-header'), 'session-waiting-chip', browserName)
  await page.screenshot({ path: `${process.env.WALNUT_TASK_DIR ?? '/tmp'}/shots/fullscreen-band/${browserName}/header-chip-card.png` })
  await page.mouse.move(5, 5)
  await expect(card).toHaveCount(0)

  // A message: In Progress at once, the line goes, and the turn ends as Need Action.
  const box = composerTextarea(panel)
  await box.fill('how is it going?')
  await box.press('Enter')
  await expect.poll(async () => (await taskOf(taskId)).phase, { timeout: 30_000 }).not.toBe('WAITING')
  // The page hears the phase move over its socket: give a loaded machine the time the phase poll above has.
  await expect(line).toHaveCount(0, { timeout: 30_000 })
  await expect(panel.getByText(/I processed your message: how is it going\?/).first()).toBeVisible({ timeout: 60_000 })
  await expect.poll(async () => (await taskOf(taskId)).phase, { timeout: 30_000 }).toBe('NEED_ACTION')
  const after = await taskOf(taskId)
  expect(after.unread).toBe(true)
  expect(after.wait_until).toBeUndefined()
  await shot(panel, 'session-after-message', browserName)

  // Parked again with no time named: the default clock shows; an explicit ""
  // (no limit) is the one way to a wait with no time at all, and the chip says so.
  await api('PATCH', `/api/tasks/${taskId}`, { phase: 'WAITING' })
  await expect(line).toHaveText(/^Wait until \S/, { timeout: 15_000 })
  await api('PATCH', `/api/tasks/${taskId}`, { wait_until: '' })
  await expect(line).toHaveText('Waiting', { timeout: 15_000 })
  await line.hover()
  await expect(page.getByTestId('session-waiting-card')).toContainText('No clock: it waits until something happens', { timeout: 5_000 })
})
