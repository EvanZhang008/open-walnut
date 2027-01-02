/**
 * Which sessions of a task may still run, as the cloud companion knows it, for the one check a delete asks
 * (task-manager.ts deleteTask): a task is not deleted from under its session, wherever the delete is asked.
 *
 * The companion keeps no session records of its own. A session started on its machine while the primary is away is in
 * the list of that machine's process manager (own-started.ts), the primary's are in its copy. Read from the session
 * store alone, both look like no session at all, which counts as stopped (2027-01-01: a delete away was answered 204
 * and the session went on, in no task).
 */
import { NeedsLeaderError } from '../replication/needs-leader.js'
import type { SessionRecord } from '../types.js'

/**
 * A session that ended, or was put away, holds no delete back. The one rule, for the store's rows and for these.
 * One whose start was never answered reads as an error and may run: it holds the delete until its host says, or a stop (`force`) ends it.
 */
export const endedForDelete = (r: Pick<SessionRecord, 'archived' | 'process_status' | 'status_reason'>): boolean =>
  r.archived === true || r.process_status === 'stopped' || (r.process_status === 'error' && r.status_reason !== 'spawn_outcome_unknown')

/** `ended`: the copy says it runs, and its machine says its process is gone (stopped with the primary away). */
export interface SessionsHere { running: string[]; ended: string[] }

/**
 * The task's sessions that may run. Throws while the primary is away and a start of the task may be under way, or its
 * machine has not said yet (a companion that restarted a moment ago): a delete then could leave a session with no task.
 */
export async function sessionsForDelete(taskId: string): Promise<SessionsHere> {
  const [{ companionTaskSessionRows }, { taskStarted }, { macCannotTake }] = await Promise.all([
    import('../companion-sessions.js'), import('./own-started.js'), import('./mac-heard.js')])
  // With the primary there its copy is the word, and it asks its own check again when it is handed the delete.
  const away = await macCannotTake()
  const at = away ? await taskStarted(taskId) : null
  const out: SessionsHere = { running: [], ended: [] }
  for (const r of (await companionTaskSessionRows(taskId)).filter((row) => !endedForDelete(row))) {
    (away && await goneThere(r) ? out.ended : out.running).push(r.claudeSessionId)
  }
  if (!out.running.length && (at?.state === 'may_have_started' || at?.state === 'not_known')) {
    throw new NeedsLeaderError('start_not_known', 'It cannot be said right now whether a session of this task runs on the cloud companion\'s machine. Nothing was deleted. Try again in a moment.')
  }
  return out
}

/** Its machine is linked here and says that the process it had is gone. Anything else is no proof. */
async function goneThere(row: SessionRecord): Promise<boolean> {
  const host = (await import('../sessions/session-row-owner.js')).cliHostOf(row)
  const { bridgeForHost, bridgeRequest } = await import('../../web/ws/bridge-registry.js')
  // `__local__` is the primary's own machine here, which is away.
  if (host === '__local__' || !bridgeForHost(host).connected) return false
  const r = await bridgeRequest(host, 'status', { sid: row.claudeSessionId }, 3_000).catch(() => null)
  return r?.ok !== false && r?.exists === true && r.alive === false
}

/** On the primary: of the sessions a delete made on the companion at `at` names as ended, those nothing here says ran since. */
export async function stillEnded(ids: readonly string[], at: string): Promise<string[]> {
  if (!ids.length) return []
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const out: string[] = []
  for (const id of ids) {
    const r = await getSessionByClaudeId(id)
    if (!r || endedForDelete(r) || !(Date.parse(r.last_status_change ?? '') > Date.parse(at))) out.push(id)
  }
  return out
}

/**
 * On the primary: a delete made on the companion met a session that runs here. The task stays and says so, in its note,
 * where the phone reads it once the row is back there.
 */
export async function sayDeleteNotDone(taskId: string, askedAt: string): Promise<void> {
  const when = /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(askedAt) ? ` at ${askedAt.slice(11, 16)} UTC on ${askedAt.slice(0, 10)}` : ''
  const line = `A delete of this task, asked for${when} while this computer could not be reached, was not done: a session of it is running. Stop the session, then delete the task again.`
  const [{ updateTaskRaw }, { appendToSections }] = await Promise.all([import('../task-manager.js'), import('../note-sections.js')])
  await updateTaskRaw(taskId, (cur) => cur.note?.includes(line) ? null : { note: appendToSections(cur.note, line) }, { source: 'delete-not-done', emitEvent: true })
}
