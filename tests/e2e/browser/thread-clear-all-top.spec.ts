/**
 * "Clear all" at the top of a Threads list (experiment threads_ack_clear;
 * web/src/components/org/ThreadListBar.tsx): the list's own Clear all, the one a greyed card's foot
 * offers, as a key in the list's bar row, at the right of the sweep's count when that is on
 * (threads_sweep), so he finds it without hunting for a greyed card. Invented garden data.
 *
 *  1. threads_ack_clear off: a card he acknowledges greys, and the list has no key and no bar row;
 *  2. on, nothing greyed: no key, no bar row;
 *  3. he acknowledges two cards: both grey, the top key reads "Clear all (2)" (the cards keep their
 *     own key), the card under his pointer keeps its place as the row comes; a press lets both go in
 *     one motion and writes nothing, the focus goes on to a card that stays, the key and the row go;
 *  4. with threads_sweep on too: one row, the count at the left and the key at the right, the count's
 *     jump still lands a card below the row; after the clear the row stays for the count;
 *  5. the session's Threads pane and the threads-only view: the key is there, inside the scroller and
 *     below what a header covers, and works;
 *  6. the new Threads screen (threads_request_view): its own Clear all in a plain first row of its
 *     list (not kept at the top: nothing marks it as the list's bar), which clears;
 *  7. 390 px wide and dark with both on: one row, the key at the right of the count's line, nothing
 *     overlaps and nothing is wider than the page.
 * Pictures of 3, 4, 6 and 7 go to CLEAR_OUT. The moment the sweep came on is never written here (the
 * sweep's own spec sets it): the cards the count needs are posted after the switch is on, so they
 * count as unseen whatever the moment is. Condition waits only. Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page, type Request } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, RAIL, cardSel, openCard, openLead, overlap, preparePage, type View } from './thread-leave-stay-helpers'
import { CLEAR_ALL_WORD, clearAllName } from '../../../web/src/components/org/stay-words'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden clearing ${STAMP}`
const PROJECT_NEW = `Garden plots ${STAMP}`
const OUT = process.env.CLEAR_OUT ?? 'test-results/thread-clear-all-top'
const V: View = { width: 1440, height: 900, theme: 'light' }
const CLEAR_ID = 'threads_ack_clear'
const NEW_SCREEN = 'threads_request_view'
/** The Threads list as production draws it, with Clear all on; the sweep and the new screen per test. */
const ON = [...PROD, CLEAR_ID]
/**
 * What the server itself reads here, taken in one hold: a reply card's reads and the sweep's routes
 * (the list), the stored requests and their Acknowledge (the new screen).
 */
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, [SWEEP_ID]: true, threads_requests: true, threads_one_card: true, threads_ack_stays: true }

const hx = (n: number) => n.toString(16).padStart(12, '0')
/** The lead's list: plain results, each acknowledged by one scenario, and a long one so the list scrolls. */
const A = { p: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `th-${hx(0xc1a0 + n)}`), long: `th-${hx(0xc1e1)}` }
const BEDS = ['Bed one', 'Bed two', 'Bed three', 'Bed four', 'Bed five', 'Bed six', 'Bed seven', 'Bed eight']
/** The other two hosts' task: its Threads beside its chat, then as its whole page. */
const H = { p: [1, 2, 3, 4].map((n) => `th-${hx(0xc2a0 + n)}`), long: `th-${hx(0xc2e1)}` }
/** The new screen's lead: two updates he has not read, each a reply card with its own Acknowledge. */
const R = { hose: `th-${hx(0xc3a1)}`, reel: `th-${hx(0xc3a2)}`, shed: `th-${hx(0xc3a3)}` }
const LONG = ['**The digging log.**', '', ...Array.from({ length: 40 }, (_, i) => `Row ${i + 1}: dug over to a spade's depth, the stones barrowed to the path; the soil under the turf was dry and crumbled well.\n`), 'The last line of the log.'].join('\n')

const made: string[] = []
const lead = { task: '' }
const host = { task: '', sid: '' }
const leadNew = { task: '' }
/** Posted after the switch came on, so the sweep counts them whatever its moment is: one for 4, one for 7. */
const fresh = { both: '', narrow: '' }
let home = ''
let releaseServer: RestoreServerFlags | undefined
let page: Page

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height } })

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const base = (id: string, title: string, state: string, minAgo: number) => ({ id, title: `${title} ${STAMP}`, titled: true, state, createdAt: at(minAgo + 30), updatedAt: at(minAgo) })
/** A result he has not read: one question, one answer, the card's own Acknowledge. */
const plain = (id: string, title: string, minAgo: number, text = `Yes: ${title.toLowerCase()} is dug over and raked.`) => ({ ...base(id, title, 'answered', minAgo), messages: [
  { id: `tm-${id.slice(3)}`, at: at(minAgo + 3), text: 'Is the bed dug?', via: 'chat', readsNothing: true, answer: { text, at: at(minAgo), part: true } },
] })
const reply = (name: string, minAgo: number, kind: string, text: string, more: Record<string, unknown> = {}) => ({ name, at: at(minAgo), filedAt: at(minAgo), kind, text, from: 'answer', ...more })
/** A thread of the new screen: one request, one update of the node he has not read (or has: `read`). */
const request1 = (id: string, title: string, tno: number, req: number, minAgo: number, text: string, read = false) => ({
  id, title: `${title} ${STAMP}`, titled: true, state: read ? 'pending' : 'answered', tno, createdAt: at(minAgo + 40), updatedAt: at(minAgo),
  messages: [{ id: `tm-${id.slice(3)}`, at: at(minAgo + 40), text: `What about the ${title.toLowerCase()}?`, via: 'chat', readsNothing: true, req, round: 'A',
    replies: [reply('A1', minAgo, read ? 'answer' : 'update', text, read ? { acted: { at: at(minAgo - 1), how: 'ack' } } : {})] }],
})
const fileOf = (task: string) => `${home}/org/threads/${task}.json`
const threadsOf = async (request: APIRequestContext, task: string) =>
  ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads ?? []

test.beforeAll(async ({ request, browser }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  home = walnutHome
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  // The lead's list: every card seeded once, before the server first reads its node.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig the beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  fs.writeFileSync(fileOf(lead.task), JSON.stringify({ version: 1, taskId: lead.task, threads: [
    ...A.p.map((id, i) => plain(id, BEDS[i]!, 20 - i)),
    plain(A.long, 'Digging log', 30, LONG),
  ] }))
  await expect.poll(async () => (await threadsOf(request, lead.task)).some((t) => t.id === A.long), { timeout: 30_000 }).toBe(true)
  // News written with the switch on: unseen since it came on, whenever that was.
  const post = async (title: string, text: string) => (await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${lead.task}/threads/open`, { title: `${title} ${STAMP}`, text, from: 'node', state: 'answered', reply: `${text} All of it, as asked.` })).thread.id
  fresh.both = await post('Bean poles', 'The bean poles are up along the south bed.')
  fresh.narrow = await post('Pea sticks', 'The pea sticks are cut and bundled.')
  // The other hosts' task: its Threads kept, a session for its panel.
  host.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Rake the paths ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(host.task)
  await send(request, 'patch', `/api/tasks/${host.task}`, { threads_on: true })
  fs.writeFileSync(fileOf(host.task), JSON.stringify({ version: 1, taskId: host.task, threads: [
    ...H.p.map((id, i) => plain(id, `Path ${i + 1}`, 8 - i, `Yes: path ${i + 1} is raked and edged.`)),
    plain(H.long, 'Raking log', 12, LONG),
  ] }))
  await expect.poll(async () => (await threadsOf(request, host.task)).some((t) => t.id === H.long), { timeout: 30_000 }).toBe(true)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: host.task })
  await expect.poll(async () => (host.sid = ((await (await request.get(`/api/tasks/${host.task}`)).json()) as { task?: { session_id?: string } }).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  // The new screen's lead: its requests and replies stored, seeded before its first read.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Plan the plots ${STAMP}`, project: PROJECT_NEW, source: 'local' })).task.id)
  leadNew.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT_NEW })).task.id
  made.push(leadNew.task)
  fs.writeFileSync(fileOf(leadNew.task), JSON.stringify({ version: 1, taskId: leadNew.task, threads: [
    request1(R.hose, 'Hose reel', 31, 81, 8, 'It reaches the far beds with the ten metre extension from the shed.'),
    request1(R.reel, 'Water butt', 32, 82, 6, 'It is mended: a new tap and a patch on the seam.'),
    request1(R.shed, 'Shed roof', 33, 83, 60, 'The felt is torn; the roofer comes on Friday.', true),
  ] }))
  await expect.poll(async () => (await threadsOf(request, leadNew.task)).some((t) => t.id === R.hose), { timeout: 30_000 }).toBe(true)
  fs.mkdirSync(OUT, { recursive: true })
  page = await browser.newPage({ viewport: { width: V.width, height: V.height } })
})

test.afterAll(async ({ request }) => {
  await page?.close()
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

const rail = (p: Page) => p.getByTestId('org-rail')
/** The list's bar row, its keys and its Clear all, in `root`. */
const row = (p: Page, root = RAIL) => p.locator(`${root} [data-testid="thread-list-bar"]`)
const topKey = (p: Page, root = RAIL) => p.locator(`${root} [data-testid="thread-list-clear"]`)
const countKey = (p: Page) => rail(p).getByTestId('thread-sweep-key')
const card = (p: Page, id: string, root = RAIL) => p.locator(cardSel(id, root))
const greyed = (c: Locator) => expect(c).toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
const boxOf = async (l: Locator) => (await l.boundingBox())!
/** The card whose frame has the sweep's focus. */
const swept = (p: Page) => p.evaluate(() => { const a = document.activeElement; return a instanceof HTMLElement && a.hasAttribute('data-sweep-at') && a.matches('[data-testid="org-thread"]') ? a.dataset.threadId ?? null : null })

/** His Acknowledge on a card of the list in `root` (the card's own, or its one box's), its write answered, the card greyed. */
async function acknowledge(p: Page, id: string, root = RAIL): Promise<void> {
  const c = card(p, id, root)
  await expect(c).toHaveCount(1, { timeout: 30_000 })
  await c.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
  if (await c.getByTestId('org-thread-folded').count()) await c.getByTestId('org-thread-show').click()
  const ack = c.locator('[data-testid="org-thread-ack-all"], [data-testid="org-thread-ack"], [data-testid="org-thread-entry-ack"]').first()
  await expect(ack).toBeVisible({ timeout: 30_000 })
  const answered = p.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
  await ack.click()
  expect((await answered).status()).toBe(200)
  await greyed(c)
}

/** A picture of `l` inside the window, at most 1280 px wide, the pointer out of the way. */
async function shot(p: Page, l: Locator, name: string): Promise<void> {
  await p.mouse.move(0, 0)
  await framesDrawn(p, 6)
  const r = await boxOf(l)
  const vp = p.viewportSize()!
  const x = Math.max(0, r.x), y = Math.max(0, r.y)
  await p.screenshot({ path: `${OUT}/${name}.png`, clip: { x, y, width: Math.min(1280, r.x + r.width - x, vp.width - x), height: Math.min(r.y + r.height - y, vp.height - y) } })
}

/** Frame by frame from now: which cards of the rail are drawn greyed, and how many copies play their leaving. */
async function record(p: Page): Promise<void> {
  await p.evaluate((sel) => {
    const rec = { frames: [] as Array<{ greyed: string[]; copies: number }>, stop: false }
    ;(window as unknown as { __clear: typeof rec }).__clear = rec
    const tick = () => {
      if (rec.stop) return
      const root = document.querySelector(sel)
      rec.frames.push({
        greyed: Array.from(root?.querySelectorAll<HTMLElement>('[data-ack-stay][data-thread-id]:not([data-copy])') ?? []).map((c) => c.dataset.threadId!),
        copies: root?.querySelectorAll('[data-testid="thread-leaving"]').length ?? 0,
      })
      requestAnimationFrame(tick)
    }
    tick()
  }, RAIL)
}
const stopRecord = (p: Page) => p.evaluate(() => { const r = (window as unknown as { __clear: { frames: Array<{ greyed: string[]; copies: number }>; stop: boolean } }).__clear; r.stop = true; return r.frames })

// ── 1. The switch off ──────────────────────────────────────────────────────────────────────────────────

test('threads_ack_clear off: an acknowledged card greys, and the list has no key and no bar row', async ({ page: off }) => {
  await preparePage(off, V, PROD, [CLEAR_ID, SWEEP_ID, NEW_SCREEN])
  await openLead(off, PROJECT, A.p[0]!)
  await expect(row(off)).toHaveCount(0)
  await acknowledge(off, A.p[0]!)
  await framesDrawn(off, 6)
  await expect(topKey(off)).toHaveCount(0)
  await expect(row(off)).toHaveCount(0)
  await expect(rail(off).locator('[data-thread-list-bar]')).toHaveCount(0)
  // As before this key: the card's own Clear all is the same switch, off too.
  await expect(rail(off).getByTestId('thread-ack-stay-clear')).toHaveCount(0)
})

// ── 2, 3. On: nothing greyed, then two cards ───────────────────────────────────────────────────────────

test('on, nothing greyed: no key and no bar row', async () => {
  await preparePage(page, V, ON, [SWEEP_ID, NEW_SCREEN])
  await openLead(page, PROJECT, A.p[1]!)
  await expect(rail(page).locator('[data-ack-stay]')).toHaveCount(0)
  await expect(topKey(page)).toHaveCount(0)
  await expect(row(page)).toHaveCount(0)
})

test('two cards acknowledged: the top key reads "Clear all (2)", a press lets both go in one motion, the key and the row go', async () => {
  const [one, two] = [A.p[1]!, A.p[2]!]
  // The first card, under his pointer when the row comes: where it stands on screen before and after.
  await openCard(page, one)
  const was = (await boxOf(card(page, one))).y
  await acknowledge(page, one)
  await expect(topKey(page)).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  await framesDrawn(page, 8)
  const now = (await boxOf(card(page, one))).y
  console.log(`clear-all-top: the acknowledged card stood at ${was}, with the row drawn at ${now}`)
  expect(Math.abs(now - was), 'the card under his pointer keeps its place as the row comes').toBeLessThanOrEqual(2)
  await acknowledge(page, two)
  const key = topKey(page)
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (2)`, { timeout: 30_000 })
  await expect(key).toHaveAccessibleName(clearAllName(2))
  expect(await key.evaluate((el) => ({ tag: el.tagName, tab: (el as HTMLElement).tabIndex, off: el.getAttribute('aria-disabled') }))).toEqual({ tag: 'BUTTON', tab: 0, off: null })
  // One row, the list's first, marked as its bar and kept inside the rail; with the sweep off it holds the key alone.
  await expect(row(page)).toHaveCount(1)
  await expect(row(page)).toHaveAttribute('data-thread-list-bar', '')
  await expect(rail(page).getByTestId('thread-sweep')).toHaveCount(0)
  const r = await boxOf(row(page)), k = await boxOf(key), body = await boxOf(page.locator(`${RAIL} .org-rail-body`))
  expect(r.y, 'the row is at the top of the list\'s scroller').toBeGreaterThanOrEqual(body.y - 1)
  expect(r.y - body.y, 'the row is at the top of the list\'s scroller').toBeLessThanOrEqual(16)
  expect(k.x + k.width, 'the key is at the row\'s right').toBeGreaterThanOrEqual(r.x + r.width - 12)
  expect(k.x + k.width, 'the key is inside the row').toBeLessThanOrEqual(r.x + r.width + 0.5)
  // The key on the cards stays: each greyed card still offers its own.
  for (const id of [one, two]) await expect(card(page, id).getByTestId('thread-ack-stay-clear')).toHaveCount(1)
  await page.locator(`${RAIL} .org-rail-body`).evaluate((el) => { el.scrollTop = 0 })
  await shot(page, rail(page), 'clear-only-1440-light')
  // The press: both leave in the same frame, as one close, and nothing is written.
  const writes: string[] = []
  const heard = (q: Request) => { if (q.method() !== 'GET' && q.url().includes('/threads')) writes.push(`${q.method()} ${q.url()}`) }
  page.on('request', heard)
  await record(page)
  await key.click()
  for (const id of [one, two]) await expect(card(page, id)).toHaveCount(0, { timeout: 30_000 })
  await expect(rail(page).locator('[data-testid="thread-leaving"]')).toHaveCount(0, { timeout: 15_000 })
  await framesDrawn(page, 6)
  const frames = await stopRecord(page)
  page.off('request', heard)
  const goneAt = (id: string) => frames.findIndex((f) => !f.greyed.includes(id))
  expect(goneAt(one), 'the first card went').toBeGreaterThan(0)
  expect(new Set([one, two].map(goneAt)).size, 'both leave in the same frame').toBe(1)
  expect(Math.max(...frames.map((f) => f.copies)), 'the two copies play the one close').toBe(2)
  expect(writes, 'Clear all writes nothing').toEqual([])
  // The key and the row go with the last greyed card; the focus went on into the list, never to the page.
  await expect(topKey(page)).toHaveCount(0)
  await expect(row(page)).toHaveCount(0)
  expect(await page.evaluate(() => { const a = document.activeElement; return !!a && a !== document.body && !!a.closest('[data-testid="org-threads"]') }), 'the focus goes on to a card that stays').toBe(true)
  await shot(page, rail(page), 'clear-only-1440-light-after')
})

// ── 4. With the sweep on too ───────────────────────────────────────────────────────────────────────────

test('with threads_sweep on too: one row, the count at the left and the key at the right; the count\'s jump lands a card below the row', async ({ page: both }) => {
  await preparePage(both, V, [...ON, SWEEP_ID], [NEW_SCREEN])
  await openLead(both, PROJECT, fresh.both)
  await expect(countKey(both)).toHaveText(/^\d+ (to acknowledge|new)$/, { timeout: 30_000 })
  // Nothing greyed yet: the row holds the count alone.
  await expect(row(both)).toHaveCount(1)
  await expect(rail(both).getByTestId('thread-list-bar-keys')).toHaveCount(0)
  await acknowledge(both, A.p[3]!)
  const key = topKey(both)
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  await expect(countKey(both)).toHaveText(/^\d+ (to acknowledge|new)$/)
  // One row: the count's line and the key stand side by side, the count at the left, the key at the right edge.
  await expect(row(both)).toHaveCount(1)
  await expect(row(both).getByTestId('thread-sweep')).toHaveCount(1)
  const r = await boxOf(row(both)), c = await boxOf(countKey(both)), k = await boxOf(key)
  expect(Math.abs((c.y + c.height / 2) - (k.y + k.height / 2)), 'the count and the key are on one line').toBeLessThanOrEqual(3)
  expect(c.x - r.x, 'the count is at the row\'s left').toBeLessThanOrEqual(12)
  expect(c.x + c.width, 'the count ends before the key').toBeLessThan(k.x)
  expect(k.x + k.width, 'the key is at the row\'s right').toBeGreaterThanOrEqual(r.x + r.width - 12)
  expect(k.x + k.width, 'the key is inside the row').toBeLessThanOrEqual(r.x + r.width + 0.5)
  // The count's jump: on to a card he has not seen, its top below the row, the row still at the top.
  let on: string | null = null
  for (let n = 0; n < 24 && on !== fresh.both; n++) {
    await countKey(both).click()
    await expect.poll(() => swept(both), { timeout: 30_000 }).not.toBeNull()
    on = await swept(both)
  }
  expect(on, 'the jump reached the card posted after the switch came on').toBe(fresh.both)
  await expect.poll(async () => {
    const b = await boxOf(row(both)), card1 = await boxOf(card(both, fresh.both)), rr = await boxOf(rail(both))
    return card1.y >= b.y + b.height - 1 && card1.y < rr.y + rr.height
  }, { timeout: 15_000 }).toBe(true)
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (1)`)
  await shot(both, rail(both), 'both-1440-light')
  // The clear: the greyed card goes, the key goes, the row stays for the count.
  await key.click()
  await expect(card(both, A.p[3]!)).toHaveCount(0, { timeout: 30_000 })
  await expect(topKey(both)).toHaveCount(0)
  await expect(rail(both).getByTestId('thread-list-bar-keys')).toHaveCount(0)
  await expect(row(both)).toHaveCount(1)
  await expect(countKey(both)).toBeVisible()
})

// ── 5. The list's two other hosts ──────────────────────────────────────────────────────────────────────

type Host = 'pane' | 'only'
const panelSel = () => `.main-page-session-column .session-panel[data-session-id="${host.sid}"]`
const hostRoot = (where: Host) => `${panelSel()} [data-testid="${where === 'pane' ? 'session-threads-pane' : 'threads-only-view'}"]`
const hostScroller = (where: Host) => (where === 'pane' ? `${panelSel()} .session-threads-body` : `${panelSel()} [data-testid="threads-only-view"]`)

/** In `where`: he acknowledges `id`, the key comes at the top of the list's scroller, below what a header covers, and its press lets the card go. */
async function hostWalk(p: Page, where: Host, id: string): Promise<void> {
  await preparePage(p, V, ON, [SWEEP_ID, NEW_SCREEN])
  await seedColumns(p, [host.sid])
  await loadHome(p)
  const panel = p.locator(panelSel())
  await expect(panel).toBeVisible({ timeout: 30_000 })
  if (where === 'pane') {
    const chip = panel.getByTestId('session-threads-chip')
    await expect(chip).toBeVisible({ timeout: 30_000 })
    if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  }
  const root = hostRoot(where)
  await expect(p.locator(root)).toBeVisible({ timeout: 30_000 })
  await expect(card(p, id, root)).toBeVisible({ timeout: 30_000 })
  await expect(row(p, root)).toHaveCount(0)
  await acknowledge(p, id, root)
  const key = topKey(p, root)
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  await expect(key).toBeVisible()
  const scroller = p.locator(hostScroller(where))
  // What the scroller says a header covers of its top (Threads only: the see-through session header).
  const cover = await scroller.evaluate((el) => parseFloat(getComputedStyle(el).scrollPaddingTop) || 0)
  // The session header stands over no more of the view than the view says: its first `cover` px, or none of it where the search field sits between the two (threads-view-search.css).
  if (where === 'only') {
    const head = await p.locator(`${panelSel()} .session-panel-header`).first().boundingBox()
    const view = await scroller.boundingBox()
    expect(head && view, 'Threads only has its header and its view').toBeTruthy()
    expect(head!.y + head!.height, 'the header covers no more of the view than the view says').toBeLessThanOrEqual(view!.y + cover + 1)
  }
  const b = await boxOf(row(p, root)), s = await boxOf(scroller)
  expect(b.y, 'the row is below what a header covers of the view').toBeGreaterThanOrEqual(s.y + cover - 1)
  expect(b.y + b.height, 'the row is inside the scroller').toBeLessThanOrEqual(s.y + s.height)
  // Nothing is drawn over the key: the point at its middle is the key's own.
  expect(await key.evaluate((el) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el }), 'the key is the top thing at its place').toBe(true)
  await key.click()
  await expect(card(p, id, root)).toHaveCount(0, { timeout: 30_000 })
  await expect(topKey(p, root)).toHaveCount(0)
  await expect(row(p, root)).toHaveCount(0)
}

test('beside the chat (the session\'s Threads pane): the key is there and works', async ({ page: p }) => {
  await hostWalk(p, 'pane', H.p[0]!)
})

test('Threads only: the key is there, below the header, and works', async ({ page: p, request }) => {
  await send(request, 'patch', `/api/tasks/${host.task}`, { threads_only: true })
  try {
    await hostWalk(p, 'only', H.p[1]!)
  } finally {
    await send(request, 'patch', `/api/tasks/${host.task}`, { threads_only: false })
  }
})

// ── 7. Narrow and dark, both on (before 6: the list's last scenario) ───────────────────────────────────

test('390 px wide and dark with both on: one row, the key at the right of the count\'s line, nothing overlaps', async ({ page: narrow }) => {
  await preparePage(narrow, { width: 1440, height: 900, theme: 'dark' }, [...ON, SWEEP_ID], [NEW_SCREEN])
  await openLead(narrow, PROJECT, fresh.narrow)
  await acknowledge(narrow, A.p[4]!)
  // The page opened wide (its sidebar leads to the node), then narrowed.
  await narrow.setViewportSize({ width: 390, height: 844 })
  await framesDrawn(narrow, 10)
  const key = topKey(narrow)
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  await expect(countKey(narrow)).toBeVisible()
  await expect(row(narrow)).toHaveCount(1)
  const r = await boxOf(row(narrow)), c = await boxOf(countKey(narrow)), k = await boxOf(key)
  expect(r.x, 'the row: left edge').toBeGreaterThanOrEqual(0)
  expect(r.x + r.width, 'the row: right edge').toBeLessThanOrEqual(390)
  expect(Math.abs((c.y + c.height / 2) - (k.y + k.height / 2)), 'the key stands on the count\'s line, never under it').toBeLessThanOrEqual(3)
  expect(k.x + k.width, 'the key is at the row\'s right').toBeGreaterThanOrEqual(r.x + r.width - 12)
  expect(k.x + k.width, 'the key is inside the row').toBeLessThanOrEqual(r.x + r.width + 0.5)
  // Nothing of the row is under or over the key: the count's line, and every line the sweep draws under it.
  const parts = await row(narrow).evaluate((el) => Array.from(el.querySelectorAll<HTMLElement>('.thread-sweep-top > *, .thread-sweep > :not(.thread-sweep-top), [data-testid="thread-list-clear"]'))
    .filter((p) => p.getBoundingClientRect().width > 0)
    .map((p) => { const b = p.getBoundingClientRect(); return { id: p.dataset.testid ?? p.className, x: b.x, y: b.y, width: b.width, height: b.height } }))
  const mine = parts.find((p) => p.id === 'thread-list-clear')!
  for (const p of parts.filter((x) => x !== mine)) expect(overlap(p, mine), `${p.id} and the key do not overlap`).toBe(false)
  // Nothing scrolls sideways for it.
  expect(await narrow.locator(`${RAIL} .org-rail-body`).evaluate((el) => el.scrollWidth - el.clientWidth), 'the list is no wider than its pane').toBeLessThanOrEqual(1)
  await narrow.locator(`${RAIL} .org-rail-body`).evaluate((el) => { el.scrollTop = 0 })
  await narrow.mouse.move(0, 0)
  await framesDrawn(narrow, 6)
  await narrow.screenshot({ path: `${OUT}/both-390-dark.png` })
  // It works here too.
  await key.click()
  await expect(card(narrow, A.p[4]!)).toHaveCount(0, { timeout: 30_000 })
  await expect(topKey(narrow)).toHaveCount(0)
  await expect(row(narrow)).toHaveCount(1)
})

// ── 6. The new Threads screen ──────────────────────────────────────────────────────────────────────────

test('the new Threads screen: its own Clear all in the first row of its list, which clears', async ({ page: p }) => {
  await preparePage(p, { width: 1280, height: 900, theme: 'light' }, ['threads_one_card', 'threads_reply_is_card', NEW_SCREEN, CLEAR_ID], ['threads_box_input', SWEEP_ID])
  await loadHome(p)
  await p.getByTestId('sidebar-org').click()
  await expect(p.getByTestId('org-page')).toBeVisible()
  const rowKey = `project:${PROJECT_NEW.trim().toLowerCase()}`
  await p.locator(`[data-testid="org-channel"][data-key="${rowKey}"]`).click()
  const detail = p.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const view = rail(p).locator('[data-testid="org-requests"][data-view="list"]')
  await expect(view).toBeVisible({ timeout: 30_000 })
  const reply1 = (id: string) => view.locator(`[data-testid="org-request-thread"][data-thread-id="${id}"] [data-testid="org-request-card"][data-name="A1"]`).first()
  const press = async (id: string) => {
    const c = reply1(id)
    await expect(c).toBeVisible({ timeout: 30_000 })
    const answered = p.waitForResponse((q) => q.request().method() === 'PATCH' && q.url().includes(id), { timeout: 30_000 })
    await c.getByTestId('org-request-ack').click()
    expect((await answered).status()).toBe(200)
    await expect(c).toHaveAttribute('data-ack-stay-box', '', { timeout: 30_000 })
  }
  await expect(view.getByTestId('thread-list-bar')).toHaveCount(0)
  await press(R.hose)
  const key = view.getByTestId('thread-list-clear')
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  await press(R.reel)
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (2)`)
  await expect(key).toHaveAccessibleName(clearAllName(2))
  // A plain first row of the list, above its groups; it does not stay at the top, so nothing marks it as the list's bar.
  const bar = view.getByTestId('thread-list-bar')
  await expect(bar).toHaveCount(1)
  await expect(view.locator('[data-thread-list-bar]')).toHaveCount(0)
  expect(await bar.evaluate((el) => getComputedStyle(el).position)).toBe('static')
  const b = await boxOf(bar), g = await boxOf(view.locator('[data-testid="org-request-group"]').first()), k = await boxOf(key)
  expect(b.y + b.height, 'the row is above the first group').toBeLessThanOrEqual(g.y + 0.5)
  expect(k.x + k.width, 'the key is at the row\'s right').toBeGreaterThanOrEqual(b.x + b.width - 12)
  expect(k.x + k.width, 'the key is inside the row').toBeLessThanOrEqual(b.x + b.width + 0.5)
  await rail(p).locator('.org-rail-body').evaluate((el) => { el.scrollTop = 0 })
  await shot(p, rail(p), 'new-screen-1280-light')
  // The press ends this screen's stay: no card is greyed any more, the key and the row go.
  await key.click()
  await expect(view.locator('[data-ack-stay-box]')).toHaveCount(0, { timeout: 30_000 })
  await expect(view.getByTestId('thread-list-clear')).toHaveCount(0)
  await expect(view.getByTestId('thread-list-bar')).toHaveCount(0)
  await shot(p, rail(p), 'new-screen-1280-light-after')
})
