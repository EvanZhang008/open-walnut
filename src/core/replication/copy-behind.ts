/**
 * Which tasks the companion's copy of this Mac is behind on: what this Mac's heartbeat says, so the companion,
 * once this Mac is away, starts a task of this Mac's own only from a copy that is no older than this Mac's
 * last word (core/leader/primary-task.ts).
 *
 * Compared, never fed: each row of the two stores that say whether a task is free to start (the tasks, and
 * their sessions) against what the companion took of it in the last round it confirmed (kind-delta.ts
 * takenBy). So a write counts whoever made it and whether or not it raised an event: a start raised none, and
 * the companion could start the task a second time (2026-12-31). A start under way that has written nothing
 * yet counts too (sessions/starting-now.ts). Nothing taken yet since a boot, and more than MAX_NAMED, are
 * both `many`, which starts none of them away.
 */
import { matchIdRef } from '../../lib/id-ref.js'
import { startingNow } from '../sessions/starting-now.js'
import { HASH_SLICE } from './kind.js'
import { takenOf } from './kind-delta.js'

/** Past this many the frame names none: a store under a bulk change is behind as a whole. */
const MAX_NAMED = 200
const COMPANION = 'companion'

export type TasksBehind = string[] | 'many'

/** The rows of `kind` as they are now that the companion did not take so; null: what it took is not known. */
async function changedRows<Row extends object>(kind: { kind: string; key(r: Row): string; hash(r: Row): string }, rows: readonly Row[], sentAs: (r: Row) => Row = (r) => r): Promise<{ rows: Row[]; gone: string[] } | null> {
  const taken = takenOf(COMPANION, kind.kind)
  if (!taken) return null
  const out: Row[] = []
  let found = 0
  // The hash of an unchanged row is kept with its object; after a reload of a store every row is hashed again.
  for (let i = 0; i < rows.length; i++) {
    const h = taken.get(kind.key(rows[i]))
    if (h !== undefined) found++
    if (h !== kind.hash(rows[i]) && h !== kind.hash(sentAs(rows[i]))) out.push(rows[i])
    if (i % HASH_SLICE === HASH_SLICE - 1) await new Promise((r) => setImmediate(r))
  }
  if (found === taken.size) return { rows: out, gone: [] }
  const here = new Set(rows.map((r) => kind.key(r)))
  return { rows: out, gone: [...taken.keys()].filter((k) => !here.has(k)) }
}

export async function tasksBehind(): Promise<TasksBehind> {
  const [{ taskStoreForReplica }, { lastReplicaRow }, { TASKS_KIND }, { SESSIONS_KIND }] = await Promise.all([
    import('../task-manager.js'), import('../artifacts/node-memory.js'), import('./task-replica.js'), import('./kinds/sessions.js'),
  ])
  const tasks = [...(await taskStoreForReplica()).tasks]
  // A task goes with its MEMORY.md on its row: that file alone changed is no change of the task.
  const changed = await changedRows(TASKS_KIND, tasks, lastReplicaRow)
  const sessions = await changedRows(SESSIONS_KIND, await SESSIONS_KIND.rows())
  if (!changed || !sessions) return 'many'
  const out = new Set([...changed.rows.map((t) => t.id), ...changed.gone])
  for (const s of sessions.rows) for (const id of [s.taskId, s.legacyTaskId]) if (id) out.add(id)
  for (const ref of startingNow()) for (const t of matchIdRef(tasks, ref)) out.add(t.id)
  // A start given to a machine this Mac has not read yet: the companion gives none of it again (offline-merge/given-starts.ts).
  for (const id of await (await import('../offline-merge/given-starts.js')).tasksGivenAway()) out.add(id)
  return out.size > MAX_NAMED ? 'many' : [...out]
}
