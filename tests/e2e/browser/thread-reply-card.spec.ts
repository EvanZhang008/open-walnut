/**
 * A thread card with the experiment threads_reply_is_card on (web/src/components/org/thread-reply-card.tsx,
 * thread-reply-card-model.ts): the user's pick of two titles (option A, 2026-12-01) with the node's
 * reply as the card's description (2026-12-02).
 *
 *  1. The head: the subject in bold, the grey latest line under it; with no `latest` of its own (or
 *     one older than the description) no grey line at all, since the description starts with it.
 *  2. You asked: his first message and its date (when no entry draws it, phase 2); a click opens the conversation at that message. A
 *     thread the node opened (no message of his) has none.
 *  3. The description: the reply as markdown (its table drawn), cut at about 12 lines with a fade and
 *     "Show all (N more lines)"; Show all keeps the same box at the same height, scrolling inside;
 *     Show less scrolls it back to its top and cuts it again; the buttons and the Follow up box
 *     never move. A short one shows whole, with no toggle.
 *  4. A thread with no reply after its answer: the answer is the description, whole, and is not
 *     listed again under "N new answers"; in the conversation it is one line, not the words again.
 *  5. Folded by its x: one row "subject · latest", the subject whole, the latest line giving way,
 *     at 1440 and at 800 wide.
 *  6. Threads only: the same card.
 *  7. The card above the chat (top_thread): folded to its line as before; open, the clamped
 *     description with Show all and Show less in place, nothing cut that no control reveals, and
 *     the chat under it never moving when the box opens or closes.
 *  8. Dark: the open card and the folded rows, the grey line's contrast measured.
 *  9. The switch off, or on without the card lines and one matter it needs: none of it (the card as before).
 * 10. The earlier note (the result the reply replaced while he had not read it): under the box,
 *     outside it, once, in sight while the box is cut; opening the box moves nothing above it.
 *
 * The switches are pinned on the page only (page-flags.ts); the threads are written into the node's
 * file before its first read, so every field is the one under test.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { CHROMIUM_SILENT } from './pw-silence'
import { actionsAt, contrastOf, removeTask, send, shotTo } from './thread-reply-card-helpers'
import { EARLIER_LABEL, replyKeyOf } from '../../../src/core/org/thread-reply-view'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Gate works ${STAMP}`
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/replydesc/shots`
const FLAG = 'threads_reply_is_card'
// The reply card is in force only with the card lines it is read from and one matter on too (replyIsCardIn).
const ON = [FLAG, 'threads_reply_tag', 'threads_one_matter']
const shot = shotTo(SHOTS)
const made: string[] = []
const lead = { task: '', sid: '' }
const T = { long: 'th-00000000c001', short: 'th-00000000c002', opener: 'th-00000000c003' }

const ROWS = Array.from({ length: 14 }, (_, i) => `| Gate ${i + 1} | ${i % 3 ? 'hinges fine' : 'new hinges'} | ${i % 2 ? 'north field' : 'south field'} |`).join('\n')
const LONG = [
  '**Needs you:** one order for the hinges, sent today if you agree. I recommend sending it.',
  '',
  'Which gates need new hinges:',
  '',
  '| Gate | State | Where |',
  '| --- | --- | --- |',
  ROWS,
  '',
  'What the order holds:',
  '',
  '1. Ten heavy hinges from the farm shop, the same as last spring.',
  '2. Forty screws, galvanised, so the wet season does not rust them.',
  '3. One spare latch for the north field gate.',
  '',
  'Background: the farm shop delivers on Thursdays, so an order after Wednesday waits a week. The south field gates swing in the wind and the sheep get out when they do.',
].join('\n')
const LATEST = 'Needs you: send the hinge order today'
const SHORT = 'The fence paint arrived this morning. Both tins are the green you picked, and the shop kept the receipt for the return of the third.'
const SUBJECT_LONG = 'Hinges and latches for every gate in the north and south fields before the sheep move'
// The result the long reply replaced while he had not read it: the store keeps it as one earlier note.
const EARLIER = 'Two gates in the south field were found open on Monday; the hinges looked worn.'
// As the store writes it: `reply` the part with the note (what an older client reads), the part whole beside it, tied by the key.
const LONG_REPLY = `${LONG}\n\n${EARLIER_LABEL.en} ${EARLIER}`

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
// Classic scrollbars, as a desktop browser draws them: headless Chromium hides every scrollbar by default.
test.use({ viewport: { width: 1440, height: 900 }, launchOptions: { args: CHROMIUM_SILENT, ignoreDefaultArgs: ['--hide-scrollbars'] } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  for (const title of [`Hinges ${STAMP}`, `Paint ${STAMP}`]) made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const threads = [
    {
      // His question, a follow-up, the node's long reply as the card (a line wrote it), and its latest line.
      id: T.long, title: SUBJECT_LONG, titled: true, state: 'answered', createdAt: at(300), updatedAt: at(48),
      reply: LONG_REPLY, replyAt: at(48), replyIs: 'reply', replyWhole: LONG, replyEarlier: EARLIER, replyKey: replyKeyOf(LONG_REPLY), latest: LATEST, latest_at: at(48),
      messages: [
        { id: 'tm-00000000c011', at: at(300), text: 'Which of the gates need new hinges before the sheep move, and can the order go out this week?', via: 'chat' },
        { id: 'tm-00000000c012', at: at(60), text: 'And the latch for the north gate too.', via: 'follow-up', answer: { at: at(50), text: LONG } },
      ],
    },
    {
      // No line for this thread: its answer is the description, whole; no latest, so the first sentence leads.
      id: T.short, title: `Fence paint ${STAMP}`, titled: true, state: 'answered', createdAt: at(30), updatedAt: at(20),
      messages: [{ id: 'tm-00000000c021', at: at(30), text: 'Did the fence paint come?', via: 'chat', answer: { at: at(20), text: SHORT } }],
    },
    {
      // The node opened it itself: no message of his, so no You asked line.
      id: T.opener, title: `Barn roof ${STAMP}`, titled: true, state: 'answered', createdAt: at(15), updatedAt: at(10),
      reply: 'Two roof tiles slipped in the storm. The builder can come on Monday.', replyAt: at(10), latest: 'Result: the builder comes Monday', latest_at: at(10),
      opener: { text: 'Two roof tiles slipped in the storm.', at: at(15), from: 'node', by: 'agent' },
      messages: [],
    },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  // Its chat, so each card has its Follow up box and the task can show Threads only.
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function openLead(page: Page): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
}

const cardIn = (root: Locator | Page, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)

test('the card with the reply as its description: two titles, You asked, the clamp, Show all and Show less', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON)
  await loadHome(page)
  await openLead(page)
  const rail = page.getByTestId('org-rail')
  const card = cardIn(rail, T.long)
  await expect(card).toBeVisible({ timeout: 30_000 })

  // 1. The subject whole and bold, the latest line under it.
  const title = card.getByTestId('org-thread-title')
  await expect(title).toHaveText(SUBJECT_LONG)
  expect(Number(await title.evaluate((el) => getComputedStyle(el).fontWeight))).toBeGreaterThanOrEqual(600)
  const latest = card.getByTestId('org-thread-latest')
  await expect(latest).toHaveText(LATEST)
  await expect(latest).toHaveAttribute('data-from', 'latest')
  const [tBox, lBox] = [await title.boundingBox(), await latest.boundingBox()]
  expect(lBox!.y).toBeGreaterThanOrEqual(tBox!.y + tBox!.height - 1)

  // 2. You asked: his first message and its date, above the description.
  const asked = card.getByTestId('org-thread-asked')
  await expect(asked).toContainText('You asked')
  await expect(asked).toContainText('Which of the gates need new hinges')
  const desc = card.getByTestId('org-thread-desc')
  expect((await asked.boundingBox())!.y).toBeLessThan((await desc.boundingBox())!.y)
  await expect(cardIn(rail, T.opener).getByTestId('org-thread-asked')).toHaveCount(0)

  // 3. The description: markdown (its table), cut at about 12 lines with a fade and Show all (N more lines).
  await expect(desc.locator('table')).toHaveCount(1)
  const cut = await desc.evaluate((el) => {
    const s = getComputedStyle(el)
    return { ch: el.clientHeight, sh: el.scrollHeight, line: Number.parseFloat(s.lineHeight), mask: s.maskImage || s.getPropertyValue('-webkit-mask-image'), cls: el.className }
  })
  expect(cut.cls).toContain('is-folded')
  expect(cut.mask).toContain('gradient')
  expect(Math.round(cut.ch / cut.line)).toBeGreaterThanOrEqual(11)
  expect(Math.round(cut.ch / cut.line)).toBeLessThanOrEqual(12)
  expect(cut.sh).toBeGreaterThan(cut.ch + cut.line)
  const more = card.getByTestId('org-thread-desc-more')
  await expect(more).toHaveText(/^Show all \(\d+ more lines\)$/)
  const n = Number(/\((\d+) more/.exec((await more.textContent()) ?? '')![1])
  expect(n).toBe(Math.ceil((cut.sh - cut.ch) / cut.line))
  // The answer that is the description is not listed again.
  await expect(card.getByTestId('org-thread-unread-toggle')).toHaveCount(0)
  // The earlier note: under its own folded line after the answer (UI fixes U3), closed; opened, once,
  // outside the box, in sight while the box is cut.
  await expect(card.getByTestId('org-thread-earlier')).toHaveCount(0)
  await expect(card.getByTestId('org-thread-previous-toggle')).toHaveText('Previous summary')
  await card.getByTestId('org-thread-previous-toggle').click()
  const note = card.getByTestId('org-thread-earlier')
  await expect(note).toHaveCount(1)
  await expect(note).toHaveText(`Earlier on this card: ${EARLIER}`)
  await expect(desc).not.toContainText(EARLIER)
  await expect(card.getByText(EARLIER, { exact: false })).toHaveCount(1)
  await card.scrollIntoViewIfNeeded()
  await note.scrollIntoViewIfNeeded()
  await expect(note).toBeInViewport({ ratio: 1 })
  expect((await note.boundingBox())!.y).toBeGreaterThanOrEqual((await desc.boundingBox())!.y + (await desc.boundingBox())!.height)
  await card.scrollIntoViewIfNeeded()
  await shot(card, 'open-clamped-earlier')
  await more.scrollIntoViewIfNeeded()
  const before = await actionsAt(card)
  expect(before.box, 'the card has its Follow up box').not.toBeNull()
  const placed = () => Promise.all([title, asked, desc, note].map(async (el) => Math.round((await el.boundingBox())!.y)))
  const placedBefore = await placed()

  // Show all: the same box at the same height, scrolling inside; nothing under it moves.
  await more.click()
  await expect(more).toHaveText('Show less')
  const whole = await desc.evaluate((el) => ({ ch: el.clientHeight, oy: getComputedStyle(el).overflowY, cls: el.className, bar: el.offsetWidth - el.clientWidth, more: el.getAttribute('data-more') }))
  expect(whole.cls).toContain('is-whole')
  expect(whole.oy).toBe('scroll')
  // A scrollbar in sight, and the end fading while words remain below.
  expect(whole.bar).toBeGreaterThanOrEqual(6)
  expect(whole.more).toBe('true')
  expect(Math.abs(whole.ch - cut.ch)).toBeLessThanOrEqual(1)
  expect(await actionsAt(card)).toEqual(before)
  // Opening the box moves nothing: the head, You asked, the box and the note where they were.
  expect(await placed()).toEqual(placedBefore)
  const dBox = (await desc.boundingBox())!
  await page.mouse.move(dBox.x + dBox.width / 2, dBox.y + dBox.height / 2)
  await page.mouse.wheel(0, 240)
  await expect.poll(() => desc.evaluate((el) => el.scrollTop)).toBeGreaterThan(100)
  await expect(desc).toContainText('Background: the farm shop delivers on Thursdays')
  expect(await actionsAt(card)).toEqual(before)
  await page.mouse.move(dBox.x + dBox.width / 2, dBox.y - 40)
  await shot(card, 'open-expanded')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)
  await shot(card, 'open-expanded-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  // At its end the fade goes: nothing more below.
  await page.mouse.move(dBox.x + dBox.width / 2, dBox.y + dBox.height / 2)
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 400)
  await expect(desc).not.toHaveAttribute('data-more', 'true')
  expect(await actionsAt(card)).toEqual(before)

  // Show less: back to its top, cut again, the buttons where they were.
  await more.click()
  await expect(more).toHaveText(/^Show all/)
  expect(await desc.evaluate((el) => el.scrollTop)).toBe(0)
  await expect(desc).toHaveClass(/is-folded/)
  expect(await actionsAt(card)).toEqual(before)

  // 8. Dark: the fade over the dark card, the grey lines readable.
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)
  await card.scrollIntoViewIfNeeded()
  const dark = { latest: await contrastOf(latest), words: await contrastOf(card.getByTestId('org-thread-reply').locator('p').first()) }
  console.log('dark contrast', JSON.stringify(dark))
  expect(dark.latest).toBeGreaterThanOrEqual(4.5)
  expect(dark.words).toBeGreaterThanOrEqual(7)
  expect(await contrastOf(note)).toBeGreaterThanOrEqual(4.5)
  await shot(card, 'open-clamped-earlier-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  expect(await contrastOf(latest)).toBeGreaterThanOrEqual(4.5)
  expect(await contrastOf(note)).toBeGreaterThanOrEqual(4.5)

  // The answered follow-up is the card's entry (phase 2, thread-reply-entries.tsx): his words above the box.
  await expect(card.getByTestId('org-thread-entry')).toHaveCount(1)
  await expect(card.getByTestId('org-thread-entry').getByTestId('org-thread-message')).toContainText('And the latch for the north gate too.')
  // You asked opens the conversation's Earlier at his first message, the one no entry draws; the answer is not drawn there again.
  await expect(card.getByTestId('org-thread-history')).toHaveText(/^Earlier · 1 message$/)
  await asked.click()
  const conv = card.getByTestId('org-thread-messages')
  await expect(conv).toBeVisible()
  const first = conv.locator('[data-message-id="tm-00000000c011"]')
  await expect(first).toBeInViewport()
  await expect(conv.locator('[data-message-id="tm-00000000c012"]')).toHaveCount(0)
  await expect(conv).not.toContainText('Ten heavy hinges from the farm shop')
  await card.getByTestId('org-thread-history').click()
  await expect(conv).toHaveCount(0)

  // 4. A short answer with no reply after it: whole, no toggle, not listed twice, and with no latest
  // line of its own no grey line (its first sentence is the description's own first line, just under).
  const short = cardIn(rail, T.short)
  await expect(short.getByTestId('org-thread-reply')).toHaveText(SHORT)
  await expect(short.getByTestId('org-thread-desc-more')).toHaveCount(0)
  await expect(short.getByTestId('org-thread-latest')).toHaveCount(0)
  await expect(short.getByTestId('org-thread-unread-toggle')).toHaveCount(0)
  // The node's own thread has a latest line: it shows.
  await expect(cardIn(rail, T.opener).getByTestId('org-thread-latest')).toHaveText('Result: the builder comes Monday')
  expect(errors).toEqual([])
})

test('folded to one row: the subject whole, the latest line giving way, at 1440 and 800 wide', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON)
  await loadHome(page)
  await openLead(page)
  const rail = page.getByTestId('org-rail')
  for (const id of [T.long, T.short]) {
    await expect(cardIn(rail, id)).toBeVisible({ timeout: 30_000 })
    await cardIn(rail, id).getByTestId('org-thread-close').click()
    await expect(cardIn(rail, id).getByTestId('org-thread-folded')).toBeVisible()
  }
  const measure = (id: string) => cardIn(rail, id).getByTestId('org-thread-folded').evaluate((row) => {
    const subject = row.querySelector<HTMLElement>('[data-testid="org-thread-title"]')!
    const latest = row.querySelector<HTMLElement>('[data-testid="org-thread-folded-latest"]')!
    const show = row.querySelector<HTMLElement>('[data-testid="org-thread-show"]')!
    const r = (el: HTMLElement) => el.getBoundingClientRect()
    return {
      subject: subject.textContent, subjectCut: subject.scrollWidth > subject.clientWidth + 1,
      latest: row.querySelector('[data-testid="org-thread-latest"]')!.textContent, latestCut: latest.scrollWidth > latest.clientWidth + 1, latestEllipsis: getComputedStyle(latest).textOverflow,
      showInRow: r(show).right <= r(row).right + 1, latestBeforeShow: r(latest).right <= r(show).left + 1,
      // Beside the subject, or on the line under it: never over it.
      apart: r(subject).right <= r(latest).left + 1 || r(subject).bottom <= r(latest).top + 1,
    }
  })
  const wide = await measure(T.long)
  expect(wide).toMatchObject({ subject: SUBJECT_LONG, subjectCut: false, latest: LATEST, latestEllipsis: 'ellipsis', showInRow: true, latestBeforeShow: true, apart: true })
  expect((await measure(T.short)).latest).toBe('The fence paint arrived this morning.')
  await shot(rail.locator('[data-testid="org-thread-list"], [data-testid="org-thread-groups"]').first(), 'collapsed-1440')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)
  const foldedLatest = cardIn(rail, T.short).getByTestId('org-thread-folded-latest')
  const darkFolded = await contrastOf(foldedLatest)
  console.log('dark contrast, folded latest', darkFolded)
  expect(darkFolded).toBeGreaterThanOrEqual(4.5)
  await shot(rail.locator('[data-testid="org-thread-list"], [data-testid="org-thread-groups"]').first(), 'collapsed-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  expect(await contrastOf(foldedLatest)).toBeGreaterThanOrEqual(4.5)

  await page.setViewportSize({ width: 800, height: 900 })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const narrow = await measure(T.long)
  expect(narrow).toMatchObject({ subject: SUBJECT_LONG, subjectCut: false, showInRow: true, latestBeforeShow: true, apart: true })
  // The Threads pane scrolls above the chat at this width: the folded rows brought into its view.
  await cardIn(rail, T.long).scrollIntoViewIfNeeded()
  await shot(cardIn(rail, T.long), 'collapsed-800')
  for (const id of [T.long, T.short]) await cardIn(rail, id).getByTestId('org-thread-show').click()
  await expect(cardIn(rail, T.long).getByTestId('org-thread-desc')).toBeVisible()
  expect(errors).toEqual([])
})

test('Threads only shows the same card', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
  try {
    await isolateUiPrefs(page)
    await pinPageFlags(page, [...ON, 'threads_modes'])
    await seedColumns(page, [lead.sid])
    await loadHome(page)
    const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`)
    const view = panel.getByTestId('threads-only-view')
    await expect(view).toBeVisible({ timeout: 30_000 })
    const card = cardIn(view, T.long)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(card.getByTestId('org-thread-title')).toHaveText(SUBJECT_LONG)
    await expect(card.getByTestId('org-thread-latest')).toHaveText(LATEST)
    await expect(card.getByTestId('org-thread-asked')).toContainText('You asked')
    await expect(card.getByTestId('org-thread-desc')).toHaveClass(/is-folded/)
    await card.getByTestId('org-thread-previous-toggle').click()
    await expect(card.getByTestId('org-thread-earlier')).toHaveText(`Earlier on this card: ${EARLIER}`)
    await card.getByTestId('org-thread-desc-more').scrollIntoViewIfNeeded()
    const before = await actionsAt(card)
    expect(before.box, 'the card has its Follow up box').not.toBeNull()
    await card.getByTestId('org-thread-desc-more').click()
    await expect(card.getByTestId('org-thread-desc-more')).toHaveText('Show less')
    expect(await actionsAt(card)).toEqual(before)
    await card.getByTestId('org-thread-desc-more').click()
    await card.scrollIntoViewIfNeeded()
    await shot(card, 'threads-only')
  } finally {
    await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: false })
  }
  expect(errors).toEqual([])
})

test('the card above the chat: folded as before, the clamp in place, the chat never moves', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, [...ON, 'top_thread'])
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  // The Threads beside the chat would draw them there instead of the top.
  const chip = panel.getByTestId('session-threads-chip')
  if (await chip.isVisible().catch(() => false) && (await chip.getAttribute('aria-pressed')) === 'true') await chip.click()
  const top = panel.getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-thread-id', /th-/, { timeout: 30_000 })
  for (let i = 0; i < 5 && (await top.getAttribute('data-thread-id')) !== T.long; i++) await top.getByTestId('top-thread-next').click()
  await expect(top).toHaveAttribute('data-thread-id', T.long)
  const card = top.getByTestId('org-thread')
  const desc = card.getByTestId('org-thread-desc')
  const more = card.getByTestId('org-thread-desc-more')
  await expect(card.getByTestId('org-thread-title')).toHaveText(SUBJECT_LONG)
  await expect(desc).toHaveClass(/is-folded/)
  await expect(more).toHaveText(/^Show all \(\d+ more lines\)$/)

  /** Where the chat under the top stands, and what of the card is cut with no way to reach it. */
  const look = () => panel.evaluate((p) => {
    const msgs = p.querySelectorAll<HTMLElement>('.session-panel-body .session-msg')
    const last = msgs[msgs.length - 1]
    const topEl = p.querySelector<HTMLElement>('[data-testid="session-top"]') ?? p.querySelector<HTMLElement>('[data-testid="top-thread"]')!
    const card = p.querySelector<HTMLElement>('[data-testid="top-thread"] [data-testid="org-thread"]')!
    // A block hiding words below its end with no scroll of its own; the reply box while cut is revealed by Show all.
    const hidden = [card, ...card.querySelectorAll<HTMLElement>('*')].filter((el) => {
      const s = getComputedStyle(el)
      if (s.display === 'none' || el.scrollHeight <= el.clientHeight + 1) return false
      if (s.overflowY === 'auto' || s.overflowY === 'scroll' || s.overflowY === 'visible') return false
      return !el.matches('.org-thread-desc.is-folded')
    }).map((el) => `${el.className || el.tagName}`)
    return {
      chat: last ? Math.round(last.getBoundingClientRect().top) : null,
      top: Math.round(topEl.getBoundingClientRect().height),
      box: Math.round(p.querySelector<HTMLElement>('[data-testid="org-thread-desc"]')!.getBoundingClientRect().height),
      topRunsOver: topEl.scrollHeight > topEl.clientHeight + 1,
      room: topEl.dataset.room ?? null,
      hidden,
    }
  })
  const before = await look()
  console.log('chat top, cut', JSON.stringify(before))
  expect(before.hidden).toEqual([])
  expect(before.topRunsOver).toBe(false)
  expect(before.box).toBeGreaterThan(40)
  // The earlier note under the box, never behind Show all: with the card's entries (phase 2) the
  // top's room scrolls the entries' list, and the note is in it, under the cut box.
  await card.getByTestId('org-thread-previous-toggle').click()
  const note = card.getByTestId('org-thread-earlier')
  await expect(note).toHaveText(`Earlier on this card: ${EARLIER}`)
  await note.scrollIntoViewIfNeeded()
  // Opened, it is in the list's own scroll under the answer (the top's room may hold less than all of it).
  await expect(note).toBeInViewport()
  const underBox = async () => Math.round((await note.boundingBox())!.y - (await desc.boundingBox())!.y)
  const noteAt = await underBox()
  await shot(panel.getByTestId('top-thread'), 'chat-top-clamped')

  // Show all: the same box, scrolling inside; the chat under it stays where it was.
  await more.click()
  await expect(more).toHaveText('Show less')
  await expect(desc).toHaveClass(/is-whole/)
  const open = await look()
  expect(open).toMatchObject({ chat: before.chat, top: before.top, box: before.box, topRunsOver: false, hidden: [] })
  expect(await underBox()).toBe(noteAt)
  // The wheel over the part of the box the entries' list shows (the list scrolls around it in the top).
  const seen = await desc.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const list = el.closest('[data-testid="org-thread-entries"]')?.getBoundingClientRect() ?? r
    const top = Math.max(r.top, list.top)
    const bottom = Math.min(r.bottom, list.bottom)
    return { x: r.left + r.width / 2, y: (top + bottom) / 2 }
  })
  await page.mouse.move(seen.x, seen.y)
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 400)
  await expect.poll(() => desc.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 2)).toBe(true)
  // Its last words are reachable inside the box.
  const tail = desc.getByText('The south field gates swing in the wind', { exact: false })
  const [tBox, boxNow] = [(await tail.boundingBox())!, (await desc.boundingBox())!]
  expect(tBox.y + tBox.height).toBeLessThanOrEqual(boxNow.y + boxNow.height + 2)
  expect((await look()).chat).toBe(before.chat)
  await shot(panel.getByTestId('top-thread'), 'chat-top-expanded')

  // Show less: back to its top and cut, the chat still where it was.
  await more.click()
  await expect(more).toHaveText(/^Show all/)
  expect(await desc.evaluate((el) => el.scrollTop)).toBe(0)
  expect(await look()).toMatchObject({ chat: before.chat, top: before.top, box: before.box, hidden: [] })

  // Folded by the top's x: its one line, as before (the count and Show, no card words).
  await top.getByTestId('top-thread-hide').click()
  const line = panel.getByTestId('top-thread-show')
  await expect(line).toBeVisible()
  expect(((await line.textContent()) ?? '').replace(/\s+/g, ' ').trim()).toMatch(/^\d+ threads?( \([^)]*\))? · Show$/)
  await expect(panel.getByTestId('top-thread').getByTestId('org-thread-desc')).toHaveCount(0)
  await line.click()
  await expect(panel.getByTestId('top-thread').getByTestId('org-thread')).toBeVisible()
  expect(errors).toEqual([])
})

// Off, and on with only the experiment's own switch (no card lines, no one matter): the reply card is not in force.
for (const [name, on, off] of [['the switch off', [], [FLAG]], ['only threads_reply_is_card on', [FLAG], ['threads_reply_tag', 'threads_one_matter']]] as const) {
  test(`${name}: the card as before`, async ({ page }) => {
    await isolateUiPrefs(page)
    await pinPageFlags(page, on, off)
    await loadHome(page)
    await openLead(page)
    const card = cardIn(page.getByTestId('org-rail'), T.long)
    await expect(card.getByTestId('org-thread-reply')).toBeVisible({ timeout: 30_000 })
    await expect(card.getByTestId('org-thread-latest')).toHaveCount(0)
    await expect(card.getByTestId('org-thread-asked')).toHaveCount(0)
    await expect(card.getByTestId('org-thread-desc')).toHaveCount(0)
    // The earlier note only inside the reply, once, as before.
    await expect(card.getByTestId('org-thread-earlier')).toHaveCount(0)
    await expect(card.getByTestId('org-thread-reply')).toContainText(EARLIER)
    await expect(card.getByText(EARLIER, { exact: false })).toHaveCount(1)
    // The summary whole, never cut.
    const r = await card.getByTestId('org-thread-reply').evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }))
    expect(r.sh).toBeLessThanOrEqual(r.ch + 1)
  })
}
