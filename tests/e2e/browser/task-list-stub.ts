import type { Page, WebSocketRoute } from '@playwright/test'

/**
 * A page whose task list a spec answers itself, and nothing else's tasks on it.
 *
 * The browser fixture server is shared by every parallel worker, and the web task
 * store takes a task from a live `task:created` / `task:updated` frame too (an unknown
 * id is upserted). Answering `/api/tasks` alone therefore leaves the board open to
 * whatever the other workers' specs create, pin or edit while this one measures it
 * (CI 2026-11-04: a pinned row of kebab-menu-viewport-fit.spec.ts arrived mid-test as an
 * Inbox run in Satellite, and every row under it moved 69px).
 *
 * `answerTaskList` answers the list with `tasks()` (read on every request, so a spec
 * may change what it returns) and drops every event frame about one task, its own ids
 * too: the answer is the page's only copy of each task it holds, and a frame about one of
 * them carries the server's copy instead. A spec that answers a real fixture id (the
 * fixture session's pw-task-store-sync) got that task back as the server has it whenever
 * the server wrote it: the session health monitor moves every fixture task left In
 * Progress with no live session to Needs action about 10 minutes after the fixture boots,
 * so the case of home-navigation.spec.ts that ran at that minute lost its pin, its project
 * and its Walnut ask, and the Ask Walnut slot dropped the session it was clicking.
 * Every other frame, a task event without a task (a refetch, answered here) included,
 * passes untouched. `tests/web/task-list-stub-ratchet.test.ts` holds every spec that
 * answers the list to this.
 *
 * `pageSendsTaskFrames`: the spec writes its own task frames inside the page, on the
 * WebSocket it subclasses before the route is set. Playwright's route opens its server
 * side through that same class, so a frame the page dispatches there reaches this route
 * as a server frame, and dropping frames about the answered tasks dropped the spec's own
 * (2026-12-13: org-send-redraw-budget.spec.ts and org-home-redraw-budget.spec.ts drew
 * nothing for the task write they measure). Such a spec keeps every frame about a task
 * it answered, the server's copies too, as this helper did before.
 */
export async function answerTaskList(page: Page, tasks: () => Array<{ id: string }>, opts: { pageSendsTaskFrames?: boolean } = {}): Promise<void> {
  const answered = new Set<string>()
  await page.route('**/api/tasks?*', async (route) => {
    if (new URL(route.request().url()).pathname !== '/api/tasks') return route.continue()
    const list = tasks()
    if (opts.pageSendsTaskFrames) for (const task of list) answered.add(task.id)
    await route.fulfill({ json: { tasks: list } })
  })
  await keepTaskFramesTo(page, answered)
}

/**
 * Drops every event frame about a task outside `ours` (filled by the caller as its list
 * answers arrive). For a spec that passes the real list through with a change of its own
 * instead of answering it with a fixed one.
 */
export async function keepTaskFramesTo(page: Page, ours: ReadonlySet<string>): Promise<void> {
  await page.routeWebSocket(/\/ws(\?|$)/, (ws: WebSocketRoute) => {
    const server = ws.connectToServer()
    ws.onMessage((message) => server.send(message))
    server.onMessage((message) => {
      if (foreignTaskFrame(typeof message === 'string' ? message : message.toString('utf8'), ours)) return
      ws.send(message)
    })
  })
}

/** Whether a server frame is an event about one task outside `ours`. */
export function foreignTaskFrame(text: string, ours: ReadonlySet<string>): boolean {
  let frame: { type?: string; data?: { task?: { id?: unknown } } }
  try { frame = JSON.parse(text) } catch { return false }
  if (frame?.type !== 'event') return false
  const id = frame.data?.task?.id
  return typeof id === 'string' && !ours.has(id)
}
