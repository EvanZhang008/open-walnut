/**
 * An older chat card of a decision the session wrote again in a later turn folds to one grey row; only the
 * newest card of the thread asks him anything (experiment threads_chat_cards;
 * web/src/components/sessions/chat-card-fold.ts). 2026-12-15, the user, paraphrased: why is the same card
 * there twice. The session wrote the decision's summary with thread_update in one turn and again two
 * minutes later; the chat drew a whole card at each, both "Needs you", both with Reply, and he answered on
 * the older one.
 *
 *  - Two writes of one decision in two turns: the older card is ONE compact row (the title, "Updated",
 *    Latest reply) with its thread's one line under it, greyed, with no state head, no Reply and no Acknowledge; its Latest reply scrolls to
 *    the newer card, which keeps its head, its Acknowledge and its Reply. A click on the row opens its old
 *    words below it, read only and greyed; a second click closes them; so does its "Updated" key from the
 *    keyboard. The same after a reload. At an 800 px and a 1440 px window.
 *  - Streamed: while the newer card streams with no end line the older card keeps its whole card and its
 *    height; the newer card's end line folds it once, and the finished reply's saved row keeps it folded at
 *    the same height (no jump, measured).
 *
 * The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose threads file is written
 * before its first read. Invented garden data only. Stills go to test-results/chat-card-older-fold-shots/.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForStream, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view'
import { LATEST_WORDS, UPDATED_WORDS } from '../../../web/src/components/sessions/chat-thread-card-model'
import { REPLY_WORDS } from '../../../web/src/components/sessions/chat-card-reply-model'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card fold ${STAMP}`
const SHOTS = process.env.CHAT_CARD_FOLD_SHOTS ?? 'test-results/chat-card-older-fold-shots'
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const T_ID = 'th-00000000fe01'
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const after = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString()
const OLD_AT = at(20)
/** The second write, 1 min 48 s after the first, as in his chat. */
const NEW_AT = after(OLD_AT, 108_000)
const ASK = `CG_ASK should the new bed get a drip line? ${STAMP}`
const OLD = 'CG_OLD Decide: drip line or hand watering for the new raised bed. I suggest the drip line: the bed is far from the tap and the summer is long. The timer costs little and the hose is already cut to length.'
const NEW = 'CG_NEW Decide: drip line or hand watering for the new raised bed. I suggest the drip line once the pressure valve arrives: without it the line bursts at the far end. The valve comes on Thursday.'
/**
 * Words of the newer reply only: its first sentence is also the thread's line, which the head of every card of
 * the thread draws (the older one's too: amendment 1, ConversationStatus.tsx CardHeadName), so a row is found by these.
 */
const NEW_ONLY = 'once the pressure valve arrives'
const END = `<walnut-card thread="${T_ID}" state="needs" latest="Drip line or hand watering"/>`
const written = (words: string) => [cardOpenLine(T_ID), words, END].join('\n')
const replyRow = (words: string, timestamp: string, msgId: string) => ({ role: 'assistant', text: words, hidden: `${cardOpenLine(T_ID)}\n${END}`, timestamp, msgId })
const ROWS = [
  { role: 'user', text: ASK, timestamp: after(OLD_AT, -2_000), msgId: 'cg-u1' },
  replyRow(OLD, OLD_AT, 'cg-1'),
  { role: 'user', text: `CG_ASK2 the valve? ${STAMP}`, timestamp: after(NEW_AT, -2_000), msgId: 'cg-u2' },
  replyRow(NEW, NEW_AT, 'cg-2'),
]
const WRITTEN: Record<string, string> = { 'cg-1': written(OLD), 'cg-2': written(NEW) }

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
  // The decision as the store holds it after the second write: its summary the newer words, the older kept
  // as the earlier note behind Earlier, unread.
  const filed = after(NEW_AT, 1_300)
  const thread = {
    id: T_ID, title: `Drip line or hand watering ${STAMP}`, titled: true, state: 'needs', createdAt: at(60), updatedAt: filed, needsAt: filed, by: 'agent',
    messages: [{ id: 'tm-00000000fe11', at: at(60), text: 'Plan the watering for the new bed.', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(58), answer: { at: at(59), text: 'Started.', part: true, sid: MOCK_SESSION_ID } }],
    reply: NEW, replyAt: filed, replyEarlier: OLD, replyKey: replyKeyOf(NEW),
  }
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  writeLeadThreads(walnutHome, lead.task, [thread])
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
})

test.beforeEach(async ({ page }) => {
  await pinPageFlags(page, FLAGS)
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
  await expect(hist).toContainText('CG_ASK', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  return { hist, errors }
}

const cards = (hist: Locator) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${T_ID}"]`)
const rowOf = (card: Locator) => card.getByTestId('chat-thread-card-fold-row')

async function shot(page: Page, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.mouse.move(1, 1)
  await target.scrollIntoViewIfNeeded()
  await target.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** The older card is the folded row and asks nothing; the newer keeps its whole card with every part that asks. */
async function foldedUnderNewer(older: Locator, newer: Locator): Promise<void> {
  await expect(older).toHaveAttribute('data-folded', 'shut', { timeout: 30_000 })
  await expect(older).toHaveAttribute('data-foot', 'replaced')
  await expect(older).toHaveAttribute('data-ack-stay-box', '')
  await expect(rowOf(older).getByTestId('chat-thread-card-title')).toContainText('Drip line or hand watering')
  await expect(older.getByTestId('chat-thread-card-fold-key')).toHaveText(UPDATED_WORDS)
  await expect(older.getByTestId('chat-thread-card-fold-key')).toHaveAttribute('aria-expanded', 'false')
  await expect(older.getByTestId('chat-thread-card-line-link')).toHaveText(LATEST_WORDS)
  for (const asks of ['org-thread-state', 'chat-thread-card-reply', 'chat-thread-card-ack', 'chat-thread-card-fold-words', 'chat-thread-card-head']) {
    await expect(older.getByTestId(asks), asks).toHaveCount(0)
  }
  await expect(older).not.toContainText('CG_OLD')
  await expect(newer).not.toHaveAttribute('data-folded', /.+/)
  await expect(newer).toHaveAttribute('data-foot', 'ack')
  await expect(newer.getByTestId('chat-thread-card-head').getByTestId('org-thread-state')).toBeVisible()
  await expect(newer.getByTestId('chat-thread-card-ack')).toBeVisible()
  await expect(newer.getByTestId('chat-thread-card-reply')).toHaveText(REPLY_WORDS)
  await expect(newer).toContainText('CG_NEW')
}

for (const width of [800, 1440]) {
  test(`at a ${width} px window two writes of one decision: the older card is one grey row that opens and closes its old words; its Latest reply goes to the newer card, which alone asks`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const { hist, errors } = await openChat(page)
    const older = cards(hist).first(), newer = cards(hist).nth(1)
    await expect(cards(hist)).toHaveCount(2, { timeout: 30_000 })
    await foldedUnderNewer(older, newer)
    // One compact row: no taller than the light row (one key tall plus its compact padding), a single line.
    // Under it its thread's line, as on every card the chat reads (amendment 1, ConversationStatus.tsx
    // CardHeadName; a fold shut keeps it: chat-thread-card.tsx), one line high: the card is the two and no more.
    const rowHeight = (await rowOf(older).boundingBox())!.height
    const cardHeight = (await older.boundingBox())!.height
    const tldr = await older.evaluate((el) => {
      const line = el.querySelector<HTMLElement>('.org-thread-tldr')
      if (!line) return null
      const s = getComputedStyle(line)
      return { height: line.getBoundingClientRect().height, line: Number.parseFloat(s.lineHeight) || 1.5 * Number.parseFloat(s.fontSize) }
    })
    console.log(`CHAT-CARD-FOLD ${width}: folded row ${rowHeight} px, its line ${tldr?.height} px, card ${cardHeight} px, newer card ${(await newer.boundingBox())!.height} px`)
    expect(rowHeight).toBeLessThanOrEqual(48)
    expect(tldr, 'the thread\'s line under the folded row').not.toBeNull()
    expect(tldr!.height, 'its line is one line').toBeLessThan(1.6 * tldr!.line)
    expect(cardHeight).toBeLessThanOrEqual(48 + tldr!.height)
    await shot(page, older, `folded-${width}`)

    // Latest reply: the chat goes to the newer card, its title focused.
    await hist.evaluate((el) => { el.scrollTop = 0 })
    await older.getByTestId('chat-thread-card-line-link').click()
    await expect(newer.getByTestId('chat-thread-card-title')).toBeFocused()
    await expect(newer).toBeInViewport()

    // A click on the row (not on its title or its link) opens the old words below it, read only, greyed.
    await older.scrollIntoViewIfNeeded()
    const row = rowOf(older)
    const box = (await row.boundingBox())!
    const link = (await older.getByTestId('chat-thread-card-line-link').boundingBox())!
    await page.mouse.click(link.x - 12, box.y + box.height / 2)
    await expect(older).toHaveAttribute('data-folded', 'open')
    await expect(older.getByTestId('chat-thread-card-fold-key')).toHaveAttribute('aria-expanded', 'true')
    const words = older.getByTestId('chat-thread-card-fold-words')
    await expect(words).toContainText('CG_OLD')
    await expect(older).toHaveAttribute('data-ack-stay-box', '')
    for (const asks of ['org-thread-state', 'chat-thread-card-reply', 'chat-thread-card-ack']) await expect(older.getByTestId(asks), asks).toHaveCount(0)
    // Greyed as a seen card's words: the stay's words grey, not the chat's own text colour.
    const [wordsColor, newerColor] = await Promise.all([
      words.locator('p').first().evaluate((el) => getComputedStyle(el).color),
      newer.getByTestId('chat-thread-card-words').locator('p').first().evaluate((el) => getComputedStyle(el).color),
    ])
    expect(wordsColor).not.toBe(newerColor)
    await shot(page, older, `opened-${width}`)
    // A second click closes them.
    await page.mouse.click(link.x - 12, box.y + box.height / 2)
    await expect(older).toHaveAttribute('data-folded', 'shut')
    await expect(older.getByTestId('chat-thread-card-fold-words')).toHaveCount(0)
    // Its "Updated" key opens and closes them from the keyboard too.
    await older.getByTestId('chat-thread-card-fold-key').focus()
    await page.keyboard.press('Enter')
    await expect(older).toHaveAttribute('data-folded', 'open')
    await page.keyboard.press('Enter')
    await expect(older).toHaveAttribute('data-folded', 'shut')
    // The newer card still asks; nothing of the older changed it.
    await expect(newer.getByTestId('chat-thread-card-reply')).toHaveText(REPLY_WORDS)

    // After a reload: the same.
    await page.reload()
    await expect(hist).toContainText('CG_NEW', { timeout: 60_000 })
    await foldedUnderNewer(cards(hist).first(), cards(hist).nth(1))
    expect(errors).toEqual([])
  })
}

test('streamed: the older card keeps its whole card while the newer streams; the newer end line folds it once, and the finished reply moves nothing', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  // Only the first write's row is in the chat; the store holds the second write already (thread_update runs before the reply's words).
  const rows: unknown[] = ROWS.slice(0, 3)
  const raw: Record<string, string> = { 'cg-1': WRITTEN['cg-1']! }
  const { hist, errors } = await openChat(page, rows, raw)
  const older = cards(hist).first()
  await expect(older).toHaveAttribute('data-foot', 'replaced', { timeout: 30_000 })
  await expect(older).not.toHaveAttribute('data-folded', /.+/)
  await expect(older.getByTestId('chat-thread-card-reply')).toBeVisible()
  const whole = (await older.boundingBox())!.height

  await waitForStream(page)
  const delta = (d: string) => injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: d, msgId: 'cg-live' })
  await delta(`${cardOpenLine(T_ID)}\n${NEW}\n`)
  const live = hist.locator('.session-msg', { hasText: NEW_ONLY }).locator(`[data-testid="chat-thread-card"][data-thread-id="${T_ID}"]`)
  await expect(live).toHaveAttribute('data-closed', 'false', { timeout: 30_000 })
  // The newer card streams with no end line: the older card keeps its whole card and its height.
  await expect(older).not.toHaveAttribute('data-folded', /.+/)
  await expect(older.getByTestId('chat-thread-card-reply')).toBeVisible()
  const streaming = (await older.boundingBox())!.height
  console.log(`CHAT-CARD-FOLD streamed: older ${whole} px whole, ${streaming} px while the newer streams`)
  expect(Math.abs(streaming - whole)).toBeLessThanOrEqual(1)

  // Its end line: the older folds, once.
  await delta(`${END}\n`)
  await expect(live).toHaveAttribute('data-closed', 'true')
  await expect(older).toHaveAttribute('data-folded', 'shut')
  const folded = (await older.boundingBox())!.height
  // Sampled over the next frames: it stays the folded row (no flicker back to the whole card).
  const heights = await older.evaluate(async (el) => {
    const out: number[] = []
    for (let i = 0; i < 20; i++) { await new Promise((r) => requestAnimationFrame(r)); out.push(el.getBoundingClientRect().height) }
    return out
  })
  console.log(`CHAT-CARD-FOLD streamed: older ${folded} px folded at the end line; next 20 frames ${Math.min(...heights)} to ${Math.max(...heights)} px`)
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1)
  expect(folded).toBeLessThan(whole)

  // The reply finished: its saved row takes over; the older row keeps its height, the newer card asks.
  raw['cg-live'] = written(NEW)
  rows.push(replyRow(NEW, at(1), 'cg-live'))
  await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done', isError: false })
  await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 })
  await expect(hist.locator('[data-msg-index] .session-msg', { hasText: NEW_ONLY })).toHaveCount(1, { timeout: 30_000 })
  const saved = hist.locator('.session-msg', { hasText: NEW_ONLY }).locator(`[data-testid="chat-thread-card"][data-thread-id="${T_ID}"]`)
  await expect(saved.getByTestId('chat-thread-card-reply')).toHaveText(REPLY_WORDS, { timeout: 30_000 })
  await expect(older).toHaveAttribute('data-folded', 'shut')
  const finished = (await older.boundingBox())!.height
  console.log(`CHAT-CARD-FOLD streamed: older ${folded} px at the end line, ${finished} px once the reply finished`)
  expect(Math.abs(finished - folded)).toBeLessThanOrEqual(1)
  await foldedUnderNewer(older, saved)
  expect(errors).toEqual([])
})
