/**
 * Every thread card of a finished reply in the chat says where it stands (experiment threads_chat_cards;
 * web/src/components/sessions/chat-thread-card.tsx, chat-thread-card-model.ts partStandingOf). One reply
 * holds four parts, its row with no entry for any thread (no `thread`, no `wrote`: no turn time):
 *
 *  - Herb spiral: the part became the thread's summary (the node's own update, no answer time): found
 *    by its words, its Acknowledge in the chat; a press greys it; after a reload it is still greyed
 *    "Acknowledged" and the store the Threads list draws reads its box as read.
 *  - Seed tray: an answer he read already: greyed "Read", no key.
 *  - Rain barrel: a newer update replaced the part 20 seconds later (the older words kept beside it as
 *    the earlier note, behind Earlier, never read by him): no foot at all, no grey, no key.
 *  - Mulch: no box holds the words and nothing newer: no foot at all.
 *  (The quiet foot lines for those two wait for a design, 2026-12-12: such a card draws no foot, as on main.)
 *  At a 337 px column nothing in a foot overlaps or leaves its card.
 *
 * The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose threads file is
 * written before its first read, so the threads and the Acknowledge are the server's. Cards are a
 * Threads mode of the + menu ("On, as cards"), picked once the chat is open; with the modes experiment
 * off, as here, the row offers On and "On, as cards" alone.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view'
import { READ_WORD } from '../../../web/src/components/sessions/chat-thread-card-model'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card foot ${STAMP}`
const SHOTS = process.env.CHAT_CARD_FOOT_SHOTS ?? 'test-results/chat-card-foot-shots'
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const T = { herb: 'th-00000000cf01', seed: 'th-00000000cf02', rain: 'th-00000000cf03', mulch: 'th-00000000cf04' }
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const REPLY_AT = at(20)
/** The summary was filed a moment after the row, as a real turn ends. */
const FILED_AT = new Date(Date.parse(REPLY_AT) + 1_300).toISOString()
const NEWER_AT = new Date(Date.parse(REPLY_AT) + 20_000).toISOString()
const ASK = `CF_ASK how is the garden? ${STAMP}`
const HERB = 'CF_HERB The herb spiral is built: thyme at the top, mint in a pot at the foot so it cannot spread.'
const SEED = 'CF_SEED The seed tray sprouted: twelve of sixteen cells show leaves.'
const RAIN = 'CF_RAIN The rain barrel is half full after the night.'
const RAIN_NEWER = 'CF_RAIN2 The rain barrel overflowed; I fitted a diverter.'
const MULCH = 'CF_MULCH The mulch is spread on the north beds.'
const END = (id: string, latest: string) => `<walnut-card thread="${id}" state="answered" latest="${latest}"/>`
const PARTS: Array<[string, string]> = [[T.herb, HERB], [T.seed, SEED], [T.rain, RAIN], [T.mulch, MULCH]]
const WRITTEN = PARTS.map(([id, words]) => [cardOpenLine(id), words, END(id, 'Garden news')].join('\n')).join('\n\n')
const ROWS = [
  { role: 'user', text: ASK, timestamp: at(21), msgId: 'cf-u1' },
  { role: 'assistant', text: PARTS.map(([, w]) => w).join('\n\n'), hidden: PARTS.map(([id]) => `${cardOpenLine(id)}\n${END(id, 'Garden news')}`).join('\n'), timestamp: REPLY_AT, msgId: 'cf-1' },
]

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, { threads_layers: true, threads_ack_stays: true })
  // His one message on a thread, answered and read long before this reply.
  const old = (id: string) => [{ id, at: at(60), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(58), answer: { at: at(59), text: 'Started.', part: true, sid: MOCK_SESSION_ID } }]
  const base = (id: string, title: string) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: FILED_AT, by: 'agent' })
  const threads = [
    { ...base(T.herb, 'Herb spiral'), messages: old('tm-00000000cf11'), reply: HERB, replyAt: FILED_AT },
    { ...base(T.seed, 'Seed tray'), messages: [{ id: 'tm-00000000cf21', at: at(21), text: ASK, via: 'chat', sid: MOCK_SESSION_ID, readAt: at(10), answer: { at: REPLY_AT, text: SEED, part: true, sid: MOCK_SESSION_ID } }] },
    { ...base(T.rain, 'Rain barrel'), messages: old('tm-00000000cf31'), reply: RAIN_NEWER, replyAt: NEWER_AT, replyEarlier: RAIN, replyKey: replyKeyOf(RAIN_NEWER) },
    { ...base(T.mulch, 'Mulch'), updatedAt: at(40), messages: old('tm-00000000cf41'), reply: 'CF_MULCH0 The mulch was ordered.', replyAt: at(40) },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
})

async function openChat(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = ROWS.map((r) => ({ ...r, ...(r.msgId === 'cf-1' ? { rawText: WRITTEN } : {}) }))
    await route.fulfill({ json: { messages, cursor: ROWS.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('CF_ASK', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  // Cards are a Threads mode of the + menu, plain until picked.
  await pickCards(page, panel)
  return { hist, errors, panel }
}

const cardOf = (hist: Locator, id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)
const reply = (hist: Locator) => hist.locator('.session-msg', { hasText: 'CF_MULCH' })

async function shot(page: Page, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const box = await target.boundingBox()
  if (box) await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: Math.min(1280, box.width + 16), height: box.height + 16 } })
}

/** The store reads the herb summary as read: the entry it is read, or the card closed by his press. */
async function summaryRead(request: APIRequestContext): Promise<boolean> {
  const res = await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json() as { threads?: Array<{ id: string; closed?: unknown; entriesRead?: Record<string, unknown> }> }
  const t = res.threads?.find((x) => x.id === T.herb)
  return !!t && (!!t.closed || !!t.entriesRead?.description)
}

/** Each card's foot boxes lie inside the card, and no two of them overlap. */
async function footsFit(hist: Locator): Promise<string[]> {
  return hist.locator('[data-testid="chat-thread-card"]').evaluateAll((cards) => cards.flatMap((card) => {
    const c = card.getBoundingClientRect()
    const parts = Array.from(card.querySelectorAll('.chat-thread-card-foot, .chat-thread-card-foot button, .chat-thread-card-foot [role="status"]'))
      .map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0)
    const out: string[] = []
    for (const r of parts) if (r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.bottom > c.bottom + 0.5) out.push(`${(card as HTMLElement).dataset.threadId}: foot outside its card`)
    // What he sees: a greyed card's key keeps its room hidden under the stay's label (thread-ack-stay.css).
    const seen = (el: Element) => el.ownerDocument.defaultView!.getComputedStyle(el).visibility === 'visible'
    const leaves = Array.from(card.querySelectorAll('.chat-thread-card-foot button, .chat-thread-card-foot [role="status"]')).filter(seen).map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0)
    for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) {
      const a = leaves[i]!, b = leaves[j]!
      if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) out.push(`${(card as HTMLElement).dataset.threadId}: foot parts overlap`)
    }
    return out
  }))
}

test('four cards say where each stands; a press on the summary\'s card holds through a reload and reads its box in the Threads list', async ({ page, request }) => {
  await pinPageFlags(page, FLAGS, ['top_thread'])
  const { hist, errors } = await openChat(page)
  const herb = cardOf(hist, T.herb), seed = cardOf(hist, T.seed), rain = cardOf(hist, T.rain), mulch = cardOf(hist, T.mulch)
  await expect(herb.getByTestId('chat-thread-card-ack')).toBeVisible({ timeout: 30_000 })
  await expect(herb).toHaveAttribute('data-foot', 'ack')
  // Read already: greyed with the stay's label, nothing to press.
  await expect(seed).toHaveAttribute('data-ack-stay-box', '')
  await expect(seed.getByTestId('thread-ack-stay-label')).toContainText(READ_WORD)
  // Replaced by newer words he never read: never greyed, never "Read".
  await expect(rain).toHaveAttribute('data-foot', 'replaced')
  await expect(rain).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(rain.locator('.chat-thread-card-foot')).toHaveCount(0)
  // No box holds the words, nothing newer: no foot either.
  await expect(mulch).toHaveAttribute('data-foot', 'missing')
  await expect(mulch.locator('.chat-thread-card-foot')).toHaveCount(0)
  const row = reply(hist)
  await shot(page, row, 'four-cards-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot(page, row, 'four-cards-dark')
  await page.emulateMedia({ colorScheme: 'light' })

  // His press greys it; after a reload it is still greyed with its label, from the store's own record.
  await herb.getByTestId('chat-thread-card-ack').click()
  await expect(herb).toHaveAttribute('data-ack-stay-box', '')
  await expect(herb).toHaveAttribute('data-foot', 'read', { timeout: 15_000 })
  await page.reload()
  await expect(hist).toContainText('CF_HERB', { timeout: 60_000 })
  await expect(herb).toHaveAttribute('data-foot', 'read', { timeout: 30_000 })
  await expect(herb).toHaveAttribute('data-ack-stay-box', '')
  await expect(herb.getByTestId('thread-ack-stay-label')).toContainText('Acknowledged')
  // The Threads list's box is read, by the store the list draws: his press may close the card, so it
  // leaves the open list; the store's own read of the box (entriesRead.description, or closed) is the proof.
  await expect.poll(() => summaryRead(request), { timeout: 15_000 }).toBe(true)
  expect(errors).toEqual([])
})

test('at a 337 px column every foot fits its card and nothing overlaps', async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread'])
  const { hist, panel, errors } = await openChat(page)
  // The cards have their standing (the first test's press greyed the herb card, so wait on the mulch card's).
  await expect(cardOf(hist, T.mulch)).toHaveAttribute('data-foot', 'missing', { timeout: 30_000 })
  // The narrowest column the chat is drawn in.
  // Its width only: the panel keeps its height, so the reply stays in view for the still.
  await panel.evaluate((el) => { const s = (el as HTMLElement).style; s.width = '337px'; s.minWidth = '337px'; s.maxWidth = '337px' })
  await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(337)
  expect(await footsFit(hist)).toEqual([])
  await reply(hist).scrollIntoViewIfNeeded()
  await shot(page, reply(hist), 'four-cards-narrow')
  expect(errors).toEqual([])
})
