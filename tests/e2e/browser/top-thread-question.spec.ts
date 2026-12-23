/**
 * A decision above a chat always says what he decides (2026-12-23, his own card and a walk on made-up
 * data: five buttons, none of the question, and half the window empty below; on a phone neither the
 * question, the choices nor the arrows, only an empty frame). In every room the card's question is in
 * sight and the arrows page; the decision's own words scroll in the room left before they go; where the
 * choices do not fit the bar's key says how many there are and opens them; no empty frame is drawn.
 * Two decisions of one lead: one whose title does not say its question, with older messages and a long
 * reason, and one that asks with no choices. Invented harbour data.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { closeMenus, pickMode } from './chat-cards-mode-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Top question ${STAMP}`
const SHOTS = process.env.TOP_QUESTION_SHOTS
const made: string[] = []
const lead = { task: '' }
const FLAGS = ['top_thread', 'threads_one_card', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays', 'threads_keys_below', 'threads_box_input', 'threads_conversation_status', 'chat_glass_edges']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const LETTER = 'th-00000000fe01'
const PLAIN = 'th-00000000fe02'
const ASK = 'TQ_ASK May I send this letter to all 38 guests of the north pier today?'
const ASK2 = 'TQ_ASK2 What do we call the new pier?'
const WHY = 'The power is off on Thursday from nine to noon, so the shore supply stops and the guests with fridges need to know a day ahead. '
const ROWS = Array.from({ length: 12 }, (_v, n) => ({
  role: n % 2 === 0 ? 'user' : 'assistant', msgId: `tq-${n}`, timestamp: at(90 - n),
  text: n % 2 === 0 ? `TQ_ROW ${n}: how does the pier stand?` : `The tide is out at ${n}; the boats lie still. TQ_LAST`,
}))

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Harbour ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const old = (id: string, k: number) => ({ id: `tm-${id.slice(3, -2)}${k}a`, at: at(200 - k), text: `Older question ${k} about the pier?`, via: 'chat', sid: MOCK_SESSION_ID, readAt: at(150), answer: { text: `Older answer ${k}. ${WHY}`, at: at(199 - k), sid: MOCK_SESSION_ID } })
  const threads = [
    {
      id: LETTER, title: `Letter to the north pier ${STAMP}`, titled: true, state: 'needs', ask: ASK, askId: 'ak-00000000fe01', latest: 'The letter is ready; 38 guests', reply: WHY.repeat(9), replyAt: at(4),
      createdAt: at(210), updatedAt: at(4), needsAt: at(4),
      options: ['Send it to all 38 now', 'Only the 12 with a boat that day', 'Change a sentence first', 'Tomorrow at nine', 'Do not send it'].map((label, k) => ({ id: `o-${k}`, label, detail: `Option ${k + 1} of five`, ...(k === 0 ? { recommended: true } : {}) })),
      messages: [1, 2, 3, 4].map((k) => old(LETTER, k)),
    },
    {
      id: PLAIN, title: `A name ${STAMP}`, titled: true, state: 'needs', ask: ASK2, askId: 'ak-00000000fe02', reply: WHY.repeat(3), replyAt: at(6), createdAt: at(210), updatedAt: at(6), needsAt: at(6),
      messages: [old(PLAIN, 5)],
    },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})

test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id) })

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

test('in every room the card says what he decides, the arrows page, and nothing of it is an empty frame', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await pinPageFlags(page, FLAGS)
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('TQ_LAST', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickMode(page, panel, 'on')
  await closeMenus(page)
  const top = panel.getByTestId('top-thread'), room = panel.getByTestId('session-top')
  const show = top.getByTestId('top-thread-show')
  if (await show.isVisible().catch(() => false)) await show.click()
  await expect(top).toHaveAttribute('data-form', 'card', { timeout: 30_000 })
  const seen: string[] = []
  for (const [width, height] of [[1600, 1300], [1280, 900], [1280, 800], [1280, 700], [1280, 600], [900, 800], [390, 844], [390, 700]] as const) {
    await page.setViewportSize({ width, height })
    for (const [id, ask] of [[LETTER, ASK], [PLAIN, ASK2]] as const) {
      await page.waitForTimeout(350)
      if ((await top.getAttribute('data-thread-id')) !== id) await top.getByTestId(id === LETTER ? 'top-thread-prev' : 'top-thread-next').click()
      await expect(top).toHaveAttribute('data-thread-id', id)
      await page.waitForTimeout(250)
      const level = `${await room.getAttribute('data-room')}${(await room.getAttribute('data-words')) !== null ? '+words' : ''}`
      const where = `${width}x${height} ${id === LETTER ? 'five choices' : 'no choices'} at ${level}`
      seen.push(where)
      await shot(page, `${width}x${height}-${id === LETTER ? 'five' : 'none'}-${level}`)
      const question = top.getByTestId('org-thread-decision-question')
      await expect(question, where).toBeInViewport({ ratio: 1 })
      await expect(question, where).toContainText(ask)
      await expect(top.getByTestId('top-thread-pos'), where).toBeInViewport({ ratio: 1 })
      expect(await room.evaluate((el) => el.scrollHeight - el.clientHeight), where).toBeLessThanOrEqual(1)
      // The words that scroll keep about three lines, or all they have, or they are not drawn at all.
      const words = top.locator('.org-thread-decision-words')
      if (level === 'lean+words') expect((await words.boundingBox())!.height, where).toBeGreaterThanOrEqual(56)
      // No frame with nothing in it.
      const empty = await top.evaluate((el) => [...el.querySelectorAll<HTMLElement>('.org-thread-box')].filter((b) => b.getClientRects().length > 0 && !b.innerText.trim() && !b.querySelector('textarea')).length)
      expect(empty, where).toBe(0)
      if (id !== LETTER) continue
      const options = await top.getByTestId('org-answer-option').filter({ visible: true }).count()
      const key = top.getByTestId('top-thread-whole')
      if (options) expect(options, where).toBe(5)
      else { await expect(key, where).toBeVisible(); await expect(key, where).toHaveText(/5 choices/) }
    }
  }
  console.log(`[top-question] ${seen.join(' | ')}`)
  expect(errors).toEqual([])
})

test('paging moves nothing under the card: the top keeps its height until he turns to the chat', async ({ page }) => {
  await pinPageFlags(page, FLAGS)
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('TQ_LAST', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickMode(page, panel, 'on')
  await closeMenus(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  const top = panel.getByTestId('top-thread'), room = panel.getByTestId('session-top')
  const show = top.getByTestId('top-thread-show')
  if (await show.isVisible().catch(() => false)) await show.click()
  await expect(top).toHaveAttribute('data-form', 'card', { timeout: 30_000 })
  await page.waitForTimeout(500)
  const row = hist.locator('.session-msg', { hasText: 'TQ_ROW 10' }).first()
  const look = async () => ({ top: Math.round((await room.boundingBox())!.height), row: Math.round((await row.boundingBox())!.y), card: Math.round((await top.boundingBox())!.height) })
  const seen = [await look()]
  for (let k = 0; k < 4; k++) {
    await top.getByTestId('top-thread-next').click()
    await page.waitForTimeout(350)
    seen.push(await look())
    if (k < 2) await shot(page, `paged-${k + 1}`)
  }
  console.log(`[top-held] ${JSON.stringify(seen)}`)
  for (const s of seen) { expect(s.top).toBe(seen[0]!.top); expect(s.row).toBe(seen[0]!.row) }
  // The two cards are not one height: without the hold this test says nothing.
  expect(new Set(seen.map((s) => s.card)).size).toBeGreaterThan(1)
  // He turns to the chat: the card on show takes its own height again.
  await row.hover()
  await page.mouse.wheel(0, -40)
  await expect.poll(async () => { const s = await look(); return Math.abs(s.top - s.card) }).toBeLessThanOrEqual(14)
  await expect(room).not.toHaveAttribute('data-over', '')
})

test('his answer brings the next card at once, the bar says what he chose, and a press on it goes back', async ({ page }) => {
  await pinPageFlags(page, FLAGS)
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('TQ_LAST', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickMode(page, panel, 'on')
  await closeMenus(page)
  await page.setViewportSize({ width: 1600, height: 1300 })
  const top = panel.getByTestId('top-thread')
  const show = top.getByTestId('top-thread-show')
  if (await show.isVisible().catch(() => false)) await show.click()
  await expect(top).toHaveAttribute('data-form', 'card', { timeout: 30_000 })
  if ((await top.getAttribute('data-thread-id')) !== LETTER) await top.getByTestId('top-thread-prev').click()
  await expect(top).toHaveAttribute('data-thread-id', LETTER)
  await expect(top.getByTestId('top-thread-answered')).toHaveCount(0)
  await top.getByTestId('org-answer-option').filter({ hasText: 'Only the 12 with a boat' }).click()
  // One press: no arrow, and the next question is there.
  await expect(top).toHaveAttribute('data-thread-id', PLAIN, { timeout: 10_000 })
  await expect(top.getByTestId('org-thread-decision-question')).toContainText(ASK2)
  const said = top.getByTestId('top-thread-answered')
  await expect(said).toContainText('Only the 12 with a boat')
  await shot(page, 'answered-next')
  // Back to it: the card he answered, greyed, and it does not run off again.
  await said.click()
  await expect(top).toHaveAttribute('data-thread-id', LETTER)
  await expect(top).toContainText('Only the 12 with a boat')
  await shot(page, 'answered-back')
  await expect(said).toHaveCount(0)
  await top.getByTestId('top-thread-next').click()
  await expect(top).toHaveAttribute('data-thread-id', PLAIN)
})
