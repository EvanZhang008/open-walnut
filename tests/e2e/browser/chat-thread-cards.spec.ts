/**
 * Thread cards in the chat (experiment threads_chat_cards; web/src/components/sessions/chat-cards.tsx,
 * chat-thread-card.tsx, src/lib/card-chat-pieces.ts). In a lead's chat a reply holds two threads'
 * parts with words between them:
 *
 *  0. The mode: with Threads On the reply draws no card (On reads the chat as before); the + menu's
 *     Threads row offers "On, as cards", which draws them without a reload; On draws plain words again;
 *     the choice survives a reload; it is kept per task, so a second task with Threads On stays plain.
 *  1. Cards ("On, as cards" picked in the + menu): two cards and the words between them, in order;
 *     each head shows the thread's title, its parent when it has one, and its state; no card tag shows.
 *  2. Acknowledge on the card in the chat (the list's filled primary key) greys it there (Acknowledged,
 *     Undo) and the store reads the same answer as read, as the Threads list shows; the title and the
 *     Parent link stay live on the greyed card (the title opens the thread); Undo puts it back in both.
 *  6. A press the server refuses is never shown as taken: the grey comes off (or stays, for a refused
 *     Undo) and the shared write-failure line says so beside the key.
 *  4. While a reply streams the card is there from its opening line, and its end line arriving moves
 *     nothing above the words.
 *  5. The experiment off: no "On, as cards" in the menu and no card.
 *
 * The chat's rows and stream are mocked (mock-session-harness.ts) over a real lead task whose threads
 * file is written before its first read, so the threads, the Acknowledge and its Undo are the server's.
 * As on a real session, the turn's end files the reply's part 1.3 s after the reply row's own time
 * (FILED_AT, with its turn mark on the row), and the mocked row carries what the history read serves
 * for it: its `wrote` entries with that time (ReplyThread.turnAt, core/org/reply-thread-index.ts;
 * its unit test is tests/core/org/reply-thread-filed-at.test.ts). With the row's time alone the card
 * found no answer and showed no Acknowledge (2026-12-11, 10 cards of 10 on a real session).
 * The server holds threads_layers (its readers serve a thread's parent only with it on) and
 * threads_ack_stays (it files the record a press's Undo names only with it on); every other switch is
 * pinned on the page.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page, type Route } from '@playwright/test'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForStream, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { loadHome } from './draft-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Chat cards ${STAMP}`
const SHOTS = process.env.CHAT_CARDS_SHOTS ?? 'test-results/chat-cards-shots'
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const T = { parent: 'th-00000000cc01', tomato: 'th-00000000cc02', compost: 'th-00000000cc03' }
const FLAGS = ['threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const REPLY_AT = at(20)
/** The turn's end, when its card lines file the part: a moment after the reply row, as a real turn ends. */
const FILED_AT = new Date(Date.parse(REPLY_AT) + 1_300).toISOString()
const ASK = `CC_ASK where do the tomatoes go, and how is the compost? ${STAMP}`
const PART_A = 'CC_TOMATO The seedlings go in the south bed, two feet apart.\n\n- water them each morning\n- stake them in June'
const MID = 'CC_MID Between the two, the hose needs a new washer.'
const PART_B = 'CC_COMPOST The heap is still warm; I turn it again on Friday.'
const END_A = `<walnut-card thread="${T.tomato}" state="answered" latest="South bed, two feet apart"/>`
const END_B = `<walnut-card thread="${T.compost}" state="working" latest="Turning it on Friday"/>`
const WRITTEN = [cardOpenLine(T.tomato), PART_A, END_A, '', MID, '', cardOpenLine(T.compost), PART_B, END_B].join('\n')
const ROWS = [
  { role: 'user', text: ASK, timestamp: at(21), msgId: 'cc-u1' },
  {
    role: 'assistant', text: `${PART_A}\n\n${MID}\n\n${PART_B}`, hidden: [cardOpenLine(T.tomato), END_A, cardOpenLine(T.compost), END_B].join('\n'), timestamp: REPLY_AT, msgId: 'cc-1',
    // What the history read serves the row: the threads its turn wrote, filed at the turn's end.
    wrote: [{ id: T.tomato, title: `Tomato seedlings ${STAMP}`, turnAt: FILED_AT }, { id: T.compost, title: `Compost heap ${STAMP}`, turnAt: FILED_AT }],
  },
]
const TURN_MARK = { sid: MOCK_SESSION_ID, at: FILED_AT, row: 'cc-1' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  for (const title of [`Beds ${STAMP}`, `Heap ${STAMP}`]) made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, { threads_layers: true, threads_ack_stays: true })
  const threads = [
    { id: T.parent, title: `Spring planting ${STAMP}`, titled: true, state: 'working', createdAt: at(60), updatedAt: at(60), messages: [{ id: 'tm-00000000cc11', at: at(60), text: 'Plan the spring planting.', via: 'chat' }] },
    {
      id: T.tomato, title: `Tomato seedlings ${STAMP}`, titled: true, state: 'answered', createdAt: at(21), updatedAt: FILED_AT,
      branchOf: { id: T.parent, by: 'node', at: at(21), via: 'said' },
      messages: [{ id: 'tm-00000000cc21', at: at(21), text: ASK, via: 'chat', sid: MOCK_SESSION_ID, answer: { at: FILED_AT, text: PART_A, part: true, sid: MOCK_SESSION_ID } }],
      turnWrites: [TURN_MARK],
    },
    { id: T.compost, title: `Compost heap ${STAMP}`, titled: true, state: 'working', createdAt: at(21), updatedAt: FILED_AT, messages: [{ id: 'tm-00000000cc31', at: at(21), text: 'How is the compost?', via: 'chat', sid: MOCK_SESSION_ID }], turnWrites: [TURN_MARK] },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
})

/** The lead's Threads on the Org page, in a page of its own beside the chat's. */
async function openThreadsList(page: Page): Promise<Locator> {
  await pinPageFlags(page, FLAGS, ['top_thread'])
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="project:${PROJECT.trim().toLowerCase()}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', `project:${PROJECT.trim().toLowerCase()}`)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  return page.locator(`[data-testid="org-thread"][data-thread-id="${T.tomato}"]:not([data-copy])`).first()
}

/** The chat over the mocked rows, the raw read answering each reply as written; the session belongs to the lead (or `taskId`). */
async function openChat(page: Page, rows: unknown[] = ROWS, written: Record<string, string> = { 'cc-1': WRITTEN }, taskId = lead.task) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, rows, 'idle', undefined, { taskId, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = (rows as Array<{ msgId?: string }>).map((r) => ({ ...r, ...(r.msgId && written[r.msgId] ? { rawText: written[r.msgId] } : {}) }))
    await route.fulfill({ json: { messages, cursor: rows.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('CC_ASK', { timeout: 60_000 })
  return { hist, errors, panel: page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`) }
}

/** The + menu's Threads flyout, opened (the + menu first). */
async function threadsFlyout(page: Page, panel: Locator): Promise<Locator> {
  const flyout = page.getByRole('menu', { name: 'Threads' })
  if (await flyout.isVisible().catch(() => false)) return flyout
  const menu = panel.locator('.session-panel-input .chat-plus-group > .chat-plus-menu')
  if (!(await menu.isVisible().catch(() => false))) await panel.locator('.session-panel-input .chat-plus-btn').first().click()
  await menu.getByTestId('plus-choice-threads').click()
  await expect(flyout).toBeVisible()
  return flyout
}

/** The Threads row's value as the + menu says it (Off, On, Cards, Only). */
const threadsValue = (panel: Locator) => panel.getByTestId('plus-choice-threads').locator('.chat-plus-menu-control-value')

/** Close the flyout and the + menu. */
async function closeMenus(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu', { name: 'Threads' })).toHaveCount(0)
}

/** Pick a Threads mode in the + menu ('cards' is "On, as cards"), the flyout left open with it picked. */
async function pickMode(page: Page, panel: Locator, id: 'on' | 'cards'): Promise<Locator> {
  const flyout = await threadsFlyout(page, panel)
  const option = flyout.locator(`[data-option-id="${id}"]`)
  if ((await option.getAttribute('aria-checked')) !== 'true') await option.click()
  await expect(option).toHaveAttribute('aria-checked', 'true')
  await expect(threadsValue(panel)).toHaveText(id === 'cards' ? 'Cards' : 'On')
  return flyout
}

/** "On, as cards" picked in the + menu, the menus closed again. The choice is kept per task (and synced), so an earlier test's pick may stand. */
async function pickCards(page: Page, panel: Locator): Promise<void> {
  await pickMode(page, panel, 'cards')
  await closeMenus(page)
}

const reply = (hist: Locator, words: string) => hist.locator('.session-msg', { hasText: words })
const cardOf = (hist: Locator, id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)

/** The store reads the tomato answer as read: its message's read mark, the entry it is read, or the card closed by the press. */
async function answerRead(request: APIRequestContext): Promise<boolean> {
  const res = await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json() as { threads?: Array<{ id: string; closed?: unknown; entriesRead?: Record<string, unknown>; messages: Array<{ id: string; readAt?: string }> }> }
  const t = res.threads?.find((x) => x.id === T.tomato)
  if (!t) return false
  return !!t.closed || !!t.messages.find((m) => m.id === 'tm-00000000cc21')?.readAt || Object.keys(t.entriesRead ?? {}).length > 0
}

/** What a reply's content holds, in order: words blocks and cards (by thread). */
const sequence = (row: Locator) => row.locator('.session-msg-content').evaluate((el) => Array.from(el.children).flatMap((c) => {
  if (c.matches('[data-testid="chat-thread-card"]')) return [`card:${(c as HTMLElement).dataset.threadId}`]
  if (c.matches('.markdown-body')) return [`words:${(c.textContent ?? '').trim().slice(0, 8)}`]
  return []
}))

async function shot(page: Page, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const box = await target.boundingBox()
  if (box) await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: Math.min(1280, box.width + 16), height: box.height + 16 } })
}

test('the mode: On draws no card, "On, as cards" draws them at once, On plain again; kept over a reload and per task; off: no mode and no card', async ({ page, request, context }) => {
  // Two reloads and a second page: longer than the file's other tests on a loaded host.
  test.setTimeout(480_000)
  const flags = await pinPageFlags(page, FLAGS, ['top_thread'])
  const { hist, errors, panel } = await openChat(page)
  const row = reply(hist, 'CC_MID')
  // Threads On (a lead keeps them by default): the chat as before, no card, the row reading On.
  await expect(row).toContainText('two feet apart')
  await panel.locator('.session-panel-input .chat-plus-btn').first().click()
  await expect(threadsValue(panel)).toHaveText('On')
  let flyout = await threadsFlyout(page, panel)
  await expect(flyout.locator('[data-option-id]')).toHaveCount(4)
  expect(await flyout.locator('[data-option-id]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.optionId))).toEqual(['off', 'on', 'cards', 'only'])
  await expect(flyout.locator('[data-option-id="on"]')).toHaveAttribute('aria-checked', 'true')
  await expect(flyout.locator('[data-option-id="cards"]')).toContainText('On, as cards')
  await expect(hist.getByTestId('chat-thread-card')).toHaveCount(0)
  await expect(row).not.toContainText('<walnut-card')
  // "On, as cards": the cards come with no reload, the flyout still open; the task stays On.
  await pickMode(page, panel, 'cards')
  await expect(cardOf(hist, T.tomato)).toBeVisible({ timeout: 30_000 })
  await expect(cardOf(hist, T.compost)).toBeVisible()
  expect(await sequence(row)).toEqual([`card:${T.tomato}`, 'words:CC_MID B', `card:${T.compost}`])
  const stored = await (await request.get(`/api/tasks/${lead.task}`)).json() as { task: { threads_on?: boolean; threads_only?: boolean } }
  expect(stored.task.threads_only ?? false).toBe(false)
  // On: plain words again, at once.
  await pickMode(page, panel, 'on')
  await expect(hist.getByTestId('chat-thread-card')).toHaveCount(0)
  await expect(row).toContainText('two feet apart')
  await shot(page, row, 'plain-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot(page, row, 'plain-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  // Kept over a reload: plain stays plain, cards stay cards.
  await closeMenus(page)
  await page.reload()
  await expect(hist).toContainText('CC_MID', { timeout: 60_000 })
  await expect(hist.getByTestId('chat-thread-card')).toHaveCount(0)
  await pickCards(page, panel)
  await expect(cardOf(hist, T.tomato)).toBeVisible({ timeout: 30_000 })
  await page.reload()
  await expect(cardOf(hist, T.tomato)).toBeVisible({ timeout: 60_000 })
  await panel.locator('.session-panel-input .chat-plus-btn').first().click()
  await expect(threadsValue(panel)).toHaveText('Cards')
  await page.keyboard.press('Escape')
  // A second task with Threads On, in a page of its own on the same browser: plain, its row reading On.
  await send(request, 'patch', `/api/tasks/${made[0]}`, { threads_on: true })
  const other = await context.newPage()
  await pinPageFlags(other, FLAGS, ['top_thread'])
  const second = await openChat(other, ROWS, { 'cc-1': WRITTEN }, made[0])
  await expect(reply(second.hist, 'CC_MID')).toContainText('two feet apart')
  await second.panel.locator('.session-panel-input .chat-plus-btn').first().click()
  await expect(threadsValue(second.panel)).toHaveText('On')
  await expect(second.hist.getByTestId('chat-thread-card')).toHaveCount(0)
  expect(second.errors).toEqual([])
  await other.close()
  await page.bringToFront()
  // The experiment off: the menu has no "On, as cards" and the chat no card.
  await expect(cardOf(hist, T.tomato)).toBeVisible()
  await flags.set({ threads_chat_cards: false })
  await expect(hist.getByTestId('chat-thread-card')).toHaveCount(0, { timeout: 15_000 })
  await expect(reply(hist, 'CC_MID')).toContainText('two feet apart')
  flyout = await threadsFlyout(page, panel)
  await expect(flyout.locator('[data-option-id]')).toHaveCount(3)
  await expect(flyout.locator('[data-option-id="on"]')).toHaveAttribute('aria-checked', 'true')
  await expect(threadsValue(panel)).toHaveText('On')
  expect(errors).toEqual([])
})

test('cards: two parts, the words between, heads with title, parent and state; Acknowledge greys it and Undo puts it back in both places', async ({ page, request, context }) => {
  await pinPageFlags(page, FLAGS, ['top_thread'])
  const { hist, errors, panel } = await openChat(page)
  await pickCards(page, panel)
  const row = reply(hist, 'CC_MID')
  await expect(cardOf(hist, T.tomato)).toBeVisible({ timeout: 30_000 })
  await expect(cardOf(hist, T.compost)).toBeVisible()
  expect(await sequence(row)).toEqual([`card:${T.tomato}`, 'words:CC_MID B', `card:${T.compost}`])
  await expect(row).not.toContainText('<walnut-card')
  // The heads: the title, the parent line, the state word.
  const tomato = cardOf(hist, T.tomato)
  await expect(tomato.getByTestId('chat-thread-card-title')).toHaveText(`Tomato seedlings ${STAMP}`)
  await expect(tomato.getByTestId('org-thread-parent-link')).toHaveText(`Spring planting ${STAMP}`)
  await expect(tomato.getByTestId('org-thread-state')).not.toHaveText('')
  await expect(cardOf(hist, T.compost).getByTestId('org-thread-state')).not.toHaveText('')
  await expect(tomato.getByTestId('chat-thread-card-words')).toContainText('two feet apart')
  // The part's words are the chat's markdown (its list drawn).
  await expect(tomato.locator('li')).toHaveCount(2)
  // Only the answered part carries an Acknowledge: the Threads list's filled primary key.
  await expect(tomato.getByTestId('chat-thread-card-ack')).toBeVisible()
  await expect(tomato.getByTestId('chat-thread-card-ack')).toHaveClass(/\bbtn-primary\b/)
  await expect(tomato.getByTestId('chat-thread-card-ack')).toHaveClass(/\bbtn-sm\b/)
  await expect(cardOf(hist, T.compost).getByTestId('chat-thread-card-ack')).toHaveCount(0)
  // No Cards | Plain control in the chat's header: the mode is the + menu's.
  await expect(panel.locator('[data-header-id="cards"]')).toHaveCount(0)
  await shot(page, row, 'cards-light')
  await shot(page, tomato, 'card-with-parent-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot(page, row, 'cards-dark')
  await page.emulateMedia({ colorScheme: 'light' })

  // The Threads list in a page of its own: the answer's Acknowledge is there before his press in the chat.
  const listPage = await context.newPage()
  const listCard = await openThreadsList(listPage)
  await expect(listCard).toBeVisible({ timeout: 30_000 })
  const listAck = listPage.locator(`[data-testid="org-thread"][data-thread-id="${T.tomato}"]`).locator('[data-testid="org-thread-entry-ack"]:visible, [data-testid="org-thread-ack"]:visible')
  await expect(listAck).not.toHaveCount(0)
  await page.bringToFront()
  // Acknowledge in the chat: greyed in place, the store reads the answer as read.
  const before = await tomato.boundingBox()
  await tomato.getByTestId('chat-thread-card-ack').click()
  await expect(tomato).toHaveAttribute('data-ack-stay-box', '')
  await expect(tomato.getByTestId('thread-ack-stay-label')).toContainText('Acknowledged')
  await expect.poll(() => answerRead(request), { timeout: 15_000 }).toBe(true)
  const after = await tomato.boundingBox()
  expect(Math.round(after!.y)).toBe(Math.round(before!.y))
  await expect(tomato.getByTestId('thread-ack-stay-undo')).toBeVisible({ timeout: 15_000 })
  await shot(page, row, 'acknowledged-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot(page, row, 'acknowledged-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  // The Threads list: the same answer is read there (no live Acknowledge for it any more).
  await expect(listAck).toHaveCount(0, { timeout: 30_000 })
  await listPage.screenshot({ path: `${SHOTS}/threads-list-after-chat-ack.png` }).catch(() => {})
  // Undo in the chat puts it back in both.
  await tomato.getByTestId('thread-ack-stay-undo').click()
  await expect.poll(() => answerRead(request), { timeout: 15_000 }).toBe(false)
  await expect(tomato).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(tomato.getByTestId('chat-thread-card-ack')).toBeVisible()
  await expect(listAck).not.toHaveCount(0, { timeout: 30_000 })
  expect(errors).toEqual([])
})

test('streaming: the card is there from its opening line, and its end line moves nothing above the words', async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread'])
  const { hist, errors, panel } = await openChat(page)
  await pickCards(page, panel)
  await expect(cardOf(hist, T.tomato)).toBeVisible({ timeout: 30_000 })
  await waitForStream(page)
  const delta = (d: string) => injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: d, msgId: 'cc-live' })
  await delta(`CC_LIVE first a word.\n\n${cardOpenLine(T.compost)}\n`)
  const live = reply(hist, 'CC_LIVE')
  const card = live.getByTestId('chat-thread-card')
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  await expect(card).toHaveAttribute('data-closed', 'false')
  await delta('CC_STREAM the heap is turned.\n')
  await expect(card.getByTestId('chat-thread-card-words')).toContainText('CC_STREAM')
  const top = async () => {
    const r = await live.boundingBox()
    const w = await card.getByTestId('chat-thread-card-words').boundingBox()
    return Math.round((w!.y - r!.y) * 10) / 10
  }
  const was = await top()
  await delta(`${END_B}\n`)
  await expect(card).toHaveAttribute('data-closed', 'true')
  const now2 = await top()
  console.log(`CHAT-CARDS words top from the row's top: ${was} px before the end line, ${now2} px after`)
  expect(now2).toBe(was)
  await expect(live).not.toContainText('<walnut-card')
  expect(errors).toEqual([])
})

test('a press the server refuses: the grey comes off with the shared line beside the key; a refused Undo keeps the grey and says so; the title stays live', async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread'])
  const { hist, panel } = await openChat(page)
  await pickCards(page, panel)
  const tomato = cardOf(hist, T.tomato)
  const ack = tomato.getByTestId('chat-thread-card-ack')
  await expect(ack).toBeVisible({ timeout: 30_000 })
  const failed = tomato.getByTestId('org-thread-write-failed')
  const writes = (u: URL) => u.pathname.includes(`/threads/${T.tomato}`)
  const refuse = (route: Route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The potting shed is locked.' }) }) : route.fallback())
  await page.route(writes, refuse)
  await ack.click()
  await expect(failed).toBeVisible({ timeout: 30_000 })
  await expect(failed).toHaveAttribute('data-how', 'ack')
  await expect(failed).not.toContainText('potting shed')
  await expect(tomato).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(ack).toBeVisible()
  const row = reply(hist, 'CC_MID')
  await shot(page, row, 'refused-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot(page, row, 'refused-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  // Taken this time: the line goes with his new press.
  await page.unroute(writes, refuse)
  await ack.click()
  await expect(tomato).toHaveAttribute('data-ack-stay-box', '')
  await expect(failed).toHaveCount(0)
  const undo = tomato.getByTestId('thread-ack-stay-undo')
  await expect(undo).toBeVisible({ timeout: 15_000 })
  // A refused Undo: the press is still taken (greyed), the line says the Undo did not go.
  await page.route(writes, refuse)
  await undo.click()
  await expect(failed).toBeVisible({ timeout: 30_000 })
  await expect(failed).toHaveAttribute('data-how', 'undo')
  await expect(tomato).toHaveAttribute('data-ack-stay-box', '')
  await page.unroute(writes, refuse)
  // The title and the Parent link only go somewhere: live on the greyed card, and the title opens the
  // thread in the chat's own Threads (the lead's side bar here), its card brought into view and marked.
  // Last: the Threads opening beside the chat moves the chat's rows (Undo is checked in the first test).
  for (const id of ['chat-thread-card-title', 'org-thread-parent-link']) await expect(tomato.getByTestId(id)).not.toHaveAttribute('aria-disabled', 'true')
  await tomato.getByTestId('chat-thread-card-title').click()
  await expect(page.locator(`[data-testid="org-thread"][data-thread-id="${T.tomato}"][data-focused="true"]`).first()).toBeVisible({ timeout: 15_000 })
  await expect(tomato).toHaveAttribute('data-ack-stay-box', '')
})

test('the + menu\'s Threads options with "On, as cards" picked: at the chat\'s width and in a narrow column beside the Threads, inside the window', async ({ page, request }) => {
  test.setTimeout(480_000)
  await pinPageFlags(page, FLAGS, ['top_thread'])
  const within = async (on: Page, flyout: Locator) => {
    const box = (await flyout.boundingBox())!
    const view = on.viewportSize()!
    expect(box.x, 'the flyout starts inside the window').toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width, 'the flyout ends inside the window').toBeLessThanOrEqual(view.width)
    expect(box.y + box.height).toBeLessThanOrEqual(view.height)
  }
  const both = async (name: string) => {
    await page.screenshot({ path: `${SHOTS}/${name}-light.png` })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: `${SHOTS}/${name}-dark.png` })
    await page.emulateMedia({ colorScheme: 'light' })
  }
  fs.mkdirSync(SHOTS, { recursive: true })
  // The chat's own width: the lead's chat alone in the page.
  const lead = await openChat(page)
  let flyout = await pickMode(page, lead.panel, 'cards')
  await expect(cardOf(lead.hist, T.tomato)).toBeVisible({ timeout: 30_000 })
  await within(page, flyout)
  await both('menu-cards-wide')
  await closeMenus(page)
  expect(lead.errors).toEqual([])

  // A task with Threads off: "On, as cards" turns them on, and its Threads open beside the chat (two columns).
  await send(request, 'patch', `/api/tasks/${made[1]}`, { threads_on: false })
  const narrow = await page.context().newPage()
  await pinPageFlags(narrow, FLAGS, ['top_thread'])
  await page.close()
  const heap = await openChat(narrow, ROWS, { 'cc-1': WRITTEN }, made[1])
  await expect(heap.hist.getByTestId('chat-thread-card')).toHaveCount(0)
  flyout = await threadsFlyout(narrow, heap.panel)
  await expect(flyout.locator('[data-option-id="off"]')).toHaveAttribute('aria-checked', 'true')
  await flyout.locator('[data-option-id="cards"]').click()
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${made[1]}`)).json()) as { task: { threads_on?: boolean } }).task.threads_on).toBe(true)
  await expect(narrow.getByTestId('session-threads-pane')).toBeVisible({ timeout: 15_000 })
  await expect(flyout.locator('[data-option-id="cards"]')).toHaveAttribute('aria-checked', 'true')
  await expect(heap.hist.getByTestId('chat-thread-card').first()).toBeVisible({ timeout: 30_000 })
  const chatBox = (await heap.panel.locator('.session-history').boundingBox())!
  console.log(`CHAT-CARDS narrow chat column ${Math.round(chatBox.width)} px wide`)
  expect(chatBox.width, 'the chat is a column beside the Threads').toBeLessThan(narrow.viewportSize()!.width * 0.75)
  await within(narrow, flyout)
  await narrow.screenshot({ path: `${SHOTS}/menu-cards-narrow-light.png` })
  await narrow.emulateMedia({ colorScheme: 'dark' })
  await narrow.screenshot({ path: `${SHOTS}/menu-cards-narrow-dark.png` })
  await narrow.emulateMedia({ colorScheme: 'light' })
  expect(heap.errors).toEqual([])
})
