/**
 * Thread cards in the chat (experiment threads_chat_cards; src/lib/card-chat-pieces.ts) for a reply that holds an
 * answered line for a thread and, further down, a merge line for the same thread, with a few lines of the agent's own
 * thread list between them (2026-12-14, a real reply of this shape). The store reads both lines now (lib/card-merge-line.ts
 * slotsOf: the merge goes on, the answer files under the thread it joins); the chat draws the reply's body as the
 * thread's card, with chat_hidden_parts on and off: no card tag shows as text, and no hidden mark is drawn in place of a card.
 * The agent's own list (a line of it waits on him, so lib/internal-lines.ts keeps it as words) is the merge line's part:
 * it is drawn inside the thread's one card, never as plain words beside it, and never as a second card of the thread
 * (the lead, 2026-12-14: in one reply one thread draws ONE card).
 *
 * QA's shape (2026-12-14, a real Claude Code session in a lead's chat): thread Y's answered line, Y's merge line into
 * X, the lead's tasks line, then one more merge line taking the message's own thread into X. The chat drew two cards
 * of X, the second with no words and its own Acknowledge and Reply; now one card, one Acknowledge, one Reply.
 *
 * The setup is chat-thread-cards-many.spec.ts's: the chat's rows and stream are mocked (mock-session-harness.ts) over
 * a real lead task whose threads file is written before its first read. Invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { CARD_TAG_NAME, stripCardTags } from '../../../src/lib/card-tag'
import { stripTurnMarker } from '../../../src/lib/turn-end-marker'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Chat cards merge beside ${STAMP}`
const made: string[] = []
const lead = { task: '' }
const FLAGS = ['threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const BEDS = 'th-00000000ee01'
const TRELLIS = 'th-00000000ee02'
const SEEDS = 'th-00000000ee03'
const tag = (attrs: string) => `<${CARD_TAG_NAME} ${attrs}/>`
const BODY = 'MB_BODY The tomato beds are dug and edged:\n\n- two beds, 3 m each\n- the plan is in `garden/beds.md`'
const LIST = [
  `${TRELLIS}: needs | wire or wood for the trellis | unknown`,
  `${SEEDS}: answered | title Seed order | seeds ordered | unknown`,
  `${BEDS}: answered | title Tomato beds | beds dug | unknown`,
].join('\n')
const REPLY = [BODY, '', tag(`thread="${BEDS}" state="answered" title="Tomato beds"`), LIST, tag(`thread="${BEDS}" merge="${SEEDS}"`)].join('\n')
const rowsWith = (shown: string) => [
  { role: 'user', text: `MB_ASK are the beds dug? ${STAMP}`, timestamp: at(30), msgId: 'mb-u1' },
  { role: 'assistant', text: shown, timestamp: at(29), msgId: 'mb-1' },
]
// QA's shape: Y answered, Y merged into X, the tasks line, the message's own thread merged into X.
const WATERING = 'th-00000000ee11'
const TOMATO = 'th-00000000ee12'
const OWN = 'th-00000000ee13'
const QA_AT = at(9)
const QA_FILED = new Date(Date.parse(QA_AT) + 1_300).toISOString()
const QA_WORDS = 'QA_MRG I hold no record of your seed variety, so I cannot check it; most seedlings want full sun and the biggest pot.'
const QA_REPLY = [QA_WORDS, tag(`thread="${TOMATO}" state="answered"`), tag(`thread="${TOMATO}" merge="${WATERING}"`), '<walnut-about tasks="task-garden1"/>', tag(`thread="${OWN}" merge="${WATERING}"`)].join('\n')
const QA_ROWS = [
  { role: 'user', text: `QA_ASK which pot for the seedlings? ${STAMP}`, timestamp: at(10), msgId: 'qa-u1' },
  { role: 'assistant', text: stripTurnMarker(QA_REPLY), timestamp: QA_AT, msgId: 'qa-1' },
]
// QA's 2026-12-15 shape: the opening, a sentence, a working line, the tasks line, a second working line of the same
// thread with title and apart. The store reads the first line and refuses only the later one (lib/card-merge-line.ts
// onePerThread), so the thread is made and its card is in the chat: one card, no raw tag.
const COMPOST = 'th-00000000ee21'
const DUP_WORDS = 'DUP_LINE The compost bins are turned and the beds are mulched.'
const DUP_REPLY = [`<${CARD_TAG_NAME} open="${COMPOST}"/>`, DUP_WORDS, tag(`thread="${COMPOST}" state="working" needs="nothing"`), '<walnut-about tasks="task-garden1"/>',
  tag(`thread="${COMPOST}" state="working" needs="nothing" title="Compost bins" apart="the shed roof is another matter"`)].join('\n')
const DUP_ROWS = [
  { role: 'user', text: `DUP_ASK are the compost bins turned? ${STAMP}`, timestamp: at(6), msgId: 'dup-u1' },
  { role: 'assistant', text: stripTurnMarker(stripCardTags(DUP_REPLY)), timestamp: at(5), msgId: 'dup-1' },
]
// No opening, a working line under its words, more words, then an answered line of the same thread. The turn's end reads each
// line's words as a reply of their own, in any order (lib/card-turn-blocks.ts, 2026-12-27; until then the later line was
// refused and its words went on no card). Neither names a Request, so they are one reply and one card holds both.
const NETS = 'th-00000000ee22'
const NETS_FIRST = 'NETS_LINE The beans are staked.'
const NETS_LATER = 'NETS_LATER The peas are netted.'
const NETS_REPLY = [NETS_FIRST, tag(`thread="${NETS}" state="working"`), NETS_LATER, tag(`thread="${NETS}" state="answered"`)].join('\n')
const NETS_ROWS = [
  { role: 'user', text: `NETS_ASK are the beans staked? ${STAMP}`, timestamp: at(4), msgId: 'nets-u1' },
  { role: 'assistant', text: stripTurnMarker(stripCardTags(NETS_REPLY)), timestamp: at(3), msgId: 'nets-1' },
]
/** The row's words with the agent's list still in them: the server hid nothing (an older daemon, a row cached while off). */
const ROWS = rowsWith(stripCardTags(REPLY))

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const thread = (id: string, title: string, state: string) => ({ id, title: `${title} ${STAMP}`, titled: true, state, createdAt: at(31), updatedAt: at(29), messages: [{ id: `tm-${id.slice(3)}`, at: at(30), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID }] })
  // The thread both of QA's merges went into: his old message answered and read, the reply's words its summary (its Acknowledge).
  const watering = { id: WATERING, title: `Watering ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: QA_FILED, by: 'agent', was: [OWN, TOMATO],
    messages: [{ id: 'tm-00000000ee11', at: at(60), text: 'How often do I water?', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(58), answer: { at: at(59), text: 'Every other day.', part: true, sid: MOCK_SESSION_ID } }],
    reply: QA_WORDS, replyAt: QA_FILED }
  const threads = [thread(BEDS, 'Tomato beds', 'answered'), thread(TRELLIS, 'Trellis', 'working'), thread(SEEDS, 'Seed order', 'answered'), watering, thread(COMPOST, 'Compost bins', 'working'), thread(NETS, 'Bean netting', 'working')]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  writeLeadThreads(walnutHome, lead.task, threads)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** The chat's rows and raw read mocked for `rows`, the reply as written being REPLY. */
async function mockRows(page: import('@playwright/test').Page, rows: typeof ROWS): Promise<void> {
  await mockSession(page, rows, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = rows.map((r) => (r.msgId === 'mb-1' ? { ...r, rawText: REPLY } : r))
    await route.fulfill({ json: { messages, cursor: rows.length, delta: false } })
  })
}

const reply = (hist: Locator, words: string) => hist.locator('.session-msg', { hasText: words })
/** What a reply's content holds, in order: words blocks, cards (by thread) and hidden marks. */
const sequence = (row: Locator) => row.locator('.session-msg-content').evaluate((el) => Array.from(el.children).flatMap((c) => {
  if (c.matches('[data-testid="chat-thread-card"]')) return [`card:${(c as HTMLElement).dataset.threadId}`]
  if (c.matches('.markdown-body')) return [`words:${(c.textContent ?? '').trim().slice(0, 7)}`]
  if (c.matches('.chat-hidden-marks')) return ['hidden']
  return []
}))

for (const hidden of [true, false]) {
  test(`chat_hidden_parts ${hidden ? 'on' : 'off'}: the reply's body draws as its thread's card, no card tag as text`, async ({ page }) => {
    await pinPageFlags(page, hidden ? [...FLAGS, 'chat_hidden_parts'] : FLAGS, hidden ? ['top_thread'] : ['top_thread', 'chat_hidden_parts'])
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await mockRows(page, ROWS)
    const hist = await open(page)
    await waitForWs(page)
    await expect(hist).toContainText('MB_BODY', { timeout: 60_000 })
    await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))

    const row = reply(hist, 'MB_BODY')
    const first = row.locator(`[data-testid="chat-thread-card"][data-thread-id="${BEDS}"]`).first()
    await expect(first).toBeVisible({ timeout: 30_000 })
    await expect(first.getByTestId('chat-thread-card-words')).toContainText('The tomato beds are dug and edged')
    // One card of the thread, holding the body and then the agent's list (the merge line's part); no plain words, no mark.
    expect(await sequence(row)).toEqual([`card:${BEDS}`])
    await expect(first.getByTestId('chat-thread-card-words')).toContainText(`${TRELLIS}: needs`)
    await expect(row).not.toContainText(`<${CARD_TAG_NAME}`)
    await expect(row.locator('.chat-hidden-mark')).toHaveCount(0)
    expect(errors).toEqual([])
  })
}

test('QA\'s shape: an answer, its merge and one more merge into the same thread draw one card, one Acknowledge, one Reply', async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread', 'chat_hidden_parts'])
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, QA_ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = QA_ROWS.map((r) => (r.msgId === 'qa-1' ? { ...r, rawText: QA_REPLY } : r))
    await route.fulfill({ json: { messages, cursor: QA_ROWS.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('QA_MRG', { timeout: 60_000 })
  await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))

  const row = reply(hist, 'QA_MRG')
  const card = row.getByTestId('chat-thread-card')
  await expect(card.first()).toBeVisible({ timeout: 30_000 })
  // It stands on the thread both merges went into, with the answer's words.
  await expect(card.first()).toHaveAttribute('data-now-id', WATERING)
  await expect(card.first().getByTestId('chat-thread-card-words')).toContainText('I hold no record of your seed variety')
  await expect(card.first().getByTestId('chat-thread-card-ack')).toBeVisible({ timeout: 30_000 })
  expect(await sequence(row)).toEqual([`card:${TOMATO}`])
  await expect(card).toHaveCount(1)
  await expect(row.getByTestId('chat-thread-card-ack')).toHaveCount(1)
  await expect(row.getByTestId('chat-thread-card-reply')).toHaveCount(1)
  await expect(row).not.toContainText(`<${CARD_TAG_NAME}`)
  await expect(row).not.toContainText('walnut-about')
  expect(errors).toEqual([])
})

test('QA\'s 12-15 shape: two working lines of one thread, the tasks line between them, draw one card and no raw tag', async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread', 'chat_hidden_parts'])
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, DUP_ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = DUP_ROWS.map((r) => (r.msgId === 'dup-1' ? { ...r, rawText: DUP_REPLY } : r))
    await route.fulfill({ json: { messages, cursor: DUP_ROWS.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('DUP_LINE', { timeout: 60_000 })
  await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))

  const row = reply(hist, 'DUP_LINE')
  const card = row.getByTestId('chat-thread-card')
  await expect(card.first()).toBeVisible({ timeout: 30_000 })
  await expect(card.first()).toHaveAttribute('data-thread-id', COMPOST)
  await expect(card.first().getByTestId('chat-thread-card-words')).toContainText('The compost bins are turned')
  await expect(card).toHaveCount(1)
  // A working card: its Reply, no Acknowledge (nothing waits on him yet), each once.
  await expect(row.getByTestId('chat-thread-card-reply')).toHaveCount(1)
  await expect(row.getByTestId('chat-thread-card-ack')).toHaveCount(0)
  await expect(row).not.toContainText(`<${CARD_TAG_NAME}`)
  await expect(row).not.toContainText('walnut-about')
  await expect(row).not.toContainText('shed roof')
  expect(errors).toEqual([])
})

test('a later plain line of the same thread: its words are on the thread\'s one card, under the first ones, once', async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread', 'chat_hidden_parts'])
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, NETS_ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = NETS_ROWS.map((r) => (r.msgId === 'nets-1' ? { ...r, rawText: NETS_REPLY } : r))
    await route.fulfill({ json: { messages, cursor: NETS_ROWS.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('NETS_LINE', { timeout: 60_000 })
  await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))

  const row = reply(hist, 'NETS_LINE')
  const card = row.getByTestId('chat-thread-card')
  await expect(card.first()).toBeVisible({ timeout: 30_000 })
  await expect(card).toHaveCount(1)
  await expect(card.first()).toHaveAttribute('data-thread-id', NETS)
  await expect(card.first().getByTestId('chat-thread-card-words')).toContainText(/The beans are staked\.\s*NETS_LATER The peas are netted\./)
  await expect(row.getByText('NETS_LATER', { exact: false })).toHaveCount(1)
  expect(await sequence(row)).toEqual([`card:${NETS}`])
  await expect(row).not.toContainText(`<${CARD_TAG_NAME}`)
  expect(errors).toEqual([])
})

test('a card line written alone in a later message: the words above are its card only where it is done', async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread', 'chat_hidden_parts'])
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // The server keeps such a line with the reply before it and says where it begins (history-parse.ts laterLinesAt).
  const wrote = { 'late-1': ['LATE_WIP The pump moves 40 litres a minute.', tag(`thread="${NETS}" state="wip" latest="Looked at"`)], 'late-2': ['LATE_DONE The tap is open.', tag(`thread="${COMPOST}" state="done" latest="Looked at"`)] }
  const rows = Object.entries(wrote).flatMap(([msgId, [words, line]], i) => [
    { role: 'user', text: `LATE_ASK ${i} how does it look? ${STAMP}`, timestamp: at(3 - i), msgId: `late-u${i}` },
    { role: 'assistant', text: words!, hidden: line!, laterLinesAt: words!.length, timestamp: at(3 - i), msgId },
  ])
  await mockSession(page, rows, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
    const messages = rows.map((r) => (r.role === 'assistant' ? { ...r, rawText: wrote[r.msgId as keyof typeof wrote].join('\n\n') } : r))
    await route.fulfill({ json: { messages, cursor: rows.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('LATE_DONE', { timeout: 60_000 })
  await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))

  const done = reply(hist, 'LATE_DONE').getByTestId('chat-thread-card')
  await expect(done).toHaveCount(1, { timeout: 30_000 })
  await expect(done.getByTestId('chat-thread-card-words')).toContainText('The tap is open.')
  const wip = reply(hist, 'LATE_WIP')
  expect(await sequence(wip)).toEqual(['words:LATE_WI'])
  await expect(wip.getByRole('button', { name: 'Acknowledge' })).toHaveCount(0)
  await expect(hist).not.toContainText(`<${CARD_TAG_NAME}`)
  await hist.screenshot({ path: test.info().outputPath('later-line.png') })
  expect(errors).toEqual([])
})
