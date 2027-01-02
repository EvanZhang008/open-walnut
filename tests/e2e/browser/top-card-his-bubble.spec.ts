/**
 * The card above a chat: each message of his is a bubble with its time in it and the agent's emoji on its lower left corner, as in
 * the Threads list, where the thread is drawn by its Requests and where its replies are combined in one box (which holds his words only
 * without Requests: thread-card-boxes.tsx). The emoji takes no room, and the card at most half the window.
 * Invented garden data over a mocked session.
 */
import fs from 'node:fs'
import { expect, test } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Top bubbles ${STAMP}`
const FLAGS = ['threads_compact', 'top_thread', 'threads_ref_cards', 'threads_chat_cards', 'threads_one_card', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays', 'threads_keys_below', 'threads_box_input', 'threads_conversation_status', 'chat_glass_edges']
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const THREAD = 'th-00000000fe01'
const ASKS = ['Is the hose mended?', 'Are the beds dug over?', 'Did the netting arrive?'], SAID = ['The hose is mended.', 'The beds are dug over.', 'The netting is here.']
const made: string[] = []
const lead = { task: '' }
let release: RestoreServerFlags | undefined

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_compact: true })
  const ids = ASKS.map((_, i) => `tm-00000000fe0${i + 1}`), said = SAID.map((_, i) => at(20 - i))
  const messages = ASKS.map((text, i) => ({ id: ids[i], at: at(40 - i), text, via: 'chat', sid: MOCK_SESSION_ID, readsNothing: true, answer: { text: SAID[i], at: said[i], sid: MOCK_SESSION_ID }, ...(i === 1 ? { reactions: [{ emoji: '\u{1F44D}', at: at(39) }] } : {}) }))
  const threads = [{ id: THREAD, title: `Spring beds ${STAMP}`, titled: true, state: 'updated', latest: 'All three are done', createdAt: at(60), updatedAt: at(10), messages, compact: { text: 'The hose, the beds and the netting are all done.', parts: ids.map((id, i) => ({ id, at: said[i] })), at: at(10), by: 'human', model: true } }]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of made) await removeTask(request, id) })

for (const combined of [false, true]) for (const [width, height] of [[1568, 900], [390, 844]] as const) test(`${width}${combined ? ', replies combined' : ''}: his words in the card above the chat have their time in the bubble and the emoji on its corner`, async ({ page }, info) => {
  test.setTimeout(180_000)
  await pinPageFlags(page, { ...dailyPageFlags(FLAGS), ...(combined ? { threads_request_response: false } : {}) })
  await mockSession(page, [{ role: 'user', msgId: 'tb-1', timestamp: at(40), text: 'How do the beds stand?' }, { role: 'assistant', msgId: 'tb-2', timestamp: at(39), text: 'They stand well. TB_LAST' }], 'idle', undefined, { taskId: lead.task, project: PROJECT })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('TB_LAST', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  await page.setViewportSize({ width, height })
  await panel.getByTestId('top-thread').getByTestId('top-thread-row-title').click()
  const card = page.locator('.top-row-float')
  if (combined) await card.getByTestId('org-thread-compact-fold').click({ timeout: 30_000 })
  const bubbles = card.getByTestId('org-thread-bubble')
  await expect(bubbles).toHaveCount(ASKS.length)
  const read = await bubbles.evaluateAll((all) => all.map((el) => {
    const b = el.getBoundingClientRect(), time = el.querySelector('.org-request-when')?.getBoundingClientRect(), mark = el.querySelector('.message-reactions')?.getBoundingClientRect()
    return { high: Math.round(b.height), timeIn: !!time && time.height > 0 && time.top > b.top && time.bottom <= b.bottom + 1, mark: mark ? { left: Math.round(mark.left - b.left), under: Math.round(mark.bottom - b.bottom) } : null }
  }))
  expect(read.every((x) => x.timeIn), `each time in its bubble: ${JSON.stringify(read)}`).toBe(true)
  const marked = read.filter((x) => x.mark)
  expect(marked, 'one emoji').toHaveLength(1)
  expect(marked[0]!.mark!.left, 'over the left edge').toBeLessThan(0)
  expect(marked[0]!.mark!.under, 'over the lower edge').toBeGreaterThan(0)
  expect(new Set(read.map((x) => x.high)).size, 'an emoji makes no bubble taller').toBe(1)
  expect((await card.boundingBox())!.height, 'at most half the window').toBeLessThanOrEqual(height / 2 + 1)
  await page.screenshot({ path: info.outputPath(`top-${width}${combined ? '-combined' : ''}.png`) })
})
