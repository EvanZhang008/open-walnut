/**
 * A delete of a task as a route is asked for it, the one way of both (task-v1.ts, tasks.ts): refused while a session of
 * it runs (task-manager.ts ActiveSessionError, each route words its own 409), and with `force` its sessions are stopped
 * first.
 *
 * On a follower the sessions are not in its own store, so each is stopped the way the stop button stops it there
 * (session-stop-v1.ts cloudTerminate): through the host it leads, or by the primary. One that did not stop keeps the task
 * there. On the primary each is asked to stop, and the task goes whatever its host answers.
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
    for (const sid of stopped) if (!elsewhere.includes(sid)) await stopUnanswered(req, sid)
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
  bus.emit(EventNames.TASK_DELETED, { id: task.id, task, ended }, ['web-ui'], { source })
}

/** One whose start was never answered reads as ended in the store and may run: its host is told to stop it, now or once it links. */
async function stopUnanswered(req: Request, sid: string): Promise<void> {
  const { getSessionByClaudeId } = await import('../../core/session-tracker.js')
  if ((await getSessionByClaudeId(sid))?.status_reason !== 'spawn_outcome_unknown') return
  const { terminateSession } = await import('../../core/sessions/session-lifecycle.js')
  await terminateSession(sid, { force: true, by: await stopAskerOf(req), why: 'task_deleted' }).catch((err: unknown) => {
    log.web.warn('task delete: a session whose start was never answered could not be stopped', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
  })
}

async function stoppedFromHere(req: Request, res: Response, sid: string): Promise<boolean> {
  const [{ cloudTerminate }, { captureJson }] = await Promise.all([import('./session-stop-v1.js'), import('./session-launch-v1.js')])
  const answer = captureJson(res)
  await cloudTerminate(answer.res, sid, true, await stopAskerOf(req))
  if (answer.status() === 200) return true
  log.web.warn('task not deleted: a session of it did not stop', { sessionId: sid, status: answer.status(), answer: answer.body() })
  return false
}
