/**
 * Playwright browser test: a panel reopened on its Threads view says what the column waits for
 * while its task is not in hand, and that the read failed with a Retry, never an empty column
 * beside the chat (web/src/components/sessions/task-view-state.ts).
 *
 * 2026-12-18, on a copy of the user's data: a page load showed a panel kept on its Threads view
 * with the column blank for over 16 s. The view drew only once the session's task was in hand
 * (the board's list, or the task's own record), nothing said so meanwhile, and a task read that
 * failed once was never tried again, so the column could stay blank for good.
 *
 * Against the real server and the real page: a real task with Threads on and its session. Only
 * the two reads that bring the task are held or failed, so the order is exact.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const ids = { task: '', sid: '' }

test.setTimeout(240_000)
test.use({ viewport: { width: 1280, height: 900 } })

async function call<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown): Promise<T> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

/** The two reads that bring a panel its task: the board's list (held) and the task's own record (failing). */
interface TaskReads { hold: boolean; fail: boolean; ownReads: number; release: () => void }
async function holdTaskReads(page: Page): Promise<TaskReads> {
  let open!: () => void
  const released = new Promise<void>((r) => { open = r })
  const reads: TaskReads = { hold: false, fail: false, ownReads: 0, release: () => open() }
  await page.route((url) => url.pathname === '/api/tasks', async (route) => {
    if (route.request().method() !== 'GET' || !reads.hold) return route.continue().catch(() => {})
    await released
    await route.continue().catch(() => {})
  })
  await page.route((url) => url.pathname === `/api/tasks/${ids.task}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {})
    reads.ownReads++
    if (reads.fail) return route.abort('failed').catch(() => {})
    await route.continue().catch(() => {})
  })
  return reads
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  if (TEST_PORT === 3456) throw new Error('This check writes a task and a thread: run it on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Plum tree ${STAMP}`, project: `Task view waits ${STAMP}`, source: 'local' })
  ids.task = task.id
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  const { thread } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${task.id}/threads`, { text: `How is the plum tree doing ${STAMP}?` })
  await call(request, 'patch', `/api/v1/tasks/${task.id}/threads/${thread.id}`, { title: `The plum tree ${STAMP}`, reply: 'The plum tree: checked, all fine.', state: 'answered' })
})

test.afterAll(async ({ request }) => {
  if (ids.task) await request.delete(`/api/tasks/${ids.task}?force=true`).catch(() => {})
})

test('a panel reopened on its Threads view says what it waits for, offers Retry when the task read failed, and draws the threads once it is read', async ({ page, request }) => {
  await isolateUiPrefs(page)
  const reads = await holdTaskReads(page)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  const pane = panel.getByTestId('session-threads-pane')
  const waiting = panel.getByTestId('task-view-waiting')
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  await expect(pane.getByText(`The plum tree ${STAMP}`).first()).toBeVisible({ timeout: 30_000 })
  // With the task in hand there is no waiting state.
  await expect(waiting).toHaveCount(0)

  // The page loads again while neither read brings the task: the list is held, the task's own read fails.
  reads.hold = true
  reads.fail = true
  reads.ownReads = 0
  await page.reload()
  await expect(panel).toBeVisible({ timeout: 30_000 })
  // The view kept for this panel is Threads. Its column says what it waits for under the view's
  // own bar: it is never empty, and the chat beside it is there.
  await expect(waiting).toBeVisible({ timeout: 30_000 })
  await expect(waiting).toHaveAttribute('data-view', 'threads')
  await expect(waiting.locator('.session-threads-bar-title')).toHaveText('Threads')
  await expect(waiting.getByTestId('task-view-loading')).toContainText('Loading this task')
  const box = await waiting.boundingBox()
  expect(box!.width).toBeGreaterThan(200)
  expect(box!.height).toBeGreaterThan(200)
  await expect(panel.locator('.chat-input-textarea')).toBeVisible()
  await expect(pane).toHaveCount(0)

  // Every try of the task read failed (the first and three more): the column says so and offers Retry.
  await expect(waiting.getByTestId('task-view-unavailable')).toBeVisible({ timeout: 30_000 })
  await expect(waiting).toHaveAttribute('data-state', 'failed')
  await expect(waiting.getByTestId('task-view-unavailable')).toContainText("Couldn't load this task")
  await expect(waiting.getByTestId('task-view-unavailable')).toHaveAttribute('data-failed', 'task')
  expect(reads.ownReads).toBeGreaterThanOrEqual(4)
  const retry = waiting.getByRole('button', { name: 'Retry' })
  await expect(retry).toBeVisible()

  // Retry while it still fails: loading again, then the same end.
  await retry.click()
  await expect(waiting.getByTestId('task-view-loading')).toBeVisible()
  await expect(waiting.getByTestId('task-view-unavailable')).toBeVisible({ timeout: 30_000 })

  // The task's own read works again (the list is still held): Retry brings the threads.
  reads.fail = false
  await waiting.getByRole('button', { name: 'Retry' }).click()
  await expect(pane.getByText(`The plum tree ${STAMP}`).first()).toBeVisible({ timeout: 30_000 })
  await expect(waiting).toHaveCount(0)
  await expect(panel.getByTestId('session-threads-chip')).toHaveAttribute('aria-pressed', 'true')

  // The list arrives: the pane stays as it is.
  reads.release()
  reads.hold = false
  await expect(pane.getByText(`The plum tree ${STAMP}`).first()).toBeVisible()
  await expect(waiting).toHaveCount(0)

  // Threads turned off for the task (by an agent, or on another surface): the view can never draw
  // here, so it closes back to the chat instead of standing empty or waiting.
  await call(request, 'patch', `/api/tasks/${ids.task}`, { threads_on: false })
  await expect(pane).toHaveCount(0, { timeout: 30_000 })
  await expect(waiting).toHaveCount(0)
  await expect(panel.locator('.chat-input-textarea')).toBeVisible()
})

test('a Threads view whose code is still loading says so under its own bar, then draws', async ({ page }) => {
  // 2026-12-19, on a copy of the user's data: the task arrived before the code of the Threads
  // pane, and the column stood empty until it came (the boundary around the views fell back to nothing).
  await isolateUiPrefs(page)
  // (Its own turn-on: the walk above turns Threads off at its end, when both run on one worker.)
  await call(page.request, 'patch', `/api/tasks/${ids.task}`, { threads_on: true })
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  const pane = panel.getByTestId('session-threads-pane')
  const waiting = panel.getByTestId('task-view-waiting')
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  // The view closed, so the next page opens it with nothing of it loaded.
  if ((await chip.getAttribute('aria-pressed')) === 'true') await chip.click()
  await expect(chip).toHaveAttribute('aria-pressed', 'false')
  await expect(pane).toHaveCount(0)

  // The page loads again with the pane's code held back, and the view is opened.
  let open!: () => void
  const released = new Promise<void>((r) => { open = r })
  let held = 0
  await page.route((url) => /\/SessionThreadsPane[-.\w]*\.(js|tsx)/.test(url.pathname), async (route) => {
    held++
    await released
    await route.continue().catch(() => {})
  })
  await page.reload()
  await expect(chip).toBeVisible({ timeout: 30_000 })
  await expect(chip).toHaveAttribute('aria-pressed', 'false')
  await chip.click()
  // The column says what it loads under the view's own bar; it is never empty, and the chat is there.
  await expect(waiting).toBeVisible({ timeout: 30_000 })
  await expect(waiting).toHaveAttribute('data-waits-for', 'code')
  await expect(waiting.locator('.session-threads-bar-title')).toHaveText('Threads')
  await expect(waiting.getByTestId('task-view-loading')).toContainText('Loading Threads')
  await expect(pane).toHaveCount(0)
  await expect(panel.locator('.chat-input-textarea')).toBeVisible()
  expect(held).toBeGreaterThan(0)

  open()
  await expect(pane.getByText(`The plum tree ${STAMP}`).first()).toBeVisible({ timeout: 30_000 })
  await expect(waiting).toHaveCount(0)
})
