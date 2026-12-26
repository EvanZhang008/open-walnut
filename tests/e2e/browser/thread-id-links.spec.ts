/**
 * A thread id written in a reply is a link that opens that thread (experiment thread_id_links;
 * web/src/utils/id-links.ts, utils/thread-link-open.ts, components/org/ThreadLinkOpener.tsx, route
 * GET /api/v1/threads/:id/holder). The user saw an agent's reply name a task (a pill) and then the
 * id of a thread on that task as plain text, and asked for the thread to be clickable too.
 *
 *  1. On: an agent reply names a thread of its own task, a closed thread of it, a thread of another
 *     task and an id no thread has. Each id is a link (role link); a click on the own task's opens
 *     that task's Threads view beside its chat at the card; the closed one opens too; the other
 *     task's opens that task, its Threads view at that card. The unknown id says it was not found
 *     and reads as text from then on. Enter on a focused link opens it like a click. A thread whose
 *     task was deleted says so on the first click and reads as text from then on, after a reload
 *     too, with no lookup; a lookup that failed says so, the link stays a link, and the next click
 *     opens the thread. A thread of a task that never had a chat (another project) says its card
 *     has nowhere to open, instead of only selecting that task.
 *  2. Off (the default): the same reply draws every id as plain text.
 *  3. A pop-out of that chat draws the links too, and a click there opens the thread in the app's
 *     window (the pop-out has no Threads view of its own).
 *  4. A link in a card of a task in Threads only, to another task's thread whose column is not open
 *     here but whose place keeps its Threads view (another tab has them open): that column opens with
 *     its Threads on screen, at the card (2026-12-16: the chat opened and no card).
 * The fixture is shared: this file makes its own tasks and threads, and pins the flag on its own
 * pages (page-flags.ts), never on the server. Pictures are written only when THREAD_LINK_SHOTS
 * names a directory.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { popoutFromKebab } from './session-kebab-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { nodeOpens } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.THREAD_LINK_SHOTS ?? ''
const FLAG = 'thread_id_links'
const BEDS = `Tomato beds ${STAMP}`
const COMPOST = `Compost bin ${STAMP}`
const TRELLIS = `Old trellis ${STAMP}`
const ORCHARD = `Orchard plan ${STAMP}`
const UNKNOWN = 'th-0000000bad00'
const REPLY_MARK = `GARDEN_REPLY_${STAMP}`
const ids = { beds: '', bedsSid: '', compost: '', compostSid: '', seedlings: '', mulch: '', turning: '', trellis: '', pruning: '' }
const made: string[] = []

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ video: 'on', viewport: { width: 1280, height: 800 } })

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
  if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

async function taskWithThreads(request: APIRequestContext, title: string, project = `Garden ${STAMP}`): Promise<string> {
  const id = (await post<{ task: { id: string } }>(request, '/api/tasks', { title, project, source: 'local' })).task.id
  made.push(id)
  const on = await request.patch(`/api/tasks/${id}`, { data: { threads_on: true } })
  expect(on.ok(), await on.text()).toBe(true)
  return id
}

async function thread(request: APIRequestContext, task: string, text: string): Promise<string> {
  return (await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${task}/threads`, { text })).thread.id
}

async function session(request: APIRequestContext, task: string, words: string): Promise<string> {
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  await post(request, '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `snapshot-clean-turn:${words} MOCK_PERSIST_TURNS`, taskId: task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  return sid
}

async function openTask(page: Page, title: string, sid: string): Promise<Locator> {
  await page.locator('.todo-search-input').fill(title)
  const row = page.locator('.todo-panel-item').filter({ hasText: title }).first()
  await expect(row).toBeVisible({ timeout: 20_000 })
  await row.locator('.todo-item-title').click()
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(panel).toBeVisible({ timeout: 20_000 })
  return panel
}

const reply = (panel: Locator) => panel.locator('.markdown-body').filter({ hasText: REPLY_MARK }).last()
const link = (scope: Locator, id: string) => scope.locator(`a.thread-link[data-thread-link="${id}"]`).last()
const card = (scope: Locator, id: string) => scope.getByTestId('session-threads-pane').locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)

async function shot(target: Page | Locator, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await target.screenshot({ path: `${SHOTS}/thread-id-links-${name}.png` })
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(170_000)
  ids.beds = await taskWithThreads(request, BEDS)
  ids.compost = await taskWithThreads(request, COMPOST)
  ids.seedlings = await thread(request, ids.beds, `When should the tomato seedlings go out? ${STAMP}`)
  ids.mulch = await thread(request, ids.beds, `Is straw mulch fine for the beds? ${STAMP}`)
  ids.turning = await thread(request, ids.compost, `How often should the compost be turned? ${STAMP}`)
  // A thread whose task is deleted below: its threads file stays behind.
  const trellis = await taskWithThreads(request, TRELLIS)
  ids.trellis = await thread(request, trellis, `Should the old trellis come down? ${STAMP}`)
  await removeTask(request, trellis)
  // A thread of a task in another project that never ran a session: no chat to open its Threads beside.
  ids.pruning = await thread(request, await taskWithThreads(request, ORCHARD, `Orchard ${STAMP}`), `When should the apple trees be pruned? ${STAMP}`)
  const closed = await request.patch(`/api/v1/tasks/${ids.beds}/threads/${ids.mulch}`, { data: { close: 'dropped' } })
  expect(closed.ok(), await closed.text()).toBe(true)
  // The agent's reply names a thread of its own task, a closed one, one of another task and one no thread has.
  ids.bedsSid = await session(request, ids.beds, [
    `${REPLY_MARK} The planting date is on its card (thread ${ids.seedlings}).`,
    `The mulch question was settled in \`${ids.mulch}\`, and the compost task keeps [the turning card](thread:${ids.turning}).`,
    `An old note pointed at ${UNKNOWN}, and the trellis was on ${ids.trellis}.`,
    `The orchard keeps ${ids.pruning}.`,
  ].join(' '))
  ids.compostSid = await session(request, ids.compost, `Compost started ${STAMP}.`)
  // A card of the beds task whose reply names the compost thread: a link inside Threads only (test 4).
  await nodeOpens(request, ids.beds, {
    title: `Compost check ${STAMP}`, text: 'How is the compost doing?', state: 'answered',
    reply: `See the compost card, thread ${ids.turning}.`, separate_reason: 'test: a card whose reply names another task\'s thread',
  })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

test('on: each thread id in a reply opens its thread where it is kept', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  let loads = 0
  page.on('load', () => { loads++ })
  await pinPageFlags(page, [FLAG])
  await isolateUiPrefs(page)
  await loadHome(page)
  const loaded = loads
  const panel = await openTask(page, BEDS, ids.bedsSid)
  const words = reply(panel)
  await expect(words).toBeVisible({ timeout: 60_000 })

  // Every id is a link, announced as one; nothing was asked of the server just for drawing them.
  for (const id of [ids.seedlings, ids.mulch, UNKNOWN, ids.trellis, ids.pruning]) await expect(words.getByRole('link', { name: id, exact: true })).toBeVisible()
  await expect(words.getByRole('link', { name: 'the turning card', exact: true })).toHaveAttribute('data-thread-link', ids.turning)
  await expect(link(words, ids.mulch).locator('xpath=ancestor::code')).toHaveCount(1)
  await shot(words, '1-links-in-reply')

  // 0. A lookup that failed says so, and nothing is kept: the next click opens the thread (step 1).
  const holder = `**/api/v1/threads/${ids.seedlings}/holder`
  await page.route(holder, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'busy', message: 'The thread lookup took too long; try again.' } }) }))
  await link(words, ids.seedlings).click()
  await expect(page.getByTestId('thread-link-note')).toHaveText('Could not find this thread just now. Try again.')
  await expect(link(words, ids.seedlings)).not.toHaveClass(/thread-link-missing/)
  // Still a link he can press again: not drawn as text, not disabled, not busy.
  await expect(link(words, ids.seedlings)).not.toHaveAttribute('aria-disabled', 'true')
  await expect(link(words, ids.seedlings)).not.toHaveAttribute('aria-busy', 'true')
  await shot(page, '0-lookup-failed')
  await page.unroute(holder)

  // 1. A thread of this task: its Threads view beside the chat, at that card.
  await link(words, ids.seedlings).click()
  await expect(card(panel, ids.seedlings)).toHaveAttribute('data-focused', 'true', { timeout: 20_000 })
  await expect(card(panel, ids.seedlings)).toBeInViewport()
  // The failed click's note went with this click: no "try again" beside the thread that opened.
  await expect(page.getByTestId('thread-link-note')).toHaveCount(0)
  await shot(panel, '2-own-thread-opened')
  // The hover now names the thread (its title, learned by that click).
  await expect(link(words, ids.seedlings)).toHaveAttribute('title', /^Open thread: /)

  // 2. A closed thread of this task opens too.
  await link(words, ids.mulch).click()
  await expect(card(panel, ids.mulch)).toHaveAttribute('data-focused', 'true', { timeout: 20_000 })

  // 3. An id no thread has: a note says so, and the id reads as text from then on.
  await link(words, UNKNOWN).click()
  const note = page.getByTestId('thread-link-note')
  await expect(note).toHaveText('No thread has this id.')
  await expect(note).toHaveAttribute('role', 'status')
  await expect(link(words, UNKNOWN)).toHaveClass(/thread-link-missing/)
  await expect(link(words, UNKNOWN)).toHaveAttribute('aria-disabled', 'true')
  await shot(page, '3-unknown-id')

  // 3b. A thread whose task was deleted: the first click says so, and the id reads as text from then on.
  await link(words, ids.trellis).click()
  await expect(note).toHaveText("This thread's task no longer exists.")
  await expect(link(words, ids.trellis)).toHaveClass(/thread-link-missing/)
  await expect(link(words, ids.trellis)).toHaveAttribute('title', "This thread's task no longer exists")
  await shot(page, '3b-deleted-task')

  // 3c. A thread of a task that never had a chat: a note says its card has nowhere to open, and the
  // click changes nothing else (no session column opens, the task is not selected, the link stays one).
  const columns = await page.locator('.main-page-session-column .session-panel').count()
  await link(words, ids.pruning).click()
  await expect(note).toHaveText("This thread's task has no chat yet, so its card has nowhere to open.")
  await expect(link(words, ids.pruning)).not.toHaveClass(/thread-link-missing/)
  await expect(page.locator('.main-page-session-column .session-panel')).toHaveCount(columns)
  await expect(page.locator('.todo-panel-item.task-focused').filter({ hasText: ORCHARD })).toHaveCount(0)
  await shot(page, '3c-task-without-chat')

  // 4. By keyboard: Enter on the focused link of another task's thread opens that task, at the card.
  await link(words, ids.turning).focus()
  await page.keyboard.press('Enter')
  const compost = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.compostSid}"]`)
  await expect(compost).toBeVisible({ timeout: 20_000 })
  await expect(card(compost, ids.turning)).toHaveAttribute('data-focused', 'true', { timeout: 20_000 })
  await shot(page, '4-other-task-thread-opened')

  // No click loaded a page.
  expect(loads).toBe(loaded)

  // 5. After a reload the deleted task's thread is drawn as it was left, and drawing asks nothing.
  const lookups: string[] = []
  page.on('request', (r) => { if (r.url().includes('/holder')) lookups.push(r.url()) })
  await page.reload()
  await page.waitForLoadState('networkidle')
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 30_000 })
  // The layout comes back as it was left (the compost chat over the list), so the beds chat is read
  // where it was restored, never through a click on the list under it.
  const again = reply(page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.bedsSid}"]`))
  await expect(again).toBeVisible({ timeout: 60_000 })
  await expect(link(again, ids.trellis)).toHaveClass(/thread-link-missing/)
  await expect(link(again, ids.trellis)).toHaveAttribute('title', "This thread's task no longer exists")
  await expect(link(again, ids.seedlings)).not.toHaveClass(/thread-link-missing/)
  await shot(again, '5-deleted-task-after-reload')
  expect(lookups, 'drawing the links after a reload asks nothing').toEqual([])
  expect(pageErrors).toEqual([])
})

test('off: the same reply draws every thread id as plain text', async ({ page }) => {
  await pinPageFlags(page, [], [FLAG])
  await isolateUiPrefs(page)
  await loadHome(page)
  const panel = await openTask(page, BEDS, ids.bedsSid)
  const words = reply(panel)
  await expect(words).toBeVisible({ timeout: 60_000 })
  await expect(words).toContainText(ids.seedlings)
  await expect(words).toContainText(ids.mulch)
  await expect(words.locator('a.thread-link')).toHaveCount(0)
  await shot(words, '5-off')
})

test('a pop-out draws the links, and a click there opens the thread in the app window', async ({ page, context }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  // The context, not the page: the pop-out is a page of its own, which a page's pin never reaches.
  await pinPageFlags(context, [FLAG])
  await isolateUiPrefs(page)
  await loadHome(page)
  const panel = await openTask(page, BEDS, ids.bedsSid)
  await expect(reply(panel)).toBeVisible({ timeout: 60_000 })
  const child = await popoutFromKebab(panel)
  child.on('pageerror', (err) => pageErrors.push(err.message))
  const words = child.locator('.markdown-body').filter({ hasText: REPLY_MARK }).last()
  await expect(words).toBeVisible({ timeout: 60_000 })
  // Drawn in the pop-out: its entry turns the links on as the app's does (popout/PopoutShell.tsx).
  await expect(words.getByRole('link', { name: 'the turning card', exact: true })).toHaveAttribute('data-thread-link', ids.turning)
  await shot(words, '6-popout-links')

  // The pop-out has no Threads view: the click opens the other task's thread in the app's window.
  await link(words, ids.turning).click()
  const compost = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.compostSid}"]`)
  await expect(compost).toBeVisible({ timeout: 20_000 })
  await expect(card(compost, ids.turning)).toHaveAttribute('data-focused', 'true', { timeout: 20_000 })
  await shot(page, '7-popout-opened-in-app')
  expect(pageErrors).toEqual([])
})

test('a link to a thread whose task\'s column opens with its Threads kept from another tab shows them, at the card', async ({ page, request }) => {
  // Under load three columns opening take long: the shared clock is not enough.
  test.setTimeout(300_000)
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await pinPageFlags(page, [FLAG, 'threads_modes'])
  await isolateUiPrefs(page)
  try {
    await loadHome(page)
    const panel = await openTask(page, BEDS, ids.bedsSid)
    await expect(reply(panel)).toBeVisible({ timeout: 60_000 })
    // The compost chat was open here and closed again (its record is in this page now), and another tab
    // of the app has it open with its Threads: the view kept for that column's place (panel-view.ts,
    // one localStorage text for every tab) says Threads, and a column of it that mounts here takes that
    // view. This task is in Threads only.
    const compost = await openTask(page, COMPOST, ids.compostSid)
    await expect(compost.locator('.markdown-body').filter({ hasText: 'Compost started' }).last()).toBeVisible({ timeout: 60_000 })
    await compost.locator('.session-panel-close').first().click()
    await expect(compost).toHaveCount(0)
    await page.evaluate((sid) => {
      const key = 'open-walnut-view:panel.view'
      const pairs = (JSON.parse(localStorage.getItem(key) ?? '[]') as [string, unknown][]).filter(([k]) => k !== `home-column|${sid}`)
      localStorage.setItem(key, JSON.stringify([...pairs, [`home-column|${sid}`, { view: 'threads' }]]))
    }, ids.compostSid)
    const only = await request.patch(`/api/tasks/${ids.beds}`, { data: { threads_only: true } })
    expect(only.ok(), await only.text()).toBe(true)
    const view = panel.getByTestId('threads-only-view')
    await expect(view).toBeVisible({ timeout: 60_000 })
    // A card of this task whose reply names the compost thread: its link opens the compost column with
    // its Threads on screen, at that card (2026-12-16: the chat opened and no card, the kept view was
    // taken for one on screen and then closed because the column was not full screen).
    const inCard = link(view, ids.turning)
    await expect(inCard).toBeVisible({ timeout: 30_000 })
    await inCard.click()
    await expect(compost).toBeVisible({ timeout: 20_000 })
    await expect(card(compost, ids.turning)).toHaveAttribute('data-focused', 'true', { timeout: 20_000 })
    await expect(card(compost, ids.turning)).toBeInViewport()
    await shot(page, '8-kept-threads-opened')
    expect(pageErrors).toEqual([])
  } finally {
    await request.patch(`/api/tasks/${ids.beds}`, { data: { threads_only: false } })
  }
})
