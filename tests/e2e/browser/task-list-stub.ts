import type { Page, WebSocketRoute } from '@playwright/test'
import { deletedTaskId } from '../../../src/core/task-deleted-id'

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
 *
 * And it answers the list as the page holds it: each row as the last `task:updated` or
 * `task:completed` frame about it that reached the page carried it, a row a `task:deleted`
 * frame took out left out, the rest as `tasks()` makes them (every frame the page plays
 * passes the route: Playwright's mock opens the server side through the spec's WebSocket
 * class, so `__emit` and `onmessage` there are server frames to it). The page reads the list
 * again on its own: a `task:groups-changed` from the fixture server asks for it 2 s later
 * (web/src/hooks/useTasks.ts scheduleBulkRefetch). Answered with the rows as the spec first
 * made them, older than its own frames, the store took that as a write of each row the frames
 * had moved, and drew it inside whatever the spec was counting (2026-12-13, task 9bceb9f2:
 * org-send-redraw-budget.spec.ts, the threads step's SessionPanelBody 1 with the draws of the
 * Main task's write). A server answers with the row its last frame carried, which the store
 * keeps as the same object (task-list-merge.ts mergeFetchedTasks). A task created by a frame
 * is not among them: its id was never answered, so its frame is dropped above.
 */
export async function answerTaskList(page: Page, tasks: () => Array<{ id: string }>, opts: { pageSendsTaskFrames?: boolean } = {}): Promise<void> {
  const answered = new Set<string>()
  const played = opts.pageSendsTaskFrames ? new PlayedRows() : null
  await page.route('**/api/tasks?*', async (route) => {
    if (new URL(route.request().url()).pathname !== '/api/tasks') return route.continue()
    const list = tasks()
    if (opts.pageSendsTaskFrames) for (const task of list) answered.add(task.id)
    await route.fulfill({ json: { tasks: played ? played.over(list) : list } })
  })
  await keepTaskFramesTo(page, answered, played ? (text) => played.note(text, answered) : undefined)
}

/** The rows the frames that reached the page carried, by id, and the ids they deleted. */
export class PlayedRows {
  private rows = new Map<string, { id: string }>()
  private gone = new Set<string>()

  note(text: string, answered: ReadonlySet<string>): void {
    let frame: { type?: string; name?: string; data?: { task?: { id?: unknown } } }
    try { frame = JSON.parse(text) } catch { return }
    if (frame?.type !== 'event') return
    const task = frame.data?.task
    if ((frame.name === 'task:updated' || frame.name === 'task:completed') && typeof task?.id === 'string' && answered.has(task.id)) {
      this.rows.set(task.id, task as { id: string })
      this.gone.delete(task.id)
    } else if (frame.name === 'task:deleted') {
      // Who it names, read as the page reads it (useTasks.ts).
      const id = deletedTaskId(frame.data)
      if (id) { this.gone.add(id); this.rows.delete(id) }
    }
  }

  over<T extends { id: string }>(list: T[]): T[] {
    return list.filter((t) => !this.gone.has(t.id)).map((t) => (this.rows.get(t.id) as T | undefined) ?? t)
  }
}

/**
 * Drops every event frame about a task outside `ours` (filled by the caller as its list
 * answers arrive). For a spec that passes the real list through with a change of its own
 * instead of answering it with a fixed one. `passed`: told each frame that goes on to the page.
 * `onlyOurs`: every `task:` event that carries no task is dropped as well (taskEventOfNoTask),
 * for a spec whose page must take no write of the task list but the ones it sends itself.
 */
export async function keepTaskFramesTo(page: Page, ours: ReadonlySet<string>, passed?: (text: string) => void, opts: { onlyOurs?: boolean } = {}): Promise<void> {
  await page.routeWebSocket(/\/ws(\?|$)/, (ws: WebSocketRoute) => {
    const server = ws.connectToServer()
    ws.onMessage((message) => server.send(message))
    server.onMessage((message) => {
      const text = typeof message === 'string' ? message : message.toString('utf8')
      if (foreignTaskFrame(text, ours) || (opts.onlyOurs && taskEventOfNoTask(text))) return
      passed?.(text)
      ws.send(message)
    })
  })
}

/**
 * Whether a server frame is a `task:` event that carries no task: a folder change, a new order,
 * a delete by id, a bare ask to read the list again. The page's task store takes each of them
 * (web/src/hooks/useTasks.ts), and foreignTaskFrame passes them.
 */
export function taskEventOfNoTask(text: string): boolean {
  let frame: { type?: string; name?: unknown; data?: { task?: { id?: unknown } } }
  try { frame = JSON.parse(text) } catch { return false }
  return frame?.type === 'event' && typeof frame.name === 'string' && frame.name.startsWith('task:') && typeof frame.data?.task?.id !== 'string'
}

/** Whether a server frame is an event about one task outside `ours`. */
export function foreignTaskFrame(text: string, ours: ReadonlySet<string>): boolean {
  let frame: { type?: string; data?: { task?: { id?: unknown } } }
  try { frame = JSON.parse(text) } catch { return false }
  if (frame?.type !== 'event') return false
  const id = frame.data?.task?.id
  return typeof id === 'string' && !ours.has(id)
}
