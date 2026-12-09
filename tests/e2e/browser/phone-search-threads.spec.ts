/**
 * The phone search's Threads group (experiment threads_search): with the switch on, the layer asks
 * the search for thread rows too, in a request of its own beside the task and session request, and
 * draws them under Threads, one row per thread, a closed one marked Closed; a tap leaves the search
 * and opens the thread's task. Each group is drawn when its own request lands: the task rows show
 * while the thread request is still out. A refused thread request (an older Mac) leaves the task
 * rows and says "Thread search did not answer" under Threads, with a Retry that asks again. With the
 * switch off it asks for no thread rows and draws no Threads group (today's screen).
 *
 * The search answers come from a stub (the shared fixture holds no thread documents), and the switch
 * from a stubbed config read, so the fixture server's own switches stay as they are.
 */
import { expect, test, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { PHONE, menuButton } from './phone-helpers'

const NODE_TASK_ID = 'mpwidref-7c2e'

test.use({
  viewport: PHONE.viewport,
  screen: PHONE.screen,
  deviceScaleFactor: PHONE.deviceScaleFactor,
  isMobile: true,
  hasTouch: true,
  userAgent: PHONE.userAgent,
})

/** `refuseThreads`: the thread request answers 400, as an older Mac that does not know the type does.
 *  `holdThreads`: the thread request answers only once this promise settles (a slow Mac). */
async function boot(page: Page, threadsSearch: boolean, opts: { refuseThreads?: boolean; holdThreads?: Promise<void> } = {}): Promise<{ errors: string[]; typesAsked: string[] }> {
  await isolateUiPrefs(page)
  await page.addInitScript(() => {
    try { localStorage.setItem('open-walnut-home-chat-visible', 'false') } catch { /* storage off */ }
  })
  await page.route((url) => url.pathname === '/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const json = await res.json()
    // GET /api/config answers { config, ... }; the page reads its switches from config.experimental.
    const config = json.config ?? {}
    await route.fulfill({ response: res, json: { ...json, config: { ...config, experimental: { ...(config.experimental ?? {}), threads_search: threadsSearch } } } })
  })
  const typesAsked: string[] = []
  await page.route('**/api/search?**', async (route) => {
    const url = new URL(route.request().url())
    const types = url.searchParams.get('types') ?? ''
    typesAsked.push(types)
    if (opts.holdThreads && types.split(',').includes('thread')) await opts.holdThreads
    if (opts.refuseThreads && types.split(',').includes('thread')) {
      await route.fulfill({ status: 400, json: { error: 'invalid types: thread (valid: task, memory, session)' } })
      return
    }
    if (types === 'task,session' && /strawberr/i.test(url.searchParams.get('q') ?? '')) {
      await route.fulfill({ json: { results: [{ type: 'task', title: 'Strawberry patch', snippet: 'Plant the new strawberry patch', taskId: NODE_TASK_ID, score: 1 }] } })
      return
    }
    const results = /strawberr/i.test(url.searchParams.get('q') ?? '') && types.split(',').includes('thread') ? [
      { type: 'thread', title: 'Strawberry bed', snippet: 'Should I mulch the strawberries with straw?', taskId: NODE_TASK_ID, score: 0.9, matchField: 'thread', thread: { node: NODE_TASK_ID, threadId: 'th-garden00001', req: 57, messageId: 'tm-g001', status: 'done', closed: false, done: true, at: '2026-12-08T08:05:00.000Z' } },
      { type: 'thread', title: 'Strawberry bed', snippet: 'When do the runners get cut?', taskId: NODE_TASK_ID, score: 0.7, matchField: 'thread', thread: { node: NODE_TASK_ID, threadId: 'th-garden00001', req: 58, messageId: 'tm-g003', closed: false, done: false, at: '2026-12-08T09:30:00.000Z' } },
      { type: 'thread', title: 'Strawberry netting', snippet: 'Nets keep the birds off the strawberries.', taskId: NODE_TASK_ID, score: 0.6, matchField: 'thread', thread: { node: NODE_TASK_ID, threadId: 'th-garden00002', closed: true, done: true, at: '2026-12-01T10:00:00.000Z' } },
    ] : []
    await route.fulfill({ json: { results } })
  })
  await page.route('**/api/notes-v2/search**', (route) => route.fulfill({ json: { results: [] } }))
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await expect(menuButton(page)).toBeVisible({ timeout: 30_000 })
  return { errors, typesAsked }
}

async function searchFor(page: Page, q: string): Promise<void> {
  await page.locator('.todo-search-input').tap()
  await expect(page.getByTestId('phone-search-layer')).toBeVisible()
  await page.locator('.phone-search-input').fill(q)
}

test('with threads_search on, thread rows sit under Threads, one per thread, and a tap opens its task', async ({ page }) => {
  const { errors, typesAsked } = await boot(page, true)
  await searchFor(page, 'strawberries')
  const layer = page.getByTestId('phone-search-layer')
  const group = layer.getByRole('region', { name: 'Threads' })
  await expect(group.getByRole('heading', { name: 'Threads' })).toBeVisible({ timeout: 10_000 })
  await expect(group.locator('.phone-search-row')).toHaveCount(2)
  await expect(group.locator('.phone-search-row-title')).toHaveText(['Strawberry bed', 'Strawberry netting'])
  // `<agent> · Closed`: the agent is the node task's live name in the fixture (no request number here).
  await expect(group.locator('.phone-search-row').nth(1).locator('.phone-search-row-meta')).toHaveText(/(^|\u00b7 )Closed$/)
  // Threads in a request of their own; the task and session request is what it is with the switch off.
  expect(typesAsked).toContain('thread')
  expect(typesAsked.filter((t) => t !== 'thread').every((t) => t === 'task,session')).toBe(true)
  await expect(layer.getByRole('region', { name: 'Tasks' }).locator('.phone-search-row')).toHaveCount(1)
  await page.screenshot({ path: test.info().outputPath('threads-group.png') })
  await group.locator('.phone-search-row').first().tap()
  await expect(layer).toHaveCount(0, { timeout: 10_000 })
  await expect(page.locator('.main-page-session-column.is-mobile-active')).toBeVisible({ timeout: 15_000 })
  expect(errors).toEqual([])
})

test('with threads_search off, the search asks for no threads and shows no Threads group', async ({ page }) => {
  const { errors, typesAsked } = await boot(page, false)
  await searchFor(page, 'strawberries')
  const layer = page.getByTestId('phone-search-layer')
  await expect(layer.getByRole('region', { name: 'Tasks' }).locator('.phone-search-row')).toHaveCount(1, { timeout: 10_000 })
  await expect(layer.getByRole('heading', { name: 'Threads' })).toHaveCount(0)
  expect(typesAsked.every((t) => t === 'task,session')).toBe(true)
  expect(errors).toEqual([])
})

test('an older Mac that refuses the thread type fails only the Threads group: the task rows still show, with a Retry', async ({ page }) => {
  const { errors, typesAsked } = await boot(page, true, { refuseThreads: true })
  await searchFor(page, 'strawberries')
  const layer = page.getByTestId('phone-search-layer')
  await expect(layer.getByRole('region', { name: 'Tasks' }).locator('.phone-search-row-title')).toHaveText(['Strawberry patch'], { timeout: 10_000 })
  await expect(layer.locator('.phone-search-results')).not.toHaveAttribute('data-phase', 'failed')
  // Home's words and component, under Threads.
  const failed = layer.getByRole('region', { name: 'Threads' }).getByTestId('thread-search-failed')
  await expect(failed).toContainText('Thread search did not answer', { timeout: 10_000 })
  await page.screenshot({ path: test.info().outputPath('threads-refused.png') })
  const asked = typesAsked.filter((t) => t === 'thread').length
  await failed.getByRole('button', { name: 'Retry' }).tap()
  await expect.poll(() => typesAsked.filter((t) => t === 'thread').length, { timeout: 10_000 }).toBe(asked + 1)
  await expect(failed).toBeVisible({ timeout: 10_000 })
  await expect(layer.getByRole('region', { name: 'Tasks' }).locator('.phone-search-row')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('the task rows show while the thread request is still out, and Threads joins them when it lands', async ({ page }) => {
  let release = () => {}
  const holdThreads = new Promise<void>((resolve) => { release = resolve })
  const { errors, typesAsked } = await boot(page, true, { holdThreads })
  await searchFor(page, 'strawberries')
  const layer = page.getByTestId('phone-search-layer')
  await expect(layer.getByRole('region', { name: 'Tasks' }).locator('.phone-search-row-title')).toHaveText(['Strawberry patch'], { timeout: 10_000 })
  await expect.poll(() => typesAsked.includes('thread'), { timeout: 10_000 }).toBe(true)
  await expect(layer.getByRole('region', { name: 'Threads' })).toHaveCount(0)
  await expect(layer.getByText('Searching…')).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('threads-pending.png') })
  release()
  await expect(layer.getByRole('region', { name: 'Threads' }).locator('.phone-search-row')).toHaveCount(2, { timeout: 10_000 })
  await expect(layer.getByRole('region', { name: 'Tasks' }).locator('.phone-search-row')).toHaveCount(1)
  expect(errors).toEqual([])
})
