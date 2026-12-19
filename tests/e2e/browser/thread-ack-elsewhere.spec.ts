/**
 * His read of a card of a task below on a lead's Threads (the Org page), where the lead's own file still
 * holds the record a merge left of the same id: the read is written on that task's thread, the lead's
 * thread the merge went into is never read nor closed. 2026-12-19 walk: the PATCH took the id for the
 * lead's own thread (org-threads-v1.ts threadNowOf over the lead's file), read and could close it, and
 * answered 200 with it; the list drew the card read, and the next read brought it back unread with
 * nothing said. The id is now resolved below first (thread-id-place.ts threadIdNowOrBelow), and the
 * card names its task (`owner`, from the card's own row: useLeaveCard.ts); a read of such a card the
 * server still answers with another thread is said as not saved (thread-write-failure.tsx
 * wroteElsewhere, tests/web/thread-write-elsewhere.test.ts). Invented garden data.
 *
 *  1. a box's own Acknowledge on X: the request names X's task, the answer names X, X's box is read on its task and stays read after
 *     a reload, the lead's Y is neither read nor closed, and the box says no failure;
 *  2. the sweep (threads_sweep), the count key to X, read to its end, Enter: X's other box is read too
 *     (the last box's read closes X, acknowledged by him),
 *     the bar says no refusal, and Y is still untouched.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, boxOf, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { ago as at, holdSweepMoment, rail, readToEnd, settle, sweepTo, threadsOf } from './thread-sweep-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Herb garden ${STAMP}`
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, threads_card_boxes: true, [SWEEP_ID]: true }
const hx = (n: number) => n.toString(16).padStart(12, '0')
/** The card of the task below; the lead's thread its merged record went into. */
const X = `th-${hx(0xe1a0)}`
const Y = `th-${hx(0xe1b0)}`
const MSGS = [`tm-${hx(0xe1a1)}`, `tm-${hx(0xe1a2)}`]
const X_TITLE = `Basil bed ${STAMP}`

const made: string[] = []
const ids = { lead: '', below: '' }
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined
let page: Page

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

/** His two follow-ups typed in the lead's list (delivery.via), each answered, unread: the box he reads. */
const followUps = (lead: string) => [
  { id: MSGS[0]!, at: at(50), text: 'Is the basil pinched out?', via: 'follow-up', readsNothing: true, delivery: { state: 'delivered', at: at(50), via: lead, seen: at(49) }, answer: { text: 'Pinched out above the second pair of leaves.', at: at(12), part: true } },
  { id: MSGS[1]!, at: at(49), text: 'And the slugs?', via: 'follow-up', readsNothing: true, delivery: { state: 'delivered', at: at(49), via: lead, seen: at(48) }, answer: { text: 'Copper tape round the bed.', at: at(10), part: true } },
]

test.beforeAll(async ({ request, browser }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Herb work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Plant the basil ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.below)
  await send(request, 'patch', `/api/tasks/${ids.below}`, { threads_on: true })
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, walnutHome)
  const msgs = followUps(ids.lead)
  // Below: the live thread X the lead's list draws (a popped row), both answers unread.
  const x = { id: X, title: X_TITLE, titled: true, state: 'answered', createdAt: at(120), updatedAt: at(10), messages: msgs }
  // The lead: X's merged record (the shape mergedRecord leaves), and Y, which took X's messages, ids and all.
  const record = { id: X, title: X_TITLE, titled: true, state: 'answered', messages: [], createdAt: at(120), updatedAt: at(9), by: 'human', closed: { how: 'dropped', at: at(9), by: 'human', told: true }, mergedInto: { id: Y, title: `Herb beds ${STAMP}`, at: at(9), by: 'human' } }
  const y = { id: Y, title: `Herb beds ${STAMP}`, titled: true, state: 'answered', createdAt: at(130), updatedAt: at(9), was: [X], wasBy: { [X]: { by: 'human', at: at(9) } }, messages: msgs.map((m) => ({ ...m, mergedFrom: X })) }
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.below}.json`, JSON.stringify({ version: 1, taskId: ids.below, threads: [x] }))
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [record, y] }))
  // Both files read: X listed from below, and the lead's own Y (the server reads the lead's file afresh only once it changed).
  await expect.poll(async () => { const l = await threadsOf(request, ids.lead); return l.some((t) => t.id === X) && l.some((t) => t.id === Y) }, { timeout: 30_000 }).toBe(true)
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...PROD, SWEEP_ID])
  await openLead(page, PROJECT, X)
  await framesDrawn(page, 10)
})

test.afterAll(async ({ request }) => {
  await page?.close()
  await releaseMoment?.(request)
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

/** Each message's read mark on thread `id` of `node`, as stored. */
const readsOn = async (request: APIRequestContext, node: string, id: string) =>
  ((await threadsOf(request, node)).find((t) => t.id === id)?.messages ?? []).filter((m) => MSGS.includes(m.id)).map((m) => !!m.readAt)
const xBelow = async (request: APIRequestContext) =>
  (((await (await request.get(`/api/v1/tasks/${ids.below}/threads`)).json()) as { threads?: Array<{ id: string; closed?: { how: string; by: string }; messages: Array<{ id: string; readAt?: string }> }> }).threads ?? []).find((t) => t.id === X)
const readsOnBelow = async (request: APIRequestContext) => ((await xBelow(request))?.messages ?? []).filter((m) => MSGS.includes(m.id)).map((m) => !!m.readAt)
/** Each box of X read on its task: its own read mark, or the card closed by his Acknowledge (the last box's read closes the card, which then draws nothing). */
const readOrAckedBelow = async (request: APIRequestContext) => {
  const x = await xBelow(request)
  const acked = x?.closed?.how === 'acked' && x.closed.by === 'human'
  return (x?.messages ?? []).filter((m) => MSGS.includes(m.id)).map((m) => !!m.readAt || acked)
}

/** The lead's Y as stored: its reads of X's copies, and whether it is closed. */
const yNow = async (request: APIRequestContext) => {
  const y = (await threadsOf(request, ids.lead)).find((t) => t.id === Y)
  return { reads: (y?.messages ?? []).filter((m) => MSGS.includes(m.id)).map((m) => !!m.readAt), closed: !!y?.closed }
}

test('a box\'s own Acknowledge on a card of a task below is written there, never on the lead\'s thread its merged record went into', async ({ request }) => {
  const card = page.locator(cardSel(X))
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  const box = boxOf(card, MSGS[0]!)
  await expect(box.getByTestId('org-thread-entry-ack')).toBeVisible({ timeout: 30_000 })
  // The lead's file still holds Y (nothing rewrote it since the seed): the press meets the walk's shape.
  expect(await yNow(request), 'the lead holds Y, unread and open').toEqual({ reads: [false, false], closed: false })
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/threads/${X}`), { timeout: 30_000 })
  await box.getByTestId('org-thread-entry-ack').click()
  const res = await answered
  expect(res.status()).toBe(200)
  expect((res.request().postDataJSON() as { owner?: string }).owner, 'the card names the task whose record it drew').toBe(ids.below)
  expect(((await res.json()) as { thread?: { id?: string } }).thread?.id, 'the answer names the thread written: X').toBe(X)
  await expect.poll(() => readsOnBelow(request), { timeout: 15_000 }).toEqual([true, false])
  expect(await yNow(request), 'the lead\'s Y is neither read nor closed').toEqual({ reads: [false, false], closed: false })
  await expect(card.getByTestId('org-thread-write-failed')).toHaveCount(0)
  await page.reload()
  await openLead(page, PROJECT, X)
  const again = page.locator(cardSel(X))
  await expect(again).toHaveCount(1, { timeout: 30_000 })
  await again.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await again.getByTestId('org-thread-folded').count()) await again.getByTestId('org-thread-show').click()
  await expect(boxOf(again, MSGS[0]!).getByTestId('org-thread-entry-ack'), 'X\'s read box keeps no Acknowledge after a reload').toHaveCount(0, { timeout: 30_000 })
  expect(await readsOnBelow(request)).toEqual([true, false])
})

test('the sweep\'s Enter on that card reads its other box where it lives, and says no refusal', async ({ request }) => {
  await sweepTo(page, [X])
  await settle(page)
  await readToEnd(page, X)
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/threads/${X}`), { timeout: 30_000 })
  await page.keyboard.press('Enter')
  const res = await answered
  expect(res.status()).toBe(200)
  expect((res.request().postDataJSON() as { owner?: string }).owner).toBe(ids.below)
  const sent = `${res.request().postData()} -> ${JSON.stringify(await res.json())}`
  await expect.poll(() => readOrAckedBelow(request), { timeout: 15_000, message: sent }).toEqual([true, true])
  expect(await yNow(request), 'the lead\'s Y is neither read nor closed').toEqual({ reads: [false, false], closed: false })
  await expect(rail(page).getByTestId('thread-sweep-refused-words')).toHaveCount(0)
})
