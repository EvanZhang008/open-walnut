/**
 * Only his Acknowledge folds an older chat card, and only under a card that shows the very same words
 * (experiment threads_chat_cards; web/src/components/sessions/chat-card-fold.ts; since 2026-12-23 an
 * unread card never folds by itself).
 *
 *  - The same words twice, acknowledged: the older card is ONE compact row (the title, "Updated", "Latest
 *    reply"); a click opens and closes its old words, from the keyboard too, and Latest reply goes to the
 *    newer card. The same after a reload. At an 800 px and a 1440 px window.
 *  - The same words twice, not acknowledged: both cards stay whole, each with its Acknowledge; so do two
 *    writes of one decision, also when the second line says decision="same".
 *  - A part whose words are finished while its turn goes on says so in its foot, with no state of the reply
 *    before in its head; once the turn ends its own keys are there.
 *
 * The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose threads file is written
 * before its first read. Invented garden data only. Stills go to test-results/chat-card-older-fold-shots/.
 */
import fs from 'node:fs'
import { LIGHT_RUN } from './card-look-run'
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
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const after = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString()
const OLD_AT = at(20)
/** The second write, 1 min 48 s after the first, as in his chat. */
const NEW_AT = after(OLD_AT, 108_000)
const ASK = `CG_ASK should the new bed get a drip line? ${STAMP}`
/** Acknowledged an hour ago; not acknowledged; a decision asked twice; a reply whose turn goes on. */
const T_READ = 'th-00000000fe01', T_NEW = 'th-00000000fe02', T_ASK = 'th-00000000fe03', T_LIVE = 'th-00000000fe04'
const WORDS: Record<string, string> = {
  [T_READ]: 'CG_READ The new bed gets the drip line: it is far from the tap and the summer is long.',
  [T_NEW]: 'CG_NEW The valve for the drip line comes on Thursday, and without it the line bursts at the far end.',
}
const ASK_OLD = 'CG_OLD Decide: drip line or hand watering for the new raised bed. I suggest the drip line.'
const ASK_AGAIN = 'CG_AGAIN Decide: drip line or hand watering for the new raised bed. The drip line, once the valve is here.'
const LIVE_WAS = 'CG_WAS The notes of the talk are in, and the watering plan is being written.'
const LIVE = 'CG_LIVE Decide: does the watering plan go to the garden club? I suggest yes.'
const needs = (id: string, more = '') => `<walnut-card thread="${id}" state="needs"${more} ask="Drip line or hand watering?" options="Drip line; Hand watering" kind="user_own" why="it is his garden" latest="Drip line or hand watering"/>`
const answered = (id: string) => `<walnut-card thread="${id}" state="answered" latest="Watering news"/>`
const parts = (again: boolean): Array<[string, string, string]> => [
  [T_READ, WORDS[T_READ]!, answered(T_READ)], [T_NEW, WORDS[T_NEW]!, answered(T_NEW)], [T_ASK, again ? ASK_AGAIN : ASK_OLD, needs(T_ASK, again ? ' decision="same"' : '')],
]
/** The second turn's end. The same words said twice are one stored reply, which both rows lead to; the first asking has a time of its own. */
const FILED = after(NEW_AT, 1_300)
const replyRow = (of: Array<[string, string, string]>, timestamp: string, msgId: string, filed?: (id: string) => string) => ({ role: 'assistant', text: of.map(([, w]) => w).join('\n\n'), hidden: of.map(([id, , end]) => `${cardOpenLine(id)}\n${end}`).join('\n'), timestamp, msgId, ...(filed ? { wrote: of.map(([id]) => ({ id, turnAt: filed(id) })) } : {}) })
const written = (of: Array<[string, string, string]>) => of.map(([id, w, end]) => [cardOpenLine(id), w, end].join('\n')).join('\n\n')
const ROWS = [
  { role: 'user', text: ASK, timestamp: after(OLD_AT, -2_000), msgId: 'cg-u1' },
  replyRow(parts(false), OLD_AT, 'cg-1', (id) => (id === T_ASK ? after(OLD_AT, 1_300) : FILED)),
  { role: 'user', text: `CG_ASK2 the valve? ${STAMP}`, timestamp: after(NEW_AT, -2_000), msgId: 'cg-u2' },
  replyRow(parts(true), NEW_AT, 'cg-2', () => FILED),
]
const WRITTEN: Record<string, string> = { 'cg-1': written(parts(false)), 'cg-2': written(parts(true)) }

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
  const filed = FILED
  const base = (id: string, title: string) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: filed, by: 'agent',
    messages: [{ id: `tm-${id.slice(3)}`, at: at(60), text: 'Plan the watering for the new bed.', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(58), answer: { at: at(59), text: 'Started.', part: true, sid: MOCK_SESSION_ID } }] })
  const threads = [
    // His Acknowledge closed it, its Undo long out of reach.
    { ...base(T_READ, 'Drip line'), reply: WORDS[T_READ], replyAt: filed, updatedAt: at(17), closed: { how: 'acked', at: at(17), by: 'human' } },
    { ...base(T_NEW, 'Valve'), reply: WORDS[T_NEW], replyAt: filed },
    { ...base(T_ASK, 'Watering'), state: 'needs', needsAt: filed, ask: 'Drip line or hand watering?', options: [{ id: 'a', label: 'Drip line' }, { id: 'b', label: 'Hand watering' }], reply: ASK_AGAIN, replyAt: filed, replyEarlier: ASK_OLD, replyKey: replyKeyOf(ASK_AGAIN) },
    { ...base(T_LIVE, 'Garden club'), latest: 'The plan is being written', reply: LIVE_WAS, replyAt: at(5), updatedAt: at(5) },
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
  // His Acknowledge was on the older card itself, long enough ago that its Undo is over. Added to what the page
  // reads, never written into the store's file, which other specs' presses write meanwhile.
  await page.route('**/card-seen', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch(), body = await res.json() as { marks?: unknown[] }
    await route.fulfill({ response: res, json: { ...body, marks: [...(body.marks ?? []), { thread: T_READ, row: 'cg-1', how: 'acknowledged', at: at(17), by: 'human' }] } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('CG_ASK', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  return { hist, errors }
}

const cardsOf = (hist: Locator, id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)
const rowOf = (card: Locator) => card.getByTestId('chat-thread-card-fold-row')
const whole = (card: Locator) => expect(card).not.toHaveAttribute('data-folded', /.+/)

async function shot(page: Page, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.mouse.move(1, 1)
  await target.scrollIntoViewIfNeeded()
  await target.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** Of two cards with the same words he acknowledged, the older is the folded row and the newer keeps its words. */
async function foldedUnderNewer(older: Locator, newer: Locator): Promise<void> {
  // The lighter look has one row for every card he is through with, its words the same on both.
  if (LIGHT_RUN) {
    for (const c of [older, newer]) {
      await expect(c).toHaveAttribute('data-handled', 'shut', { timeout: 30_000 })
      await expect(c.getByTestId('chat-thread-card-fold-key')).toHaveText('Acknowledged')
      await expect(c.getByTestId('chat-thread-card-fold-key')).toHaveAttribute('aria-expanded', 'false')
      for (const asks of ['chat-thread-card-reply', 'chat-thread-card-ack', 'chat-thread-card-words']) await expect(c.getByTestId(asks), asks).toHaveCount(0)
    }
    return
  }
  await expect(older).toHaveAttribute('data-folded', 'shut', { timeout: 30_000 })
  await expect(older).toHaveAttribute('data-ack-stay-box', '')
  await expect(rowOf(older).getByTestId('chat-thread-card-title')).toContainText('Drip line')
  await expect(older.getByTestId('chat-thread-card-fold-key')).toHaveText(UPDATED_WORDS)
  await expect(older.getByTestId('chat-thread-card-fold-key')).toHaveAttribute('aria-expanded', 'false')
  await expect(older.getByTestId('chat-thread-card-line-link')).toHaveText(LATEST_WORDS)
  for (const asks of ['org-thread-state', 'chat-thread-card-reply', 'chat-thread-card-ack', 'chat-thread-card-fold-words', 'chat-thread-card-head']) {
    await expect(older.getByTestId(asks), asks).toHaveCount(0)
  }
  await expect(older).not.toContainText('CG_READ')
  await whole(newer)
  await expect(newer).toContainText('CG_READ')
}

for (const width of [800, 1440]) {
  test(`at a ${width} px window the same words twice: acknowledged, the older card is one grey row that opens and closes its old words; not acknowledged, both stay whole`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const { hist, errors } = await openChat(page)
    const older = cardsOf(hist, T_READ).first(), newer = cardsOf(hist, T_READ).nth(1)
    await expect(cardsOf(hist, T_READ)).toHaveCount(2, { timeout: 30_000 })
    await foldedUnderNewer(older, newer)
    // One compact row: no taller than the light row (one key tall plus its compact padding), a single line.
    expect((await older.boundingBox())!.height).toBeLessThanOrEqual(48)
    await shot(page, older, `folded-${width}`)

    // Not acknowledged: the same words again, and one decision written twice, fold nothing.
    const pair = cardsOf(hist, T_NEW)
    await expect(pair).toHaveCount(2)
    for (const c of [pair.first(), pair.nth(1)]) {
      await whole(c)
      await expect(c).toContainText('CG_NEW')
      await expect(c.getByTestId('chat-thread-card-ack')).toBeVisible()
      await expect(c.getByTestId('chat-thread-card-reply')).toHaveText(REPLY_WORDS)
    }
    const asked = cardsOf(hist, T_ASK)
    await expect(asked).toHaveCount(2)
    await whole(asked.first())
    await expect(asked.first()).toContainText('CG_OLD')
    await expect(asked.nth(1)).toContainText('CG_AGAIN')
    await shot(page, pair.first(), `unread-duplicate-${width}`)

    if (LIGHT_RUN) {
      const key = older.getByTestId('chat-thread-card-fold-key')
      await older.scrollIntoViewIfNeeded()
      await key.click()
      await expect(older).toHaveAttribute('data-handled', 'open')
      await expect(older.getByTestId('chat-thread-card-words')).toContainText('CG_READ')
      await expect(older.getByTestId('chat-thread-card-ack')).toHaveCount(0)
      await key.click()
      await expect(older).toHaveAttribute('data-handled', 'shut')
      await key.focus()
      await page.keyboard.press('Enter')
      await expect(older).toHaveAttribute('data-handled', 'open')
      await page.keyboard.press('Enter')
      await expect(older).toHaveAttribute('data-handled', 'shut')
      await page.reload()
      await expect(hist).toContainText('CG_NEW', { timeout: 60_000 })
      await foldedUnderNewer(older, newer)
      expect(errors).toEqual([])
      return
    }

    // Latest reply: the chat goes to the newer card, its title focused.
    await hist.evaluate((el) => { el.scrollTop = 0 })
    await older.getByTestId('chat-thread-card-line-link').click()
    await expect(newer.getByTestId('chat-thread-card-title')).toBeFocused()
    await expect(newer).toBeInViewport()

    // A click on the row (not on its title or its link) opens the old words below it, read only, greyed.
    await older.scrollIntoViewIfNeeded()
    const box = (await rowOf(older).boundingBox())!
    const link = (await older.getByTestId('chat-thread-card-line-link').boundingBox())!
    await page.mouse.click(link.x - 12, box.y + box.height / 2)
    await expect(older).toHaveAttribute('data-folded', 'open')
    await expect(older.getByTestId('chat-thread-card-fold-words')).toContainText('CG_READ')
    for (const asks of ['org-thread-state', 'chat-thread-card-reply', 'chat-thread-card-ack']) await expect(older.getByTestId(asks), asks).toHaveCount(0)
    await page.mouse.click(link.x - 12, box.y + box.height / 2)
    await expect(older).toHaveAttribute('data-folded', 'shut')
    // Its "Updated" key opens and closes them from the keyboard too.
    await older.getByTestId('chat-thread-card-fold-key').focus()
    await page.keyboard.press('Enter')
    await expect(older).toHaveAttribute('data-folded', 'open')
    await page.keyboard.press('Enter')
    await expect(older).toHaveAttribute('data-folded', 'shut')

    await page.reload()
    await expect(hist).toContainText('CG_NEW', { timeout: 60_000 })
    await foldedUnderNewer(cardsOf(hist, T_READ).first(), cardsOf(hist, T_READ).nth(1))
    expect(errors).toEqual([])
  })
}

test('a part whose turn goes on past its words says so in place of keys, never the state of the reply before; saved mid-turn the same; the turn ended, its own keys', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 })
  const rows: unknown[] = [...ROWS]
  const kept: Record<string, string> = { ...WRITTEN }
  const { hist, errors } = await openChat(page, rows, kept)
  await waitForStream(page)
  const line = `${cardOpenLine(T_LIVE)}\n${LIVE}\n${needs(T_LIVE)}`
  const card = cardsOf(hist, T_LIVE)
  await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: `${cardOpenLine(T_LIVE)}\nCG_LIVE Decide:`, msgId: 'cg-live' })
  await expect(card).toHaveAttribute('data-closed', 'false', { timeout: 30_000 })
  await expect(card.getByTestId('org-thread-state')).toHaveCount(0)
  await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: `${LIVE.slice('CG_LIVE Decide:'.length)}\n${needs(T_LIVE)}\n`, msgId: 'cg-live' })
  await expect(card).toHaveAttribute('data-closed', 'true')
  const stillGoing = async () => {
    // The thread is still at the reply before: neither its state nor its line stands over the new words.
    await expect(card.getByTestId(LIGHT_RUN ? 'chat-thread-card-says' : 'chat-thread-card-line')).toHaveText(/^Still working on this reply/, { timeout: 15_000 })
    await expect(card).toContainText('CG_LIVE')
    await expect(card.getByTestId('org-thread-state')).toHaveCount(0)
    await expect(card).not.toContainText('The plan is being written')
    await expect(card.getByTestId('chat-thread-card-ack')).toHaveCount(0)
  }
  await stillGoing()
  await shot(page, card, 'turn-goes-on')

  // The history read in the middle of the turn brings the row saved: linked to his message's thread, its part not filed yet (no turnAt).
  const sent = { role: 'user', text: `CG_ASK3 the plan? ${STAMP}`, timestamp: after(NEW_AT, 60_000), msgId: 'cg-u3' }
  kept['cg-live'] = line
  rows.push(sent, { ...replyRow([[T_LIVE, LIVE, needs(T_LIVE)]], after(NEW_AT, 62_000), 'cg-live'), thread: { id: T_LIVE, title: `Garden club ${STAMP}` } })
  await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID })
  await expect(hist).toContainText('CG_ASK3', { timeout: 30_000 })
  await stillGoing()

  // The turn ends: the line goes, the card's own keys come.
  await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done', isError: false })
  await expect(card).not.toContainText('Still working on this reply', { timeout: 15_000 })
  await expect(card.getByTestId('chat-thread-card-ack')).toBeVisible({ timeout: 15_000 })
  await expect(card.getByTestId('chat-thread-card-reply')).toBeVisible()
  expect(errors).toEqual([])
})
