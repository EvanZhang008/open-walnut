/**
 * A thread's card in the chat that waits on his decision asks it there (2026-12-23, his walk of the
 * cards mode: "for you to decide" over one black Acknowledge, and no choices): the question, its choices
 * and its field are the thread card's own (org/ThreadRefCard.tsx `decisionOnly`), and no Acknowledge or
 * Reply of the chat card's stands beside them. His choice says what he chose where he pressed it, and the
 * server's thread waits on him no more. A thread with nothing to decide keeps its Acknowledge. Invented
 * garden data; the chat's rows are mocked over a real lead task's threads.
 */
import { expect, test } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card decision ${STAMP}`
const SHOTS = process.env.CHAT_DECISION_SHOTS ?? 'test-results/chat-card-decision'
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays', 'threads_one_card', 'threads_ref_cards', 'threads_keys_below', 'threads_box_input', 'threads_conversation_status']
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const PRICE = 'th-00000000ce01', FENCE = 'th-00000000ce02'
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const REPLY_AT = at(20)
const FILED_AT = new Date(Date.parse(REPLY_AT) + 1_300).toISOString()
const QUESTION = 'CD_Q From which day does the winter price start?'
const PRICE_WORDS = 'CD_PRICE Last year it started on the first of November, and two guests asked why so early.'
const FENCE_WORDS = 'CD_FENCE The fence is painted; both gates close.'
const CHOICES = ['1 November', '15 November', '1 December']
const endOf = (id: string) => `<walnut-card thread="${id}" state="${id === PRICE ? 'needs' : 'answered'}" latest="Filed"/>`
const PARTS: Array<[string, string]> = [[PRICE, PRICE_WORDS], [FENCE, FENCE_WORDS]]
const RAW = PARTS.map(([id, words]) => [cardOpenLine(id), words, endOf(id)].join('\n')).join('\n\n')
const ROWS = [
  { role: 'user', msgId: 'cd-1', timestamp: at(21), text: 'CD_ASK how do the price and the fence stand?' },
  { role: 'assistant', msgId: 'cd-2', timestamp: REPLY_AT, text: PARTS.map(([, w]) => w).join('\n\n'), hidden: PARTS.map(([id]) => `${cardOpenLine(id)}\n${endOf(id)}`).join('\n') },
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
  const thread = (id: string, title: string, words: string, more: object) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', reply: words, replyAt: FILED_AT, createdAt: at(60), updatedAt: FILED_AT, messages: [], ...more })
  writeLeadThreads(walnutHome, lead.task, [
    thread(PRICE, 'Winter price', PRICE_WORDS, { state: 'needs', ask: QUESTION, askId: 'ak-00000000ce01', needsAt: FILED_AT, options: CHOICES.map((label, k) => ({ id: `o-${k}`, label, ...(k === 1 ? { recommended: true } : {}) })) }),
    thread(FENCE, 'Fence', FENCE_WORDS, {}),
  ])
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
})

test('a card that waits on his decision asks it with its choices, and never an Acknowledge', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await pinPageFlags(page, FLAGS)
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
    await route.fulfill({ json: { messages: ROWS.map((r) => ({ ...r, ...(r.msgId === 'cd-2' ? { rawText: RAW } : {}) })), cursor: ROWS.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('CD_ASK', { timeout: 60_000 })
  await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
  const card = (id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)
  const price = card(PRICE), fence = card(FENCE)

  await expect(price.getByTestId('org-thread-decision-question')).toBeVisible({ timeout: 30_000 })
  await expect(price.getByTestId('org-thread-decision-question')).toContainText(QUESTION)
  await expect(price.getByTestId('org-answer-option').filter({ visible: true })).toHaveCount(CHOICES.length)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${SHOTS}/1-asks.png` })
  // Its words once, its title once, and no key that would put the question away unanswered.
  await expect(price.getByText(PRICE_WORDS).filter({ visible: true })).toHaveCount(1)
  await expect(price.getByText(`Winter price ${STAMP}`).filter({ visible: true })).toHaveCount(1)
  await expect(price.getByRole('button', { name: /Acknowledge/ }).filter({ visible: true })).toHaveCount(0)
  await expect(price.getByTestId('chat-thread-card-reply')).toHaveCount(0)
  // Nothing to decide: as before.
  await expect(fence.getByTestId('chat-thread-card-ack')).toBeVisible()
  await expect(fence.getByTestId('org-answer-option')).toHaveCount(0)

  await price.getByTestId('org-answer-option').filter({ hasText: '1 December' }).click()
  await expect(price).toContainText('Chose 1 December', { timeout: 20_000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${SHOTS}/2-chose.png` })
  await expect.poll(async () => {
    const res = await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json() as { threads?: Array<{ id: string; state: string }> }
    return res.threads?.find((t) => t.id === PRICE)?.state
  }, { timeout: 20_000 }).not.toBe('needs')
  expect(errors).toEqual([])
})
