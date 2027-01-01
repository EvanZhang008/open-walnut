/**
 * The phone's calls about a task a host made by itself while the primary is away, on the cloud companion that
 * leads that host (core/leader/host-started.ts). The companion's store does not hold it, so each route would
 * say "not found" of a task whose session the phone lists:
 *
 *   GET /tasks/:id            the task, as that host's journal has it
 *   GET /tasks/:id/sessions   its session there
 *   any other call of it      503 needs_leader: the task is that host's to hand to the primary, and nothing of
 *                             it is written here
 *
 * GET /tasks adds the same rows (api-v1.ts). Off a companion that leads a host nothing is asked of anybody.
 */
import { Router, type NextFunction, type Request, type Response } from 'express'
import { hasCapability } from '../../core/capabilities.js'
import { hostStarted, hostStartedTasks, type HostStartedTask } from '../../core/leader/host-started.js'
import { NeedsLeaderError } from '../../core/replication/needs-leader.js'
import type { ProjectedTask } from '../../core/task-projection.js'

export const hostStartedTasksV1Router = Router()

/** Those tasks as GET /tasks lists them, but for the ones `rows` has. */
export async function hostStartedRows(rows: ReadonlyArray<{ id: string }>): Promise<ProjectedTask[]> {
  const made = await hostStartedTasks()
  if (made.length === 0) return []
  const { projectTask } = await import('../../core/task-projection.js')
  const listed = new Set(rows.map((t) => t.id))
  return made.filter((m) => !listed.has(m.task.id)).map((m) => projectTask(m.task))
}

/** Said of a call about such a task that is not a read of it. */
export function madeOnHostWords(host: string): string {
  return `This task was made on ${host} while your Mac is away. It can be read, and its session written to, here; everything else of it works once your Mac is back.`
}

/** An id as Walnut mints a task's (task-manager.ts generateId, or a UUID): no fixed path of the API has this shape. */
const TASK_ID = /^(?:[0-9a-z]{6,12}-[0-9a-f]{4}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i

/** Whether `segment`, the word after `/tasks/`, can name a task a led host made: a fixed path (`/tasks/groups`) asks no host. */
export function namesMadeTask(segment: string): boolean {
  return TASK_ID.test(segment) || hostStarted().seen(segment) !== undefined
}

hostStartedTasksV1Router.use('/tasks/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!hasCapability('backup-leader')) { next(); return }
    const id = String(req.params.id)
    if (!namesMadeTask(id)) { next(); return }
    const { taskStoreSnapshot } = await import('../../core/task-manager.js')
    if ((await taskStoreSnapshot()).some((t) => t.id === id)) { next(); return }
    const made = (await hostStartedTasks()).find((t) => t.task.id === id)
    if (!made) { next(); return }
    await answer(req, res, made)
  } catch (err) { next(err) }
})

async function answer(req: Request, res: Response, made: HostStartedTask): Promise<void> {
  const rest = req.path.replace(/\/+$/, '')
  if (req.method === 'GET' && rest === '') { res.json({ task: made.task }); return }
  if (req.method === 'GET' && rest === '/sessions') {
    const { taskSessionsAnswer } = await import('./engine-switch-v1.js')
    res.json(await taskSessionsAnswer(made.task, async (taskId) => (await hostStarted().sessions(() => false)).filter((s) => s.taskId === taskId)))
    return
  }
  throw new NeedsLeaderError('made_while_away', madeOnHostWords(made.host))
}
