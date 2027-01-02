/**
 * The answer right under his message keeps its words when later updates of the same thread land below
 * (web/src/components/sessions/chat-card-fold.ts foldsUnder). Seen 2026-12-23: an answer came, minutes
 * later another update of the same thread landed, and the answer under the question had folded to one
 * grey row. A new reply never folds the one before it, nor do the same words again: only his Acknowledge may.
 * The chat's rows are mocked over a real lead task. Invented garden data only.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { LIGHT_RUN } from './card-look-run'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForStream, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view'
import { LATEST_WORDS } from '../../../web/src/components/sessions/chat-thread-card-model'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Answer stays ${STAMP}`
const SHOTS = process.env.CHAT_ANSWER_STAYS_SHOTS ?? 'test-results/chat-answer-stays-shots'
const made: string[] = []
let lead = ''
let releaseServer: RestoreServerFlags | null = null
const T_ID = 'th-00000000fe31'
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']
const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const FIRST = 'AS_FIRST The bed was watered twice because two timers ran. One of them is off now, so nothing is left for you to do.'
const SECOND = 'AS_SECOND The second timer is out of the shed.'
const THIRD = 'AS_THIRD Both timers are one now; the bed got water once this morning.'
const END = `<walnut-card thread="${T_ID}" state="update" latest="One timer is off"/>`
const row = (words: string, minAgo: number, msgId: string) => ({ role: 'assistant', text: words, hidden: `${cardOpenLine(T_ID)}\n${END}`, timestamp: at(minAgo), msgId, wrote: [{ id: T_ID, title: `Watered twice ${STAMP}` }] })
const ROWS = [
  { role: 'user', text: `AS_ASK Why was the bed watered twice? ${STAMP}`, timestamp: at(20), msgId: 'as-u1' },
  row(FIRST, 16, 'as-1'),
  { role: 'user', text: 'AS_NOTE a note from another task', timestamp: at(13), msgId: 'as-n1' },
  row(SECOND, 12, 'as-2'),
  { role: 'user', text: 'AS_NOTE1 a note from another task', timestamp: at(11), msgId: 'as-n1b' },
  row(THIRD, 10, 'as-2b'),
  { role: 'user', text: 'AS_NOTE2 a note from another task', timestamp: at(8), msgId: 'as-n2' },
  row(THIRD, 7, 'as-3'),
]
const WORDS: Record<string, string> = { 'as-1': FIRST, 'as-2': SECOND, 'as-2b': THIRD, 'as-3': THIRD }

test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, { threads_layers: true, threads_ack_stays: true })
  // As the store holds it after the third write: his one message, answered by the newest words alone.
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  writeLeadThreads(walnutHome, lead, [{
    id: T_ID, title: `Watered twice ${STAMP}`, titled: true, state: 'working', createdAt: at(20), updatedAt: at(7), by: 'agent',
    messages: [{ id: 'tm-00000000fe31', at: at(20), text: 'Why was the bed watered twice?', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(19), answer: { at: at(7), text: THIRD, part: true, sid: MOCK_SESSION_ID } }],
    reply: THIRD, replyAt: at(7), replyKey: replyKeyOf(THIRD),
  }])
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
})

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`at ${width} px the answer under his question keeps its words under two later updates`, async ({ page }) => {
    await pinPageFlags(page, FLAGS, ['top_thread'])
    await page.setViewportSize({ width: 1440, height: 900 })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await mockSession(page, ROWS, 'idle', undefined, { taskId: lead, project: PROJECT })
    await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
      if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
      await route.fulfill({ json: { messages: ROWS.map((r) => ({ ...r, ...(WORDS[r.msgId] ? { rawText: [cardOpenLine(T_ID), WORDS[r.msgId], END].join('\n') } : {}) })), cursor: ROWS.length, delta: false } })
    })
    const hist = await open(page)
    await waitForWs(page)
    await expect(hist).toContainText('AS_ASK', { timeout: 60_000 })
    await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
    await page.setViewportSize({ width, height })
    const cards: Locator = hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${T_ID}"]`)
    await expect(cards).toHaveCount(4, { timeout: 30_000 })
    // The newest asks for his Acknowledge: the store is read, so every card has its standing by now.
    await expect(cards.nth(3).getByTestId('chat-thread-card-ack')).toBeVisible({ timeout: 30_000 })
    // The one written twice is not acknowledged: it stays whole too.
    await expect(cards.nth(2)).not.toHaveAttribute('data-folded', /.+/)
    await expect(cards.nth(2)).toContainText('AS_THIRD')
    await expect(cards.nth(1)).not.toHaveAttribute('data-folded', /.+/)
    await expect(cards.nth(1)).toContainText('AS_SECOND')
    await expect(cards.first()).not.toHaveAttribute('data-folded', /.+/)
    await expect(cards.first().getByTestId('chat-thread-card-words')).toContainText('AS_FIRST')
    // The lighter card says no word of newer ones and has no way to them: they stand under it.
    if (!LIGHT_RUN) await expect(cards.first().getByTestId('chat-thread-card-line-link')).toHaveText(LATEST_WORDS)
    await expect(cards.nth(3)).toContainText('AS_THIRD')
    // An older card's head says what it said then: no state of the thread now over older words.
    await expect(cards.first().getByTestId('org-thread-state')).toHaveCount(0)
    if (!LIGHT_RUN) await expect(cards.nth(3).getByTestId('org-thread-state').first()).toBeVisible()
    // His own wheel to the top, so the chat stops following its end.
    await hist.hover()
    await page.mouse.wheel(0, -4_000)
    await expect(cards.first()).toBeInViewport({ ratio: 1 })
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: `${SHOTS}/answer-stays-${width}.png` })
    // Its Latest reply still goes to the newest card.
    if (!LIGHT_RUN) {
      await cards.first().getByTestId('chat-thread-card-line-link').click()
      await expect(cards.nth(3).getByTestId('chat-thread-card-title')).toBeFocused()
    }
    expect(errors).toEqual([])
  })
}
