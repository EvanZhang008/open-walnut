/**
 * Every card with words for him he has not read has an Acknowledge, whatever its state (experiment
 * threads_ack_every_card: web/src/components/org/ack-every-card.ts, thread-card-ack.ts everyBoxAck and
 * everyCardAckSeen, thread-fold-default.ts), through the built page, on a node's Threads in their
 * groups as production draws them (boxes, every group folding, the stay):
 *  - a Working thread with a reply he has not read is in For your information, open, with an
 *    Acknowledge; his press greys it in place with Undo, its word still Working; when the stay ends it
 *    leaves the group; the server keeps it Working and open, the reply read;
 *  - his Undo brings the reply back unread, with its Acknowledge;
 *  - a thread its node closed with a reply he has not read: its card has an Acknowledge; his press
 *    greys that reply with Undo; the thread stays closed, the reply read;
 *  - off: the Working card starts folded to its line, no Acknowledge on it (the case he hit).
 * Real clicks; 1440x900. Invented garden data, written into each node's file before its first read.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
// As production draws the Threads list: the reply as the card, boxes, every group folding, the stay.
const PROD = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_one_card', 'threads_leave_at_once', 'threads_close_motion', 'threads_ack_stays', 'threads_fold_by_state', 'threads_close_settled', 'threads_done_group', 'threads_card_boxes']
const ON = [...PROD, 'threads_ack_every_card']
const RAIL = '[data-testid="org-rail"]'
const cardSel = (id: string) => `${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`
const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const ACK = '[data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack"], [data-testid="org-thread-ack-every"]'

type Case = { name: string; flags: string[]; closed?: boolean }
const CASES: Case[] = [
  { name: 'working', flags: ON },
  { name: 'undo', flags: ON },
  { name: 'closed', flags: ON, closed: true },
  { name: 'off', flags: PROD },
]
const nodes = new Map<string, { project: string; lead: string; id: string; msg: string }>()
const made: string[] = []
let walnutHomeOfRun = ''

test.describe.configure({ mode: 'default' })
test.setTimeout(180_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  for (const [i, c] of CASES.entries()) {
    const project = `Bean rows ${c.name} ${STAMP}`
    // A project has a lead only once it holds work (org-store.ts resolve): one task in it first.
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Hoe the bean rows ${STAMP}`, project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    const id = `th-${`a${i}c0`.padStart(12, '0')}`
    // Ids as the store files them: hex only (thread-answer-ack.ts MESSAGE_ID refuses any other with 400).
    const msg = `tm-${`a${i}d0`.padStart(12, '0')}`
    const thread = {
      id, title: `Which bed gets the beans ${STAMP}`, titled: true, state: c.closed ? 'answered' : 'working', createdAt: at(60), updatedAt: at(2),
      messages: [{ id: msg, at: at(30), text: 'Which bed gets the runner beans this year?', via: 'chat', readsNothing: true,
        answer: { text: 'The east bed: it gets the morning sun and the poles from last year still stand there. I am now checking the soil for the peas.', at: at(3), part: true } }],
      ...(c.closed ? { closed: { how: 'acked', at: at(2), by: 'node', why: 'The beans are planned.' } } : {}),
    }
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads: [thread] }))
    nodes.set(c.name, { project, lead, id, msg })
  }
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function openLead(page: Page, c: Case): Promise<Locator> {
  const n = nodes.get(c.name)!
  await page.setViewportSize({ width: 1440, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, c.flags)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(n.project)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(n.project))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
  return rail
}

/** The card, its group opened if it is folded (a group of closed cards starts folded). */
async function cardOf(page: Page, rail: Locator, id: string): Promise<Locator> {
  const card = page.locator(cardSel(id))
  if (!(await card.count())) {
    for (const head of await rail.locator('[data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]').all()) {
      await head.click()
      if (await card.count()) break
    }
  }
  await expect(card).toBeVisible({ timeout: 30_000 })
  return card
}

/** The stay ends now: the page's clock moves past its end and the page hears visibilitychange (useAckStay.tsx armDeadline). */
async function endTimer(page: Page): Promise<void> {
  await page.evaluate((rail) => {
    const ends = [...new Set(Array.from(document.querySelectorAll<HTMLElement>(`${rail} [data-ack-until]`)).map((e) => Number(e.dataset.ackUntil)))]
    if (!ends.length) return
    const real = Date.now.bind(Date)
    const shift = Math.max(0, Math.max(...ends) + 50 - real())
    Date.now = () => real() + shift
    document.dispatchEvent(new Event('visibilitychange'))
  }, RAIL)
}

async function storedThread(page: Page, lead: string, id: string): Promise<{ state: string; closed?: unknown; messages: Array<{ id: string; readAt?: string }> }> {
  const res = await page.request.get(`/api/v1/tasks/${lead}/threads`)
  expect(res.ok()).toBe(true)
  const body = await res.json() as { threads: Array<{ id: string; state: string; closed?: unknown; messages: Array<{ id: string; readAt?: string }> }> }
  return body.threads.find((t) => t.id === id)!
}

/**
 * The server's own threads_ack_stays held on for `run`: the page's flags alone grey the card, but its Undo
 * is the server's record of his press (threads-store.ts patchThread, thread-ack-undo.ts), kept only with
 * the server's switch on, as production has it (both read one config).
 */
async function withServerStays(request: Parameters<typeof holdServerFlags>[0], run: () => Promise<void>): Promise<void> {
  const release = await holdServerFlags(request, walnutHomeOfRun, { threads_ack_stays: true })
  try { await run() } finally { await release(request) }
}

/** His press on the card's Acknowledge, its write answered. */
async function acknowledge(page: Page, card: Locator, id: string): Promise<void> {
  const key = card.locator(ACK).first()
  await expect(key).toBeVisible()
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
  await key.click()
  const res = await answered
  expect(res.ok(), `PATCH ${res.status()}: ${await res.text()}`).toBe(true)
}

test('a Working card with a reply he has not read: open in For your information, Acknowledge greys it with Undo, it stays Working and leaves the group after the stay', async ({ page, request }) => withServerStays(request, async () => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const c = CASES[0]!
  const n = nodes.get(c.name)!
  const rail = await openLead(page, c)
  const card = await cardOf(page, rail, n.id)
  await expect(rail.locator(`[data-testid="org-thread-group"][data-group="read"] [data-thread-id="${n.id}"]`)).toHaveCount(1)
  await expect(card.getByTestId('org-thread-state')).toContainText('Working')
  await page.screenshot({ path: test.info().outputPath('working-before.png') })
  await acknowledge(page, card, n.id)
  await expect(card.getByTestId('thread-ack-stay-undo').first()).toBeVisible({ timeout: 15_000 })
  await expect(card.getByTestId('org-thread-state')).toContainText('Working')
  await page.screenshot({ path: test.info().outputPath('working-greyed.png') })
  const stored = await storedThread(page, n.lead, n.id)
  expect(stored.state).toBe('working')
  expect(stored.closed).toBeUndefined()
  expect(stored.messages.find((m) => m.id === n.msg)?.readAt).toBeTruthy()
  await endTimer(page)
  await expect(rail.locator(`[data-testid="org-thread-group"][data-group="read"] [data-thread-id="${n.id}"]`)).toHaveCount(0, { timeout: 30_000 })
  expect(errors).toEqual([])
}))

test('his Undo brings the reply back unread, with its Acknowledge', async ({ page, request }) => withServerStays(request, async () => {
  const c = CASES[1]!
  const n = nodes.get(c.name)!
  const rail = await openLead(page, c)
  const card = await cardOf(page, rail, n.id)
  await acknowledge(page, card, n.id)
  const undo = card.getByTestId('thread-ack-stay-undo').first()
  await expect(undo).toBeVisible({ timeout: 15_000 })
  const undone = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(n.id), { timeout: 30_000 })
  await undo.click()
  const back = await undone
  expect(back.ok(), `PATCH ${back.status()}: ${await back.text()}`).toBe(true)
  await expect(card.locator(ACK).first()).toBeVisible({ timeout: 15_000 })
  await expect(card.getByTestId('thread-ack-stay-undo')).toHaveCount(0)
  await expect.poll(async () => (await storedThread(page, n.lead, n.id)).messages.find((m) => m.id === n.msg)?.readAt ?? null, { timeout: 15_000 }).toBeNull()
  await expect(rail.locator(`[data-testid="org-thread-group"][data-group="read"] [data-thread-id="${n.id}"]`)).toHaveCount(1)
}))

test('a thread its node closed with a reply he has not read: Acknowledge greys the reply with Undo; the thread stays closed', async ({ page, request }) => withServerStays(request, async () => {
  const c = CASES[2]!
  const n = nodes.get(c.name)!
  const rail = await openLead(page, c)
  let card = await cardOf(page, rail, n.id)
  // A closed card starts folded to its line: his click opens it.
  if (await card.getByTestId('org-thread-show').count()) { await card.getByTestId('org-thread-show').click(); card = page.locator(cardSel(n.id)) }
  await expect(card).toHaveAttribute('data-state', 'closed')
  await expect(card.getByTestId('org-thread-reopen')).toBeVisible()
  await acknowledge(page, card, n.id)
  await expect(card.getByTestId('thread-ack-stay-undo').first()).toBeVisible({ timeout: 15_000 })
  await expect(card).toHaveAttribute('data-state', 'closed')
  await page.screenshot({ path: test.info().outputPath('closed-greyed.png') })
  const stored = await storedThread(page, n.lead, n.id)
  expect(stored.closed).toBeTruthy()
  expect(stored.messages.find((m) => m.id === n.msg)?.readAt).toBeTruthy()
}))

test('off: the Working card with an unread reply starts folded, no Acknowledge on it', async ({ page }) => {
  const c = CASES[3]!
  const n = nodes.get(c.name)!
  const rail = await openLead(page, c)
  const card = await cardOf(page, rail, n.id)
  await expect(card.getByTestId('org-thread-show')).toBeVisible()
  await expect(card.locator(ACK)).toHaveCount(0)
})
