/**
 * The next chat message on another subject keeps the card that was just read (src/core/org/threads-model.ts
 * fileMessage). An unrelated chat message must not make an answered card vanish, because its reply
 * would be lost from view.
 *
 * A task with Threads on, one answered thread from a question a moment ago, its Threads view
 * beside its chat. A chat message on another subject is typed right after it: Walnut joins it to no
 * thread by its timing (thread-chat-first.ts: only a line of the session's does), and the card stays
 * where it was, answered, with its summary and its message count, through that turn and past its end.
 */
import { expect, test, type APIRequestContext } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { startProofVideo } from './proof-video'
import { nodeSays } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Join ${STAMP}`
const made: string[] = []
const ids = { task: '', sid: '', thread: '' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1280, height: 900 } })

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks and threads: run them on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const { task } = await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Seed list ${STAMP}`, project: PROJECT, source: 'local' })
  made.push(task.id)
  ids.task = task.id
  const res = await request.patch(`/api/tasks/${task.id}`, { data: { threads_on: true } })
  expect(res.ok()).toBe(true)
  await post(request, '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

test('a chat message on another subject, right after the last one, leaves the card that was read in place', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  const video = await startProofVideo(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })

  // A question, answered on its card a moment ago (the window starts at the question).
  const { thread } = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.task}/threads`, { text: `Can the seed list tell us when a packet is missing ${STAMP}?` })
  ids.thread = thread.id
  await nodeSays(request, ids.task, thread.id, { title: `Seed list: is a packet missing ${STAMP}`, reply: 'Yes: the garden page compares the list with the seed box; every packet is in its place.', state: 'answered' })

  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = panel.getByTestId('session-threads-pane')
  const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${thread.id}"]`)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card).toHaveAttribute('data-state', 'answered')
  const countBefore = await card.getByTestId('org-thread-count').textContent()
  await video.caption('The question is answered: the card is on show')
  await video.hold(1500)

  // The next chat message, on another subject, moments later.
  await panel.locator('.session-panel-input .chat-input-textarea').first().click()
  await page.keyboard.type(`snapshot-clean-turn:Answered. Unrelated: what is a paper boat race ${STAMP}?`)
  await page.keyboard.press('Enter')
  await video.caption('A chat message on another subject is sent')

  // The turn that read it ended with no line: it is chat, on no thread, and the card that was read holds its one question.
  await expect(panel.getByText(`Answered. Unrelated: what is a paper boat race ${STAMP}?`, { exact: true }).first()).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => {
    const { threads } = (await (await request.get(`/api/v1/tasks/${ids.task}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }
    return threads.map((t) => [t.id, t.messages.length])
  }, { timeout: 60_000 }).toEqual([[thread.id, 1]])

  // The card stays: answered, the same summary and message count, not moved to the work in progress.
  await page.waitForTimeout(1500)
  await expect(card).toBeVisible()
  await expect(card).toHaveAttribute('data-state', 'answered')
  await expect(card.getByTestId('org-thread-reply')).toContainText('every packet is in its place')
  await expect(card.getByTestId('org-thread-count')).toHaveText(countBefore ?? '')
  await video.caption('The card that was read stays as it was')
  await video.hold(2500)
  await video.stop('thread-join-keeps-card')
  expect(pageErrors).toEqual([])
})
