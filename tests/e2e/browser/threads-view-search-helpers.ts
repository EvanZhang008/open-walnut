/**
 * Shared parts of the Threads view search specs (threads-view-search.spec.ts, the search's views and
 * looks; threads-view-search-place.spec.ts, where the list stands after each way the search ends):
 * the tasks and threads they make, and the stub of the search answer's thread lane.
 */
import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'

export const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
export const FLAGS = { threads_search: true, threads_modes: true }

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

/** The thread lane's answer: the docs holding the words, inside `within` when it is sent. */
export async function stubThreadLane(page: Page, docs: readonly Doc[], lane: { fail?: boolean } = {}): Promise<Array<string | null>> {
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
      thread: { node: d.node, threadId: d.threadId, req: d.req ?? i + 1, closed: false, done: false, at: new Date().toISOString() },
    }))
    await route.fulfill({ json: { results } })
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
