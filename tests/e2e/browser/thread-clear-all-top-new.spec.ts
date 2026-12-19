/**
 * "Clear all" at the top of the new Threads screen (experiments threads_request_view and
 * threads_ack_clear; web/src/components/org/OrgRequestView.tsx, request-view-clear.tsx,
 * ThreadListBar.tsx). The Threads list's own walk is thread-clear-all-top.spec.ts. Invented garden data.
 *
 *  1. a list too short to scroll: the row's room is there from the start, the list's first row, empty;
 *     the card he acknowledges stands where it stood as the key comes, and the cards that stay as it goes;
 *  2. a list that scrolls: with a card greyed the row stays at the top of the pane's scroller, marked
 *     as the list's bar, its key the top thing at its place, an edge under it only then;
 *  3. an old card (a thread from a task below) and two request cards greyed: the key reads "Clear all
 *     (3)", the old card's own Clear all names the same three, one press lets all three go, the key
 *     goes and the focus is on the first card that stays in his view;
 *  4. 390 px wide and dark: nothing of the screen is wider than its pane, the row and its key inside it.
 * Pictures go to CLEAR_OUT. Condition waits only. Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, preparePage, type View } from './thread-leave-stay-helpers'
import { placeAfter } from './thread-clear-all-top-helpers'
import { fetchWholeThreads } from './threads-whole-answer'
import { CLEAR_ALL_WORD, clearAllName } from '../../../web/src/components/org/stay-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden plots ${STAMP}`
const PROJECT_SHORT = `Garden frames ${STAMP}`
const OUT = process.env.CLEAR_OUT ?? 'test-results/thread-clear-all-top'
/** The new screen with Clear all on; the old cards among its groups grey in place too (threads_ack_stays). */
const FLAGS = ['threads_one_card', 'threads_reply_is_card', 'threads_request_view', 'threads_ack_clear', 'threads_ack_stays', 'threads_pop_up']
const OFF = ['threads_box_input', 'threads_sweep', 'threads_layers']
/** What the server itself reads here: the stored requests and their Acknowledge. */
const SERVER_ON = { threads_requests: true, threads_reply_is_card: true, threads_one_card: true, threads_ack_stays: true, threads_pop_up: true }

const hx = (n: number) => n.toString(16).padStart(12, '0')
/** The lead's list, long enough to scroll: updates he has not read, each a reply card with its own Acknowledge, and one he has read. */
const P = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `th-${hx(0xc5a0 + n)}`)
const READ = `th-${hx(0xc5e1)}`
/** A thread of a task below, popped up on the lead's list: drawn with its old card among the groups. */
const BELOW = `th-${hx(0xc5b1)}`
/** The short list's lead: two updates. */
const S = [1, 2].map((n) => `th-${hx(0xc6a0 + n)}`)
const PLOTS = ['Plot one', 'Plot two', 'Plot three', 'Plot four', 'Plot five', 'Plot six', 'Plot seven', 'Plot eight']

const made: string[] = []
const lead = { task: '', below: '' }
const leadShort = { task: '' }
let home = ''
let releaseServer: RestoreServerFlags | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const reply = (name: string, minAgo: number, kind: string, text: string, more: Record<string, unknown> = {}) => ({ name, at: at(minAgo), filedAt: at(minAgo), kind, text, from: 'answer', ...more })
/** A thread of the new screen: one request, one update of the node he has not read (or has: `read`). */
const request1 = (id: string, title: string, tno: number, req: number, minAgo: number, text: string, read = false) => ({
  id, title: `${title} ${STAMP}`, titled: true, state: read ? 'pending' : 'answered', tno, createdAt: at(minAgo + 40), updatedAt: at(minAgo),
  messages: [{ id: `tm-${id.slice(3)}`, at: at(minAgo + 40), text: `What about ${title.toLowerCase()}?`, via: 'chat', readsNothing: true, req, round: 'A',
    replies: [reply('A1', minAgo, read ? 'answer' : 'update', text, read ? { acted: { at: at(minAgo - 1), how: 'ack' } } : {})] }],
})
const fileOf = (task: string) => `${home}/org/threads/${task}.json`
const threadsOf = async (request: APIRequestContext, task: string) =>
  ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads ?? []

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  home = walnutHome
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  // The lead: its requests and replies stored, seeded before its first read.
  lead.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig the plots ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(lead.below)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  fs.writeFileSync(fileOf(lead.task), JSON.stringify({ version: 1, taskId: lead.task, threads: [
    ...P.map((id, i) => request1(id, PLOTS[i]!, 41 + i, 91 + i, 20 - i, `${PLOTS[i]} is dug over to a spade's depth and raked level. The stones went to the path, the turf to the compost bay, and the edging boards are back in.`)),
    request1(READ, 'The shed roof', 59, 109, 60, 'The felt is torn; the roofer comes on Friday.', true),
  ] }))
  await expect.poll(async () => (await threadsOf(request, lead.task)).some((t) => t.id === P[0]), { timeout: 30_000 }).toBe(true)
  // The short list's lead.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Mend the frames ${STAMP}`, project: PROJECT_SHORT, source: 'local' })).task.id)
  leadShort.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT_SHORT })).task.id
  made.push(leadShort.task)
  fs.writeFileSync(fileOf(leadShort.task), JSON.stringify({ version: 1, taskId: leadShort.task, threads: [
    request1(S[0]!, 'The cold frame', 61, 111, 8, 'It is mended: a new pane and two hinges.'),
    request1(S[1]!, 'The seed trays', 62, 112, 6, 'They are washed and stacked by the door.'),
  ] }))
  await expect.poll(async () => (await threadsOf(request, leadShort.task)).some((t) => t.id === S[0]), { timeout: 30_000 }).toBe(true)
  fs.mkdirSync(OUT, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

const rail = (p: Page) => p.getByTestId('org-rail')
const scroller = (p: Page) => p.locator(`${RAIL} .org-rail-body`)
const boxOf = async (l: Locator) => (await l.boundingBox())!

/** The lead's Threads on the Org page: the new screen's list. */
async function openList(p: Page, v: View, project: string): Promise<Locator> {
  await preparePage(p, v, FLAGS, OFF)
  await loadHome(p)
  await p.getByTestId('sidebar-org').click()
  await expect(p.getByTestId('org-page')).toBeVisible()
  const rowKey = `project:${project.trim().toLowerCase()}`
  await p.locator(`[data-testid="org-channel"][data-key="${rowKey}"]`).click()
  const detail = p.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const view = rail(p).locator('[data-testid="org-requests"][data-view="list"]')
  await expect(view).toBeVisible({ timeout: 30_000 })
  // The list drawn whole: "Show in chat" comes under his words once the lead's chat is on screen, a line more in
  // every thread (a place read before it is not the place he presses at); then its height held for 30 frames.
  await expect(view.getByTestId('org-request-in-chat').first()).toBeVisible({ timeout: 60_000 })
  await view.evaluate((el) => new Promise<void>((done) => {
    let height = -1, held = 0
    const tick = () => { const now = el.scrollHeight; held = now === height ? held + 1 : 0; height = now; if (held >= 30) done(); else requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  }))
  return view
}
const reply1 = (view: Locator, id: string) => view.locator(`[data-testid="org-request-thread"][data-thread-id="${id}"] [data-testid="org-request-card"][data-name="A1"]`).first()
/** His Acknowledge on the thread's reply card, its write answered, the card greyed. */
async function press(p: Page, view: Locator, id: string): Promise<void> {
  const c = reply1(view, id)
  await expect(c).toBeVisible({ timeout: 30_000 })
  const answered = p.waitForResponse((q) => q.request().method() === 'PATCH' && q.url().includes(id), { timeout: 30_000 })
  await c.getByTestId('org-request-ack').click()
  expect((await answered).status()).toBe(200)
  await expect(c).toHaveAttribute('data-ack-stay-box', '', { timeout: 30_000 })
}
/** A picture of the rail, at most 1280 px wide, the pointer out of the way. */
async function shot(p: Page, name: string): Promise<void> {
  await p.mouse.move(0, 0)
  await framesDrawn(p, 6)
  const r = await boxOf(rail(p))
  const vp = p.viewportSize()!
  const x = Math.max(0, r.x), y = Math.max(0, r.y)
  await p.screenshot({ path: `${OUT}/${name}.png`, clip: { x, y, width: Math.min(1280, r.x + r.width - x, vp.width - x), height: Math.min(r.y + r.height - y, vp.height - y) } })
}
/**
 * Where the focus is, and where it belongs once the key left: on what takes the focus (a card's key, an
 * old card's head) in the first card of the screen that stays (not greyed, no copy) with it whole in the
 * scroller's view, below the bar.
 */
const focusNow = (p: Page) => p.evaluate((sel) => {
  const list = document.querySelector(`${sel} [data-testid="org-requests"]`)!
  const box = document.querySelector(`${sel} .org-rail-body`)!.getBoundingClientRect()
  const floor = Math.max(box.top, list.querySelector(':scope > [data-thread-list-bar]')?.getBoundingClientRect().bottom ?? box.top)
  const HEAD = '[data-testid="org-request-ack"], [data-testid="org-answer-option"], [data-testid="org-request-reply-key"], [data-testid="org-thread-head"]'
  const heads = Array.from(list.querySelectorAll<HTMLElement>('[data-testid="org-request-card"], [data-testid="org-request-decision"], [data-testid="org-thread"]'))
    .filter((c) => !c.hasAttribute('data-copy') && !c.hasAttribute('data-ack-stay') && !c.hasAttribute('data-ack-stay-box') && !c.closest('[data-testid="thread-leaving"]'))
    .map((c) => c.querySelector<HTMLElement>(HEAD))
    .filter((h): h is HTMLElement => !!h)
  const seen = heads.find((h) => { const r = h.getBoundingClientRect(); return r.height > 0 && r.top >= floor && r.bottom <= box.bottom })
  const a = document.activeElement as HTMLElement | null
  const thread = (el: HTMLElement | null | undefined) => el?.closest<HTMLElement>('[data-thread-id]')?.dataset.threadId ?? null
  return { on: a?.getAttribute('data-testid') ?? null, thread: thread(a), first: thread(seen), same: !!a && a === seen }
}, RAIL)

// ── 1. A list too short to scroll ──────────────────────────────────────────────────────────────────────

test('a list too short to scroll: the row keeps its room from the start, and no card moves as the key comes and goes', async ({ page: p }) => {
  const view = await openList(p, { width: 1280, height: 900, theme: 'light' }, PROJECT_SHORT)
  const [pressed, other] = [S[0]!, S[1]!]
  await expect(reply1(view, pressed)).toBeVisible({ timeout: 30_000 })
  await expect(reply1(view, other)).toBeVisible({ timeout: 30_000 })
  await framesDrawn(p, 8)
  expect(await scroller(p).evaluate((el) => el.scrollHeight - el.clientHeight), 'the list does not scroll').toBeLessThanOrEqual(0)
  // The row's room, kept from the start: the list's first row, empty, not the list's bar.
  const row = view.locator('.thread-list-bar')
  await expect.soft(row, 'the row keeps its room with nothing greyed').toHaveCount(1)
  await expect(view.locator('[data-thread-list-bar]')).toHaveCount(0)
  await expect(view.getByTestId('thread-list-clear')).toHaveCount(0)
  expect.soft(await view.evaluate((el) => el.firstElementChild?.getAttribute('data-testid') ?? null), 'the row\'s room is the list\'s first row').toBe('thread-list-bar-room')
  await shot(p, 'new-screen-short-1-before')
  // Every frame for 4.5 s from his press, the pointer left on it (the QA walk of 2026-12-16 saw a card of a
  // list that cannot scroll go down 1.5 to 3 s after the press, so a place read at once says nothing).
  const cardOf = (id: string) => `${RAIL} [data-testid="org-request-thread"][data-thread-id="${id}"] [data-testid="org-request-card"][data-name="A1"]`
  const came = await placeAfter(p, { pressed: cardOf(pressed), other: cardOf(other) }, () => press(p, view, pressed))
  const key = view.getByTestId('thread-list-clear')
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  console.log(`clear-all-top-new: short list, 4.5 s from the press: the pressed card stood at ${came.of.pressed!.top} and moved at most ${came.of.pressed!.moved} px (first at ${came.of.pressed!.at ?? 'no'} ms); the other card at ${came.of.other!.top}, at most ${came.of.other!.moved} px (first at ${came.of.other!.at ?? 'no'} ms); the list's scroll (ms: px): ${came.scroll}`)
  expect(came.of.pressed!.moved, 'the card he pressed keeps its place as the key comes (px, every frame for 4.5 s)').toBeLessThanOrEqual(2)
  expect(came.of.other!.moved, 'the other card keeps its place as the key comes (px, every frame for 4.5 s)').toBeLessThanOrEqual(2)
  await expect(view.locator('[data-thread-list-bar]')).toHaveCount(1)
  await shot(p, 'new-screen-short-2-after-acknowledge')
  // The press, by Enter on the key: the grey goes, the key goes, the row's room stays, nothing moves for it,
  // and the focus is on the first card that stays in his view.
  await key.focus()
  const went = await placeAfter(p, { other: cardOf(other) }, () => p.keyboard.press('Enter'))
  await expect(view.locator('[data-ack-stay-box]')).toHaveCount(0, { timeout: 30_000 })
  await expect(view.getByTestId('thread-list-clear')).toHaveCount(0)
  await expect(view.locator('[data-thread-list-bar]')).toHaveCount(0)
  await expect(row).toHaveCount(1)
  console.log(`clear-all-top-new: short list, 4.5 s from the clear: the other card stood at ${went.of.other!.top} and moved at most ${went.of.other!.moved} px (first at ${went.of.other!.at ?? 'no'} ms); the list's scroll (ms: px): ${went.scroll}`)
  expect(went.of.other!.moved, 'the card that stays keeps its place as the key goes (px, every frame for 4.5 s)').toBeLessThanOrEqual(2)
  expect(Math.abs(went.of.other!.top! - came.of.other!.top!), 'the card that stays stands where it stood before his press').toBeLessThanOrEqual(2)
  const f = await focusNow(p)
  console.log(`clear-all-top-new: short list, Enter on the key: the focus is on ${f.on} of ${f.thread} (the first card that stays in view: ${f.first})`)
  expect(f.same, 'Enter: the focus is on the first card that stays in his view').toBe(true)
})

// ── 2. A list that scrolls ─────────────────────────────────────────────────────────────────────────────

test('a list that scrolls: with a card greyed the row stays at the top of the pane, marked as the list\'s bar', async ({ page: p }) => {
  const view = await openList(p, { width: 1280, height: 700, theme: 'light' }, PROJECT)
  await expect(reply1(view, P[0]!)).toBeVisible({ timeout: 30_000 })
  await framesDrawn(p, 8)
  expect(await scroller(p).evaluate((el) => el.scrollHeight - el.clientHeight), 'the list scrolls').toBeGreaterThan(400)
  await reply1(view, P[0]!).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await press(p, view, P[0]!)
  const key = view.getByTestId('thread-list-clear')
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  const row = view.locator('.thread-list-bar')
  // At rest, the list at its top: the row in its own place, no edge under it.
  await scroller(p).evaluate((el) => { el.scrollTop = 0 })
  await framesDrawn(p, 6)
  await expect(row).not.toHaveAttribute('data-stuck', '')
  // Scrolled: the row is at the top of the pane's scroller, over the cards, its key the top thing at its place.
  await scroller(p).evaluate((el) => { el.scrollTop = 320 })
  await framesDrawn(p, 8)
  const b = await boxOf(row), s = await boxOf(scroller(p))
  console.log(`clear-all-top-new: scrolled 320 px, the row's top is ${b.y - s.y} px from the scroller's top`)
  expect(Math.abs(b.y - s.y), 'the row is at the top of the pane\'s scroller').toBeLessThanOrEqual(1)
  await expect(row).toHaveAttribute('data-thread-list-bar', '')
  expect(await row.evaluate((el) => getComputedStyle(el).position)).toBe('sticky')
  await expect(row, 'cards are scrolled under it: an edge at its bottom').toHaveAttribute('data-stuck', '')
  await expect(key).toBeVisible()
  expect(await key.evaluate((el) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el }), 'the key is the top thing at its place').toBe(true)
  // The one lookup of what covers the list's top finds it: a direct child of the list's root.
  expect(await view.evaluate((el) => Array.from(el.children).filter((c) => c.hasAttribute('data-thread-list-bar')).length)).toBe(1)
  await shot(p, 'new-screen-scrolled-row-at-top')
  await key.click()
  await expect(view.locator('[data-ack-stay-box]')).toHaveCount(0, { timeout: 30_000 })
  await expect(view.getByTestId('thread-list-clear')).toHaveCount(0)
})

// ── 3. An old card and two request cards ───────────────────────────────────────────────────────────────

test('an old card and two request cards greyed: the key reads "Clear all (3)", one press lets all three go, the focus is on the first card that stays in view', async ({ page: p }) => {
  // The lead's Threads as the server sends them, with a thread of the task below popped up here (its old card, with its fold key).
  // Its times are read once: the same thread in every answer, as the server sends it. Times taken anew in
  // each answer moved its needsAt on, news on it (ack-stay-draw.ts: its readBase grew), so a refetch that
  // came after his × ended the card's grey and it was never greyed for the Clear all (about 1 run in 6).
  const popped = {
    id: BELOW, title: `Pallet wood ${STAMP}`, titled: true, state: 'needs', createdAt: at(15), updatedAt: at(2), needsAt: at(2), owner: { task_id: lead.below, title: `Dig the plots ${STAMP}` },
    reply: 'Use the pallet wood for the bays?', ask: 'Use the pallet wood for the bays?', options: [{ id: 'o-yes', label: 'Yes', recommended: true }, { id: 'o-no', label: 'No' }],
    messages: [{ id: `tm-${BELOW.slice(3, 11)}`, at: at(15), text: 'Pallet wood?', via: 'chat' }],
  }
  await p.route(`**/api/v1/tasks/${lead.task}/threads*`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    // The server's whole list every time (threads-whole-answer.ts): a rewrite under an "unchanged" answer is never drawn.
    const res = await fetchWholeThreads(route)
    const body = await res.json() as { threads?: unknown[] }
    return route.fulfill({ response: res, json: { ...body, threads: [...(body.threads ?? []), popped] } })
  })
  // A tall window: the old card and the two request cards under it are in one view.
  const view = await openList(p, { width: 1280, height: 1300, theme: 'light' }, PROJECT)
  const old = view.locator(`[data-testid="org-request-old"] [data-testid="org-thread"][data-thread-id="${BELOW}"]`)
  await expect(old).toBeVisible({ timeout: 30_000 })
  const key = view.getByTestId('thread-list-clear')
  // The list's first two request cards (the newest), then the old card (its x greys it in place: nothing is written for it).
  await press(p, view, P[7]!)
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  await press(p, view, P[6]!)
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (2)`)
  await old.getByTestId('org-thread-close').first().click()
  await expect(old).toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
  await framesDrawn(p, 8)
  const greyed = await view.evaluate((el) => el.querySelectorAll('[data-testid="org-request-card"][data-ack-stay-box], [data-testid="org-thread"][data-ack-stay]:not([data-copy])').length)
  console.log(`clear-all-top-new: ${greyed} cards greyed, the key reads "${await key.textContent()}"`)
  expect(greyed).toBe(3)
  // Soft: a count that is short still lets the press and the focus after it be read.
  await expect.soft(key, 'the key counts every greyed card of the screen').toHaveText(`${CLEAR_ALL_WORD} (3)`, { timeout: 5_000 })
  await expect.soft(key).toHaveAccessibleName(clearAllName(3), { timeout: 5_000 })
  // The old card's own Clear all is the same one: it names the same three.
  await expect.soft(old.getByTestId('thread-ack-stay-clear').first()).toHaveAccessibleName(clearAllName(3), { timeout: 5_000 })
  await scroller(p).evaluate((el) => { el.scrollTop = 0 })
  await shot(p, 'new-screen-old-card-and-two-greyed')
  // One press: every greyed card of the screen goes, the key goes.
  await key.click()
  await expect(view.locator('[data-testid="org-request-card"][data-ack-stay-box]')).toHaveCount(0, { timeout: 30_000 })
  await expect.soft(view.locator('[data-testid="org-thread"][data-ack-stay]:not([data-copy])'), 'the old card is greyed no more').toHaveCount(0, { timeout: 15_000 })
  await expect(view.getByTestId('thread-list-clear')).toHaveCount(0)
  await expect(view.locator('[data-thread-list-bar]')).toHaveCount(0)
  // The focus: on the first card that stays in his view, never the page.
  await expect.poll(async () => (await focusNow(p)).same, { timeout: 15_000 }).toBe(true).catch(() => {})
  const f = await focusNow(p)
  console.log(`clear-all-top-new: after the press the focus is on ${f.on} of ${f.thread}; the first card that stays in view is of ${f.first}`)
  expect(f.first, 'a card that stays is in view').not.toBeNull()
  expect(f.same, 'the focus is on the first card that stays in his view').toBe(true)
  expect(f.on, 'the focus is on a key of a card, or an old card\'s head').toMatch(/^org-(request-ack|answer-option|request-reply-key|thread-head)$/)
  await shot(p, 'new-screen-after-clear')
})

// ── 4. Narrow and dark ─────────────────────────────────────────────────────────────────────────────────

test('390 px wide and dark: nothing of the screen is wider than its pane, the row and its key inside it', async ({ page: p }) => {
  // The page opened wide (its sidebar leads to the node), then narrowed.
  const view = await openList(p, { width: 1280, height: 844, theme: 'dark' }, PROJECT)
  await expect(reply1(view, P[3]!)).toBeVisible({ timeout: 30_000 })
  await p.setViewportSize({ width: 390, height: 844 })
  await framesDrawn(p, 10)
  await reply1(view, P[3]!).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await press(p, view, P[3]!)
  const key = view.getByTestId('thread-list-clear')
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  await expect(key).toBeVisible()
  const wide = async () => view.evaluate((el) => {
    const pane = el.parentElement!
    const edge = pane.getBoundingClientRect().right
    const past = Array.from(el.querySelectorAll<HTMLElement>('*')).filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > edge + 0.5 }).map((x) => x.dataset.testid ?? x.className).slice(0, 8)
    return { pane: pane.scrollWidth - pane.clientWidth, root: el.scrollWidth - el.clientWidth, overflowX: getComputedStyle(el).overflowX, past }
  })
  const top = await wide()
  await scroller(p).evaluate((el) => { el.scrollTop = el.scrollHeight })
  await framesDrawn(p, 6)
  const end = await wide()
  console.log(`clear-all-top-new: 390 px: ${JSON.stringify(top)} at the top, ${JSON.stringify(end)} at the end`)
  for (const w of [top, end]) {
    expect(w.pane, 'the pane does not scroll sideways').toBeLessThanOrEqual(1)
    expect(w.root, 'nothing in the list is wider than the list').toBeLessThanOrEqual(1)
    expect(w.past, 'nothing is drawn past the pane\'s right edge').toEqual([])
  }
  expect.soft(top.overflowX, 'the list clips its sides without becoming a scroll box').toBe('clip')
  const r = await boxOf(view.locator('.thread-list-bar')), k = await boxOf(key)
  expect(r.x, 'the row: left edge').toBeGreaterThanOrEqual(0)
  expect(r.x + r.width, 'the row: right edge').toBeLessThanOrEqual(390)
  expect(k.x + k.width, 'the key is at the row\'s right').toBeGreaterThanOrEqual(r.x + r.width - 12)
  expect(k.x + k.width, 'the key is inside the row').toBeLessThanOrEqual(r.x + r.width + 0.5)
  // Scrolled to the end, the row is still at the top of the pane.
  const s = await boxOf(scroller(p)), b = await boxOf(view.locator('.thread-list-bar'))
  expect.soft(Math.abs(b.y - s.y), 'the row is at the top of the pane\'s scroller').toBeLessThanOrEqual(1)
  await p.mouse.move(0, 0)
  await framesDrawn(p, 6)
  await p.screenshot({ path: `${OUT}/new-screen-390-dark.png` })
  await key.click()
  await expect(view.locator('[data-ack-stay-box]')).toHaveCount(0, { timeout: 30_000 })
  await expect(view.getByTestId('thread-list-clear')).toHaveCount(0)
})
