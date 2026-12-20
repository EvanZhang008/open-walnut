/**
 * Withholding a task from the page: every way a page learns a task, held or failed together.
 *
 * A panel gets its session's task three ways: the board's list (`GET /api/tasks`), the task's own
 * record (`GET /api/tasks/:id`), and the socket's task events (`task:updated` and the rest), which
 * the task store takes in as rows even while its list is still on the way (useTasks.ts). A check of
 * what a page shows while the task is not in hand must hold all three. Holding only the two reads
 * left the socket open: the server pushes the task whenever its session's turn settles or its
 * report lands, and the page drew the task it was meant to be waiting for (2026-12-19,
 * task-view-waits.spec.ts on main CI, then 4 of 8 runs on a dev host: its Threads pane drew, or
 * stood loading its code beside the waiting column, after a `task:updated` came in over the socket).
 * Guard: tests/web/task-arrival-hold-guard.test.ts.
 */
import type { Page, WebSocketRoute } from '@playwright/test'

/**
 * `hold`: the list and the socket's events of the task wait (until `release`); `fail`: the task's
 * own reads fail; `ownReads`: how many of those were asked for.
 */
export interface TaskArrival { hold: boolean; fail: boolean; ownReads: number; release: () => void }

/** A payload field that names the task: its row (`{ id }`), its id, or a list holding either. */
const names = (v: unknown, taskId: string): boolean =>
  v === taskId
  || (Array.isArray(v) ? v.some((x) => names(x, taskId)) : !!v && typeof v === 'object' && (v as { id?: unknown }).id === taskId)

/**
 * A socket frame that would bring the task to the page: an event whose name starts with `task:`
 * and whose payload names the task in any of its fields (a row under any name, an id, a list of
 * either). Lean frames carry the row's id too. Held wide on purpose: holding a frame the page
 * would not have taken the task from costs nothing; missing one draws the task.
 */
export function bringsTask(frame: string | Buffer, taskId: string): boolean {
  const text = typeof frame === 'string' ? frame : frame.toString('utf8')
  if (!taskId || !text.includes(taskId)) return false
  let f: { type?: unknown; name?: unknown; data?: unknown }
  try { f = JSON.parse(text) } catch { return false }
  if (f.type !== 'event' || typeof f.name !== 'string' || !f.name.startsWith('task:')) return false
  const d = f.data
  return !!d && typeof d === 'object' && Object.values(d as Record<string, unknown>).some((v) => names(v, taskId))
}

/** Route the page's task reads and its socket for `taskId()` (read when each request comes, so a task made later counts). */
export async function holdTaskArrival(page: Page, taskId: () => string): Promise<TaskArrival> {
  let open!: () => void
  const released = new Promise<void>((r) => { open = r })
  // The socket's frames of the task held meanwhile, in order, each for the socket it came on.
  const kept: Array<{ ws: WebSocketRoute; frame: string | Buffer }> = []
  const arrival: TaskArrival = {
    hold: false, fail: false, ownReads: 0,
    release: () => {
      arrival.hold = false
      // In the order they came: the page's socket rebuilds a lean frame from the ones before it.
      for (const { ws, frame } of kept.splice(0)) { try { ws.send(frame) } catch { /* that socket closed (a reload) */ } }
      open()
    },
  }
  await page.route((url) => url.pathname === '/api/tasks', async (route) => {
    if (route.request().method() !== 'GET' || !arrival.hold) return route.continue().catch(() => {})
    await released
    await route.continue().catch(() => {})
  })
  await page.route((url) => url.pathname === `/api/tasks/${taskId()}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {})
    arrival.ownReads++
    if (arrival.fail) return route.abort('failed').catch(() => {})
    await route.continue().catch(() => {})
  })
  await page.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    const server = ws.connectToServer()
    server.onMessage((frame) => {
      if (arrival.hold && bringsTask(frame, taskId())) kept.push({ ws, frame })
      else ws.send(frame)
    })
    ws.onMessage((frame) => server.send(frame))
  })
  return arrival
}
