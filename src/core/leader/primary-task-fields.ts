/**
 * What a write on the cloud companion may set on a task that the primary never takes from it. The
 * companion's writes reach the primary field by field (task-queue.ts companionFieldWrites, the fields
 * a host may queue), and these have no merge rule: set here and answered as saved, each was lost when
 * the primary came back (2026-12-27).
 *
 *   an update   refused whole, with nothing written (updateRefusalHere; the gateway's own list for a
 *               session's op is backup-gateway.ts TASK_FIELDS_FOR_PRIMARY)
 *   a create    sent as the whole row through the task queue, never as a journal record, which names
 *               only the fields a host may queue (rowNeedsWholeCreate): a task made "local only" lost
 *               that mark, so the primary could send it to the outside service its project syncs to
 */
import { isFollower } from '../server-role.js'
import type { Task } from '../types.js'
import { isCreatedByKey } from '../task-create-key.js'

/** Each field an update may name, and the words a person reads for it. */
export const PRIMARY_ONLY_UPDATE_FIELDS = {
  director: 'Directors', pure_leader: 'Pure leader', threads_on: 'Threads', threads_only: 'Threads',
  pr_auto_complete: 'Pull request settings', pr_wake: 'Pull request settings', walnut_agent: 'Walnut agent',
  forget_links: 'Artifacts',
  cwd: 'Folders', cwd_place: 'Folders', cwd_missing: 'Folders',
} as const

/** On a follower: the sentence that refuses an update naming any of them, else null. */
export function updateRefusalHere(body: unknown): string | null {
  if (!isFollower() || !body || typeof body !== 'object') return null
  const words = Object.entries(PRIMARY_ONLY_UPDATE_FIELDS).filter(([f]) => (body as Record<string, unknown>)[f] !== undefined).map(([, w]) => w)
  return words.length ? `${[...new Set(words)].join(', ')} can only be changed while your Mac answers; nothing was saved` : null
}

/** Row fields a create may set that a journal's `task-create` record does not carry. */
export const WHOLE_ROW_CREATE_FIELDS = ['sync_hold', 'director', 'pure_leader', 'role', 'plugin_only', 'walnut_agent', 'agent_id', 'org_role', 'router_area_id'] as const satisfies ReadonlyArray<keyof Task>

/** A keyed create's mark too (core/task-create-key.ts): the primary knows by it the task a host made of the same key. */
export function rowNeedsWholeCreate(task: Task): boolean {
  return isCreatedByKey(task.created_by_op) || WHOLE_ROW_CREATE_FIELDS.some((f) => task[f] !== undefined && task[f] !== null)
}
