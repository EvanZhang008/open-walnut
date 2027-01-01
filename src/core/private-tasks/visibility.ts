/**
 * Which tasks a sync plugin never reads. A plugin that
 * syncs to an outside service reads tasks through its API (`walnut.tasks.get/list/query/children`,
 * `events.on('task:…')`) and its pull context (`ctx.getTasks`); a task kept local in a project
 * that syncs is left out of all of them, and its pull context cannot write it.
 *
 * Kept from providers: any task with a `sync_hold`, and any local task whose project syncs to a
 * service (a local task there is local on purpose). A local task in a local project, or in the
 * Inbox, is ordinary and stays visible.
 */
import { isInboxProject } from '../inbox-project.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { ProjectRecord, Task } from '../types.js';

type ProjectSources = Record<string, Pick<ProjectRecord, 'source'>>;

/** A task Walnut keeps local (any `sync_hold`): no outside service reads it, and no copy of a
 *  host other people use holds it (core/replication/host-private.ts). */
export function keptLocal(task: { sync_hold?: unknown }): boolean {
  return !!task.sync_hold;
}

export function keptFromProviders(
  task: Pick<Task, 'source' | 'project'> & { sync_hold?: unknown },
  projects: ProjectSources,
): boolean {
  if (keptLocal(task)) return true;
  if (task.source && task.source !== 'local') return false;
  // The Inbox is local by definition: no service ever claims it.
  if (isInboxProject(task.project)) return false;
  const name = task.project!.trim().toLowerCase();
  const key = Object.keys(projects).find((k) => k.toLowerCase() === name);
  const source = key ? projects[key].source : undefined;
  return !!source && source !== 'local';
}

/** The filter for one read: a function of the registry as it is now. */
export async function providerTaskFilter(): Promise<(task: Pick<Task, 'source' | 'project'> & { sync_hold?: unknown }) => boolean> {
  const { getStoreProjects } = await import('../task-manager.js');
  const projects = await getStoreProjects();
  return (task) => !keptFromProviders(task, projects);
}

/**
 * Whether a sync plugin may read a folder's name. A folder made for a task's first subtask is named
 * after that task, and a later name is made from its tasks' titles: so the name is read only when
 * every task in the folder may be, and no kept task's family has it as its own. With no task in it
 * nothing says whose title it bears, and it is not read either.
 */
export async function providerFolderNames(): Promise<(folder: { group_id: string; member_ids: readonly string[] }) => boolean> {
  const [{ taskStoreSnapshot }, visible] = await Promise.all([import('../task-manager.js'), providerTaskFilter()]);
  const tasks = await taskStoreSnapshot();
  const byId = tasksByIdOf(tasks);
  const keptFamilies = new Set(tasks.flatMap((t) => (t.family_group_id && !visible(t) ? [t.family_group_id] : [])));
  return ({ group_id, member_ids }) => member_ids.length > 0 && !keptFamilies.has(group_id) && member_ids.every((id) => {
    const task = byId.get(id);
    return !!task && visible(task);
  });
}

/** True for a plugin that syncs (the reads above are filtered for it). */
export async function pluginSyncs(pluginId: string): Promise<boolean> {
  const { registry } = await import('../integration-registry.js');
  return pluginId !== 'local' && registry.isTaskSource(pluginId);
}

/** What a sync plugin gets back for a task it may not read: the id and that it is local, none of
 *  its text. */
export function redactedForProvider<T extends Pick<Task, 'id'>>(task: T): T {
  const t = task as unknown as Task;
  return {
    id: t.id, source: 'local', title: '', description: '', note: '', summary: '',
    status: t.status, phase: t.phase, priority: t.priority, project: t.project,
    created_at: t.created_at, updated_at: t.updated_at, session_ids: [],
  } as unknown as T;
}
