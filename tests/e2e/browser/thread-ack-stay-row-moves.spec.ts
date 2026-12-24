/**
 * Two presses of his whose card the live list takes away at once, which must grey in place for the
 * stay all the same (experiment threads_ack_stays; web/src/components/org/ack-stay-draw.ts settleStays,
 * drawStays, boxPressMoved; useAckStay.tsx), on the Org page's rail of a lead, with production's
 * page switches, on invented garden cards:
 *  1. the card of a task below (threads_pop_up), its two follow-ups answered and unread: his
 *     "Acknowledge 2 replies" reads both and closes it, and the lead's list holds no closed thread of
 *     a task below (thread-view.ts listedAbove), so the page's next read of the list lacks its row.
 *     After that read the card is still drawn, greyed, saying "Acknowledged", until his Clear all;
 *  2. a card placed in Waiting by the lead after his earlier Acknowledge (its task still to do:
 *     ack_means_known), with an answer of the node's to a later question of his, unread: his press on
 *     that box's own Acknowledge is filed as a new Acknowledge, so the server's row reads Known. The
 *     card stays in the group it was drawn in, greyed, until his Clear all, then leaves.
 * Production's page switches give him the Clear all key (threads_ack_clear, on with every experiment), so
 * no clock lets a greyed card go (main d5ae3ab7a9): each walk moves the page's clock past the stay's end,
 * reads the card greyed still, and presses Clear all.
 * The shared fixture server holds only the switches its reads need, inside each test (beforeEach to
 * afterEach). Every wait is for an end value; no fixed sleeps. Never production.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, RAIL, cardSel, endTimer, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { ackRepliesLabel } from '../../../web/src/components/org/thread-card-ack'
import { ACK_WORD } from '../../../web/src/components/org/stay-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Rose beds ${STAMP}`
const V: View = { width: 1440, height: 900, theme: 'light' }
const made: string[] = []
/** What the server's reads of these cards need; everything else the page decides. */
const SERVER_FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_pop_up', 'ack_means_known']
let releaseServer: RestoreServerFlags | undefined
let walnutHomeOfRun = ''
const ids = { lead: '', below: '', work: '' }
// Ids the server accepts: a prefix and hex digits only.
const tid = (k: string) => `th-d4${k}`.padEnd(15, '0')
const mid = (k: string, i: number) => `tm-d4${k}${i}`.padEnd(15, '0')
const FILLER = 'a1'
const BELOW = 'b1'
const WAITING = 'c1'

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)
test.use({ viewport: { width: V.width, height: V.height } })

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Mulch the beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  // The task the Waiting card lists, still to do on its subject: his Acknowledge keeps the card open (ack_means_known).
  ids.work = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Build the rose trellis ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(ids.work)
  const filler = {
    id: tid(FILLER), title: `Compost heap ${STAMP}`, titled: true, state: 'answered', createdAt: at(120), updatedAt: at(30),
    messages: [{ id: mid(FILLER, 1), at: at(40), text: 'Is the compost turned?', via: 'chat', readsNothing: true, answer: { text: 'Turned on Monday.', at: at(30) } }],
  }
  // Acknowledged once, placed in Waiting by the lead, then a new update of the lead's: the box he reads.
  const waiting = {
    id: tid(WAITING), title: `Rose trellis ${STAMP}`, titled: true, state: 'answered', createdAt: at(120), updatedAt: at(3), tasks: [ids.work],
    ackedAt: at(60), ackPlaced: { to: 'waiting', by: 'node', at: at(59), why: 'Waits on the timber delivery.' },
    messages: [
      { id: mid(WAITING, 1), at: at(100), text: 'When is the rose trellis up?', via: 'chat', readsNothing: true, answer: { text: 'Once the timber comes.', at: at(90), part: true }, readAt: at(60) },
      // His question since, answered and unread: the card's one box with an Acknowledge.
      { id: mid(WAITING, 2), at: at(20), text: 'Which timber for the trellis?', via: 'chat', readsNothing: true, answer: { text: 'Larch, for the damp corner.', at: at(5), part: true } },
    ],
  }
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [filler, waiting] }))
  // A task below the lead, its card's two follow-ups typed in the lead's list (delivery.via), answered
  // and unread: listed on the lead's rail, there only (thread-view.ts ABOVE_REASONS reply_unread).
  ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the climbing roses ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.below)
  await send(request, 'patch', `/api/tasks/${ids.below}`, { threads_on: true })
  const below = {
    id: tid(BELOW), title: `Climbing roses ${STAMP}`, titled: true, state: 'answered', createdAt: at(120), updatedAt: at(10),
    messages: [
      { id: mid(BELOW, 1), at: at(50), text: 'Are the climbers tied in?', via: 'follow-up', readsNothing: true, delivery: { state: 'delivered', at: at(50), via: ids.lead, seen: at(49) }, answer: { text: 'Tied in along the wall.', at: at(12), part: true } },
      { id: mid(BELOW, 2), at: at(49), text: 'And the dead wood?', via: 'follow-up', readsNothing: true, delivery: { state: 'delivered', at: at(49), via: ids.lead, seen: at(48) }, answer: { text: 'Cut out and burned.', at: at(10), part: true } },
    ],
  }
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.below}.json`, JSON.stringify({ version: 1, taskId: ids.below, threads: [below] }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${ids.below}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((t) => t.id === tid(BELOW)) ?? false, { timeout: 30_000 }).toBe(true)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  await expect.poll(async () => (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
})

test.beforeEach(async ({ request }) => {
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, Object.fromEntries(SERVER_FLAGS.map((f) => [f, true])))
})

test.afterEach(async ({ request }) => {
  await releaseServer?.(request)
  releaseServer = undefined
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** The lead's list as the server reads it now: the ids it holds. */
async function listedIds(request: import('@playwright/test').APIRequestContext): Promise<string[]> {
  return (((await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads ?? []).map((t) => t.id)
}

/** The page's next read of the lead's list that holds (`has`) or lacks the thread `id`. */
function nextRead(page: Page, id: string, has: boolean): Promise<unknown> {
  const path = `/api/v1/tasks/${ids.lead}/threads`
  return page.waitForResponse(async (r) => r.request().method() === 'GET' && new URL(r.url()).pathname === path && r.ok()
    && (((await r.json().catch(() => ({}))) as { threads?: Array<{ id: string }> }).threads ?? []).some((t) => t.id === id) === has, { timeout: 60_000 })
}

/** The card shown whole (a card folded by its word opens), in view. */
async function openCard(page: Page, card: Locator): Promise<void> {
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  await framesDrawn(page, 6)
}

test('the card of a task below his press closes stays greyed through the read that drops its row, then leaves at his Clear all, never by the clock', async ({ page, request }) => {
  const id = tid(BELOW)
  await expect.poll(() => listedIds(request), { timeout: 30_000 }).toContain(id)
  await preparePage(page, V, PROD)
  await openLead(page, PROJECT, tid(FILLER))
  const card = page.locator(cardSel(id))
  await openCard(page, card)
  await expect(card).toHaveClass(/\bis-popped\b/)
  await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(2))
  const height = (await card.boundingBox())!.height
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/threads/${id}`), { timeout: 30_000 })
  const without = nextRead(page, id, false)
  await card.getByTestId('org-thread-ack-all').click()
  expect((await answered).status()).toBe(200)
  await expect.poll(() => listedIds(request), { timeout: 30_000 }).not.toContain(id)
  // The page's own read of the list without its row: the card stays drawn, greyed, as at his press.
  await without
  await framesDrawn(page, 10)
  await expect(card, 'the read without its row keeps it greyed in place').toHaveAttribute('data-ack-stay', '')
  await expect(card.getByTestId('thread-ack-stay-label').first()).toHaveText(ACK_WORD)
  expect((await card.boundingBox())!.height, 'its height as at his press').toBeCloseTo(height, 0)
  // The page's clock past the stay's end: greyed still, its row long gone from the list.
  expect(await endTimer(page)).toBeGreaterThan(0)
  await framesDrawn(page, 10)
  await expect(card, 'no clock lets it go').toHaveAttribute('data-ack-stay', '')
  // His Clear all lets it go (a card under his pointer keeps its section, so the pointer leaves it).
  await card.getByTestId('thread-ack-stay-clear').first().click()
  await page.mouse.move(5, 5)
  await expect(card, 'gone at his Clear all').toHaveCount(0, { timeout: 15_000 })
})

test('a card placed in Waiting after his Acknowledge, its last box read, stays where it was drawn, greyed, until his Clear all, never by the clock', async ({ page, request }) => {
  const id = tid(WAITING)
  await expect.poll(() => listedIds(request), { timeout: 30_000 }).toContain(id)
  await preparePage(page, V, PROD)
  await openLead(page, PROJECT, tid(FILLER))
  const card = page.locator(cardSel(id))
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  const groupAt = () => card.evaluate((el) => el.closest<HTMLElement>('section[data-testid="org-thread-group"]')?.dataset.group ?? '')
  const group = await groupAt()
  await openCard(page, card)
  const ack = card.locator(`[data-testid="org-thread-entry"][data-ack-id="${mid(WAITING, 2)}"]`).getByTestId('org-thread-entry-ack')
  await expect(ack).toBeVisible()
  const height = (await card.boundingBox())!.height
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/threads/${id}`), { timeout: 30_000 })
  const after = nextRead(page, id, true)
  await ack.click()
  expect((await answered).status()).toBe(200)
  // The server files the read as a new Acknowledge: the placement is older than it now (Known).
  await expect.poll(async () => {
    const t = (((await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json()) as { threads?: Array<{ id: string; ackedAt?: string; ackPlaced?: unknown }> }).threads ?? []).find((x) => x.id === id)
    return !!t?.ackedAt && t.ackedAt > at(30) && !t.ackPlaced
  }, { timeout: 30_000 }).toBe(true)
  await after
  await framesDrawn(page, 10)
  await expect(card, 'still drawn after the read').toHaveCount(1)
  expect(await groupAt(), 'in the group it had at his press').toBe(group)
  await expect(card, 'greyed whole in place').toHaveAttribute('data-ack-stay', '')
  await expect(card.getByTestId('thread-ack-stay-label').first()).toHaveText(ACK_WORD)
  expect((await card.boundingBox())!.height, 'its height as at his press').toBeCloseTo(height, 0)
  // The page's clock past the stay's end: greyed still, in the group it had at his press.
  expect(await endTimer(page)).toBeGreaterThan(0)
  await framesDrawn(page, 10)
  await expect(card, 'no clock lets it go').toHaveAttribute('data-ack-stay', '')
  expect(await groupAt(), 'in the group it had at his press, past the stay\'s end').toBe(group)
  // His Clear all lets it go (a card under his pointer keeps its section, so the pointer leaves it).
  await card.getByTestId('thread-ack-stay-clear').first().click()
  await page.mouse.move(5, 5)
  await expect(page.locator(`${RAIL} section[data-testid="org-thread-group"][data-group="${group}"] [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`), 'gone from its group at his Clear all').toHaveCount(0, { timeout: 15_000 })
})
