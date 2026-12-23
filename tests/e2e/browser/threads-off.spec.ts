/**
 * Threads off as a whole (the experiment `threads`, src/core/experimental.ts; off for an install
 * that never chose them): what the page shows. The fixture stands for a Walnut with Threads on
 * (test-server.ts), so the test turns the switch off in Settings, in its own window's copy.
 *
 *  1. Settings, Experimental: Threads is one switch, on or off; no other experiment of Threads is
 *     ever listed (2026-12-19: Settings keeps Threads to that one switch).
 *  2. The Org page with Threads off: a VP has Tasks and Brief, no Threads tab, no row of the list
 *     counts a thread, and nothing reads a node's threads.
 *  3. A Walnut that has threads on disk says where they went: one row, "Threads are off", whose
 *     button opens Settings at the switch; Hide takes it away for good.
 *  4. Turned on again, the VP's Threads tab is back with its thread.
 * The fixture is shared: this file makes its own project, and its switch is its window's own.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { nodeOpens } from './thread-sweep-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Orchard ${STAMP}`
const THREAD_TITLE = `Prune the plum tree ${STAMP}`
const made: string[] = []
let leadId = ''
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots`

test.setTimeout(240_000)
test.use({ video: 'on', viewport: { width: 1280, height: 800 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

async function send<T>(request: APIRequestContext, method: 'post' | 'put' | 'patch', url: string, data: unknown): Promise<T> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

async function openRow(page: Page, key: string): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', key)
}

async function openExperimental(page: Page): Promise<void> {
  await page.getByTestId('sidebar-core-app-settings').click()
  await page.getByTestId('settings-nav-experimental').click()
  await expect(page.locator('#experimental-threads')).toBeVisible({ timeout: 30_000 })
}

/** The switches of Threads the list shows, the one named Threads aside: none, on or off. */
const threadSwitches = (page: Page) => page.locator('[id^="experimental-"][id*="thread"]:not(#experimental-threads), #experimental-brief_off, #experimental-ack_means_known')

async function setThreads(page: Page, on: boolean): Promise<void> {
  const toggle = page.locator('#experimental-threads')
  await toggle.scrollIntoViewIfNeeded()
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', String(on))
  // The switch turns at once; the config the page holds moves after the save is read back. The line
  // under the row shows only while that config reads Threads on: wait for it, or the next step's
  // reads race the save.
  await expect(page.getByTestId('experimental-threads-parts')).toHaveCount(on ? 1 : 0, { timeout: 30_000 })
}

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/threads-off-${name}-${test.info().project.name}.png` })
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000)
  // A project with two teams gets a lead (org_contact), and the lead keeps one thread.
  for (const title of [`Mow the orchard ${STAMP}`, `Mend the gate ${STAMP}`]) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  leadId = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(leadId)
  const { fixtureRoot } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: leadId })
  // The node's own thread, news for him: one opened with no session is his own request, read from the start.
  await nodeOpens(request, leadId, { title: THREAD_TITLE, text: 'The plum tree is pruned.', reply: 'The plum tree is pruned.' })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

test('Threads off: one switch in Settings, no Threads on the Org page, a row that says where they went, and on again', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  // Reads of a node's threads the page makes while they are off (it must make none).
  const threadReads: string[] = []
  let off = false
  page.on('request', (req) => { if (off && /\/api\/v1\/tasks\/[^/]+\/threads(\?|$)/.test(req.url())) threadReads.push(req.url()) })
  // The fixture's server keeps Threads on for every other spec: this window's install has some on disk.
  await page.route('**/api/v1/threads-kept', (route) => route.fulfill({ json: { on: false, kept: 2 } }))
  await isolateUiPrefs(page)
  await loadHome(page)

  await test.step('on, as the fixture is: the VP shows its Threads', async () => {
    await openRow(page, rowKey(PROJECT))
    await expect(page.getByTestId('org-top-threads')).toBeVisible()
    await expect(page.getByTestId('threads-off-note')).toHaveCount(0)
  })

  await test.step('Settings: Threads is one switch, with no other Threads experiment listed, on or off', async () => {
    await openExperimental(page)
    await expect(page.locator('#experimental-threads')).toHaveAttribute('aria-checked', 'true')
    await expect(threadSwitches(page)).toHaveCount(0)
    // The switch says what it is in one line.
    await expect(page.locator('#experimental')).toContainText('Early preview: your requests as cards, one per subject. Off: a plain chat, and your threads are kept.')
    await expect(page.getByTestId('experimental-threads-parts')).toHaveText('The parts of Threads have no switch here: each can still be set in config.yaml.')
    await page.locator('#experimental-threads').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await shot(page, 'settings-on')
    await setThreads(page, false)
    off = true
    await expect(threadSwitches(page)).toHaveCount(0)
    // Every experiment that is none of Threads stays.
    await expect(page.locator('#experimental-change_status')).toBeVisible()
    await shot(page, 'settings')
  })

  await test.step('the Org page: the VP has Tasks and Brief, no Threads, and no row counts any', async () => {
    await openRow(page, rowKey(PROJECT))
    await expect(page.getByTestId('org-top-task')).toBeVisible()
    await expect(page.getByTestId('org-top-brief')).toBeVisible()
    await expect(page.getByTestId('org-top-threads')).toHaveCount(0)
    // A node nobody picked a view for opens on its tasks, not on a Brief nobody wrote.
    await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'task')
    await expect(page.getByTestId('org-thread')).toHaveCount(0)
    // No row of the list counts or names a thread, the CEO's included. (Its page is opened by the one
    // spec that may touch Main, org-main-and-chart.spec.ts; the CEO with Threads off is walked on a
    // fresh install and held by tests/web/threads-off-web.test.ts.)
    await expect(page.getByTestId('org-channel-main')).toBeVisible()
    await expect(page.getByTestId('org-channel-main')).not.toContainText(/thread/i)
    await expect(page.locator('[data-testid="org-channel"]', { hasText: /\d+ threads?/ })).toHaveCount(0)
  })

  await test.step('a row says where they went: it opens Settings at the switch, and Hide takes it away', async () => {
    const note = page.getByTestId('threads-off-note')
    await expect(note).toBeVisible()
    await expect(note).toContainText('Threads are off')
    await expect(note).toContainText('Your threads are kept')
    // Inside the side bar, and no wider than it.
    const rail = await page.getByTestId('org-rail').boundingBox()
    const box = await note.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(rail!.x)
    expect(box!.x + box!.width).toBeLessThanOrEqual(rail!.x + rail!.width + 1)
    await shot(page, 'note')
    await note.getByRole('button', { name: 'Open Settings' }).click()
    // On the switch itself, scrolled into view: nobody hunts for it down the list.
    await expect(page.locator('#experimental-threads')).toBeInViewport({ timeout: 30_000 })
    await expect(page.locator('#experimental-threads')).toHaveAttribute('aria-checked', 'false')
    // Find a setting knows the word.
    await page.getByTestId('settings-filter').fill('threads')
    await expect(page.getByTestId('settings-nav-experimental')).toBeVisible()
    await expect(page.getByTestId('settings-filter-empty')).toHaveCount(0)
    await page.getByTestId('settings-filter').fill('')
    await openRow(page, rowKey(PROJECT))
    await page.getByTestId('threads-off-note').getByRole('button', { name: 'Hide' }).click()
    await expect(page.getByTestId('threads-off-note')).toHaveCount(0)
    // Hidden for good: back on the VP after a look at Settings, it stays away.
    await openExperimental(page)
    await openRow(page, rowKey(PROJECT))
    await expect(page.getByTestId('org-top-task')).toBeVisible()
    await expect(page.getByTestId('threads-off-note')).toHaveCount(0)
  })

  expect(threadReads, 'the page read a node\'s threads while they were off').toEqual([])

  await test.step('on again: the VP\'s Threads are back with its thread, and Settings still lists one switch', async () => {
    off = false
    await openExperimental(page)
    await setThreads(page, true)
    await expect(threadSwitches(page)).toHaveCount(0)
    await expect(page.locator('#experimental-change_status')).toBeVisible()
    await openRow(page, rowKey(PROJECT))
    await page.getByTestId('org-top-threads').click()
    await expect(page.locator('[data-testid="org-thread"]', { hasText: THREAD_TITLE })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('threads-off-note')).toHaveCount(0)
    await shot(page, 'on-again')
  })

  expect(pageErrors).toEqual([])
})
