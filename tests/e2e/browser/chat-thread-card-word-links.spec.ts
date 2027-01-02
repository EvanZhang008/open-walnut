/**
 * A link in the words of a chat thread card stays live once he acknowledged the card (experiment
 * threads_chat_cards; web/src/components/sessions/chat-thread-card.tsx, the one rule of
 * web/src/utils/stay-live.ts): what he could DO on the greyed card is gone (its Acknowledge), what its
 * words link to still opens. One reply holds one part, the herb spiral's, whose words link to the bed
 * plan: he acknowledges it, then the link takes the pointer, is in the tab order and opens as on a card
 * not greyed, while the card stays greyed, keeps its top, its Acknowledge stays gone and nothing is
 * written.
 *
 * The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose threads file is
 * written before its first read, so the thread and the Acknowledge are the server's; cards are the
 * Threads mode "On, as cards" of the + menu, as in chat-thread-card-foot.spec.ts.
 */
import fs from 'node:fs'
import { saysThrough, wholeAgain } from './card-look-run'
import { expect, test, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import type { PageModuleWindow } from './page-modules'
import { markTopAtPress, movedSincePress, pickCards, writesFrom } from './chat-cards-mode-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card links ${STAMP}`
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const HERB_ID = 'th-00000000c1a1'
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const REPLY_AT = at(20)
/** The summary was filed a moment after the row, as a real turn ends. */
const FILED_AT = new Date(Date.parse(REPLY_AT) + 1_300).toISOString()
const ASK = `CL_ASK how is the herb spiral? ${STAMP}`
const LINK_WORDS = 'the bed plan'
const LINK_URL = 'https://garden.example/beds/herb-spiral'
const HERB = `CL_HERB The herb spiral is built: thyme at the top, mint in a pot at the foot. The layout is in [${LINK_WORDS}](${LINK_URL}).`
const END = `<walnut-card thread="${HERB_ID}" state="answered" latest="Garden news"/>`
const ROWS = [
  { role: 'user', text: ASK, timestamp: at(21), msgId: 'cl-u1' },
  { role: 'assistant', text: HERB, hidden: `${cardOpenLine(HERB_ID)}\n${END}`, timestamp: REPLY_AT, msgId: 'cl-1', wrote: [{ id: HERB_ID, turnAt: FILED_AT }] },
]
const WRITTEN: Record<string, string> = { 'cl-1': [cardOpenLine(HERB_ID), HERB, END].join('\n') }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Herbs ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, { threads_layers: true, threads_ack_stays: true })
  // His one message on the thread, answered and read long before this reply; the reply became its summary.
  const threads = [{
    id: HERB_ID, title: `Herb spiral ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: FILED_AT, by: 'agent',
    messages: [{ id: 'tm-00000000c1a2', at: at(60), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(58), answer: { at: at(59), text: 'Started.', part: true, sid: MOCK_SESSION_ID } }],
    reply: HERB, replyAt: FILED_AT,
  }]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  writeLeadThreads(walnutHome, lead.task, threads)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
})

async function openChat(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = ROWS.map((r) => ({ ...r, ...(WRITTEN[r.msgId] ? { rawText: WRITTEN[r.msgId] } : {}) }))
    await route.fulfill({ json: { messages, cursor: ROWS.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('CL_ASK', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  return { hist, errors }
}

test.beforeEach(async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread'])
})

test('a link in the words of a greyed chat card takes the pointer, the keyboard and the click; the card stays greyed in place', async ({ page, context }) => {
  await context.route('https://garden.example/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Bed plan</title>' }))
  const { hist, errors } = await openChat(page)
  const card = hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${HERB_ID}"]`)
  const ack = card.getByTestId('chat-thread-card-ack')
  await expect(ack).toBeVisible({ timeout: 30_000 })
  const link = card.getByTestId('chat-thread-card-words').getByRole('link', { name: LINK_WORDS })
  await expect(link).toHaveAttribute('href', LINK_URL)
  const liveness = () => link.evaluate((el) => ({ tab: (el as HTMLElement).tabIndex, off: el.getAttribute('aria-disabled'), pointer: getComputedStyle(el).pointerEvents }))
  const before = await liveness()
  // He acknowledges it: greyed in place.
  await ack.click()
  await expect(card).toHaveAttribute('data-ack-stay-box', '')
  await expect(saysThrough(card)).toBeVisible()
  await expect(ack, 'its Acknowledge is gone').toBeHidden()
  // The link is as live as it was on the card not greyed: the pointer, the tab order, no aria-disabled.
  expect(before).toEqual({ tab: 0, off: null, pointer: 'auto' })
  expect(await liveness()).toEqual(before)
  // The keyboard reaches it: Tab from the card's title (live too) lands on it.
  await card.getByTestId('chat-thread-card-title').focus()
  let reached = false
  for (let i = 0; i < 6 && !reached; i++) {
    await page.keyboard.press('Tab')
    reached = await link.evaluate((el) => el === document.activeElement)
  }
  expect(reached, 'Tab reaches the link in the greyed card\'s words').toBe(true)
  // His click opens it as on a card not greyed; the card stays greyed, keeps its top, and nothing is written.
  const writes = writesFrom(page)
  await markTopAtPress(card)
  const popup = context.waitForEvent('page')
  await link.click()
  expect((await popup).url()).toBe(LINK_URL)
  // A few frames drawn first, so a move that comes late is seen.
  await framesDrawn(page, 6)
  await expect(card).toHaveAttribute('data-ack-stay-box', '')
  await expect(ack).toBeHidden()
  expect(await movedSincePress(card), 'the card keeps its top').toBeLessThanOrEqual(1)
  expect(writes, 'a click on a link writes nothing').toEqual([])
  expect(errors).toEqual([])
})

test('a link a plugin takes opens in that plugin from a card\'s words, before and after he acknowledged it, and never a browser tab', async ({ page, context }) => {
  const { hist, errors } = await openChat(page)
  const card = hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${HERB_ID}"]`)
  const link = card.getByTestId('chat-thread-card-words').getByRole('link', { name: LINK_WORDS })
  // Acknowledged by the test before, it is one row in the lighter look.
  await wholeAgain(card)
  await expect(link).toBeVisible({ timeout: 30_000 })
  // The page's own registry, as a plugin's `walnut.ui.link` reaches it (web/src/plugins/link-handlers.ts).
  await page.evaluate(async () => {
    const { registerLinkHandler } = await (window as unknown as PageModuleWindow).__walnutPageModules['/src/plugins/link-handlers.ts']()
    const w = window as unknown as { __taken: string[] }
    w.__taken = []
    registerLinkHandler('garden', 'Garden', { id: 'beds', patterns: ['https://garden.example/beds/*'], open: (url: URL) => { w.__taken.push(url.href); return true } })
  })
  const taken = () => page.evaluate(() => (window as unknown as { __taken: string[] }).__taken)
  let tabs = 0
  context.on('page', () => { tabs++ })
  await link.click()
  await expect.poll(taken).toEqual([LINK_URL])
  // The first test may have acknowledged this card already: then it is greyed from the start.
  const ack = card.getByTestId('chat-thread-card-ack')
  if (await ack.isVisible()) await ack.click()
  await expect(ack).toBeHidden()
  await link.click()
  await expect.poll(taken).toEqual([LINK_URL, LINK_URL])
  await framesDrawn(page)
  expect(tabs, 'no browser tab').toBe(0)
  expect(errors).toEqual([])
})
