/**
 * Whether the cloud companion may start a task the primary made itself on its own machine while it leads
 * (start-here.ts, replica/start-core.ts `primaryTask`): the first start of a task with no session and
 * nothing queued, and only where the two can never disagree about it later:
 *   - the primary said that it takes such a session over, and starts none of its own before it read that
 *     machine's journal (`task-start-primary`: offline-merge/apply-v2.ts, companion-start-wait.ts);
 *   - the copy of the task here is whole, and no older than the primary's last word: its heartbeat names the
 *     tasks it changed since the copy (replication/copy-behind.ts).
 * Anything else needs the primary, and says why. That it is private, and that it has a session, were asked
 * before (start-here.ts, the core).
 */
import { needsLeaderAnswer, type PortAnswer, type TaskRow } from '../../replica/write-port.js'

/** The word the primary drains by when it takes a session of its own task from the companion's machine. */
export const START_PRIMARY_KIND = 'task-start-primary'
/** The word of a primary that makes a start the companion still owes (start-kept.ts journalOwedStart, offline-merge/asked-starts.ts `owed`). */
export const START_OWED_WORD = 'start-owed'

export async function primaryTaskRefusal(task: TaskRow): Promise<PortAnswer | null> {
  const no = (why: string, message: string): PortAnswer => needsLeaderAnswer(why, message)
  const { macDrains } = await import('../companion-journal.js')
  if (!macDrains(START_PRIMARY_KIND)) return no('mac_too_old', 'This task was made on your Mac, which runs an older Walnut that cannot take over a session started while it is away; its first start needs your Mac.')
  if (task.phase === 'COMPLETE' || task.status === 'done') return no('task_done', 'This task is done; opening it again needs your Mac.')
  if (hasSession(task)) return no('task_has_session', 'This task has a session already; going on with it needs your Mac.')
  if (task.start_queue) return no('start_queued', 'A start of this task already waits on your Mac.')
  if ((task.last_start as { state?: unknown } | undefined)?.state === 'starting') return no('start_queued', 'Your Mac was starting this task when it went away.')
  if (task.org_role === 'main' || task.org_role === 'lead') return no('lead_needs_mac', 'Main and the leads of your org run in a folder your Mac keeps; starting one needs your Mac.')
  if (task.workspace || task.pod) return no('workspace_needs_mac', 'This task runs in a workspace of its own, which your Mac prepares; starting it needs your Mac.')
  const { getBackupLeader } = await import('./backup-leader.js')
  const behind = (await getBackupLeader())?.tasksBehind() ?? null
  if (behind === null || behind === 'many' || behind.includes(task.id) || !(await wholeHere(task.id))) {
    return no('copy_behind', 'The cloud companion cannot be sure it has the newest version of this task. Its first start needs your Mac.')
  }
  return null
}

const hasSession = (t: TaskRow): boolean => !!(t.session_id || t.exec_session_id || t.plan_session_id || (Array.isArray(t.session_ids) && t.session_ids.length))

/** The row here is the primary's as its copy sent it, or that one with what was written here since. */
async function wholeHere(taskId: string): Promise<boolean> {
  const [{ taskReplicaHoldsRow }, { hasWholeBase }] = await Promise.all([import('../replication/task-replica-store.js'), import('../companion-bases.js')])
  return await taskReplicaHoldsRow(taskId) || hasWholeBase(taskId)
}
