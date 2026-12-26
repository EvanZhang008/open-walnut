/**
 * Each conversation shows its own status; the thread's status comes from them (experiment
 * threads_conversation_status; web/src/components/org/conversation-status.ts, ConversationStatus.tsx).
 *
 * One lead thread holds three conversations stored with request data (numbers and replies): one Done
 * (its answer acknowledged), one his to read (its answer unread, the chat reply's part) and
 * one In progress (no answer yet). Invented garden data.
 *
 *  1. The old Threads list at 1440 px: each box says its own conversation's status (the Done one behind
 *     Earlier), the card's head says the thread's, the most urgent: Needs you.
 *  2. The chat cards of two replies: one he has not read says the thread's status in its head, Needs
 *     you, once; one with a later message of his on the thread too, since that message read nothing. His
 *     Acknowledge greys it, and its head then says what is left of the thread: WIP.
 *  3. The switch off: no conversation word, and the head reads today's word again.
 *  Amendment 1: on both, the head shows the thread's title and one TLDR line, its summary's first
 *  sentence (thread-tldr.ts headTldrOf): the thread has no description of its own, so the Threads card
 *  draws no Description row (a summary is never one, thread-description.ts), and never his first message.
 *
 * The chat's rows and stream are mocked (mock-session-harness.ts) over a real lead task whose threads
 * file is written before its first read, as chat-thread-cards.spec.ts does.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { loadHome } from './draft-helpers'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Conversation status ${STAMP}`
const SHOTS = process.env.CONVSTATUS_SHOTS ?? 'test-results/convstatus'
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
/** The switches the chat cards' statuses are served with, held from the chat's own test on. */
let releaseCards: RestoreServerFlags | null = null
let home = ''
// Ids as the store makes them, hex only (card-tag.ts THREAD_ID): a reply's card lines naming any other id are no card lines.
const T = 'th-00000000c501'
const M = { done: 'tm-00000000c511', fyi: 'tm-00000000c512', working: 'tm-00000000c513' }
/** A thread whose one answer he has not read, with no message of his after it. */
const T2 = 'th-00000000c502'
const M2 = 'tm-00000000c521'
const FLAGS = ['threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_conversation_status', 'threads_layers', 'threads_ack_stays']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const REPLY_AT = at(20)
const FILED_AT = new Date(Date.parse(REPLY_AT) + 1_300).toISOString()
const ASK = `CS_ASK how deep do the tulip bulbs go? ${STAMP}`
const PART = 'CS_TULIPS Plant them three times as deep as the bulb is tall, pointed end up, in mid October.'
const END = `<walnut-card thread="${T}" state="answered" latest="Three times their height"/>`
const TLDR = 'The tulip bed is planned for October.'
/** His first message: never the Threads card's line (2026-12-19, thread-tldr.ts headTldrOf: no sentence of a message). */
const OPENED = 'Which tulips flower first?'
const WRITTEN = [cardOpenLine(T), PART, END].join('\n')
const REPLY2_AT = at(15)
const FILED2_AT = new Date(Date.parse(REPLY2_AT) + 1_300).toISOString()
const ASK2 = `CS_ASK2 when do the crocuses go in? ${STAMP}`
const PART2 = 'CS_CROCUS They go in by the end of September, under the lawn.'
const END2 = `<walnut-card thread="${T2}" state="answered" latest="By the end of September"/>`
const WRITTEN2 = [cardOpenLine(T2), PART2, END2].join('\n')
/** What the session wrote, by row: the transcript's raw words. */
const RAW: Record<string, string> = { 'cs-1': WRITTEN, 'cs-2': WRITTEN2 }
const ROWS = [
  { role: 'user', text: ASK, timestamp: at(21), msgId: 'cs-u1' },
  { role: 'assistant', text: PART, hidden: [cardOpenLine(T), END].join('\n'), timestamp: REPLY_AT, msgId: 'cs-1', wrote: [{ id: T, title: `Tulip bed ${STAMP}`, turnAt: FILED_AT }] },
  { role: 'user', text: ASK2, timestamp: at(16), msgId: 'cs-u2' },
  { role: 'assistant', text: PART2, hidden: [cardOpenLine(T2), END2].join('\n'), timestamp: REPLY2_AT, msgId: 'cs-2', wrote: [{ id: T2, title: `Crocus lawn ${STAMP}`, turnAt: FILED2_AT }] },
]
const reply = (name: string, minAgo: number | string, text: string, more: Record<string, unknown> = {}) => {
  const when = typeof minAgo === 'string' ? minAgo : at(minAgo)
  return { name, at: when, filedAt: when, kind: 'answer', text, from: 'answer', ...more }
}

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  // A project has a lead only once it holds work (org-store.ts resolve): one task in it first.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Plant the tulips ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  home = walnutHome
  // Chat cards draw from the server's layered threads, held on before the threads file's first read,
  // as chat-thread-cards.spec.ts holds them.
  releaseServer = await holdServerFlags(request, walnutHome, { threads_layers: true, threads_ack_stays: true })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  writeLeadThreads(walnutHome, lead.task, [{
    id: T, title: `Tulip bed ${STAMP}`, titled: true, state: 'working', createdAt: at(120), updatedAt: FILED_AT, tno: 3,
    // Its summary, which he already acknowledged: the TLDR under the title (amendment 1), no box of its own to read.
    reply: `${TLDR} Bone meal is still to decide.`, replyAt: at(110), entriesRead: { description: at(110) },
    messages: [
      { id: M.done, at: at(120), text: OPENED, via: 'chat', readAt: at(60), answer: { at: at(100), text: 'Early singles, in March.' }, req: 1, round: 'A', replies: [reply('A1', 100, 'Early singles, in March.', { acted: { at: at(60), how: 'ack' } })] },
      // A real answer he has not read (never an interim part: that keeps its conversation In progress, requestStatus).
      { id: M.fyi, at: at(21), text: ASK, via: 'chat', sid: MOCK_SESSION_ID, answer: { at: FILED_AT, text: PART, sid: MOCK_SESSION_ID }, req: 2, round: 'B', replies: [reply('B1', FILED_AT, PART, { sid: MOCK_SESSION_ID })] },
      { id: M.working, at: at(5), text: 'And should the bed get bone meal this year?', via: 'chat', req: 3, round: 'C', replies: [] },
    ],
    turnWrites: [{ sid: MOCK_SESSION_ID, at: FILED_AT, row: 'cs-1' }],
  }, {
    id: T2, title: `Crocus lawn ${STAMP}`, titled: true, state: 'answered', createdAt: at(16), updatedAt: FILED2_AT, tno: 4,
    messages: [{ id: M2, at: at(16), text: ASK2, via: 'chat', sid: MOCK_SESSION_ID, answer: { at: FILED2_AT, text: PART2, sid: MOCK_SESSION_ID }, req: 1, round: 'A', replies: [reply('A1', FILED2_AT, PART2, { sid: MOCK_SESSION_ID })] }],
    turnWrites: [{ sid: MOCK_SESSION_ID, at: FILED2_AT, row: 'cs-2' }],
  }])
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (releaseCards) await releaseCards(request)
  if (releaseServer) await releaseServer(request)
})

async function shot(page: Page, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const box = await target.boundingBox()
  if (box) await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: Math.min(1280, box.width + 16), height: box.height + 16 } })
}

const word = (box: Locator) => box.getByTestId('org-conversation-status')

test('the old Threads list: each conversation its own status, the head the thread\'s; off: as before', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const flags = await pinPageFlags(page, FLAGS, ['top_thread'])
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="project:${PROJECT.trim().toLowerCase()}"]`).click()
  const detail = page.getByTestId('org-detail')
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const card = page.locator(`[data-testid="org-thread"][data-thread-id="${T}"]:not([data-copy])`).first()
  // A thread whose only words for him are interim sits in the folded "in progress" line (OrgThreadsFlat): open it.
  const hidden = detail.getByTestId('org-threads-hidden')
  await expect(card.or(hidden)).toBeVisible({ timeout: 30_000 })
  if (!(await card.isVisible()) && (await hidden.getAttribute('aria-expanded')) !== 'true') await hidden.click()
  await expect(card).toBeVisible({ timeout: 30_000 })
  // The head: the thread's status, the most urgent of its conversations.
  await expect(card.getByTestId('org-thread-head').getByTestId('org-thread-state')).toHaveText('Needs you')
  // Amendment 1: the head names its thread, its title and one TLDR line under it. The formal card
  // draws no Description row for it: the thread has no description of its own, and a summary is never one
  // (2026-12-19, thread-description.ts). Nothing else of the thread's own is left (no latest, no ask; his
  // messages and the replies are never the line, 2026-12-19), so the line is the summary's first sentence.
  await expect(card.getByTestId('org-thread-head').getByTestId('org-thread-title')).toHaveText(`Tulip bed ${STAMP}`)
  await expect(card.getByTestId('org-thread-description-row')).toHaveCount(0)
  await expect(card.getByTestId('org-thread-head').getByTestId('org-thread-tldr')).toHaveText(TLDR)
  await expect(card.getByTestId('org-thread-head').getByTestId('org-thread-tldr')).not.toHaveText(OPENED)
  // Each box its own conversation's status. The old view reads an answer as read once a later message of
  // his came after it (thread-view.ts exchangesOf `later`, switch off too): M.fyi's answer is behind Earlier
  // while its stored reply is still unacted (Needs you). Open Earlier first (convstatus/left.md).
  const box = (id: string) => card.locator(`[data-testid="org-thread-entry"][data-entry="${id}"]`)
  await card.getByTestId('org-thread-history').click()
  await expect(word(box(M.fyi))).toHaveAttribute('data-status', 'fyi')
  await expect(word(box(M.fyi))).toHaveText('Needs you')
  await expect(word(box(M.working)), 'work under way is the thread\'s word, never a message\'s').toHaveCount(0)
  // The Done one is behind Earlier too: it says Done.
  await expect(word(box(M.done))).toHaveAttribute('data-status', 'done')
  await expect(word(box(M.done))).toHaveText('Done')
  // Every box of the card, open or behind Earlier, draws its conversation's word (the node's own update too), less the one still worked on and the thread's Description, which is no message.
  const entries = card.getByTestId('org-thread-entry')
  const n = await entries.count()
  expect(n).toBeGreaterThan(2)
  for (let i = 0; i < n; i++) {
    const id = await entries.nth(i).getAttribute('data-entry')
    await expect(word(entries.nth(i)), `box ${i} (${id})`).toHaveCount(id === M.working || id === 'description' ? 0 : 1)
  }
  // Everything the card had is still there: the answer's words, the title.
  await expect(box(M.fyi)).toContainText('three times as deep')
  await expect(card.getByTestId('org-thread-title')).toHaveText(`Tulip bed ${STAMP}`)
  await shot(page, card, 'old-threads-card')
  // Off: no conversation word, and the head reads today's word.
  await flags.set({ threads_conversation_status: false })
  await expect(card.getByTestId('org-conversation-status')).toHaveCount(0, { timeout: 15_000 })
  await expect(card.getByTestId('org-thread-tldr')).toHaveCount(0)
  await expect(card.getByTestId('org-thread-title')).toHaveText(`Tulip bed ${STAMP}`)
  await expect(card.getByTestId('org-thread-head').getByTestId('org-thread-state')).not.toHaveText('Needs you')
  expect(errors).toEqual([])
})

test('the chat cards: the head of one he has not read says Needs you, once, also after a later message of his; acknowledged, it no longer asks', async ({ page, request }) => {
  // The statuses are the server's to serve: without them the page falls back to an older rule no build draws by (2026-12-26: a
  // greyed card said "Read" and "Needs you" of one answer). The older list above is drawn without them.
  releaseCards = await holdServerFlags(request, home, { threads_conversation_status: true, threads_requests: true, threads_reply_is_card: true, threads_card_boxes: true })
  await page.setViewportSize({ width: 1440, height: 900 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // As the cards are drawn today: each reply is one message with its own status and its own Acknowledge.
  await pinPageFlags(page, [...FLAGS, 'threads_request_response'], ['top_thread'])
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = ROWS.map((r) => ({ ...r, ...(RAW[r.msgId] ? { rawText: RAW[r.msgId] } : {}) }))
    await route.fulfill({ json: { messages, cursor: ROWS.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('CS_ASK', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  const cardOf = (id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)
  // His to read: the head says so, the card's own status says it no second time, and its Acknowledge is there.
  const unread = cardOf(T2)
  await expect(unread).toBeVisible({ timeout: 30_000 })
  await expect(unread.getByTestId('org-thread-state')).toHaveText('Needs you')
  await expect(unread.getByTestId('chat-thread-card-conversation')).toHaveCount(0)
  await expect(unread.getByTestId('chat-thread-card-ack')).toBeVisible()
  await expect(unread.getByTestId('chat-thread-card-words')).toContainText('by the end of September')
  // His later message on the thread is about something else and read nothing: the server keeps this answer as his to
  // read, and the thread's card in the list says Needs you (the test above). So does this one, with the key to read it.
  const card = cardOf(T)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByTestId('org-thread-state')).toHaveText('Needs you')
  await expect(card).not.toHaveAttribute('data-ack-stay-box', /.*/)
  await card.getByTestId('chat-thread-card-ack').click()
  // Read by him, it asks no more: the card is greyed, and its head says what is left of the thread, the work on his last message.
  await expect(card).toHaveAttribute('data-ack-stay-box', '')
  await expect(card.getByTestId('thread-ack-stay-label')).toHaveText('Acknowledged')
  await expect(card.getByTestId('chat-thread-card-ack')).toBeHidden()
  await expect(card.getByTestId('org-thread-state')).toHaveText('WIP')
  await expect(card.getByTestId('chat-thread-card-title')).toHaveText(`Tulip bed ${STAMP}`)
  await expect(card.getByTestId('org-thread-tldr')).toHaveText(TLDR)
  // The card is one message, and its status is said once, in the head.
  await expect(card.getByTestId('chat-thread-card-conversation')).toHaveCount(0)
  // The card keeps its words.
  await expect(card.getByTestId('chat-thread-card-words')).toContainText('three times as deep')
  await shot(page, card, 'chat-card')
  await shot(page, unread, 'chat-card-unread')
  expect(errors).toEqual([])
})
