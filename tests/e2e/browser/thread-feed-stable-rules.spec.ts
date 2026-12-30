/**
 * Where a new card lands in a Threads list that keeps still (experiment threads_feed_stable,
 * web/src/components/org/useFeedHold.ts, FeedDots.tsx), one case per rule, on small lists of
 * invented garden data (the feed probe, thread-feed-stable.spec.ts, is the matrix):
 *
 * A card enters its list by the list's order, newest change first (core/org/thread-view.ts
 * orderedForHim): a new card is first of its list, an older one that comes into it stands by its age.
 *
 *  - R1, the review's list: a task's Threads pane with three answered cards and "2 in progress" open,
 *    the in-progress list starting mid-view; a new card in progress arrives and waits behind ONE dot
 *    at its place (before the list's first card), no card he sees moves, the dot adds no layout; a
 *    click lands it there, first of its list, and Enter on the next one does too;
 *  - R2: an open card is put aside from another screen until later than the one snoozed card: its
 *    place is last of the snoozed list, in view with nothing below it: it lands at once, no dot;
 *  - what he sees is his anchor wherever he is (on 2026-12-23 a new card at the very top pushed away
 *    the card being written in: a new card may not move a thread that is in view, so it waits behind
 *    a dot until a click, and is drawn at once only where its place is out of view; the
 *    rule that drew a new card in view at the very top, web/src/components/org/shows-new-at-top.ts,
 *    is off). So R3, a Needs you card arrives in a grouped list, moves nothing he sees and shows a
 *    dot. Where its place is above every row he sees (no Needs you group yet; the list scrolled
 *    down; the plain list) it is drawn above the view and the top dot shows, whose click goes to
 *    it. Where Needs you stands at the top (one group for what he decides and what he reads,
 *    2026-12-23) its place is under that group's head, among the rows he sees: it waits behind a dot
 *    there until his click. The cases: at the very top, typing in no field (the first card for him,
 *    then a second one); scrolled down; at the very top while he types in a card's field; after he
 *    typed in a card and clicked in the chat beside the list; after his Send in the card he wrote
 *    in; at the very top with the pointer on the second card, where the first card growing as it is
 *    written moves nothing either;
 *  - a drawn card keeps its place for the whole visit: new content from another screen places no
 *    card again while he types, on his return to the window, between the press that leaves his
 *    field and its end, after that press has ended, nor at his scroll down and back to the top;
 *  - a waiting card stays behind its dot until his click, or until its place has left his view: his
 *    return to the window (the page hidden then shown, the window blurred then focused) lands
 *    nothing and moves nothing, typing or not; the end of his typing lands nothing either;
 *  - while he is away the node answers a card he sees that waited on his decision: at his return
 *    every card he sees stands where it stood and that card is still drawn in its place;
 *  - two cards waiting in two sections (the snoozed list and the in-progress list): two dots;
 *  - a waiting card closed from another screen before it lands: its dot goes, nothing moves;
 *  - a jump to a waiting card (a card's parent button to it): it lands and comes into view.
 *  - his own move: a card he pressed Unsnooze on lands at once at its new place among the cards he
 *    sees, with no dot (his writes are known in the page's client, api/own-thread-writes.ts); the
 *    same move made from another screen still waits behind its dot.
 * STILLS_OUT=<dir>: stills of R1 and R3 (the dot at its place, the dot at the top edge at the very top and scrolled down). Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { awayAndBack } from './away-and-back'
import { STAMP, call, longReply, nodeThread, sel, type Node } from './threads-hold-changes'
import { keepSocket, settled } from './threads-hold-page'
import { framesDrawn } from './thread-close-motion-helpers'
import { HELD_DOT, TOP_DOT } from './thread-feed-stable-changes'
import { discoverBrowserFixture } from './codex-test-audit'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STILLS = process.env.STILLS_OUT
const DARK = process.env.STILLS_DARK === '1'
const PROJECT = `Orchard rules ${STAMP}`
const FLAGS = ['threads_card_boxes', 'threads_reply_is_card', 'threads_close_motion', 'threads_fold_by_state', 'threads_close_settled', 'threads_done_group', 'threads_card_stream',
  'threads_layers', 'threads_one_matter', 'threads_modes', 'task_threads', 'threads_pop_up', 'letters_as_threads', 'top_thread', 'reply_thread_line', 'ack_means_known', 'threads_one_card', 'brief_off',
  'org_leaders', 'quiet_rail', 'topics', 'threads_feed_stable',
  // Where he clears greyed things himself, a move's line goes by no clock (OrgThreadsByState MoveNote `kept`).
  'threads_ack_clear']
// threads_feed_stable on the server too, as he has it.
const SERVER_FLAGS = ['threads_layers', 'task_threads', 'letters_as_threads', 'reply_thread_line', 'org_leaders', 'threads_modes', 'threads_one_matter', 'threads_feed_stable']
const TOLERANCE = 2
let releaseServer: RestoreServerFlags | null = null
const made: string[] = []
let cwd = ''
let lead: Node = { task: '', sid: '' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(10 * 60_000)
test.use({ viewport: DARK ? { width: 800, height: 900 } : { width: 1440, height: 900 }, colorScheme: DARK ? 'dark' : 'light' })

async function taskNode(request: APIRequestContext, title: string): Promise<Node> {
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `${title} ${STAMP}`, project: PROJECT, source: 'local' })
  made.push(task.id)
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  return { task: task.id, sid }
}
const pending = async (request: APIRequestContext, node: Node) => { const id = await nodeThread(request, node); await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${id}`, { state: 'pending' }, node.sid); return id }
/** A card in progress: its task works on it. One that waits (`pending`) is a timed snooze since 2026-12-24 (900176bcba), in the list of the snoozed. */
const atWork = (request: APIRequestContext, node: Node) => nodeThread(request, node, 'working')
const ackHim = (request: APIRequestContext, node: Node, id: string) => call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${id}`, { close: 'acked' })

async function prepare(page: Page, off: string[] = []): Promise<void> {
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS, off)
  await keepSocket(page)
}
/**
 * A task's Threads pane beside its chat, its in-progress list opened when it has one. The plain list:
 * with threads_fold_by_state on the pane groups by state as the Org page does (thread-list-place.ts),
 * so the plain list's rules are read with that switch off, where it is still drawn; the groups' rules
 * are read on the Threads only view below.
 */
async function openPane(page: Page, node: Node, opts: { inProgress?: boolean } = {}): Promise<string> {
  await prepare(page, ['threads_fold_by_state'])
  await seedColumns(page, [node.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${node.sid}"]`)
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const box = `.main-page-session-column .session-panel[data-session-id="${node.sid}"] .session-threads-body`
  await expect(page.locator(`${box} [data-testid="org-thread"]:not([data-copy])`).first()).toBeVisible({ timeout: 30_000 })
  if (opts.inProgress) {
    const fold = page.locator(`${box} [data-testid="org-threads-hidden"]`)
    if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click()
    await expect(page.locator(`${box} [data-testid="org-thread-list-hidden"]`)).toBeVisible()
  }
  await settled(page, box)
  return box
}
/** The lead's Threads only view (its groups); `waiting`: its Waiting group opened, the only cards of a list with none for him. */
async function openOnly(page: Page, request: APIRequestContext, opts: { waiting?: boolean } = {}): Promise<string> {
  await call(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
  await prepare(page)
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const box = '[data-testid="threads-only-view"]'
  await expect(page.locator(box)).toBeVisible({ timeout: 30_000 })
  if (opts.waiting) {
    const head = page.locator(`${box} [data-testid="org-thread-group"][data-group="waiting"] [data-testid="org-thread-group-head"]`)
    await expect(head).toBeVisible({ timeout: 30_000 })
    if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click()
    await expect(head).toHaveAttribute('aria-expanded', 'true')
  }
  await expect(page.locator(`${box} [data-testid="org-thread"]:not([data-copy])`).first()).toBeVisible({ timeout: 30_000 })
  await settled(page, box)
  return box
}
const topsOf = (page: Page, box: string, ids: string[]) => page.evaluate(({ box, ids }) => ids.map((id) => document.querySelector(`${box} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)?.getBoundingClientRect().top ?? NaN), { box, ids })
const cardIds = (page: Page, sel: string) => page.locator(sel).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.threadId!))
/** The worst move of `ids` over `ms`, read every frame. */
async function worstMove(page: Page, box: string, ids: string[], ms: number): Promise<number> {
  return page.evaluate(({ box, ids, ms }) => new Promise<number>((done) => {
    const at = (id: string) => document.querySelector(`${box} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)?.getBoundingClientRect().top ?? NaN
    const y0 = ids.map(at)
    let worst = 0
    const end = performance.now() + ms
    const tick = () => { ids.forEach((id, k) => { const d = Math.abs(at(id) - y0[k]!); if (Number.isFinite(d)) worst = Math.max(worst, d) }); if (performance.now() < end) requestAnimationFrame(tick); else done(worst) }
    tick()
  }), { box, ids, ms })
}
/** The end of his open cards at 40% of the view (the list scrolled there when it can), the in-progress list below it. */
async function toOpenEnd(page: Page, box: string): Promise<void> {
  await page.locator(box).evaluate((el) => {
    const last = [...el.querySelectorAll<HTMLElement>('[data-show="open"] > [data-testid="org-thread"]')].at(-1)
    if (last) el.scrollTop += last.getBoundingClientRect().bottom - (el.getBoundingClientRect().top + el.clientHeight * 0.4)
  })
  await page.waitForTimeout(300)
}
/** He types in the reply field of card `id`, the caret left in it: nothing is drawn at once then, wherever the list stands. */
async function typeIn(page: Page, box: string, id: string, words: string) {
  const field = page.locator(`${sel(box, id)} [data-testid="reply-composer"] textarea`).first()
  await field.click()
  await page.keyboard.type(words)
  await expect(field).toBeFocused()
  await page.mouse.move(5, 5)
  await settled(page, box)
  return field
}
/** A plain spot of the chat column of session `sid`, outside its Threads pane `box`: no key, no link, no field under it. */
async function chatSpot(page: Page, sid: string, box: string): Promise<{ x: number; y: number }> {
  const panel = `.main-page-session-column .session-panel[data-session-id="${sid}"]`
  const spot = await page.evaluate(({ panel, box }) => {
    const p = document.querySelector(panel)!.getBoundingClientRect()
    const pane = document.querySelector(box)!
    for (let y = p.top + 60; y < Math.min(p.bottom, window.innerHeight) - 20; y += 20) {
      for (let x = p.left + 20; x < p.right - 20; x += 20) {
        const el = document.elementFromPoint(x, y)
        if (!el || !document.querySelector(panel)!.contains(el) || pane.contains(el) || el.closest('[data-testid="org-threads"], .session-threads-body')) continue
        if (el.closest('button, a, textarea, input, select, [role="button"], [contenteditable="true"], [tabindex]')) continue
        return { x, y }
      }
    }
    return null
  }, { panel, box })
  expect(spot, 'a plain spot of the chat beside the list').not.toBeNull()
  return spot!
}
async function still(page: Page, box: string, name: string): Promise<void> {
  if (!STILLS) return
  fs.mkdirSync(STILLS, { recursive: true })
  const b = (await page.locator(box).boundingBox())!
  await page.screenshot({ path: `${STILLS}/${name}${DARK ? '-dark-800' : '-light-1440'}.png`, clip: { x: b.x, y: Math.max(0, b.y), width: Math.min(b.width, 1280), height: Math.min(b.height, 900 - Math.max(0, b.y)) } })
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, Object.fromEntries(SERVER_FLAGS.map((f) => [f, true])))
  cwd = `${fixtureRoot}/projects/walnut`
  made.push((await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the pears ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  const leadId = (await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(leadId)
  await call(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: leadId })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${leadId}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  lead = { task: leadId, sid }
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

test('R1, the review\'s list: a new card waits behind one dot at its place, the cards he sees stay, a click and Enter land it', async ({ page, request }) => {
  const node = await taskNode(request, 'Beds')
  for (let i = 0; i < 3; i++) await nodeThread(request, node, 'answered')
  for (let i = 0; i < 2; i++) await atWork(request, node)
  const box = await openPane(page, node, { inProgress: true })
  // The end of his open cards mid-view: the in-progress list starts in view, with its cards below.
  await toOpenEnd(page, box)
  await page.mouse.move(5, 5)
  // He scrolled down to it (at the very top the same card waits the same way: the R3 cases).
  expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeGreaterThan(1)
  const open = await cardIds(page, `${box} [data-show="open"] > [data-testid="org-thread"]`)
  const inProgress = await cardIds(page, `${box} [data-show="hidden"] > [data-testid="org-thread"]`)
  expect(open).toHaveLength(3)
  expect(inProgress).toHaveLength(2)
  // A new card in progress enters its list first (newest change first): between the fold line and
  // the first in-progress card, both in view.
  const fresh = await atWork(request, node)
  const dot = page.locator(`${box} ${HELD_DOT}[data-ids*="${fresh}"]`)
  await expect(dot).toHaveCount(1, { timeout: 15_000 })
  await settled(page, box)
  expect(await page.locator(sel(box, fresh)).count()).toBe(0)
  // While it waits nothing he sees moves, and the dot adds no layout.
  const before = await topsOf(page, box, [...open, ...inProgress])
  expect(await worstMove(page, box, [...open, ...inProgress], 3_000)).toBeLessThanOrEqual(TOLERANCE)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(1)
  const after = await topsOf(page, box, [...open, ...inProgress])
  after.forEach((y, k) => expect(Math.abs(y - before[k]!)).toBeLessThanOrEqual(TOLERANCE))
  // The dot sits at the place, in view: in the gap between the in-progress fold line and the list's
  // first card, in the middle of the list's width, with that card below it.
  const at = await dot.evaluate((el, { first, box }) => {
    const r = el.getBoundingClientRect()
    const f = document.querySelector(`[data-thread-id="${first}"]:not([data-copy])`)!.getBoundingClientRect()
    const list = document.querySelector(`${box} [data-testid="org-thread-list-hidden"]`)!.getBoundingClientRect()
    const line = document.querySelector(`${box} [data-testid="org-threads-hidden"]`)!.getBoundingClientRect()
    const v = document.querySelector(box)!.getBoundingClientRect()
    return { mid: (r.top + r.bottom) / 2, lineEnd: line.bottom, firstTop: f.top, firstBottom: f.bottom, x: (r.left + r.right) / 2, listX: (list.left + list.right) / 2, viewTop: v.top, viewBottom: Math.min(v.bottom, window.innerHeight) }
  }, { first: inProgress[0]!, box })
  expect(at.mid).toBeGreaterThanOrEqual(at.lineEnd - 1.5)
  expect(at.mid).toBeLessThanOrEqual(at.firstTop + 1.5)
  expect(at.mid).toBeGreaterThan(at.viewTop)
  expect(at.firstTop).toBeLessThan(at.viewBottom)
  expect(Math.abs(at.x - at.listX)).toBeLessThanOrEqual(1.5)
  await expect(dot).toHaveAttribute('aria-label', 'Show new card')
  // The app's hover tip, the same words, on hover and on keyboard focus.
  await dot.hover()
  await expect(page.locator('.wn-tip')).toBeVisible()
  await expect(page.locator('.wn-tip')).toHaveText('Show new card')
  await page.mouse.move(5, 5)
  await expect(page.locator('.wn-tip')).toBeHidden()
  await still(page, box, 'r1-dot-at-place')
  // His click lands it there: first of the cards in progress.
  await dot.click()
  await expect(page.locator(sel(box, fresh))).toHaveCount(1)
  expect(await cardIds(page, `${box} [data-show="hidden"] > [data-testid="org-thread"]`)).toEqual([fresh, ...inProgress])
  expect(await cardIds(page, `${box} [data-show="open"] > [data-testid="org-thread"]`)).toEqual(open)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(0)
  // The next one by the keyboard: focus on the dot, Enter.
  const next = await atWork(request, node)
  const dot2 = page.locator(`${box} ${HELD_DOT}[data-ids*="${next}"]`)
  await expect(dot2).toHaveCount(1, { timeout: 15_000 })
  // A key pressed first makes the focus a keyboard one (:focus-visible), as Tab to it would.
  await page.keyboard.press('Tab')
  await dot2.focus()
  await expect(dot2).toBeFocused()
  await expect(page.locator('.wn-tip')).toHaveText('Show new card')
  await page.keyboard.press('Enter')
  await expect(page.locator(sel(box, next))).toHaveCount(1)
  expect(await cardIds(page, `${box} [data-show="hidden"] > [data-testid="org-thread"]`)).toEqual([next, fresh, ...inProgress])
})

test('R2: a card whose place is in view with nothing below it lands at once, no dot', async ({ page, request }) => {
  const node = await taskNode(request, 'Herbs')
  // The snoozed list is drawn by when each card comes back, soonest first: the card that enters it
  // comes back later than the one in it, so its place is last.
  const old = await nodeThread(request, node, 'answered')
  await nodeThread(request, node, 'answered')
  const aside = await nodeThread(request, node, 'answered')
  const until = new Date(Date.now() + 3 * 86_400_000).toISOString()
  await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${aside}`, { snooze: until })
  if (!DARK) await page.setViewportSize({ width: 1440, height: 1400 })
  const box = await openPane(page, node)
  const fold = page.locator(`${box} [data-testid="org-threads-snoozed"]`)
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click()
  await expect(page.locator(`${box} [data-testid="org-thread-list-snoozed"]`)).toBeVisible()
  await settled(page, box)
  await page.mouse.move(5, 5)
  // Put aside from another screen: it enters the snoozed list, the last list drawn, after its one card.
  await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${old}`, { snooze: new Date(Date.now() + 5 * 86_400_000).toISOString() })
  const snoozed = `${box} [data-show="snoozed"] > [data-testid="org-thread"]`
  await expect(page.locator(`${snoozed}[data-thread-id="${old}"]`)).toHaveCount(1, { timeout: 15_000 })
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(0)
  // Its place: last of that list, in view, and nothing of the list below it.
  expect(await cardIds(page, snoozed)).toEqual([aside, old])
  const placed = await page.locator(sel(box, old)).evaluate((el, b) => {
    const r = el.getBoundingClientRect()
    const v = document.querySelector(b)!.getBoundingClientRect()
    const rows = [...document.querySelectorAll(`${b} [data-testid="org-thread"]:not([data-copy]), ${b} .org-threads-closed-toggle`)]
    return { inView: r.top > v.top && r.top < Math.min(v.bottom, window.innerHeight), below: rows.filter((x) => x.getBoundingClientRect().top >= r.bottom - 1).length }
  }, box)
  expect(placed).toEqual({ inView: true, below: 0 })
  await settled(page, box)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(0)
})

test('two sections, a close elsewhere, a jump: what waits lands by his click only, never on his return (typing or not) nor at the end of his typing; two dots; a closed one goes; a jump lands it in view', async ({ page, request }) => {
  const node = await taskNode(request, 'Orchard rows')
  // Two open cards, one put aside, two in progress: the snoozed and the in-progress lists both start in view.
  await nodeThread(request, node, 'answered')
  const a = await nodeThread(request, node, 'answered')
  const until = new Date(Date.now() + 3 * 86_400_000).toISOString()
  await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${await nodeThread(request, node, 'answered')}`, { snooze: until })
  for (let i = 0; i < 2; i++) await atWork(request, node)
  // Something below the in-progress list (the week's closed), so a card landing there pushes it.
  const done = await nodeThread(request, node, 'answered')
  await ackHim(request, node, done)
  // The plain list draws its cards whole (no card folds by its state there): a window tall
  // enough that both places stay in view.
  if (!DARK) await page.setViewportSize({ width: 1440, height: 1800 })
  const box = await openPane(page, node, { inProgress: true })
  const fold = page.locator(`${box} [data-testid="org-threads-snoozed"]`)
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click()
  await expect(page.locator(`${box} [data-testid="org-thread-list-snoozed"]`)).toBeVisible()
  await settled(page, box)
  // He types in the other open card's field (the list stands at its very top in this tall window).
  const openNow = await cardIds(page, `${box} [data-show="open"] > [data-testid="org-thread"]`)
  await typeIn(page, box, openNow.find((id) => id !== a)!, 'Check the stakes after the wind')
  // Two sections: an open card put aside from another screen (the snoozed list) and a new one in progress.
  await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${a}`, { snooze: new Date(Date.now() + 5 * 86_400_000).toISOString() })
  const b = await atWork(request, node)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(2, { timeout: 15_000 })
  await expect(page.locator(`${box} ${HELD_DOT}[data-ids*="${a}"]`)).toHaveCount(1)
  await expect(page.locator(`${box} ${HELD_DOT}[data-ids*="${b}"]`)).toHaveCount(1)
  expect(await page.locator(sel(box, a)).count()).toBe(0)
  expect(await page.locator(sel(box, b)).count()).toBe(0)
  // His return (the window focused again, the page shown again) while the caret is in his field lands
  // nothing: the same rule, nothing moves while he types.
  const mine = openNow.find((id) => id !== a)!
  const field = page.locator(`${sel(box, mine)} [data-testid="reply-composer"] textarea`).first()
  // The words he had half typed when the two cards arrived behind their dots: the same words, in the
  // same field, the caret still in it.
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('Check the stakes after the wind')
  await page.keyboard.type(' today')
  await expect(field).toHaveValue('Check the stakes after the wind today')
  await awayAndBack(page)
  await settled(page, box)
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('Check the stakes after the wind today')
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(2)
  expect(await page.locator(sel(box, a)).count()).toBe(0)
  expect(await page.locator(sel(box, b)).count()).toBe(0)
  // He leaves the field with a click in the chat beside the list: at the very top, typing in no
  // field, the end of his typing lands nothing. Both cards still wait behind their dots and no card
  // he sees moves, read every frame from before his click.
  const seen = await cardIds(page, `${box} [data-testid="org-thread"]:not([data-copy])`)
  const spot = await chatSpot(page, node.sid, box)
  const kept = worstMove(page, box, seen, 2_500)
  await page.mouse.click(spot.x, spot.y)
  await expect(field).not.toBeFocused()
  expect(await kept, 'the end of his typing moves no card he sees').toBeLessThanOrEqual(TOLERANCE)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(2)
  expect(await page.locator(sel(box, a)).count()).toBe(0)
  expect(await page.locator(sel(box, b)).count()).toBe(0)
  expect(await cardIds(page, `${box} [data-testid="org-thread"]:not([data-copy])`)).toEqual(seen)
  // His click on each dot lands its card, each in its own list.
  await page.locator(`${box} ${HELD_DOT}[data-ids*="${a}"]`).click()
  await expect(page.locator(`${box} [data-show="snoozed"] > [data-testid="org-thread"][data-thread-id="${a}"]`)).toHaveCount(1)
  await page.locator(`${box} ${HELD_DOT}[data-ids*="${b}"]`).click()
  await expect(page.locator(`${box} [data-show="hidden"] > [data-testid="org-thread"][data-thread-id="${b}"]`)).toHaveCount(1)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(0)
  await page.mouse.move(5, 5)
  // Scrolled down and typing in no field, a card waits at its place; his return to the window lands
  // nothing and moves nothing. A shorter window, so the list scrolls: the in-progress list starts mid-view.
  if (!DARK) await page.setViewportSize({ width: 1440, height: 600 })
  await settled(page, box)
  await page.locator(box).evaluate((el) => {
    const first = el.querySelector<HTMLElement>('[data-show="hidden"] > [data-testid="org-thread"]')
    if (first) el.scrollTop += first.getBoundingClientRect().top - (el.getBoundingClientRect().top + el.clientHeight * 0.5)
  })
  await settled(page, box)
  expect(await page.locator(box).evaluate((el) => el.scrollTop), 'scrolled down: an entering card waits').toBeGreaterThan(1)
  const c = await atWork(request, node)
  await expect(page.locator(`${box} ${HELD_DOT}[data-ids*="${c}"]`)).toHaveCount(1, { timeout: 15_000 })
  expect(await page.locator(sel(box, c)).count()).toBe(0)
  await settled(page, box)
  // He switches away and back: every card he sees stands where it stood (read every frame), the dot
  // still waits and its card is not drawn.
  const here = await cardIds(page, `${box} [data-testid="org-thread"]:not([data-copy])`)
  const tops = await topsOf(page, box, here)
  const away = worstMove(page, box, here, 3_000)
  await awayAndBack(page)
  expect(await away, 'his return to the window moves no card').toBeLessThanOrEqual(TOLERANCE)
  await settled(page, box)
  await expect(page.locator(`${box} ${HELD_DOT}[data-ids*="${c}"]`), 'the dot still waits after his return').toHaveCount(1)
  expect(await page.locator(sel(box, c)).count(), 'his return draws no waiting card').toBe(0)
  ;(await topsOf(page, box, here)).forEach((y, k) => expect(Math.abs(y - tops[k]!), `card ${here[k]} after his return`).toBeLessThanOrEqual(1))
  // His click lands it.
  await page.locator(`${box} ${HELD_DOT}[data-ids*="${c}"]`).click()
  await expect(page.locator(sel(box, c))).toHaveCount(1)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(0)
  // The tall window again, and he types again in his card: the cases below have him typing.
  if (!DARK) await page.setViewportSize({ width: 1440, height: 1800 })
  await page.locator(box).evaluate((el) => { el.scrollTop = 0 })
  await typeIn(page, box, mine, ' and the ties')
  // Closed from another screen before it lands: its dot goes, it is never drawn, nothing moves.
  await toOpenEnd(page, box)
  const d = await atWork(request, node)
  await expect(page.locator(`${box} ${HELD_DOT}[data-ids*="${d}"]`)).toHaveCount(1, { timeout: 15_000 })
  await settled(page, box)
  const shown = await cardIds(page, `${box} [data-testid="org-thread"]:not([data-copy])`)
  const moved = worstMove(page, box, shown, 3_000)
  await ackHim(request, node, d)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(0, { timeout: 15_000 })
  expect(await moved).toBeLessThanOrEqual(TOLERANCE)
  expect(await page.locator(sel(box, d)).count()).toBe(0)
  // A jump to a waiting card: his card in view (the one landed above) becomes part of it (the node files it under the new one), and his
  // click on its parent button asks the list for the waiting card: it lands and comes into view.
  await toOpenEnd(page, box)
  const e = await atWork(request, node)
  await expect(page.locator(`${box} ${HELD_DOT}[data-ids*="${e}"]`)).toHaveCount(1, { timeout: 15_000 })
  await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${c}`, { branch_of: e }, node.sid)
  const link = page.locator(`${sel(box, c)} [data-testid="org-thread-parent-link"]`)
  await expect(link).toBeVisible({ timeout: 15_000 })
  await link.click()
  await expect(page.locator(sel(box, e))).toHaveCount(1)
  await expect.poll(() => page.locator(sel(box, e)).evaluate((el, b) => { const r = el.getBoundingClientRect(); const v = document.querySelector(b)!.getBoundingClientRect(); return r.top >= v.top - 1 && r.top < v.bottom }, box)).toBe(true)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(0)
})

test('his own move: a card he pressed Unsnooze on lands at once among the cards he sees, no dot; the same move from another screen waits', async ({ page, request }) => {
  const node = await taskNode(request, 'Mint')
  const ids: string[] = []
  for (let i = 0; i < 5; i++) ids.push(await nodeThread(request, node, 'answered'))
  // Two cards from the middle of the list put aside: each comes back between cards he sees.
  const [, mine, theirs] = ids as [string, string, string]
  const until = new Date(Date.now() + 3 * 86_400_000).toISOString()
  for (const id of [mine, theirs]) await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${id}`, { snooze: until })
  if (!DARK) await page.setViewportSize({ width: 1440, height: 1400 })
  const box = await openPane(page, node)
  const fold = page.locator(`${box} [data-testid="org-threads-snoozed"]`)
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click()
  await expect(page.locator(`${box} [data-testid="org-thread-list-snoozed"]`)).toBeVisible()
  await settled(page, box)
  const openCards = `${box} [data-show="open"] > [data-testid="org-thread"]`
  expect(await cardIds(page, openCards)).toHaveLength(3)
  await still(page, box, 'own-unsnooze-before')
  // His press: the card is drawn among his open cards within a second, with a card below it, and no dot.
  await page.locator(`${sel(box, mine)} [data-testid="org-thread-unsnooze"]`).click()
  const pressed = Date.now()
  await expect(page.locator(`${openCards}[data-thread-id="${mine}"]`)).toHaveCount(1, { timeout: 1_000 })
  const took = Date.now() - pressed
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(0)
  const order = await cardIds(page, openCards)
  expect(order.indexOf(mine)).toBeLessThan(order.length - 1)
  const seen = await page.locator(sel(box, mine)).evaluate((el, b) => { const r = el.getBoundingClientRect(); const v = document.querySelector(b)!.getBoundingClientRect(); return Math.min(r.bottom, v.bottom, window.innerHeight) - Math.max(r.top, v.top) }, box)
  // A good part of it shows, in px (the list scrolled for his press: the panel's header covers its first lines).
  expect(seen).toBeGreaterThan(120)
  await still(page, box, 'own-unsnooze-after')
  // The read after his write changes nothing more: still no dot.
  await settled(page, box)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(0)
  // The same move made from another screen (never this page's write) waits behind its dot: the list
  // at its top, so that card's place is among the cards he sees, and he types in a card's field.
  await page.mouse.move(5, 5)
  await page.locator(box).evaluate((el) => { el.scrollTop = 0 })
  await settled(page, box)
  await typeIn(page, box, mine, 'Water it in the morning')
  await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${theirs}`, { snooze: '' })
  await expect(page.locator(`${box} ${HELD_DOT}[data-ids*="${theirs}"]`)).toHaveCount(1, { timeout: 15_000 })
  expect(await page.locator(`${openCards}[data-thread-id="${theirs}"]`).count()).toBe(0)
  await still(page, box, 'other-unsnooze-waits')
  test.info().annotations.push({ type: 'own-unsnooze-ms', description: String(took) })
  console.log(`[own-move] the card he unsnoozed was drawn ${took} ms after his press (order: ${order.indexOf(mine) + 1} of ${order.length})`)
})

/** The decisions the R3 cases made, so a later case starts with the replies he has to read alone. */
const needsMade: string[] = []
/** Nine replies for him to read on the lead, made once: they stand under Needs you, longer than the view. */
let readMade = false
async function repliesToRead(request: APIRequestContext): Promise<void> {
  if (readMade) return
  readMade = true
  for (let i = 0; i < 9; i++) await nodeThread(request, lead, 'answered')
}
const needsGroup = (page: Page, box: string) => page.locator(`${box} [data-testid="org-thread-group"][data-group="needs"]`)
/** The cards of `box` he sees now (any part of them in view). */
const inView = (page: Page, box: string) => page.locator(`${box} [data-testid="org-thread"]:not([data-copy])`).evaluateAll((els, b) => {
  const v = document.querySelector(b)!.getBoundingClientRect()
  return els.filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > v.top && r.top < Math.min(v.bottom, window.innerHeight) }).map((e) => (e as HTMLElement).dataset.threadId!)
}, box)

/**
 * To the very top by his own wheel, the pointer then off the list. After a dot's click the page keeps that card at the top of the
 * view while the pane settles, until his input (thread-focus.ts scrollToTop): a scroll set by script is none, and on a slow host
 * the card was put back under the bar after it, 36 px down (2026-12-26).
 */
async function wheelToTop(page: Page, box: string): Promise<void> {
  const r = (await page.locator(box).boundingBox())!
  await page.mouse.move(r.x + r.width / 2, r.y + Math.min(r.height, 600) / 2)
  await page.mouse.wheel(0, -20_000)
  await expect.poll(() => page.locator(box).evaluate((el) => el.scrollTop), { timeout: 5_000 }).toBeLessThanOrEqual(1)
  await page.mouse.move(5, 5)
}

/** `id` is out of his view: not drawn at all, or drawn wholly above the top of card `first` (the first card he saw). */
const outOfView = (page: Page, box: string, id: string, first: string) => page.evaluate(({ box, id, first }) => {
  const card = (x: string) => document.querySelector(`${box} [data-testid="org-thread"][data-thread-id="${x}"]:not([data-copy])`)?.getBoundingClientRect()
  const r = card(id)
  const f = card(first)
  return !r || (!!f && r.bottom <= f.top + 1)
}, { box, id, first })

test('R3, at the very top, typing in no field: a new card above what he sees moves nothing and shows the top dot, whose click goes to it; the next one, under its group\'s head, waits behind a dot at its place', async ({ page, request }) => {
  // Nothing for him yet: the lead's cards all wait on something else, one folded line each, enough of them to scroll.
  for (let i = 0; i < 30; i++) await pending(request, lead)
  const box = await openOnly(page, request, { waiting: true })
  await expect(needsGroup(page, box)).toHaveCount(0)
  // Scrolled down and back: the very top is where the list stands now, however it got there.
  await page.locator(box).evaluate((el) => { el.scrollTop = 600 })
  await settled(page, box)
  await page.locator(box).evaluate((el) => { el.scrollTop = 0 })
  await settled(page, box)
  await page.mouse.move(5, 5)
  expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1)
  const shown = await inView(page, box)
  expect(shown.length).toBeGreaterThan(1)
  const before = await topsOf(page, box, shown)
  // Every card he sees, read every frame from before the card is made until after its dot shows.
  const moved = worstMove(page, box, shown, 5_000)
  const fresh = await nodeThread(request, lead, 'needs')
  needsMade.push(fresh)
  const dot = page.locator(`${box} ${TOP_DOT}`)
  await expect(dot).toHaveCount(1, { timeout: 15_000 })
  expect(await moved, 'a new card at the very top moves no card he sees').toBeLessThanOrEqual(TOLERANCE)
  await expect(dot).toHaveAttribute('data-ids', fresh)
  await expect(dot).toHaveAttribute('aria-label', 'Go to new card')
  // The card is drawn above the view, not among the cards he sees; no dot waits at a place.
  expect(await outOfView(page, box, fresh, shown[0]!), 'the new card is not drawn among the cards he sees').toBe(true)
  // (Its foot may end in the list's own padding above the first row he saw: no card of his is under it.)
  expect((await inView(page, box)).filter((id) => id !== fresh), 'the cards he sees are the cards he saw').toEqual(shown)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(0)
  await settled(page, box)
  const after = await topsOf(page, box, shown)
  after.forEach((y, k) => expect(Math.abs(y - before[k]!)).toBeLessThanOrEqual(TOLERANCE))
  await still(page, box, 'r3-top-dot-at-very-top')
  // His click on the dot goes to the card: it is in view, and the dot goes.
  await dot.click()
  await expect.poll(() => page.locator(sel(box, fresh)).evaluate((el, b) => { const r = el.getBoundingClientRect(); const v = document.querySelector(b)!.getBoundingClientRect(); return r.bottom > v.top && r.top < v.bottom }, box)).toBe(true)
  await expect(dot).toHaveCount(0)
  // The Needs you group now stands at the top with that card: the next one's place is under the
  // group's head, among the rows he sees (R1's place). At the very top, typing in no field, it waits
  // behind ONE dot at that place and nothing he sees moves; his click lands it first of its group.
  await wheelToTop(page, box)
  await settled(page, box)
  expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1)
  await expect(page.locator(`${box} [data-testid="org-thread-group"][data-group="needs"]`)).toHaveCount(1)
  const seen = await inView(page, box)
  expect(seen).toContain(fresh)
  const still2 = worstMove(page, box, seen, 5_000)
  const second = await nodeThread(request, lead, 'needs')
  needsMade.push(second)
  const held = page.locator(`${box} ${HELD_DOT}[data-ids*="${second}"]`)
  await expect(held).toHaveCount(1, { timeout: 15_000 })
  expect(await still2, 'a second new card at the very top moves no card he sees').toBeLessThanOrEqual(TOLERANCE)
  expect(await page.locator(sel(box, second)).count(), 'it is not drawn until he clicks its dot').toBe(0)
  await expect(page.locator(`${box} ${TOP_DOT}`)).toHaveCount(0)
  await settled(page, box)
  expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1)
  expect(await inView(page, box)).toEqual(seen)
  await still(page, box, 'top-second-card-in-group-waits-behind-dot')
  await held.click()
  await expect(page.locator(sel(box, second))).toHaveCount(1)
  const group = await cardIds(page, `${box} [data-testid="org-thread-group"][data-group="needs"] [data-testid="org-thread"]:not([data-copy])`)
  expect(group.slice(0, 2)).toEqual([second, fresh])
  const tops = await topsOf(page, box, [second, fresh])
  expect(tops[0]!).toBeLessThan(tops[1]!)
  expect(await inView(page, box)).toContain(second)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(0)
})

test('R3, scrolled down: a new card above what he sees moves nothing, the top dot shows, its click goes to the card, the dot goes', async ({ page, request }) => {
  await repliesToRead(request)
  const box = await openOnly(page, request)
  await page.locator(box).evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2) })
  await settled(page, box)
  expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeGreaterThan(100)
  await page.mouse.move(5, 5)
  const shown = await inView(page, box)
  expect(shown.length).toBeGreaterThan(1)
  const moved = worstMove(page, box, shown, 5_000)
  const fresh = await nodeThread(request, lead, 'needs')
  needsMade.push(fresh)
  const dot = page.locator(`${box} ${TOP_DOT}`)
  await expect(dot).toHaveCount(1, { timeout: 15_000 })
  expect(await moved).toBeLessThanOrEqual(TOLERANCE)
  await expect(dot).toHaveAttribute('data-ids', fresh)
  await expect(dot).toHaveAttribute('aria-label', 'Go to new card')
  // At the view's top edge (what the panel's header covers above it is no view), in the middle of the list's width:
  // the dot is what shows at its own middle, and just above its top the list is covered or ends.
  const at = await dot.evaluate((el, b) => {
    const r = el.getBoundingClientRect()
    const list = document.querySelector(`${b} [data-testid="org-threads"]`)!
    const l = list.getBoundingClientRect()
    const mid = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)
    const above = document.elementFromPoint((r.left + r.right) / 2, r.top - 2)
    return { shows: !!mid && el.contains(mid), aboveInList: !!above && list.contains(above), x: (r.left + r.right) / 2 - (l.left + l.right) / 2 }
  }, box)
  expect(at.shows).toBe(true)
  expect(at.aboveInList).toBe(false)
  expect(Math.abs(at.x)).toBeLessThanOrEqual(1.5)
  await still(page, box, 'r3-dot-at-top')
  await dot.hover()
  await expect(page.locator('.wn-tip')).toHaveText('Go to new card')
  await dot.click()
  await expect.poll(() => page.locator(sel(box, fresh)).evaluate((el, b) => { const r = el.getBoundingClientRect(); const v = document.querySelector(b)!.getBoundingClientRect(); return r.bottom > v.top && r.top < v.bottom }, box)).toBe(true)
  await expect(dot).toHaveCount(0)
})

test('R3, at the very top while he types in a card\'s field: a new card moves nothing and waits behind a dot at its place', async ({ page, request }) => {
  await repliesToRead(request)
  // The decisions of the cases above are closed from another screen: Needs you holds what he has to
  // read, and the new card's place is under its head, first among the rows he sees (R1).
  for (const id of needsMade.splice(0)) await ackHim(request, lead, id)
  const box = await openOnly(page, request)
  await expect(needsGroup(page, box)).toHaveCount(1)
  await page.locator(box).evaluate((el) => { el.scrollTop = 0 })
  await settled(page, box)
  // His words in the field of a card he sees, the caret still in it.
  const shownNow = await inView(page, box)
  const field = page.locator(`${sel(box, shownNow[1] ?? shownNow[0]!)} [data-testid="reply-composer"] textarea`).first()
  await field.click()
  await page.keyboard.type('Net the upper rows first')
  await expect(field).toBeFocused()
  await page.mouse.move(5, 5)
  await settled(page, box)
  expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1)
  const shown = await inView(page, box)
  const fresh = await waitsAtPlace(page, box, shown, () => nodeThread(request, lead, 'needs'))
  needsMade.push(fresh)
  // His words and his caret are where they were.
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('Net the upper rows first')
  await still(page, box, 'r3-typing-dot-at-place')
})

test('leaving a field: every drawn card keeps its place while he types, on his return, under the press that leaves the field, after that press has ended, and at his scroll down and back to the top', async ({ page, request }) => {
  await repliesToRead(request)
  for (const id of needsMade.splice(0)) await ackHim(request, lead, id)
  const box = await openOnly(page, request)
  await page.locator(box).evaluate((el) => { el.scrollTop = 0 })
  await settled(page, box)
  const cards = `${box} [data-testid="org-thread"]:not([data-copy])`
  const shown = await inView(page, box)
  expect(shown.length).toBeGreaterThan(2)
  const [mine, other, late] = shown as [string, string, string]
  await typeIn(page, box, mine, 'Stake the young trees')
  const field = page.locator(`${sel(box, mine)} [data-testid="reply-composer"] textarea`).first()
  expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1)
  const order = await cardIds(page, cards)
  // Nothing he sees moves and the order is the one drawn, read every frame for `ms`.
  const stays = async (ms: number, why: string) => {
    expect(await worstMove(page, box, [mine, other], ms), why).toBeLessThanOrEqual(TOLERANCE) // wall-clock-ok: how far a card moved, in px; `ms` is only how long it is watched
    expect(await cardIds(page, cards), why).toEqual(order)
  }
  // A card below gets new content from another screen: the true order puts it first, above his field.
  const h0 = (await page.locator(sel(box, late)).boundingBox())!.height
  await call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${late}`, { reply: longReply(71, 12), state: 'answered' }, lead.sid)
  await expect.poll(async () => (await page.locator(sel(box, late)).boundingBox())!.height, { timeout: 15_000 }).toBeGreaterThan(h0 + 30)
  await stays(600, 'while he types nothing is placed again')
  // His return to the window while the caret is in his field: still nothing.
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
  await stays(800, 'his return while he types places nothing again')
  await expect(field).toBeFocused()
  // He presses on another card: the focus leaves his field at the press's start. Nothing moves while
  // the button is down, and nothing once it is up: the end of his typing places no card again.
  const edge = async (id: string) => { const r = (await page.locator(sel(box, id)).boundingBox())!; return { x: r.x + 3, y: r.y + Math.min(40, r.height / 2) } }
  const next = await edge(other)
  await page.mouse.move(next.x, next.y, { steps: 3 })
  await page.mouse.down()
  await expect(field).not.toBeFocused()
  await stays(600, 'between his press on another card and its end nothing moves under the pointer')
  await still(page, box, 'left-field-press-held')
  // Read every frame from before the button goes up until well after the frame that ended the press.
  const afterPress = stays(2_500, 'the end of the press that left his field places no card again')
  await page.mouse.up()
  await afterPress
  await expect(field).not.toBeFocused()
  await still(page, box, 'left-field-press-ended-order-kept')
  await page.mouse.move(5, 5)
  await settled(page, box)
  await stays(600, 'typing in no field, the pointer away: the order of the visit is kept')
  // His return to the window, typing in no field now: the order of the visit is kept.
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
  await stays(800, 'his return to the window places no card again')
  // He scrolls down and back to the very top: every card stands where it stood, in the same order.
  const tops = await topsOf(page, box, order)
  await page.locator(box).evaluate((el) => { el.scrollTop = 600 })
  await settled(page, box)
  await page.locator(box).evaluate((el) => { el.scrollTop = 0 })
  await settled(page, box)
  expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1)
  expect(await cardIds(page, cards), 'his scroll back to the very top places no card again').toEqual(order)
  const back = await topsOf(page, box, order)
  back.forEach((y, k) => expect(Math.abs(y - tops[k]!), `card ${order[k]} after his scroll back to the top`).toBeLessThanOrEqual(TOLERANCE))
  // The card with the new content is still below his own: the true order would have it first.
  expect(order.indexOf(late)).toBeGreaterThan(order.indexOf(mine))
})

/**
 * A card for him arrives (`make` makes it) while Needs you stands at the top: no card of `shown` (the
 * cards he sees) moves, read every frame from before it is made; it is not drawn, and one dot at its
 * place, under the group's head and before its first card, names it; no top dot. Returns the card.
 */
async function waitsAtPlace(page: Page, box: string, shown: string[], make: () => Promise<string>): Promise<string> {
  const before = await topsOf(page, box, shown)
  const moved = worstMove(page, box, shown, 5_000)
  const id = await make()
  const dot = page.locator(`${box} ${HELD_DOT}`)
  await expect(dot).toHaveCount(1, { timeout: 15_000 })
  expect(await moved, 'the new card moves no card he sees').toBeLessThanOrEqual(TOLERANCE)
  await expect(dot).toHaveAttribute('data-ids', id)
  expect(await page.locator(sel(box, id)).count(), 'it is not drawn until he clicks its dot').toBe(0)
  await expect(page.locator(`${box} ${TOP_DOT}`)).toHaveCount(0)
  const y = (await dot.boundingBox())!
  const head = (await needsGroup(page, box).locator('[data-testid="org-thread-group-head"]').boundingBox())!
  expect(y.y + y.height / 2, 'the dot stands under the group\'s head').toBeGreaterThan(head.y)
  await settled(page, box)
  const after = await topsOf(page, box, shown)
  after.forEach((top, k) => expect(Math.abs(top - before[k]!), `card ${shown[k]}`).toBeLessThanOrEqual(TOLERANCE))
  return id
}

/**
 * A card for him arrives above what he sees (`make` makes it): no card of `shown` (the cards he sees)
 * moves, read every frame from before it is made; the top dot names it; it is not drawn among the
 * cards he sees and no dot waits at a place. Returns the card.
 */
async function arrivesUnseen(page: Page, box: string, shown: string[], make: () => Promise<string>): Promise<string> {
  const before = await topsOf(page, box, shown)
  const moved = worstMove(page, box, shown, 5_000)
  const id = await make()
  const dot = page.locator(`${box} ${TOP_DOT}`)
  await expect(dot).toHaveCount(1, { timeout: 15_000 })
  expect(await moved, 'the new card moves no card he sees').toBeLessThanOrEqual(TOLERANCE)
  await expect(dot).toHaveAttribute('data-ids', id)
  expect(await outOfView(page, box, id, shown[0]!), 'the new card is not drawn among the cards he sees').toBe(true)
  await expect(page.locator(`${box} ${HELD_DOT}`)).toHaveCount(0)
  await settled(page, box)
  const after = await topsOf(page, box, shown)
  after.forEach((y, k) => expect(Math.abs(y - before[k]!), `card ${shown[k]}`).toBeLessThanOrEqual(TOLERANCE))
  return id
}

test('after he typed in a card and clicked in the chat beside the list, at the very top: the next new card moves nothing and shows the top dot, whose click goes to it', async ({ page, request }) => {
  const node = await taskNode(request, 'Hedges')
  for (let i = 0; i < 8; i++) await nodeThread(request, node, 'answered')
  const box = await openPane(page, node)
  await page.locator(box).evaluate((el) => { el.scrollTop = 0 })
  await settled(page, box)
  expect(await page.locator(box).evaluate((el) => el.scrollHeight - el.clientHeight), 'the list is longer than its view: a held card would show as a scroll').toBeGreaterThan(100)
  const [mine] = await inView(page, box) as [string]
  const field = await typeIn(page, box, mine, 'Trim the east side first')
  const spot = await chatSpot(page, node.sid, box)
  await page.mouse.click(spot!.x, spot!.y)
  await expect(field).not.toBeFocused()
  await page.mouse.move(5, 5)
  await settled(page, box)
  expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1)
  const shown = await inView(page, box)
  const order = await cardIds(page, `${box} [data-testid="org-thread"]:not([data-copy])`)
  const fresh = await arrivesUnseen(page, box, shown, () => nodeThread(request, node, 'answered'))
  // The words he typed are in his field still.
  await expect(field).toHaveValue('Trim the east side first')
  await still(page, box, 'after-click-in-chat-new-card-top-dot')
  // His click on the dot goes to the card: first of the list, in view, every other card in the order it was drawn in.
  await page.locator(`${box} ${TOP_DOT}`).click()
  await expect.poll(() => page.locator(sel(box, fresh)).evaluate((el, b) => { const r = el.getBoundingClientRect(); const v = document.querySelector(b)!.getBoundingClientRect(); return r.bottom > v.top && r.top < v.bottom }, box)).toBe(true)
  await expect(page.locator(`${box} ${TOP_DOT}`)).toHaveCount(0)
  expect(await cardIds(page, `${box} [data-testid="org-thread"]:not([data-copy])`)).toEqual([fresh, ...order])
})

// His reply makes the card he wrote in Working about half a second later. It stands where he wrote, whatever he does in the list,
// and goes to its group as he leaves the page (2026-12-29: his press on the next card took it, and the cards under it went up
// 200 px). The line it leaves ("Moved to WIP") stays for the visit, there to read: his x takes it away.
test('after his Send in the card he wrote in, at the very top: the card stays there whatever he presses, the next new card for him moves nothing and waits behind a dot, and his goes to its group as he leaves the page', async ({ page, request }) => {
  await repliesToRead(request)
  for (const id of needsMade.splice(0)) await ackHim(request, lead, id)
  // The first card of the list is a short one, so another card stands in view under it whichever cases ran before.
  await nodeThread(request, lead, 'answered')
  const box = await openOnly(page, request)
  await expect(needsGroup(page, box)).toHaveCount(1)
  await page.locator(box).evaluate((el) => { el.scrollTop = 0 })
  await settled(page, box)
  const [mine] = await inView(page, box) as [string]
  await typeIn(page, box, mine, 'Mulch them after the frost')
  // The most ordinary flow: he answers one card with its own Send key, then watches for the next.
  await page.locator(`${sel(box, mine)} [data-testid$="follow-send"]`).first().click()
  // The card stays where he wrote, its field with his caret (keys typed straight on after a send are kept), till he presses elsewhere.
  await expect(page.locator(`${sel(box, mine)} [data-testid="reply-composer"] textarea:focus`)).toHaveCount(1)
  const inNeeds = page.locator(`${box} [data-testid="org-thread-group"][data-group="needs"] [data-testid="org-thread"][data-thread-id="${mine}"]:not([data-copy])`)
  await expect.poll(async () => (await (await request.get(`/api/v1/tasks/${lead.task}/threads?limit=200`)).json() as { threads: Array<{ id: string; state: string }> }).threads.find((t) => t.id === mine)?.state, { timeout: 20_000, message: 'the card he answered is no longer his to act on' }).toBe('working')
  await settled(page, box)
  const shown = await inView(page, box)
  expect(shown[0], 'his card is the first he sees').toBe(mine)
  const beside = shown.find((id) => id !== mine)!
  const moves = worstMove(page, box, shown, 8_000)
  for (let press = 0; press < 2; press++) { await page.locator(sel(box, beside)).first().click({ position: { x: 4, y: 4 } }); await framesDrawn(page, 4) }
  await page.mouse.move(5, 5)
  expect(await moves, 'his presses on the next card, and 8 s after them: no card he sees moves').toBeLessThanOrEqual(TOLERANCE)
  await expect(inNeeds, 'the card stands where he wrote on it').toHaveCount(1)
  const fresh = await waitsAtPlace(page, box, shown, () => nodeThread(request, lead, 'needs'))
  needsMade.push(fresh)
  await still(page, box, 'after-own-send-new-card-dot')
  const go = (name: string) => page.locator('#primary-sidebar').getByRole('link', { name, exact: true }).click()
  await go('Settings')
  // Home stays drawn behind the page he went to (main-page-wrapper-hidden).
  const away = page.locator('.main-page-wrapper-hidden').filter({ has: page.locator(box) })
  await expect(away).toHaveCount(1)
  await go('Home')
  await expect(away).toHaveCount(0)
  await expect(inNeeds, 'he is back: the card is in its own group').toHaveCount(0, { timeout: 20_000 })
  const note = page.locator(`${box} [data-testid="org-thread-move-note"][data-moved-id="${mine}"]`)
  await expect(note).toHaveCount(1, { timeout: 15_000 })
  await settled(page, box)
  expect(await worstMove(page, box, (await inView(page, box)).filter((id) => id !== mine), 8_000), 'its line stays: nothing moves').toBeLessThanOrEqual(TOLERANCE)
  await expect(note, 'and is there to read: faded out it left a blank place').toHaveCSS('opacity', '1')
})

type Stood = { top: number; height: number; group: string } | null
/**
 * What the node's write to the card `at` moved, the cards of `ids` read before it (`t0`) and after (`t1`). The line at the middle of
 * his view holds, and the card's height follows its words: it keeps its top when it stands under that line, what is under it keeps its
 * place when it stands over the line, and across the line it goes up by no more than it grew. Every other card goes with it.
 */
async function middleHeld(page: Page, box: string, ids: string[], at: number, t0: Stood[], t1: Stood[]): Promise<number> {
  const was = t0[at]!, now = t1[at]!, grew = now.height - was.height, by = now.top - was.top
  const middle = await page.locator(box).evaluate((el) => { const v = el.getBoundingClientRect(); return (v.top + v.bottom) / 2 })
  console.log('[middle-held]', JSON.stringify({ grew, by, middle, t0, t1 }))
  expect(now.group, 'in the group it stood in').toBe(was.group)
  if (was.top > middle) expect(Math.abs(by), 'under the middle it keeps its top').toBeLessThanOrEqual(1)
  else if (was.top + was.height < middle) expect(Math.abs(by + grew), 'over the middle, what is under it keeps its place').toBeLessThanOrEqual(1)
  else expect(Math.abs(by + grew / 2), 'across the middle it goes up by no more than it grew').toBeLessThanOrEqual(Math.abs(grew) / 2 + 1)
  ids.forEach((id, k) => {
    if (k === at) return
    expect(t1[k], `card ${id} is still drawn`).not.toBeNull()
    expect(Math.abs(t1[k]!.top - t0[k]!.top - by - (t0[k]!.top > was.top ? grew : 0)), `card ${id} at the node's write (that card's height changed by ${grew} px)`).toBeLessThanOrEqual(1)
  })
  return grew
}

// The tester's finding on the live build (2026-12-23): while he is away the node answers a card in
// his view that waited on his decision; at his return the card vanished from its place and the next
// card moved up into it. With his switches on (threads_feed_stable, threads_ack_stays,
// threads_ack_clear) the card keeps its place through the node's write, whether the page is shown,
// hidden or its window unfocused: it is drawn there with the node's answer, which he is to read,
// in the group it stood in. Its own height follows its words (the decision's keys went, the answer
// came), the line at the middle of his view held (middleHeld); and from
// then on nothing moves: not at his return, not seven minutes of the page's clock later.
for (const where of ['mid-list', 'at the very top'] as const) {
  for (const away of ['the page hidden then shown', 'the window unfocused then focused'] as const) {
    test(`while he is away (${away}) the node answers a card he sees that waited on his decision, ${where}: the card keeps its place, and at his return and seven minutes on no card he sees moves`, async ({ page, request }) => {
      for (const id of needsMade.splice(0)) await ackHim(request, lead, id)
      // Tall enough for a card under the two decisions: two such cards fill a list of 900 px (2026-12-26).
      await page.setViewportSize({ width: page.viewportSize()!.width, height: 1200 })
      // Two cards that wait on his decision (the newer one is drawn first): the lower one is answered
      // while he is away, a card above it and cards below it in view.
      // Cards below them, so the list is longer than its view whichever cases ran before.
      for (let i = 0; i < 4; i++) await nodeThread(request, lead, 'answered')
      const answered = await nodeThread(request, lead, 'needs')
      const upper = await nodeThread(request, lead, 'needs')
      needsMade.push(upper, answered)
      await isolateUiPrefs(page)
      await pinPageFlags(page, [...FLAGS, 'threads_ack_stays', 'threads_ack_clear'])
      await keepSocket(page)
      await call(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
      await seedColumns(page, [lead.sid])
      await loadHome(page)
      const box = '[data-testid="threads-only-view"]'
      await expect(page.locator(sel(box, answered))).toBeVisible({ timeout: 30_000 })
      await settled(page, box)
      if (where === 'mid-list') {
        // The answered card's head a little below the view's top: scrolled, cards above and below it in view.
        await page.locator(box).evaluate((el, id) => {
          const card = el.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)!
          el.scrollTop += card.getBoundingClientRect().top - (el.getBoundingClientRect().top + 60)
        }, answered)
        await settled(page, box)
        expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeGreaterThan(1)
      } else {
        await page.locator(box).evaluate((el) => { el.scrollTop = 0 })
        await settled(page, box)
        expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1)
      }
      await page.mouse.move(5, 5)
      const shown = await inView(page, box)
      expect(shown).toContain(answered)
      expect(shown.length).toBeGreaterThan(2)
      // Each card he sees: where it stands, how tall it is and the group it is drawn in.
      const read = () => page.evaluate(({ box, ids }) => ids.map((id) => {
        const el = document.querySelector<HTMLElement>(`${box} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
        const r = el && el.getClientRects().length ? el.getBoundingClientRect() : null
        return r ? { top: r.top, height: r.height, group: el!.closest<HTMLElement>('section[data-group]')?.dataset.group ?? '' } : null
      }), { box, ids: shown })
      const at = shown.indexOf(answered)
      const t0 = await read()
      expect(t0.every((c) => c !== null)).toBe(true)
      let t1: Awaited<ReturnType<typeof read>> = []
      const write = async () => {
        await call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${answered}`, { reply: longReply(77, 3), state: 'answered' }, lead.sid)
        await expect(page.locator(sel(box, answered))).toContainText('Row 77', { timeout: 15_000 })
        await page.waitForTimeout(1_500)
        t1 = await read()
      }
      if (away === 'the page hidden then shown') await awayAndBack(page, write)
      else {
        await page.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')) })
        await write()
        await page.evaluate(() => { delete (document as unknown as Record<string, unknown>).hasFocus; window.dispatchEvent(new Event('focus')) })
      }
      // The node's write, while he was away.
      expect(t1[at], 'the answered card is still drawn').not.toBeNull()
      await middleHeld(page, box, shown, at, t0, t1)
      // His return: nothing he sees moves.
      await settled(page, box)
      const t2 = await read()
      shown.forEach((id, k) => {
        expect(t2[k], `card ${id} at his return`).not.toBeNull()
        expect(Math.abs(t2[k]!.top - t1[k]!.top), `card ${id} at his return`).toBeLessThanOrEqual(1)
        expect(Math.abs(t2[k]!.height - t1[k]!.height), `card ${id}'s height at his return`).toBeLessThanOrEqual(1)
      })
      expect(t2[at]!.group).toBe(t0[at]!.group)
      // Seven minutes of the page's clock on, the page told it is shown again (what a stay's clock reads): still nothing.
      await page.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 7 * 60_000; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })
      await page.waitForTimeout(1_500)
      await settled(page, box)
      const t3 = await read()
      shown.forEach((id, k) => {
        expect(t3[k], `card ${id} seven minutes on`).not.toBeNull()
        expect(Math.abs(t3[k]!.top - t1[k]!.top), `card ${id} seven minutes on`).toBeLessThanOrEqual(1)
      })
      expect(t3[at]!.group).toBe(t0[at]!.group)
      await still(page, box, `away-answered-${where === 'mid-list' ? 'mid' : 'top'}-${away.startsWith('the page') ? 'hidden' : 'unfocused'}`)
      needsMade.splice(needsMade.indexOf(answered), 1)
      await ackHim(request, lead, answered).catch(() => undefined)
    })
  }
}

test('R3, at the very top with the pointer on the second card: the first card growing as it is written moves nothing; a new card then moves nothing either and waits behind a dot at its place', async ({ page, request }) => {
  await repliesToRead(request)
  for (const id of needsMade.splice(0)) await ackHim(request, lead, id)
  // The first card ends with 31 lines under the words it was opened with (the words a node writes over stay, 2026-12-26), and the second is in view under it.
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 1500 })
  const box = await openOnly(page, request)
  await expect(needsGroup(page, box)).toHaveCount(1)
  await page.locator(box).evaluate((el) => { el.scrollTop = 0 })
  await settled(page, box)
  const [first, second] = await inView(page, box) as [string, string]
  const at = (await page.locator(sel(box, second)).boundingBox())!
  await page.mouse.move(at.x + 40, at.y + 12, { steps: 4 })
  await settled(page, box)
  expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1)
  // The first card is written live, longer each time (a change of size only: the same rows above his).
  const h0 = (await page.locator(sel(box, first)).boundingBox())!.height
  // Longer than any reply a case above wrote on it (the press case writes 12 lines on a card of this list).
  const lines0 = 16
  const moved = worstMove(page, box, [second], 5_000)
  for (let k = 1; k <= 5; k++) {
    await call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${first}`, { reply: longReply(90 + k, lines0 + 3 * k), state: 'answered' }, lead.sid)
    await expect.poll(async () => (await page.locator(sel(box, first)).boundingBox())!.height, { timeout: 10_000 }).toBeGreaterThan(h0 + 30 * k)
  }
  expect(await moved).toBeLessThanOrEqual(TOLERANCE)
  await still(page, box, 'r3-growth-above-held')
  // Held by the scroll: the list is no longer at its very top. Back at it (his wheel), a new card
  // moves nothing he sees, the pointer still on his card, and the dot at its place names it.
  await page.mouse.wheel(0, -5_000)
  await expect.poll(() => page.locator(box).evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1)
  await settled(page, box)
  const shown = await inView(page, box)
  expect(shown).toContain(second)
  const fresh = await waitsAtPlace(page, box, shown, () => nodeThread(request, lead, 'needs'))
  needsMade.push(fresh)
  await still(page, box, 'r3-new-card-held-pointer-on-card')
  await call(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: false })
})

// On a page he left what is greyed is hidden as he comes back (fold-as-he-leaves.ts), and the next card he
// saw stands where it stood.
test('while the page is hidden the node moves a card he sees out of what waits on him: it has gone from its group as he comes back, and the next card he saw stands where it stood', async ({ page, request }) => {
  for (const id of needsMade.splice(0)) await ackHim(request, lead, id)
  for (let i = 0; i < 4; i++) await nodeThread(request, lead, 'answered')
  const moved = await nodeThread(request, lead, 'needs'), upper = await nodeThread(request, lead, 'needs')
  needsMade.push(upper)
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* no storage */ } })
  await pinPageFlags(page, [...FLAGS, 'threads_ack_stays', 'threads_ack_clear'])
  await keepSocket(page)
  await call(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const box = '[data-testid="threads-only-view"]', card = page.locator(sel(box, moved))
  await expect(card).toBeVisible({ timeout: 30_000 })
  await settled(page, box)
  // The card's end over the middle of the view, the next one across it: that one is what he reads.
  await page.locator(box).evaluate((el, id) => {
    const card = el.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)!, v = el.getBoundingClientRect()
    el.scrollTop += card.getBoundingClientRect().bottom - (v.top + v.height / 2 - 60)
  }, moved)
  await settled(page, box)
  await page.mouse.move(5, 5)
  const shown = await inView(page, box), next = shown[shown.indexOf(moved) + 1]!
  expect(shown).toContain(moved)
  const top = () => page.locator(sel(box, next)).evaluate((el) => el.getBoundingClientRect().top)
  const was = await top()
  await awayAndBack(page, async () => {
    await call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${moved}`, { state: 'working' }, lead.sid)
    // The hidden page has heard it: the card asks him no more, greyed or gone.
    await expect(page.locator(`${box} [data-testid="org-thread-group"][data-group="needs"] [data-testid="org-thread"][data-thread-id="${moved}"]:not([data-copy], [data-ack-stay])`)).toHaveCount(0, { timeout: 15_000 })
  })
  await expect(page.locator(`${box} [data-testid="org-thread-group"][data-group="needs"] [data-testid="org-thread"][data-thread-id="${moved}"]:not([data-copy])`)).toHaveCount(0, { timeout: 15_000 })
  await settled(page, box)
  expect(Math.abs((await top()) - was), 'the next card, which he reads').toBeLessThanOrEqual(1)
  await call(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: false })
})

// The same finding for a card the node MOVES out of what waits on him (it takes its ask back and works
// on) while he is not in the window: the card went at the node's write with no line left and the
// next card came 315 px up into its place; on a shown page it shrank to one line and the card above
// came 263 px down, and five minutes on that line went too. With his switches on the card stays where
// it stood, greyed, saying where it went, whether the page is shown or its window unfocused, with the motion a person's browser has
// (full). Its minute over, it leaves by itself (stay-minute.ts), or at his Hide all where he reads in it; the card he reads stays put.
for (const away of ['he looks at the list', 'the window unfocused then focused'] as const) {
  test(`while ${away} the node moves a card he sees out of what waits on him: it stays greyed in its place, nothing moves at his return, and the card he reads stays where it is as the minute ends`, async ({ page, request }) => {
    for (const id of needsMade.splice(0)) await ackHim(request, lead, id)
    for (let i = 0; i < 4; i++) await nodeThread(request, lead, 'answered')
    const moved = await nodeThread(request, lead, 'needs')
    const upper = await nodeThread(request, lead, 'needs')
    needsMade.push(upper)
    await isolateUiPrefs(page)
    // The motion a person's browser has: under automation nothing plays, and the leave this guards against never ran.
    await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* no storage */ } })
    await pinPageFlags(page, [...FLAGS, 'threads_ack_stays', 'threads_ack_clear'])
    await keepSocket(page)
    await call(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
    await seedColumns(page, [lead.sid])
    await loadHome(page)
    const box = '[data-testid="threads-only-view"]'
    await expect(page.locator(sel(box, moved))).toBeVisible({ timeout: 30_000 })
    await settled(page, box)
    await page.locator(box).evaluate((el, id) => {
      const card = el.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)!
      el.scrollTop += card.getBoundingClientRect().top - (el.getBoundingClientRect().top + 60)
    }, moved)
    await settled(page, box)
    await page.mouse.move(5, 5)
    const shown = await inView(page, box)
    expect(shown).toContain(moved)
    expect(shown.length).toBeGreaterThan(2)
    const read = () => page.evaluate(({ box, ids }) => ids.map((id) => {
      const el = document.querySelector<HTMLElement>(`${box} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
      const r = el && !el.closest('[data-leaving]') && el.getClientRects().length ? el.getBoundingClientRect() : null
      return r ? { top: r.top, height: r.height, group: el!.closest<HTMLElement>('section[data-group]')?.dataset.group ?? '' } : null
    }), { box, ids: shown })
    const at = shown.indexOf(moved)
    const t0 = await read()
    expect(t0.every((c) => c !== null)).toBe(true)
    const card = page.locator(sel(box, moved))
    let t1: Awaited<ReturnType<typeof read>> = []
    const write = async () => {
      await call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${moved}`, { state: 'working' }, lead.sid)
      await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
      await page.waitForTimeout(1_500)
      t1 = await read()
    }
    if (away === 'the window unfocused then focused') {
      await page.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')) })
      await write()
      await page.evaluate(() => { delete (document as unknown as Record<string, unknown>).hasFocus; window.dispatchEvent(new Event('focus')) })
    } else await write()
    // The node's write: the card stands where it stood, in the group it stood in, greyed, saying where it went.
    expect(t1[at], 'the moved card is still drawn').not.toBeNull()
    await expect(card.locator('.thread-ack-stay-label').first()).toContainText('Moved to')
    await expect(page.locator(`${box} [data-testid="org-thread-move-note"]`), 'no line in its place while it stays').toHaveCount(0)
    // Its own height follows what it draws (the keys of a card that waits on him went, its label came).
    const grew = await middleHeld(page, box, shown, at, t0, t1)
    test.info().annotations.push({ type: 'moved-card-height-change-px', description: String(grew) })
    // His return: nothing he sees moves or leaves.
    await settled(page, box)
    const t2 = await read()
    shown.forEach((id, k) => {
      expect(t2[k], `card ${id} at his return`).not.toBeNull()
      expect(Math.abs(t2[k]!.top - t1[k]!.top), `card ${id} at his return`).toBeLessThanOrEqual(1)
      expect(Math.abs(t2[k]!.height - t1[k]!.height), `card ${id}'s height at his return`).toBeLessThanOrEqual(1)
    })
    await still(page, box, `away-moved-${away.startsWith('he looks') ? 'shown' : 'unfocused'}`)
    // The card he reads: the one the middle of the view runs through, or nearest it.
    const mid = await page.locator(box).evaluate((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 })
    const off = (c: { top: number; height: number }) => Math.max(0, c.top - mid, mid - c.top - c.height)
    const reads = t2.reduce((best, c, k) => (off(c!) < off(t2[best]!) ? k : best), 0)
    // The page's clock moved to just past the end of the grey (threads-still-while-reading.spec.ts minutePasses): far past it would say he was away.
    await card.evaluate((c) => { const real = Date.now.bind(Date), by = Number((c as HTMLElement).dataset.ackUntil) + 200 - real(); Date.now = () => real() + by; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })
    if (reads !== at) await expect(card).toHaveCount(0, { timeout: 15_000 })
    await settled(page, box)
    const t3 = await read()
    expect(t3[reads], 'the card he reads, past the minute').not.toBeNull()
    expect(Math.abs(t3[reads]!.top - t2[reads]!.top), 'the card he reads, past the minute (px)').toBeLessThanOrEqual(1)
    // Where he reads in the moved card itself it waits, and leaves at the Hide all key on it, his pointer still on it.
    if (reads === at) await card.getByTestId('thread-ack-stay-clear').click()
    await expect(card).toHaveCount(0, { timeout: 15_000 })
  })
}

// QA on the live build (2026-12-24), a decision card the node moves to Working while he looks at it: the
// greyed card got shorter (its choices and its Reply row were no longer drawn), so its neighbours moved
// (1440 wide: 54 px; 390 wide: 94 and 117 px); and his Clear all, pressed with the pointer resting on the
// card, did not take it: it turned white again in Needs you and asked him to read. The greyed card is
// drawn as it stood (0 px until his Clear all), and his Clear all is his own removal: the card he cleared
// leaves at once, wherever his pointer rests, with every other greyed card of the list.
for (const w of [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const) {
  test(`${w.width} wide, the node moves a decision card he looks at to Working: its height and its neighbours' places hold, and his Hide all with the pointer resting on it takes it and the other greyed card away`, async ({ page, request }) => {
    for (const id of needsMade.splice(0)) await ackHim(request, lead, id)
    for (let i = 0; i < 3; i++) await nodeThread(request, lead, 'answered')
    const lower = await nodeThread(request, lead, 'needs')
    const moved = await nodeThread(request, lead, 'needs')
    const other = await nodeThread(request, lead, 'needs')
    const upper = await nodeThread(request, lead, 'needs')
    needsMade.push(upper, lower)
    await page.setViewportSize(w)
    await isolateUiPrefs(page)
    await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* no storage */ } })
    await pinPageFlags(page, [...FLAGS, 'threads_ack_stays', 'threads_ack_clear'])
    await keepSocket(page)
    await call(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
    await seedColumns(page, [lead.sid])
    await loadHome(page)
    const box = '[data-testid="threads-only-view"]'
    const card = page.locator(sel(box, moved))
    await expect(card).toBeVisible({ timeout: 30_000 })
    await settled(page, box)
    // The moved card's head a little below the view's top: the card above it and the one below it drawn.
    await page.locator(box).evaluate((el, id) => {
      const c = el.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)!
      el.scrollTop += c.getBoundingClientRect().top - (el.getBoundingClientRect().top + 120)
    }, moved)
    await settled(page, box)
    await page.mouse.move(5, 5)
    const ids = [upper, other, moved, lower]
    const read = () => page.evaluate(({ box, ids }) => ids.map((id) => {
      const el = document.querySelector<HTMLElement>(`${box} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
      const r = el && !el.closest('[data-leaving]') && el.getClientRects().length ? el.getBoundingClientRect() : null
      return r ? { top: Math.round(r.top * 10) / 10, height: Math.round(r.height * 10) / 10 } : null
    }), { box, ids })
    const t0 = await read()
    expect(t0.every((c) => c !== null), 'the four cards are drawn').toBe(true)
    const at = ids.indexOf(moved)
    // The node takes its ask back and works on, while he looks at the list.
    await call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${moved}`, { state: 'working' }, lead.sid)
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
    await expect(card.locator('.thread-ack-stay-label').first()).toContainText('Moved to')
    await settled(page, box)
    const t1 = await read()
    expect(t1.every((c) => c !== null), 'the four cards are still drawn').toBe(true)
    const facts = { width: w.width, heightChange: t1[at]!.height - t0[at]!.height, moves: ids.map((_, k) => t1[k]!.top - t0[k]!.top) }
    console.log(`MOVED-FACT ${JSON.stringify(facts)}`)
    test.info().annotations.push({ type: 'moved-card-facts', description: JSON.stringify(facts) })
    await still(page, box, `moved-greyed-${w.width}`)
    expect.soft(Math.abs(facts.heightChange), `the greyed card's height changed by ${facts.heightChange} px`).toBeLessThanOrEqual(1)
    ids.forEach((id, k) => expect.soft(Math.abs(facts.moves[k]!), `card ${k} of [above, above, moved, below] moved ${facts.moves[k]} px at the node's write`).toBeLessThanOrEqual(1))
    // A second card greyed the same way, then his Clear all on the first, the pointer resting on that card.
    await call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${other}`, { state: 'working' }, lead.sid)
    await expect(page.locator(sel(box, other))).toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
    await settled(page, box)
    const key = card.getByTestId('thread-ack-stay-clear')
    await key.scrollIntoViewIfNeeded()
    await key.hover()
    await key.click()
    const left = async (id: string) => page.evaluate(({ box, id }) => {
      const el = document.querySelector<HTMLElement>(`${box} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
      return el && !el.closest('[data-leaving]') ? { greyed: el.hasAttribute('data-ack-stay'), group: el.closest<HTMLElement>('section[data-group]')?.dataset.group ?? '', head: el.querySelector('[data-testid="conversation-status"], .conversation-status')?.textContent ?? '' } : null
    }, { box, id })
    // No card of the two is drawn white again while it goes: read until both are gone.
    const seen: string[] = []
    await expect.poll(async () => {
      const [a, b] = [await left(moved), await left(other)]
      for (const [name, c] of [['moved', a], ['other', b]] as const) if (c && !c.greyed) seen.push(`${name}: drawn live in ${c.group} (${c.head})`)
      return [a, b].filter(Boolean).length
    }, { timeout: 8_000, message: 'both greyed cards left at his Hide all' }).toBe(0).catch((e: unknown) => { console.log(`MOVED-FACT ${JSON.stringify({ width: w.width, clear: 'not gone after 8 s', seen: [...new Set(seen)] })}`); throw e })
    console.log(`MOVED-FACT ${JSON.stringify({ width: w.width, clear: 'gone', seen: [...new Set(seen)], notes: await page.locator(`${box} [data-testid="org-thread-move-note"]`).allTextContents() })}`)
    expect(seen, 'a card he cleared is never drawn live again in the group it left').toEqual([])
    await still(page, box, `moved-cleared-${w.width}`)
    await call(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: false })
  })
}
