/**
 * One live card per thread in one chat (experiment threads_chat_cards; web/src/components/sessions/chat-card-fold.ts).
 * 2026-12-16 QA on production: one decision drawn as two identical white "Needs you" cards, each with
 * Acknowledge, after a Stop hook refused the reply and the session wrote it again in the same turn; and two
 * cards of one thread from two replies, the older one white with its keys. The user (12-15, paraphrased):
 * why is this duplicated.
 *
 *  - A refused reply and its rewrite in one turn, the decision filed as the thread's summary: both cards
 *    found the one box (`ack`). The refused reply comes before the turn's answer, so it sits in the turn's
 *    "Worked for" fold (fold-rows.ts joinsQuiet; live too, turn-shape.ts watchedTurn): the chat shows ONE
 *    card, the rewrite's, and it alone asks. Opened, the fold shows the refused reply as one Note line
 *    (StepRows.tsx FoldedWordsRow: words before the answer, the whole text a click away), still no second
 *    card; opened too, it draws the refused card as the grey row with no keys under the rewrite (a true
 *    duplicate, chat-card-fold.ts foldsUnder).
 *    His Acknowledge greys it; after a reload its Undo is still there (within SEEN_UNDO_MS of the press),
 *    and the Undo brings it back white with its Acknowledge.
 *  - The same, filed as the answer to his message at the refused row's time: the rewrite read it as filed
 *    before its own row ("Updated"), the order QA saw inverted. The rewrite now takes the box over and asks.
 *  - Two replies in two turns, the newer one's words in no box: the older card's box stays open with words
 *    he has not seen, so by the owner's rule (2026-12-16) it stays a live card with its own keys; the
 *    newer card's Acknowledge reads only what it shows, never the older box.
 *
 * The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose threads file is written
 * before its first read. Invented garden data only. Stills go to test-results/chat-card-one-live-shots/.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view'
import { UPDATED_WORDS } from '../../../web/src/components/sessions/chat-thread-card-model'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `One live card ${STAMP}`
const SHOTS = process.env.CHAT_CARD_ONE_LIVE_SHOTS ?? 'test-results/chat-card-one-live-shots'
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const T_SUM = 'th-00000000cf01'
const T_ANS = 'th-00000000cf02'
const T_TWO = 'th-00000000cf03'
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const after = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString()
/** The refused reply's row, then its rewrite 5 s later in the same turn, then the turn's end. */
const REFUSED_AT = at(6)
const REWRITE_AT = after(REFUSED_AT, 5_000)
const END_AT = after(REWRITE_AT, 1_200)
const SUM = 'OL_SUM Decide: mulch the strawberry bed with straw now, or wait for the last frost? I suggest straw now: the runners are out and the soil is warm.'
const ANS = 'OL_ANS Decide: net the blueberries this week or next? I suggest this week: the first berries turn blue and the blackbirds already found them.'
const OLD = 'OL_OLD Decide: move the rhubarb to the shady corner or leave it? I suggest moving it in autumn, once the leaves die back.'
const NEW = 'OL_NEW The rhubarb crowns are marked with canes, ready for the autumn move.'
const end = (id: string) => `<walnut-card thread="${id}" state="needs" latest="A garden decision"/>`
const written = (id: string, words: string) => [cardOpenLine(id), words, end(id)].join('\n')
const replyRow = (id: string, words: string, timestamp: string, msgId: string) => ({ role: 'assistant', text: words, hidden: `${cardOpenLine(id)}\n${end(id)}`, timestamp, msgId })
const ask = (text: string, timestamp: string, msgId: string) => ({ role: 'user', text: `${text} ${STAMP}`, timestamp, msgId })

/** The Stop hook's note the CLI puts in after the reply it refused (reply-language-fixture.ts has the real shape). */
const hookNote = (timestamp: string, msgId: string) => ({ role: 'user', injected: true, text: 'Stop hook feedback:\nOL_HOOK Name the bed you mean before you send.', timestamp, msgId })
/** One turn: his ask, the reply a Stop hook refused, the hook's note, and its rewrite (no message of his between them). */
const turnRows = (id: string, words: string, tag: string) => ({
  rows: [
    ask(`OL_ASK_${tag}`, after(REFUSED_AT, -2_000), `ol-${tag}-u`), replyRow(id, words, REFUSED_AT, `ol-${tag}-1`),
    hookNote(after(REFUSED_AT, 1_000), `ol-${tag}-h`), replyRow(id, words, REWRITE_AT, `ol-${tag}-2`),
  ],
  written: { [`ol-${tag}-1`]: written(id, words), [`ol-${tag}-2`]: written(id, words) } as Record<string, string>,
})
const TWO_OLD_AT = at(9)
const TWO_NEW_AT = at(4)
const TWO = {
  rows: [
    ask('OL_ASK_TWO', after(TWO_OLD_AT, -2_000), 'ol-two-u1'), replyRow(T_TWO, OLD, TWO_OLD_AT, 'ol-two-1'),
    ask('OL_ASK_TWO2 the canes?', after(TWO_NEW_AT, -2_000), 'ol-two-u2'), replyRow(T_TWO, NEW, TWO_NEW_AT, 'ol-two-2'),
  ],
  written: { 'ol-two-1': written(T_TWO, OLD), 'ol-two-2': written(T_TWO, NEW) } as Record<string, string>,
}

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
  const base = (id: string, title: string) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'needs', createdAt: at(60), updatedAt: END_AT, needsAt: END_AT, by: 'agent' })
  const started = (id: string) => ({ id, at: at(60), text: 'Plan the beds.', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(58), answer: { at: at(59), text: 'Started.', part: true, sid: MOCK_SESSION_ID } })
  const threads = [
    // The decision as the thread's summary, filed at the turn's end.
    { ...base(T_SUM, 'Strawberry mulch'), messages: [started('tm-00000000cf11')], reply: SUM, replyAt: END_AT, replyKey: replyKeyOf(SUM) },
    // The decision as the answer to his message, read from the refused row (its time), stamped after the turn.
    { ...base(T_ANS, 'Blueberry nets'), messages: [{ id: 'tm-00000000cf12', at: after(REFUSED_AT, -2_000), text: `OL_ASK_ANS ${STAMP}`, via: 'chat', sid: MOCK_SESSION_ID, answer: { at: REFUSED_AT, filedAt: after(END_AT, 1_000), text: ANS, part: true, sid: MOCK_SESSION_ID } }] },
    // The older reply's answer, open; the newer reply's words filed nowhere.
    { ...base(T_TWO, 'Rhubarb move'), updatedAt: TWO_OLD_AT, needsAt: TWO_OLD_AT, messages: [{ id: 'tm-00000000cf13', at: after(TWO_OLD_AT, -2_000), text: `OL_ASK_TWO ${STAMP}`, via: 'chat', sid: MOCK_SESSION_ID, answer: { at: TWO_OLD_AT, text: OLD, part: true, sid: MOCK_SESSION_ID } }] },
  ]
  writeLeadThreads(walnutHome, lead.task, threads)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
})

test.beforeEach(async ({ page }) => {
  await pinPageFlags(page, FLAGS)
})

async function openChat(page: Page, rows: unknown[], raw: Record<string, string>, first: string) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, rows, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = (rows as Array<{ msgId?: string }>).map((r) => ({ ...r, ...(r.msgId && raw[r.msgId] ? { rawText: raw[r.msgId] } : {}) }))
    await route.fulfill({ json: { messages, cursor: rows.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText(first, { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  return { hist, errors }
}

const cardsOf = (hist: Locator, id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)

async function shot(page: Page, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.mouse.move(1, 1)
  await target.scrollIntoViewIfNeeded()
  await target.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** The turn's "Worked for" fold that holds row `msgId`, opened (a reload shuts it again). */
async function openTurnFoldOf(hist: Locator, msgId: string): Promise<void> {
  const row = hist.locator(`[data-testid="turn-fold"][data-find-members~="${msgId}"]`)
  await expect(row).toHaveCount(1, { timeout: 30_000 })
  if ((await row.getAttribute('data-open')) !== 'true') await row.locator('> .tool-run-toggle').click()
  await expect(row).toHaveAttribute('data-open', 'true')
}

/**
 * The refused reply's words in the opened turn fold: one Note line until opened (StepRows.tsx
 * FoldedWordsRow), its card drawn only then. Opened here (a reload shuts it again).
 */
async function openNoteOf(hist: Locator, msgId: string, words: string): Promise<void> {
  const notes = hist.locator(`[data-testid="turn-fold"][data-find-members~="${msgId}"]`).getByTestId('folded-words')
  const first = words.split(' ')[0]!
  await expect(notes.filter({ hasText: first })).toHaveCount(1, { timeout: 30_000 })
  // Held by its place: opened, its line gives way to "Note" and its card is folded, so its words are not shown.
  const texts = await notes.allTextContents()
  const at = texts.findIndex((x) => x.includes(first))
  expect(at, 'the refused reply\'s Note line').toBeGreaterThan(-1)
  const toggle = notes.nth(at).locator('> .tool-run-toggle')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
}

/**
 * The card says the reply's words: its head's line the first sentence (amendment 1, ConversationStatus.tsx
 * CardHeadName), its words under it the rest (thread-tldr.ts bodyWithoutHead: never one sentence twice),
 * so each sentence is looked for on its own.
 */
async function expectWords(card: Locator, words: string): Promise<void> {
  for (const sentence of words.split(/(?<=[.?!])\s+/)) await expect(card).toContainText(sentence)
}

/**
 * A refused reply and its rewrite: while the turn's fold is shut the chat draws one card, the rewrite's,
 * with the keys. Opened, the fold shows the refused reply as a Note line, still one card; the Note opened,
 * it draws the refused one as the folded row with no keys; the newer alone carries them.
 */
async function oneLive(hist: Locator, id: string, words: string, refusedId: string): Promise<{ older: Locator; newer: Locator }> {
  const cards = cardsOf(hist, id)
  await expect(cards).toHaveCount(1, { timeout: 30_000 })
  await expect(cards.first()).not.toHaveAttribute('data-folded', /.+/)
  await expectWords(cards.first(), words)
  await expect(cards.getByTestId('chat-thread-card-ack')).toHaveCount(1)
  await openTurnFoldOf(hist, refusedId)
  // The refused reply is a shut Note line in the fold: still the one card.
  await expect(hist.locator(`[data-testid="turn-fold"][data-find-members~="${refusedId}"]`).getByTestId('folded-words')).not.toHaveCount(0)
  await expect(cards).toHaveCount(1)
  await openNoteOf(hist, refusedId, words)
  await expect(cards).toHaveCount(2, { timeout: 30_000 })
  const older = cards.first(), newer = cards.nth(1)
  await expect(older).toHaveAttribute('data-folded', 'shut', { timeout: 30_000 })
  await expect(older.getByTestId('chat-thread-card-fold-key')).toHaveText(UPDATED_WORDS)
  for (const asks of ['org-thread-state', 'chat-thread-card-reply', 'chat-thread-card-ack', 'chat-thread-card-head']) {
    await expect(older.getByTestId(asks), asks).toHaveCount(0)
  }
  await expect(newer).not.toHaveAttribute('data-folded', /.+/)
  await expectWords(newer, words)
  await expect(newer.getByTestId('chat-thread-card-ack')).toBeVisible()
  await expect(newer.getByTestId('chat-thread-card-reply')).toBeVisible()
  // The decision is asked once: one Acknowledge and one Reply for the thread in the whole chat.
  await expect(cards.getByTestId('chat-thread-card-ack')).toHaveCount(1)
  await expect(cards.getByTestId('chat-thread-card-reply')).toHaveCount(1)
  return { older, newer }
}

test('a reply a Stop hook refused and its rewrite, filed as the summary: one live card; its Acknowledge keeps its Undo through a reload, and the Undo brings it back', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { rows, written: raw } = turnRows(T_SUM, SUM, 'SUM')
  const { hist, errors } = await openChat(page, rows, raw, 'OL_ASK_SUM')
  const { older, newer } = await oneLive(hist, T_SUM, SUM, 'ol-SUM-1')
  // Both found the one box: each card's own standing is `ack`; only the newer asks.
  await expect(older).toHaveAttribute('data-foot', 'ack')
  await expect(newer).toHaveAttribute('data-foot', 'ack')
  await shot(page, hist.locator('.session-msg', { hasText: 'OL_SUM' }).last(), 'refused-rewrite-summary')

  await newer.getByTestId('chat-thread-card-ack').click()
  await expect(newer).toHaveAttribute('data-ack-stay-box', '')
  await expect(newer).toHaveAttribute('data-foot', 'read', { timeout: 15_000 })
  await expect(newer.getByTestId('thread-ack-stay-undo')).toBeVisible({ timeout: 15_000 })
  // A reload within SEEN_UNDO_MS of the press: the Undo is still there (the server's record of the press).
  await page.reload()
  await expect(hist).toContainText('OL_SUM', { timeout: 60_000 })
  await openTurnFoldOf(hist, 'ol-SUM-1')
  await openNoteOf(hist, 'ol-SUM-1', SUM)
  await expect(cardsOf(hist, T_SUM)).toHaveCount(2, { timeout: 30_000 })
  const again = cardsOf(hist, T_SUM).nth(1)
  await expect(again).toHaveAttribute('data-foot', 'read', { timeout: 30_000 })
  await expect(again).toHaveAttribute('data-ack-stay-box', '')
  await expect(again.getByTestId('thread-ack-stay-undo')).toBeVisible()
  await expect(cardsOf(hist, T_SUM).first()).toHaveAttribute('data-folded', 'shut')
  await again.getByTestId('thread-ack-stay-undo').click()
  await expect(again).not.toHaveAttribute('data-ack-stay-box', '', { timeout: 15_000 })
  await expect(again).toHaveAttribute('data-foot', 'ack', { timeout: 15_000 })
  await expect(again.getByTestId('chat-thread-card-ack')).toBeVisible()
  expect(errors).toEqual([])
})

test('a refused reply and its rewrite, filed as the answer at the refused row\'s time: the rewrite takes the box over and alone asks (the order QA saw inverted)', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  const { rows, written: raw } = turnRows(T_ANS, ANS, 'ANS')
  const { hist, errors } = await openChat(page, rows, raw, 'OL_ASK_ANS')
  const { older, newer } = await oneLive(hist, T_ANS, ANS, 'ol-ANS-1')
  await expect(older).toHaveAttribute('data-foot', 'ack')
  // The rewrite's own standing was "updated"; it took over the older card's box with the very same words.
  await expect(newer).toHaveAttribute('data-foot', 'ack')
  await expect(newer.getByTestId('chat-thread-card-ack')).not.toHaveAttribute('data-seen-mark', /.*/)
  await shot(page, hist.locator('.session-msg', { hasText: 'OL_ANS' }).last(), 'refused-rewrite-answer')
  expect(errors).toEqual([])
})

test('two replies in two turns, the older box still open with other words: both cards stay live with their own keys; the newer card\'s Acknowledge leaves the older box unread', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { hist, errors } = await openChat(page, TWO.rows, TWO.written, 'OL_ASK_TWO')
  const cards = cardsOf(hist, T_TWO)
  await expect(cards).toHaveCount(2, { timeout: 30_000 })
  const older = cards.first(), newer = cards.nth(1)
  await expect(older).toHaveAttribute('data-foot', 'ack', { timeout: 30_000 })
  await expect(newer).toHaveAttribute('data-foot', 'missing')
  for (const c of [older, newer]) {
    await expect(c).not.toHaveAttribute('data-folded', /.+/)
    await expect(c.getByTestId('chat-thread-card-ack')).toBeVisible()
    await expect(c.getByTestId('chat-thread-card-reply')).toBeVisible()
  }
  await expect(older).toContainText('OL_OLD')
  await shot(page, hist.locator('.session-msg', { hasText: 'OL_NEW' }).last(), 'two-replies')
  await newer.getByTestId('chat-thread-card-ack').click()
  await expect(newer).toHaveAttribute('data-ack-stay-box', '')
  await page.reload()
  await expect(hist).toContainText('OL_NEW', { timeout: 60_000 })
  await expect(cardsOf(hist, T_TWO).nth(1)).toHaveAttribute('data-ack-stay-box', '', { timeout: 30_000 })
  // The older card's box was not read by the newer card's press: still white, still asking.
  await expect(cardsOf(hist, T_TWO).first()).toHaveAttribute('data-foot', 'ack')
  await expect(cardsOf(hist, T_TWO).first()).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(cardsOf(hist, T_TWO).first().getByTestId('chat-thread-card-ack')).toBeVisible()
  expect(errors).toEqual([])
})
