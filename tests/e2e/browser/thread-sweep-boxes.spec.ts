/**
 * Enter on a card that has no Acknowledge of its own, each of its boxes carrying one (a decision's: its
 * decision answers it, thread-card-ack.ts boxesAckAll), on a lead's Threads on the Org page at
 * 390 x 844 (experiment threads_sweep; web/src/components/org/useThreadSweep.ts). A walk of the
 * deployed build there read such a card to its end and pressed Enter: the sweep pressed only the first
 * box's Acknowledge, pages up and out of the view, and stayed on the card. Nothing he saw changed and
 * nothing was said. Invented garden data.
 *
 *  1. a decision card with two replies, read to its end with Space: one Enter reads both, the decision
 *     stays open, and the sweep goes on to the next card;
 *  2. the same card again, nothing on it left to read (the decisions key brings it): Enter says there
 *     is nothing to acknowledge, and presses nothing.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { ago as at, asked as m, card, cardBase, decisionsKey, holdSweepMoment, rail, readToEnd, settle, sweepTo, swept, threadsOf } from './thread-sweep-helpers'
import { NOTHING_TO_ACK } from '../../../web/src/components/org/thread-sweep-page-model'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Pond edging ${STAMP}`
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, [SWEEP_ID]: true }
const hx = (n: number) => n.toString(16).padStart(12, '0')
const EDGE = `th-${hx(0xb110)}`
const LILIES = [1, 2, 3].map((n) => `th-${hx(0xb400 + n)}`)
const MSGS = [`tm-${hx(0xb111)}`, `tm-${hx(0xb112)}`]
const report = (what: string, n: number) => [`**The ${what} report.**`, '', ...Array.from({ length: n }, (_, i) => `Day ${i + 1}: the ${what} held up well, the water stayed clear, and nothing needed doing beyond a look in the morning.\n`), `The last line of the ${what} report.`].join('\n')
const OPTIONS = [
  { id: 'o-stone', label: 'Stone edging, the dearer one', detail: 'Lasts thirty years', recommended: true },
  { id: 'o-wood', label: 'Timber edging', detail: 'Lasts eight years' },
]

const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined
let page: Page

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request, browser }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Pond work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, walnutHome)
  const base = (id: string, title: string, state: string, minAgo: number) => cardBase(STAMP, id, title, state, minAgo)
  const threads = [
    // Waits on his decision, two replies he has not read, each in a box with its own Acknowledge.
    { ...base(EDGE, 'Pond edge', 'needs', 4), reply: 'Stone or timber for the edge?', replyAt: at(5), options: OPTIONS, messages: [
      m(MSGS[0]!, 9, 'How long is the edge?', { text: report('edge', 10), minAgo: 7 }),
      m(MSGS[1]!, 8, 'And the slope?', { text: report('slope', 10), minAgo: 6 }),
    ] },
    ...LILIES.map((id, i) => ({ ...base(id, `Lily ${i + 1}`, 'answered', 2 - i * 0.1), messages: [m(`tm-${id.slice(3)}`, 3, 'Planted?', { text: 'Yes, in a basket.', minAgo: 2 - i * 0.1 })] })),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await expect.poll(async () => (await threadsOf(request, lead.task)).some((t) => t.id === EDGE), { timeout: 30_000 }).toBe(true)
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await preparePage(page, { width: 1440, height: 900, theme: 'dark' }, [...PROD, SWEEP_ID])
  await openLead(page, PROJECT, EDGE)
  // The page opened wide (its sidebar leads to the node), then narrowed to a phone's.
  await page.setViewportSize({ width: 390, height: 844 })
  await framesDrawn(page, 10)
})

test.afterAll(async ({ request }) => {
  await page?.close()
  await releaseMoment?.(request)
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

const readOf = async (request: APIRequestContext) => (await threadsOf(request, lead.task)).find((t) => t.id === EDGE)!

test('a decision card with two replies, read to its end: one Enter reads both, the decision stays open, the sweep goes on', async ({ request }) => {
  await sweepTo(page, [EDGE])
  await settle(page)
  const boxKeys = card(page, EDGE).getByTestId('org-thread-entry-ack')
  await expect(boxKeys).toHaveCount(2)
  await expect(card(page, EDGE).getByTestId('org-thread-ack-all')).toHaveCount(0)
  await readToEnd(page, EDGE)
  // The first box's Acknowledge is pages up, out of the view: the press reads it all the same.
  expect(await boxKeys.first().evaluate((el) => el.getBoundingClientRect().bottom < 0), 'the first box is above the view').toBe(true)
  await page.keyboard.press('Enter')
  await expect.poll(() => swept(page), { timeout: 15_000 }).not.toBe(EDGE)
  await expect.poll(async () => (await readOf(request)).messages.filter((x) => MSGS.includes(x.id)).map((x) => !!x.readAt), { timeout: 15_000 }).toEqual([true, true])
  const t = await readOf(request)
  expect(t.state, 'the decision stays open').toBe('needs')
  expect(t.closed ?? null).toBeNull()
})

test('the same card with nothing left to read: Enter says so and presses nothing', async ({ request }) => {
  await expect(decisionsKey(page)).toBeVisible({ timeout: 30_000 })
  for (let n = 0; n < 6 && (await swept(page)) !== EDGE; n++) {
    await decisionsKey(page).click()
    await expect.poll(() => swept(page), { timeout: 15_000 }).not.toBeNull()
  }
  expect(await swept(page)).toBe(EDGE)
  await settle(page)
  // What a press would write: the replies' reads and the card's state.
  const reads = async () => { const t = await readOf(request); return JSON.stringify({ state: t.state, closed: t.closed ?? null, read: t.messages.map((x) => x.readAt ?? null) }) }
  const before = await reads()
  await page.keyboard.press('Enter')
  await expect(rail(page).getByTestId('thread-sweep-note')).toHaveText(NOTHING_TO_ACK)
  expect(await swept(page), 'the sweep stays on the card').toBe(EDGE)
  await expect(page.locator(cardSel(EDGE)).locator('[data-testid="org-answer-option"]')).toHaveCount(2)
  expect(await reads(), 'nothing was written').toBe(before)
})
