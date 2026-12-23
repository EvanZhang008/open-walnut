/**
 * His Follow up on a card of the sweep reads only the box it was typed under: another box he has not
 * read stays his to acknowledge, counted by the bar, and Enter reads it (experiment threads_sweep;
 * web/src/components/org/useThreadSweep.ts, src/core/org/thread-sweep.ts). A lead's Threads on the
 * Org page. Invented garden data.
 *
 * The card is one the NODE opened: its first post and, after it, its update, both unread, each in a
 * box with its own Acknowledge. (thread-sweep.spec.ts opens its news cards as he does, so their first
 * post is his own and never unread: after his Follow up there nothing is left. This is the case that
 * spec no longer holds.)
 *
 *  1. both boxes carry their own Acknowledge and the bar counts the card;
 *  2. he types a Follow up in the card's field: the server has his words, the update it was typed
 *     under is read, the node's first post is not, and the bar still counts the card;
 *  3. the count key goes to the card and Enter reads the first post; the card stays open (it owes
 *     him the answer to his Follow up).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, openLead, preparePage } from './thread-leave-stay-helpers'
import { ago as at, card, cardBase, holdSweepMoment, key, readToEnd, settle, swept } from './thread-sweep-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Rain gauges ${STAMP}`
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, [SWEEP_ID]: true }
const GAUGE = 'th-00000000d7a1'
const WORDS = 'Empty the 2 gauges 1 more time'

const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined
let page: Page

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

type Stored = { id: string; closed?: unknown; entriesRead?: { opener?: string }; messages: Array<{ id: string; text: string }> }
const stored = async (request: APIRequestContext): Promise<Stored> =>
  ((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads: Stored[] }).threads.find((t) => t.id === GAUGE)!
/** The read mark the server keeps for the node's first post (threads-model.ts OrgThread.entriesRead). */
const postRead = async (request: APIRequestContext) => (await stored(request)).entriesRead?.opener ?? null

test.beforeAll(async ({ request, browser }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Gauge work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, walnutHome)
  const node = `task:${lead.task}`
  const threads = [{
    ...cardBase(STAMP, GAUGE, 'Rain gauge', 'answered', 3), by: node,
    // The node's own first post, then its update: two things he has not read.
    opener: { text: 'The rain gauge by the shed read twelve millimetres.', at: at(9), from: 'node', by: node },
    reply: 'Both gauges were emptied this morning; the butts are full.', replyAt: at(3), reply_by: node, messages: [],
  }]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await expect.poll(async () => !!(await stored(request)), { timeout: 30_000 }).toBe(true)
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...PROD, SWEEP_ID])
  await openLead(page, PROJECT, GAUGE)
})

test.afterAll(async ({ request }) => {
  await page?.close()
  await releaseMoment?.(request)
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

test('his Follow up reads the box it was typed under; the node\'s first post beside it is still counted, and Enter reads it', async ({ request }) => {
  const c = card(page, GAUGE)
  // Two boxes, each with its own Acknowledge, the card's key for both, and the bar counts the card.
  const all = c.getByTestId('org-thread-ack-all')
  await expect(c.getByTestId('org-thread-entry-ack')).toHaveCount(2, { timeout: 30_000 })
  await expect(all).toHaveAttribute('data-n', '2')
  await expect(key(page)).toHaveText(/^1 /, { timeout: 30_000 })
  expect(await postRead(request)).toBeNull()
  // In its Follow up field digits type and Enter sends, as without the sweep.
  const field = c.getByTestId('org-thread-box-follow-input').or(c.getByTestId('org-thread-follow-input')).first()
  await field.click()
  await page.keyboard.type(WORDS)
  await expect(field).toHaveValue(WORDS)
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await stored(request)).messages.some((x) => x.text === WORDS), { timeout: 30_000 }).toBe(true)
  // The update it was typed under is read: one reply is left for the card's key, the node's first
  // post, which keeps its own Acknowledge; the card is not greyed and the bar still counts it.
  await expect(all).toHaveAttribute('data-n', '1', { timeout: 30_000 })
  await expect(c.locator('[data-testid="org-thread-entry"][data-entry="opener"]').getByTestId('org-thread-entry-ack')).toBeVisible()
  expect(await postRead(request)).toBeNull()
  await expect(c).not.toHaveAttribute('data-ack-stay', '')
  await expect(key(page)).toHaveText(/^1 /, { timeout: 30_000 })
  // The key goes to it, and Enter reads the first post.
  await key(page).click()
  await expect.poll(() => swept(page), { timeout: 15_000 }).toBe(GAUGE)
  await readToEnd(page, GAUGE)
  await settle(page)
  await page.keyboard.press('Enter')
  await expect.poll(() => postRead(request), { timeout: 30_000 }).not.toBeNull()
  // It owes him the answer to his Follow up: read, never closed by that press.
  expect((await stored(request)).closed ?? null).toBeNull()
})
