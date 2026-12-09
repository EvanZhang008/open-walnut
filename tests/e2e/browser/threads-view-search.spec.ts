/**
 * Search inside an agent's Threads view (experiment threads_search; web/src/components/org/
 * ThreadsViewSearch.tsx). A task keeps 12 threads, 3 of them holding this run's word, and another
 * task keeps a thread with the same word.
 *
 *  1. The pane's bar has the search key and nothing else changed; pressed, the field opens with focus
 *     in it; typing asks for this agent's threads alone (`within=`) and shows only its matching ones
 *     in Home's row look; the bar and the list's top stay put across keystrokes.
 *  2. A hit's click brings its card into view in this pane, the field keeps the word; Results brings
 *     the hits back; a hit reached by Tab shows its focus ring and Space opens it; clearing gives
 *     back the list at its old scroll place.
 *  3. All agents on: the other agent's hit is there (no `within=`) and opens that agent's thread.
 *  4. No hits: the empty state with the words and Clear search. A failed request: Retry.
 *  5. Esc on the empty field closes it, focus on the key.
 *  6. At 390 wide the field takes the bar's row and the first hit is in view.
 *  7. Threads only mode (experiment threads_modes): the key on the session header's tool row, the
 *     field under that header above the list, the box under the list where it was. At 390 wide, where
 *     the session header is not drawn, the key sits in the phone's top bar before its menu.
 *
 * Real: server, tasks, sessions, threads, the page, the opener. Stubbed: the thread lane of the search
 * answer, as the shared fixture runs with its index off (WALNUT_DISABLE_SEARCH): the stub answers
 * with the real threads' ids in the route's own shape and applies `within` as the server does (the
 * route and its scope are tests/e2e/thread-search-within.test.ts).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { cssColorToRgba } from './css-color'
import { PHONE } from './phone-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
// A made-up word only this run's replies hold.
const WORD = `sorrelmint${STAMP}`
const SHOTS = process.env.VIEWSEARCH_SHOTS ?? ''
const FLAGS = { threads_search: true, threads_modes: true }
const made: string[] = []
let release: RestoreServerFlags | undefined

interface Doc { node: string; threadId: string; title: string; reply: string }
const docs: Doc[] = []
let herbs = { id: '', sid: '', title: `Herb spiral ${STAMP}` }
let pond = { id: '', sid: '', title: `Pond edge ${STAMP}` }

test.setTimeout(300_000)
test.describe.configure({ mode: 'serial' })

async function call<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown): Promise<T> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

/** A task with Threads on and a session whose first turn is done. */
async function taskWithThreads(request: APIRequestContext, title: string): Promise<{ id: string; sid: string; title: string }> {
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: title, source: 'local' })
  made.push(task.id)
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Ready.', taskId: task.id })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await expect.poll(async () => ((await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json()) as { messages?: Array<{ role?: string }> }).messages?.some((m) => m.role === 'assistant') ?? false, { timeout: 90_000 }).toBe(true)
  return { id: task.id, sid, title }
}

async function answered(request: APIRequestContext, node: string, title: string, reply: string): Promise<string> {
  const { thread } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${node}/threads`, { text: `What about the ${title.toLowerCase()}?` })
  await call(request, 'patch', `/api/v1/tasks/${node}/threads/${thread.id}`, { title, reply, state: 'answered' })
  docs.push({ node, threadId: thread.id, title, reply })
  return thread.id
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  release = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, FLAGS)
  herbs = await taskWithThreads(request, herbs.title)
  pond = await taskWithThreads(request, pond.title)
  const beds = ['Thyme', 'Sage', 'Rosemary', 'Oregano', 'Chives', 'Parsley', 'Dill', 'Fennel', 'Basil', 'Lovage', 'Tarragon', 'Borage']
  for (const [i, bed] of beds.entries()) {
    const word = i % 4 === 1 ? ` A cutting of ${WORD} goes in beside it.` : ''
    await answered(request, herbs.id, `${bed} corner`, `${bed} wants a sunny corner with gritty soil and little water.${word} Mulch it with gravel, not bark.`)
  }
  await answered(request, pond.id, 'Marginal shelf', `The marginal shelf takes ${WORD} in a basket, with water mint beside it.`)
})

test.afterAll(async ({ request }) => {
  for (const id of made.splice(0)) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
  await release?.(request)
})

/** The thread lane's answer: the docs holding the words, inside `within` when it is sent. */
async function stubThreadLane(page: Page, lane: { fail?: boolean } = {}): Promise<Array<string | null>> {
  const withins: Array<string | null> = []
  await page.route((url) => url.pathname === '/api/search', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('types') !== 'thread') return route.continue()
    const within = url.searchParams.get('within')
    withins.push(within)
    if (lane.fail) return route.fulfill({ status: 500, json: { error: 'thread lane failed' } })
    const q = (url.searchParams.get('q') ?? '').toLowerCase()
    const scope = within?.split(',') ?? null
    const inScope = (d: Doc) => !scope || scope.includes(d.node) || scope.includes(`${d.node}/${d.threadId}`)
    const results = docs.filter((d) => q && `${d.title} ${d.reply}`.toLowerCase().includes(q) && inScope(d)).map((d, i) => ({
      type: 'thread', title: d.title, taskId: d.node, score: 0.9 - i / 100, matchField: 'thread', snippet: d.reply,
      thread: { node: d.node, threadId: d.threadId, req: i + 1, closed: false, done: false, at: new Date().toISOString() },
    }))
    await route.fulfill({ json: { results } })
  })
  return withins
}

const panelOf = (page: Page, sid: string) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)

async function openPane(page: Page, sid: string, width = 1440): Promise<Locator> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = panelOf(page, sid)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = panel.getByTestId('session-threads-pane')
  await expect(pane.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  return pane
}

async function still(target: Locator, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await target.screenshot({ path: `${SHOTS}/${name}.png` })
}

async function lightAndDark(page: Page, target: Locator, name: string): Promise<void> {
  await still(target, `${name}-light`)
  await page.emulateMedia({ colorScheme: 'dark' })
  await still(target, `${name}-dark`)
  await page.emulateMedia({ colorScheme: 'light' })
}

const box = async (l: Locator) => { const b = (await l.boundingBox())!; return { x: Math.round(b.x), y: Math.round(b.y), h: Math.round(b.height) } }
const hits = (pane: Locator) => pane.getByTestId('threads-search-layer').locator('[data-thread-hit]')
const herbHits = () => docs.filter((d) => d.node === herbs.id && d.reply.includes(WORD)).map((d) => d.threadId).sort()

test('the pane searches its own threads, opens a hit in place, and gives the list back', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const withins = await stubThreadLane(page)
  const pane = await openPane(page, herbs.sid)
  const bar = pane.locator('.session-threads-bar')
  const key = pane.getByTestId('threads-search-key')
  await expect(key).toHaveAttribute('aria-label', 'Search threads')
  await expect(pane.getByTestId('threads-search-row')).toHaveCount(0)
  await lightAndDark(page, pane, 'bar-key')

  // The list scrolled down a little: the place he comes back to.
  const scroller = pane.locator('.session-threads-body')
  await scroller.evaluate((el) => { el.scrollTop = Math.min(240, el.scrollHeight - el.clientHeight) })
  const listTop = await scroller.evaluate((el) => el.scrollTop)

  await key.click()
  const field = pane.getByRole('searchbox', { name: 'Search threads' })
  await expect(field).toBeFocused()
  const barBox = await box(bar)
  const hostBox = await box(pane.locator('.threads-search-host'))
  for (const ch of WORD.slice(0, 8)) {
    await field.press(ch)
    expect(await box(bar)).toEqual(barBox)
    expect(await box(pane.locator('.threads-search-host'))).toEqual(hostBox)
  }
  await field.fill(WORD)
  await expect.poll(async () => (await hits(pane).evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-hit')))).sort(), { timeout: 15_000 }).toEqual(herbHits())
  expect(await box(bar)).toEqual(barBox)
  expect(withins.at(-1)).toBe(herbs.id)
  // Home's row look: its title, `#n · agent`, the words that matched.
  const first = hits(pane).first()
  await expect(first).toHaveClass(/todo-panel-item/)
  await expect(first.locator('.thread-search-snippet')).toContainText(WORD)
  // The count says what it counts, in Home's words, on the hits' head line under the field.
  await expect(pane.getByTestId('threads-search-count')).toHaveText(`${herbHits().length} threads`)
  const fieldBox = await box(field)
  expect((await box(pane.getByTestId('threads-search-head'))).y).toBeGreaterThanOrEqual(fieldBox.y + fieldBox.h - 1)
  // No empty column at the row's left: its title starts just inside the row's highlight.
  expect((await box(first.locator('.todo-item-title'))).x - (await box(first)).x).toBeLessThanOrEqual(12)
  // Each hit says where its thread stands as its card does (a dot and its group's word; Needs you
  // its dot alone, the word its name), and the searched word is marked with the one search mark.
  for (const id of herbHits()) {
    const hit = pane.getByTestId('threads-search-layer').locator(`[data-thread-hit="${id}"]`)
    await expect(hit.locator('.thread-search-state [data-testid="org-thread-state"] > i')).toHaveCount(1)
    const cardState = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"] [data-testid="org-thread-state"]`).first()
    const cardWord = (await cardState.count()) ? (await cardState.textContent())!.trim() : ''
    if (cardWord === 'Needs you') await expect(hit.locator('[data-testid="org-thread-state"]')).toHaveAttribute('aria-label', cardWord)
    else if (cardWord) await expect(hit.locator('.thread-search-state')).toHaveText(cardWord)
    await expect(hit.locator('.thread-search-snippet mark.search-mark')).toHaveText(WORD)
  }
  await lightAndDark(page, pane, 'hits-1440')

  // A hit opens its card here; the words stay; Results brings the hits back.
  const target = herbHits()[1]
  await pane.getByTestId('threads-search-layer').locator(`[data-thread-hit="${target}"]`).click()
  await expect(pane.getByTestId('threads-search-layer')).toHaveCount(0)
  const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${target}"]`)
  await expect(card).toBeInViewport({ timeout: 15_000 })
  await expect(field).toHaveValue(WORD)
  await pane.getByTestId('threads-search-back').click()
  await expect(hits(pane)).toHaveCount(herbHits().length)

  // From the keys: a hit reached by Tab shows the family's ring on its highlight, and Space opens it
  // as Enter does (a role="button" row, so the browser does neither for it).
  const keyHit = pane.getByTestId('threads-search-layer').locator(`[data-thread-hit="${target}"]`)
  await keyHit.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(keyHit).toBeFocused()
  expect(await keyHit.locator('.todo-row-pill').evaluate((el) => `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineWidth}`)).toBe('solid 2px')
  await lightAndDark(page, pane, 'hit-focus')
  await page.keyboard.press(' ')
  await expect(pane.getByTestId('threads-search-layer')).toHaveCount(0)
  await expect(card).toBeInViewport({ timeout: 15_000 })
  await pane.getByTestId('threads-search-back').click()
  await expect(hits(pane)).toHaveCount(herbHits().length)

  // Cleared: the list as it was, at its old place.
  await pane.getByTestId('threads-search-clear').click()
  await expect(pane.getByTestId('threads-search-layer')).toHaveCount(0)
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThanOrEqual(listTop - 2)
  expect(Math.abs((await scroller.evaluate((el) => el.scrollTop)) - listTop)).toBeLessThanOrEqual(2)

  // Esc on the empty field closes it, focus back on the key.
  await field.press('Escape')
  await expect(pane.getByTestId('threads-search-row')).toHaveCount(0)
  await expect(key).toBeFocused()
  expect(errors).toEqual([])
})

test('All agents finds the other agent\'s thread and opens it there; no hits and a failure say so', async ({ page }) => {
  const lane: { fail?: boolean } = {}
  const withins = await stubThreadLane(page, lane)
  const pane = await openPane(page, herbs.sid, 800)
  await pane.getByTestId('threads-search-key').click()
  const field = pane.getByRole('searchbox', { name: 'Search threads' })
  await field.fill(WORD)
  await expect(hits(pane)).toHaveCount(herbHits().length, { timeout: 15_000 })
  await lightAndDark(page, pane, 'hits-800')

  const all = pane.getByTestId('threads-search-all')
  await expect(all).toHaveAttribute('aria-pressed', 'false')
  // The family's on/off key, as Home's Threads key: off the plain key, on the theme's own accent
  // (a hue, not the chat's grey), so on never reads as off.
  await expect(all).toHaveClass('btn btn-round')
  const look = () => all.evaluate((el) => { const s = getComputedStyle(el); return { bg: s.backgroundColor, color: s.color, edge: s.borderTopColor } })
  await page.mouse.move(0, 0)
  const off = await look()
  await all.click()
  await expect(all).toHaveAttribute('aria-pressed', 'true')
  await page.mouse.move(0, 0)
  const on = await look()
  expect(on.bg).not.toBe(off.bg)
  const [r, g, b] = cssColorToRgba(on.color)
  expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeGreaterThan(24)
  const pondDoc = docs.find((d) => d.node === pond.id)!
  const pondHit = pane.locator(`[data-thread-hit="${pondDoc.threadId}"]`)
  await expect(pondHit).toBeVisible({ timeout: 15_000 })
  expect(withins.at(-1)).toBeNull()
  await still(pane, 'all-agents')

  // No hits: the words and Clear search.
  await field.fill(`nothinghere${STAMP}`)
  await expect(pane.getByTestId('thread-search-empty')).toContainText(`nothinghere${STAMP}`, { timeout: 15_000 })
  // The empty state says it: no "0" beside the field too.
  await expect(pane.getByTestId('threads-search-count')).toHaveText('')
  await still(pane, 'no-hits')
  await pane.getByTestId('thread-search-clear').click()
  await expect(field).toHaveValue('')

  // A failed request: Retry, then the hits.
  lane.fail = true
  await field.fill(WORD)
  const failed = pane.getByTestId('thread-search-failed')
  await expect(failed).toBeVisible({ timeout: 15_000 })
  lane.fail = false
  await failed.getByRole('button', { name: 'Retry' }).click()
  await expect(pondHit).toBeVisible({ timeout: 15_000 })

  // Another agent's hit opens that agent's thread, as Home's hit does.
  await pondHit.click()
  const pondCard = panelOf(page, pond.sid).getByTestId('session-threads-pane').locator(`[data-testid="org-thread"][data-thread-id="${pondDoc.threadId}"]`)
  await expect(pondCard).toBeVisible({ timeout: 30_000 })
})

test('Threads only mode: the key on the header, the field above the list, the box where it was', async ({ page, request }) => {
  await call(request, 'patch', `/api/tasks/${herbs.id}`, { threads_only: true })
  try {
    const withins = await stubThreadLane(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await isolateUiPrefs(page)
    await pinPageFlags(page, FLAGS)
    await seedColumns(page, [herbs.sid])
    await loadHome(page)
    const panel = panelOf(page, herbs.sid)
    const view = panel.getByTestId('threads-only-view')
    await expect(view.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
    const header = panel.locator('.session-panel-header').first()
    const key = header.getByTestId('threads-search-key')
    await expect(key).toBeVisible({ timeout: 15_000 })
    await expect(key).toHaveAttribute('aria-label', 'Search threads')
    await lightAndDark(page, panel, 'threads-only-key')
    const input = panel.locator('.session-panel-input').first()
    const inputBox = await box(input)

    await key.click()
    const field = panel.getByRole('searchbox', { name: 'Search threads' })
    await expect(field).toBeFocused()
    // The field sits under the see-through header, never behind it.
    const head = (await header.boundingBox())!
    const row = (await panel.getByTestId('threads-search-row').boundingBox())!
    expect(row.y).toBeGreaterThanOrEqual(head.y + head.height - 2)
    await field.fill(WORD)
    await expect.poll(async () => (await hits(panel).evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-hit')))).sort(), { timeout: 15_000 }).toEqual(herbHits())
    expect(withins.at(-1)).toBe(herbs.id)
    expect(await box(input)).toEqual(inputBox)
    await lightAndDark(page, panel, 'threads-only-hits')

    // Esc clears, Esc again closes: focus back on the header's key.
    await field.press('Escape')
    await expect(field).toHaveValue('')
    await field.press('Escape')
    await expect(panel.getByTestId('threads-search-row')).toHaveCount(0)
    await expect(key).toBeFocused()
  } finally {
    await call(request, 'patch', `/api/tasks/${herbs.id}`, { threads_only: false })
  }
})

test.describe('at 390 wide', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: PHONE.userAgent, deviceScaleFactor: PHONE.deviceScaleFactor })

  test('the field takes the bar\'s row and the first hit is in view', async ({ page }) => {
    await stubThreadLane(page)
    await isolateUiPrefs(page)
    await pinPageFlags(page, FLAGS)
    await loadHome(page)
    const row = page.getByRole('button', { name: new RegExp(`^${herbs.title}`) }).first()
    await expect(row).toBeVisible({ timeout: 30_000 })
    await row.click()
    await page.locator('.phone-topbar').getByRole('button', { name: 'More actions' }).click()
    await page.getByTestId('phone-row-threads').click()
    const pane = page.getByTestId('session-threads-pane')
    await expect(pane.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
    await pane.getByTestId('threads-search-key').tap()
    await expect(pane.locator('.session-threads-bar')).toBeHidden()
    const field = pane.getByRole('searchbox', { name: 'Search threads' })
    await field.fill(WORD)
    await expect(hits(pane).first()).toBeInViewport({ timeout: 15_000 })
    // The field takes the row: the words he typed are whole, never squeezed by the count or the key.
    expect(await field.evaluate((el: HTMLInputElement) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    expect((await field.boundingBox())!.width).toBeGreaterThanOrEqual(200)
    await expect(pane.getByTestId('threads-search-count')).toHaveText(`${herbHits().length} threads`)
    // A finger on a hit scrolls the hits: no drag gesture of the task list's rows.
    expect(await hits(pane).first().evaluate((el) => getComputedStyle(el).touchAction)).toBe('pan-y')
    // Pressed, a hit draws one fill, the row's: no second box behind its title.
    await hits(pane).nth(1).hover()
    expect(cssColorToRgba(await hits(pane).nth(1).locator('.todo-item-title').evaluate((el) => getComputedStyle(el).backgroundColor))[3]).toBe(0)
    await still(page.locator('body'), 'hits-390')
  })

  test('Threads only: the key sits in the top bar before the menu, and the field opens above the list', async ({ page, request }) => {
    await call(request, 'patch', `/api/tasks/${herbs.id}`, { threads_only: true })
    try {
      const withins = await stubThreadLane(page)
      await isolateUiPrefs(page)
      await pinPageFlags(page, FLAGS)
      await loadHome(page)
      const row = page.getByRole('button', { name: new RegExp(`^${herbs.title}`) }).first()
      await expect(row).toBeVisible({ timeout: 30_000 })
      await row.click()
      const view = page.getByTestId('threads-only-view')
      await expect(view.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
      const bar = page.locator('.phone-topbar')
      const key = bar.getByTestId('threads-search-key')
      await expect(key).toBeVisible({ timeout: 15_000 })
      await expect(key).toHaveAttribute('aria-label', 'Search threads')
      const menu = bar.getByRole('button', { name: 'More actions' })
      const keyBox = (await key.boundingBox())!
      expect(keyBox.x + keyBox.width).toBeLessThanOrEqual((await menu.boundingBox())!.x + 1)
      // A finger's target (standard rule 7).
      expect(Math.round(keyBox.width)).toBeGreaterThanOrEqual(44)
      await still(page.locator('body'), 'threads-only-key-390')

      await key.tap()
      const field = page.getByRole('searchbox', { name: 'Search threads' })
      await expect(field).toBeVisible()
      // The field sits under the top bar, never behind it.
      const barBox = (await bar.boundingBox())!
      expect((await page.getByTestId('threads-search-row').boundingBox())!.y).toBeGreaterThanOrEqual(barBox.y + barBox.height - 2)
      await field.fill(WORD)
      await expect.poll(async () => (await hits(page.locator('body')).evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-hit')))).sort(), { timeout: 15_000 }).toEqual(herbHits())
      expect(withins.at(-1)).toBe(herbs.id)
      await expect(hits(page.locator('body')).first()).toBeInViewport()
      await still(page.locator('body'), 'threads-only-hits-390')
    } finally {
      await call(request, 'patch', `/api/tasks/${herbs.id}`, { threads_only: false })
    }
  })
})
