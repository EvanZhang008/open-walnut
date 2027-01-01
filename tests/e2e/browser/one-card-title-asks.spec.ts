/**
 * A report's question with nothing said about it: the card's title is the question, and no words stand over its choices. The Card view
 * measured the line over them, which is not there, and said "This card could not be drawn" and "Nothing else needs you" (2027-01-01).
 * Real server, real keys, invented garden words.
 */
import { expect, test } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { removeTask, send, startNode } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...PROD, 'action_needed_everywhere', 'top_thread', 'ask_threads', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_ack_every_card', 'threads_kept_by_walnut', 'threads_reply_said']
const ASK = 'Pine bark or oak bark?', OPTIONS = ['Pine', 'Oak', 'Both', 'Neither']
const made: string[] = []
let release: RestoreServerFlags | undefined

test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  release = await holdServerFlags(request, (await discoverBrowserFixture(PORT)).walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(FLAGS.map((k) => [k, true])) })
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of made) await removeTask(request, id) })

for (const [w, h] of [[1568, 995], [390, 844]] as const) test(`the card whose title is the question is drawn with its choices, each way, ${w}`, async ({ page, request }) => {
  const { task: { id: task } } = await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Long bed ${w} ${STAMP}`, project: `Garden ${STAMP}`, source: 'local' })
  made.push(task)
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true, threads_only: true })
  await send(request, 'patch', `/api/tasks/${task}`, { phase: 'NEED_ACTION' })
  const res = await request.put(`/api/v1/tasks/${task}/report`, { headers: { 'x-walnut-caller-sid': sid }, data: { state: 'needs', ask_kind: 'single', user_kind: 'user_own', user_kind_why: 'Only he knows the garden', ask: ASK, ask_options: OPTIONS.map((label) => ({ label })) } })
  expect(res.ok(), await res.text()).toBe(true)
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Array<{ title: string }> }).threads.map((t) => t.title), { timeout: 60_000 }).toEqual([ASK])
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page); await pinPageFlags(page, FLAGS, []); await seedColumns(page, [sid]); await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  const drawn = async () => {
    await expect(pane.getByTestId('one-card-list')).toContainText(ASK)
    await expect(pane.getByTestId('one-card-list').getByTestId('org-answer-option').filter({ visible: true })).toHaveCount(OPTIONS.length)
    await expect(pane.getByTestId('one-card-skipped')).toHaveCount(0)
    await expect(pane.getByTestId('one-card-below').filter({ visible: true })).toHaveCount(0)
  }
  await pane.getByTestId('org-threads-view-card').click({ timeout: 60_000 })
  for (const way of ['thread', 'request', 'thread']) { await pane.getByTestId(`org-threads-card-${way}`).click(); await drawn() }
  await page.reload()
  await drawn()
})
