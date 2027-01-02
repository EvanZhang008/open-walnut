/**
 * A chat thread card he replied on greys out in place, whatever its kind; a card that only says the
 * work goes on is grey too, as it asks nothing of him: a card's colour says only whether he has looked
 * at it, never what the work is doing (experiment threads_chat_cards; 2026-12-14;
 * web/src/components/sessions/chat-thread-card-grey.ts). Read from the stored threads alone (his
 * replies are Follow ups filed on them before the page opens), so it holds after a reload with no
 * state of the tab. One reply holds a card of every kind, each with a reply of his under it, and three
 * cards with none:
 *
 *  - Herb spiral (ack), Seed tray (read), Rain barrel (updated, with no later card of it in this chat:
 *    a later card folds it to one row that asks nothing, chat-thread-card-older-fold.spec.ts), Pond
 *    (updated), Compost (kept), Mulch (kept: its thread stored no such reply), Leaf heap (light, working): each greyed whole with the
 *    Threads list's word ("Replied"), no Acknowledge in sight, its Reply still live; a quiet line keeps
 *    its words.
 *  - Thyme (ack, nothing of his): its Acknowledge at full strength, not greyed.
 *  - Shed (light, working) and Seed order (light, waiting): greyed with no label, no Acknowledge; the
 *    status word says working or waiting. No card is green anywhere.
 * With the experiment off the chat draws the reply as words, no card. Stills at 1280 and 390 px, light
 * and dark, go to test-results/chat-card-replied-shots/.
 *
 * The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose threads file is
 * written before its first read.
 */
import fs from 'node:fs'
import { LIGHT_RUN, saysThrough, throughSaid, wholeAgain } from './card-look-run'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { closeMenus, pickCards, pickMode } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { withCssColor } from './css-color'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view'
import { REPLY_WORDS } from '../../../web/src/components/sessions/chat-card-reply-model'
import { REPLIED_WORD } from '../../../web/src/components/org/stay-words'
import { groupLabel } from '../../../src/core/org/thread-groups'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card replied ${STAMP}`
const SHOTS = process.env.CHAT_CARD_REPLIED_SHOTS ?? 'test-results/chat-card-replied-shots'
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const T = {
  herb: 'th-00000000cd01', seed: 'th-00000000cd02', rain: 'th-00000000cd03', pond: 'th-00000000cd04', compost: 'th-00000000cd05',
  mulch: 'th-00000000cd06', leaf: 'th-00000000cd07', thyme: 'th-00000000cd08', shed: 'th-00000000cd09', order: 'th-00000000cd0a',
}
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const after = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString()
const REPLY_AT = at(20)
const FILED_AT = after(REPLY_AT, 1_300)
const NEWER_AT = after(REPLY_AT, 40_000)
/** His Reply under a card: after its words, before anything newer of the node (the rain barrel's newer update comes 40 s after the row). */
const HIS_AT = after(REPLY_AT, 15_000)
const ASK = `CD_ASK how is the garden? ${STAMP}`
const W = {
  herb: 'CD_HERB The herb spiral is built: thyme at the top, mint in a pot at the foot so it cannot spread.',
  seed: 'CD_SEED The seed tray sprouted: twelve of sixteen cells show leaves.',
  rain: 'CD_RAIN The rain barrel is half full after the night.',
  rainNewer: 'CD_RAIN2 The rain barrel overflowed; I fitted a diverter.',
  pond: 'CD_POND The pond pump hums again after a clean.',
  pondNewer: 'CD_POND2 The pond pump stopped; a leaf blocked the intake.',
  compost: 'CD_COMPOST The compost heap is turned and covered for the winter.',
  mulch: 'CD_MULCH The mulch is spread on the north beds.',
  leaf: 'CD_LEAF Still turning the leaf heap.',
  thyme: 'CD_THYME The thyme cuttings rooted in the cold frame; they can go out next week.',
  shed: 'CD_SHED Still sorting the potting shed.',
  order: 'CD_ORDER Waiting for the seed catalogue to arrive.',
}
/** Each card of the reply: its thread, its words, its end line's state. */
const PARTS: Array<[string, string, string]> = [
  [T.herb, W.herb, 'answered'], [T.seed, W.seed, 'answered'], [T.rain, W.rain, 'answered'], [T.pond, W.pond, 'answered'], [T.compost, W.compost, 'answered'],
  [T.mulch, W.mulch, 'answered'], [T.leaf, W.leaf, 'working'], [T.thyme, W.thyme, 'answered'], [T.shed, W.shed, 'working'], [T.order, W.order, 'waiting'],
]
/** The cards he replied on, and the kind each is drawn as. */
const REPLIED: Array<[string, string]> = [[T.herb, 'ack'], [T.seed, 'read'], [T.rain, 'updated'], [T.pond, 'updated'], [T.compost, 'kept'], [T.mulch, 'kept'], [T.leaf, 'light']]
/** The work goes on and the line says that it asks nothing of him: the light cards. */
const NOTHING = new Set([T.leaf, T.shed, T.order])
const END = (id: string, state: string) => `<walnut-card thread="${id}" state="${state}"${NOTHING.has(id) ? ' needs="nothing"' : ''} latest="Garden news"/>`
const written = (parts: Array<[string, string, string]>) => parts.map(([id, words, state]) => [cardOpenLine(id), words, END(id, state)].join('\n')).join('\n\n')
const replyRow = (parts: Array<[string, string, string]>, timestamp: string, msgId: string) => ({ role: 'assistant', text: parts.map(([, w]) => w).join('\n\n'), hidden: parts.map(([id, , state]) => `${cardOpenLine(id)}\n${END(id, state)}`).join('\n'), timestamp, msgId, wrote: parts.map(([id]) => ({ id, turnAt: id === T.seed ? REPLY_AT : FILED_AT })) })
const WRITTEN: Record<string, string> = { 'cd-1': written(PARTS) }
const ROWS = [
  { role: 'user', text: ASK, timestamp: at(21), msgId: 'cd-u1' },
  replyRow(PARTS, REPLY_AT, 'cd-1'),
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
  const old = (id: string) => ({ id, at: at(60), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(58), answer: { at: at(59), text: 'Started.', part: true, sid: MOCK_SESSION_ID } })
  // His Reply from the card: a Follow up filed on the thread, not answered yet.
  // `re`: the box of the card he replied from (its summary, else his message it answered), as the card's Reply names it.
  const his = (id: string, words: string, re = 'description') => ({ id, at: HIS_AT, text: `CD_HIS ${words}`, via: 'follow-up', re, sid: MOCK_SESSION_ID })
  const base = (id: string, title: string, state = 'answered') => ({ id, title: `${title} ${STAMP}`, titled: true, state, createdAt: at(60), updatedAt: FILED_AT, by: 'agent' })
  const threads = [
    { ...base(T.herb, 'Herb spiral'), messages: [old('tm-00000000cd11'), his('tm-00000000cd12', 'does the mint need a bigger pot?')], reply: W.herb, replyAt: FILED_AT },
    { ...base(T.seed, 'Seed tray'), messages: [{ id: 'tm-00000000cd21', at: at(21), text: ASK, via: 'chat', sid: MOCK_SESSION_ID, readAt: at(10), answer: { at: REPLY_AT, text: W.seed, part: true, sid: MOCK_SESSION_ID } }, his('tm-00000000cd22', 'should the tray go outside?', 'tm-00000000cd21')] },
    { ...base(T.rain, 'Rain barrel'), messages: [old('tm-00000000cd31'), his('tm-00000000cd32', 'is the lid on?')], reply: W.rainNewer, replyAt: NEWER_AT, replyEarlier: W.rain, replyKey: replyKeyOf(W.rainNewer) },
    { ...base(T.pond, 'Pond'), updatedAt: at(5), messages: [old('tm-00000000cd41'), his('tm-00000000cd42', 'how old is the pump?')], reply: W.pondNewer, replyAt: at(5) },
    { ...base(T.compost, 'Compost'), messages: [old('tm-00000000cd51'), his('tm-00000000cd52', 'is the cover tied down?')], reply: W.compost, replyAt: FILED_AT, closed: { how: 'acked', at: at(10), by: 'agent' } },
    { ...base(T.mulch, 'Mulch'), updatedAt: at(40), messages: [old('tm-00000000cd61'), his('tm-00000000cd62', 'is there bark left?')], reply: 'CD_MULCH0 The mulch was ordered.', replyAt: at(40) },
    { ...base(T.leaf, 'Leaf heap', 'working'), messages: [old('tm-00000000cd71'), his('tm-00000000cd72', 'leave the oak leaves aside')], reply: W.leaf, replyAt: FILED_AT },
    { ...base(T.thyme, 'Thyme'), messages: [old('tm-00000000cd81')], reply: W.thyme, replyAt: FILED_AT },
    { ...base(T.shed, 'Potting shed', 'working'), messages: [old('tm-00000000cd91')], reply: W.shed, replyAt: FILED_AT, entriesRead: { description: FILED_AT } },
    { ...base(T.order, 'Seed order', 'waiting'), messages: [old('tm-00000000cda1')], reply: W.order, replyAt: FILED_AT, entriesRead: { description: FILED_AT } },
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

async function openChat(page: Page, cards = true) {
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
  await expect(hist).toContainText('CD_ASK', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  if (cards) { await pickCards(page, panel); await wholeAgain(cardOf(hist, T.herb)) }
  return { hist, errors, panel }
}

const cardOf = (hist: Locator, id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`).first()

/**
 * A still of one card: the chat wheeled (his own scroll, so the chat's keeper leaves it there) until the
 * card's top stands near the chat's top, then the card's box, cut to the chat's.
 */
async function shot(target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const page = target.page()
  const hist = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"] .session-history`)
  const view = (await hist.boundingBox())!
  await hist.hover()
  for (let i = 0; i < 8; i++) {
    const off = (await target.boundingBox())!.y - (view.y + 16)
    if (Math.abs(off) < 4) break
    await page.mouse.wheel(0, off)
    // Settled: the same top over two frames.
    await target.evaluate((el) => new Promise<void>((done) => {
      let last = Number.NaN
      const step = () => { const y = el.getBoundingClientRect().top; if (Math.abs(y - last) < 0.5) done(); else { last = y; requestAnimationFrame(() => requestAnimationFrame(step)) } }
      step()
    }))
  }
  const box = (await target.boundingBox())!
  const top = Math.max(box.y - 4, view.y)
  const bottom = Math.min(box.y + box.height + 4, view.y + view.height)
  await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x: Math.max(0, box.x - 4), y: top, width: box.width + 8, height: Math.max(1, bottom - top) } })
}

/** A colour read as the browser paints it: green leads red and blue (a green tint), or it does not. */
const greenish = withCssColor((toRgba) => (el: Element, prop: string) => {
  const [r, g, b] = toRgba(getComputedStyle(el).getPropertyValue(prop))
  return g > r + 4 && g > b + 4
})

/** Every card he replied on: greyed whole, the list's word, no Acknowledge in sight, its Reply live. */
async function repliedGreyed(hist: Locator): Promise<void> {
  for (const [id, kind] of REPLIED) {
    const card = cardOf(hist, id)
    await expect(card, `${kind}: greyed`).toHaveAttribute('data-ack-stay-box', '', { timeout: 30_000 })
    if (kind === 'light') await expect(card).toHaveAttribute('data-light', 'true')
    else await expect.soft(card, `${id} drawn as ${kind}`).toHaveAttribute('data-foot', kind, { timeout: 5_000 })
    // A card that only says the work goes on is one row in both looks, with today's word.
    if (kind === 'light') await expect(card.getByTestId('thread-ack-stay-label'), `${kind}: the word`).toHaveText(REPLIED_WORD)
    else await throughSaid(card, REPLIED_WORD)
    // No Undo: a sent reply is not taken back.
    await expect(card.getByTestId('thread-ack-stay-undo')).toHaveCount(0)
    // His words are on the card.
    await expect(card.getByTestId('chat-thread-card-sent').getByTestId('org-thread-bubble')).toContainText('CD_HIS')
    // No Acknowledge he could see or press.
    const acks = card.getByTestId('chat-thread-card-ack')
    for (let i = 0; i < await acks.count(); i++) await expect(acks.nth(i)).toBeHidden()
    // Its Reply is still his to press, a quiet key.
    const key = card.getByTestId('chat-thread-card-reply')
    await expect(key).toHaveText(REPLY_WORDS)
    await expect(key).toHaveCSS('pointer-events', 'auto')
    // Grey, never a colour: its ground and its edge.
    expect(await card.evaluate(greenish, 'background-color'), `${kind}: grey ground`).toBe(false)
  }
  // A quiet line keeps its words and link beside the label.
  if (!LIGHT_RUN) await expect(cardOf(hist, T.pond).getByTestId('chat-thread-card-foot-line')).toContainText('Latest reply')
}

/** The cards with nothing of his: an answered one at full strength, the working-only ones grey with no label. */
async function othersLive(hist: Locator): Promise<void> {
  const thyme = cardOf(hist, T.thyme)
  await expect(thyme.getByTestId('chat-thread-card-ack')).toBeVisible({ timeout: 30_000 })
  await expect(thyme).not.toHaveAttribute('data-ack-stay-box', '')
  expect(await thyme.evaluate(greenish, 'background-color')).toBe(false)
  for (const id of [T.shed, T.order]) {
    const card = cardOf(hist, id)
    await expect(card).toHaveAttribute('data-light', 'true')
    await expect(card).toHaveAttribute('data-ack-stay-box', '')
    await expect(card.getByTestId('thread-ack-stay-label')).toHaveCount(0)
    await expect(card.getByTestId('chat-thread-card-ack')).toHaveCount(0)
    await expect(card.getByTestId('org-thread-state')).toHaveText(id === T.shed ? groupLabel('working') : groupLabel('waiting'))
    await expect(card.getByTestId('chat-thread-card-reply')).toHaveCSS('pointer-events', 'auto')
    expect(await card.evaluate(greenish, 'background-color'), `${id}: grey, not green`).toBe(false)
    expect(await card.evaluate(greenish, 'border-top-color'), `${id}: no green edge`).toBe(false)
  }
}

test('every kind of card he replied on is greyed with the list\'s word; the working-only cards are grey with no label; after a reload the same', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const { hist, errors } = await openChat(page)
  await repliedGreyed(hist)
  await othersLive(hist)
  for (const [id, kind] of REPLIED) await shot(cardOf(hist, id), `replied-${kind}-1280-light`)
  await shot(cardOf(hist, T.thyme), 'live-ack-1280-light')
  await shot(cardOf(hist, T.shed), 'working-1280-light')
  await shot(cardOf(hist, T.order), 'waiting-1280-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await othersLive(hist)
  for (const [id, kind] of REPLIED) await shot(cardOf(hist, id), `replied-${kind}-1280-dark`)
  await shot(cardOf(hist, T.shed), 'working-1280-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  // Nothing of this tab: after a reload, the same from the stored threads.
  await page.reload()
  await wholeAgain(cardOf(hist, T.herb))
  await expect(hist).toContainText('CD_HERB', { timeout: 60_000 })
  await repliedGreyed(hist)
  await othersLive(hist)
  // His Acknowledge on the card he had not replied on greys it as before, with the stay's own word.
  const thyme = cardOf(hist, T.thyme)
  await thyme.getByTestId('chat-thread-card-ack').click()
  await expect(thyme).toHaveAttribute('data-ack-stay-box', '', { timeout: 10_000 })
  const word = saysThrough(thyme)
  await expect(word).toBeVisible()
  await expect(word).not.toHaveText(REPLIED_WORD)
  await shot(thyme, 'acked-1280-light')
  expect(errors).toEqual([])
})

test('at 390 px every replied card stays greyed with its word and its Reply inside the card', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { hist, errors, panel } = await openChat(page)
  // The chat column at the phone's width, as a narrow column draws it.
  await panel.evaluate((el) => { const s = (el as HTMLElement).style; s.width = '390px'; s.minWidth = '390px'; s.maxWidth = '390px' })
  await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(390)
  await repliedGreyed(hist)
  for (const [id] of REPLIED) {
    const out = await cardOf(hist, id).evaluate((el) => {
      const c = el.getBoundingClientRect()
      return Array.from(el.querySelectorAll('[data-testid="thread-ack-stay-label"], [data-testid="chat-thread-card-says"], [data-testid="chat-thread-card-reply"]'))
        .map((x) => x.getBoundingClientRect()).filter((r) => r.width > 0 && (r.left < c.left - 0.5 || r.right > c.right + 0.5)).length
    })
    expect(out, `${id}: label or key outside the card`).toBe(0)
  }
  for (const [id, kind] of [[T.herb, 'ack'], [T.mulch, 'kept'], [T.leaf, 'light']] as const) await shot(cardOf(hist, id), `replied-${kind}-390-light`)
  await shot(cardOf(hist, T.shed), 'working-390-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot(cardOf(hist, T.herb), 'replied-ack-390-dark')
  await shot(cardOf(hist, T.shed), 'working-390-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  expect(errors).toEqual([])
})

test('with the cards mode off (Threads On in the + menu) the chat draws the reply as words: no card, no grey', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const { hist, errors, panel } = await openChat(page)
  await expect(cardOf(hist, T.herb)).toHaveAttribute('data-ack-stay-box', '', { timeout: 30_000 })
  await pickMode(page, panel, 'on')
  await closeMenus(page)
  await expect(hist.getByTestId('chat-thread-card')).toHaveCount(0, { timeout: 30_000 })
  const row = hist.locator('.session-msg', { hasText: 'CD_HERB' }).first()
  await expect(row).toContainText('CD_THYME')
  await expect(hist.locator('[data-ack-stay-box]')).toHaveCount(0)
  await shot(row, 'cards-off-1280-light')
  // The mode is kept per task: back to cards for any later walk.
  await pickCards(page, panel)
  await expect(cardOf(hist, T.herb)).toBeVisible({ timeout: 30_000 })
  expect(errors).toEqual([])
})

test('with the experiment off the chat draws the reply as words: no card, no grey', async ({ page }) => {
  // The last route registered answers first: the file's flags, the chat cards off.
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const json = await res.json() as { config?: { experimental?: Record<string, boolean> } }
    const experimental = { ...json.config?.experimental, ...Object.fromEntries(FLAGS.map((f) => [f, true])), top_thread: false, threads_chat_cards: false }
    await route.fulfill({ response: res, json: { ...json, config: { ...json.config, experimental } } })
  })
  const { hist, errors } = await openChat(page, false)
  await expect(hist).toContainText('CD_THYME', { timeout: 30_000 })
  await expect(hist.getByTestId('chat-thread-card')).toHaveCount(0)
  await expect(hist.locator('[data-ack-stay-box]')).toHaveCount(0)
  expect(errors).toEqual([])
})
