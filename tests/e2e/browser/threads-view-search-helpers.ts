/**
 * Shared parts of the Threads view search specs (threads-view-search.spec.ts, the search's views and
 * looks; threads-view-search-found.spec.ts, the found cards' marks, their cover of the list and what
 * ends it; threads-view-search-place.spec.ts, where the list stands after each way the search ends):
 * the tasks and threads they make, the stub of the search answer's thread lane, and the parts of a
 * view the specs read.
 */
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pressHeaderTool } from './header-tool-helpers'
import { pinPageFlags } from './page-flags'
import { isolateUiPrefs } from './todo-panel-helpers'

export const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
export const FLAGS = { threads_search: true, threads_modes: true }
/** What a page of the cards list pins: the new Threads screen off, whatever the server's config says (it draws rows, not cards). */
export const CARDS_PAGE = { ...FLAGS, threads_request_view: false }

/** A thread the stub can find; `req`: the number of the request that holds the words (else its place in the answer). */
export interface Doc { node: string; threadId: string; title: string; reply: string; req?: number }

export async function call<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown): Promise<T> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

/** A task with Threads on and a session whose first turn is done; its id goes into `made`. */
export async function taskWithThreads(request: APIRequestContext, title: string, made: string[]): Promise<{ id: string; sid: string; title: string }> {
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

/** An answered thread on `node`, kept in `docs` for the stub. */
export async function answered(request: APIRequestContext, docs: Doc[], node: string, title: string, reply: string): Promise<string> {
  const { thread } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${node}/threads`, { text: `What about the ${title.toLowerCase()}?` })
  await call(request, 'patch', `/api/v1/tasks/${node}/threads/${thread.id}`, { title, reply, state: 'answered' })
  docs.push({ node, threadId: thread.id, title, reply })
  return thread.id
}

/**
 * The stub's rank of the docs that matched, best first: neither the order they were made in nor the
 * order of their request numbers, nor either backwards (from three docs on), so "in rank order" in a
 * spec proves the page drew the answer's order and no other it could have read.
 */
export function ranked<T>(matched: readonly T[]): T[] {
  return [...matched.filter((_, i) => i % 2 === 1), ...matched.filter((_, i) => i % 2 === 0)]
}

/** How the stub answers now, read at each request: `fail` a failed request, `delayMs` an answer that takes that long. */
export interface Lane { fail?: boolean; delayMs?: number }

/** The thread lane's answer: the docs holding the words, inside `within` when it is sent, in the stub's rank order (ranked). */
export async function stubThreadLane(page: Page, docs: readonly Doc[], lane: Lane = {}): Promise<Array<string | null>> {
  const withins: Array<string | null> = []
  await page.route((url) => url.pathname === '/api/search', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('types') !== 'thread') return route.continue()
    const within = url.searchParams.get('within')
    withins.push(within)
    if (lane.delayMs) await new Promise((done) => setTimeout(done, lane.delayMs))
    // A request the page gave up on while it waited (newer words): nothing to answer.
    if (lane.fail) return route.fulfill({ status: 500, json: { error: 'thread lane failed' } }).catch(() => undefined)
    const q = (url.searchParams.get('q') ?? '').toLowerCase()
    const scope = within?.split(',') ?? null
    const inScope = (d: Doc) => !scope || scope.includes(d.node) || scope.includes(`${d.node}/${d.threadId}`)
    // A request's number follows the order the docs were made in; the rank does not.
    const matched = docs.filter((d) => q && `${d.title} ${d.reply}`.toLowerCase().includes(q) && inScope(d)).map((d, i) => ({ d, req: d.req ?? i + 1 }))
    const results = ranked(matched).map(({ d, req }, i) => ({
      type: 'thread', title: d.title, taskId: d.node, score: 0.9 - i / 100, matchField: 'thread', snippet: d.reply,
      thread: { node: d.node, threadId: d.threadId, req, closed: false, done: false, at: new Date().toISOString() },
    }))
    await route.fulfill({ json: { results } }).catch(() => undefined)
  })
  return withins
}

/** Deletes the tasks made (their sessions ended first). */
export async function removeMade(request: APIRequestContext, made: string[]): Promise<void> {
  for (const id of made.splice(0)) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
}

/**
 * Presses a panel's Threads key the way its header offers it: on the row, or in the header's "..."
 * menu when the row folded it (at 800 wide the key is in the menu since 2026-12-16, and a wait for
 * the key on the row failed every test of the file after the first).
 */
export const pressThreadsKey = (page: Page, panel: Locator) => pressHeaderTool(page, panel, 'threads')

/** Shows a panel's Threads pane, whichever place its key has. */
export async function showThreadsPane(page: Page, panel: Locator): Promise<Locator> {
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toHaveCount(1, { timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await pressThreadsKey(page, panel)
  await expect(chip).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 })
  return panel.getByTestId('session-threads-pane')
}

export const panelOf = (page: Page, sid: string) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)

/** A task's Threads pane beside its chat, its list drawn. `flags`: what the page pins (the cards list by default). */
export async function openPane(page: Page, sid: string, width = 1440, flags: Record<string, boolean> = CARDS_PAGE): Promise<Locator> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, flags)
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = panelOf(page, sid)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const pane = await showThreadsPane(page, panel)
  await expect(pane.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  return pane
}

export const fieldOf = (scope: Locator) => scope.getByRole('searchbox', { name: 'Search threads' })
export const layerOf = (scope: Locator) => scope.getByTestId('threads-search-layer')
/** The found cards, in the order the layer draws them. */
export const found = (scope: Locator) => layerOf(scope).locator('[data-testid="org-thread"]')
export const foundIds = (scope: Locator) => found(scope).evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')))

/** Where each card in the scroller's view stands on screen (viewport y). */
export const cardsOnScreen = (scroller: Locator) => scroller.evaluate((el) => {
  const view = el.getBoundingClientRect()
  const out: Record<string, number> = {}
  for (const c of Array.from(el.querySelectorAll('[data-testid="org-thread"]'))) {
    const r = c.getBoundingClientRect()
    if (r.height > 0 && r.bottom > view.top && r.top < view.bottom) out[c.getAttribute('data-thread-id')!] = r.top
  }
  return out
})
