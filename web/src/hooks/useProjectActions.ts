/**
 * useProjectActions — ONE definition of the two project actions that need a
 * dialog: Rename and Delete.
 *
 * They used to live inside `ProjectKebabMenu`, which made the kebab the only
 * surface that could offer them. The right-click menu on a project row wants the
 * exact same flows (same prompt copy, same local-claim vs provider-claim delete
 * semantics, same `?remote=1` cascade wording), and a copy of that reasoning
 * would drift the first time a provider changes what deletion means — so both
 * menus call this hook instead.
 *
 * The project is a PARAMETER, not a hook option: the kebab knows its project at
 * mount, but a context menu only learns it when the user right-clicks a row, and
 * a per-project hook instance would mean one hook per rendered row.
 *
 * Both writes go through the SHARED stores first (project registry + task store),
 * so every surface showing that project changes in the same frame and the REST
 * round-trip only confirms. `onChanged` survives as a host-specific extra (the
 * /tasks rail fixes a now-stale selection with it), never as the propagation
 * mechanism: the home page never passed it, which is why a rename used to leave
 * the old name in every picker until a reload.
 */
import { useCallback, useState } from 'react';
import { INBOX_PROJECT, isInboxProject, type Task } from '@open-walnut/core';
import { useConfirm, useAlert, usePrompt } from '@/hooks/useConfirm';
import { fetchProjectDetail, renameProject, deleteProject } from '@/api/projects';
import { renameProjectLocal, removeProjectLocal } from '@/hooks/useProjectRegistry';
import { useTaskStoreLatest, type TasksContextValue } from '@/contexts/TasksContext';
import { projectDisplayName } from '@/utils/project-display';
import { useIntegrations } from '@/hooks/useIntegrations';
import { claimedProjectDeleteMessage } from '@/components/tasks/task-move-project';

/**
 * Move every loaded task of `from` onto `to` (`Inbox` for the Inbox) in the shared task
 * store. The board groups by `task.project`, so this is what renames the group
 * header the same frame the user confirms. The patch is held as pending until
 * `settle` (the write answered): a list read another writer's bulk event starts
 * mid-rename must not draw the rows back under the old name. `undo` is for a
 * failed write.
 *
 * The rows are the ones the store holds now (`liveTasks()`), not the list on screen:
 * that one waits while he types, and the new name is typed in a box whose Enter runs
 * this before what waited is shown. From the list on screen, a task the server had
 * moved out of the project meanwhile was moved here too, and nothing put it right
 * (review r3 R3-I1).
 */
function moveLoadedTasks(
  store: TasksContextValue | null,
  from: string,
  to: string,
): { settle: () => void; undo: () => void } {
  const none = { settle: () => {}, undo: () => {} };
  if (!store) return none; // pop-out window: no store to patch
  const fromLower = from.trim().toLowerCase();
  const forward: Record<string, Partial<Task>> = {};
  const back: Record<string, Partial<Task>> = {};
  for (const task of store.liveTasks()) {
    if ((task.project ?? '').toLowerCase() !== fromLower) continue;
    forward[task.id] = { project: to };
    back[task.id] = { project: task.project };
  }
  if (Object.keys(forward).length === 0) return none; // nothing loaded
  const settle = store.patchTasksLocal(forward, { pending: true }) ?? (() => {});
  return { settle, undo: () => { settle(); store.patchTasksLocal(back); } };
}

export interface ProjectActionsOptions {
  /** Fired after a successful rename/delete so hosts without the task:updated
   *  broadcast in view (the /tasks rail) can refresh their registry copy and
   *  fix a now-stale selection. */
  onChanged?: (kind: 'rename' | 'delete', project: string, newName?: string) => void;
}

export interface ProjectActionsHandle {
  /** A dialog/request is in flight — hosts that own a trigger button disable it. */
  busy: boolean;
  rename: (project: string) => Promise<void>;
  /** Move everything in `project` into `target` (the Project row on a project): asks, then merges. */
  mergeInto: (project: string, target: string) => Promise<void>;
  remove: (project: string) => Promise<void>;
}

export function useProjectActions({ onChanged }: ProjectActionsOptions = {}): ProjectActionsHandle {
  const confirm = useConfirm();
  const alert = useAlert();
  const prompt = usePrompt();
  const tasksStore = useTaskStoreLatest();
  const integrations = useIntegrations();
  const [busy, setBusy] = useState(false);

  const applyRename = useCallback(async (project: string, target: string, failTitle: string) => {
    setBusy(true);
    // Optimistic, in this order: registry row (pickers, badges, the detail pane's
    // title) then the loaded task rows (board group header). Both settle on the
    // route's verdict.
    const settleRegistry = renameProjectLocal(project, target);
    const movedTasks = moveLoadedTasks(tasksStore(), project, target);
    try {
      await renameProject(project, target);
      settleRegistry(true);
      movedTasks.settle();
      // Task rows reconcile via the bulk task:updated broadcast; onChanged covers
      // host-local state (the /tasks rail's selected project).
      onChanged?.('rename', project, target);
    } catch (err) {
      settleRegistry(false);
      movedTasks.undo();
      await alert({ title: failTitle, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }, [alert, onChanged, tasksStore]);

  const rename = useCallback(async (project: string) => {
    // The Inbox is never renamed (the server refuses it too); no menu offers it.
    if (isInboxProject(project)) return;
    const next = await prompt({
      title: `Rename project “${projectDisplayName(project)}”`,
      message: 'Renaming onto an existing project merges them (case-insensitive).',
      defaultValue: project,
      confirmLabel: 'Rename',
    });
    const target = next?.trim();
    if (!target || target === project) return;
    await applyRename(project, target, 'Rename failed');
  }, [prompt, applyRename]);

  // A project cannot sit inside another one, so "Project: <other>" on a project means
  // what renaming onto an existing name already means: one project, the other's
  // tasks and folders inside it. The server's rename is that merge.
  const mergeInto = useCallback(async (project: string, target: string) => {
    // The Inbox is never merged away, and it is no project to merge into.
    if (isInboxProject(project) || isInboxProject(target) || target.toLowerCase() === project.toLowerCase()) return;
    const from = projectDisplayName(project);
    const to = projectDisplayName(target);
    const ok = await confirm({
      title: `Move “${from}” into “${to}”?`,
      message: `Every task and folder in “${from}” moves to “${to}”, and “${from}” goes away.`,
      confirmLabel: 'Move',
    });
    if (!ok) return;
    await applyRename(project, target, 'Move failed');
  }, [confirm, applyRename]);

  // Same semantics + copy as ProjectDetailPane.handleDelete: local claim = row
  // drop (tasks → Inbox); provider claim = ?remote=1 CASCADE, which deletes the
  // remote container itself (IRREVERSIBLE), so the confirm spells that out.
  // Source isn't threaded into the menus, so fetch the detail lazily here.
  const remove = useCallback(async (project: string) => {
    if (isInboxProject(project)) return; // never deleted: every other project's tasks fall back to it
    setBusy(true);
    let source = 'local';
    let total = 0;
    try {
      const detail = await fetchProjectDetail(project);
      source = detail.source;
      total = detail.counts.todo + detail.counts.active + detail.counts.done;
    } catch (err) {
      // Without the real source we can't pick the right confirm copy — a
      // provider-claimed project shown the harmless local copy would then hit
      // the route's 409 anyway. Abort instead of guessing.
      setBusy(false);
      await alert({ title: 'Delete unavailable', message: `Could not load project info: ${err instanceof Error ? err.message : String(err)}` });
      return;
    }
    setBusy(false);
    const isClaimed = source !== 'local';
    const ok = await confirm({
      title: `Delete project “${projectDisplayName(project)}”?`,
      message: isClaimed
        ? claimedProjectDeleteMessage(source, integrations)
        : `Its ${total} task${total === 1 ? '' : 's'} move to the Inbox (nothing is deleted).`,
      confirmLabel: isClaimed ? 'Delete here + remote' : 'Delete project',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    const settleRegistry = removeProjectLocal(project);
    // Only a LOCAL claim has a knowable destination (Inbox). A cascade can land
    // its tasks in the plugin's fallback project instead ('grouping-removed'), so
    // guessing here would show the wrong group for a second — let the refetch say.
    const movedTasks = isClaimed ? null : moveLoadedTasks(tasksStore(), project, INBOX_PROJECT);
    try {
      await deleteProject(project, isClaimed ? { remote: true } : undefined);
      settleRegistry(true);
      movedTasks?.settle();
      onChanged?.('delete', project);
    } catch (err) {
      settleRegistry(false);
      movedTasks?.undo();
      await alert({ title: 'Delete failed', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }, [confirm, alert, onChanged, tasksStore, integrations]);

  return { busy, rename, mergeInto, remove };
}
