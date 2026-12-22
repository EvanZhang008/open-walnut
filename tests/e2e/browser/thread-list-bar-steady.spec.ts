/**
 * The Threads list's bar row holds still and covers nothing he focuses
 * (web/src/components/org/ThreadListBar.tsx, web/src/styles/thread-list-bar.css).
 *
 *  1. Clear all comes and its number grows: nothing else moves. The keys are at the row's right and
 *     Clear all is the first of them, so it comes, and gains a digit, at the left of List / Tree and
 *     Organize: the count key, the decisions key, List / Tree and Organize stand at the same pixel
 *     with no key, with "Clear all (1)", "(9)" and "(10)", and the row is as tall (QA 2026-12-20:
 *     about 7 px a digit). Ten real Acknowledges.
 *  2. A control that takes the keyboard focus is never under the row kept at the list's top: walking
 *     back up a scrolled list with Shift+Tab, in the Org page's rail AND in a task's Threads-only page
 *     (its see-through header over the scroller's top as well), what has the focus is below the row
 *     at every step. The guard of the class is the table PLACES: a new layout the list is drawn in is
 *     a new line there.
 *  3. Threads only: a Tree row picked with Enter lands its card below the row too.
 * Invented garden data only.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, RAIL, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { acknowledge, hx, plainOf, threadsOf, topKey } from './thread-clear-all-top-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden steady ${STAMP}`
/** A wide window: the rail's row beside the chat. */
const V: View = { width: 1800, height: 900, theme: 'light' }
const ON = [...PROD, 'threads_ack_clear', 'threads_cards_tree', 'threads_organize', 'threads_sweep']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, [SWEEP_ID]: true, threads_one_card: true, threads_ack_stays: true }

const A = Array.from({ length: 12 }, (_, i) => `th-${hx(0xd1a0 + i + 1)}`)
const H = Array.from({ length: 10 }, (_, i) => `th-${hx(0xd2a0 + i + 1)}`)
const made: string[] = []
const lead = { task: '' }
const host = { task: '', sid: '' }
let home = ''
let releaseServer: RestoreServerFlags | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(400_000)
test.use({ viewport: { width: V.width, height: V.height } })

const plain = plainOf(STAMP)
const fileOf = (task: string) => `${home}/org/threads/${task}.json`

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  home = walnutHome
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig the beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  fs.writeFileSync(fileOf(lead.task), JSON.stringify({ version: 1, taskId: lead.task, threads: A.map((id, i) => plain(id, `Bed ${i + 1}`, 40 - i)) }))
  await expect.poll(async () => (await threadsOf(request, lead.task)).length, { timeout: 30_000 }).toBe(A.length)
  // A task whose Threads are its whole page (Threads only), with a session for its panel.
  host.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Rake the paths ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(host.task)
  await send(request, 'patch', `/api/tasks/${host.task}`, { threads_on: true, threads_only: true })
  fs.writeFileSync(fileOf(host.task), JSON.stringify({ version: 1, taskId: host.task, threads: H.map((id, i) => plain(id, `Path ${i + 1}`, 30 - i, `Yes: path ${i + 1} is raked and edged.`)) }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: host.task })
  await expect.poll(async () => (host.sid = (await (await request.get(`/api/tasks/${host.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const t of [lead.task, host.task]) if (t) fs.rmSync(fileOf(t), { force: true })
  for (const id of made) await removeTask(request, id)
})

/** Where everything in the row stands across it: each key's left edge and width, by name (the list scrolls under his Acknowledges, so no top is read). */
const rowPlaces = (page: Page, root: string) => page.evaluate((sel) => {
  const row = document.querySelector<HTMLElement>(`${sel} .thread-list-bar`)!
  const out: Record<string, string> = {}
  const put = (name: string, el: Element | null) => { if (el) { const r = el.getBoundingClientRect(); out[name] = `${r.left.toFixed(1)} + ${r.width.toFixed(1)}` } }
  put('row', row)
  put('count', row.querySelector('[data-testid="thread-sweep-key"]'))
  // The words in the count key's place (nothing recent unseen): they name how many older cards are left, so only where they start is read.
  const said = row.querySelector('[data-testid="thread-sweep-said"]')
  if (said) out.said = `${said.getBoundingClientRect().left.toFixed(1)} +`
  put('decisions', row.querySelector('[data-testid="thread-sweep-open"]'))
  put('list', row.querySelector('[data-testid="org-threads-view-list"]'))
  put('tree', row.querySelector('[data-testid="org-threads-view-tree"]'))
  row.querySelectorAll('.thread-list-bar-keys > :not([data-testid="thread-list-clear"])').forEach((el, i) => put(`key ${i}`, el))
  const clear = row.querySelector('[data-testid="thread-list-clear"]')?.getBoundingClientRect()
  // Clear all's right edge against the left edge of the key after it (px): it stands at their left.
  const next = row.querySelector('[data-testid="thread-list-clear"]')?.nextElementSibling?.getBoundingClientRect()
  return { places: out, clearToNext: clear && next ? next.left - clear.right : null, height: row.getBoundingClientRect().height }
}, root)

/**
 * Walks back up the scrolled list with Shift+Tab from its last card: what has the focus is never under
 * the row kept at the top. Returns how often the list scrolled up for the focus (the walk must have
 * made it scroll, or it proved nothing).
 */
async function walkBackUp(page: Page, root: string, what: string): Promise<void> {
  await expect(page.locator(`${root} [data-thread-list-bar]`), `${what}: the row is kept at the list's top`).toHaveCount(1)
  // The list at its end, the focus on its last card's head (placed with no scroll: the walk does the scrolling).
  const start = await page.evaluate((root) => {
    const list = document.querySelector<HTMLElement>(`${root} [data-testid="org-threads"]`)!
    let box: HTMLElement | null = list
    while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    box!.scrollTop = box!.scrollHeight
    const heads = list.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy]) [data-testid="org-thread-head"]')
    heads[heads.length - 1]!.focus({ preventScroll: true })
    return { top: box!.scrollTop, cards: heads.length }
  }, root)
  expect(start.top, `${what}: the list scrolls`).toBeGreaterThan(200)
  const under: string[] = []
  let scrolledUp = 0
  let last = start.top
  for (let i = 0; i < 120; i++) {
    await page.keyboard.press('Shift+Tab')
    const at = await page.evaluate((root) => {
      const list = document.querySelector<HTMLElement>(`${root} [data-testid="org-threads"]`)!
      let box: HTMLElement | null = list
      while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement
      const bar = list.querySelector(':scope > [data-thread-list-bar]')
      const a = document.activeElement
      if (!a || a === document.body || !list.contains(a)) return { left: true, inBar: false, top: 0, floor: 0, scroll: 0, name: '', card: '' }
      const r = a.getBoundingClientRect()
      const at = { left: false, inBar: !!bar && bar.contains(a), top: r.top, floor: bar ? bar.getBoundingClientRect().bottom : 0, scroll: box!.scrollTop, name: a.getAttribute('data-testid') || a.tagName, card: a.closest('[data-thread-id]')?.getAttribute('data-thread-id') || '' }
      // A reply field keeps Shift+Tab to itself (the composer's own key): the walk goes on from its card's head, placed with no scroll, so the next step is the keyboard's again.
      if (a.matches('textarea, input')) a.closest('[data-testid="org-thread"]')?.querySelector<HTMLElement>('[data-testid="org-thread-head"]')?.focus({ preventScroll: true })
      return at
    }, root)
    if (at.left || at.inBar) break
    if (at.scroll < last - 0.5) scrolledUp += 1
    last = at.scroll
    if (at.top < at.floor - 0.5) under.push(`${at.name} of ${at.card}: top ${at.top.toFixed(1)} above the row's bottom ${at.floor.toFixed(1)}`)
  }
  expect(under, `${what}: nothing that took the focus stood under the row`).toEqual([])
  // The walk went past the view's top: the list scrolled up for the focus, or it proved nothing.
  expect(scrolledUp, `${what}: the walk scrolled the list up for the focus`).toBeGreaterThan(0)
}

const panelOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${host.sid}"]`)
const ONLY = '[data-testid="threads-only-view"]'

/** Every layout the list is drawn in with its row kept at the top: a new one is a new line here. */
const PLACES: Array<{ name: string; root: string; open: (page: Page) => Promise<Locator> }> = [
  { name: 'the Org page\'s rail', root: RAIL, open: async (page) => openLead(page, PROJECT, A[0]!) },
  { name: 'a task\'s Threads-only page', root: ONLY, open: async (page) => {
    await seedColumns(page, [host.sid])
    await loadHome(page)
    const view = panelOf(page).getByTestId('threads-only-view')
    await expect(view).toBeVisible({ timeout: 30_000 })
    await expect(view.locator(`[data-testid="org-thread"][data-thread-id="${H[0]}"]`)).toBeAttached({ timeout: 30_000 })
    return view
  } },
]

for (const place of PLACES) {
  test(`a control focused with the keyboard is never under the bar row: ${place.name}`, async ({ page }) => {
    // A short window, so the list scrolls with its row still within its share of the view.
    await preparePage(page, { ...V, width: 1440, height: 700 }, ON)
    await place.open(page)
    await walkBackUp(page, place.root, place.name)
  })
}

test('Threads only: a Tree row picked with Enter lands its card below the bar row, the focus in it', async ({ page }) => {
  await preparePage(page, { ...V, width: 1440, height: 700 }, ON)
  const view = await PLACES[1]!.open(page)
  await view.getByTestId('org-threads-view-tree').click()
  await expect(view.getByTestId('org-threads-tree')).toBeVisible()
  // The oldest card: the last of the list, out of the view.
  const id = H[0]!
  const open = view.locator(`[data-testid="org-request-tree-row"][data-thread-id="${id}"]`).getByTestId('org-request-tree-open').first()
  await open.focus()
  // sweep-keys: the focused row button's own Enter, no swept card takes it.
  await page.keyboard.press('Enter')
  await expect(view.getByTestId('org-threads-tree')).toHaveCount(0)
  const card = view.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  await expect(card).toHaveAttribute('data-focused', 'true')
  await expect.poll(() => card.evaluate((el) => el.contains(document.activeElement) && document.activeElement !== document.body)).toBe(true)
  await page.waitForTimeout(1500)
  const at = await card.evaluate((el) => {
    const bar = el.closest('[data-testid="org-threads"]')!.querySelector(':scope > [data-thread-list-bar]')
    const a = document.activeElement!
    return { card: el.getBoundingClientRect().top, focus: a.getBoundingClientRect().top, floor: bar ? bar.getBoundingClientRect().bottom : -1, inCard: el.contains(a) }
  })
  expect(at.floor, 'the row is kept at the list\'s top').toBeGreaterThan(0)
  expect(at.inCard, 'the focus stays in the card').toBe(true)
  expect(at.card, 'the card\'s top is below the row').toBeGreaterThanOrEqual(at.floor - 0.5)
  expect(at.focus, 'what has the focus is below the row').toBeGreaterThanOrEqual(at.floor - 0.5)
})

// Last: its ten Acknowledges take ten cards off the rail's list, which the walks above need whole.
test('the bar row moves nothing when only Clear all\'s number changes: no key, (1), (9), (10)', async ({ page }) => {
  await preparePage(page, V, ON)
  await openLead(page, PROJECT, A[A.length - 1]!)
  const key = topKey(page)
  await expect(key).toHaveCount(0)
  await expect(page.locator(`${RAIL} .thread-sweep-top`), 'the sweep draws its line').toBeVisible({ timeout: 30_000 })
  const before = await rowPlaces(page, RAIL)
  expect(Object.keys(before.places)).toEqual(expect.arrayContaining(['list', 'tree', 'key 0']))
  // The sweep is on: its place at the row's left holds the count key, or, in a list whose cards are all from
  // before the switch (this one), the words that stand in the key's place. One of the two, and it is read.
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-key"], ${RAIL} [data-testid="thread-sweep-said"]`)).toHaveCount(1)
  expect(['count', 'said'].filter((k) => k in before.places), 'the count key, or the words in its place, is in the row').toHaveLength(1)
  const read: Array<{ n: number; row: Awaited<ReturnType<typeof rowPlaces>> }> = []
  for (let n = 1; n <= 10; n++) {
    await acknowledge(page, A[A.length - n]!)
    await expect(key).toHaveText(`Clear all (${n})`, { timeout: 30_000 })
    if (n === 1 || n === 9 || n === 10) read.push({ n, row: await rowPlaces(page, RAIL) })
  }
  for (const { n, row } of read) {
    expect(row.places, `with Clear all (${n}) the count and every other key stand where they stood with no key`).toEqual(before.places)
    expect(row.height, `with Clear all (${n}) the row is as tall`).toBe(before.height)
    expect(Math.abs(row.clearToNext! - 6), `Clear all (${n}) stands at the left of the keys that are always there, the keys' gap away (px off 6)`).toBeLessThanOrEqual(0.5)
  }
})
