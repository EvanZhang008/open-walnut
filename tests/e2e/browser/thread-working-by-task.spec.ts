/**
 * A thread whose task is working is drawn Working, not Waiting (experiment threads_working_by_task,
 * src/core/org/thread-groups.ts threadGroupOf, web/src/components/org/at-work-hooks.ts).
 *
 * A lead keeps two threads it handed to a task each: one task is working, the other is parked.
 *  1. Switch off: both threads are under Waiting, as today.
 *  2. Switch on: the thread of the working task is under In progress, the other stays under Waiting;
 *     the page header still counts the team's tasks.
 *  3. The working task parks (a real write): its card moves to Waiting with no reload.
 *  4. The parked task starts working again: its card moves back with no reload.
 * Pictured at 1440x900. The fixture server is shared with specs running in other workers: this file makes
 * its own project and tasks, and pins its three switches on its own pages (page-flags.ts), because they
 * only choose what the page draws. Written to the server, brief_off and threads_one_card took the flat
 * Threads list away from top-thread's first test running beside it (2026-12-03).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `At work ${STAMP}`
const made: string[] = []
const ids = { lead: '', busy: '', parked: '' }
const SHOTS = process.env.WORKING_BY_TASK_SHOTS ?? `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/proof/working-by-task`

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1440, height: 900 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const th = (n: number) => `th-w${String(n).padStart(9, '0')}`
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

/** A thread the lead handed to one task and waits on it (pending). */
function handed(n: number, title: string, task: string) {
  return {
    id: th(n), title, titled: true, state: 'pending', reply: `${title}: handed on, the task has it.`, replyAt: ago(20), createdAt: ago(30), updatedAt: ago(20), tasks: [task],
    messages: [{ id: `tm-w0000000${n}`, at: ago(30), text: `${title}?`, via: 'chat' }],
  }
}

async function call<T>(request: APIRequestContext, method: 'post' | 'put' | 'patch' | 'delete', url: string, data?: unknown): Promise<T> {
  const res = await request[method](url, data === undefined ? {} : { data })
  expect(res.ok(), `${method} ${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

/** The status the user reads for a task, from the server. */
async function stateOf(request: APIRequestContext, id: string): Promise<string | undefined> {
  const t = (await (await request.get(`/api/tasks/${id}`)).json()) as { task: { phase: string; user_status?: { state: string } } }
  return t.task.phase === 'COMPLETE' ? 'done' : t.task.user_status?.state
}

const sessions: Record<string, string> = {}
let fixtureRoot = ''

/**
 * A real write that makes the task read Working (a session of the mock CLI runs a long turn on it) or
 * Waiting (the turn is interrupted and the task parked: phase Waiting).
 */
async function setTask(request: APIRequestContext, id: string, state: 'working' | 'waiting'): Promise<void> {
  if (state === 'working') {
    await call(request, 'patch', `/api/tasks/${id}`, { phase: 'IN_PROGRESS' })
    const { sessionId } = await call<{ sessionId: string }>(request, 'post', '/api/sessions/quick-start', {
      cwd: `${fixtureRoot}/projects/walnut`, message: 'slow:600000 Water the seedlings', taskId: id,
    })
    sessions[id] = sessionId
  } else {
    const sid = sessions[id]
    if (sid) { await call(request, 'post', `/api/sessions/${sid}/interrupt`); delete sessions[id] }
    await call(request, 'patch', `/api/tasks/${id}`, { phase: 'WAITING' })
  }
  await expect.poll(() => stateOf(request, id), { timeout: 45_000, message: `${id} reads ${state}` }).toBe(state)
}

const group = (page: Page, g: string) => page.locator(`[data-testid="org-thread-group"][data-group="${g}"]`)
const cardOf = (page: Page, n: number) => page.locator(`[data-testid="org-thread"][data-thread-id="${th(n)}"]`)

async function openLead(page: Page): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
  await expect(page.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
}

/** Opens a folded group, so its cards are drawn and pictured. */
async function open(page: Page, g: string): Promise<void> {
  const el = group(page, g)
  await expect(el).toBeVisible()
  if ((await el.getAttribute('data-open')) !== 'true') await el.getByTestId('org-thread-group-head').click()
  await expect(el).toHaveAttribute('data-open', 'true')
}

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000)
  for (const [key, title] of [['busy', `Water the beds ${STAMP}`], ['parked', `Order the compost ${STAMP}`]] as const) {
    ids[key] = (await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id
    made.push(ids[key])
  }
  ids.lead = (await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  const fixture = await discoverBrowserFixture(TEST_PORT)
  fixtureRoot = fixture.fixtureRoot
  const { walnutHome } = fixture
  const dir = `${walnutHome}/org/threads`
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(`${dir}/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [
    handed(1, 'Water the front beds', ids.busy),
    handed(2, 'Order the compost', ids.parked),
  ] }))
  await setTask(request, ids.busy, 'working')
  await setTask(request, ids.parked, 'waiting')
})

test.afterAll(async ({ request }) => {
  for (const sid of Object.values(sessions)) await request.post(`/api/sessions/${sid}/interrupt`).catch(() => undefined)
  for (const id of made.reverse()) await removeTask(request, id)
})

test('switch off: both handed threads are under Waiting, as today', async ({ page, request }) => {
  await pinPageFlags(page, { brief_off: true, threads_one_card: true, threads_working_by_task: false })
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  await expect(group(page, 'waiting').getByTestId('org-thread-group-count')).toHaveText('2')
  await expect(group(page, 'working')).toHaveCount(0)
  await open(page, 'waiting')
  await expect(group(page, 'waiting').getByTestId('org-thread')).toHaveCount(2)
  await shot(page, '1-switch-off')
})

test('switch on: the thread of the working task is Working, the parked one stays under Waiting', async ({ page, request }) => {
  await pinPageFlags(page, { brief_off: true, threads_one_card: true, threads_working_by_task: true })
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  await open(page, 'working')
  await open(page, 'waiting')
  await expect(group(page, 'working').locator(`[data-thread-id="${th(1)}"]`)).toHaveCount(1)
  await expect(group(page, 'waiting').locator(`[data-thread-id="${th(2)}"]`)).toHaveCount(1)
  await expect(group(page, 'working').getByTestId('org-thread')).toHaveCount(1)
  await expect(group(page, 'waiting').getByTestId('org-thread')).toHaveCount(1)
  await expect(cardOf(page, 1).getByTestId('org-thread-state')).toHaveText('Working')
  await expect(cardOf(page, 2).getByTestId('org-thread-state')).toHaveText('Waiting')
  // The header counts the team's tasks, not threads, and is unchanged.
  await expect(page.getByTestId('org-detail-counts')).toContainText('1 working')
  await expect(page.getByTestId('org-detail-counts')).toContainText('1 waiting')
  await shot(page, '2-switch-on')
})

test('a task that parks or starts moves its card with no reload', async ({ page, request }) => {
  await pinPageFlags(page, { brief_off: true, threads_one_card: true, threads_working_by_task: true })
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  await open(page, 'working')
  await open(page, 'waiting')
  await page.evaluate(() => { (window as unknown as { __noReload: boolean }).__noReload = true })
  await expect(group(page, 'working').locator(`[data-thread-id="${th(1)}"]`)).toHaveCount(1)

  await setTask(request, ids.busy, 'waiting')
  await expect(group(page, 'waiting').locator(`[data-thread-id="${th(1)}"]`)).toHaveCount(1, { timeout: 30_000 })
  await expect(group(page, 'working')).toHaveCount(0)
  await expect(page.getByTestId('org-detail-counts')).toContainText('2 waiting')
  await shot(page, '3-task-parked')

  await setTask(request, ids.parked, 'working')
  await expect(group(page, 'working').locator(`[data-thread-id="${th(2)}"]`)).toHaveCount(1, { timeout: 30_000 })
  await expect(group(page, 'waiting').locator(`[data-thread-id="${th(1)}"]`)).toHaveCount(1)
  await shot(page, '4-other-task-started')
  expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true)
})
