/**
 * An approval its work waits on shows on the thread's card: its line opens the whole request, and
 * Approve there answers it, as the corner card does (web/src/components/approvals/ThreadApprovals.tsx,
 * thread-approvals.ts). Until 2026-11-29 approvals expired on their own. An approval must not expire,
 * the thread must link straight to it, and it can be answered either in the thread or in the regular
 * approval card.
 *  1. The worker of the lead's Working thread asks (a task's ask: open until he answers). Working,
 *     folded, opens by itself, and the card shows the approval: "Waits for you", no countdown.
 *  2. Its line opens the whole request in the approval dialog; closing it answers nothing.
 *  3. Approve on the card: the server has it approved, and it leaves the card and the corner.
 *  4. A second ask of the worker, approved on the corner card instead: it leaves the thread's card too.
 *  5. The flat list (brief_off off, the default): its "in progress" list opens by itself for this
 *     visit, never writing his kept show-this choice, and its line says the approval waits there
 *     (never "nothing for you"); his click folds it again.
 * The fixture is shared: this file makes its own project, tasks and thread, and turns brief_off off
 * again at the end (its default, as the other brief_off specs leave it).
 * Record: APR_VIDEO=1 bun x playwright test thread-approval
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdApprovalsLock } from './approvals-lock'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Approval Desk ${STAMP}`
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots`
const T = { work: 'th-00000000a101', done: 'th-00000000a102' }
const made: string[] = []
const ids = { lead: '', worker: '' }

test.use({ video: process.env.APR_VIDEO || process.env.PW_VIDEO ? 'on' : 'off', viewport: { width: 1440, height: 900 } })
test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
holdApprovalsLock('file', { clear: true })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

async function send<R>(request: APIRequestContext, method: 'post' | 'put', url: string, data: unknown): Promise<R> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as R
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

/** A line on top of the page saying what happens now (the recording's caption; it takes no clicks). */
async function caption(page: Page, text: string) {
  await page.evaluate((t) => {
    let el = document.getElementById('spec-caption')
    if (!el) {
      el = document.createElement('div')
      el.id = 'spec-caption'
      el.setAttribute('style', 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;'
        + 'background:#1f2937;color:#f9fafb;padding:10px 18px;border-radius:10px;font:600 18px system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.25)')
      document.body.appendChild(el)
    }
    el.textContent = t
  }, text)
  if (process.env.APR_VIDEO) await page.waitForTimeout(1_800)
}

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.getByTestId('org-rail').screenshot({ path: `${SHOTS}/thread-approval-${name}-${test.info().project.name}.png` })
}

/** The worker asks, as its `walnut approve` does: open until the person answers. */
async function ask(request: APIRequestContext, what: string): Promise<string> {
  const res = await request.post('/api/test/host-fixture', { data: {
    action: 'task-approval', taskId: ids.worker, taskTitle: `Ship the docs site ${STAMP}`, what,
    detail: 'The docs site build passed; this publishes it to the public site.',
  } })
  expect(res.status(), await res.text()).toBe(200)
  const { approval } = await res.json() as { approval: { id: string; untilBack?: boolean } }
  expect(approval.untilBack).toBe(true)
  return approval.id
}

const statusOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/v1/approvals/${id}`)).json()) as { approval: { status: string } }).approval.status

async function openLead(page: Page, grouped = true): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.getByTestId(grouped ? 'org-thread-groups' : 'org-threads-hidden')).toBeVisible({ timeout: 20_000 })
}

const group = (page: Page, g: string) => page.locator(`section[data-testid="org-thread-group"][data-group="${g}"]`)
const card = (page: Page, id: string) => page.getByTestId('org-rail').locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)

test.beforeAll(async ({ request }) => {
  ids.worker = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Ship the docs site ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(ids.worker)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const t0 = Date.now() - 60 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  const thread = (id: string, title: string, state: string, min: number, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state, reply: `${title}: where it stands.`, createdAt: at(0), updatedAt: at(min),
    messages: [{ id: id.replace('th-', 'tm-'), at: at(min - 1), text: `${title}?`, via: 'chat', ...(state === 'answered' ? { answer: { at: at(min), text: `${title}: the answer.` } } : {}) }],
    ...extra,
  })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [
    // Handed to the worker: in Working, folded by default.
    thread(T.work, 'Put the new docs site live', 'working', 30, { tasks: [ids.worker] }),
    thread(T.done, 'Rename the help page', 'answered', 20),
  ] }))
  await send(request, 'put', '/api/config', { experimental: { brief_off: true } })
})

test.afterAll(async ({ request }) => {
  await request.put('/api/config', { data: { experimental: { brief_off: false } } })
  for (const id of made) await removeTask(request, id)
})

test('the thread card shows its worker\'s approval, opens it whole, and approves it; the corner card answers it too', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  await expect(group(page, 'working')).toHaveAttribute('data-open', 'false')
  await caption(page, '1  线程交给了干活的任务（进行中，默认折叠）')

  // 1. The worker asks: Working opens by itself, and the card carries the approval with no clock.
  const first = await ask(request, `Publish the docs site ${STAMP}`)
  const box = card(page, T.work).locator(`[data-testid="thread-approval"][data-approval-id="${first}"]`)
  await expect(group(page, 'working')).toHaveAttribute('data-open', 'true', { timeout: 15_000 })
  await expect(box).toBeVisible({ timeout: 15_000 })
  await expect(box.getByTestId('approval-waits')).toHaveText('Waits for you')
  await expect(box).toContainText(`Publish the docs site ${STAMP}`)
  await caption(page, '1  任务要审批：线程卡片里直接显示，「Waits for you」不会过期')
  await shot(page, 'on-card')

  // 2. Its line is the link to the whole request; closing it answers nothing.
  await box.getByTestId('approval-what').click()
  const dialog = page.getByTestId('approval-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText(`Publish the docs site ${STAMP}`)
  await expect(dialog.getByTestId('approval-waits')).toHaveText('Waits for you')
  await caption(page, '2  点标题：打开完整的审批（这里也能批）')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toHaveCount(0)
  expect(await statusOf(request, first)).toBe('pending')

  // 3. Approve on the card itself.
  await caption(page, '3  在线程卡片上直接点 Approve')
  await box.getByTestId('approval-approve').click()
  await expect.poll(() => statusOf(request, first), { timeout: 15_000 }).toBe('approved')
  await expect(card(page, T.work).locator(`[data-approval-id="${first}"]`)).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator(`[data-testid="approval-card"][data-approval-id="${first}"]`)).toHaveCount(0)
  await caption(page, '3  已批准：线程卡片和右下角都撤掉了')

  // 4. Another ask, answered on the corner card: the thread's card lets it go too.
  const second = await ask(request, `Publish the docs site again ${STAMP}`)
  const box2 = card(page, T.work).locator(`[data-testid="thread-approval"][data-approval-id="${second}"]`)
  await expect(box2).toBeVisible({ timeout: 15_000 })
  const corner = page.locator(`[data-testid="approval-card"][data-approval-id="${second}"]`)
  await expect(corner).toBeVisible({ timeout: 15_000 })
  await caption(page, '4  也可以在原来的审批卡片里批：两边同步')
  await shot(page, 'second')
  await corner.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect.poll(() => statusOf(request, second), { timeout: 15_000 }).toBe('approved')
  await expect(card(page, T.work).locator(`[data-approval-id="${second}"]`)).toHaveCount(0, { timeout: 15_000 })
  await caption(page, '4  在右下角批准后，线程卡片里也撤掉了')
  expect(pageErrors).toEqual([])
})

test('the flat list opens its in-progress list for the approval, this visit only, never his kept choice', async ({ page, request }) => {
  await send(request, 'put', '/api/config', { experimental: { brief_off: false } })
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page, false)
  const list = page.getByTestId('org-thread-list-hidden')
  await expect(list).toHaveCount(0)
  const id = await ask(request, `Publish the flat list ${STAMP}`)
  await expect(list.locator(`[data-testid="thread-approval"][data-approval-id="${id}"]`)).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('org-threads-hidden')).toHaveAttribute('aria-expanded', 'true')
  // Its line says the approval waits there, never "nothing for you".
  await expect(page.getByTestId('org-threads-hidden')).toHaveText('1 in progress, 1 approval waits for you')
  await caption(page, '5  默认列表：进行中的那组自动展开、写明「1 approval waits for you」，只这一次，不改你保存的设置')
  expect(await page.evaluate(() => localStorage.getItem('open-walnut-view:org.threads.showInProgress'))).toBeNull()
  // He folds it again: it folds, and his own click is what his kept choice reads (off).
  await page.getByTestId('org-threads-hidden').click()
  await expect(list).toHaveCount(0)
  await expect(page.getByTestId('org-threads-hidden')).toHaveAttribute('aria-expanded', 'false')
})
