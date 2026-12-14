/**
 * Thread cards in the chat (experiment threads_chat_cards; src/lib/card-chat-pieces.ts) for a reply that holds an
 * answered line for a thread and, further down, a merge line for the same thread, with a few lines of the agent's own
 * thread list between them (2026-12-14, a real reply of this shape). The store reads both lines now (lib/card-merge-line.ts
 * slotsOf: the merge goes on, the answer files under the thread it joins); the chat draws the reply's body as the
 * thread's card, with chat_hidden_parts on and off: no card tag shows as text, and no hidden mark is drawn in place of a card.
 * The agent's own list (a line of it waits on him, so lib/internal-lines.ts keeps it as words) is the merge line's part:
 * it is drawn inside that line's card, never as plain words beside the cards.
 *
 * The setup is chat-thread-cards-many.spec.ts's: the chat's rows and stream are mocked (mock-session-harness.ts) over
 * a real lead task whose threads file is written before its first read. Invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { CARD_TAG_NAME, stripCardTags } from '../../../src/lib/card-tag'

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
const ROWS = [
  { role: 'user', text: `MB_ASK are the beds dug? ${STAMP}`, timestamp: at(30), msgId: 'mb-u1' },
  { role: 'assistant', text: stripCardTags(REPLY), timestamp: at(29), msgId: 'mb-1' },
]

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
  const threads = [thread(BEDS, 'Tomato beds', 'answered'), thread(TRELLIS, 'Trellis', 'working'), thread(SEEDS, 'Seed order', 'answered')]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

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
    await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
    await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
      const url = new URL(route.request().url())
      if (url.searchParams.get('raw') !== '1') return route.fallback()
      const messages = ROWS.map((r) => (r.msgId === 'mb-1' ? { ...r, rawText: REPLY } : r))
      await route.fulfill({ json: { messages, cursor: ROWS.length, delta: false } })
    })
    const hist = await open(page)
    await waitForWs(page)
    await expect(hist).toContainText('MB_BODY', { timeout: 60_000 })
    await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))

    const row = reply(hist, 'MB_BODY')
    const first = row.locator(`[data-testid="chat-thread-card"][data-thread-id="${BEDS}"]`).first()
    await expect(first).toBeVisible({ timeout: 30_000 })
    await expect(first.getByTestId('chat-thread-card-words')).toContainText('The tomato beds are dug and edged')
    // Each piece in order: the body's card, then the merge line's card holding the agent's list; no plain words, no mark.
    expect(await sequence(row)).toEqual([`card:${BEDS}`, `card:${BEDS}`])
    await expect(row.getByTestId('chat-thread-card').nth(1).getByTestId('chat-thread-card-words')).toContainText(`${TRELLIS}: needs`)
    await expect(row).not.toContainText(`<${CARD_TAG_NAME}`)
    await expect(row.locator('.chat-hidden-mark')).toHaveCount(0)
    expect(errors).toEqual([])
  })
}
