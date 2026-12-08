/**
 * The shapes a plugin sees of Walnut's tasks and folders (`walnut.tasks`), and the filing items it
 * hands in. Shared by the plugin API's reads (server-api.ts) and its writes (plugin-walnut-writes.ts,
 * which the leader also runs for a plugin placed on another machine).
 */
import { projectOrInbox } from '../inbox-project.js'
import type { Task } from '../types.js'
import type { SlimTask } from '../task-manager.js'

/**
 * The task as plugin `pluginId` sees it through the plugin API (its reads and the answers of its writes): a plugin
 * whose service others read gets the masked view of the note, summary and log, as its sync does
 * (private-tasks/sync-exit-mask.ts). Every answer of the plugin API goes through this, never publicTask itself
 * (tests/core/private-tasks/sync-exit-mask.test.ts).
 */
export async function pluginTaskView(pluginId: string, task: Task) {
  const { exitMaskedTask, exitMasksFor } = await import('../private-tasks/sync-exit-mask.js')
  return publicTask(await exitMasksFor(pluginId) ? exitMaskedTask(task) : task)
}

export function publicTask(task: Task) {
  return {
    id: task.id,
    title: task.title,
    phase: task.phase,
    priority: task.priority,
    project: task.project,
    description: task.description,
    summary: task.summary,
    note: task.note || undefined,
    parentTaskId: task.parent_task_id,
    dependsOn: task.depends_on ? [...task.depends_on] : undefined,
    tags: task.tags ? [...task.tags] : undefined,
    source: task.source,
    groupId: task.group_id || undefined,
    sessionIds: task.session_ids?.length ? [...task.session_ids] : undefined,
    pinned: task.pinned ? true : undefined,
    focusTier: task.pinned && task.focus_tier ? task.focus_tier : undefined,
    pinOrder: task.pinned && typeof task.pin_order === 'number' ? task.pin_order : undefined,
    dueDate: task.due_date,
    startDate: task.start_date,
    endDate: task.end_date,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
    completedAt: task.completed_at,
    pluginOnly: task.plugin_only ? true : undefined,
  }
}

/** Tasks per transaction in tasks.fileIntoFolder / fileIntoProject. */
export const FILE_INTO_FOLDER_CHUNK = 200

/** A plugin's filing item as the API takes it (packages/plugin-api TaskFilingInput). */
export type FilingItemInput = {
  id: string; addTags?: string[]; removeTags?: string[]; title?: string; expectProject?: string; expectTitle?: string
  topLevel?: boolean; pinTier?: string | null; pinAt?: 'top' | 'bottom'; createdAt?: string
}

/** A plugin's filing item in core's shape; anything malformed is dropped, never trusted. */
export function filingItem(item: FilingItemInput) {
  return {
    id: item?.id,
    ...(Array.isArray(item?.addTags) ? { add_tags: item.addTags } : {}),
    ...(Array.isArray(item?.removeTags) ? { remove_tags: item.removeTags } : {}),
    ...(typeof item?.title === 'string' ? { title: item.title } : {}),
    ...(typeof item?.expectProject === 'string' ? { expect_project: item.expectProject } : {}),
    ...(typeof item?.expectTitle === 'string' ? { expect_title: item.expectTitle } : {}),
    ...(item?.topLevel === true ? { top_level: true } : {}),
    ...(item?.pinTier === null ? { pin_tier: null } : {}),
    ...(typeof item?.pinTier === 'string' && item.pinTier.trim() ? { pin_tier: item.pinTier.trim() } : {}),
    ...(item?.pinAt === 'top' || item?.pinAt === 'bottom' ? { pin_at: item.pinAt } : {}),
    ...(typeof item?.createdAt === 'string' ? { created_at: item.createdAt } : {}),
  }
}

/** The fields a filing chunk may have changed, for the bulk task:updated. */
export function filingFields(items: FilingItemInput[]): string[] {
  const fields = ['project', 'group_id', 'tags', 'title']
  if (items.some((item) => typeof item?.createdAt === 'string')) fields.push('created_at')
  return items.some((item) => item?.pinTier === null || typeof item?.pinTier === 'string') ? [...fields, 'pinned', 'pin_order', 'focus_tier'] : fields
}

export function publicPinGroup(tier: { id: string; label: string }) {
  return { id: tier.id, label: tier.label }
}

export function publicFolder(folder: { group_id: string; label: string; project: string; parent_id?: string; member_ids: string[] }) {
  return {
    id: folder.group_id,
    label: folder.label,
    project: projectOrInbox(folder.project),
    ...(folder.parent_id ? { parentId: folder.parent_id } : {}),
    memberCount: folder.member_ids.length,
  }
}

export function publicTaskSummary(task: Task | SlimTask) {
  return {
    id: task.id,
    title: task.title,
    phase: task.phase,
    priority: task.priority,
    project: task.project,
    parentTaskId: task.parent_task_id,
    dependsOn: task.depends_on ? [...task.depends_on] : undefined,
    tags: task.tags ? [...task.tags] : undefined,
    source: task.source,
    groupId: task.group_id || undefined,
    sessionIds: task.session_ids?.length ? [...task.session_ids] : undefined,
    pinned: task.pinned ? true : undefined,
    focusTier: task.pinned && task.focus_tier ? task.focus_tier : undefined,
    pinOrder: task.pinned && typeof task.pin_order === 'number' ? task.pin_order : undefined,
    dueDate: task.due_date,
    startDate: task.start_date,
    endDate: task.end_date,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
    completedAt: task.completed_at,
    pluginOnly: task.plugin_only ? true : undefined,
    hasDescription: 'has_description' in task ? !!task.has_description : !!task.description,
    hasSummary: 'has_summary' in task ? !!task.has_summary : !!task.summary,
    hasNote: 'has_note' in task ? !!task.has_note : !!task.note,
  }
}
