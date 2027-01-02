/**
 * A finished part that only says the work goes on is a light card: one compact row in the card's frame
 * (experiment threads_chat_cards; web/src/components/sessions/chat-thread-card-light.tsx, which part:
 * chat-thread-card-model.ts lightPartOf). One reply holds six parts:
 *
 *  - Compost heap (a): a bare working part whose line says needs="nothing", so the store keeps it as read:
 *    light, no Acknowledge, and nothing is sent.
 *  - Seed order (b): a bare waiting part, a newer summary filed since: light, with "Latest reply".
 *  - Hedge (c): a working part with two paragraphs of real words: a full card with its foot.
 *  - Tomato bed (d): an answered part: a full card with its Acknowledge.
 *  - Mulch (e): another such part, on a thread still at work: light, with no greyed label and no Acknowledge.
 *  Every light card is greyed (it asks nothing of him: a card's colour says only whether he has looked
 *  at it, 2026-12-14, chat-thread-card-grey.ts), with no label: its status word says the work goes on.
 *  - Leaf pile (f): a bare working part of about 115 characters, just under the bare-hold length: light,
 *    its words wrapping whole inside the frame.
 *
 * The short light rows are one row high at 1440, their Reply opens the field under the row without
 * moving the card, and at 1440 and at a 420 px column nothing of a light card leaves its frame and no
 * words are cut. A streamed reply turns its first part light at that part's own end line, while the
 * rest still streams, without moving the card's top; when the reply finished its Reply key comes in
 * the seat the row kept, so the card's height stays. Stills of the cards at both widths go to
 * playwright-report/chat-card-light-shots/.
 *
 * The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose threads file is
 * written before its first read, so the threads are the server's.
 */
import fs from 'node:fs'
import { LIGHT_RUN } from './card-look-run'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForStream, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { markTopAtPress, movedSincePress, pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { cssColorToRgba } from './css-color'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { LATEST_WORDS } from '../../../web/src/components/sessions/chat-thread-card-model'
import { REPLY_WORDS } from '../../../web/src/components/sessions/chat-card-reply-model'
import { groupLabel } from '../../../src/core/org/thread-groups'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card light ${STAMP}`
const SHOTS = process.env.CHAT_CARD_LIGHT_SHOTS ?? 'playwright-report/chat-card-light-shots'
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const T = { compost: 'th-00000000c101', seed: 'th-00000000c102', hedge: 'th-00000000c103', tomato: 'th-00000000c104', mulch: 'th-00000000c105', leaf: 'th-00000000c106', shed: 'th-00000000c107' }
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
const MULCH = 'CL_MULCH Still spreading the bark mulch.'
const LEAF = 'CL_LEAF Still turning the long leaf pile by the north fence, one fork at a time, before the autumn rains come in.'
const PARTS: Array<[string, string, string]> = [[T.compost, COMPOST, 'working'], [T.seed, SEED, 'waiting'], [T.hedge, HEDGE, 'working'], [T.tomato, TOMATO, 'answered'], [T.mulch, MULCH, 'working'], [T.leaf, LEAF, 'working']]
/** The short light cards: one row high at 1440. */
const SHORT_LIGHT = [T.compost, T.seed, T.mulch]
const LIGHT = [...SHORT_LIGHT, T.leaf]
/** The bare parts' lines say that they ask nothing of him; the hedge's holds news. */
const END = (id: string, state: string) => `<walnut-card thread="${id}" state="${state}"${LIGHT.includes(id) || id === T.shed ? ' needs="nothing"' : ''} latest="Garden news"/>`
const WRITTEN = PARTS.map(([id, words, state]) => [cardOpenLine(id), words, END(id, state)].join('\n')).join('\n\n')
const ROWS = [
  { role: 'user', text: ASK, timestamp: at(21), msgId: 'cl-u1' },
  { role: 'assistant', text: PARTS.map(([, w]) => w).join('\n\n'), hidden: PARTS.map(([id, , state]) => `${cardOpenLine(id)}\n${END(id, state)}`).join('\n'), timestamp: REPLY_AT, msgId: 'cl-1', wrote: PARTS.map(([id]) => ({ id, turnAt: FILED_AT })) },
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
    // Answered before (its stored state now): its light card still says its own part's state, working.
    { ...base(T.compost, 'Compost heap', 'answered'), messages: old('tm-00000000c111'), reply: COMPOST, replyAt: FILED_AT, entriesRead: { description: FILED_AT } },
    { ...base(T.seed, 'Seed order', 'waiting'), updatedAt: at(5), messages: old('tm-00000000c121'), reply: SEED_NEWER, replyAt: at(5) },
    { ...base(T.hedge, 'Hedge', 'working'), messages: old('tm-00000000c131'), reply: HEDGE, replyAt: FILED_AT },
    { ...base(T.tomato, 'Tomato bed', 'answered'), messages: old('tm-00000000c141'), reply: TOMATO, replyAt: FILED_AT },
    // His read of the summary box, as the store records it.
    { ...base(T.mulch, 'Mulch', 'working'), messages: old('tm-00000000c151'), reply: MULCH, replyAt: FILED_AT, entriesRead: { description: FILED_AT } },
    { ...base(T.leaf, 'Leaf pile', 'working'), messages: old('tm-00000000c161'), reply: LEAF, replyAt: FILED_AT, entriesRead: { description: FILED_AT } },
    // The streamed reply's first part.
    { ...base(T.shed, 'Potting shed', 'working'), messages: old('tm-00000000c171') },
  ]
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
async function openChat(page: Page, rows: unknown[] = ROWS, written: Record<string, string> = { 'cl-1': WRITTEN }) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // Every write to the threads (a read, an Acknowledge) the page sends.
  const writes: string[] = []
  page.on('request', (r) => { if (r.url().includes(`/api/v1/tasks/${lead.task}/threads`) && r.method() !== 'GET') writes.push(`${r.method()} ${r.url()}`) })
  await mockSession(page, rows, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = (rows as Array<{ msgId?: string }>).map((r) => ({ ...r, ...(r.msgId && written[r.msgId] ? { rawText: written[r.msgId] } : {}) }))
    await route.fulfill({ json: { messages, cursor: rows.length, delta: false } })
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

/** The six cards have their standing: the light ones light, the full ones with their foot. */
async function cardsDrawn(hist: Locator): Promise<void> {
  for (const id of LIGHT) {
    await expect(cardOf(hist, id)).toHaveAttribute('data-light', 'true', { timeout: 30_000 })
    await expect(cardOf(hist, id)).toHaveAttribute('data-foot', /.+/, { timeout: 30_000 })
  }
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
  const compost = cardOf(hist, T.compost), seed = cardOf(hist, T.seed), hedge = cardOf(hist, T.hedge), tomato = cardOf(hist, T.tomato), mulch = cardOf(hist, T.mulch)
  // A light card's badge is its own part's state (its end line), in the thread badge's word for it, whatever the thread's state is now.
  await expect(rowOf(compost).getByTestId('org-thread-state')).toHaveText(groupLabel('working'))
  await expect(rowOf(compost).getByTestId('org-thread-state')).toHaveAttribute('data-group', 'working')
  await expect(rowOf(seed).getByTestId('org-thread-state')).toHaveText(groupLabel('waiting'))
  for (const card of SHORT_LIGHT.map((id) => cardOf(hist, id))) {
    await expect(rowOf(card)).toHaveCount(1)
    await expect(card.getByTestId('chat-thread-card-head')).toHaveCount(0)
    await expect(rowOf(card).getByTestId('org-thread-state')).toBeVisible()
    await expect(rowOf(card).getByTestId('chat-thread-card-title')).toBeVisible()
    await expect(card.getByTestId('chat-thread-card-ack')).toHaveCount(0)
    await expect(card.getByTestId('thread-ack-stay-label')).toHaveCount(0)
    // Greyed: it asks nothing of him (chat-thread-card-grey.ts), its status word says the work goes on.
    await expect(card).toHaveAttribute('data-ack-stay-box', '')
    await expect(card.locator('.chat-thread-card-foot')).toHaveCount(0)
    await expect(rowOf(card).getByTestId('chat-thread-card-reply')).toHaveText(REPLY_WORDS)
    // One row high: under 1.6 times the title's line height, or as high as its own words, which wrap beside the open Reply field and are never cut.
    const { row, line, words } = await card.evaluate((el) => {
      const title = el.querySelector<HTMLElement>('.chat-thread-card-title')!
      return { row: el.querySelector<HTMLElement>('[data-testid="chat-thread-card-light-row"]')!.getBoundingClientRect().height, line: Number.parseFloat(getComputedStyle(title).lineHeight), words: el.querySelector<HTMLElement>('.chat-thread-card-light-words')?.getBoundingClientRect().height ?? 0 }
    })
    console.log(`CHAT-CARD-LIGHT ${await card.getAttribute('data-thread-id')}: row ${row} px, title line ${line} px, words ${words} px`)
    expect(row).toBeLessThan(Math.max(1.6 * line, words + 2))
    // The title is the quiet link (buttons.css .btn-link-quiet): the quiet key's grey, at normal weight.
    const looks = await card.evaluate((el) => {
      const t = getComputedStyle(el.querySelector<HTMLElement>('[data-testid="chat-thread-card-title"]')!)
      const probe = document.createElement('span')
      probe.style.color = 'var(--fg-secondary)'
      el.appendChild(probe)
      const quiet = getComputedStyle(probe).color
      probe.remove()
      return { title: t.color, quiet, weight: t.fontWeight }
    })
    expect(cssColorToRgba(looks.title)).toEqual(cssColorToRgba(looks.quiet))
    expect(Number(looks.weight)).toBeLessThan(600)
  }
  await expect(compost.getByTestId('chat-thread-card-words')).toHaveText(COMPOST)
  await expect(seed.getByTestId('chat-thread-card-words')).toHaveText(SEED)
  await expect(compost).toHaveAttribute('data-foot', 'read')
  // Newer words of the seed thread: Latest reply at the row's end; none on the compost row.
  await expect(seed).toHaveAttribute('data-foot', 'updated')
  await expect(rowOf(seed).getByTestId('chat-thread-card-line-link')).toHaveText(LATEST_WORDS)
  await expect(rowOf(compost).getByTestId('chat-thread-card-line-link')).toHaveCount(0)
  // The full cards: their head, their words drawn by the chat's renderer, their foot.
  await expect(hedge.getByTestId('chat-thread-card-head')).toBeVisible()
  await expect(hedge.getByTestId('chat-thread-card-words').locator('p')).toHaveCount(2)
  await expect(hedge.locator(LIGHT_RUN ? '.chat-lighter-foot' : '.chat-thread-card-foot')).toBeVisible()
  await expect(tomato.getByTestId('chat-thread-card-ack')).toBeVisible()
  // His read of the mulch box, as the store records it: greyed as every light card, no label, no Acknowledge.
  await expect(mulch).toHaveAttribute('data-foot', 'read')
  await expect(mulch.getByTestId('thread-ack-stay-label')).toHaveCount(0)
  await expect(mulch).toHaveAttribute('data-ack-stay-box', '')
  await expect(mulch.getByTestId('chat-thread-card-ack')).toHaveCount(0)
  // The long bare words: whole, inside the frame.
  await expect(cardOf(hist, T.leaf).getByTestId('chat-thread-card-words')).toHaveText(LEAF)
  expect(await lightFits(hist)).toEqual([])
  // The same side padding as a full card: the badge starts and the row's last key ends where the hedge card's do
  // (its Acknowledge stands after its Reply, as on a Threads card's message; a light card has its Reply alone).
  const edges = (card: Locator) => card.evaluate((el) => ({
    badge: el.querySelector('[data-testid="org-thread-state"]')!.getBoundingClientRect().left,
    key: Math.max(...['reply', 'ack'].map((k) => el.querySelector(`[data-testid="chat-thread-card-${k}"]`)?.getBoundingClientRect().right ?? 0)),
  }))
  // The lighter look's full card has no badge and its keys at the card's own edge.
  if (!LIGHT_RUN) {
    const [full, lightEdges] = await Promise.all([edges(hedge), edges(compost)])
    expect(Math.abs(lightEdges.badge - full.badge)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(lightEdges.key - full.key)).toBeLessThanOrEqual(0.5)
  }
  // Latest reply is the quiet link the title is, no darker, and 10 px or more before the Reply key.
  const latest = await seed.evaluate((el) => {
    const link = el.querySelector<HTMLElement>('[data-testid="chat-thread-card-line-link"]')!
    const key = el.querySelector<HTMLElement>('[data-testid="chat-thread-card-reply"]')!
    return { link: getComputedStyle(link).color, title: getComputedStyle(el.querySelector<HTMLElement>('[data-testid="chat-thread-card-title"]')!).color, gap: key.getBoundingClientRect().left - link.getBoundingClientRect().right }
  })
  expect(cssColorToRgba(latest.link)).toEqual(cssColorToRgba(latest.title))
  expect(latest.gap).toBeGreaterThanOrEqual(10)
  await shot(page, reply(hist), 'six-cards-1440')

  // His Reply on a light card: the field opens in the row, where the box stood; the card's top stays.
  await markTopAtPress(compost)
  await rowOf(compost).getByTestId('chat-thread-card-reply').click()
  const row = compost.getByTestId('chat-thread-card-reply-row')
  await expect(row).toBeVisible()
  await expect(row.getByTestId('org-thread-box-follow-input')).toBeFocused()
  expect(await movedSincePress(compost)).toBeLessThanOrEqual(1)
  const [lightBox, rowBox, cardBox] = await Promise.all([rowOf(compost).boundingBox(), row.boundingBox(), compost.boundingBox()])
  expect(rowBox!.y).toBeGreaterThanOrEqual(lightBox!.y - 0.5)
  expect(rowBox!.y + rowBox!.height).toBeLessThanOrEqual(cardBox!.y + cardBox!.height + 0.5)
  // The field has the width the line's words leave: room to write a sentence in, and as high as at rest.
  expect(rowBox!.width).toBeGreaterThanOrEqual(200)
  expect(Math.abs(rowBox!.height - 28)).toBeLessThanOrEqual(0.5)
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
  await expect(cardOf(hist, T.leaf).getByTestId('chat-thread-card-words')).toHaveText(LEAF)
  // Two lines in a narrow card: the badge, the title and the keys, then the words at full width; the
  // keys end at the same place on every light card.
  const lines = await hist.locator('[data-testid="chat-thread-card"][data-light="true"]').evaluateAll((cards) => cards.map((card) => {
    const r = (sel: string) => card.querySelector(sel)!.getBoundingClientRect()
    const title = r('[data-testid="chat-thread-card-title"]'), words = r('[data-testid="chat-thread-card-words"]'), key = r('[data-testid="chat-thread-card-reply"]')
    return { id: (card as HTMLElement).dataset.threadId, wordsBelow: words.top >= title.bottom - 0.5 && words.top >= key.bottom - 0.5, keyRight: Math.round(key.right) }
  }))
  expect(lines.length).toBe(LIGHT.length)
  for (const l of lines) expect(l.wordsBelow, `${l.id}: the words on their own line`).toBe(true)
  expect(new Set(lines.map((l) => l.keyRight)).size).toBe(1)
  await reply(hist).scrollIntoViewIfNeeded()
  await shot(page, reply(hist), 'six-cards-420')
  expect(errors).toEqual([])
})

test('streamed: a bare working part is light at its own end line while the reply still streams, and the finished reply adds its keys without moving it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const rows = [...ROWS]
  const written: Record<string, string> = { 'cl-1': WRITTEN }
  const { hist, errors } = await openChat(page, rows, written)
  await cardsDrawn(hist)
  await waitForStream(page)
  const delta = (d: string) => injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: d, msgId: 'cl-live' })
  const SHED = 'CL_SHED Still sorting the potting shed.'
  const SECOND = 'CL_SECOND The hedge is half cut: the hawthorn side is done, the beech side waits for a dry day.'
  await delta(`${cardOpenLine(T.shed)}\n${SHED}\n`)
  const live = hist.locator('.session-msg', { hasText: 'CL_SHED' })
  const shed = live.locator(`[data-testid="chat-thread-card"][data-thread-id="${T.shed}"]`)
  await expect(shed).toHaveAttribute('data-closed', 'false', { timeout: 30_000 })
  await expect(shed).not.toHaveAttribute('data-light', 'true')
  const box = async () => {
    const [r, c] = await Promise.all([live.boundingBox(), shed.boundingBox()])
    return { top: c!.y - r!.y, height: c!.height }
  }
  const before = await box()
  // Its end line, then the second part starts: the row still streams.
  await delta(`${END(T.shed, 'working')}\n\n${cardOpenLine(T.hedge)}\n${SECOND}\n`)
  await expect(shed).toHaveAttribute('data-light', 'true')
  await expect(live).toContainText('CL_SECOND')
  const streaming = await box()
  console.log(`CHAT-CARD-LIGHT streamed: top ${before.top} px before the end line, ${streaming.top} px after; height ${before.height} px full, ${streaming.height} px light`)
  expect(Math.abs(streaming.top - before.top)).toBeLessThanOrEqual(1)
  // No standing yet: no keys on the row.
  await expect(shed.getByTestId('chat-thread-card-reply')).toHaveCount(0)
  await expect(shed.getByTestId('chat-thread-card-ack')).toHaveCount(0)
  await expect(shed.getByTestId('chat-thread-card-words')).toHaveText(SHED)

  // The reply finished: the saved row takes it over, and the Reply key comes in the seat the row kept.
  await delta(`${END(T.hedge, 'working')}\n`)
  written['cl-live'] = [cardOpenLine(T.shed), SHED, END(T.shed, 'working'), '', cardOpenLine(T.hedge), SECOND, END(T.hedge, 'working')].join('\n')
  rows.push({ role: 'assistant', text: `${SHED}\n\n${SECOND}`, hidden: `${cardOpenLine(T.shed)}\n${END(T.shed, 'working')}\n${cardOpenLine(T.hedge)}\n${END(T.hedge, 'working')}`, timestamp: at(1), msgId: 'cl-live' })
  await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done', isError: false })
  await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 })
  await expect(hist.locator('[data-msg-index] .session-msg', { hasText: 'CL_SHED' })).toHaveCount(1, { timeout: 30_000 })
  const saved = hist.locator('.session-msg', { hasText: 'CL_SHED' }).locator(`[data-testid="chat-thread-card"][data-thread-id="${T.shed}"]`)
  await expect(saved).toHaveAttribute('data-light', 'true')
  await expect(saved.getByTestId('chat-thread-card-reply')).toHaveText(REPLY_WORDS, { timeout: 30_000 })
  await expect(saved.getByTestId('chat-thread-card-ack')).toHaveCount(0)
  const height = (await saved.boundingBox())!.height
  console.log(`CHAT-CARD-LIGHT streamed: height ${streaming.height} px while streaming, ${height} px finished`)
  expect(Math.abs(height - streaming.height)).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
})
