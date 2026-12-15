/**
 * The top of a chat in its cards mode is one row (web/src/components/org/TopThreadRow.tsx,
 * top-thread-model.ts topForm). 2026-12-14: with the chat drawing each thread's card, the big card
 * above the chat repeated them and took most of the window; the user picked the one row.
 *
 *  A. Cards mode on, 1280 x 900: one row (pager, the title of the thread that needs him, Show all),
 *     no card above the chat. A click on the title floats the card over the chat: the chat's
 *     scrollTop and the row's height stay; Escape (focus back on the title), a press outside and a
 *     second click close it; Enter on the title opens it from the keys. Paging names the next thread
 *     with the row the same height, and pages the open card too. Show all opens the thread whole,
 *     as it does today.
 *  B. A Home column about 420 px wide, then the narrowest a column can be (280 px): the row fits;
 *     the long title gives way first (an ellipsis, the whole title its tooltip), then the count; the
 *     pager and Show all stay whole. The floating card stays inside the column.
 *  C. Cards mode off (the task's choice back to On): today's card above the chat.
 *  D. Home's chat slot (Ask Walnut) showing this chat: the same one row, whole, nothing doubled.
 *  E. Acknowledge pressed inside the floating card: with threads_ack_stays on, the card greys where it
 *     stands and the row keeps naming it (the top holds an acknowledged card as every thread list does,
 *     SessionActionStrip.tsx useAckStay); with it off, the thread goes and the row names the next one.
 *     The row keeps its height either way.
 *
 * The setup is chat-thread-cards-many.spec.ts's: the chat's rows and stream are mocked
 * (mock-session-harness.ts) over a real lead task whose threads file is written before its first read.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { closeMenus, pickCards, pickMode } from './chat-cards-mode-helpers'
import { loadHome, openChatOnLoad, seedColumns } from './draft-helpers'
import { CARD_TAG_NAME, cardOpenLine, stripCardTags } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Top row ${STAMP}`
const SHOTS = process.env.TOP_ROW_SHOTS ?? 'test-results/top-thread-row'
const made: string[] = []
const lead = { task: '' }
const FLAGS = ['top_thread', 'threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays', 'chat_glass_edges']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const COMPOST = 'th-00000000ee01'
const TOMATO = 'th-00000000ee02'
const HERBS = 'th-00000000ee03'
const SEEDS = 'th-00000000ee04'
const LONG = `Compost delivery for the back garden, before the beds are cleared and the path is swept ${STAMP}`
const TITLES: Record<string, string> = {
  [COMPOST]: LONG,
  [TOMATO]: `Tomato beds: summer watering plan ${STAMP}`,
  [HERBS]: `Herb bed layout ${STAMP}`,
  [SEEDS]: `Spring seed order ${STAMP}`,
}
const tag = (attrs: string) => `<${CARD_TAG_NAME} ${attrs}/>`
const CARDED = [cardOpenLine(TOMATO), 'TR_TOMATO The tomato beds are on the summer plan now; the soil stays damp a hand deep.', tag(`thread="${TOMATO}" state="answered" latest="Watering at 6 am"`)].join('\n')
/** A dense chat, so its timeline scrolls; one reply holds a thread's card part. */
const ROWS = [
  ...Array.from({ length: 24 }, (_v, n) => ({
    role: n % 2 === 0 ? 'user' : 'assistant', msgId: `tr-${n}`, timestamp: at(90 - n),
    text: n % 2 === 0 ? `TR_ASK ${n}: how do the beds stand?` : `## Bed ${n}\n\nThe soil in row ${n} is damp; the seedlings stand straight.\n\nThe mulch goes on next week, after the rain.`,
  })),
  { role: 'user', text: `TR_LAST and the tomatoes? ${STAMP}`, timestamp: at(20), msgId: 'tr-u-last' },
  { role: 'assistant', text: stripCardTags(CARDED), timestamp: at(19), msgId: 'tr-carded' },
]

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const answered = (id: string, minAgo: number) => ({
    id, title: TITLES[id], titled: true, state: 'answered', reply: `${TITLES[id]}: done for this week.`, createdAt: at(minAgo + 10), updatedAt: at(minAgo),
    messages: [{ id: `tm-${id.slice(3)}`, at: at(minAgo + 5), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID, answer: { text: 'It is done for this week.', at: at(minAgo) } }],
  })
  const threads = [
    { id: COMPOST, title: LONG, titled: true, state: 'needs', reply: 'TR_COMPOST The supplier holds the Saturday slot until Thursday; clearing the beds takes about a week. Should the compost come on Saturday, or after the beds are cleared?', createdAt: at(60), updatedAt: at(4), messages: [{ id: 'tm-00000000ee01', at: at(60), text: 'When should the compost come?', via: 'chat', sid: MOCK_SESSION_ID }] },
    answered(TOMATO, 8), answered(HERBS, 12), answered(SEEDS, 16),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** The chat on the lead's task, the card part's raw text served as the store has it. */
async function chatOnLead(page: Page, off: readonly string[] = []): Promise<void> {
  await pinPageFlags(page, FLAGS.filter((f) => !off.includes(f)), off)
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = ROWS.map((r) => ({ ...r, ...(r.msgId === 'tr-carded' ? { rawText: CARDED } : {}) }))
    await route.fulfill({ json: { messages, cursor: ROWS.length, delta: false } })
  })
}

async function shot(page: Page, scope: Locator, name: string, height = 620): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const box = (await scope.boundingBox())!
  await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x: box.x, y: box.y, width: Math.min(box.width, 1280), height: Math.min(height, box.height) } })
}

const scrollOf = (hist: Locator) => hist.evaluate((el) => Math.round(el.scrollTop))
const heightOf = (el: Locator) => el.evaluate((e) => Math.round(e.getBoundingClientRect().height))

/** Scrolls the chat up from its end with the wheel, as he reads an older reply. */
async function readHigher(page: Page, hist: Locator): Promise<void> {
  await hist.hover()
  await page.mouse.wheel(0, 20_000)
  await page.waitForTimeout(300)
  await page.mouse.wheel(0, -500)
  await page.waitForTimeout(700)
}

/** Every part of `el` lies inside the box of `within` (to the pixel). */
async function inside(el: Locator, within: Locator): Promise<void> {
  const a = (await el.boundingBox())!
  const b = (await within.boundingBox())!
  expect(a.x, 'left edge').toBeGreaterThanOrEqual(b.x - 1)
  expect(a.x + a.width, 'right edge').toBeLessThanOrEqual(b.x + b.width + 1)
  expect(a.y + a.height, 'bottom edge').toBeLessThanOrEqual(b.y + b.height + 1)
}

/** The row inside its panel, every key of it whole, nothing past its edge. */
async function rowFits(row: Locator, panel: Locator): Promise<void> {
  await inside(row, panel)
  for (const id of ['top-thread-prev', 'top-thread-pos', 'top-thread-next', 'top-thread-row-title', 'top-thread-whole']) await inside(row.getByTestId(id), row)
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'nothing overflows the row').toBe(true)
  // Show all is never cut: its words fit its own box.
  expect(await row.getByTestId('top-thread-whole').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
}

/** What each part of the row takes, for the log (how it gives way as it narrows). */
const widths = (row: Locator) => row.evaluate((el) => {
  const w = (sel: string) => { const x = el.querySelector(sel); return x ? Math.round(x.getBoundingClientRect().width) : null }
  return { row: Math.round(el.getBoundingClientRect().width), pager: w('.top-row-pager'), title: w('.top-row-title'), counts: w('.top-row-counts'), whole: w('.top-row-whole') }
})

test('cards mode on: one row; the title floats the card without moving the chat; paging; Show all', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await chatOnLead(page)
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('TR_LAST', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)

  // One row: the pager, the title of the thread that needs him, Show all; no card above the chat.
  const top = panel.getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-form', 'row', { timeout: 30_000 })
  const row = top.getByTestId('top-thread-row')
  const title = row.getByTestId('top-thread-row-title')
  await expect(row.getByTestId('top-thread-pos')).toHaveText('1 / 4')
  await expect(title).toContainText('Compost delivery for the back garden')
  await expect(title).toHaveAttribute('title', LONG)
  await expect(title.locator('.top-thread-dot')).toHaveClass(/is-needs/)
  await expect(row.getByTestId('top-thread-left')).toHaveText('3 more')
  await expect(row.getByTestId('top-thread-whole')).toBeVisible()
  await expect(top.getByTestId('top-thread-list')).toHaveCount(0)
  await expect(top.getByTestId('top-thread-hide')).toHaveCount(0)
  const rowHeight = await heightOf(row)
  expect(rowHeight).toBeLessThanOrEqual(44)
  // The chat's own card for a thread still draws in the reply.
  await expect(hist.getByTestId('chat-thread-card').first()).toBeVisible({ timeout: 30_000 })
  await shot(page, panel, '1-row')

  // A click on the title floats the card; the chat stays where he reads.
  await readHigher(page, hist)
  const before = await scrollOf(hist)
  expect(before).toBeGreaterThan(0)
  await title.click()
  const float = page.getByTestId('top-thread-float')
  await expect(float).toBeVisible()
  await expect(float).toHaveAttribute('data-thread-id', COMPOST)
  await expect(float).toContainText('When should the compost come?')
  await expect(title).toHaveAttribute('aria-expanded', 'true')
  expect(await scrollOf(hist)).toBe(before)
  expect(await heightOf(row)).toBe(rowHeight)
  // Under the row, inside the panel and the window.
  const rowBox = (await row.boundingBox())!
  const floatBox = (await float.boundingBox())!
  expect(floatBox.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height - 1)
  expect(Math.abs(floatBox.x - rowBox.x)).toBeLessThanOrEqual(1)
  await inside(float, panel)
  expect(floatBox.y + floatBox.height).toBeLessThanOrEqual((page.viewportSize()?.height ?? 900))
  await page.waitForTimeout(300)
  await shot(page, panel, '2-floating-card')

  // Escape closes it and gives the keys back to the title.
  await page.keyboard.press('Escape')
  await expect(float).toHaveCount(0)
  await expect(title).toBeFocused()
  await expect(title).toHaveAttribute('aria-expanded', 'false')
  // Enter on the title opens it from the keys.
  await page.keyboard.press('Enter')
  await expect(float).toBeVisible()
  // A second click on the title closes it.
  await title.click()
  await expect(float).toHaveCount(0)
  // A press outside (the composer's side of the chat) closes it.
  await title.click()
  await expect(float).toBeVisible()
  const histBox = (await hist.boundingBox())!
  await page.mouse.click(histBox.x + histBox.width / 2, histBox.y + histBox.height - 30)
  await expect(float).toHaveCount(0)
  expect(await scrollOf(hist)).toBe(before)

  // Paging names the next thread; the row keeps its height; an open card pages with it.
  await row.getByTestId('top-thread-next').click()
  await expect(row.getByTestId('top-thread-pos')).toHaveText('2 / 4')
  await expect(title).toContainText(TITLES[TOMATO]!)
  await expect(title.locator('.top-thread-dot')).not.toHaveClass(/is-needs/)
  expect(await heightOf(row)).toBe(rowHeight)
  await title.click()
  await expect(float).toHaveAttribute('data-thread-id', TOMATO)
  await row.getByTestId('top-thread-next').click()
  await expect(row.getByTestId('top-thread-pos')).toHaveText('3 / 4')
  await expect(float).toHaveAttribute('data-thread-id', HERBS)
  expect(await heightOf(row)).toBe(rowHeight)
  await row.getByTestId('top-thread-prev').click()
  await row.getByTestId('top-thread-prev').click()
  await expect(row.getByTestId('top-thread-pos')).toHaveText('1 / 4')
  await expect(float).toHaveAttribute('data-thread-id', COMPOST)

  // Show all opens the thread whole, as the card's Show all does today; the float goes.
  await row.getByTestId('top-thread-whole').click()
  await expect(float).toHaveCount(0)
  await expect(page.locator(`[data-testid="org-thread"][data-thread-id="${COMPOST}"]`).first()).toBeVisible({ timeout: 30_000 })
  expect(errors).toEqual([])
})

test('cards mode on, in a Home column about 420 px wide: the row fits and the card stays in the column', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 1180, height: 800 })
  await chatOnLead(page)
  // Two more columns beside it, so each is about 420 px wide.
  for (const side of ['pw-side-a', 'pw-side-b']) {
    await page.route(`**/api/sessions/${side}/history**`, (route) => route.fulfill({ json: { messages: [], cursor: 0, delta: false } }))
    await page.route(`**/api/sessions/${side}`, (route) => route.fulfill({ json: { session: { claudeSessionId: side, project: 'Walnut', process_status: 'idle', mode: 'bypass', startedAt: '2026-01-01T00:00:00.000Z', lastActiveAt: new Date().toISOString(), messageCount: 0, title: `Side ${side}` } } }))
  }
  await seedColumns(page, [MOCK_SESSION_ID, 'pw-side-a', 'pw-side-b'])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const width = Math.round((await panel.boundingBox())!.width)
  console.log(`[top-row] column width ${width}`)
  expect(width).toBeLessThanOrEqual(440)
  await expect(panel.locator('.session-history')).toContainText('TR_LAST', { timeout: 60_000 })
  await pickCards(page, panel)
  const top = panel.getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-form', 'row', { timeout: 30_000 })
  const row = top.getByTestId('top-thread-row')
  const title = row.getByTestId('top-thread-row-title')
  await expect(row.getByTestId('top-thread-pos')).toHaveText('1 / 4')
  // Nothing overflows the row; every control is whole; the long title is cut with an ellipsis.
  console.log(`[top-row] parts at ${width}: ${JSON.stringify(await widths(row))}`)
  await rowFits(row, panel)
  const words = title.locator('.top-row-title-words')
  expect(await words.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis')).toBe(true)
  await expect(title).toHaveAttribute('title', LONG)
  // The title gives way before the count: at this width "3 more" reads whole.
  const counts = row.locator('.top-row-counts')
  await expect(counts).toHaveText('3 more')
  expect(await counts.evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1), 'the count whole').toBe(true)
  expect(await heightOf(row)).toBeLessThanOrEqual(44)
  await shot(page, panel, '3-narrow-row', 420)
  await title.click()
  const float = page.getByTestId('top-thread-float')
  await expect(float).toBeVisible()
  await inside(float, panel)
  // The whole title reads in the card it opens.
  await expect(float).toContainText(LONG)
  await page.waitForTimeout(300)
  await shot(page, panel, '4-narrow-floating-card', 760)
  await page.keyboard.press('Escape')
  await expect(float).toHaveCount(0)

  // The narrowest a column can be (columnSizing.ts HOME_COLUMN_MIN_PX, the chat slot's least too):
  // the title at its least, the count cut or gone, the pager and Show all still whole.
  // The panel held at that width in its column, as a column at its least draws it.
  await panel.evaluate((el) => { el.style.flex = 'none'; el.style.width = '280px'; el.style.minWidth = '280px'; el.style.maxWidth = '280px' })
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBeLessThanOrEqual(282)
  const least = Math.round((await panel.boundingBox())!.width)
  console.log(`[top-row] parts at ${least}: ${JSON.stringify(await widths(row))}`)
  await rowFits(row, panel)
  expect(await heightOf(row)).toBeLessThanOrEqual(44)
  await shot(page, panel, '4b-narrowest-row', 200)
  expect(errors).toEqual([])
})

test('cards mode off: today\'s card above the chat', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await chatOnLead(page)
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('TR_LAST', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickMode(page, panel, 'on')
  await closeMenus(page)
  const top = panel.getByTestId('top-thread')
  // The shared fixture may keep the top folded from another spec: today's Show brings the card back.
  const show = top.getByTestId('top-thread-show')
  if (await show.isVisible().catch(() => false)) await show.click()
  await expect(top).toHaveAttribute('data-form', 'card', { timeout: 30_000 })
  await expect(top.getByTestId('top-thread-row')).toHaveCount(0)
  await expect(top.getByTestId('top-thread-pos')).toHaveText('1 / 4')
  await expect(top.getByTestId('top-thread-list')).toContainText('When should the compost come?')
  await expect(top.getByTestId('top-thread-hide')).toBeVisible()
  await shot(page, panel, '5-cards-off-today')
  expect(errors).toEqual([])
})

/** The lead's task read as Main with the mocked session, so Home's chat slot (Ask Walnut) shows this
 *  chat: the shared fixture has no Main session of its own. Every other task is read as it is. */
async function leadAsMain(page: Page): Promise<void> {
  await page.route('**/api/tasks*', async (route) => {
    const req = route.request()
    if (req.method() !== 'GET' || new URL(req.url()).pathname !== '/api/tasks') return route.fallback()
    const response = await route.fetch()
    let body: { tasks?: Array<Record<string, unknown>> }
    try { body = await response.json() } catch { return route.fulfill({ response }) }
    if (!Array.isArray(body.tasks)) return route.fulfill({ response })
    body.tasks = body.tasks.map((t) => t.id === lead.task
      ? { ...t, org_role: 'main', session_id: MOCK_SESSION_ID, session_ids: [MOCK_SESSION_ID] }
      : t.org_role === 'main' ? { ...t, org_role: 'lead' } : t)
    const headers = { ...response.headers() }
    delete headers['content-length']
    delete headers['content-encoding']
    await route.fulfill({ status: response.status(), headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  })
}

test('Home\'s chat slot showing this chat in cards mode: the same one row, whole, drawn once', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 1280, height: 860 })
  await chatOnLead(page)
  await leadAsMain(page)
  await openChatOnLoad(page)
  await loadHome(page)
  const slot = page.getByTestId('ask-walnut-session')
  await expect(slot).toHaveAttribute('data-session-id', MOCK_SESSION_ID, { timeout: 60_000 })
  const panel = slot.locator('.session-panel').first()
  await expect(panel.locator('.session-history')).toContainText('TR_LAST', { timeout: 60_000 })
  await pickCards(page, panel)
  const top = panel.getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-form', 'row', { timeout: 30_000 })
  // One top in the slot, one row in it, no card above the chat.
  await expect(panel.getByTestId('top-thread')).toHaveCount(1)
  const row = top.getByTestId('top-thread-row')
  await expect(row).toHaveCount(1)
  await expect(top.getByTestId('top-thread-list')).toHaveCount(0)
  console.log(`[top-row] slot ${Math.round((await panel.boundingBox())!.width)} px: ${JSON.stringify(await widths(row))}`)
  await rowFits(row, panel)
  expect(await heightOf(row)).toBeLessThanOrEqual(44)
  await row.getByTestId('top-thread-row-title').click()
  const float = page.getByTestId('top-thread-float')
  await expect(float).toBeVisible()
  await inside(float, panel)
  await page.waitForTimeout(300)
  await shot(page, panel, '6-ask-slot', 620)
  await page.keyboard.press('Escape')
  await expect(float).toHaveCount(0)
  expect(errors).toEqual([])
})

/** The chat on the lead's task in cards mode, the row up; `off` names flags pinned off on the page. */
async function rowOnLead(page: Page, off: readonly string[] = []): Promise<{ panel: Locator; top: Locator; row: Locator; title: Locator }> {
  await chatOnLead(page, off)
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('TR_LAST', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  const top = panel.getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-form', 'row', { timeout: 30_000 })
  const row = top.getByTestId('top-thread-row')
  return { panel, top, row, title: row.getByTestId('top-thread-row-title') }
}

/** Pages the row to the thread titled `id`, floats its card and presses the card's Acknowledge. */
async function acknowledgeInFloat(page: Page, row: Locator, title: Locator, id: string): Promise<Locator> {
  await row.getByTestId('top-thread-next').click()
  await expect(title).toContainText(TITLES[id]!)
  await title.click()
  const float = page.getByTestId('top-thread-float')
  await expect(float).toHaveAttribute('data-thread-id', id)
  // The card's own Acknowledge, or its reply box's (threads_card_boxes): the one key of that name.
  const ack = float.getByRole('button', { name: 'Acknowledge', exact: true }).first()
  await expect(ack).toBeVisible()
  await ack.click()
  return float
}

test('Acknowledge inside the floating card, acknowledged cards staying: the card greys in place and the row holds it', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { panel, top, row, title } = await rowOnLead(page)
  await expect(row.getByTestId('top-thread-pos')).toHaveText('1 / 4')
  const rowHeight = await heightOf(row)
  const float = await acknowledgeInFloat(page, row, title, TOMATO)
  // Acknowledged on the server and drawn grey where it stands: nothing moves under his pointer.
  await expect(float).toContainText('Acknowledged', { timeout: 30_000 })
  await expect(float).toHaveAttribute('data-thread-id', TOMATO)
  await expect(row.getByTestId('top-thread-pos')).toHaveText('2 / 4')
  await expect(top).toHaveAttribute('data-thread-id', TOMATO)
  expect(await heightOf(row)).toBe(rowHeight)
  await page.waitForTimeout(300)
  await shot(page, panel, '7-after-ack', 620)
  expect(errors).toEqual([])
})

test('Acknowledge inside the floating card: the thread goes and the row names the next at the same height', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // The previous test acknowledged the tomato thread: three are left. Cards that stay are off here.
  const { top, row, title } = await rowOnLead(page, ['threads_ack_stays'])
  await expect(row.getByTestId('top-thread-pos')).toHaveText('1 / 3')
  const rowHeight = await heightOf(row)
  await acknowledgeInFloat(page, row, title, HERBS)
  await expect(row.getByTestId('top-thread-pos')).toHaveText(/^\d \/ 2$/, { timeout: 30_000 })
  await expect(title).not.toContainText(TITLES[HERBS]!)
  await expect(top).not.toHaveAttribute('data-thread-id', HERBS)
  expect(await heightOf(row)).toBe(rowHeight)
  const float = page.getByTestId('top-thread-float')
  console.log(`[top-row] after the Acknowledge the row names ${await top.getAttribute('data-thread-id')}; float ${await float.count() ? await float.getAttribute('data-thread-id') : 'closed'}`)
  expect(errors).toEqual([])
})
