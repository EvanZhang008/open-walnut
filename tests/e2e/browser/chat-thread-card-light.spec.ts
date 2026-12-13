/**
 * A finished part that only says the work goes on is a light card: one compact row in the card's frame
 * (experiment threads_chat_cards; web/src/components/sessions/chat-thread-card-light.tsx, which part:
 * chat-thread-card-model.ts lightPartOf). One reply holds four parts:
 *
 *  - Compost heap (a): a bare working part, the thread's summary, so the store holds an Acknowledge for
 *    its box: still light, no Acknowledge, and nothing is sent.
 *  - Seed order (b): a bare waiting part, a newer summary filed since: light, with "Latest reply".
 *  - Hedge (c): a working part with two paragraphs of real words: a full card with its foot.
 *  - Tomato bed (d): an answered part: a full card with its Acknowledge.
 *
 * The light rows are one row high at 1440, their Reply opens the field under the row without moving the
 * card, and at a 420 px column nothing of a light card leaves its frame and its words wrap whole. Stills
 * of the four cards at both widths go to playwright-report/chat-card-light-shots/.
 *
 * The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose threads file is
 * written before its first read, so the threads are the server's.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { markTopAtPress, movedSincePress, pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { cssColorToRgba } from './css-color'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { LATEST_WORDS } from '../../../web/src/components/sessions/chat-thread-card-model'
import { REPLY_WORDS } from '../../../web/src/components/sessions/chat-card-reply-model'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card light ${STAMP}`
const SHOTS = process.env.CHAT_CARD_LIGHT_SHOTS ?? 'playwright-report/chat-card-light-shots'
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const T = { compost: 'th-00000000c101', seed: 'th-00000000c102', hedge: 'th-00000000c103', tomato: 'th-00000000c104' }
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const REPLY_AT = at(20)
const FILED_AT = new Date(Date.parse(REPLY_AT) + 1_300).toISOString()
const ASK = `CL_ASK how is the garden? ${STAMP}`
const COMPOST = 'CL_COMPOST Still turning the heap.'
const SEED = 'CL_SEED Waiting for the seed catalogue to arrive.'
const SEED_NEWER = 'CL_SEED2 The catalogue came; the order is placed.'
const HEDGE = 'CL_HEDGE The hedge along the lane is half cut: the hawthorn side is done and tied back from the path.\n\nThe beech side waits for a dry day, since wet leaves clog the trimmer; I will finish it after the rain.'
const TOMATO = 'CL_TOMATO The tomatoes go in the south bed, two feet apart.'
const PARTS: Array<[string, string, string]> = [[T.compost, COMPOST, 'working'], [T.seed, SEED, 'waiting'], [T.hedge, HEDGE, 'working'], [T.tomato, TOMATO, 'answered']]
const END = (id: string, state: string) => `<walnut-card thread="${id}" state="${state}" latest="Garden news"/>`
const WRITTEN = PARTS.map(([id, words, state]) => [cardOpenLine(id), words, END(id, state)].join('\n')).join('\n\n')
const ROWS = [
  { role: 'user', text: ASK, timestamp: at(21), msgId: 'cl-u1' },
  { role: 'assistant', text: PARTS.map(([, w]) => w).join('\n\n'), hidden: PARTS.map(([id, , state]) => `${cardOpenLine(id)}\n${END(id, state)}`).join('\n'), timestamp: REPLY_AT, msgId: 'cl-1' },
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
  const old = (id: string) => [{ id, at: at(60), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(58), answer: { at: at(59), text: 'Started.', part: true, sid: MOCK_SESSION_ID } }]
  const base = (id: string, title: string, state: string) => ({ id, title: `${title} ${STAMP}`, titled: true, state, createdAt: at(60), updatedAt: FILED_AT, by: 'agent' })
  const threads = [
    { ...base(T.compost, 'Compost heap', 'working'), messages: old('tm-00000000c111'), reply: COMPOST, replyAt: FILED_AT },
    { ...base(T.seed, 'Seed order', 'waiting'), updatedAt: at(5), messages: old('tm-00000000c121'), reply: SEED_NEWER, replyAt: at(5) },
    { ...base(T.hedge, 'Hedge', 'working'), messages: old('tm-00000000c131'), reply: HEDGE, replyAt: FILED_AT },
    { ...base(T.tomato, 'Tomato bed', 'answered'), messages: old('tm-00000000c141'), reply: TOMATO, replyAt: FILED_AT },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
})

test.beforeEach(async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread'])
})

async function openChat(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // Every write to the threads (a read, an Acknowledge) the page sends.
  const writes: string[] = []
  page.on('request', (r) => { if (r.url().includes(`/api/v1/tasks/${lead.task}/threads`) && r.method() !== 'GET') writes.push(`${r.method()} ${r.url()}`) })
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = ROWS.map((r) => ({ ...r, ...(r.msgId === 'cl-1' ? { rawText: WRITTEN } : {}) }))
    await route.fulfill({ json: { messages, cursor: ROWS.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('CL_ASK', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  return { hist, errors, panel, writes }
}

const cardOf = (hist: Locator, id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)
const reply = (hist: Locator) => hist.locator('.session-msg', { hasText: 'CL_TOMATO' })
const rowOf = (card: Locator) => card.getByTestId('chat-thread-card-light-row')

async function shot(page: Page, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const box = await target.boundingBox()
  if (box) await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: Math.min(1280, box.width + 16), height: box.height + 16 } })
}

/** The four cards have their standing: the light ones light, the full ones with their foot. */
async function cardsDrawn(hist: Locator): Promise<void> {
  for (const id of [T.compost, T.seed]) await expect(cardOf(hist, id)).toHaveAttribute('data-light', 'true', { timeout: 30_000 })
  for (const id of [T.hedge, T.tomato]) {
    await expect(cardOf(hist, id)).toHaveAttribute('data-foot', /.+/, { timeout: 30_000 })
    await expect(cardOf(hist, id)).not.toHaveAttribute('data-light', 'true')
  }
}

/** What of each light card leaves its frame, and any light card whose words are cut (an ellipsis, a clip). */
async function lightFits(hist: Locator): Promise<string[]> {
  return hist.locator('[data-testid="chat-thread-card"][data-light="true"]').evaluateAll((cards) => cards.flatMap((card) => {
    const c = card.getBoundingClientRect()
    const id = (card as HTMLElement).dataset.threadId
    const out: string[] = []
    for (const el of Array.from(card.querySelectorAll('*'))) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      if (r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5) out.push(`${id}: ${el.className || el.tagName} outside its card`)
    }
    const words = card.querySelector<HTMLElement>('[data-testid="chat-thread-card-words"]')
    if (words) {
      const s = getComputedStyle(words)
      if (s.textOverflow === 'ellipsis' || s.whiteSpace === 'nowrap' || words.scrollWidth > words.clientWidth + 1) out.push(`${id}: words cut`)
    }
    return out
  }))
}

test('bare working and waiting parts are one light row with no Acknowledge; a long working part and an answered one stay full cards', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { hist, errors, writes } = await openChat(page)
  await cardsDrawn(hist)
  const compost = cardOf(hist, T.compost), seed = cardOf(hist, T.seed), hedge = cardOf(hist, T.hedge), tomato = cardOf(hist, T.tomato)
  for (const card of [compost, seed]) {
    await expect(rowOf(card)).toHaveCount(1)
    await expect(card.getByTestId('chat-thread-card-head')).toHaveCount(0)
    await expect(rowOf(card).getByTestId('org-thread-state')).toBeVisible()
    await expect(rowOf(card).getByTestId('chat-thread-card-title')).toBeVisible()
    await expect(card.getByTestId('chat-thread-card-ack')).toHaveCount(0)
    await expect(card.getByTestId('thread-ack-stay-label')).toHaveCount(0)
    await expect(card).not.toHaveAttribute('data-ack-stay-box', '')
    await expect(card.locator('.chat-thread-card-foot')).toHaveCount(0)
    await expect(rowOf(card).getByTestId('chat-thread-card-reply')).toHaveText(REPLY_WORDS)
    // One row high: under 1.6 times the title's line height.
    const { row, line } = await card.evaluate((el) => {
      const title = el.querySelector<HTMLElement>('.chat-thread-card-title')!
      return { row: el.querySelector<HTMLElement>('[data-testid="chat-thread-card-light-row"]')!.getBoundingClientRect().height, line: Number.parseFloat(getComputedStyle(title).lineHeight) }
    })
    console.log(`CHAT-CARD-LIGHT ${await card.getAttribute('data-thread-id')}: row ${row} px, title line ${line} px`)
    expect(row).toBeLessThan(1.6 * line)
    // The title is a quiet link: the muted colour of the words beside it, at normal weight.
    const looks = await card.evaluate((el) => {
      const t = getComputedStyle(el.querySelector<HTMLElement>('[data-testid="chat-thread-card-title"]')!)
      const w = getComputedStyle(el.querySelector<HTMLElement>('[data-testid="chat-thread-card-words"]')!)
      return { title: t.color, words: w.color, weight: t.fontWeight }
    })
    expect(cssColorToRgba(looks.title)).toEqual(cssColorToRgba(looks.words))
    expect(Number(looks.weight)).toBeLessThan(600)
  }
  await expect(compost.getByTestId('chat-thread-card-words')).toHaveText(COMPOST)
  await expect(seed.getByTestId('chat-thread-card-words')).toHaveText(SEED)
  // The store holds an Acknowledge for the compost summary: the light card offers none.
  await expect(compost).toHaveAttribute('data-foot', 'ack')
  // Newer words of the seed thread: Latest reply at the row's end; none on the compost row.
  await expect(seed).toHaveAttribute('data-foot', 'updated')
  await expect(rowOf(seed).getByTestId('chat-thread-card-line-link')).toHaveText(LATEST_WORDS)
  await expect(rowOf(compost).getByTestId('chat-thread-card-line-link')).toHaveCount(0)
  // The full cards: their head, their words drawn by the chat's renderer, their foot.
  await expect(hedge.getByTestId('chat-thread-card-head')).toBeVisible()
  await expect(hedge.getByTestId('chat-thread-card-words').locator('p')).toHaveCount(2)
  await expect(hedge.locator('.chat-thread-card-foot')).toBeVisible()
  await expect(tomato.getByTestId('chat-thread-card-ack')).toBeVisible()
  await shot(page, reply(hist), 'four-cards-1440')

  // His Reply on a light card: the field opens under the row, inside the card; the card's top stays.
  await markTopAtPress(compost)
  await rowOf(compost).getByTestId('chat-thread-card-reply').click()
  const row = compost.getByTestId('chat-thread-card-reply-row')
  await expect(row).toBeVisible()
  await expect(row.getByTestId('org-thread-box-follow-input')).toBeFocused()
  expect(await movedSincePress(compost)).toBeLessThanOrEqual(1)
  const [lightBox, rowBox, cardBox] = await Promise.all([rowOf(compost).boundingBox(), row.boundingBox(), compost.boundingBox()])
  expect(rowBox!.y).toBeGreaterThanOrEqual(lightBox!.y + lightBox!.height - 0.5)
  expect(rowBox!.y + rowBox!.height).toBeLessThanOrEqual(cardBox!.y + cardBox!.height + 0.5)
  await shot(page, compost, 'light-reply-open-1440')
  // Nothing was read or acknowledged by drawing the cards or opening the Reply.
  expect(writes).toEqual([])
  expect(errors).toEqual([])
})

test('at a 420 px column nothing of a light card leaves its frame and its words wrap whole', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { hist, panel, errors } = await openChat(page)
  await cardsDrawn(hist)
  await panel.evaluate((el) => { const s = (el as HTMLElement).style; s.width = '420px'; s.minWidth = '420px'; s.maxWidth = '420px' })
  await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(420)
  expect(await lightFits(hist)).toEqual([])
  // The words are whole: every word of the part is on the page.
  await expect(cardOf(hist, T.seed).getByTestId('chat-thread-card-words')).toHaveText(SEED)
  await reply(hist).scrollIntoViewIfNeeded()
  await shot(page, reply(hist), 'four-cards-420')
  expect(errors).toEqual([])
})
