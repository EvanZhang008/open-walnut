/**
 * What a plugin writes to Walnut, once: the implementation of every `walnut.*` call that changes the
 * person's data. The plugin API (server-api.ts) calls it on the server the plugin runs on; for a plugin
 * whose backend runs on another machine (the experiment plugin_backend_on_host) that machine sends the
 * same call to the leader (plugin-write-forward.ts), and the leader runs it here as that plugin
 * (backend-leader-writes.ts). One body, one provenance (`plugin/<id>` as source, the plugin's own
 * tasks and kept-local checks), whichever server holds the data.
 *
 * A call is named (`tasks.create`) and takes JSON arguments, so it can cross a link as it is. The
 * `scope` says who writes: the plugin id, whether its manifest keeps its tasks to its own view, and
 * (lazily) whether it syncs tasks, which a plugin that syncs may not change when kept local.
 */
import { bus, EventNames } from '../event-bus.js'
import { INBOX_PROJECT, isInboxProject } from '../inbox-project.js'
import { patchPluginConfig } from '../config-manager.js'
import { emitConfigChanged } from '../config-broadcast.js'
import { isFollower } from '../server-role.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { PLUGIN_RUN_TAG, type TaskPhase, type TaskPriority } from '../types.js'
import { createPluginNotes } from './notes-service.js'
import {
  FILE_INTO_FOLDER_CHUNK, filingFields, filingItem, pluginTaskView, publicFolder, publicPinGroup,
  type FilingItemInput,
} from './plugin-task-shapes.js'

export interface PluginWriteScope {
  pluginId: string
  /** The manifest says `taskVisibility: "plugin"`: the tasks it creates stay in its own view. */
  keepsTasks: boolean
  /** Whether the plugin syncs tasks (a sync plugin never changes a task kept local). */
  syncs(): Promise<boolean>
}

/** A plugin's write of leader data, from its own timer too: none once a leader switch's stop began. */
export function mayWrite(call: string): void {
  if (homeWritesStopped()) throw new Error(`${call}: this server is stopping for a leader switch; the next leader takes this write`)
}

/** Folder writes are primary-only: a replica's own store is replaced by the next projection import. */
function primaryOnly(call: string): void {
  if (isFollower()) throw new Error(`${call} is not available on a replica; the primary Walnut owns the board.`)
}

/** A sync plugin never changes a task kept local (it may still hold its id from before). */
async function providerMayWrite(scope: PluginWriteScope, id: string, op: string): Promise<void> {
  if (!(await scope.syncs())) return
  const { providerTaskFilter } = await import('../private-tasks/visibility.js')
  const { getTask } = await import('../task-manager.js')
  const task = await getTask(id).catch(() => null)
  if (task && !(await providerTaskFilter())(task)) {
    throw new Error(`${op}: task ${id} is kept local; a sync plugin cannot change it`)
  }
}

/** For a sync plugin: the filing items that name a task kept local, refused as `rejected`. */
async function withoutKept(scope: PluginWriteScope, items: FilingItemInput[]): Promise<{ items: FilingItemInput[]; refused: Array<{ id: string; reason: 'rejected' }> }> {
  if (!(await scope.syncs())) return { items, refused: [] }
  const { providerTaskFilter } = await import('../private-tasks/visibility.js')
  const { getTask } = await import('../task-manager.js')
  const visible = await providerTaskFilter()
  const keep: FilingItemInput[] = []
  const refused: Array<{ id: string; reason: 'rejected' }> = []
  for (const item of items) {
    const task = item?.id ? await getTask(item.id).catch(() => null) : null
    if (task && !visible(task)) refused.push({ id: item.id, reason: 'rejected' })
    else keep.push(item)
  }
  return { items: keep, refused }
}

function normalizeCustomEventName(pluginId: string, name: string): string {
  if (!/^[a-z0-9][a-z0-9._:/-]{0,127}$/i.test(name)) {
    throw new Error(`Invalid Plugin event name: ${JSON.stringify(name)}`)
  }
  return `plugin:${pluginId}:${name}`
}

/** `events.emit`: synchronous, so a bad name throws to the caller and a listener hears it at once. */
export function emitPluginEvent(pluginId: string, name: string, data: unknown): void {
  bus.emit(normalizeCustomEventName(pluginId, name), data, ['web-ui'], { source: `plugin/${pluginId}` })
}

export interface TaskCreateInput {
  title: string; description?: string; priority?: TaskPriority; phase?: TaskPhase; project?: string
  parentTaskId?: string; dependsOn?: string[]; tags?: string[]; dueDate?: string; startDate?: string; endDate?: string; idempotency_key?: string
}

type FilingResult = { filed: string[]; skipped: Array<{ id: string; reason: 'missing' | 'synced' | 'rejected' | 'changed' }> }

/** Every plugin write, by its call name. Arguments and answers are JSON. */
export const PLUGIN_WRITES = {
  async 'tasks.create'(scope: PluginWriteScope, input: TaskCreateInput) {
    mayWrite('tasks.create')
    const { updateTask } = await import('../task-manager.js')
    const { addTaskIdempotently } = await import('../task-create-idempotency.js')
    const { task, reused } = await addTaskIdempotently({
      title: input.title,
      description: input.description,
      priority: input.priority,
      project: input.project,
      parent_task_id: input.parentTaskId,
      depends_on: input.dependsOn,
      tags: input.tags,
      // The plugin's own call: the walnut:plugin-run tag files the task as its program's run
      // (core/sessions/plugin-run.ts), as POST /api/v1/tasks does for its job.
      ...(input.tags?.some((t) => t.trim() === PLUGIN_RUN_TAG) ? { program_run: true } : {}),
      due_date: input.dueDate,
      start_date: input.startDate,
      end_date: input.endDate,
      ...(scope.keepsTasks ? { plugin_only: scope.pluginId } : {}),
    }, input.idempotency_key, input)
    if (reused) return pluginTaskView(scope.pluginId, task)
    const created = input.phase && input.phase !== task.phase
      ? (await updateTask(task.id, { phase: input.phase })).task
      : task
    // `addTask` emits NOTHING, so every create path emits at its own call site. Without this no
    // open browser learned the row existed and the search index never picked it up. Emitted AFTER
    // the optional phase update so the payload is the task as it was persisted.
    bus.emit(EventNames.TASK_CREATED, { task: created }, ['web-ui'], { source: `plugin/${scope.pluginId}` })
    return pluginTaskView(scope.pluginId, created)
  },

  async 'tasks.update'(scope: PluginWriteScope, id: string, patch: Record<string, unknown>) {
    mayWrite('tasks.update')
    await providerMayWrite(scope, id, 'tasks.update')
    const { updateTask, updateDescription, updateNote, getTask } = await import('../task-manager.js')
    if (typeof patch.description === 'string') await updateDescription(id, patch.description)
    if (typeof patch.note === 'string') {
      // A note the plugin was handed masked (private-tasks/sync-exit-mask.ts) is merged with the local one; one that
      // cannot be merged safely leaves the local note whole, and the user is told.
      const { exitEchoGuardOn, mayBeExitEcho, reportExitConflict, restoreExitEcho } = await import('../private-tasks/sync-exit-mask.js')
      const local = mayBeExitEcho(patch.note) && await exitEchoGuardOn() ? (await getTask(id).catch(() => null))?.note : undefined
      const note = restoreExitEcho(patch.note, local)
      if (note === null) reportExitConflict(scope.pluginId, id, 'note')
      else await updateNote(id, note, { keepEntries: true })
    }
    const structural = {
      ...(typeof patch.title === 'string' ? { title: patch.title } : {}),
      ...(typeof patch.priority === 'string' ? { priority: patch.priority as TaskPriority } : {}),
      ...(typeof patch.phase === 'string' ? { phase: patch.phase as TaskPhase } : {}),
      ...(typeof patch.project === 'string' ? { project: patch.project } : {}),
      ...(typeof patch.dueDate === 'string' || patch.dueDate === null ? { due_date: patch.dueDate ?? '' } : {}),
      ...(typeof patch.startDate === 'string' || patch.startDate === null ? { start_date: patch.startDate ?? '' } : {}),
      ...(typeof patch.endDate === 'string' || patch.endDate === null ? { end_date: patch.endDate ?? '' } : {}),
      ...(typeof patch.sprint === 'string' || patch.sprint === null ? { sprint: patch.sprint ?? '' } : {}),
      ...(Array.isArray(patch.tags) ? { set_tags: patch.tags as string[] } : {}),
      ...(Array.isArray(patch.addTags) ? { add_tags: patch.addTags as string[] } : {}),
      ...(Array.isArray(patch.removeTags) ? { remove_tags: patch.removeTags as string[] } : {}),
      ...(Array.isArray(patch.dependsOn) ? { set_depends_on: patch.dependsOn as string[] } : {}),
    }
    const task = Object.keys(structural).length > 0 ? (await updateTask(id, structural)).task : await getTask(id)
    return pluginTaskView(scope.pluginId, task)
  },

  async 'tasks.keepInPlugin'(scope: PluginWriteScope, ids: string[], keep = true) {
    mayWrite('tasks.keepInPlugin')
    if (keep && !scope.keepsTasks) {
      throw new Error(`Plugin "${scope.pluginId}" keeps no tasks of its own: declare "taskVisibility": "plugin" in its manifest first`)
    }
    primaryOnly('tasks.keepInPlugin')
    const { setTasksPluginOnly } = await import('../task-manager.js')
    const list = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && id.length > 0) : []
    const done = await setTasksPluginOnly([...new Set(list)], scope.pluginId, keep)
    // One event per task (this is rare and small): a window drops or regains the row, and
    // the phone's feed sends its delete, from the task itself (a bulk signal carries none).
    for (const task of done.changed) {
      bus.emit(EventNames.TASK_UPDATED, { task }, ['web-ui'], { source: `plugin/${scope.pluginId}` })
    }
    return { changed: done.changed.map((task) => task.id), skipped: done.skipped }
  },

  async 'tasks.appendNote'(scope: PluginWriteScope, id: string, markdown: string) {
    mayWrite('tasks.appendNote')
    await providerMayWrite(scope, id, 'tasks.appendNote')
    const { addNote } = await import('../task-manager.js')
    await addNote(id, markdown)
  },

  async 'tasks.appendLog'(scope: PluginWriteScope, id: string, entry: string) {
    mayWrite('tasks.appendLog')
    await providerMayWrite(scope, id, 'tasks.appendLog')
    const { appendConversationLog } = await import('../task-manager.js')
    await appendConversationLog(id, entry)
  },

  async 'tasks.complete'(scope: PluginWriteScope, id: string) {
    mayWrite('tasks.complete')
    await providerMayWrite(scope, id, 'tasks.complete')
    const { completeTask } = await import('../task-manager.js')
    return pluginTaskView(scope.pluginId, (await completeTask(id, { source: 'plugin' })).task)
  },

  async 'tasks.delete'(scope: PluginWriteScope, id: string) {
    mayWrite('tasks.delete')
    await providerMayWrite(scope, id, 'tasks.delete')
    const { deleteTask } = await import('../task-manager.js')
    await deleteTask(id)
  },

  async 'tasks.createFolder'(scope: PluginWriteScope, input: { label: string; project: string; parentId?: string }) {
    mayWrite('tasks.createFolder')
    primaryOnly('tasks.createFolder')
    if (!(input?.label ?? '').trim()) throw new Error('Folder name cannot be empty.')
    const { createFolder, ensureProject } = await import('../task-manager.js')
    const asked = (input.project ?? '').trim()
    // A folder needs its project on the board: mint the registry row the way a task
    // filed under a new name would (local), and refuse a project the user deleted.
    const project = isInboxProject(asked) ? { name: INBOX_PROJECT, blocked: false } : await ensureProject(asked, 'local', { writer: `plugin/${scope.pluginId}` })
    if (project.blocked) throw new Error(`Project "${asked}" was deleted; a folder cannot bring it back.`)
    const created = await createFolder(input.label, project.name, input.parentId)
    // The web keeps folder labels in a registry of their own and refetches it on this
    // event; without it a folder a plugin made stays invisible until a full reload.
    bus.emit(EventNames.TASK_GROUPS_CHANGED, { group_id: created.group_id, label: created.label }, ['web-ui'], { source: `plugin/${scope.pluginId}` })
    return publicFolder({ ...created, member_ids: [] })
  },

  async 'tasks.fileIntoFolder'(scope: PluginWriteScope, folderId: string, items: FilingItemInput[]) {
    mayWrite('tasks.fileIntoFolder')
    primaryOnly('tasks.fileIntoFolder')
    const result: FilingResult = { filed: [], skipped: [] }
    if (!Array.isArray(items) || items.length === 0) return result
    // A sync plugin never files a task kept local (private-tasks/visibility.ts).
    const screened = await withoutKept(scope, items)
    result.skipped.push(...screened.refused)
    items = screened.items
    const { fileTasksIntoFolder } = await import('../task-manager.js')
    let folder: { group_id: string; label: string } | undefined
    try {
      // One transaction per chunk, yielding in between, so a plugin handing over thousands
      // of tasks never holds the event loop for the whole batch.
      for (let i = 0; i < items.length; i += FILE_INTO_FOLDER_CHUNK) {
        mayWrite('tasks.fileIntoFolder')
        if (i > 0) await new Promise<void>((resolve) => setImmediate(resolve))
        const done = await fileTasksIntoFolder(folderId, items.slice(i, i + FILE_INTO_FOLDER_CHUNK).map(filingItem))
        result.skipped.push(...done.skipped)
        if (done.filed.length === 0) continue
        folder = { group_id: done.group_id, label: done.label }
        result.filed.push(...done.filed.map((task) => task.id))
        // The bulk shape (no `task`, a `taskIds` list): the browser refetches once and the
        // indexers re-read exactly these ids, instead of one frame per task.
        bus.emit(EventNames.TASK_UPDATED, { task: null, taskIds: done.filed.map((task) => task.id), fields: filingFields(items) }, ['web-ui'], { source: `plugin/${scope.pluginId}` })
      }
    } finally {
      if (folder) bus.emit(EventNames.TASK_GROUPS_CHANGED, folder, ['web-ui'], { source: `plugin/${scope.pluginId}` })
    }
    return result
  },

  async 'tasks.fileIntoProject'(scope: PluginWriteScope, project: string, items: FilingItemInput[]) {
    mayWrite('tasks.fileIntoProject')
    primaryOnly('tasks.fileIntoProject')
    if (typeof project !== 'string' || !project.trim()) throw new Error('Project name cannot be empty.')
    const result: FilingResult = { filed: [], skipped: [] }
    if (!Array.isArray(items) || items.length === 0) return result
    const screened = await withoutKept(scope, items)
    result.skipped.push(...screened.refused)
    items = screened.items
    const { fileTasksIntoProject } = await import('../task-manager.js')
    // Same chunking and event shape as fileIntoFolder.
    for (let i = 0; i < items.length; i += FILE_INTO_FOLDER_CHUNK) {
      mayWrite('tasks.fileIntoProject')
      if (i > 0) await new Promise<void>((resolve) => setImmediate(resolve))
      const done = await fileTasksIntoProject(project, items.slice(i, i + FILE_INTO_FOLDER_CHUNK).map(filingItem))
      result.skipped.push(...done.skipped)
      if (done.filed.length === 0) continue
      result.filed.push(...done.filed.map((task) => task.id))
      bus.emit(EventNames.TASK_UPDATED, { task: null, taskIds: done.filed.map((task) => task.id), fields: filingFields(items) }, ['web-ui'], { source: `plugin/${scope.pluginId}` })
    }
    return result
  },

  async 'tasks.deleteFolder'(scope: PluginWriteScope, folderId: string) {
    mayWrite('tasks.deleteFolder')
    primaryOnly('tasks.deleteFolder')
    const { listGroups, deleteFolder } = await import('../task-manager.js')
    const groups = await listGroups()
    const folder = groups.find((one) => one.group_id === folderId)
    if (!folder) throw new Error(`Folder "${folderId}" not found.`)
    if (folder.member_ids.length > 0 || groups.some((one) => one.parent_id === folderId)) {
      throw new Error(`Folder "${folder.label}" is not empty; a plugin only deletes an empty folder.`)
    }
    await deleteFolder(folderId)
    bus.emit(EventNames.TASK_GROUPS_CHANGED, { group_id: folderId, label: folder.label }, ['web-ui'], { source: `plugin/${scope.pluginId}` })
  },

  async 'tasks.ensurePinGroup'(_scope: PluginWriteScope, label: string) {
    mayWrite('tasks.ensurePinGroup')
    primaryOnly('tasks.ensurePinGroup')
    if (typeof label !== 'string' || !label.trim()) throw new Error('Pin group name cannot be empty.')
    const { ensureCustomTier } = await import('../task-manager.js')
    const { tier, created } = await ensureCustomTier(label)
    return { group: publicPinGroup(tier), created }
  },

  async 'notes.write'(_scope: PluginWriteScope, notePath: string, content: string, options: { expectedHash?: string; createOnly?: boolean } = {}) {
    mayWrite('notes.write')
    return createPluginNotes().write(notePath, content, options)
  },
  async 'notes.mkdir'(_scope: PluginWriteScope, folderPath: string) {
    mayWrite('notes.mkdir')
    return createPluginNotes().mkdir(folderPath)
  },
  async 'notes.move'(_scope: PluginWriteScope, from: string, to: string) {
    mayWrite('notes.move')
    return createPluginNotes().move(from, to)
  },
  async 'notes.remove'(_scope: PluginWriteScope, target: string) {
    mayWrite('notes.remove')
    return createPluginNotes().remove(target)
  },
  async 'notes.writeFile'(_scope: PluginWriteScope, filePath: string, bytes: Uint8Array) {
    mayWrite('notes.writeFile')
    return createPluginNotes().writeFile(filePath, bytes)
  },

  async 'config.patch'(scope: PluginWriteScope, partial: Record<string, unknown>) {
    mayWrite('config.patch')
    const { config: next, changed } = await patchPluginConfig(scope.pluginId, partial)
    // A reload re-applying the same settings tells no client (and no onChange handler).
    if (changed) emitConfigChanged({ plugins: { [scope.pluginId]: next } }, ['web-ui'], { source: `plugin/${scope.pluginId}` })
  },

  async 'events.emit'(scope: PluginWriteScope, name: string, data: unknown) {
    mayWrite('events.emit')
    emitPluginEvent(scope.pluginId, name, data)
  },
} satisfies Record<string, (scope: PluginWriteScope, ...args: never[]) => Promise<unknown>>

export type PluginWriteName = keyof typeof PLUGIN_WRITES
export type PluginWriteArgs<K extends PluginWriteName> = Parameters<(typeof PLUGIN_WRITES)[K]> extends [PluginWriteScope, ...infer A] ? A : never
export type PluginWriteResult<K extends PluginWriteName> = Awaited<ReturnType<(typeof PLUGIN_WRITES)[K]>>
