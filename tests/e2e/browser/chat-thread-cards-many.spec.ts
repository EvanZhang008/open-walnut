/**
 * Thread cards in the chat (experiment threads_chat_cards; src/lib/card-chat-pieces.ts) for a reply whose
 * whole read the store refuses: 6 opened parts, then a merge line and a wordless state line for threads
 * whose parts already ended above, 8 card lines in all (more than CARD_MAX, and one thread named twice).
 * 2026-12-11, a real reply of this shape drew no card at all: the chat took its cards from that one read.
 * Now each part whose own end line reads alone is its card, and the two last lines draw nothing; no card
 * tag shows as text. A second reply's part ends with its thread's merge line: it is a card too (it was
 * one while written, and turned to plain words once it ended).
 *
 * The setup is chat-thread-cards.spec.ts's: the chat's rows and stream are mocked
 * (mock-session-harness.ts) over a real lead task whose threads file is written before its first read.
 * Cards are a Threads mode of the + menu ("On, as cards"), picked once the chat is open.
 */
import fs from 'node:fs'
import { expect, test, type Locator } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { CARD_MAX, CARD_TAG_NAME, cardOpenLine, stripCardTags } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Chat cards many ${STAMP}`
const made: string[] = []
const lead = { task: '' }
const FLAGS = ['threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const PARTS = 6
const BEDS = Array.from({ length: PARTS }, (_v, n) => `th-00000000dd${String(n + 1).padStart(2, '0')}`)
const ROSES = 'th-00000000dd21'
const HEDGE = 'th-00000000dd22'
const tag = (attrs: string) => `<${CARD_TAG_NAME} ${attrs}/>`
const partOf = (n: number) => `CM_BED${n + 1} Bed ${n + 1}: water the seedlings.\n\nCheck the soil in row ${n + 1}.`
const MANY = [
  'CM_LEAD Here is where each bed stands.', '',
  ...BEDS.flatMap((t, n) => [cardOpenLine(t), partOf(n), tag(`thread="${t}" state="answered" latest="Row ${n + 1} watered"`), '']),
  tag(`thread="${BEDS[0]}" merge="${BEDS[1]}"`),
  tag(`thread="${BEDS[2]}" state="answered" under="${BEDS[3]}"`),
].join('\n')
const MERGED = [cardOpenLine(ROSES), 'CM_ROSES Prune the roses in March.', tag(`thread="${ROSES}" merge="${HEDGE}"`)].join('\n')
const assistant = (written: string, minAgo: number, msgId: string) => ({ role: 'assistant', text: stripCardTags(written), timestamp: at(minAgo), msgId })
const ROWS = [
  { role: 'user', text: `CM_ASK how are the beds? ${STAMP}`, timestamp: at(30), msgId: 'cm-u1' },
  assistant(MANY, 29, 'cm-1'),
  { role: 'user', text: `CM_ASK2 and the roses? ${STAMP}`, timestamp: at(20), msgId: 'cm-u2' },
  assistant(MERGED, 19, 'cm-2'),
]
const WRITTEN: Record<string, string> = { 'cm-1': MANY, 'cm-2': MERGED }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  // A project with open work, so the contact names its lead.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const thread = (id: string, title: string) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(31), updatedAt: at(29), messages: [{ id: `tm-${id.slice(3)}`, at: at(30), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID }] })
  const threads = [...BEDS.map((id, n) => thread(id, `Bed ${n + 1}`)), thread(HEDGE, 'Hedge'), { ...thread(ROSES, 'Roses'), state: 'working' }]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

const reply = (hist: Locator, words: string) => hist.locator('.session-msg', { hasText: words })
/** What a reply's content holds, in order: words blocks and cards (by thread). */
const sequence = (row: Locator) => row.locator('.session-msg-content').evaluate((el) => Array.from(el.children).flatMap((c) => {
  if (c.matches('[data-testid="chat-thread-card"]')) return [`card:${(c as HTMLElement).dataset.threadId}`]
  if (c.matches('.markdown-body')) return [`words:${(c.textContent ?? '').trim().slice(0, 7)}`]
  return []
}))

test(`a reply of ${PARTS} parts and 2 more card lines draws ${PARTS} cards; a part ending with its merge line is a card`, async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread'])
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
  await expect(hist).toContainText('CM_ASK2', { timeout: 60_000 })
  // Cards are a Threads mode of the + menu, plain until picked.
  await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
  // More card lines than one reply may hold: the whole reply's read refuses them all.
  expect(PARTS + 2).toBeGreaterThan(CARD_MAX)

  const many = reply(hist, 'CM_LEAD')
  const cards = many.getByTestId('chat-thread-card')
  await expect(cards).toHaveCount(PARTS, { timeout: 30_000 })
  expect(await sequence(many)).toEqual(['words:CM_LEAD', ...BEDS.map((t) => `card:${t}`)])
  for (const [n, t] of BEDS.entries()) {
    await expect(many.locator(`[data-testid="chat-thread-card"][data-thread-id="${t}"]`).getByTestId('chat-thread-card-words')).toContainText(`Check the soil in row ${n + 1}.`)
  }
  await expect(many).not.toContainText(`<${CARD_TAG_NAME}`)

  // The part that ends with its own thread's merge line: one card, its words in it.
  const merged = reply(hist, 'CM_ROSES')
  await expect(merged.getByTestId('chat-thread-card')).toHaveCount(1, { timeout: 30_000 })
  await expect(merged.getByTestId('chat-thread-card-words')).toContainText('Prune the roses in March.')
  await expect(merged).not.toContainText(`<${CARD_TAG_NAME}`)
  expect(errors).toEqual([])
})
