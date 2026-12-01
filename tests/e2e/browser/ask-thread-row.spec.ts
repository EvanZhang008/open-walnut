/**
 * Experiment ask_threads: a task's question for the user is a thread Walnut opens for it, and every
 * place that lists the task's asks draws that thread's card for it, once
 * (web/src/components/org/ThreadAskCard.tsx useHeldAskThread; core: src/core/org/ask-threads.ts).
 *
 *   1. A task with Threads off asks him (its report, with two choices): Home's row holds ONE card, the
 *      thread's, with the choices; the item's own card is not drawn beside it, and the question is
 *      said once (the thread's title), its detail under it.
 *   2. The strip above its chat shows it once, as the thread's card.
 *   3. The lead's Tasks > Needs you: the thread's card, named for its task, with Quote left of Snooze,
 *      and no plain ask card for the same task.
 *   4. A click on a choice sends his answer: the card leaves on the click, the answer is filed on the
 *      thread, and Home's row holds no card either.
 * Real: the fixture server, a mock CLI session, the report route, the status sync.
 * The fixture is shared: this file makes its own project and tasks, and puts every flag back.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { showTasks } from './org-view-helpers'
import { presetPanelDesign } from './status-section-helpers'
import { serverFlags } from './server-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Bakery ovens ${STAMP}`
const PROOF = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/proof/ask-thread-row`
const ASK = `Bake the rye loaves at dawn or at noon? ${STAMP}`
const MORE = 'Dawn frees the oven for the pastries by eight; noon gives the starter four more hours. I recommend dawn.'
const PICK = `At dawn ${STAMP}`
const OTHER = `At noon ${STAMP}`
const made: string[] = []
const flags = serverFlags()
const ids = { owner: '', sid: '', item: '', thread: '' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ video: 'on', viewport: { width: 1280, height: 800 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const CARD = () => `[data-testid="thread-ask-card"][data-task-id="${ids.owner}"]`
const ITEM = () => `[data-testid="action-item"][data-item-id="${ids.item}"]`

async function call<T>(request: APIRequestContext, method: 'post' | 'patch' | 'put', url: string, data: unknown): Promise<T> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function askItem(request: APIRequestContext): Promise<{ id?: string; threadId?: string }> {
  const actions = ((await (await request.get(`/api/tasks/${ids.owner}`)).json()).task?.user_status?.actions ?? []) as Array<{ kind: string; id: string; threadId?: string }>
  return actions.find((a) => a.kind === 'ask') ?? {}
}

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(PROOF, { recursive: true })
  await page.screenshot({ path: `${PROOF}/${name}.png` })
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(420_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks: run them on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  await flags.set(request, { ask_threads: true, action_needed_everywhere: true })
  // A project with two or more teams gets a lead (org_contact): its rail lists the project's asks.
  for (const title of [`Proofing ${STAMP}`, `Deliveries ${STAMP}`]) {
    made.push((await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  const lead = (await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  ids.owner = (await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Rye loaves ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: lead })).task.id
  made.push(ids.owner)
  ;({ sessionId: ids.sid } = await call<{ sessionId: string }>(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `Ovens ready ${STAMP}`, taskId: ids.owner }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/sessions/${ids.sid}/history?tail=80`)).json()) as { messages?: Array<{ text?: string }> }).messages?.map((m) => m.text ?? '').join('\n') ?? '', { timeout: 90_000 }).toContain(`Ovens ready ${STAMP}`)
  // Threads off for this task: it holds only the threads Walnut opens for its questions.
  await call(request, 'patch', `/api/tasks/${ids.owner}`, { threads_on: false })
  expect((await request.patch(`/api/tasks/${ids.owner}`, { data: { phase: 'NEED_ACTION' } })).ok()).toBe(true)
  await call(request, 'put', `/api/v1/tasks/${ids.owner}/report`, {
    state: 'needs', ask: ASK, ask_more: MORE, ask_kind: 'single', ask_options: [PICK, OTHER],
    user_kind: 'user_own', user_kind_why: 'It is his own bakery and his own morning.',
  })
  await expect.poll(async () => { const it = await askItem(request); return it.threadId ? `${it.id}|${it.threadId}` : '' }, { timeout: 60_000 }).not.toBe('')
  const it = await askItem(request)
  ids.item = it.id!
  ids.thread = it.threadId!
})

test.afterAll(async ({ request }) => {
  await flags.restore(request)
  for (const id of made) {
    const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
    for (let i = 0; i < 10; i++) {
      const res = await request.delete(`/api/tasks/${id}?force=true`)
      if (res.ok() || res.status() === 404) break
      await new Promise((r) => setTimeout(r, 500))
    }
  }
})

test('a Threads-off task\'s question is one thread card on its row, above its chat and in the lead\'s Needs you', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await isolateUiPrefs(page)
  await presetPanelDesign(page, 'status')
  await seedColumns(page, [ids.sid])
  await loadHome(page)

  // 1. Home: the row holds one card, the thread's, with both choices; the item is drawn only inside it.
  const panel = page.locator('.todo-panel')
  const home = panel.locator(CARD())
  await expect(home).toBeVisible({ timeout: 30_000 })
  await expect(home).toHaveCount(1)
  await expect(home).toHaveAttribute('data-thread-id', ids.thread)
  await expect(home.getByTestId('org-thread-title')).toHaveText(ASK)
  // The question is said once: the title, never again by the held ask under it; its detail still shows.
  expect((await home.innerText()).split(ASK).length - 1, 'the question appears once in the card').toBe(1)
  await expect(home.getByTestId('action-detail')).toContainText('Dawn frees the oven')
  await expect(home.getByTestId('org-answer-option')).toHaveText([PICK, OTHER])
  await expect(panel.locator(ITEM())).toHaveCount(1)
  await expect(home.locator(ITEM())).toHaveCount(1)
  await home.scrollIntoViewIfNeeded()
  await shot(page, '1-home-row')

  // 2. Above its chat: the thread's card, once; no plain strip card for the same item.
  const chat = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  await expect(chat).toBeVisible({ timeout: 30_000 })
  const top = chat.getByTestId('session-top')
  await expect(top.locator(CARD())).toHaveCount(1, { timeout: 30_000 })
  await expect(top.locator(ITEM())).toHaveCount(1)
  await expect(top.getByTestId('session-action-needed')).toHaveCount(0)
  await shot(page, '2-chat-strip')

  // 3. The lead's Tasks > Needs you: the thread's card, with Quote left of Snooze.
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.getByTestId('org-search').fill(PROJECT)
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', rowKey(PROJECT))
  await showTasks(page)
  const rail = page.getByTestId('org-rail')
  const card = rail.locator(CARD())
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByTestId('org-alert-link')).toHaveText(`Rye loaves ${STAMP}`)
  expect((await card.innerText()).split(ASK).length - 1, 'the question appears once in the card').toBe(1)
  await expect(rail.locator(`[data-testid="org-alert"][data-task-id="${ids.owner}"]`)).toHaveCount(0)
  const quote = card.getByTestId('org-alert-quote')
  const snooze = card.getByTestId('action-snooze')
  await expect(quote).toBeVisible()
  await expect(snooze).toBeVisible()
  const q = (await quote.boundingBox())!
  const s = (await snooze.boundingBox())!
  expect(q.x + q.width, 'Quote sits left of Snooze').toBeLessThanOrEqual(s.x + 1)
  await card.scrollIntoViewIfNeeded()
  await shot(page, '3-lead-needs-you')

  // 4. One click is his answer: the card leaves on the click, the answer is filed on the thread.
  await card.getByTestId('org-answer-option').first().click()
  await expect(card).toHaveCount(0, { timeout: 15_000 })
  await expect.poll(async () => {
    const file = await (await request.get(`/api/v1/tasks/${ids.owner}/threads`)).json() as { threads?: Array<{ id: string; messages: Array<{ text: string }> }> }
    return !!file.threads?.find((t) => t.id === ids.thread)?.messages.some((m) => m.text.includes(PICK))
  }, { timeout: 30_000 }).toBe(true)
  await page.getByRole('link', { name: 'Home', exact: true }).first().click()
  await expect(page.locator('.todo-panel').locator(CARD())).toHaveCount(0, { timeout: 30_000 })
  await shot(page, '4-answered')
  expect(errors).toEqual([])
})
