/**
 * The user status of a task whose phase was set on this companion, or whose session it started, while the
 * primary is away.
 *
 * The primary alone derives and stores a task's `user_status`; the companion's copy of it is as of the
 * primary's last push. A phase set here since is newer than that status: a task marked as needing the
 * person went on reading "Not started yet" on the phone, and a task made and run here had no status line
 * at all. So for those the line is derived here by the primary's own pure function (user-status.ts
 * deriveUserStatus), from what this companion holds: the phase, whether a session of it ran, and what that
 * session does now. Laid over the copy where it is read (task-projection.ts, web/routes/tasks.ts), as a
 * stopped turn is (stopped-turns.ts); nothing is stored, and the primary's next push stands in its place.
 */
import type { SessionRecord, Task } from '../types.js'
import type { UserStatus } from '../user-status.js'

export type StatusTask = Pick<Task, 'id' | 'phase' | 'status'> & Partial<Pick<Task, 'user_status' | 'parent_task_id' | 'session_id' | 'exec_session_id' | 'session_ids'>>

export interface StatusFactsHere {
  /** Whether the task's phase was written on this companion and the primary's copy has not answered it yet. */
  phaseSetHere(taskId: string): boolean
  /** The newest session of the task this companion started on its own machine. */
  startedHere(taskId: string): Pick<SessionRecord, 'process_status'> | undefined
  /** The pure deriver (user-status.ts deriveUserStatus), given so a server that is no companion loads none of it. */
  derive: typeof import('../user-status.js').deriveUserStatus
}

/** The status to show of `task` now: the copy's, unless what is known here is newer. */
export function statusShownHere(task: StatusTask, facts: StatusFactsHere): UserStatus | undefined {
  const copy = task.user_status
  if (task.status === 'done' || task.phase === 'COMPLETE') return copy
  const started = facts.startedHere(task.id)
  if (!started && !facts.phaseSetHere(task.id)) return copy
  // What it asks of the person stands until it is answered, whatever phase it was given here.
  if (copy?.state === 'needs') return copy
  // Its copy says more than the phase does (its own work, a wait with words): only a line of the phase before is old.
  if (copy && copy.kind !== 'not-started' && !(copy.state === 'working' && task.phase === 'NEED_ACTION')) return copy
  const sid = task.session_id ?? task.exec_session_id ?? task.session_ids?.at(-1)
  const derived = facts.derive({
    phase: task.phase, status: task.status, hasSession: !!started || !!sid,
    processStatus: started?.process_status, hasLeader: !!task.parent_task_id,
  })
  return { ...derived, ...(copy?.threads ? { threads: copy.threads } : {}) }
}

/** The facts of this companion now; null on every other server, and while nothing of the kind is held. */
export async function statusFactsHere(): Promise<StatusFactsHere | null> {
  if (!(await import('../server-role.js')).isFollower()) return null
  const [{ writtenHereAt }, { ownStarted }, { deriveUserStatus }] = await Promise.all([
    import('../companion-bases.js'), import('./own-started.js'), import('../user-status.js'),
  ])
  const newest = new Map<string, SessionRecord>()
  for (const r of await ownStarted().rows(() => false)) {
    const had = r.taskId ? newest.get(r.taskId) : undefined
    if (r.taskId && (!had || r.startedAt > had.startedAt)) newest.set(r.taskId, r)
  }
  return {
    phaseSetHere: (id) => (writtenHereAt(id).phase ?? 0) > 0,
    startedHere: (id) => newest.get(id),
    derive: deriveUserStatus,
  }
}
