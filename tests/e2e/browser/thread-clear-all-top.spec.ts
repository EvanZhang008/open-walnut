/**
 * "Clear all" at the top of the Threads list (experiment threads_ack_clear;
 * web/src/components/org/ThreadListBar.tsx): the list's own Clear all, the one a greyed card's foot
 * offers, as a key in the list's bar row, at the right of the sweep's count when that is on
 * (threads_sweep), so he finds it without hunting for a greyed card. Invented garden data. One card
 * alone and the focus after a press by key are thread-clear-all-top-keys.spec.ts.
 *
 *  1. threads_ack_clear off: a card he acknowledges greys, and the list has no key and no bar row;
 *  2. on, nothing greyed: no key; the row's room is kept, empty: no mark, no ground, one key's line tall;
 *  3. he acknowledges two cards: both grey, the top key reads "Clear all (2)" (the cards keep their
 *     own key), the card under his pointer keeps its place as the key comes; a press lets both go in
 *     one motion and writes nothing, the key goes and the focus is on the first card that stays in
 *     his view; with a press still on its way the key stays, counts it, and keeps the focus;
 *  4. a list too short to scroll (1440 x 1000, V_SHORT): the card he presses, and the cards around it, stand where they
 *     stood as the key comes and as it goes, read every frame for 4.5 s after each press;
 *  5. with threads_sweep on too: one row, the count at the left and the key at the right, the count's
 *     jump still lands a card below the row; after the clear the row stays for the count;
 *  6. the session's Threads pane and the threads-only view: the key is there, inside the scroller and
 *     below what a header covers, and works;
 *  7. 390 px wide and dark with both on: one row, the key at the right of the count's line, nothing
 *     overlaps and nothing is wider than the page; with a second key in the slot the keys are still
 *     one line, on the count's line.
 * Pictures go to CLEAR_OUT. The moment the sweep came on is never written here (the sweep's own spec
 * sets it): the cards the count needs are posted after the switch is on, so they count as unseen
 * whatever the moment is. Condition waits only. Never production.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page, type Request, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { ONE_FRAME_MS, startSpread, stopCopies, watchCopies } from './thread-close-copies'
import { PROD, RAIL, cardSel, openCard, openLead, overlap, preparePage, type View } from './thread-leave-stay-helpers'
import { KEYS_BESIDE, acknowledge, bar, boxOf, card, countKey, focusNow, greyed, hx, placeAfter, plainOf, rail, row, rowInner, scroller, shotOf, swept, threadsOf, topKey } from './thread-clear-all-top-helpers'
import { CLEAR_ALL_WORD, clearAllName } from '../../../web/src/components/org/stay-words'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden clearing ${STAMP}`
const PROJECT_SHORT = `Garden herbs ${STAMP}`
const OUT = process.env.CLEAR_OUT ?? 'test-results/thread-clear-all-top'
const V: View = { width: 1440, height: 900, theme: 'light' }
/**
 * Scenario 4's window: its two open cards fit with room to spare. Since every card head draws its
 * title and one line under it (thread-tldr.ts headTldrOf: "never empty while the thread has words
 * other than its title"), the two filled 900 px with 14 px over, and the list scrolled.
 */
const V_SHORT: View = { ...V, height: 1000 }
const CLEAR_ID = 'threads_ack_clear'
/** The Threads list as production draws it, with Clear all on; the sweep per test. */
const ON = [...PROD, CLEAR_ID]
/** What the server itself reads here, taken in one hold: a reply card's reads and the sweep's routes. */
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, [SWEEP_ID]: true, threads_one_card: true, threads_ack_stays: true }

/** The lead's list: plain results, each acknowledged by one scenario, and a long one so the list scrolls. */
const A = { p: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `th-${hx(0xc1a0 + n)}`), long: `th-${hx(0xc1e1)}` }
const BEDS = ['Bed one', 'Bed two', 'Bed three', 'Bed four', 'Bed five', 'Bed six', 'Bed seven', 'Bed eight']
/** The other two hosts' task: its Threads beside its chat, then as its whole page. */
const H = { p: [1, 2, 3, 4].map((n) => `th-${hx(0xc2a0 + n)}`), long: `th-${hx(0xc2e1)}` }
/** A lead whose list is too short to scroll: two plain results. */
const S = { p: [1, 2].map((n) => `th-${hx(0xc4a0 + n)}`) }
const LONG = ['**The digging log.**', '', ...Array.from({ length: 40 }, (_, i) => `Row ${i + 1}: dug over to a spade's depth, the stones barrowed to the path; the soil under the turf was dry and crumbled well.\n`), 'The last line of the log.'].join('\n')

const made: string[] = []
const lead = { task: '' }
const host = { task: '', sid: '' }
const leadShort = { task: '' }
/** Posted after the switch came on, so the sweep counts them whatever its moment is: one for 4, one for 7. */
const fresh = { both: '', narrow: '' }
let home = ''
let releaseServer: RestoreServerFlags | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height } })

const plain = plainOf(STAMP)
const fileOf = (task: string) => `${home}/org/threads/${task}.json`
const shot = (p: Page, l: Locator, name: string) => shotOf(p, l, `${OUT}/${name}.png`)

test.beforeAll(async ({ request }) => {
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
  // The short list's lead: two cards, seeded before its first read.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Sow the herbs ${STAMP}`, project: PROJECT_SHORT, source: 'local' })).task.id)
  leadShort.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT_SHORT })).task.id
  made.push(leadShort.task)
  fs.writeFileSync(fileOf(leadShort.task), JSON.stringify({ version: 1, taskId: leadShort.task, threads: [
    plain(S.p[0]!, 'Herb row one', 9, 'Yes: the parsley is sown in the first row.'),
    plain(S.p[1]!, 'Herb row two', 12, 'Yes: the chives are sown in the second row.'),
  ] }))
  await expect.poll(async () => (await threadsOf(request, leadShort.task)).some((t) => t.id === S.p[1]), { timeout: 30_000 }).toBe(true)
  fs.mkdirSync(OUT, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

/**
 * One frame of the rail: the cards drawn greyed, how far the list is scrolled, the card that has the focus.
 * The copies that play their leaving are read as the page changes (watchCopies), never per frame: a
 * frame may never be drawn while a copy lives.
 */
interface ClearFrame { greyed: string[]; top: number; on: string | null }
/** Frame by frame from now (ClearFrame). */
async function record(p: Page): Promise<void> {
  await p.evaluate((sel) => {
    const rec = { frames: [] as ClearFrame[], stop: false }
    ;(window as unknown as { __clear: typeof rec }).__clear = rec
    const tick = () => {
      if (rec.stop) return
      const root = document.querySelector(sel)
      rec.frames.push({
        greyed: Array.from(root?.querySelectorAll<HTMLElement>('[data-ack-stay][data-thread-id]:not([data-copy])') ?? []).map((c) => c.dataset.threadId!),
        top: Math.round(root?.querySelector('.org-rail-body')?.scrollTop ?? 0),
        on: (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-testid="org-thread"]')?.dataset.threadId ?? null,
      })
      requestAnimationFrame(tick)
    }
    tick()
  }, RAIL)
}
const stopRecord = (p: Page) => p.evaluate(() => { const r = (window as unknown as { __clear: { frames: ClearFrame[]; stop: boolean } }).__clear; r.stop = true; return r.frames })
/** The frames where the list's scroll or the focused card changed, as "frame: scroll, card". */
const told = (frames: readonly ClearFrame[]) => frames.flatMap((f, i) => (i === 0 || f.top !== frames[i - 1]!.top || f.on !== frames[i - 1]!.on ? [`${i}: ${f.top} px, ${f.on ?? 'no card'}`] : [])).join(' | ')

// ── 1. The switch off ──────────────────────────────────────────────────────────────────────────────────

test('threads_ack_clear off: an acknowledged card greys, and the list has no key and no bar row', async ({ page: off }) => {
  await preparePage(off, V, PROD, [CLEAR_ID, SWEEP_ID])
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

test('on, nothing greyed: no key; the row\'s room is kept, empty, with no mark and no ground', async ({ page }) => {
  await preparePage(page, V, ON, [SWEEP_ID])
  await openLead(page, PROJECT, A.p[1]!)
  await expect(rail(page).locator('[data-ack-stay]')).toHaveCount(0)
  await expect(topKey(page)).toHaveCount(0)
  // The room of the row, the list's first row: one key's line and nothing drawn, in its own place in the list.
  await expect(row(page)).toHaveCount(1)
  await expect(bar(page)).toHaveCount(0)
  const empty = await row(page).evaluate((el) => { const cs = getComputedStyle(el); return { kids: el.children.length, position: cs.position, ground: cs.backgroundColor, shadow: cs.boxShadow, stuck: el.hasAttribute('data-stuck'), line: el.getBoundingClientRect().height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) } })
  expect(empty).toEqual({ kids: 0, position: 'static', ground: 'rgba(0, 0, 0, 0)', shadow: 'none', stuck: false, line: 28 })
})

test('two cards acknowledged: the top key reads "Clear all (2)", a press lets both go in one motion, the key goes and the focus is on a card that stays', async ({ page }) => {
  await preparePage(page, V, ON, [SWEEP_ID])
  await openLead(page, PROJECT, A.p[1]!)
  // The two he greys are below the list's first card, which stays: a card that stays is in his view at the
  // press (the two greyed first cards, one opened whole, filled the view and left none: the focus rule's
  // no-card-in-view case, a jump, is the keys spec's).
  const [one, two] = [A.p[2]!, A.p[7]!]
  // The card he greys first, under his pointer when the row comes: where it stands on screen before and after.
  await openCard(page, one)
  const was = (await boxOf(card(page, one))).y
  await acknowledge(page, one)
  await expect(topKey(page)).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  await framesDrawn(page, 8)
  const now = (await boxOf(card(page, one))).y
  console.log(`clear-all-top: the acknowledged card stood at ${was}, with the row drawn at ${now}`)
  expect(Math.abs(now - was), 'the card under his pointer keeps its place as the key comes').toBeLessThanOrEqual(2)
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
  // What he sees at the press, the key's row gone with it: the first card that stays, its head whole in view.
  const first = (await focusNow(page, true)).first
  await record(page)
  await watchCopies(page, RAIL)
  await key.click()
  for (const id of [one, two]) await expect(card(page, id)).toHaveCount(0, { timeout: 30_000 })
  await expect(rail(page).locator('[data-testid="thread-leaving"]')).toHaveCount(0, { timeout: 15_000 })
  // The focus is read once more when the list stands still (keepFocusAfterClear): recorded until after that.
  await expect.poll(async () => (await focusNow(page)).on, { timeout: 15_000 }).toBe('org-thread-head')
  await framesDrawn(page, 30)
  const frames = await stopRecord(page)
  const seen = await stopCopies(page)
  page.off('request', heard)
  console.log(`clear-all-top: after the press, frame by frame (scroll, focused card): ${told(frames)}`)
  const goneAt = (id: string) => frames.findIndex((f) => !f.greyed.includes(id))
  expect(goneAt(one), 'the first card went').toBeGreaterThan(0)
  expect(new Set([one, two].map(goneAt)).size, 'both leave in the same frame').toBe(1)
  // Both copies are in the page together and their fades start on one clock (the press's), whether or not
  // a frame is drawn while both live (Linux WebKit draws its first frame after a click about 200 ms late).
  expect(seen.ids.sort(), 'the copies are the two cards').toEqual([one, two].sort())
  expect(seen.most, 'the two copies play the one close').toBe(2)
  expect(startSpread(seen), `their fades start in the same frame (starts ${JSON.stringify(seen.starts)})`).toBeLessThanOrEqual(ONE_FRAME_MS)
  expect(writes, 'Clear all writes nothing').toEqual([])
  // The list holds still where he reads: a card that stays was in his view, so nothing is scrolled for the focus.
  expect(Math.max(...frames.map((f) => f.top)), 'the list is never scrolled for the focus (px)').toBe(0)
  // The key goes with the last greyed card and the row is the list's bar no more (its room stays).
  await expect(topKey(page)).toHaveCount(0)
  await expect(bar(page)).toHaveCount(0)
  await expect.soft(row(page), 'the row\'s room stays').toHaveCount(1)
  // The focus: on the head of the first card that stayed in his view at the press, never the page, never out of sight.
  const at = await focusNow(page)
  console.log(`clear-all-top: at the press the first card that stays in view was ${first}; after it the focus is on ${at.on} of ${at.card}, in view ${at.inView} (the first in view now: ${at.first})`)
  expect(first, 'a card that stays is in view').not.toBeNull()
  expect(at.card, 'the focus is on the first card that stays in his view').toBe(first)
  expect(at.inView, 'the focused head is in his view').toBe(true)
  await shot(page, rail(page), 'clear-only-1440-light-after')

  // A press still on its way to the server keeps its card through the clear: the key is still there, counts it, and keeps the focus.
  // (A box's own Acknowledge greys the box at the press; the card greys whole once the server has answered: useAckStay.tsx.)
  const [sent, held] = [A.p[5]!, A.p[6]!]
  await acknowledge(page, sent)
  let letGo!: () => void
  const gate = new Promise<void>((r) => { letGo = r })
  const holdWrite = async (route: Route) => { if (route.request().method() === 'PATCH') await gate; await route.continue() }
  await page.route(new RegExp(held), holdWrite)
  const heldCard = card(page, held)
  const heldGrey = heldCard.locator('[data-ack-stay-box]')
  await heldCard.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
  if (await heldCard.getByTestId('org-thread-folded').count()) await heldCard.getByTestId('org-thread-show').click()
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(held), { timeout: 60_000 })
  await heldCard.locator('[data-testid="org-thread-ack-all"], [data-testid="org-thread-ack"], [data-testid="org-thread-entry-ack"]').first().click()
  await expect(heldGrey.or(heldCard.and(page.locator('[data-ack-stay]'))).first(), 'greyed at the press, its write still out').toBeVisible({ timeout: 30_000 })
  await expect(topKey(page)).toHaveText(`${CLEAR_ALL_WORD} (2)`, { timeout: 30_000 })
  // A greyed box is marked on the box, not on its card, and has no Clear all of its own: the top key is its
  // Clear all (QA 2026-12-17 read the card's mark and the card's foot key after a box's Acknowledge).
  if (await heldGrey.count()) {
    await expect(heldCard).not.toHaveAttribute('data-ack-stay', '')
    await expect(heldGrey.getByTestId('thread-ack-stay-clear')).toHaveCount(0)
  }
  await topKey(page).click()
  await expect(card(page, sent)).toHaveCount(0, { timeout: 30_000 })
  await expect(heldGrey.or(heldCard.and(page.locator('[data-ack-stay]'))).first(), 'the press on its way keeps its grey through the clear').toBeVisible()
  await expect(topKey(page)).toHaveText(`${CLEAR_ALL_WORD} (1)`)
  await framesDrawn(page, 8)
  await expect(topKey(page), 'the key still there after the press keeps the focus').toBeFocused()
  // Its write answered: the card greys whole, and the next press lets it go.
  letGo()
  expect((await answered).status()).toBe(200)
  await page.unroute(new RegExp(held), holdWrite)
  await greyed(heldCard)
  await topKey(page).click()
  await expect(card(page, held)).toHaveCount(0, { timeout: 30_000 })
  await expect(topKey(page)).toHaveCount(0)
})

// ── 4. A list too short to scroll ──────────────────────────────────────────────────────────────────────

test('a list too short to scroll: the pressed card and the card above it stand where they stood as the key comes and goes', async ({ page: short }) => {
  await preparePage(short, V_SHORT, ON, [SWEEP_ID])
  await openLead(short, PROJECT_SHORT, S.p[0]!)
  const [above, pressed] = [S.p[0]!, S.p[1]!]
  const room = await scroller(short).evaluate((el) => el.scrollHeight - el.clientHeight)
  expect(room, 'the list does not scroll').toBeLessThanOrEqual(0)
  await shot(short, rail(short), 'short-list-1-before')
  // Every frame for 4.5 s from his press, the pointer left on it (the QA walk of 2026-12-16: the card and
  // the Undo under his pointer went down 44 px, 1.5 to 3 s after the press, in a list that cannot scroll).
  await openCard(short, pressed)
  const tracks = { pressed: cardSel(pressed), above: cardSel(above) }
  const came = await placeAfter(short, tracks, () => acknowledge(short, pressed))
  await expect(topKey(short)).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  console.log(`clear-all-top: short list, 4.5 s from the press: the pressed card stood at ${came.of.pressed!.top} and moved at most ${came.of.pressed!.moved} px (first at ${came.of.pressed!.at ?? 'no'} ms); the card above it at ${came.of.above!.top}, at most ${came.of.above!.moved} px (first at ${came.of.above!.at ?? 'no'} ms); the list's scroll (ms: px): ${came.scroll}`)
  expect(came.of.pressed!.moved, 'the card he pressed keeps its place as the key comes (px, every frame for 4.5 s)').toBeLessThanOrEqual(2)
  expect(came.of.above!.moved, 'the card above it keeps its place as the key comes (px, every frame for 4.5 s)').toBeLessThanOrEqual(2)
  await expect(bar(short)).toHaveCount(1)
  await shot(short, rail(short), 'short-list-2-after-acknowledge')
  // The press: the greyed card goes, the key goes, and the card that stays does not move for it; it takes the focus.
  const went = await placeAfter(short, { above: cardSel(above) }, () => topKey(short).click())
  await expect(card(short, pressed)).toHaveCount(0, { timeout: 30_000 })
  await expect(rail(short).locator('[data-testid="thread-leaving"]')).toHaveCount(0, { timeout: 15_000 })
  await expect(topKey(short)).toHaveCount(0)
  console.log(`clear-all-top: short list, 4.5 s from the clear: the card that stays stood at ${went.of.above!.top} and moved at most ${went.of.above!.moved} px (first at ${went.of.above!.at ?? 'no'} ms); the list's scroll (ms: px): ${went.scroll}`)
  expect(went.of.above!.moved, 'the card that stays keeps its place as the key goes (px, every frame for 4.5 s)').toBeLessThanOrEqual(2)
  expect(Math.abs(went.of.above!.top! - came.of.above!.top!), 'the card that stays stands where it stood before his press').toBeLessThanOrEqual(2)
  await expect.poll(async () => (await focusNow(short)).on, { timeout: 15_000 }).toBe('org-thread-head')
  const f = await focusNow(short)
  expect(f.card, 'the focus is on the card that stays').toBe(above)
  expect(f.inView, 'the focused head is in his view').toBe(true)
})

/** Under a count the row holds no key, and its keys' line is there for the one that may come: no Clear all, nothing unseen in its place. */
async function noKeyInRow(p: Page): Promise<void> {
  await expect(rail(p).getByTestId('thread-list-bar-keys'), 'the keys\' line is there before the key').toHaveCount(1)
  await expect(rail(p).locator('[data-testid="thread-list-bar-keys"] > *'), 'no key in the row').toHaveCount(0)
}

// ── 5. With the sweep on too ───────────────────────────────────────────────────────────────────────────

test('with threads_sweep on too: one row, the count at the left and the key at the right; the count\'s jump lands a card below the row', async ({ page: both }) => {
  await preparePage(both, V, [...ON, SWEEP_ID], [])
  await openLead(both, PROJECT, fresh.both)
  await expect(countKey(both)).toHaveText(/^\d+ (to acknowledge|new)$/, { timeout: 30_000 })
  // Nothing greyed yet: the row holds the count and no key, its keys' line there for the one that may come (ThreadListBar.tsx).
  await expect(row(both)).toHaveCount(1)
  await noKeyInRow(both)
  await acknowledge(both, A.p[3]!)
  const key = topKey(both)
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  await expect(countKey(both)).toHaveText(/^\d+ (to acknowledge|new)$/)
  // One row, the count at its left, the key at its right edge: side by side from the keys' threshold
  // up, the key on the line under the count's in a narrower row (the row's width alone decides: thread-list-bar.css).
  await expect(row(both)).toHaveCount(1)
  await expect(row(both).getByTestId('thread-sweep')).toHaveCount(1)
  const r = await boxOf(row(both)), c = await boxOf(countKey(both)), k = await boxOf(key)
  const inner = await rowInner(both)
  if (inner >= KEYS_BESIDE) {
    expect(Math.abs((c.y + c.height / 2) - (k.y + k.height / 2)), `a row ${inner} px wide: the count and the key are on one line`).toBeLessThanOrEqual(3)
    expect(c.x + c.width, 'the count ends before the key').toBeLessThan(k.x)
  } else {
    expect(k.y, `a row ${inner} px wide: the key is on the line under the count's`).toBeGreaterThanOrEqual(c.y + c.height - 1)
  }
  expect(c.x - r.x, 'the count is at the row\'s left').toBeLessThanOrEqual(12)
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
  await noKeyInRow(both)
  await expect(row(both)).toHaveCount(1)
  await expect(countKey(both)).toBeVisible()
})

// ── 6. The list's two other hosts ──────────────────────────────────────────────────────────────────────

type Host = 'pane' | 'only'
const panelSel = () => `.main-page-session-column .session-panel[data-session-id="${host.sid}"]`
const hostRoot = (where: Host) => `${panelSel()} [data-testid="${where === 'pane' ? 'session-threads-pane' : 'threads-only-view'}"]`
const hostScroller = (where: Host) => (where === 'pane' ? `${panelSel()} .session-threads-body` : `${panelSel()} [data-testid="threads-only-view"]`)

/** In `where`: he acknowledges `id`, the key comes at the top of the list's scroller, below what a header covers, and its press lets the card go. */
async function hostWalk(p: Page, where: Host, id: string): Promise<void> {
  await preparePage(p, V, ON, [SWEEP_ID])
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
  await expect(bar(p, root)).toHaveCount(0)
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
  await expect(bar(p, root)).toHaveCount(0)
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

// ── 7. Narrow and dark, both on ───────────────────────────────────

test('390 px wide and dark with both on: one row, the key at the right on the line under the count, nothing overlaps', async ({ page: narrow }) => {
  await preparePage(narrow, { width: 1440, height: 900, theme: 'dark' }, [...ON, SWEEP_ID], [])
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
  // A narrow row (under the keys' threshold, thread-list-bar.css): the count's line first, the key on the line under it.
  expect(k.y, 'the key stands on the line under the count').toBeGreaterThanOrEqual(c.y + c.height - 0.5)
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
  // A second key in the slot (another key of the list will stand there): the keys are still one line,
  // inside the row, above every line the sweep draws under its count (thread-list-bar.css).
  const two = await row(narrow).evaluate((el) => {
    const slot = el.querySelector<HTMLElement>('[data-testid="thread-list-bar-keys"]')!
    const own = slot.querySelector<HTMLElement>('[data-testid="thread-list-clear"]')!
    const more = own.cloneNode(true) as HTMLElement
    more.removeAttribute('data-testid'); more.removeAttribute('aria-label'); more.textContent = 'Organize'
    slot.insertBefore(more, own)
    const box = (x: Element) => { const b = x.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height } }
    const out = { row: box(el), slot: box(slot), keys: [box(more), box(own)], line: box(el.querySelector('.thread-sweep-top')!), under: Array.from(el.querySelectorAll('.thread-sweep > :not(.thread-sweep-top)')).filter((x) => x.getBoundingClientRect().width > 0).map(box) }
    more.remove()
    return out
  })
  console.log(`clear-all-top: two keys at 390 px: the slot is ${two.slot.height} px tall, the count's line ${two.line.height} px`)
  // On a phone a line of keys under a count is a finger tall (44 px), as the count's line is.
  expect(two.slot.height, 'two keys: the keys are one line tall').toBeLessThanOrEqual(44.5)
  expect(two.slot.height, 'two keys: no taller than the count\'s line').toBeLessThanOrEqual(two.line.height + 0.5)
  expect(two.slot.y, 'two keys: under the count\'s line').toBeGreaterThanOrEqual(two.line.y + two.line.height - 0.5)
  expect(Math.abs(two.keys[0]!.y - two.keys[1]!.y), 'two keys: side by side').toBeLessThanOrEqual(0.5)
  expect(two.keys[0]!.x + two.keys[0]!.width, 'two keys: one after the other').toBeLessThanOrEqual(two.keys[1]!.x + 0.5)
  expect(two.slot.x + two.slot.width, 'two keys: inside the row').toBeLessThanOrEqual(two.row.x + two.row.width + 0.5)
  expect(two.slot.x, 'two keys: inside the row').toBeGreaterThanOrEqual(two.row.x - 0.5)
  for (const u of two.under) expect(overlap(u, two.slot), 'two keys: over no line the sweep draws under its count').toBe(false)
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
