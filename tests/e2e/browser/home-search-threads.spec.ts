/**
 * The Home task panel's search finds threads (experiment threads_search): a thread is filed on a
 * task and answered, and a word of the reply typed into the panel's search offers a Threads filter
 * beside Include completed. On, the list holds the thread's row (its title, `#n` and the agent, the
 * words that matched); a click opens that thread in the task's Threads beside its chat. A failed
 * thread request says so in place with a Retry. At phone width the thread rows come from a request
 * of their own. With the switch off the panel asks for no thread and offers no Threads filter
 * (today's screen).
 *
 * Real: server, the task, its session and its thread, the config read, the page and the opener.
 * Stubbed: the thread lane of the search answer, as the shared fixture runs with its index off
 * (WALNUT_DISABLE_SEARCH); the stub answers with the real thread's ids in the route's own shape
 * (indexing and the route are tests/e2e/thread-search.test.ts). The switch is held on the server for
 * the walk (holdServerFlags); the off case reads it off from a stubbed config answer.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import fs from 'node:fs'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs, pinTaskPanelWidth } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { nodeSays } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const SERVER_ON = { threads_search: true }
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
// A made-up word only this run's reply holds, so the search finds this thread and no other.
const WORD = `quincepaste${STAMP}`
const SHOTS = process.env.THREADSEARCH_SHOTS ?? (process.env.WALNUT_TASK_DIR ? `${process.env.WALNUT_TASK_DIR}/scratch/threadsearch-shots` : '')
const made: string[] = []
let release: RestoreServerFlags | undefined

test.setTimeout(240_000)
test.use({ viewport: { width: 1280, height: 860 } })

async function call<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown): Promise<T> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  release = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, SERVER_ON)
})

test.afterAll(async ({ request }) => {
  for (const id of made.splice(0)) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
  await release?.(request)
})

/** A task with Threads on and a session, one thread on it answered with a reply holding WORD. */
async function answeredThread(request: APIRequestContext): Promise<{ taskId: string; sid: string; threadId: string }> {
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const title = `Orchard notes ${STAMP}`
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: title, source: 'local' })
  made.push(task.id)
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  // Its turn done first: a turn ending later writes the task's report over one written before it.
  await expect.poll(async () => ((await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json()) as { messages?: Array<{ role?: string }> }).messages?.some((m) => m.role === 'assistant') ?? false, { timeout: 90_000 }).toBe(true)
  const { thread } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${task.id}/threads`, { text: 'What should we make with the quinces from the old tree?' })
  await nodeSays(request, task.id, thread.id, {
    title: 'Quince harvest',
    reply: `Slow-cooked ${WORD} keeps for months; the rest can go into a crumble with the late apples.`,
    state: 'answered',
  })
  return { taskId: task.id, sid, threadId: thread.id }
}

/**
 * The thread lane's answer for WORD: the real thread, as the index would return it. While
 * `lane.fail` is set, the thread request answers 500 (a lane that failed, a server that timed out).
 */
async function stubThreadLane(page: Page, taskId: string, threadId: string, lane: { fail?: boolean } = {}): Promise<string[]> {
  const asked: string[] = []
  await page.route((url) => url.pathname === '/api/search', async (route) => {
    const url = new URL(route.request().url())
    const types = url.searchParams.get('types') ?? ''
    asked.push(types)
    if (!types.split(',').includes('thread')) return route.continue()
    if (lane.fail) return route.fulfill({ status: 500, json: { error: 'thread lane failed' } })
    // Any other type in the same request: the server's rows, then ours (no screen asks so now).
    const own = types === 'thread' ? [] : (((await (await route.fetch()).json()) as { results?: unknown[] }).results ?? [])
    const results = [...own, ...((url.searchParams.get('q') ?? '').includes(WORD) ? [{
      type: 'thread', title: 'Quince harvest', taskId, score: 0.8, matchField: 'thread',
      snippet: `Slow-cooked <mark>${WORD}</mark> keeps for months; the rest can go into a crumble with the late apples.`,
      thread: { node: taskId, threadId, req: 7, messageId: 'tm-unknown', status: 'done', closed: false, done: true, at: new Date().toISOString() },
    }] : [])]
    await route.fulfill({ json: { results } })
  })
  return asked
}

async function searchHome(page: Page, q: string): Promise<void> {
  await page.locator('.todo-search-input').fill(q)
}

async function still(page: Page, name: string, of?: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  // A wide page is cut to the part shown, so a still stays at most 1280 px wide.
  if (of) await page.locator(of).first().screenshot({ path: `${SHOTS}/${name}.png` })
  else await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

test('a word of a thread\'s reply finds it under the Threads filter, and a click opens the thread', async ({ page, request }) => {
  const { taskId, sid, threadId } = await answeredThread(request)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await isolateUiPrefs(page)
  const asked = await stubThreadLane(page, taskId, threadId)
  await loadHome(page)
  await searchHome(page, WORD)

  const toggle = page.getByTestId('fb-threads-toggle')
  await expect(toggle).toHaveText('Threads (1)', { timeout: 20_000 })
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  // Off, the list is the task search as it is today.
  await expect(page.locator('[data-thread-hit]')).toHaveCount(0)
  // The task lane is asked as it is today; threads in a request of their own.
  expect(asked).toContain('task,session')
  expect(asked).toContain('thread')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.fb-row-lead')).toHaveText('In all threads')

  const row = page.locator(`[data-thread-hit="${threadId}"]`)
  await expect(row).toBeVisible()
  await expect(row.locator('.todo-item-title')).toHaveText('Quince harvest')
  await expect(row.locator('.todo-search-context-pill').first()).toContainText(`Orchard notes ${STAMP}`)
  await expect(row.locator('.todo-search-context-pill').first()).toHaveText(`#7 · Orchard notes ${STAMP}`)
  // The thread is open and only its matched request is done: the hit says no state (a request's
  // Done is not the thread's; Home draws no card to read the thread's own state from).
  await expect(row.locator('.thread-search-state')).toHaveCount(0)
  await expect(row.locator('.todo-search-meta-row')).toHaveText(`#7 \u00b7 Orchard notes ${STAMP}`)
  await expect(row).not.toContainText('Done')
  await expect(row.locator('.thread-search-snippet')).toContainText(WORD)
  await still(page, 'home-threads-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await still(page, 'home-threads-dark')
  await page.emulateMedia({ colorScheme: 'light' })

  await row.click()
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(panel).toBeVisible({ timeout: 20_000 })
  const card = panel.getByTestId('session-threads-pane').locator(`[data-testid="org-thread"][data-thread-id="${threadId}"]`)
  await expect(card).toBeVisible({ timeout: 20_000 })
  await still(page, 'home-threads-opened')
  expect(errors).toEqual([])
})

test('a failed thread request says so in place with a Retry, and the Retry finds the thread', async ({ page, request }) => {
  const title = `Orchard notes ${STAMP} retry`
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: title, source: 'local' })
  made.push(task.id)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await isolateUiPrefs(page)
  const lane: { fail?: boolean } = {}
  await stubThreadLane(page, task.id, 'th-invented00002', lane)
  await loadHome(page)
  await searchHome(page, WORD)
  const toggle = page.getByTestId('fb-threads-toggle')
  await expect(toggle).toHaveText('Threads (1)', { timeout: 20_000 })
  await toggle.click()
  await expect(page.locator('[data-thread-hit="th-invented00002"]')).toBeVisible()

  // The filter stays on; the next search's thread request fails.
  lane.fail = true
  await searchHome(page, `${WORD} crumble`)
  const failed = page.getByTestId('thread-search-failed')
  await expect(failed).toBeVisible({ timeout: 20_000 })
  await expect(failed).toContainText('Thread search did not answer')
  await expect(page.getByTestId('thread-search-pending')).toHaveCount(0)
  await still(page, 'home-threads-failed')

  lane.fail = false
  await failed.getByRole('button', { name: 'Retry' }).click()
  await expect(page.locator('[data-thread-hit="th-invented00002"]')).toBeVisible({ timeout: 20_000 })
  await expect(failed).toHaveCount(0)
  expect(errors).toEqual([])
})

test('at 390 wide the same search is the phone layer, its thread hit under Threads', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await isolateUiPrefs(page)
  // A real task as the agent (its name is the row's second line) and an invented thread on it:
  // this walk looks at the row, it opens nothing.
  const title = `Orchard notes ${STAMP} phone`
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: title, source: 'local' })
  made.push(task.id)
  const asked = await stubThreadLane(page, task.id, 'th-invented00001')
  await page.goto('/')
  await page.locator('.todo-search-input').click({ timeout: 30_000 })
  const layer = page.getByTestId('phone-search-layer')
  await expect(layer).toBeVisible({ timeout: 10_000 })
  await page.locator('.phone-search-input').fill(WORD)
  const row = layer.getByRole('region', { name: 'Threads' }).locator('.phone-search-row')
  await expect(row).toHaveCount(1, { timeout: 20_000 })
  // The same second line as the Home panel's row: #n and the agent; an open thread whose matched
  // request is done says no state.
  await expect(row.locator('.phone-search-row-meta')).toHaveText(`#7 \u00b7 ${title}`)
  // Threads in a request of their own, beside the task and session request as it is with the switch off.
  expect(asked).toContain('thread')
  expect(asked.filter((t) => t.split(',').includes('thread'))).toEqual(asked.filter((t) => t === 'thread'))
  expect(asked).toContain('task,session')
  await still(page, 'narrow-390-threads')
})

test('with threads_search off the panel asks for no thread and offers no Threads filter', async ({ page }) => {
  await isolateUiPrefs(page)
  await page.route((url) => url.pathname === '/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const json = await res.json()
    const config = json.config ?? {}
    await route.fulfill({ response: res, json: { ...json, config: { ...config, experimental: { ...(config.experimental ?? {}), threads_search: false } } } })
  })
  const typesAsked: string[] = []
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.pathname === '/api/search') typesAsked.push(url.searchParams.get('types') ?? '')
  })
  await loadHome(page)
  const answered = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/search', { timeout: 20_000 })
  await searchHome(page, WORD)
  await answered
  await expect(page.getByTestId('todo-search-pending')).toHaveCount(0, { timeout: 20_000 })
  await expect(page.getByTestId('fb-threads-toggle')).toHaveCount(0)
  await expect(page.locator('[data-thread-hit]')).toHaveCount(0)
  expect(typesAsked.every((t) => !t.split(',').includes('thread'))).toBe(true)
})

for (const width of [1440, 800]) {
  test(`at ${width} wide, Include completed and Threads are one key of the button family, on one row`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 860 })
    const title = `Orchard notes ${STAMP} keys ${width}`
    const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: title, source: 'local' })
    made.push(task.id)
    // A completed task the search finds, so Include completed is offered beside Threads.
    const { task: done } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Jar the ${WORD} ${width}`, project: title, source: 'local' })
    made.push(done.id)
    await call(request, 'patch', `/api/tasks/${done.id}`, { phase: 'COMPLETE' })
    await isolateUiPrefs(page)
    // The left column at its default share (25%) as a fresh browser draws it beside a session:
    // 345 px at 1440, its row leaving 275 px for the lead and the keys.
    await pinTaskPanelWidth(page, 25)
    await stubThreadLane(page, task.id, 'th-invented00003')
    await loadHome(page)
    await searchHome(page, WORD)
    const threads = page.getByTestId('fb-threads-toggle')
    const inc = page.getByTestId('fb-include-completed')
    await expect(threads).toHaveText('Threads (1)', { timeout: 20_000 })
    await expect(inc).toBeVisible()
    // Both keys in one read, once the search has settled: read one after the other while the row was still taking its place,
    // the same row gave two tops (144 and 46, 2026-12-24).
    await expect(page.getByTestId('todo-search-pending')).toHaveCount(0, { timeout: 20_000 })
    const { a, b } = await page.evaluate(() => {
      const look = (id: string) => {
        const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
        const s = getComputedStyle(el)
        const r = el.getBoundingClientRect()
        return { cls: el.className, bg: s.backgroundColor, border: s.borderTopColor, weight: s.fontWeight, size: s.fontSize, pad: s.paddingLeft, h: Math.round(r.height), top: Math.round(r.top), w: Math.round(r.width) }
      }
      return { a: look('fb-include-completed'), b: look('fb-threads-toggle') }
    })
    const row = await page.locator('.fb-row-chips').evaluate((el) => Math.round(el.getBoundingClientRect().width))
    const column = await page.locator('.todo-panel').first().evaluate((el) => Math.round(el.getBoundingClientRect().width))
    const leadEl = page.locator('.fb-row-lead')
    const lead = await leadEl.evaluate((el) => ({ dropped: el.classList.contains('is-dropped'), top: Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2), text: el.textContent }))
    console.log(`[keys-${width}] column=${column} row=${row} lead=${JSON.stringify(lead)} include=${JSON.stringify(a)} threads=${JSON.stringify(b)}`)
    expect(b.cls).toBe(a.cls)
    expect({ bg: b.bg, border: b.border, weight: b.weight, size: b.size, pad: b.pad, h: b.h }).toEqual({ bg: a.bg, border: a.border, weight: a.weight, size: a.size, pad: a.pad, h: a.h })
    // The two keys share one line whenever the row holds the two of them (at 1440 the default
    // left column leaves the row about 275 px: the keys fit, the lead beside them does not).
    if (width === 1440) expect(row).toBeGreaterThanOrEqual(a.w + b.w + 4)
    if (row >= a.w + b.w + 4) expect(b.top).toBe(a.top)
    // The lead is drawn only beside the keys, on their line; else it is dropped whole, its words
    // still there for a screen reader, and never left alone on a row above them.
    expect(lead.text).toBe('In all open tasks')
    if (lead.dropped) await expect(leadEl).toHaveCSS('position', 'absolute')
    else expect(Math.abs(lead.top - (a.top + a.h / 2))).toBeLessThanOrEqual(2)
    if (width === 1440) expect(lead.dropped).toBe(true)
    await still(page, `keys-${width}-light`, '.todo-panel')
    await page.emulateMedia({ colorScheme: 'dark' })
    await still(page, `keys-${width}-dark`, '.todo-panel')
    await page.emulateMedia({ colorScheme: 'light' })
    // Threads on: the one key stays, and the lead says the list is threads, on its line or dropped.
    await threads.click()
    await expect(threads).toHaveAttribute('aria-pressed', 'true')
    await expect(leadEl).toHaveText('In all threads')
    const on = await leadEl.evaluate((el) => el.classList.contains('is-dropped'))
    if (!on) expect(Math.abs(await leadEl.evaluate((el) => Math.round(el.getBoundingClientRect().top)) - (await threads.evaluate((el) => Math.round(el.getBoundingClientRect().top))))).toBeLessThanOrEqual(2)
    await still(page, `keys-${width}-threads-light`, '.todo-panel')
    await page.emulateMedia({ colorScheme: 'dark' })
    await still(page, `keys-${width}-threads-dark`, '.todo-panel')
    await page.emulateMedia({ colorScheme: 'light' })
  })
}

test('a search with more threads than a screen says 20+ and that the list shows the first 20', async ({ page, request }) => {
  const title = `Orchard notes ${STAMP} many`
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: title, source: 'local' })
  made.push(task.id)
  await isolateUiPrefs(page)
  // 34 threads match, as the server answers a thread request: one request row past the ask, so it says more exist.
  await page.route((url) => url.pathname === '/api/search', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('types') !== 'thread') return route.continue()
    const asked = Number(url.searchParams.get('limit'))
    const results = Array.from({ length: Math.min(asked, 34 * 2) }, (_, i) => ({
      type: 'thread', title: `Herb bed ${i % 34}`, taskId: task.id, score: 0.8 - i / 1000, matchField: 'thread',
      snippet: `Bed ${i % 34}: <mark>${WORD}</mark> after the frost.`,
      thread: { node: task.id, threadId: `th-many${String(i % 34).padStart(8, '0')}`, req: i + 1, messageId: `tm-many-${i}`, status: 'done', closed: false, done: true, at: new Date().toISOString() },
    }))
    await route.fulfill({ json: { results } })
  })
  await loadHome(page)
  await searchHome(page, WORD)
  const toggle = page.getByTestId('fb-threads-toggle')
  await expect(toggle).toHaveText('Threads (20+)', { timeout: 20_000 })
  await toggle.click()
  await expect(page.locator('[data-thread-hit]')).toHaveCount(20)
  await expect(page.getByTestId('filter-count')).toHaveText('20+ threads')
  const more = page.getByTestId('thread-search-more')
  await expect(more).toHaveText('Showing the first 20 threads. Add words to narrow the search.')
  await more.scrollIntoViewIfNeeded()
  await still(page, 'threads-capped')
})
