/**
 * A reply that only handed his request on is no answer to it (threads_reply_is_card,
 * src/core/org/thread-handed-on.ts, web/src/components/org/thread-reply-entries.tsx):
 *
 *  1. His question on a lead's card, answered only by a reply that handed it to a task (stored as
 *     the write side stores it: `answer: { text, at, interim: true, handedTo: [task] }`, the thread
 *     pending and listing the task, in his "in progress" fold): the card draws his question as still waiting, with
 *     the hand-off words, "handed on", and "Waiting for the result, with" the task's title (its
 *     chip stays the card's own, once); no Acknowledge on the card.
 *  2. The node's result (its thread_update with the result, as its next turn writes it): the hand-off
 *     words give way to the result under his question, and the card shows that answer with its
 *     Acknowledge; no waiting row is left.
 *
 * Seeded straight into the node's threads file before its first read. Page switches pinned with
 * pinPageFlags, the server's held with holdServerFlags. Invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { CHROMIUM_SILENT } from './pw-silence'
import { removeTask, send, shotTo } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Gate handoff ${STAMP}`
const shot = shotTo(`${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/handoff/shots`)
const ON = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true }
const THREAD = 'th-00000000f001'
const Q = 'tm-00000000f011'
const HANDOFF = 'I gave your words to the gate task; it reports back once the latch is fitted.'
const RESULT = 'The gate task fitted a spring latch on the orchard gate; it now closes by itself at night.'
let releaseServer: RestoreServerFlags | undefined
const made: string[] = []
const lead = { task: '', sid: '' }
let worker = { id: '', title: '' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 900 }, launchOptions: { args: CHROMIUM_SILENT, ignoreDefaultArgs: ['--hide-scrollbars'] } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const cardIn = (root: Locator | Page, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  worker = { title: `Fit the orchard gate latch ${STAMP}`, id: '' }
  worker.id = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: worker.title, project: PROJECT, source: 'local' })).task.id
  made.push(worker.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const threads = [{
    // His question, answered only by the lead's hand-off: pending, the task listed.
    id: THREAD, title: `Orchard gate open at night ${STAMP}`, titled: true, state: 'pending', createdAt: at(300), updatedAt: at(299), tasks: [worker.id],
    messages: [{ id: Q, at: at(300), text: 'Why is the orchard gate still open at night?', via: 'chat', answer: { text: HANDOFF, at: at(299), interim: true, handedTo: [worker.id] } }],
  }]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

async function openLead(page: Page): Promise<Locator> {
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  return page.getByTestId('org-rail')
}

test('a question handed on still waits, naming the task; the result then shows with its Acknowledge', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  const rail = await openLead(page)
  const card = cardIn(rail, THREAD)
  // Handed on, it is in progress (with the task), out of his sight until he opens that fold.
  await rail.getByTestId('org-threads-hidden').click({ timeout: 30_000 })
  await expect(rail.getByTestId('org-thread-list-hidden').locator(`[data-thread-id="${THREAD}"]`)).toBeVisible()
  await expect(card).toBeVisible({ timeout: 30_000 })
  // His question, drawn as still waiting, with the hand-off words and who has it.
  const row = card.getByTestId('org-thread-entry-holding')
  await expect(row).toHaveCount(1)
  await expect(row).toHaveAttribute('data-handed', '')
  await expect(row.getByTestId('org-thread-message')).toContainText('Why is the orchard gate still open at night?')
  await expect(row.getByTestId('org-thread-reply')).toHaveText(HANDOFF)
  await expect(row.locator('.org-thread-entry-by')).toContainText('handed on')
  const handed = row.getByTestId('org-thread-entry-handed')
  await expect(handed).toHaveText(`Waiting for the result, with ${worker.title}`)
  await expect(handed).toHaveAttribute('data-task-ids', worker.id)
  // The task's chip is the card's own, once: never a second one in the row.
  await expect(card.locator(`[data-testid="org-thread-task"][data-task-id="${worker.id}"]`)).toHaveCount(1)
  // Nothing to acknowledge: the hand-off is no answer.
  await expect(card.getByTestId('org-thread-entry')).toHaveCount(0)
  await expect(card.getByTestId('org-thread-entry-ack')).toHaveCount(0)
  await expect(card.getByTestId('org-thread-ack')).toHaveCount(0)
  await card.scrollIntoViewIfNeeded()
  await shot(card, 'handed-on-waiting')

  // The node's next turn gives the result (its thread_update, as its session calls it).
  const res = await request.patch(`/api/v1/tasks/${lead.task}/threads/${THREAD}`, { headers: { 'x-walnut-caller-sid': lead.sid }, data: { state: 'answered', reply: RESULT } })
  expect(res.ok(), await res.text()).toBe(true)
  const stored = ((await res.json()) as { thread: { messages: Array<{ id: string; answer?: { text: string; interim?: boolean; handedTo?: string[] } }> } }).thread.messages.find((m) => m.id === Q)!.answer!
  expect(stored.text).toBe(RESULT)
  expect(stored.interim).toBeUndefined()
  expect(stored.handedTo).toBeUndefined()

  // His result is in: the card comes into his sight with its answer.
  await expect(rail.getByTestId('org-thread-list').locator(`[data-thread-id="${THREAD}"]`)).toBeVisible({ timeout: 20_000 })
  await expect(card.getByTestId('org-thread-entry-holding')).toHaveCount(0, { timeout: 20_000 })
  const entry = card.getByTestId('org-thread-entry')
  await expect(entry).toHaveCount(1)
  await expect(entry.getByTestId('org-thread-message')).toContainText('Why is the orchard gate still open at night?')
  await expect(entry.getByTestId('org-thread-reply')).toHaveText(RESULT)
  await expect(card.getByTestId('org-thread-ack')).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  await shot(card, 'handed-on-result')
  expect(errors).toEqual([])
})
