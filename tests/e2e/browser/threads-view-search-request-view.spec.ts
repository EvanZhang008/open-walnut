/**
 * The Threads search in the new Threads screen (experiment threads_request_view with threads_search;
 * web/src/components/org/OrgRequestView.tsx builds no search box of its own: the view around it
 * mounts ThreadsViewSearch.tsx). In each of the screen's three entries (the Org page's side panel of
 * a lead, a task's Threads pane beside its chat, the same task in Threads only), at 800 wide, and the
 * pane and Threads only at 390 on a phone, with real clicks:
 *
 *   the list scrolled to its middle; the field takes the focus (at 800 it is always there, clicked;
 *   on a phone its key opens it); an invented garden word finds this agent's threads alone, each
 *   row saying where its thread stands (on a phone a finger on a row scrolls the rows); a hit
 *   opens its thread's page with the request that holds the word at the top of the view and its
 *   number focused, the words kept; Results brings the rows back with the focus in the field, and
 *   the hit opens its page again; the clear key gives back the list with each thread where it
 *   stood as the words came; then the field is left (Esc at 800, where it stays; on a phone the
 *   clear key again closes it) and each thread stands where it stood before the search.
 *
 * With threads_request_view off the hits are the list's thread cards: threads-view-search.spec.ts.
 * The Org page has no side panel on a phone, so the lead is walked at 800 only.
 *
 * Real: server, tasks, threads (requests and replies written as the stored threads), the page. Stubbed:
 * the search answer's thread lane (threads-view-search-helpers.ts), as the shared fixture runs with its
 * index off; it answers with the real threads' ids and the number of the request holding the word.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PHONE } from './phone-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { TEST_PORT, call, removeMade, showThreadsPane, stubThreadLane, type Doc } from './threads-view-search-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const WORD = `medlarblush${STAMP}`
const PROJECT = `Kitchen garden ${STAMP}`
const SHOTS = process.env.VIEWSEARCH_SHOTS ?? ''
const SERVER = { threads_search: true, threads_modes: true, threads_requests: true, threads_reply_is_card: true, threads_one_card: true, threads_box_input: false, top_thread: false }
const PAGE_ON = { threads_search: true, threads_modes: true, threads_request_view: true, threads_one_card: true, threads_reply_is_card: true, threads_box_input: false, top_thread: false }
const BEDS = ['Thyme', 'Sage', 'Rosemary', 'Oregano', 'Chives', 'Parsley', 'Dill', 'Fennel', 'Basil', 'Lovage', 'Tarragon', 'Borage']
const made: string[] = []
const docs: Doc[] = []
const ids = { task: '', sid: '', lead: '' }
let release: RestoreServerFlags | undefined

test.setTimeout(300_000)
test.describe.configure({ mode: 'serial' })

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

/** The node's threads as stored: each bed two requests, each with its A1 update; every fourth bed's second reply holds the word. */
function threadsFile(node: string, tag: string, base: number) {
  const threads = BEDS.map((bed, i) => {
    const id = `th-5e${tag}${i.toString(16).padStart(9, '0')}`
    const first = base + i * 2
    const ago = 300 - i * 10
    const word = i % 4 === 1 ? ` A cutting of ${WORD} goes in beside it.` : ''
    const second = `${bed} roots in gritty soil within three weeks.${word} Water it once a week until then.`
    if (word) docs.push({ node, threadId: id, title: `${bed} corner ${STAMP}`, reply: second, req: first + 1 })
    const ask = (no: number, text: string, reply: string, minAgo: number) => ({
      id: `tm-5e${tag}${no}`, at: at(minAgo + 5), text, via: 'chat', readsNothing: true, req: no, round: 'A',
      replies: [{ name: 'A1', at: at(minAgo), filedAt: at(minAgo), kind: 'update', text: reply, from: 'answer' }],
    })
    return {
      id, title: `${bed} corner ${STAMP}`, titled: true, state: 'answered', createdAt: at(ago + 30), updatedAt: at(ago),
      messages: [
        ask(first, `Where does the ${bed.toLowerCase()} go?`, `${bed} wants a sunny corner with gritty soil and little water. Mulch it with gravel, not bark.`, ago + 20),
        ask(first + 1, `How soon does the ${bed.toLowerCase()} cutting root?`, second, ago),
      ],
    }
  })
  return { version: 1, taskId: node, threads }
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, SERVER)
  // The task first: a project with a task gets its lead.
  ids.task = (await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Herb beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(ids.task)
  await call(request, 'patch', `/api/tasks/${ids.task}`, { threads_on: true })
  ids.lead = (await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  if (!made.includes(ids.lead)) made.push(ids.lead)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify(threadsFile(ids.lead, 'a', 41)))
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.task}.json`, JSON.stringify(threadsFile(ids.task, 'b', 141)))
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Ready.', taskId: ids.task })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${ids.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await request.patch(`/api/tasks/${ids.task}`, { data: { threads_only: false } }).catch(() => undefined)
  await removeMade(request, made)
  await release?.(request)
})

/** One entry's parts: what holds it, the box that scrolls its list, its search key. */
/** `key`: a phone's search key (off a phone the field always shows and there is none). */
interface View { scope: Locator; scroller: Locator; key?: Locator }

async function prepare(page: Page, width: number): Promise<void> {
  if (width > 390) await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON)
  await stubThreadLane(page, docs)
}

const panelOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)

async function leadView(page: Page): Promise<View> {
  await prepare(page, 800)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${PROJECT.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  return { scope: rail, scroller: rail.locator('.threads-search-host > .org-rail-body') }
}

async function paneView(page: Page): Promise<View> {
  await prepare(page, 800)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  await expect(panelOf(page)).toBeVisible({ timeout: 30_000 })
  const pane = await showThreadsPane(page, panelOf(page))
  return { scope: pane, scroller: pane.locator('.session-threads-body') }
}

async function onlyView(page: Page): Promise<View> {
  await prepare(page, 800)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = panelOf(page)
  return { scope: panel, scroller: panel.getByTestId('threads-only-view') }
}

/** On a phone: the task opened from Home's list; its Threads from the top bar's menu, or the task itself in Threads only. */
async function phoneView(page: Page, only: boolean): Promise<View> {
  await prepare(page, 390)
  await loadHome(page)
  const row = page.getByRole('button', { name: new RegExp(`^Herb beds ${STAMP}`) }).first()
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click()
  if (only) {
    const view = page.getByTestId('threads-only-view')
    return { scope: page.locator('body'), scroller: view, key: page.locator('.phone-topbar').getByTestId('threads-search-key') }
  }
  await page.locator('.phone-topbar').getByRole('button', { name: 'More actions' }).click()
  await page.getByTestId('phone-row-threads').click()
  const pane = page.getByTestId('session-threads-pane')
  return { scope: pane, scroller: pane.locator('.session-threads-body'), key: pane.getByTestId('threads-search-key') }
}

const listOf = (v: View) => v.scope.locator('[data-testid="org-requests"][data-view="list"]')
const field = (v: View) => v.scope.getByRole('searchbox', { name: 'Search threads' })
const hits = (v: View) => v.scope.getByTestId('threads-search-layer').locator('[data-thread-hit]')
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

/** The rows still for three reads (a card growing, a fold settling). */
async function settled(page: Page, v: View): Promise<void> {
  const reads: string[] = []
  await expect.poll(async () => { await frames(page); reads.push(JSON.stringify(await rowsOnScreen(v.scroller))); return reads.length >= 3 && reads.slice(-3).every((r) => r === reads.at(-1)) }, { timeout: 30_000, intervals: [400] }).toBe(true)
}

async function still(target: Locator, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await target.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** The walk every entry gets (the file's header). */
async function walk(page: Page, v: View, name: string, node: string): Promise<void> {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const list = listOf(v)
  await expect(list).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => list.locator('[data-testid="org-request-thread"]').count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(BEDS.length)
  if (v.key) {
    await expect(v.key).toBeVisible({ timeout: 15_000 })
    await expect(v.key).toHaveAttribute('aria-label', 'Search threads')
  } else {
    // Off a phone the field is there with no press, and no key.
    await expect(field(v)).toBeVisible({ timeout: 15_000 })
    await expect(v.scope.getByTestId('threads-search-key')).toHaveCount(0)
  }
  await v.scroller.evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2) })
  await page.mouse.move(0, 0)
  await settled(page, v)
  const before = await rowsOnScreen(v.scroller)
  expect(Object.keys(before).length, 'threads on screen').toBeGreaterThan(0)
  await still(v.scope, `${name}-1-list`)

  await (v.key ?? field(v)).click()
  await expect(field(v)).toBeFocused()
  await settled(page, v)
  const opened = await rowsOnScreen(v.scroller)
  await field(v).fill(WORD)
  const mine = docs.filter((d) => d.node === node)
  await expect.poll(async () => (await hits(v).evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-hit')))).sort(), { timeout: 15_000 }).toEqual(mine.map((d) => d.threadId).sort())
  await expect(hits(v).first()).toBeInViewport()
  // Each row says where its thread stands, as its card would: a dot and its group's word (Needs you
  // its dot alone, the word its name).
  for (const d of mine) {
    const state = v.scope.getByTestId('threads-search-layer').locator(`[data-thread-hit="${d.threadId}"] .thread-search-state [data-testid="org-thread-state"]`)
    await expect(state).toHaveCount(1)
    await expect(state.locator('> i')).toHaveCount(1)
    expect(((await state.textContent()) ?? '').trim() || (await state.getAttribute('aria-label')) || '', 'the state, shown or named').not.toBe('')
  }
  // On a phone a finger on a row scrolls the rows: no drag gesture of the task list's rows.
  if (v.key) expect(await hits(v).first().evaluate((el) => getComputedStyle(el).touchAction)).toBe('pan-y')
  await still(v.scope, `${name}-2-hits`)

  // A hit opens its thread's page here, at the request that holds the word, its number focused.
  const target = mine[1]!
  await v.scope.getByTestId('threads-search-layer').locator(`[data-thread-hit="${target.threadId}"]`).click()
  await expect(v.scope.getByTestId('threads-search-layer')).toHaveCount(0)
  const pg = v.scope.locator(`[data-testid="org-requests"][data-view="thread"][data-thread-id="${target.threadId}"]`)
  await expect(pg).toBeVisible({ timeout: 15_000 })
  const req = pg.locator(`[data-testid="org-request"][data-no="${target.req}"]`)
  await expect(req).toContainText(WORD)
  await expect(req).toBeInViewport({ timeout: 15_000 })
  await expect(req.getByTestId('org-request-no')).toBeFocused()
  // Brought to the top of the view (the request's head, not the page's, is what he sees first), or as
  // near as the page goes: a short page ends before its last request reaches the top.
  await settled(page, v).catch(() => undefined)
  const place = await v.scroller.evaluate((el, no) => {
    const r = el.querySelector(`[data-testid="org-request"][data-no="${no}"]`)!.getBoundingClientRect()
    return { top: Math.round(r.top - el.getBoundingClientRect().top), scrolled: el.scrollTop, end: el.scrollTop >= el.scrollHeight - el.clientHeight - 1 }
  }, target.req)
  console.log(`${name}: request at ${JSON.stringify(place)}`)
  expect(place.top).toBeGreaterThanOrEqual(-1)
  expect(place.top <= 80 || place.end, `the request at the top of the view, or the page scrolled to its end: ${JSON.stringify(place)}`).toBe(true)
  await expect(field(v)).toHaveValue(WORD)
  await still(v.scope, `${name}-3-page`)

  // Results: the rows are back and the focus is in the field; the hit opens its page again.
  await expect(v.scope.getByTestId('threads-search-back').locator('.wn-dir-mark.is-lead svg'), 'the back key seats its chevron as every back key of words').toHaveCount(1)
  await v.scope.getByTestId('threads-search-back').click()
  await expect(hits(v)).toHaveCount(mine.length)
  await expect(field(v)).toBeFocused()
  await v.scope.getByTestId('threads-search-layer').locator(`[data-thread-hit="${target.threadId}"]`).click()
  await expect(v.scope.getByTestId('threads-search-layer')).toHaveCount(0)
  await expect(pg).toBeVisible({ timeout: 15_000 })

  // Cleared: the list back, each thread where it stood as the words came.
  await v.scope.getByTestId('threads-search-clear').click()
  await expect(field(v)).toHaveValue('')
  await expect(list).toBeVisible()
  await frames(page)
  const cleared = await movedFrom(v.scroller, opened)
  console.log(`${name}: cleared ${JSON.stringify(cleared)}`)
  expect(Math.max(...cleared), `rows moved ${JSON.stringify(cleared)}`).toBeLessThanOrEqual(1)
  await expect(field(v)).toBeFocused()
  await still(v.scope, `${name}-4-cleared`)

  // Closed (a phone: the clear key on the empty field; off a phone the field stays, left by Esc):
  // each thread where it stood before the search.
  if (v.key) {
    await v.scope.getByTestId('threads-search-clear').click()
    await expect(v.scope.getByTestId('threads-search-row')).toHaveCount(0)
  } else {
    await expect(v.scope.getByTestId('threads-search-clear')).toHaveCount(0)
    await field(v).press('Escape')
    await expect(field(v)).not.toBeFocused()
    await expect(v.scope.getByTestId('threads-search-row')).toBeVisible()
  }
  await frames(page)
  const closed = await movedFrom(v.scroller, before)
  console.log(`${name}: closed ${JSON.stringify(closed)}`)
  expect(Math.max(...closed), `rows moved ${JSON.stringify(closed)}`).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
}

test('the Org side panel at 800: a hit opens its page at the request, clear gives the list back', async ({ page }) => {
  const v = await leadView(page)
  await walk(page, v, 'rail-800', ids.lead)
})

test('a task\'s Threads pane at 800: a hit opens its page at the request, clear gives the list back', async ({ page }) => {
  const v = await paneView(page)
  await walk(page, v, 'pane-800', ids.task)
})

test('Threads only at 800: a hit opens its page at the request, clear gives the list back', async ({ page, request }) => {
  await call(request, 'patch', `/api/tasks/${ids.task}`, { threads_only: true })
  try {
    const v = await onlyView(page)
    await walk(page, v, 'only-800', ids.task)
  } finally {
    await call(request, 'patch', `/api/tasks/${ids.task}`, { threads_only: false })
  }
})

test.describe('at 390 on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: PHONE.userAgent, deviceScaleFactor: PHONE.deviceScaleFactor })

  test('a task\'s Threads pane: a hit opens its page at the request, clear gives the list back', async ({ page }) => {
    const v = await phoneView(page, false)
    await walk(page, v, 'pane-390', ids.task)
  })

  test('Threads only: a hit opens its page at the request, clear gives the list back', async ({ page, request }) => {
    await call(request, 'patch', `/api/tasks/${ids.task}`, { threads_only: true })
    try {
      const v = await phoneView(page, true)
      await walk(page, v, 'only-390', ids.task)
    } finally {
      await call(request, 'patch', `/api/tasks/${ids.task}`, { threads_only: false })
    }
  })
})
