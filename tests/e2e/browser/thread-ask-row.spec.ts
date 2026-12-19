/**
 * A task's Needs you that is its own thread's is drawn as that thread's card in a node's Needs you
 * list (2026-11-30: the user, on a VP's Tasks list with Watching above it, found such a row read
 * 'Answer the thread "<title>"' with a box and nothing else, while the task's Threads drew the same
 * ask as a full card; web/src/components/org/ThreadAskCard.tsx). The rail is 320 px wide throughout.
 *
 *   1. Home: the task's row holds the same thread card under it (RowAsks).
 *   2. The lead's Tasks > Needs you: the row is the thread's card, the task named on it, its summary
 *      and both choices as buttons, never the pointer line.
 *   3. A click on a choice is his answer filed in the thread: the card and its section's "Needs you 1"
 *      leave in the same render (one prediction), no Needs you pill or dot lights up, the thread
 *      is the task's move, and Home's row holds no card either.
 *   4. Two of its threads wait: the card is the one the status names, and "1 more" opens the task's
 *      Threads list with both.
 *   5. The thread the status names was closed meanwhile (the list read before the status moved): the
 *      card is the other one that waits; none waits: one line of the status's words, never a blank.
 * Screenshots and the click's video go to the task's proof folder.
 * The fixture is shared: this file makes its own project and tasks and removes them.
 */
import { fetchWholeThreads } from './threads-whole-answer'
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { showTasks } from './org-view-helpers'
import { presetPanelDesign } from './status-section-helpers'
import { restoreOneCard, setOneCard, type OneCardWas } from './one-card-helpers'
import { onShownPage } from './shown-page-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden beds ${STAMP}`
const made: string[] = []
let oneCardWas: OneCardWas | null = null
const ids = { owner: '', ownerSid: '', thread: '', older: '', newer: '' }
const PROOF = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/proof/askrow`
const SUMMARY = `Raise the north beds this spring or wait for the dry season? They drain slowly after every rain, and the tulips went soft last year. ${STAMP}`
const PICK = `Raise them this spring ${STAMP}`
const OTHER = `Wait for the dry season ${STAMP}`

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ video: 'on', viewport: { width: 1280, height: 800 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const CARD = () => `[data-testid="thread-ask-card"][data-task-id="${ids.owner}"]`
const DOT = () => `[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"] [data-testid="org-channel-dot"]`

/** The rail at 320 px of the 1280 px window (25 vw), the narrow width it is read at. */
async function narrowRail(page: Page): Promise<void> {
  await page.addInitScript(() => { localStorage.setItem('open-walnut-org-rail-w-vp', '25') })
}

/** The owner's session asks him on a thread of its own, with a summary and two choices (thread_create). */
async function askOnThread(request: APIRequestContext, title: string, summary: string, separate?: string): Promise<string> {
  const opened = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.owner}/threads/open`, {
    title, text: summary, reply: summary, state: 'needs', from: 'node', ...(separate ? { separate_reason: separate } : {}),
    user_kind: 'user_own', user_kind_why: 'It is his own garden and his own weekend.',
    options: [{ id: 'raise', label: PICK, detail: 'Two days of work, and the beds drain by the first warm week', recommended: true }, { id: 'wait', label: OTHER }],
  }, ids.ownerSid)
  return opened.thread.id
}

/** The task's threads as the page reads them, with the named ones closed (as if closed meanwhile). */
async function closeInList(page: Page, closed: () => readonly string[]): Promise<void> {
  // Each thread's close read once, when it is first closed: a time taken anew in each answer is news on it every time.
  const closedAt = new Map<string, string>()
  const closeOf = (id: string) => { if (!closedAt.has(id)) closedAt.set(id, new Date().toISOString()); return { by: 'human', at: closedAt.get(id)! } }
  await page.route(new RegExp(`/api/v1/tasks/${ids.owner}/threads(\\?|$)`), async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await fetchWholeThreads(route)
    const body = await res.json() as { threads?: Array<Record<string, unknown>> }
    for (const t of body.threads ?? []) if (closed().includes(String(t.id))) t.closed = closeOf(String(t.id))
    await route.fulfill({ response: res, json: body })
  })
}

async function post<T>(request: APIRequestContext, url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request.post(url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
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

async function statusOf(request: APIRequestContext): Promise<{ state?: string; source?: string; ask?: string; threads?: { id?: string } }> {
  return ((await (await request.get(`/api/tasks/${ids.owner}`)).json()).task?.user_status ?? {}) as never
}

async function openLeadTasks(page: Page): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.getByTestId('org-search').fill(PROJECT)
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', rowKey(PROJECT))
  await showTasks(page)
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(180_000)
  fs.mkdirSync(PROOF, { recursive: true })
  oneCardWas = await setOneCard(request, true)
  // A project with two or more teams gets a lead (org_contact): its rail lists the project's asks.
  for (const title of [`Compost ${STAMP}`, `Hedges ${STAMP}`]) {
    made.push((await post<{ task: { id: string } }>(request, '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  const lead = (await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  ids.owner = (await post<{ task: { id: string } }>(request, '/api/tasks', { title: `North beds ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: lead })).task.id
  made.push(ids.owner)
  const on = await request.patch(`/api/tasks/${ids.owner}`, { data: { threads_on: true } })
  expect(on.ok(), await on.text()).toBe(true)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  await post(request, '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.owner })
  await expect.poll(async () => (ids.ownerSid = (await (await request.get(`/api/tasks/${ids.owner}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  ids.thread = await askOnThread(request, `North beds ${STAMP}`, SUMMARY)
  // Its first turn's own report lands a moment after the turn (its result to read would speak
  // first): once it has, the task waits on something outside, so the thread is what it asks of him.
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${ids.owner}`)).json()).task?.status_report?.state ?? '') as string, { timeout: 60_000 }).not.toBe('')
  const waits = await request.put(`/api/v1/tasks/${ids.owner}/report`, { data: { state: 'waiting', waiting_on: `The soil test from the garden centre ${STAMP}`, waiting_kind: 'outside' } })
  expect(waits.ok(), await waits.text()).toBe(true)
  await expect.poll(async () => { const s = await statusOf(request); return `${s.source}|${s.threads?.id}` }, { timeout: 60_000 }).toBe(`thread|${ids.thread}`)
})

test.afterAll(async ({ request }) => {
  await restoreOneCard(request, oneCardWas)
  for (const id of made) await removeTask(request, id)
})

test('the thread is the row: its card in the VP\'s Needs you and on Home, and one click answers it everywhere', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  // The status says what the thread asks, in its own words.
  const s = await statusOf(request)
  expect(s.ask).toMatch(/^Raise the north beds this spring or wait for the dry season\?/)
  expect(s.ask).not.toMatch(/Answer the thread/)

  await isolateUiPrefs(page)
  await narrowRail(page)
  // Home by state (Needs you, Waiting...): its rows hold their asks under them (the Flat tiers draw none).
  await presetPanelDesign(page, 'status')
  await loadHome(page)
  // 1. Home: the task's row holds the thread card under it.
  const home = page.locator('.todo-panel').locator(`[data-testid="thread-ask-card"][data-task-id="${ids.owner}"]`)
  await expect(home).toBeVisible({ timeout: 30_000 })
  await expect(home.getByTestId('org-answer-option')).toHaveText([PICK, OTHER])
  await home.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${PROOF}/home-before.png` })

  // 2. The VP's Tasks > Needs you: the thread's card, named for its task.
  await openLeadTasks(page)
  const rail = page.getByTestId('org-rail')
  expect((await rail.boundingBox())?.width).toBeLessThanOrEqual(330)
  const card = rail.locator(CARD())
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card).toHaveAttribute('data-thread-id', ids.thread)
  await expect(card.getByTestId('org-alert-link')).toHaveText(`North beds ${STAMP}`)
  await expect(card.getByTestId('org-thread-title')).toHaveText(`North beds ${STAMP}`)
  await expect(card.getByTestId('org-thread-reply')).toContainText('They drain slowly after every rain')
  const buttons = card.getByTestId('org-answer-option')
  await expect(buttons).toHaveText([PICK, OTHER])
  await expect(card.getByTestId('org-thread-follow-input')).toBeVisible()
  // Never the pointer line, and no second, plain ask card for the same task.
  await expect(rail.getByText('Answer the thread', { exact: false })).toHaveCount(0)
  await expect(rail.locator(`[data-testid="org-alert"][data-task-id="${ids.owner}"]`)).toHaveCount(0)
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${PROOF}/before.png` })

  // What counts his Needs you on this node, before the click: its section's head, "Needs you 1". This
  // node keeps Threads, so its header pill and its row's dot count threads, not its tasks' asks
  // (OrgNodeDetail CountPills, OrgListRow rowDot): they must not light up for it either.
  await expect(rail.locator('[data-testid="org-task-section-head"][data-tab="needs"]')).toHaveText(/Needs you\s*1$/)

  // 3. One click: his answer filed in the thread. In the render the card leaves, every count of it
  // leaves too (no row gone while "Needs you 1" and the dot still say it waits). The card on the
  // page that shows: Home is held behind this one with its own copy of the card until it shows
  // again (onShownPage), and that copy is checked at the end, on Home.
  await page.evaluate(({ card, dot }) => {
    const w = window as unknown as { __askGone?: Record<string, boolean> }
    const obs = new MutationObserver(() => {
      if (document.querySelector(card)) return
      w.__askGone = {
        section: !!document.querySelector('[data-testid="org-rail"] [data-testid="org-task-section"][data-tab="needs"]'),
        count: !!document.querySelector('[data-testid="org-rail"] [data-testid="org-task-section-head"][data-tab="needs"]'),
        pill: !!document.querySelector('[data-testid="org-pill-needs"]'),
        dot: !!document.querySelector(dot),
      }
      obs.disconnect()
    })
    obs.observe(document.body, { subtree: true, childList: true, attributes: true })
  }, { card: onShownPage(CARD()), dot: DOT() })
  await buttons.first().click()
  await expect(card).toHaveCount(0, { timeout: 15_000 })
  expect(await page.evaluate(() => (window as unknown as { __askGone?: unknown }).__askGone)).toEqual({ section: false, count: false, pill: false, dot: false })
  await expect.poll(async () => {
    const file = await (await request.get(`/api/v1/tasks/${ids.owner}/threads`)).json() as { threads: Array<{ id: string; state: string; messages: Array<{ text: string }> }> }
    const t = file.threads.find((x) => x.id === ids.thread)
    return t ? `${t.state}|${t.messages.some((m) => m.text === PICK)}` : 'gone'
  }, { timeout: 30_000 }).not.toMatch(/^needs|false$/)
  // And still gone once the server's own status arrives (the prediction hands over, no flash back).
  await expect.poll(async () => (await statusOf(request)).source ?? '', { timeout: 60_000 }).not.toBe('thread')
  await page.waitForTimeout(800)
  await page.screenshot({ path: `${PROOF}/after.png` })
  await expect(rail.locator(CARD())).toHaveCount(0)
  await expect(page.getByTestId('org-pill-needs')).toHaveCount(0)

  // Home's row holds no card for it either.
  await page.locator('.sidebar-home-group a').first().click()
  await expect(page.locator('.todo-panel').locator(CARD())).toHaveCount(0, { timeout: 30_000 })
  expect(pageErrors).toEqual([])
  const video = page.video()
  await page.close()
  if (video) await video.saveAs(`${PROOF}/click.webm`)
})

test.describe('two of its threads wait on him', () => {
  test.beforeAll(async ({ request }) => {
    ids.older = await askOnThread(request, `South beds ${STAMP}`, `Move the south beds nearer the shed? ${STAMP}`)
    await new Promise((r) => setTimeout(r, 1_100))
    ids.newer = await askOnThread(request, `Herb bed ${STAMP}`, `Give the herb bed the corner by the gate? ${STAMP}`, 'The herb bed is another bed with its own spot to pick.')
    // The newest that waits is what the status names (threadCounts: newest needs).
    await expect.poll(async () => { const s = await statusOf(request); return `${s.source}|${s.threads?.id}` }, { timeout: 60_000 }).toBe(`thread|${ids.newer}`)
  })

  test('the card is the one the status names, and "1 more" opens the task\'s Threads with both', async ({ page }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    await isolateUiPrefs(page)
    await narrowRail(page)
    await loadHome(page)
    await openLeadTasks(page)
    const card = page.getByTestId('org-rail').locator(CARD())
    await expect(card).toHaveAttribute('data-thread-id', ids.newer, { timeout: 30_000 })
    await expect(card.getByTestId('org-thread-title')).toHaveText(`Herb bed ${STAMP}`)
    const more = card.getByTestId('thread-ask-card-more')
    await expect(more).toHaveText('1 more thread waits on you here')
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${PROOF}/two-waiting.png` })
    // The list of them, not this card again.
    await more.click()
    const pane = page.getByTestId('session-threads-pane')
    await expect(pane).toBeVisible({ timeout: 30_000 })
    await expect(pane.locator(`[data-testid="org-thread"][data-thread-id="${ids.newer}"]`).first()).toBeVisible()
    await expect(pane.locator(`[data-testid="org-thread"][data-thread-id="${ids.older}"]`).first()).toBeVisible()
    expect(pageErrors).toEqual([])
  })

  test('the named thread closed meanwhile: the other one that waits; none waits: the line', async ({ page, request }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    let closed: string[] = [ids.newer]
    await closeInList(page, () => closed)
    await isolateUiPrefs(page)
    await narrowRail(page)
    await loadHome(page)
    await openLeadTasks(page)
    const rail = page.getByTestId('org-rail')
    const card = rail.locator(CARD())
    await expect(card).toHaveAttribute('data-thread-id', ids.older, { timeout: 30_000 })
    await expect(card.getByTestId('org-thread-title')).toHaveText(`South beds ${STAMP}`)
    await expect(card.getByTestId('thread-ask-card-more')).toHaveCount(0)

    // None of them waits in the list it read: the status's own words on one line, never a blank row.
    // A new page, so its threads are read anew.
    closed = [ids.newer, ids.older]
    const fresh = await page.context().newPage()
    fresh.on('pageerror', (err) => pageErrors.push(err.message))
    await closeInList(fresh, () => closed)
    await isolateUiPrefs(fresh)
    await narrowRail(fresh)
    await loadHome(fresh)
    await openLeadTasks(fresh)
    const line = fresh.getByTestId('org-rail').locator(CARD())
    await expect(line.getByTestId('thread-ask-line')).toHaveText((await statusOf(request)).ask ?? '', { timeout: 30_000 })
    await expect(line.getByTestId('org-answer-option')).toHaveCount(0)
    await expect(line.getByTestId('thread-ask-close')).toBeVisible()
    expect(pageErrors).toEqual([])
  })
})
