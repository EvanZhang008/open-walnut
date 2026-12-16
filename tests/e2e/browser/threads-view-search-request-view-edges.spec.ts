/**
 * The Threads search in the new Threads screen (threads_request_view with threads_search), the cases
 * around a hit's page (2026-12-10 review of threads-view-search-request-view.spec.ts, which walks the
 * plain hit in each entry). Real clicks at 800 wide:
 *
 *   - a hit on a thread of a task below, drawn on the lead as its old card: that card is brought up,
 *     never the lead's own request that has the same number (numbers are per node), and no page opens;
 *   - a hit on a thread merged into another: the page drawn is the other's, and clearing gives the
 *     list back where it stood as the words came;
 *   - a search started on a thread page: a hit opens another page, and clearing gives back the page
 *     he stood on, not the list;
 *   - the pane closed and opened again mid-search (the view mounted anew): clearing still gives the
 *     list back, not the hit's page.
 *
 * Real: server, tasks, threads, the page. Stubbed: the search answer's thread lane
 * (threads-view-search-helpers.ts), and the lead's list adds one thread popped up from the task below
 * (its owner set, as the server sends one), answered in the page.
 */
import { fetchWholeThreads } from './threads-whole-answer'
import fs from 'node:fs'
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { TEST_PORT, call, removeMade, stubThreadLane, type Doc } from './threads-view-search-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const WORD = `quincebloom${STAMP}`
const PROJECT = `Orchard rows ${STAMP}`
const SERVER = { threads_search: true, threads_modes: true, threads_requests: true, threads_reply_is_card: true, threads_one_card: true, threads_pop_up: true, threads_box_input: false, top_thread: false }
const PAGE_ON = { threads_search: true, threads_modes: true, threads_request_view: true, threads_one_card: true, threads_reply_is_card: true, threads_pop_up: true, threads_box_input: false, top_thread: false }
const BEDS = ['Quince', 'Medlar', 'Pear', 'Plum', 'Cherry', 'Damson', 'Apricot', 'Fig', 'Mulberry', 'Walnut', 'Hazel', 'Elder']
const made: string[] = []
const docs: Doc[] = []
const ids = { task: '', sid: '', lead: '' }
/** The lead's thread popped up from the task below, and the thread of the lead merged into another. */
const POPPED = 'th-7e00000000f1'
const MERGED = 'th-7e00000000e1'
let release: RestoreServerFlags | undefined

test.setTimeout(300_000)
test.describe.configure({ mode: 'serial' })

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const bedId = (tag: string, i: number) => `th-7e${tag}${i.toString(16).padStart(9, '0')}`
/** The number of bed `i`'s second request on its node (the lead's from 41, the task's from 141). */
const reqOf = (base: number, i: number) => base + i * 2 + 1

/** A node's threads as stored: each bed two requests, each with its A1 update; every fourth bed's second reply holds the word. */
function bedsOf(node: string, tag: string, base: number) {
  return BEDS.map((bed, i) => {
    const first = base + i * 2
    const ago = 300 - i * 10
    const word = i % 4 === 1 ? ` A graft of ${WORD} takes beside it.` : ''
    const second = `${bed} wants staking in its first winter.${word} Check the tie each month.`
    if (word) docs.push({ node, threadId: bedId(tag, i), title: `${bed} row ${STAMP}`, reply: second, req: first + 1 })
    const ask = (no: number, text: string, reply: string, minAgo: number) => ({
      id: `tm-7e${tag}${no}`, at: at(minAgo + 5), text, via: 'chat', readsNothing: true, req: no, round: 'A',
      replies: [{ name: 'A1', at: at(minAgo), filedAt: at(minAgo), kind: 'update', text: reply, from: 'answer' }],
    })
    return {
      id: bedId(tag, i), title: `${bed} row ${STAMP}`, titled: true, state: 'answered', createdAt: at(ago + 30), updatedAt: at(ago),
      messages: [
        ask(first, `Where does the ${bed.toLowerCase()} go?`, `${bed} wants a sheltered spot out of the wind.`, ago + 20),
        ask(first + 1, `Does the ${bed.toLowerCase()} need staking?`, second, ago),
      ],
    }
  })
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, SERVER)
  ids.task = (await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Fruit trees ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(ids.task)
  await call(request, 'patch', `/api/tasks/${ids.task}`, { threads_on: true })
  ids.lead = (await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  if (!made.includes(ids.lead)) made.push(ids.lead)
  // The lead's beds, and one thread of the lead merged into its Medlar row (bed 1), its words the search finds.
  const lead = bedsOf(ids.lead, 'a', 41)
  const into = lead[1]!
  const merged = { id: MERGED, title: `Medlar graft ${STAMP}`, state: 'new', createdAt: at(400), updatedAt: at(200), messages: [], closed: { how: 'dropped', at: at(200), by: `task:${ids.lead}`, told: true }, mergedInto: { id: into.id, title: into.title, at: at(200), by: `task:${ids.lead}` } }
  docs.push({ node: ids.lead, threadId: MERGED, title: merged.title, reply: `The medlar ${WORD} graft joins the row.`, req: 99 })
  // The thread popped up from the task below: its request #N is the number of the lead's own last bed's
  // second request, drawn far down the lead's list.
  docs.push({ node: ids.task, threadId: POPPED, title: `Pruning saw ${STAMP}`, reply: `The ${WORD} saw is sharp again.`, req: reqOf(41, BEDS.length - 1) })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [...lead, merged] }))
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.task}.json`, JSON.stringify({ version: 1, taskId: ids.task, threads: bedsOf(ids.task, 'b', 141) }))
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Ready.', taskId: ids.task })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${ids.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await removeMade(request, made)
  await release?.(request)
})

interface View { scope: Locator; scroller: Locator; key: Locator }

async function prepare(page: Page): Promise<void> {
  await page.setViewportSize({ width: 800, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON)
  await stubThreadLane(page, docs)
}

/** The lead's Threads with the thread popped up from the task below added, as the server sends one. */
async function popUpOnLead(page: Page): Promise<void> {
  const popped = {
    id: POPPED, title: `Pruning saw ${STAMP}`, titled: true, createdAt: at(60), updatedAt: at(3), owner: { task_id: ids.task, title: `Fruit trees ${STAMP}` },
    state: 'needs', needsAt: at(3), reply: 'Sharpen the saw or buy a new one?', ask: 'Sharpen the saw or buy a new one?',
    options: [{ id: 'o-sharpen', label: 'Sharpen it', recommended: true }, { id: 'o-buy', label: 'Buy a new one' }],
    messages: [{ id: 'tm-7e0f0001', at: at(60), text: 'Is the pruning saw still sharp?', via: 'chat' }],
  }
  await page.route(`**/api/v1/tasks/${ids.lead}/threads**`, async (route: Route) => {
    const req = route.request()
    if (req.method() !== 'GET' || !new URL(req.url()).pathname.endsWith('/threads')) return route.continue()
    const res = await fetchWholeThreads(route)
    const body = await res.json() as { threads?: unknown[] }
    return route.fulfill({ response: res, json: { ...body, threads: [...(body.threads ?? []), popped] } })
  })
}

async function leadView(page: Page): Promise<View> {
  await prepare(page)
  await popUpOnLead(page)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${PROJECT.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  return { scope: rail, scroller: rail.locator('.threads-search-host > .org-rail-body'), key: rail.getByTestId('threads-search-key') }
}

const chipOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`).getByTestId('session-threads-chip')

async function paneView(page: Page): Promise<View> {
  await prepare(page)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const chip = chipOf(page)
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`).getByTestId('session-threads-pane')
  return { scope: pane, scroller: pane.locator('.session-threads-body'), key: pane.getByTestId('threads-search-key') }
}

const listOf = (v: View) => v.scope.locator('[data-testid="org-requests"][data-view="list"]')
const pageOf = (v: View, id: string) => v.scope.locator(`[data-testid="org-requests"][data-view="thread"][data-thread-id="${id}"]`)
const field = (v: View) => v.scope.getByRole('searchbox', { name: 'Search threads' })
const layer = (v: View) => v.scope.getByTestId('threads-search-layer')
const frames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))))

/** Where each thread of the list in the scroller's view stands on screen (viewport y, rounded), by its thread in its group. */
const rowsOnScreen = (scroller: Locator) => scroller.evaluate((el) => {
  const box = el.getBoundingClientRect()
  const out: Record<string, number> = {}
  for (const c of Array.from(el.querySelectorAll('[data-testid="org-request-thread"]'))) {
    const r = c.getBoundingClientRect()
    if (r.height > 0 && r.bottom > box.top && r.top < box.bottom) out[`${c.getAttribute('data-thread-id')}|${c.getAttribute('data-group') ?? ''}`] = Math.round(r.top)
  }
  return out
})

/** How far each of `was` moved since (a row gone counts 9999). */
const movedFrom = (scroller: Locator, was: Record<string, number>) => scroller.evaluate((el, w) => Object.entries(w).map(([k, y]) => {
  const [id, group] = k.split('|')
  const c = Array.from(el.querySelectorAll(`[data-testid="org-request-thread"][data-thread-id="${id}"]`)).find((x) => (x.getAttribute('data-group') ?? '') === group)
  return c ? Math.abs(Math.round(c.getBoundingClientRect().top) - y) : 9999
}), was)

async function settled(page: Page, v: View): Promise<void> {
  const reads: string[] = []
  await expect.poll(async () => { await frames(page); reads.push(JSON.stringify(await rowsOnScreen(v.scroller))); return reads.length >= 3 && reads.slice(-3).every((r) => r === reads.at(-1)) }, { timeout: 30_000, intervals: [400] }).toBe(true)
}

/** The list drawn, scrolled to its middle by a wheel; the field opened and the word typed: the hits. Returns where the rows stood as the words came. */
async function search(page: Page, v: View, opts: { middle?: boolean } = {}): Promise<Record<string, number>> {
  await expect(v.key).toBeVisible({ timeout: 30_000 })
  if (opts.middle) {
    await v.scroller.hover()
    await page.mouse.wheel(0, 900)
    await page.mouse.move(0, 0)
    await settled(page, v)
  }
  await v.key.click()
  await expect(field(v)).toBeFocused()
  await settled(page, v).catch(() => undefined)
  const words = await rowsOnScreen(v.scroller)
  await field(v).fill(WORD)
  await expect(layer(v).locator('[data-thread-hit]').first()).toBeVisible({ timeout: 15_000 })
  return words
}

const hit = (v: View, id: string) => layer(v).locator(`[data-thread-hit="${id}"]`)

test('a hit on a thread of a task below brings up its old card, never the lead\'s own request of that number', async ({ page }) => {
  const v = await leadView(page)
  const list = listOf(v)
  await expect(list).toBeVisible({ timeout: 30_000 })
  const card = v.scope.locator(`[data-thread-id="${POPPED}"]:not([data-copy])`).first()
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => list.locator('[data-testid="org-request-thread"]').count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(BEDS.length)
  // The lead's own request with that number, far down its list.
  const same = list.locator(`[data-testid="org-request-thread"][data-thread-id="${bedId('a', BEDS.length - 1)}"] [data-testid="org-request"][data-no="${reqOf(41, BEDS.length - 1)}"]`)
  await search(page, v, { middle: true })
  await expect(card, 'the list scrolled past the old card before the hit').not.toBeInViewport()
  await hit(v, POPPED).click()
  await expect(layer(v)).toHaveCount(0)
  // No page opens: the list stays, its old card in view at the top, the lead's own request out of it.
  await expect(list).toBeVisible()
  await expect(card).toBeInViewport({ timeout: 15_000 })
  await settled(page, v).catch(() => undefined)
  const top = await v.scroller.evaluate((el, id) => Math.round(el.querySelector(`[data-thread-id="${id}"]:not([data-copy])`)!.getBoundingClientRect().top - el.getBoundingClientRect().top), POPPED)
  expect(top, 'the old card at the top of the view').toBeLessThanOrEqual(80)
  await expect(same).not.toBeInViewport()
  await expect(field(v)).toHaveValue(WORD)
})

test('a hit on a merged thread opens the page it went into, and clearing gives the list back where it stood', async ({ page }) => {
  const v = await leadView(page)
  await expect(listOf(v)).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => listOf(v).locator('[data-testid="org-request-thread"]').count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(BEDS.length)
  const words = await search(page, v, { middle: true })
  await hit(v, MERGED).click()
  await expect(pageOf(v, bedId('a', 1))).toBeVisible({ timeout: 15_000 })
  await v.scope.getByTestId('threads-search-clear').click()
  await expect(field(v)).toHaveValue('')
  await expect(listOf(v)).toBeVisible()
  await frames(page)
  const moved = await movedFrom(v.scroller, words)
  expect(Math.max(...moved), `rows moved ${JSON.stringify(moved)}`).toBeLessThanOrEqual(1)
})

test('a search started on a thread page gives that page back when it is cleared', async ({ page }) => {
  const v = await leadView(page)
  await expect(listOf(v)).toBeVisible({ timeout: 30_000 })
  const stood = bedId('a', 3)
  await listOf(v).locator(`[data-testid="org-request-thread"][data-thread-id="${stood}"] [data-testid="org-request-thread-open"]`).click()
  await expect(pageOf(v, stood)).toBeVisible({ timeout: 15_000 })
  await search(page, v)
  const target = docs.find((d) => d.node === ids.lead && d.threadId === bedId('a', 5))!
  await hit(v, target.threadId).click()
  await expect(pageOf(v, target.threadId)).toBeVisible({ timeout: 15_000 })
  await expect(pageOf(v, target.threadId).locator(`[data-testid="org-request"][data-no="${target.req}"]`)).toBeInViewport({ timeout: 15_000 })
  await v.scope.getByTestId('threads-search-clear').click()
  await expect(field(v)).toHaveValue('')
  await expect(pageOf(v, stood)).toBeVisible()
  await expect(listOf(v)).toHaveCount(0)
})

test('the pane opened again mid-search still gives the list back when the search is cleared', async ({ page }) => {
  const v = await paneView(page)
  await expect(listOf(v)).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => listOf(v).locator('[data-testid="org-request-thread"]').count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(BEDS.length)
  await search(page, v)
  const target = docs.find((d) => d.threadId === bedId('b', 1))!
  await hit(v, target.threadId).click()
  await expect(pageOf(v, target.threadId)).toBeVisible({ timeout: 15_000 })
  // Closed and opened again: the view mounts anew, the words and the page kept.
  await chipOf(page).click()
  await expect(v.scope).toHaveCount(0)
  await chipOf(page).click()
  await expect(field(v)).toHaveValue(WORD, { timeout: 15_000 })
  await expect(pageOf(v, target.threadId)).toHaveCount(1)
  await v.scope.getByTestId('threads-search-clear').click()
  await expect(field(v)).toHaveValue('')
  await expect(listOf(v)).toBeVisible()
  await expect(pageOf(v, target.threadId)).toHaveCount(0)
})
