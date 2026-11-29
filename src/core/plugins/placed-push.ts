/**
 * The push direction of a sync plugin placed on another machine (the experiment
 * plugin_backend_on_host): the sync poll's retry of a task whose push failed (web/server.ts, Step 1.5)
 * on the host replica that runs the plugin. The push itself runs here, where the plugin runs (its
 * outward call is counted once by the leader's write permission, through the plugin's own
 * withOutwardSend); what the push writes to Walnut (the remote id in `ext`, the server time, the sync
 * error, the remote-id ledger) goes to the leader as one write (SYNC_WRITES `sync.recordPush`), never
 * into this machine's copy, which the leader's replication would overwrite: a create whose remote id
 * is lost here is a second create at the next tick.
 *
 * The same steps as task-manager.ts autoPushIfConfigured for a plugin loaded on the leader (create
 * when the task has no remote id, the list move first, then the full push); the leader merges what is
 * sent against its own row.
 */
import { log } from '../../logging/index.js'
import { runAsPlugin } from './outward-send.js'
import type { Task } from '../types.js'
import type { SyncResult } from '../task-manager.js'

/** What a push did, as the leader records it (plugin-sync-writes.ts `sync.recordPush`). */
export type PushOutcome =
  | { ok: true; ext?: Record<string, unknown>; serverTimestamp?: string; externalUrl?: string; remote?: { ids: string[]; remoteList: string | null } }
  | { ok: false; error: string }

/**
 * What a push did that the leader has not recorded yet (its answer lost): recorded before the task is
 * pushed again, so a create's remote id is never lost to a second create. The record keeps its op id
 * across these tries (plugin-write-forward.ts), so the leader writes it once.
 */
const unrecorded = new Map<string, PushOutcome>()

/** Tests: forget what was owed. */
export function _forgetUnrecordedPushesForTesting(): void {
  unrecorded.clear()
}

export async function placedAutoPush(task: Task, record: (id: string, outcome: PushOutcome) => Promise<unknown>): Promise<SyncResult> {
  if (task.source === 'local') return { success: true }
  const owed = unrecorded.get(task.id)
  if (owed) {
    await record(task.id, owed)
    unrecorded.delete(task.id)
    return owed.ok ? { success: true } : { success: false, error: owed.error }
  }
  const keep = async (outcome: PushOutcome): Promise<void> => {
    unrecorded.set(task.id, outcome)
    await record(task.id, outcome)
    unrecorded.delete(task.id)
  }
  const [{ registry }, tm, { isPrivateTaskBlocked }, { isPermitRefusal }] = await Promise.all([
    import('../integration-registry.js'), import('../task-manager.js'),
    import('../private-tasks/sync-guard.js'), import('../leader/switch/doors.js'),
  ])
  const plugin = registry.get(task.source)
  // Not running here (a reload): the next tick pushes it; nothing is stamped on the leader's row.
  if (!plugin) return { success: false, deferred: true }
  const work: Task = { ...task, ext: task.ext ? structuredClone(task.ext) : task.ext }
  const extBefore = JSON.stringify(work.ext ?? null)
  const done = (ext: Record<string, unknown> | undefined, serverTimestamp?: string): PushOutcome => {
    const merged = { ...(work.ext ?? {}), ...(ext ?? {}) }
    const url = plugin.display?.getExternalUrl?.({ ...work, ext: merged })
    return { ok: true, ext: merged, ...(serverTimestamp !== undefined ? { serverTimestamp } : {}), ...(url ? { externalUrl: url } : {}), remote: tm.remoteIdsFromExt(work.source, merged) }
  }
  // Each step's outcome is recorded with `keep` (outside the try: a record that fails is no failed push).
  let outcome: PushOutcome
  try {
    if (!work.ext || Object.keys(work.ext).length === 0) {
      outcome = done((await plugin.sync.createTask(work)) ?? undefined)
    } else {
      // The list lookup is the plugin's own work (its token renewal, a list it makes), so it runs as the
      // plugin: outside its scope a renewal's POST was refused here and the move went unseen (review round 3).
      if (await runAsPlugin(work.source, () => tm.detectListMigration(work))) {
        // One push moves it between lists (a delete and a create inside the plugin): its new id first.
        await plugin.sync.updateTitle(work, work.title)
        if (JSON.stringify(work.ext ?? null) !== extBefore) {
          const moved = done(undefined)
          try { await keep(moved) } catch (err) { log.task.warn('placed plugin push: the move is owed to the leader', { taskId: work.id, error: String(err) }); throw Object.assign(new Error('recorded later'), { owed: true }) }
        }
      }
      const pushed = await plugin.sync.pushTask(work)
      outcome = done(pushed.ext, pushed.serverTimestamp)
    }
  } catch (err) {
    if ((err as { owed?: boolean }).owed) return { success: false, deferred: true }
    if (isPrivateTaskBlocked(err)) return { success: true }
    // Not counted by the leader (it is away, or the permission is not held): nothing was sent; the next tick tries.
    if (isPermitRefusal(err)) return { success: false, deferred: true }
    const message = err instanceof Error ? err.message : String(err)
    log.task.warn('placed plugin push failed', { pluginId: work.source, taskId: work.id, error: message })
    outcome = { ok: false, error: message }
  }
  await keep(outcome)
  return outcome.ok ? { success: true } : { success: false, error: outcome.error }
}
