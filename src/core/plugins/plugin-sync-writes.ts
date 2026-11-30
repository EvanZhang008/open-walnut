/**
 * The task writes of a sync plugin's poll (web/server.ts startPluginSyncPolling): what a pull
 * applies to Walnut's tasks, and what its push direction writes. `syncTaskWrites(pluginId)` returns the
 * functions the poll calls. On every server but a host replica that runs a placed plugin backend (the experiment
 * plugin_backend_on_host, capability plugin-backends) they are the task manager's own, unchanged. On
 * that replica they go to the leader, which runs them as that plugin (SYNC_WRITES below, through
 * backend-leader-writes.ts); this machine's copies change only by replication.
 *
 * The poll itself tells its own listeners about a change (its events, batched per tick). The leader
 * has no tick to batch with, so SYNC_WRITES emit through a small batch: the first changes of a
 * moment go to the windows one by one, a bigger run as one refetch signal, as the poll does.
 */
import { bus, EventNames } from '../event-bus.js'
import type { Task, TaskRawPatch } from '../types.js'
import type { SyncResult } from '../task-manager.js'
import type { PushOutcome } from './placed-push.js'
import { mayWrite, type PluginWriteScope } from './plugin-walnut-writes.js'
import { writesGoToLeader, leaderWrite } from './plugin-write-forward.js'
import { SEND_LIMIT, chunksUnder } from './plugin-write-wire.js'

type TaskManager = typeof import('../task-manager.js')

/** The poll's five task writes, as the task manager has them (a patch is data: no function form), and its push of a task. */
export interface SyncTaskWrites {
  updateTaskRaw(id: string, updates: TaskRawPatch, opts?: { pulledTags?: boolean }): Promise<{ changed: boolean; task?: Task }>
  addTaskFull: TaskManager['addTaskFull']
  deleteTask(id: string): Promise<{ task?: Task }>
  updateTasksBulk: TaskManager['updateTasksBulk']
  approveOutsideText(taskId: string, fields: Record<string, string>, target?: string): Promise<void>
  /** The poll's retry of a push (autoPushIfConfigured): on a placed backend, pushed here and recorded on the leader. */
  autoPush(task: Task): Promise<SyncResult>
  /** The remote copy of a deleted task is gone: its ledger row says so (task-remote-links.ts). */
  confirmRemoteDelete(remoteId: string): Promise<void>
}

/** The scope of a pull: it is always a plugin that syncs. */
const syncScope = (pluginId: string): PluginWriteScope => ({ pluginId, keepsTasks: false, syncs: async () => true })

export async function syncTaskWrites(pluginId: string): Promise<SyncTaskWrites> {
  if (!writesGoToLeader()) {
    const tm = await import('../task-manager.js')
    const { approveOutsideText } = await import('../private-tasks/push-check.js')
    return {
      updateTaskRaw: (id, updates, opts) => tm.updateTaskRaw(id, updates, opts),
      addTaskFull: tm.addTaskFull,
      deleteTask: tm.deleteTask,
      updateTasksBulk: tm.updateTasksBulk,
      approveOutsideText: (id, fields, target) => approveOutsideText(id, fields, target),
      autoPush: tm.autoPushIfConfigured,
      confirmRemoteDelete: async (remoteId) => (await import('../task-remote-links.js')).confirmRemoteDelete(pluginId, remoteId),
    }
  }
  const { placedAutoPush } = await import('./placed-push.js')
  const scope = syncScope(pluginId)
  // A write to the leader over the plugin's door (leaderWrite), not a daemon command.
  const onLeader = <T>(call: string, ...args: unknown[]) => leaderWrite(scope, call, args) as Promise<T>
  return {
    updateTaskRaw(id, updates, opts) {
      // A patch that is a function of the current row cannot cross to the leader: the poll never uses one.
      if (typeof updates === 'function') return Promise.reject(new TypeError('sync.updateTaskRaw needs the leader: a function patch cannot be sent to it'))
      return onLeader('sync.updateTaskRaw', id, updates, opts?.pulledTags ? { pulledTags: true } : {})
    },
    addTaskFull: (taskData) => onLeader('sync.addTaskFull', taskData),
    deleteTask: (id) => onLeader('sync.deleteTask', id),
    // A big pull goes in requests under the door's limit, in order (plugin-write-wire.ts).
    async updateTasksBulk(updates, opts) {
      const changed: Task[] = []
      for (const run of chunksUnder(updates, SEND_LIMIT - 4096)) {
        changed.push(...(await onLeader<{ changed: Task[] }>('sync.updateTasksBulk', run, opts?.pulledTags ? { pulledTags: true } : {})).changed)
      }
      return { changed }
    },
    // The leader takes the plugin from the caller (the door's check), never from the arguments.
    approveOutsideText: (id, fields) => onLeader('sync.approveOutsideText', id, fields),
    autoPush: (task) => placedAutoPush(task, (id, outcome) => onLeader('sync.recordPush', id, outcome)),
    confirmRemoteDelete: (remoteId) => onLeader('sync.confirmRemoteDelete', remoteId),
  }
}

// ── The leader's side ─────────────────────────────────────────────────────

/** More than this many changes in one moment reach the windows as one refetch signal. */
const MAX_INDIVIDUAL = 25
const FLUSH_MS = 1000

interface Batch { events: Array<{ name: string; data: unknown }>; timer: ReturnType<typeof setTimeout> | null }
const batches = new Map<string, Batch>()

function flush(pluginId: string): void {
  const batch = batches.get(pluginId)
  if (!batch) return
  batches.delete(pluginId)
  if (batch.timer) clearTimeout(batch.timer)
  try {
    if (batch.events.length <= MAX_INDIVIDUAL) {
      // The originals went to the global subscribers when they happened (reemit: they skip these).
      for (const ev of batch.events) bus.emit(ev.name as 'task:updated', ev.data as never, ['web-ui'], { source: `${pluginId}-sync-batch`, reemit: true })
    } else {
      bus.emit(EventNames.TASK_UPDATED, { task: null } as never, ['web-ui'], { source: `${pluginId}-sync-batch` })
    }
  } catch { /* a listener's failure is its own */ }
}

function announce(pluginId: string, name: string, data: unknown): void {
  bus.emit(name as 'task:updated', data as never, [], { source: `${pluginId}-sync` })
  let batch = batches.get(pluginId)
  if (!batch) batches.set(pluginId, batch = { events: [], timer: setTimeout(() => flush(pluginId), FLUSH_MS) })
  batch.events.push({ name, data })
  batch.timer?.unref?.()
}

/** Tests: send what is waiting and forget the rest. */
export function _flushSyncEventsForTesting(): void {
  for (const id of [...batches.keys()]) flush(id)
}

/** Which of `ids` name a task kept local (private-tasks/visibility.ts): not the plugin's to change. */
async function keptLocalIds(ids: readonly string[]): Promise<Set<string>> {
  const { providerTaskFilter } = await import('../private-tasks/visibility.js')
  const { getTask } = await import('../task-manager.js')
  const visible = await providerTaskFilter()
  const kept = new Set<string>()
  for (const id of ids) {
    const current = await getTask(id).catch(() => null)
    if (current && !visible(current)) kept.add(id)
  }
  return kept
}

async function keptLocal(id: string): Promise<boolean> {
  return (await keptLocalIds([id])).has(id)
}

/** What the leader runs for a poll write a placed plugin backend sends: the task manager's call, the kept-local screen, and the events. */
export const SYNC_WRITES = {
  async 'sync.updateTaskRaw'(scope: PluginWriteScope, id: string, updates: TaskRawPatch, opts: { pulledTags?: boolean } = {}) {
    mayWrite('sync.updateTaskRaw')
    if (!updates || typeof updates !== 'object') throw new TypeError('sync.updateTaskRaw takes a patch object')
    // A task kept local in a project that syncs is not the plugin's to change (private-tasks/visibility.ts).
    if (await keptLocal(id)) return { changed: false }
    const { updateTaskRaw } = await import('../task-manager.js')
    const res = await updateTaskRaw(id, updates, { pulledTags: opts.pulledTags === true })
    if (res.changed && res.task) announce(scope.pluginId, EventNames.TASK_UPDATED, { task: res.task })
    return res
  },
  async 'sync.addTaskFull'(scope: PluginWriteScope, taskData: Parameters<TaskManager['addTaskFull']>[0]) {
    mayWrite('sync.addTaskFull')
    const { addTaskFull } = await import('../task-manager.js')
    const task = await addTaskFull(taskData)
    announce(scope.pluginId, EventNames.TASK_CREATED, { task })
    return task
  },
  async 'sync.deleteTask'(scope: PluginWriteScope, id: string) {
    mayWrite('sync.deleteTask')
    if (await keptLocal(id)) return {}
    const { deleteTask } = await import('../task-manager.js')
    const { task } = await deleteTask(id)
    announce(scope.pluginId, EventNames.TASK_DELETED, { id: task?.id ?? id, task })
    return { task }
  },
  async 'sync.updateTasksBulk'(scope: PluginWriteScope, updates: Parameters<TaskManager['updateTasksBulk']>[0], opts: { pulledTags?: boolean } = {}) {
    mayWrite('sync.updateTasksBulk')
    if (!Array.isArray(updates)) throw new TypeError('sync.updateTasksBulk takes a list of updates')
    // A task kept local is not the plugin's to change, in a bulk as in one (sync.updateTaskRaw).
    const kept = await keptLocalIds(updates.map((u) => String(u?.id)))
    const mine = updates.filter((u) => !kept.has(String(u?.id)))
    const { updateTasksBulk } = await import('../task-manager.js')
    const res = await updateTasksBulk(mine, { pulledTags: opts.pulledTags === true })
    for (const task of res.changed) announce(scope.pluginId, EventNames.TASK_UPDATED, { task })
    return res
  },
  /** What a push from the plugin's machine did (placed-push.ts): merged into this leader's row, as a push here records it. */
  async 'sync.recordPush'(scope: PluginWriteScope, id: string, outcome: PushOutcome) {
    mayWrite('sync.recordPush')
    if (!outcome || typeof outcome !== 'object') throw new TypeError('sync.recordPush takes what the push did')
    if (await keptLocal(id)) return { changed: false }
    const tm = await import('../task-manager.js')
    const current = await tm.getTask(id).catch(() => null)
    if (!current) return { changed: false }
    // Only the plugin's own task: another service's row is never written by this plugin's push.
    if (current.source !== scope.pluginId) throw new Error(`sync.recordPush: task ${id} is not synced by ${scope.pluginId}`)
    const res = outcome.ok
      ? await tm.updateTaskRaw(id, (cur) => {
        const patch: Record<string, unknown> = { ext: { ...cur.ext, ...(outcome.ext ?? {}) } }
        if (typeof outcome.serverTimestamp === 'string') patch._syncedAt = outcome.serverTimestamp
        if (cur.sync_error) patch.sync_error = null
        if (!cur.external_url && typeof outcome.externalUrl === 'string') patch.external_url = outcome.externalUrl
        return patch as TaskRawPatch
      })
      : await tm.updateTaskRaw(id, { sync_error: String(outcome.error).slice(0, 4000) })
    if (outcome.ok && Array.isArray(outcome.remote?.ids)) {
      const { recordRemoteLink } = await import('../task-remote-links.js')
      for (const remoteId of outcome.remote.ids) {
        if (typeof remoteId === 'string' && remoteId) recordRemoteLink({ source: scope.pluginId, remoteId, taskId: id, remoteList: outcome.remote.remoteList ?? null, state: 'owned' })
      }
    }
    if (res.changed && res.task) announce(scope.pluginId, EventNames.TASK_UPDATED, { task: res.task })
    return { changed: res.changed }
  },
  async 'sync.confirmRemoteDelete'(scope: PluginWriteScope, remoteId: string) {
    mayWrite('sync.confirmRemoteDelete')
    if (typeof remoteId !== 'string' || !remoteId) throw new TypeError('sync.confirmRemoteDelete takes a remote id')
    const { confirmRemoteDelete } = await import('../task-remote-links.js')
    confirmRemoteDelete(scope.pluginId, remoteId)
  },
  async 'sync.approveOutsideText'(scope: PluginWriteScope, taskId: string, fields: Record<string, string>) {
    mayWrite('sync.approveOutsideText')
    // The approval is the calling plugin's own: a target the replica names is never taken.
    const { approveOutsideText } = await import('../private-tasks/push-check.js')
    await approveOutsideText(taskId, fields, scope.pluginId)
  },
} satisfies Record<string, (scope: PluginWriteScope, ...args: never[]) => Promise<unknown>>

export type SyncWriteName = keyof typeof SYNC_WRITES
