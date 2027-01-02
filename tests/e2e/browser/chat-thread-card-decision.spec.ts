/**
 * A thread's card in the chat that waits on the user's decision asks it there, because an Acknowledge
 * alone would put the question away unanswered: the question, its choices and its field are the thread
 * card's own (org/ThreadRefCard.tsx `decisionOnly`), and no Acknowledge or Reply of the chat card's
 * stands beside them. A choice shows as chosen where it was pressed, and the server's thread waits on
 * the user no more. A thread with nothing to decide keeps its Acknowledge. Invented
 * garden data; the chat's rows are mocked over a real lead task's threads.
 */
import { expect, test } from '@playwright/test'
import { choseOn, LIGHT_RUN } from './card-look-run'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { answerTaskList } from './task-list-stub'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card decision ${STAMP}`
const SHOTS = process.env.CHAT_DECISION_SHOTS ?? 'test-results/chat-card-decision'
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays', 'threads_one_card', 'threads_ref_cards', 'threads_keys_below', 'threads_box_input', 'threads_conversation_status']
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
// OLD was merged into ROOF, which waits on the user; the reply's card names OLD.
const PAINT = 'th-00000000ce01', FENCE = 'th-00000000ce02', OLD = 'th-00000000ce03', ROOF = 'th-00000000ce04'
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const REPLY_AT = at(20)
const FILED_AT = new Date(Date.parse(REPLY_AT) + 1_300).toISOString()
const QUESTION = 'CD_Q Which paint does the garden bench get?'
// The ask written again since the reply: the card says it once, as it stands now.
const PAINT_NOW = 'CD_PNOW The old paint on the garden bench has gone; the brush and the sandpaper are ready.'
const PAINT_WORDS = 'CD_PAINT The old paint on the garden bench is going, and the brush is ready.'
const FENCE_WORDS = 'CD_FENCE The fence is painted; both gates close.'
const ROOF_WORDS = 'CD_ROOF The roof leaks over the shed door.'
const ROOF_NOW = 'CD_NOW The gutter hangs loose; a roofer can come on Monday.'
const ROOF_Q = 'CD_ROOFQ Do we mend the roof or cover it?'
const OLD0 = 'th-00000000ce05'
const GUTTER_WORDS = 'CD_GUTTER The gutter drips by the gate.'
const LIGHT = 'CD_LIGHT The paint tins are still being counted.'
const CHOICES = ['Moss green', 'Straw yellow', 'Brick red']
const endOf = (id: string) => `<walnut-card thread="${id}" state="${id === FENCE ? 'answered' : `needs" ask="${QUESTION}" options="Moss green; Straw yellow`}" latest="Filed"/>`
const PARTS: Array<[string, string]> = [[PAINT, PAINT_WORDS], [FENCE, FENCE_WORDS], [OLD0, GUTTER_WORDS], [OLD, ROOF_WORDS]]
const RAW = PARTS.map(([id, words]) => [cardOpenLine(id), words, endOf(id)].join('\n')).join('\n\n')
// A newer row of the bench's thread that only says the work goes on, and that it asks nothing: one light line, which takes no decision off the card above it.
const LIGHT_RAW = [cardOpenLine(PAINT), LIGHT, `<walnut-card thread="${PAINT}" state="working" needs="nothing" latest="Checking"/>`].join('\n')
const ROWS = [
  { role: 'user', msgId: 'cd-1', timestamp: at(21), text: 'CD_ASK how do the bench and the fence stand?' },
  { role: 'assistant', msgId: 'cd-2', timestamp: REPLY_AT, text: PARTS.map(([, w]) => w).join('\n\n'), hidden: PARTS.map(([id]) => `${cardOpenLine(id)}\n${endOf(id)}`).join('\n'), wrote: [{ id: PAINT, title: 'Paint colour', turnAt: FILED_AT }, { id: FENCE, title: 'Fence', turnAt: FILED_AT }, { id: ROOF, title: 'Roof', turnAt: FILED_AT }] },
  { role: 'user', msgId: 'cd-2b', timestamp: at(16), text: 'CD_MORE is the list checked?' },
  { role: 'assistant', msgId: 'cd-3', timestamp: at(15), text: LIGHT, hidden: `${cardOpenLine(PAINT)}\n<walnut-card thread="${PAINT}" state="working" needs="nothing" latest="Checking"/>` },
]

test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, { threads_layers: true, threads_ack_stays: true })
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const thread = (id: string, title: string, words: string, more: object) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', reply: words, replyAt: FILED_AT, createdAt: at(60), updatedAt: FILED_AT, messages: [{ id: `tm-${id.slice(3, -2)}${id.slice(-2)}`, at: at(60), text: 'CD_OLD a question from before', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(50), answer: { text: 'CD_OLD an answer from before', at: at(59), sid: MOCK_SESSION_ID } }], ...more })
  // The question as the thread stored it: the reply `cd-2` put it, by the id the thread waits with.
  const asked = { id: `tm-${PAINT.slice(3)}`, at: at(60), text: 'CD_OLD a question from before', via: 'chat', sid: MOCK_SESSION_ID, req: 1, round: 'A', readAt: at(50), answer: { text: 'CD_OLD an answer from before', at: at(59), sid: MOCK_SESSION_ID },
    replies: [{ name: 'A1', id: 'rp-00000000ce01', at: at(59), filedAt: at(59), kind: 'answer', text: 'CD_OLD an answer from before', from: 'answer', acted: { how: 'ack', at: at(50) } },
      { name: 'A2', id: 'rp-00000000ce02', at: FILED_AT, filedAt: FILED_AT, kind: 'ask', text: PAINT_NOW, ask: QUESTION, askId: 'ak-00000000ce01', options: CHOICES, from: 'summary', write: 'cd-2' }] }
  writeLeadThreads(walnutHome, lead.task, [
    thread(PAINT, 'Paint colour', PAINT_NOW, { state: 'needs', ask: QUESTION, askId: 'ak-00000000ce01', needsAt: FILED_AT, messages: [asked], options: CHOICES.map((label, k) => ({ id: `o-${k}`, label, ...(k === 1 ? { recommended: true } : {}) })) }),
    thread(FENCE, 'Fence', FENCE_WORDS, {}),
    thread(OLD0, 'Old gutter', GUTTER_WORDS, { closed: { how: 'dropped', at: at(8), by: 'agent' }, mergedInto: { id: ROOF, title: `Roof ${STAMP}`, at: at(8), by: 'agent' } }),
    thread(OLD, 'Old roof', ROOF_WORDS, { closed: { how: 'dropped', at: at(8), by: 'agent' }, mergedInto: { id: ROOF, title: `Roof ${STAMP}`, at: at(8), by: 'agent' } }),
    thread(ROOF, 'Roof', ROOF_NOW, { state: 'needs', ask: ROOF_Q, askId: 'ak-00000000ce04', needsAt: FILED_AT, options: [{ id: 'o-0', label: 'Mend it' }, { id: 'o-1', label: 'Cover it' }] }),
  ])
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
})

test('a card that waits on a decision asks it with its choices, and never an Acknowledge', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await pinPageFlags(page, FLAGS)
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
    await route.fulfill({ json: { messages: ROWS.map((r) => ({ ...r, ...(r.msgId === 'cd-2' ? { rawText: RAW } : r.msgId === 'cd-3' ? { rawText: LIGHT_RAW } : {}) })), cursor: ROWS.length, delta: false } })
  })
  // The lead's task holds the mocked session: the choice goes there, as in a real chat.
  const tasks = ((await (await request.get('/api/tasks')).json()) as { tasks: Array<{ id: string }> }).tasks
  await answerTaskList(page, () => tasks.map((t) => (t.id === lead.task ? { ...t, session_id: MOCK_SESSION_ID, session_ids: [MOCK_SESSION_ID] } : t)))
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('CD_ASK', { timeout: 60_000 })
  await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
  const card = (id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)
  const paint = card(PAINT).first(), fence = card(FENCE), roof = card(OLD)

  await expect(paint.getByTestId('org-thread-decision-question')).toBeVisible({ timeout: 30_000 })
  await expect(paint.getByTestId('org-thread-decision-question')).toContainText(QUESTION)
  await expect(paint.getByTestId('org-answer-option').filter({ visible: true })).toHaveCount(CHOICES.length)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: `${SHOTS}/1-asks.png` })
  // Its words once, its title once.
  await expect(paint.getByText(PAINT_NOW).filter({ visible: true })).toHaveCount(1)
  await expect(paint.getByText(PAINT_WORDS)).toHaveCount(0)
  await expect(paint.getByText(QUESTION).filter({ visible: true })).toHaveCount(1)
  await expect(paint.getByTestId('org-thread-description-add').filter({ visible: true }), 'the lighter card has none').toHaveCount(LIGHT_RUN ? 0 : 1)
  await expect(paint.getByText(`Paint colour ${STAMP}`).filter({ visible: true })).toHaveCount(1)
  // With the daily switches it has one, as on its Threads card: it closes the question with nothing chosen (src/core/org/decision-ack.ts).
  await expect(paint.getByRole('button', { name: /Acknowledge/ }).filter({ visible: true })).toHaveCount(LIGHT_RUN ? 1 : 0)
  await expect(paint.getByTestId('chat-thread-card-reply')).toHaveCount(0)
  await expect(card(PAINT), 'the light row is there, under it').toHaveCount(2)
  await expect(card(PAINT).last()).toContainText(LIGHT)
  await expect(card(PAINT).last().getByTestId('org-answer-option')).toHaveCount(0)
  await expect(card(PAINT).last(), 'the thread waits on him').not.toContainText('No action needed')
  // A card whose thread was merged asks what the thread it went into asks.
  await expect(roof.getByTestId('org-thread-decision-question')).toContainText(ROOF_Q)
  await expect(roof.getByTestId('org-answer-option').filter({ visible: true })).toHaveCount(2)
  await expect(roof.getByText(ROOF_NOW).filter({ visible: true })).toHaveCount(1)
  // Another ask than the card's: its own words stay.
  await expect(roof.getByText(ROOF_WORDS).filter({ visible: true })).toHaveCount(1)
  // Two cards merged into one thread: the last asks, once.
  await expect(card(OLD0)).toContainText(GUTTER_WORDS)
  await expect(card(OLD0).getByTestId('org-answer-option')).toHaveCount(0)
  // Nothing to decide: as before.
  await expect(fence.getByTestId('chat-thread-card-ack')).toBeVisible()
  await expect(fence.getByTestId('org-answer-option')).toHaveCount(0)

  await page.evaluate(() => {
    const w = window as unknown as { __capturedWs: WebSocket; __sent: string[] }
    const send = w.__capturedWs.send.bind(w.__capturedWs)
    w.__sent = []
    w.__capturedWs.send = (d) => { w.__sent.push(String(d)); send(d) }
  })
  await paint.getByTestId('org-answer-option').filter({ hasText: 'Brick red' }).click()
  await choseOn(paint, 'Brick red')
  if (!LIGHT_RUN) await expect(paint.getByTestId('chat-thread-card-chose'), 'the head says it too').toHaveText('Chose')
  // Chosen: the card's words are there again, or the thread's; never neither.
  await expect.poll(() => paint.getByText(/CD_PAINT|CD_PNOW/).filter({ visible: true }).count()).toBe(1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: `${SHOTS}/2-chose.png` })
  // One message went into this chat's session, on this thread, saying the choice.
  const sends = (await page.evaluate(() => (window as unknown as { __sent: string[] }).__sent)).map((d) => JSON.parse(d) as { method?: string; payload?: { sessionId?: string; threadId?: string; message?: string } }).filter((f) => f.method === 'session:send')
  expect(sends.map((f) => [f.payload?.sessionId, f.payload?.threadId, f.payload?.message])).toEqual([[MOCK_SESSION_ID, PAINT, 'Brick red']])
  expect(errors).toEqual([])
})
