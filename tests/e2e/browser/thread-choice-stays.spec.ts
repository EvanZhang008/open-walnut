/**
 * His choice on a decision box ends the way his Acknowledge does (experiment threads_ack_stays;
 * web/src/components/org/useAckStay.tsx `leave`, ack-stay.ts stayChose): nothing moves, the card he
 * acted on greys in place at once, says what he chose where the choices were, keeps its place and
 * its height for the stay, and leaves only at the stay's end. Before, his click took the card away
 * in the frame of his action (threads_leave_at_once) and the close motion played it out.
 *
 * On the Org page's rail of a lead, on an invented garden card: a thread of the lead's own waiting on
 * his decision (two choices, the first recommended), one earlier exchange of his read. Only the
 * switches the walk needs are pinned on the page, each one production has on; the shared fixture
 * server holds only the flags its reads need, inside the test. Every wait is for an end value.
 * Never production.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, cardSel, endTimer, preparePage, resting, type View } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { CHOSE_WORD } from '../../../web/src/components/org/stay-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Herb garden ${STAMP}`
const V: View = { width: 1280, height: 900, theme: 'light' }
const STILLS = process.env.CHOICE_STILLS ?? 'test-results/choice-stays'
/** The page's switches the walk reads, each one production has on (at most eight). */
const PAGE_FLAGS = ['threads_ack_stays', 'threads_card_boxes', 'threads_one_card', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_leave_at_once', 'threads_close_motion']
/** What the server's reads of these cards need. */
const SERVER_FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_card', 'threads_one_matter']
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
let walnutHomeOfRun = ''
const ids = { lead: '' }
const tid = (k: string) => `th-d7${k}`.padEnd(15, '0')
const mid = (k: string, i: number) => `tm-d7${k}${i}`.padEnd(15, '0')
const FILLER = 'a1'
const DECIDE = 'c1'
const FIRST = 'Plant the basil now'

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
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Weed the paths ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  const filler = {
    id: tid(FILLER), title: `Mint pots ${STAMP}`, titled: true, state: 'answered', createdAt: at(120), updatedAt: at(30),
    messages: [{ id: mid(FILLER, 1), at: at(40), text: 'Are the mint pots watered?', via: 'chat', readsNothing: true, answer: { text: 'Watered this morning.', at: at(30) } }],
  }
  const asked = at(10)
  const decide = {
    id: tid(DECIDE), title: `When to plant the basil ${STAMP}`, titled: true, state: 'needs', createdAt: at(120), updatedAt: asked,
    ask: 'Plant the basil now, or wait for warmer nights?', reply: 'The nights are at 9 degrees; basil likes 12 or more. The seedlings are ready either way.', replyAt: asked, replyIs: 'reply', needsAt: asked,
    options: [{ id: 'o-now', label: FIRST, recommended: true }, { id: 'o-wait', label: 'Wait two weeks' }],
    known: { through: mid(DECIDE, 1), at: at(20) },
    // His earlier question, answered and read: the box he acknowledged.
    messages: [{ id: mid(DECIDE, 1), at: at(40), text: 'Are the basil seedlings hardened off?', via: 'chat', readsNothing: true, readAt: at(20), answer: { text: 'Yes, a week on the porch.', at: at(30), part: true } }],
  }
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [filler, decide] }))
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

type Row = { id: string; state: string; messages?: Array<{ text?: string }> }
async function rowOf(request: import('@playwright/test').APIRequestContext, id: string): Promise<Row | undefined> {
  return (((await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json()) as { threads?: Row[] }).threads ?? []).find((t) => t.id === id)
}

/** The card's box on the page (top and height), rounded to a tenth of a pixel. */
async function boxOfCard(card: Locator): Promise<{ top: number; height: number } | null> {
  const b = await card.boundingBox()
  return b ? { top: b.y, height: b.height } : null
}

/** The lead's Threads on the Org page, its first card drawn, resting (thread-leave-stay-helpers.ts openLead, with no groups). */
async function openLeadThreads(page: Page, firstCard: string): Promise<void> {
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${PROJECT.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.locator(cardSel(firstCard))).toBeVisible({ timeout: 30_000 })
  await resting(page, page.getByTestId('org-rail'))
}

async function still(page: Page, name: string): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  await page.screenshot({ path: `${STILLS}/${name}.png`, clip: { x: 0, y: 0, width: V.width, height: V.height } })
}

test('his choice on a decision box greys the card in place, says what he chose, keeps its place and height, and leaves at the stay\'s end', async ({ page, request }) => {
  const id = tid(DECIDE)
  await expect.poll(async () => (await rowOf(request, id))?.state ?? '', { timeout: 30_000 }).toBe('needs')
  await preparePage(page, V, PAGE_FLAGS)
  await openLeadThreads(page, tid(FILLER))
  const card = page.locator(cardSel(id))
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  const decision = card.locator('[data-testid="org-thread-entry"][data-kind="decision"]')
  const option = decision.getByTestId('org-answer-option').filter({ hasText: FIRST })
  await expect(option).toBeVisible({ timeout: 30_000 })
  await framesDrawn(page, 6)
  const before = (await boxOfCard(card))!
  await still(page, '1-before-click')
  await option.click()
  // The server filed his choice: the thread is no longer waiting on him.
  await expect.poll(async () => (await rowOf(request, id))?.state ?? '', { timeout: 30_000 }).not.toBe('needs')
  const checks: Array<[string, () => Promise<void>]> = [
    ['one frame', () => framesDrawn(page, 1)],
    ['500 ms', () => page.waitForTimeout(500)],
    ['2 s', () => page.waitForTimeout(1500)],
  ]
  for (const [when, wait] of checks) {
    await wait()
    await expect(card, `${when} after the server answered: still drawn`).toHaveCount(1)
    await expect(card, `${when}: greyed in place`).toHaveAttribute('data-ack-stay', '')
    await expect(card.getByTestId('thread-ack-stay-label').first(), `${when}: says what he chose`).toHaveText(`${CHOSE_WORD} ${FIRST}`)
    const now = (await boxOfCard(card))!
    expect(Math.abs(now.top - before.top), `${when}: its top as at his click`).toBeLessThanOrEqual(1)
    expect(Math.abs(now.height - before.height), `${when}: its height as at his click`).toBeLessThanOrEqual(1)
    if (when === 'one frame') await still(page, '2-right-after')
    if (when === '2 s') await still(page, '3-at-2s')
  }
  expect(await endTimer(page)).toBeGreaterThan(0)
  // At the stay's end it leaves its place as an acknowledged card does: no card of it greyed is left.
  await expect(page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id="${id}"][data-ack-stay]`), 'its greyed card gone at the stay\'s end').toHaveCount(0, { timeout: 15_000 })
})
