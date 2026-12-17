/**
 * "Clear all" at the top of the Threads list (experiment threads_ack_clear;
 * web/src/components/org/ThreadListBar.tsx), as a QA walk of the deployed build measured it on
 * 2026-12-16 (Chromium 1440 x 900). Invented garden data.
 *
 *  1. One card alone, in a list that cannot scroll: the walk saw its top go from 145 to 189 px, the
 *     Undo under his pointer with it, 1.5 to 3 s after his Acknowledge. Here his write is answered 2 s
 *     late, and the card and its Undo are read every frame from the press until 4.5 s after the
 *     answer, and stand still.
 *  2. The focus after a press on the key, by Enter (after Tab to the key), by Space and by the mouse,
 *     with threads_sweep off and on: the walk saw it land on a card 6083 px down (Enter, the greyed
 *     card far below his view) and 1533 px above the view (the sweep on, the greyed card above it).
 *     Here it lands on the head of a card that stays, whole in his view, every time.
 * Condition waits only, but for the 4.5 s the place is read. Never production.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, cardSel, openCard, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { acknowledge, card, countKey, focusNow, hx, placeAfter, plainOf, rail, scroller, shotOf, threadsOf, topKey } from './thread-clear-all-top-helpers'
import { CLEAR_ALL_WORD } from '../../../web/src/components/org/stay-words'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden rows ${STAMP}`
const PROJECT_ONE = `Garden gate ${STAMP}`
const OUT = process.env.CLEAR_OUT ?? 'test-results/thread-clear-all-top'
const V: View = { width: 1440, height: 900, theme: 'light' }
const NEW_SCREEN = 'threads_request_view'
const ON = [...PROD, 'threads_ack_clear']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, [SWEEP_ID]: true, threads_one_card: true, threads_ack_stays: true }

/** The lead's list: twelve plain results, so his view holds a few and the rest are far above or below it. */
const K = Array.from({ length: 12 }, (_, i) => `th-${hx(0xc6a0 + i + 1)}`)
/** A lead with one card. */
const ONE = `th-${hx(0xc7a1)}`

const made: string[] = []
const lead = { task: '' }
let home = ''
let news = ''
let releaseServer: RestoreServerFlags | undefined
const plain = plainOf(STAMP)
const fileOf = (task: string) => `${home}/org/threads/${task}.json`

test.describe.configure({ mode: 'serial' })
test.setTimeout(400_000)
test.use({ viewport: { width: V.width, height: V.height } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  home = (await discoverBrowserFixture(TEST_PORT)).walnutHome
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  const seed = async (project: string, work: string, threads: unknown[], last: string): Promise<string> => {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `${work} ${STAMP}`, project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    // Seeded once, before the server first reads the node.
    fs.writeFileSync(fileOf(task), JSON.stringify({ version: 1, taskId: task, threads }))
    await expect.poll(async () => (await threadsOf(request, task)).some((t) => t.id === last), { timeout: 30_000 }).toBe(true)
    return task
  }
  lead.task = await seed(PROJECT, 'Hoe the rows', K.map((id, i) => plain(id, `Row ${i + 1}`, 40 - i, `Yes: row ${i + 1} is hoed and the weeds are on the heap.`)), K[11]!)
  // News written with the sweep's switch on: unseen since it came on, so its count is drawn.
  news = (await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${lead.task}/threads/open`, { title: `Water butt ${STAMP}`, text: 'The water butt is full.', from: 'node', state: 'answered', reply: 'The water butt is full. All of it, as asked.' })).thread.id
  await seed(PROJECT_ONE, 'Oil the gate', [plain(ONE, 'The gate', 9, 'Yes: the gate is oiled and swings shut.')], ONE)
  fs.mkdirSync(OUT, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

// ── 1. One card alone ──────────────────────────────────────────────────────────────────────────────────

test('one card alone in a list that cannot scroll: the card and the Undo under his pointer stand still for 4.5 s as the key comes', async ({ page }) => {
  await preparePage(page, V, ON, [SWEEP_ID, NEW_SCREEN])
  await openLead(page, PROJECT_ONE, ONE)
  expect(await scroller(page).evaluate((el) => el.scrollHeight - el.clientHeight), 'the list does not scroll').toBeLessThanOrEqual(0)
  await openCard(page, ONE)
  // His write answered 2 s late, as on the walk's busy host: a box greys at the press, the card greys whole only
  // at the answer, which redraws what is under his still pointer (the moment the old row's hold let go).
  await page.route(new RegExp(ONE), async (route: Route) => { if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 2_000)); await route.continue() })
  // When his write was answered and the card greyed, from the press (the test's own clock: about, not to the frame).
  let answered = 0
  const came = await placeAfter(page, { card: cardSel(ONE), undo: `${cardSel(ONE)} [data-testid="thread-ack-stay-undo"]` }, async () => { const from = Date.now(); await acknowledge(page, ONE); answered = Date.now() - from })
  await expect(topKey(page)).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  console.log(`clear-all-top-keys: one card, 4.5 s from the press: its top stood at ${came.of.card!.top} and moved at most ${came.of.card!.moved} px (first at ${came.of.card!.at ?? 'no'} ms); its Undo at ${came.of.undo!.top}, at most ${came.of.undo!.moved} px (first at ${came.of.undo!.at ?? 'no'} ms); his write answered and the card greyed about ${answered} ms after it; the list's scroll (ms: px): ${came.scroll}`)
  expect(came.of.card!.moved, 'the card keeps its place as the key comes (px, every frame for 4.5 s)').toBeLessThanOrEqual(2)
  expect(came.of.undo!.top, 'the Undo was drawn').not.toBeNull()
  expect(came.of.undo!.moved, 'the Undo under his pointer keeps its place (px, every frame for 4.5 s)').toBeLessThanOrEqual(2)
  await shotOf(page, rail(page), `${OUT}/one-card-after-acknowledge.png`)
})

// ── 2. The focus after a press by Enter, by Space, by the mouse ───────────────────────────────────────

type By = 'Enter' | 'Space' | 'mouse'
/** One press: the card he greys, where his view stands at the press (the list's top, or far down it), and how he presses the key. */
interface Walk { by: By; greys: string; view: 'top' | 'down' }

/** His own scroll of the list, by the wheel over its middle. */
async function wheel(page: Page, by: number): Promise<void> {
  const box = (await scroller(page).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, by)
  await framesDrawn(page, 12)
}

/**
 * The key that moves the focus to the next control. WebKit keeps Safari's default: Tab skips buttons,
 * Option+Tab reaches every control (as sidebar-status-items.spec.ts and board-kanban-narrow.spec.ts say).
 */
const tabKey = (page: Page, back = false) => `${page.context().browser()?.browserType().name() === 'webkit' ? 'Alt+' : ''}${back ? 'Shift+' : ''}Tab`

/** Tab from the pane's own tabs to the key: the keys of a person who does not use the mouse. */
async function tabTo(page: Page, key: Locator): Promise<void> {
  await rail(page).getByRole('tab').first().focus()
  for (let n = 0; n < 40 && !(await key.evaluate((el) => el === document.activeElement)); n++) await page.keyboard.press(tabKey(page))
  await expect(key, 'Tab reaches the key').toBeFocused()
}

/** Shift+Tab from the head of the list's first card back to the key: the row is the list's first, so a few presses (QA 2026-12-17: 25 presses did not reach it in WebKit, with plain Shift+Tab). */
async function backTabTo(page: Page, key: Locator): Promise<number> {
  await rail(page).locator('[data-testid="org-thread"]:not([data-copy]) [data-testid="org-thread-head"]').first().focus()
  let n = 0
  for (; n < 10 && !(await key.evaluate((el) => el === document.activeElement)); n++) await page.keyboard.press(tabKey(page, true))
  await expect(key, 'Shift+Tab from the first card reaches the key').toBeFocused()
  return n
}

async function pressAndRead(page: Page, sweep: boolean, w: Walk): Promise<void> {
  await acknowledge(page, w.greys)
  await wheel(page, w.view === 'top' ? -20_000 : 1_500)
  const key = topKey(page)
  await expect(key).toHaveText(`${CLEAR_ALL_WORD} (1)`, { timeout: 30_000 })
  await expect(key).toBeVisible()
  const top = await scroller(page).evaluate((el) => el.scrollTop)
  if (w.view === 'top') expect(top, 'his view is at the list\'s top').toBe(0)
  else expect(top, 'his view is far down the list').toBeGreaterThan(1_000)
  if (w.view === 'top') console.log(`clear-all-top-keys: Shift+Tab from the first card's head reached the key in ${await backTabTo(page, key)} presses`)
  if (w.by !== 'mouse') await tabTo(page, key)
  const atPress = await scroller(page).evaluate((el) => Math.round(el.scrollTop))
  // What he sees at the press: the first card that stays, its head whole in view (with the sweep off the row covers nothing once the key left).
  const first = (await focusNow(page, !sweep)).first
  if (w.by === 'mouse') await key.click()
  else await page.keyboard.press(w.by)
  await expect(card(page, w.greys)).toHaveCount(0, { timeout: 30_000 })
  await expect(rail(page).locator('[data-testid="thread-leaving"]')).toHaveCount(0, { timeout: 15_000 })
  await expect(topKey(page)).toHaveCount(0)
  await expect.poll(async () => (await focusNow(page)).on, { timeout: 15_000 }).toBe('org-thread-head')
  await framesDrawn(page, 30)
  const at = await focusNow(page)
  const y = await page.evaluate(() => Math.round((document.activeElement as HTMLElement).getBoundingClientRect().top))
  console.log(`clear-all-top-keys: sweep ${sweep ? 'on' : 'off'}, ${w.by}, the greyed card ${w.view === 'top' ? 'far below' : 'above'} his view (scrolled ${atPress} px at the press): the focus is on ${at.on} of ${at.card} at ${y} px, in view ${at.inView} (the first in view at the press: ${first}, now: ${at.first})`)
  expect(at.inView, `${w.by}: the focused head is whole in his view`).toBe(true)
  expect(at.card, `${w.by}: the focus is on a card that stays`).not.toBe(w.greys)
  if (w.view === 'top') {
    expect(await scroller(page).evaluate((el) => el.scrollTop), `${w.by}: nothing is scrolled for the focus`).toBe(0)
    expect(at.card, `${w.by}: the focus is on the first card that stays in his view`).toBe(first)
  }
}

for (const sweep of [false, true]) {
  test(`threads_sweep ${sweep ? 'on' : 'off'}: after a press on the key by Enter, by Space and by the mouse the focus is on a card in his view`, async ({ page }) => {
    await preparePage(page, V, sweep ? [...ON, SWEEP_ID] : ON, sweep ? [NEW_SCREEN] : [SWEEP_ID, NEW_SCREEN])
    await openLead(page, PROJECT, sweep ? news : K[0]!)
    if (sweep) await expect(countKey(page)).toHaveText(/^\d+ (to acknowledge|new)$/, { timeout: 30_000 })
    // Each press greys a card of its own: far below his view for Enter at the list's top, above it for the two made far down the list.
    const mine = sweep ? [K[10]!, K[2]!, K[3]!] : [K[11]!, K[0]!, K[1]!]
    const walks: Walk[] = [{ by: 'Enter', greys: mine[0]!, view: 'top' }, { by: 'Space', greys: mine[1]!, view: 'down' }, { by: 'mouse', greys: mine[2]!, view: 'down' }]
    for (const w of walks) await pressAndRead(page, sweep, w)
  })
}
