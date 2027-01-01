/**
 * A delete of a task as a route is asked for it, the one way of both (task-v1.ts, tasks.ts): refused while a session of
 * it runs (task-manager.ts ActiveSessionError, each route words its own 409), and with `force` its sessions are stopped
 * first. One that did not stop keeps the task: a session never goes on with its task gone.
 *
 * On a follower the sessions are not in its own store, so each is stopped the way the stop button stops it there
 * (session-stop-v1.ts cloudTerminate): through the host it leads, or by the primary.
 */
import type { Request, Response } from 'express'
import { log } from '../../logging/index.js'
import { bus, EventNames } from '../../core/event-bus.js'
import { stopAskerOf } from './changed-by.js'

/** Deletes it and tells everyone, or throws: ActiveSessionError when a session of it runs on. */
export async function deleteTaskAsked(req: Request, res: Response, id: string, force: boolean, source: 'api-v1' | 'api'): Promise<void> {
  const tm = await import('../../core/task-manager.js')
  let stopped: string[] = []
  let result: Awaited<ReturnType<typeof tm.deleteTask>>
  try {
    result = await tm.deleteTask(id)
  } catch (err) {
    if (!(err instanceof tm.ActiveSessionError) || !force) throw err
    stopped = err.activeSessionIds
    const { relaysToPrimary } = await import('./v1-control-relay.js')
    const elsewhere: string[] = []
    for (const sid of stopped) if (await relaysToPrimary(sid)) elsewhere.push(sid)
    for (const sid of elsewhere) if (!await stoppedFromHere(req, res, sid)) throw err
    const { completeTaskSessions } = await import('../../core/session-tracker.js')
    await completeTaskSessions(stopped, { why: 'task_deleted' })
    // Every slot deleteTask guards: plan and exec, and the primary session_id, or the delete below is refused again.
    for (const sid of stopped) {
      try { await tm.clearSessionSlot(id, sid) } catch { /* best-effort */ }
      try { await tm.clearSession(id, sid) } catch { /* best-effort */ }
    }
    result = await tm.deleteTask(id, { ended: elsewhere })
  }
  const { task, ended } = result
  log.web.info(stopped.length ? 'task force-deleted (stopped sessions)' : 'task deleted', { taskId: task.id, source, ...(stopped.length ? { stoppedSessions: stopped.length } : {}) })
  bus.emit(EventNames.TASK_DELETED, { id: task.id, task, ...(ended?.length ? { ended } : {}) }, ['web-ui'], { source })
}

async function stoppedFromHere(req: Request, res: Response, sid: string): Promise<boolean> {
  const [{ cloudTerminate }, { captureJson }] = await Promise.all([import('./session-stop-v1.js'), import('./session-launch-v1.js')])
  const answer = captureJson(res)
  await cloudTerminate(answer.res, sid, true, await stopAskerOf(req))
  if (answer.status() === 200) return true
  log.web.warn('task not deleted: a session of it did not stop', { sessionId: sid, status: answer.status(), answer: answer.body() })
  return false
}
