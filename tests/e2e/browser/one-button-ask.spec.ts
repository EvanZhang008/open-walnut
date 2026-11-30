/**
 * A question with one answer is one button (src/core/ask-choice-count.ts; 2026-11-30: a task asking
 * the user "I am ready" had to add a made-up second answer, "not today, try tomorrow", because a
 * single choice took 2 to 5 options).
 *   1. A task's ask set from outside its turn (task_report_set) with ONE option: its thread card
 *      shows that one button, no Acknowledge, and a click puts it in the task's chat.
 *   2. The task's own thread waiting on him with ONE option (thread_update): the same, and the
 *      thread leaves needs.
 * Proof video: PROOF_VIDEO_DIR=<dir> (proof-video.ts).
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { presetPanelDesign } from './status-section-helpers'
import { restoreOneCard, setOneCard, type OneCardWas } from './one-card-helpers'
import { startProofVideo } from './proof-video'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
const ASK = `Start the device session test now ${STAMP}?`
const READY = `I am ready ${STAMP}`
const made: string[] = []
let taskId = ''
let sid = ''
let oneCardWas: OneCardWas | null = null

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
// His window (a 14-inch MacBook's default).
test.use({ viewport: { width: 1512, height: 945 } })

async function call<T>(request: APIRequestContext, method: 'post' | 'patch' | 'put', url: string, data: unknown, headers?: Record<string, string>): Promise<T> {
  const res = await request[method](url, { data, ...(headers ? { headers } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

type Thread = { id: string; state: string; heldAsk?: { id: string }; options?: unknown; messages: Array<{ text: string }> }
const threadsOf = async (request: APIRequestContext): Promise<Thread[]> =>
  ((await (await request.get(`/api/v1/tasks/${taskId}/threads`)).json()) as { threads: Thread[] }).threads
const askIdOf = async (request: APIRequestContext): Promise<string> =>
  ((((await (await request.get(`/api/tasks/${taskId}`)).json()).task?.user_status?.actions ?? []) as Array<{ kind: string; id: string }>).find((a) => a.kind === 'ask')?.id ?? '')
const historyOf = async (request: APIRequestContext): Promise<string> =>
  ((await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json()) as { messages?: Array<{ text?: string }> }).messages?.map((m) => m.text ?? '').join('\n') ?? ''

async function openPane(page: Page) {
  await isolateUiPrefs(page)
  await presetPanelDesign(page, 'status')
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  await panel.getByTestId('session-threads-chip').click()
  const pane = page.getByTestId('session-threads-pane')
  await expect(pane).toBeVisible({ timeout: 15_000 })
  return pane
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(420_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks and threads: run them on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  oneCardWas = await setOneCard(request, true)
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Device session test ${STAMP}`, project: `Lab ${STAMP}`, source: 'local' })
  taskId = task.id
  made.push(taskId)
  ;({ sessionId: sid } = await call<{ sessionId: string }>(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `Lab ready ${STAMP}`, taskId }))
  await expect.poll(() => historyOf(request), { timeout: 90_000 }).toContain(`Lab ready ${STAMP}`)
  await call(request, 'patch', `/api/tasks/${taskId}`, { threads_on: true })
})

test.afterAll(async ({ request }) => {
  await restoreOneCard(request, oneCardWas)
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

test('a one-option ask and a one-option thread each show one button, and a click answers', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const video = await startProofVideo(page)

  // ── 1. task_report_set with one option ──
  const filed = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${taskId}/threads`, { text: 'Run the device session test with me' })
  const asked = filed.thread.id
  await call(request, 'patch', `/api/v1/tasks/${taskId}/threads/${asked}`,
    { title: `Device session test ${STAMP}`, reply: 'The build is on the device and the script is ready; it starts when you say so.', state: 'answered' },
    { 'x-walnut-caller-sid': sid })
  expect((await request.patch(`/api/tasks/${taskId}`, { data: { phase: 'NEED_ACTION' } })).ok()).toBe(true)
  await call(request, 'put', `/api/v1/tasks/${taskId}/report`, {
    state: 'needs', ask: ASK, ask_more: 'It takes ten minutes at the device; nothing runs until you click.',
    ask_kind: 'single', ask_options: [{ id: 'ready', label: READY, recommended: true }],
  })
  await expect.poll(() => askIdOf(request), { timeout: 60_000 }).toMatch(/^ask-/)
  const askId = await askIdOf(request)
  await expect.poll(async () => (await threadsOf(request)).find((t) => t.id === asked)?.heldAsk?.id ?? '', { timeout: 60_000 }).toBe(askId)

  const pane = await openPane(page)
  const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${asked}"]`)
  await expect(card).toHaveAttribute('data-state', 'needs', { timeout: 15_000 })
  const ask = card.locator(`[data-testid="action-item"][data-kind="ask"][data-item-id="${askId}"]`)
  await expect(ask.getByTestId('action-summary')).toHaveText(ASK)
  const choices = ask.getByTestId('org-answer-form').getByTestId('org-answer-option')
  await expect(choices).toHaveText([READY])
  await expect(card.getByTestId('org-thread-ack')).toHaveCount(0)
  await card.scrollIntoViewIfNeeded()
  await video.caption('A question with one answer (task_report_set): one button, no made-up second one')
  await video.hold(2200)
  await video.caption('He clicks it')
  await choices.first().click()
  await expect.poll(() => historyOf(request), { timeout: 60_000 }).toContain(READY)
  await expect.poll(async () => (await threadsOf(request)).find((t) => t.id === asked)?.heldAsk?.id ?? '', { timeout: 60_000 }).toBe('')
  await expect(card.locator('[data-testid="action-item"]')).toHaveCount(0, { timeout: 30_000 })
  await video.caption('His answer reached the task\'s chat and the ask left the card')
  await video.hold(1800)

  // ── 2. The task's own thread waiting on him with one option ──
  const own = (await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${taskId}/threads`, { text: `Second run on the device ${STAMP}` })).thread.id
  const again = `Start the second run ${STAMP}`
  await call(request, 'patch', `/api/v1/tasks/${taskId}/threads/${own}`, {
    title: `Second device run ${STAMP}`, reply: 'The second run needs the device unlocked at your desk; it starts when you click.', state: 'needs',
    user_kind: 'user_own', user_kind_why: 'Only he can be at the device', options: [{ id: 'go', label: again, recommended: true }],
  }, { 'x-walnut-caller-sid': sid })
  const ownCard = pane.locator(`[data-testid="org-thread"][data-thread-id="${own}"]`)
  await expect(ownCard).toHaveAttribute('data-state', 'needs', { timeout: 30_000 })
  const ownChoices = ownCard.getByTestId('org-thread-ask').getByTestId('org-thread-options').getByTestId('org-answer-option')
  await expect(ownChoices).toHaveText([again])
  await expect(ownCard.getByTestId('org-thread-ack')).toHaveCount(0)
  await ownCard.scrollIntoViewIfNeeded()
  await video.caption('A thread waiting on him with one option (thread_update): one button too')
  await video.hold(2200)
  await ownChoices.first().click()
  await expect.poll(() => historyOf(request), { timeout: 60_000 }).toContain(again)
  await expect.poll(async () => {
    const t = (await threadsOf(request)).find((x) => x.id === own)
    return t ? { filed: t.messages.some((m) => m.text === again), options: t.options ?? null } : null
  }, { timeout: 30_000 }).toMatchObject({ filed: true, options: null })
  await expect(ownCard.getByTestId('org-thread-ask')).toHaveCount(0, { timeout: 30_000 })
  await video.caption('Answered with one click: the thread left Needs you')
  await video.hold(1800)
  await video.stop('one-button-ask')
  expect(errors).toEqual([])
})
