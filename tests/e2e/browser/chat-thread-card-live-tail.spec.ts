/**
 * A reply with thread card lines draws ONCE, as its thread's card, while the chat still streams after it
 * (2026-12-14, a reply of this shape: the card, then the same words again as plain text below it). The
 * turn's result was held back while a background agent ran (settled `withheld-result`), so the chat
 * stayed streaming for minutes with the reply as the stream's live tail. History already held the
 * reply, its card lines and its about line taken out of `text` (src/core/history-parse.ts), and the tail
 * is hidden only when it reads as that row's text (web/src/stream/render-filter.ts tailHasPersistedTwin):
 * the live text still held the lines, so the two never matched and the live copy drew a second time.
 * The live tail and its twin are now compared as the parser stores the text (core/sessions/reply-as-read.ts);
 * the saved row here is the real parser's, from a reply that ends with an about line as Main's and the leads'
 * do (review r1: a split-only compare missed that line).
 *
 * Also: the same reply while history does not hold it yet draws as a card too (the stream reply row,
 * card mode), and after his next message it is still drawn once. chat_hidden_parts on and off.
 *
 * The setup is chat-thread-card-merge-beside.spec.ts's: the chat's rows and stream are mocked
 * (mock-session-harness.ts) over a real lead task whose threads file is written before its first read.
 * Invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator } from '@playwright/test'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { CARD_TAG_NAME } from '../../../src/lib/card-tag'
import { parseSessionMessages } from '../../../src/core/history-parse'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Chat cards live tail ${STAMP}`
const made: string[] = []
const lead = { task: '' }
const FLAGS = ['threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const BEDS = 'th-00000000ef01'
const SEEDS = 'th-00000000ef03'
const tag = (attrs: string) => `<${CARD_TAG_NAME} ${attrs}/>`
const BODY = 'LT_BODY The tomato beds are dug and edged:\n\n- two beds, 3 m each\n- the plan is in `garden/beds.md`'
// As Main and every lead write a reply: the card line, then the about line it ends with (MESSAGE_ABOUT_LINE).
const REPLY = [BODY, '', tag(`thread="${BEDS}" state="answered" title="Tomato beds"`), '<walnut-about tasks="garden-beds-01"/>'].join('\n')
/** The reply's row as the real history parser stores it, from the transcript line the CLI writes. */
function parsedRow(reply: string, msgId: string): { text: string; hidden?: string } {
  const base = { sessionId: 'lt-session', cwd: '/garden', isSidechain: false, timestamp: at(28) }
  const jsonl = [
    { ...base, type: 'user', uuid: 'u-1', parentUuid: null, message: { role: 'user', content: 'are the beds dug?' } },
    { ...base, type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', message: { id: msgId, role: 'assistant', model: 'mock-model', content: [{ type: 'text', text: reply }], stop_reason: 'end_turn' } },
  ].map((l) => JSON.stringify(l)).join('\n')
  const row = parseSessionMessages(jsonl).find((m) => m.role === 'assistant')
  if (!row || row.text.includes('<walnut-')) throw new Error('the parse kept no reply row, or kept a Walnut line in its text')
  return row
}
const PARSED = parsedRow(REPLY, 'lt-1')
const ASK = { role: 'user', text: `LT_ASK are the beds dug? ${STAMP}`, timestamp: at(30), msgId: 'lt-u1' }
/** The launch of a background agent, as history holds it (its result says it runs on). */
const LAUNCH = { role: 'assistant', text: '', timestamp: at(29), msgId: 'lt-a0', tools: [{ name: 'Agent', toolUseId: 'toolu_lt_bg', input: { description: 'Water the seedlings', prompt: 'go', run_in_background: true }, result: 'Async agent launched in the background.' }], unsettled: true }
/** The reply as the history parser stores it: the card lines in `hidden`, the about line off its text. */
const SAVED = { role: 'assistant', text: PARSED.text, ...(PARSED.hidden ? { hidden: PARSED.hidden } : {}), timestamp: at(28), msgId: 'lt-1' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const thread = (id: string, title: string) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(31), updatedAt: at(28), messages: [{ id: `tm-${id.slice(3)}`, at: at(30), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID }] })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads: [thread(BEDS, 'Tomato beds'), thread(SEEDS, 'Seed order')] }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** Every drawing of the reply's body in the chat, by what draws it: a card's words or plain words. */
const drawings = (hist: Locator) => hist.evaluate((el) => {
  const out: string[] = []
  for (const n of Array.from(el.querySelectorAll('.markdown-body'))) {
    if (!(n.textContent ?? '').includes('LT_BODY')) continue
    // The innermost body only: a card's words hold a markdown body of their own.
    if (n.querySelector('.markdown-body')) continue
    out.push(n.closest('[data-testid="chat-thread-card"]') ? `card:${(n.closest('[data-testid="chat-thread-card"]') as HTMLElement).dataset.threadId}` : 'plain')
  }
  return out
})

for (const hidden of [true, false]) {
  test(`chat_hidden_parts ${hidden ? 'on' : 'off'}: a reply with card lines draws once, as its card, while the turn's result is held back`, async ({ page }) => {
    await pinPageFlags(page, hidden ? [...FLAGS, 'chat_hidden_parts'] : FLAGS, hidden ? ['top_thread'] : ['top_thread', 'chat_hidden_parts'])
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const history: Array<Record<string, unknown>> = [ASK]
    await mockSession(page, history, 'running', undefined, { taskId: lead.task, project: PROJECT })
    // The raw read (written-replies.tsx): each reply as the session wrote it.
    await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
      const url = new URL(route.request().url())
      if (url.searchParams.get('raw') !== '1') return route.fallback()
      const messages = history.map((r) => (r.msgId === 'lt-1' ? { ...r, rawText: REPLY } : r))
      await route.fulfill({ json: { messages, cursor: history.length, delta: false } })
    })
    const hist = await open(page)
    await waitForWs(page)
    await expect(hist).toContainText('LT_ASK', { timeout: 60_000 })
    await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))

    // The turn: a background agent launched, then the reply with its card lines. No session:result follows.
    await injectEvent(page, 'session:tool-use', { sessionId: MOCK_SESSION_ID, toolName: 'Agent', toolUseId: 'toolu_lt_bg', input: { description: 'Water the seedlings', prompt: 'go', run_in_background: true } })
    await injectEvent(page, 'session:tool-result', { sessionId: MOCK_SESSION_ID, toolUseId: 'toolu_lt_bg', result: 'Async agent launched in the background.' })
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: REPLY, msgId: 'lt-1' })
    // Live, before history holds it: one drawing, as the card.
    await expect.poll(() => drawings(hist), { timeout: 30_000 }).toEqual([`card:${BEDS}`])

    // A mid-turn history read now holds the reply (its card lines in `hidden`); the turn still runs.
    history.push(LAUNCH, SAVED)
    await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 })
    await expect(hist.locator('[data-message-id="lt-1"]').first()).toBeVisible({ timeout: 15_000 })
    for (let k = 0; k < 6; k++) {
      expect(await drawings(hist)).toEqual([`card:${BEDS}`])
      await page.waitForTimeout(500)
    }
    await expect(hist).not.toContainText(`<${CARD_TAG_NAME}`)
    await expect(hist.locator('.chat-hidden-mark')).toHaveCount(0)

    // His next message, and the next turn's first words: the reply is still drawn once.
    history.push({ role: 'user', text: `LT_NEXT and the trellis? ${STAMP}`, timestamp: at(1), msgId: 'lt-u2' })
    await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 })
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: 'LT_SECOND The trellis waits for wire.', msgId: 'lt-2' })
    await expect(hist).toContainText('LT_SECOND', { timeout: 15_000 })
    await expect(hist).toContainText('LT_NEXT')
    for (let k = 0; k < 4; k++) {
      expect(await drawings(hist)).toEqual([`card:${BEDS}`])
      await page.waitForTimeout(500)
    }
    expect(errors).toEqual([])
  })
}
