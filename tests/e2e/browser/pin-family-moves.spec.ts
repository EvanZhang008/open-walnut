/**
 * A task's subtasks move with it when its pin changes from the task menu.
 *
 * 2026-12-07: the user took a leader out of Focus from its row menu ("Pin to") and its
 * workers stayed in Focus. With the `pin_family_moves` experiment every pinned subtask goes
 * where its parent goes (src/core/pin-family.ts): the server moves them in the same write and
 * the page draws the move at once. A subtask that is off the board is never pinned by it, and
 * Undo puts each task back where it was.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { isolateUiPrefs, presetPanelView, selectSection } from './todo-panel-helpers'
import { openKebabGroup } from './kebab-group-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { discoverBrowserFixture } from './codex-test-audit'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const API = `http://localhost:${TEST_PORT}`

test.setTimeout(120_000)
test.describe.configure({ mode: 'serial' })

const litter: string[] = []
let releaseFlags: RestoreServerFlags | undefined

async function json<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  if (!res.ok) throw new Error(`${method} ${path} failed: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}

// The server moves the family and the page draws it from the same switch, read off the server:
// held, so another spec's worker that needs it stays served.
test.beforeAll(async ({ request }) => {
  releaseFlags = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, { pin_family_moves: true })
})
test.afterAll(async ({ request }) => { await releaseFlags?.(request) })

test.beforeEach(async ({ page }) => {
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all' })
})

test.afterEach(async () => {
  for (const id of litter.splice(0).reverse()) {
    await fetch(`${API}/api/focus/batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ task_ids: [id], tier: null, family: false }) }).catch(() => undefined)
    await fetch(`${API}/api/tasks/${id}`, { method: 'DELETE' }).catch(() => undefined)
  }
})

interface Made { id: string; title: string }

async function createTask(title: string, parent?: string): Promise<Made> {
  const body = await json<{ task: Made }>('POST', '/api/tasks', { title, source: 'local', ...(parent ? { parent_task_id: parent } : {}) })
  litter.push(body.task.id)
  return body.task
}

/** Exactly these tasks in a tier (null unpins): the fixture's starting places. */
async function place(tasks: Made[], tier: string | null): Promise<void> {
  await json('POST', '/api/focus/batch', { task_ids: tasks.map((t) => t.id), tier, family: false })
}

/** 'unpinned', 'focus' or 'satellite' for each task, as the server holds it. */
async function places(tasks: Made[]): Promise<string[]> {
  const split = await json<{ pinned_tasks: string[]; focus_tasks: string[] }>('GET', '/api/focus/tasks')
  return tasks.map((t) => (!split.pinned_tasks.includes(t.id) ? 'unpinned' : split.focus_tasks.includes(t.id) ? 'focus' : 'satellite'))
}

/** The pinned order of these tasks among all pins, as the server holds it. */
async function pinnedOrder(tasks: Made[]): Promise<string[]> {
  const ids = new Set(tasks.map((t) => t.id))
  return (await json<{ pinned_tasks: string[] }>('GET', '/api/focus/tasks')).pinned_tasks.filter((id) => ids.has(id))
}

/** A leader in Focus with two workers there, a worker's own worker, one worker placed in Satellite, one off the board. */
async function family(tag: string) {
  const leader = await createTask(`${tag} leader`)
  const workerA = await createTask(`${tag} worker one`, leader.id)
  const workerB = await createTask(`${tag} worker two`, leader.id)
  const deep = await createTask(`${tag} deep worker`, workerA.id)
  const placed = await createTask(`${tag} placed worker`, leader.id)
  const off = await createTask(`${tag} unpinned worker`, leader.id)
  await place([leader, workerA, workerB, deep], 'focus')
  await place([placed], 'satellite')
  await place([off], null)
  const all = [leader, workerA, workerB, deep, placed, off]
  expect(await places(all)).toEqual(['focus', 'focus', 'focus', 'focus', 'satellite', 'unpinned'])
  return { leader, workerA, workerB, deep, placed, off, all }
}

/** A task's row in the list, whichever view draws it (the tier views and All use different row components). */
const row = (page: Page, task: Made) => page.locator(`.todo-panel [data-peek-row][data-task-id="${task.id}"]`)

async function openHome(page: Page, tag: string): Promise<void> {
  await page.evaluate((url) => { location.assign(url) }, API)
  await page.waitForLoadState('networkidle')
  await page.locator('.todo-search-input').fill(tag)
}

/** Open a row's menu; returns the visible menu. */
async function openRowMenu(page: Page, task: Made): Promise<Locator> {
  await expect(row(page, task)).toBeVisible()
  await row(page, task).getByRole('button', { name: 'More actions' }).click()
  const menu = page.locator('.task-kebab-menu:visible')
  await expect(menu).toBeVisible()
  return menu
}

const undoToast = (page: Page) => page.locator('.notification-toast', { has: page.locator('.notification-toast-action', { hasText: 'Undo' }) })

test('unpinning a leader from its menu takes every pinned subtask off the board; Undo puts each back in its own tier', async ({ page }) => {
  const tag = `Famoff${Date.now().toString(36)}`
  const f = await family(tag)
  await openHome(page, tag)

  // Focus holds the leader and the three subtasks in its tier.
  await selectSection(page, 'Focus')
  for (const t of [f.leader, f.workerA, f.workerB, f.deep]) await expect(row(page, t)).toBeVisible()
  const orderBefore = await pinnedOrder(f.all)

  // The lit tier is the pin: clicking it again unpins the leader.
  const menu = await openRowMenu(page, f.leader)
  await (await openKebabGroup(menu, 'kebab-group-pin')).locator('[data-testid^="kebab-pin-"][aria-pressed="true"]').click()

  // The whole family leaves the board in one step, on the page and on the server,
  // the subtask that sat in Satellite included.
  for (const t of [f.leader, f.workerA, f.workerB, f.deep]) await expect(row(page, t)).toHaveCount(0)
  await expect.poll(() => places(f.all), { timeout: 10_000 }).toEqual(['unpinned', 'unpinned', 'unpinned', 'unpinned', 'unpinned', 'unpinned'])
  // They left the view, so the Undo is on a toast, and it says the subtasks went along.
  await expect(undoToast(page)).toContainText('Unpinned')
  await expect(undoToast(page)).toContainText(`${f.leader.title} and 4 subtasks`)

  // Undo: each one back where it was: four in Focus, one in Satellite, the unpinned one untouched.
  await undoToast(page).locator('.notification-toast-action', { hasText: 'Undo' }).click()
  await expect.poll(() => places(f.all), { timeout: 10_000 }).toEqual(['focus', 'focus', 'focus', 'focus', 'satellite', 'unpinned'])
  for (const t of [f.leader, f.workerA, f.workerB, f.deep]) await expect(row(page, t)).toBeVisible()
  // And in the order they had among the pins, the subtasks too.
  await expect.poll(() => pinnedOrder(f.all), { timeout: 10_000 }).toEqual(orderBefore)
})

test('the state the user was in: a leader already off the board, Pin to Satellite brings its Focus subtasks along', async ({ page }) => {
  const tag = `Famsat${Date.now().toString(36)}`
  const f = await family(tag)
  // The leader was taken off the board before the rule existed: its subtasks are still in Focus.
  await place([f.leader], null)
  await openHome(page, tag)
  await selectSection(page, 'Focus')
  for (const t of [f.workerA, f.workerB, f.deep]) await expect(row(page, t)).toBeVisible()

  // The leader is off the board, so All is where this view lists it: its menu offers Pin to.
  await selectSection(page, 'All')
  const menu = await openRowMenu(page, f.leader)
  await (await openKebabGroup(menu, 'kebab-group-pin')).getByTestId('kebab-pin-satellite').click()

  await expect.poll(() => places(f.all), { timeout: 10_000 }).toEqual(['satellite', 'satellite', 'satellite', 'satellite', 'satellite', 'unpinned'])
  await selectSection(page, 'Focus')
  for (const t of [f.workerA, f.workerB, f.deep]) await expect(row(page, t)).toHaveCount(0)
  await selectSection(page, 'Satellite')
  for (const t of [f.leader, f.workerA, f.workerB, f.deep, f.placed]) await expect(row(page, t)).toBeVisible()
  // A subtask that was off the board is never pinned by the move.
  await expect(row(page, f.off)).toHaveCount(0)
})

test('moving a subtask alone moves what is under it, never its leader or its sibling', async ({ page }) => {
  const tag = `Famsub${Date.now().toString(36)}`
  const f = await family(tag)
  await openHome(page, tag)
  await selectSection(page, 'Focus')

  const menu = await openRowMenu(page, f.workerA)
  await (await openKebabGroup(menu, 'kebab-group-pin')).getByTestId('kebab-pin-satellite').click()
  await expect.poll(() => places(f.all), { timeout: 10_000 }).toEqual(['focus', 'satellite', 'focus', 'satellite', 'satellite', 'unpinned'])
  await expect(row(page, f.leader)).toBeVisible()
  await expect(row(page, f.workerB)).toBeVisible()

  // A move the person sees gets no toast: mod+z is its Undo, and it puts both back in Focus.
  await page.locator('.todo-panel').click({ position: { x: 300, y: 500 } })
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => places(f.all), { timeout: 10_000 }).toEqual(['focus', 'focus', 'focus', 'focus', 'satellite', 'unpinned'])
})
