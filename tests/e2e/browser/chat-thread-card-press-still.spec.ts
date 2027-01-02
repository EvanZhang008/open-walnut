/**
 * A press on a chat card's Acknowledge greys the card and moves nothing else on the page, so the reader
 * keeps their place (2026-12-23): the card keeps its height and every line
 * its place, the message below stays where it is, and nothing folds while the page is open. Every kind of card: with words of its own in the head, with none, with a description, one whose
 * press closes its thread. Real writes on a lead's threads; the chat's rows are mocked. Invented garden data.
 */
import fs from 'node:fs'
import { LIGHT_RUN } from './card-look-run'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForStream, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { expectCardLines } from './card-lines'
import { pinPageFlags } from './page-flags'
import { pickCards } from './chat-cards-mode-helpers'
import { holdsStill } from './holds-still-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Press still ${STAMP}`
const SHOTS = process.env.CHAT_CARD_STILL_SHOTS ?? 'test-results/chat-card-press-still-shots'
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const FLAGS = ['threads_chat_cards', 'threads_conversation_status', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_one_card', 'threads_modes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays', 'threads_ack_every_card', 'threads_holding_ack', 'threads_box_input', 'threads_keys_below', 'threads_line_words_current', 'ack_means_known']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()

/** One open reply each; `latest`, `description`: what the head and the row under it show. */
const KINDS = {
  bare: { id: 'th-00000000fc01', words: 'PS_BARE The fence is painted and both gates close.', extra: {} },
  latest: { id: 'th-00000000fc02', words: 'PS_LATEST The hedge is cut on both sides, and the clippings are in the compost.', extra: { latest: 'The hedge is cut' } },
  same: { id: 'th-00000000fc03', words: 'PS_SAME The pond is clean.', extra: { latest: 'PS_SAME The pond is clean.' } },
  described: { id: 'th-00000000fc04', words: 'PS_DESC The shed roof holds water no more.', extra: { latest: 'The roof is tight', description: 'The shed roof leaked over the workbench, so the felt had to be laid again before the frost.' } },
  /** He acknowledged this one long ago, which closed it: no press here, only the last test. */
  before: { id: 'th-00000000fc05', words: 'PS_BEFORE The gate has a new latch.', extra: { latest: 'The gate shuts' } },
} as const
type Kind = keyof typeof KINDS
const end = (k: Kind) => `<walnut-card thread="${KINDS[k].id}" state="answered" latest="${(KINDS[k].extra as { latest?: string }).latest ?? 'A word'}"/>`
const ROWS = (Object.keys(KINDS) as Kind[]).flatMap((k, i) => [
  { role: 'user', text: `PS_ASK_${k} ${STAMP}`, timestamp: at(40 - i * 4), msgId: `ps-u-${k}` },
  { role: 'assistant', text: KINDS[k].words, hidden: `${cardOpenLine(KINDS[k].id)}\n${end(k)}`, timestamp: at(39 - i * 4), msgId: `ps-${k}` },
])
const WRITTEN: Record<string, string> = Object.fromEntries((Object.keys(KINDS) as Kind[]).map((k) => [`ps-${k}`, [cardOpenLine(KINDS[k].id), KINDS[k].words, end(k)].join('\n')]))

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, { threads_layers: true, threads_ack_stays: true })
  const threads = (Object.keys(KINDS) as Kind[]).map((k, i) => ({
    id: KINDS[k].id, title: `The garden, the ${k} part, before the frost ${STAMP}`, titled: true, state: 'answered', createdAt: at(41 - i * 4), updatedAt: at(39 - i * 4), by: 'agent', ...KINDS[k].extra, ...(k === 'before' ? { closed: { how: 'acked', at: at(20), by: 'human' }, updatedAt: at(20) } : {}),
    messages: [{ id: `tm-${KINDS[k].id.slice(3)}`, at: at(40 - i * 4), text: `PS_ASK_${k} ${STAMP}`, via: 'chat', sid: MOCK_SESSION_ID, answer: { at: at(39 - i * 4), text: KINDS[k].words, part: true, sid: MOCK_SESSION_ID } }],
  }))
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  writeLeadThreads(walnutHome, lead.task, threads)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
})

test.beforeEach(async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread'])
})

/** `rows`, `written`: this test's own copies, so a streamed reply can join them when it finished. */
async function openChat(page: Page, rows: unknown[] = ROWS, written: Record<string, string> = WRITTEN) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, rows, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = (rows as Array<{ msgId?: string }>).map((r) => ({ ...r, ...(r.msgId && written[r.msgId] ? { rawText: written[r.msgId] } : {}) }))
    await route.fulfill({ json: { messages, cursor: rows.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('PS_ASK_bare', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  return { hist, errors }
}

const cardsOf = (hist: Locator, id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)

/** Every line of the card, by its words, and where it stands from the card's top; the card's height; the next row's top. */
const lines = (card: Locator) => card.evaluate((el) => {
  const top = el.getBoundingClientRect().top
  const out: string[] = []
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const text = (n.textContent ?? '').trim()
    const r = document.createRange(); r.selectNodeContents(n)
    const box = r.getBoundingClientRect()
    if (!text || text === '\u00a0' || !box.width || getComputedStyle(n.parentElement!).visibility === 'hidden' || n.parentElement!.closest('.chat-thread-card-foot, .chat-lighter-foot, .org-thread-state')) continue
    out.push(`${Math.round(box.top - top)} ${text}`)
  }
  return { height: Math.round(el.getBoundingClientRect().height), lines: out }
})

/** The room each part of the head takes on one line, and the head's height at every width a card has in a narrow or a wide column: where its title wraps. */
const headHeights = (card: Locator) => card.evaluate((el: HTMLElement) => {
  const head = el.querySelector<HTMLElement>('[data-testid="chat-thread-card-head"]')!, out: Record<string, number> = {}
  head.style.width = '900px'
  for (const c of head.children) out[(c as HTMLElement).className] = c.getBoundingClientRect().width
  for (let w = 220; w <= 640; w += 10) { head.style.width = `${w}px`; out[w] = Math.round(head.getBoundingClientRect().height) }
  head.style.width = ''
  return out
})

for (const kind of (Object.keys(KINDS) as Kind[]).filter((k) => k !== 'before')) {
  test(`Acknowledge on the "${kind}" card moves nothing`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const { hist, errors } = await openChat(page)
    const card = cardsOf(hist, KINDS[kind].id)
    const ack = card.getByTestId('chat-thread-card-ack')
    await expect(ack).toBeVisible({ timeout: 30_000 })
    // His own wheel, so the chat stops following its end, till the card is in the middle.
    await hist.hover()
    for (let k = 0; k < 20; k++) {
      const off = await card.evaluate((e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2 - innerHeight / 2 })
      if (Math.abs(off) < 220) break
      await page.mouse.wheel(0, Math.sign(off) * Math.min(400, Math.abs(off)))
      await page.waitForTimeout(120)
    }
    await card.screenshot({ path: `${SHOTS}/${kind}-before.png` })
    // Its rows are today's: what stands where on the lighter card, thread-light-chat.spec.ts says.
    const ownRows = async () => { if (!LIGHT_RUN) await expectCardLines(card, card.locator('xpath=..'), { least: 2, blank: null }) }
    await ownRows()
    const heads = await headHeights(card)
    const was = await lines(card), at0 = (await card.boundingBox())!.y
    await ack.click()
    await expect(card).toHaveAttribute('data-ack-stay-box', '')
    await expect(LIGHT_RUN ? card.getByRole('button', { name: 'Undo', exact: true }) : card.getByTestId('thread-ack-stay-undo')).toBeVisible({ timeout: 15_000 })
    // While the store's answer and its reads settle, nothing moves.
    await holdsStill(page, async () => {
      expect(await lines(card)).toEqual(was)
      expect(Math.abs((await card.boundingBox())!.y - at0)).toBeLessThanOrEqual(1)
    }, 1_500)
    const now = await lines(card)
    await card.screenshot({ path: `${SHOTS}/${kind}-after.png` })
    expect(await headHeights(card), 'the title wraps where it did, whatever word the state has now').toEqual(heads)
    // The thread's line stands right under its title, above the row that adds a description.
    if (kind === 'latest' && !LIGHT_RUN) expect(now.lines.findIndex((l) => l.endsWith('The hedge is cut'))).toBeLessThan(now.lines.findIndex((l) => l.endsWith('Add description')))
    // Greyed, at a desk's and a phone's width: still as wide as its message (on a phone a message keeps room at its right for its own menu), its rows on one line.
    for (const width of [1568, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await ownRows()
    }
    expect(errors).toEqual([])
  })
}

test('the same words come again on the open page: the card he acknowledged before stays whole, in its place', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  // Acknowledged long ago, on this very card: only a page opened after the second reply folds it.
  await page.route('**/card-seen', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch(), body = await res.json() as { marks?: unknown[] }
    await route.fulfill({ response: res, json: { ...body, marks: [...(body.marks ?? []), { thread: KINDS.before.id, row: 'ps-before', how: 'acknowledged', at: at(20), by: 'human' }] } })
  })
  const { hist, errors } = await openChat(page)
  const cards = cardsOf(hist, KINDS.before.id)
  await expect(cards).toHaveCount(1, { timeout: 30_000 })
  await expect(cards.first()).toHaveAttribute('data-ack-stay-box', '')
  const height = (await lines(cards.first())).height
  await waitForStream(page)
  await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: `${WRITTEN['ps-before']}\n`, msgId: 'ps-again' })
  await expect(cards).toHaveCount(2, { timeout: 30_000 })
  await expect(cards.nth(1)).toHaveAttribute('data-closed', 'true')
  await holdsStill(page, async () => {
    expect(await cards.first().getAttribute('data-folded')).toBeFalsy()
    expect((await lines(cards.first())).height).toBe(height)
  })
  expect(errors).toEqual([])
})
