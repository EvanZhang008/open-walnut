/**
 * A reply linked to the threads its turn wrote (experiment reply_turn_threads; src/core/org/turn-wrote.ts,
 * web/src/components/sessions/SessionMessage.tsx): a turn of a lead's chat answers in the chat and
 * opens two of his threads with thread_create (after its reply, as the mock CLI has no tools); that reply shows one thread line per thread, the same line
 * as under an answer on a thread, and a click opens that card. After a reload the lines are still there.
 * The fixture is shared: this file makes its own project and tasks, and holds its server switches.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { pinPageFlags } from './page-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Turn lines ${STAMP}`
const made: string[] = []
const ids = { lead: '', leadSid: '', seeds: '', fence: '' }
const ASK = `Anything new in the garden today? ${STAMP}`
const SHOTS = process.env.WALNUT_TASK_DIR ? `${process.env.WALNUT_TASK_DIR}/shots` : 'test-results/shots'
const SEEDS = `Seed order for spring ${STAMP}`
const FENCE = `Fence by the beds ${STAMP}`
let releaseServer: RestoreServerFlags | null = null

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1280, height: 800 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

async function post<T>(request: APIRequestContext, url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request.post(url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

interface Row { role: string; text: string; wrote?: Array<{ id: string }> }

async function rows(request: APIRequestContext): Promise<Row[]> {
  return ((await (await request.get(`/api/sessions/${ids.leadSid}/history`)).json()) as { messages?: Row[] }).messages ?? []
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
  if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

async function openLead(page: Page): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', rowKey(PROJECT))
}

const chat = (page: Page) => page.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.leadSid}"]`)
const answerLine = (page: Page, id: string) => chat(page).locator(`[data-testid="msg-reply-thread"][data-side="answer"][data-thread-id="${id}"]`)

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, { reply_thread_line: true, reply_turn_threads: true })
  // A project with two or more teams gets a lead (org_contact).
  for (const title of [`Seeds ${STAMP}`, `Fences ${STAMP}`]) {
    made.push((await post<{ task: { id: string } }>(request, '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  ids.lead = (await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  await post(request, '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started. MOCK_PERSIST_TURNS', taskId: ids.lead })
  await expect.poll(async () => (ids.leadSid = (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await expect.poll(async () => (await rows(request)).some((r) => r.role === 'assistant' && r.text.includes('Started')), { timeout: 90_000 }).toBe(true)
})

test.afterAll(async ({ playwright }) => {
  const request = await playwright.request.newContext({ baseURL: `http://localhost:${TEST_PORT}` })
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
  await request.dispose()
})

test('a reply shows a line for each thread its turn wrote; a click opens that card, and a reload keeps them', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await pinPageFlags(page, ['reply_thread_line'], ['top_thread'])
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  // A turn in the lead's chat: its reply first shows no line (typed in the chat, it answered no thread).
  const composer = chat(page).locator('.chat-input-textarea[data-draft-key^="draft:session:"]')
  await expect(composer).toBeVisible({ timeout: 30_000 })
  await composer.click()
  await page.keyboard.type(ASK, { delay: 10 })
  await composer.press('Enter')
  const said = `I processed your message: ${ASK}`
  await expect(chat(page).getByText(said)).toBeVisible({ timeout: 60_000 })
  await expect.poll(async () => (await rows(request)).some((r) => r.role === 'assistant' && r.text.includes(said)), { timeout: 30_000 }).toBe(true)
  await expect(chat(page).locator('[data-testid="msg-reply-thread"][data-side="answer"]')).toHaveCount(0)
  // That turn writes two of his threads, as its session does with thread_create.
  const open = async (title: string, text: string) => (await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.lead}/threads/open`, { title, text, from: 'task', state: 'answered', reply: text }, ids.leadSid)).thread.id
  ids.seeds = await open(SEEDS, 'The seed order went out: tomatoes, beans and peas arrive next week.')
  ids.fence = await open(FENCE, 'The fence posts by the beds are set; the wire goes on Friday.')
  await expect.poll(async () => (await rows(request)).find((r) => r.text.includes(said))?.wrote?.map((t) => t.id).sort().join(',') ?? '', { timeout: 30_000 })
    .toBe([ids.seeds, ids.fence].sort().join(','))
  await page.reload()
  await openLead(page)

  const seeds = answerLine(page, ids.seeds)
  const fence = answerLine(page, ids.fence)
  await expect(seeds).toBeVisible({ timeout: 30_000 })
  await expect(fence).toBeVisible()
  await expect(seeds).toHaveText(SEEDS)
  await expect(fence).toHaveText(FENCE)
  await expect(seeds.getByTestId('msg-reply-thread-arc')).toBeVisible()
  // Both lines sit under the one reply, one per thread.
  const reply = chat(page).locator('.session-msg-assistant').filter({ has: page.locator(`[data-testid="msg-reply-thread"][data-thread-id="${ids.seeds}"]`) })
  await expect(reply).toHaveCount(1)
  await expect(reply.locator('[data-testid="msg-reply-thread"]')).toHaveCount(2)
  await expect(reply.getByTestId('msg-reply-thread-open').first()).toHaveClass(/msg-reply-thread-link/)
  fs.mkdirSync(SHOTS, { recursive: true })
  await reply.screenshot({ path: `${SHOTS}/reply-turn-threads-lines-${test.info().project.name}.png` })

  // A click on the second line opens that card on the lead's Threads.
  await fence.getByTestId('msg-reply-thread-open').click()
  const card = page.locator(`[data-testid="org-thread"][data-thread-id="${ids.fence}"]`)
  await expect(card).toHaveAttribute('data-focused', 'true', { timeout: 15_000 })
  await expect(card).toBeInViewport()

  // After a reload the reply still carries both lines.
  await page.reload()
  await openLead(page)
  await expect(answerLine(page, ids.seeds)).toBeVisible({ timeout: 30_000 })
  await expect(answerLine(page, ids.fence)).toBeVisible()
  expect(pageErrors).toEqual([])
})
