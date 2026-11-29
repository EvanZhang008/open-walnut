/**
 * Microsoft To-Do plugin — two-way sync with MS Graph API.
 * Wraps the existing microsoft-todo.ts implementation.
 */
import type { PluginApi, IntegrationSync, PushResult, RemoteSyncItem } from '../../core/integration-types.js';
import type { Task } from '../../core/types.js';
import type { WalnutServerPluginApi } from '../../core/plugins/server-api.js';
import { createLegacyRegistrationAdapter } from '../../core/plugins/legacy-registration-adapter.js';
import { knownOpState } from '../../core/leader/switch/doors.js';
import { stableSendId, withOutwardSend } from '../../core/plugins/outward-send.js';

/**
 * Each write to To-Do is one counted send under a stable id (plugins/outward-send.ts): on the machine
 * that led before, running this plugin for its leader, the leader counts it first, and a leader that
 * once held the plugin for that machine counts its own under the same ids, so a task is created at
 * most once, an update goes at most once per revision of the task, and a delete once. Elsewhere it is
 * the write itself. Graph answers 4xx in the error's words: it took nothing, so the id may go again.
 */
function counted<T>(sendId: string, send: () => Promise<T>): Promise<T> {
  return withOutwardSend(sendId, send, {
    pluginId: 'ms-todo',
    failed: (err) => (/returned 4\d\d\b/.test(err instanceof Error ? err.message : String(err)) ? 'not-sent' : undefined),
  });
}

/** One push of a task: its create, keyed by the Walnut task, or an update, keyed by its revision. */
function pushSendId(task: Task): string {
  return (task.ext?.['ms-todo'] as Record<string, unknown> | undefined)?.id ? `ms-todo-update:${task.id}:${task.updated_at}` : `ms-todo-create:${task.id}`;
}

/** One remote delete of a To-Do item (the plugin's delete and its confirm are the same send). */
const deleteSendId = (listId: string, msId: string) => stableSendId('ms-todo-delete', listId, msId);

export async function activate(walnut: WalnutServerPluginApi): Promise<void> {
  register(await createLegacyRegistrationAdapter(walnut));
}

export default function register(api: PluginApi): void {
  const sync: IntegrationSync = {
    async createTask(task: Task) {
      const { autoPushTask } = await import('../microsoft-todo.js');
      const result = await counted(pushSendId(task), () => autoPushTask(task));
      if (result) {
        // From the returned identity, not read back off `task` — see pushTask below.
        return { 'ms-todo': { id: result.msTaskId, list_id: result.listId } };
      }
      return null;
    },
    async deleteTask(task: Task) {
      const { deleteMsTodoTask, registerDeletedMsIds } = await import('../microsoft-todo.js');
      // Register ID in ignore list FIRST — even if remote delete fails, pull won't re-import
      await registerDeletedMsIds(task);
      const msId = (task.ext?.['ms-todo'] as Record<string, unknown>)?.id as string | undefined;
      const listId = (task.ext?.['ms-todo'] as Record<string, unknown>)?.list_id as string | undefined;
      if (!msId || !listId) return;
      try {
        await counted(deleteSendId(listId, msId), () => deleteMsTodoTask(listId, msId));
      } catch {
        // Task may already be gone on remote — acceptable
      }
    },
    async updateTitle(task: Task) {
      const { autoPushTask } = await import('../microsoft-todo.js');
      await counted(pushSendId(task), () => autoPushTask(task));
    },
    async updateDescription(task: Task) {
      const { autoPushTask } = await import('../microsoft-todo.js');
      await counted(pushSendId(task), () => autoPushTask(task));
    },
    async updateSummary(task: Task) {
      const { autoPushTask } = await import('../microsoft-todo.js');
      await counted(pushSendId(task), () => autoPushTask(task));
    },
    async updateNote(task: Task) {
      const { autoPushTask } = await import('../microsoft-todo.js');
      await counted(pushSendId(task), () => autoPushTask(task));
    },
    async updateConversationLog(task: Task) {
      const { autoPushTask } = await import('../microsoft-todo.js');
      await counted(pushSendId(task), () => autoPushTask(task));
    },
    async updatePriority(task: Task) {
      const { autoPushTask } = await import('../microsoft-todo.js');
      await counted(pushSendId(task), () => autoPushTask(task));
    },
    async updatePhase(task: Task) {
      const { autoPushTask } = await import('../microsoft-todo.js');
      await counted(pushSendId(task), () => autoPushTask(task));
    },
    async updateDueDate(task: Task) {
      const { autoPushTask } = await import('../microsoft-todo.js');
      await counted(pushSendId(task), () => autoPushTask(task));
    },
    /**
     * A single task moved between projects → re-push it, which resolves the target
     * list (creating one if the project has no remote list yet) and migrates the
     * remote twin into it.
     *
     * NOTE: this is NOT the project-rename path. Renaming a project renames the
     * remote LIST once (core's renameProject → renameListByName, keyed on the
     * `remote_list` alias); calling this hook per task instead would resolve the
     * new name, find no list, and CREATE one — forking the user's list in two.
     * It stays the fallback for when that container rename fails, and the surviving
     * alias makes that fallback land in the existing list rather than a new one.
     */
    async updateProject(task: Task) {
      const { autoPushTask } = await import('../microsoft-todo.js');
      await counted(pushSendId(task), () => autoPushTask(task));
    },
    async updateDependencies(task: Task) {
      const { autoPushTask } = await import('../microsoft-todo.js');
      await counted(pushSendId(task), () => autoPushTask(task));
    },
    async pushTask(task: Task): Promise<PushResult> {
      const { pushTask: msPushTask } = await import('../microsoft-todo.js');
      const result = await counted(pushSendId(task), () => msPushTask(task));
      // Build ext from the RETURNED identity, never by reading list_id back off
      // `task` — that read could observe a different resolution pass than the one
      // that produced `msTaskId` and pair a new id with a stale list (the
      // 2026-09-01 half-written ext). `previous_ids` is carried explicitly so the
      // framework's top-level ext merge can't drop the adopt-path aliases.
      return {
        serverTimestamp: result.serverTimestamp,
        ext: {
          'ms-todo': {
            id: result.msTaskId,
            list_id: result.listId,
            ...(result.previousIds.length > 0 ? { previous_ids: result.previousIds } : {}),
          },
        },
      };
    },
    async associateSubtask(_parent: Task, _child: Task) {
      // MS To-Do: encode Parent: header in child's body (done via full push)
    },
    async disassociateSubtask(_parent: Task, _child: Task) {
      // MS To-Do: remove Parent: header from child's body
    },
    async syncPoll(ctx) {
      const { deltaPull } = await import('../microsoft-todo.js');
      const tasks = ctx.getTasks();
      await deltaPull(
        tasks,
        async (id, updates) => { await ctx.updateTask(id, updates); },
        async (taskData) => { const t = await ctx.addTask(taskData as any); return t as any; },
      );
    },
    async renameProjectRemote({ oldRemoteName, newName }: { oldRemoteName: string; newName: string }) {
      const { renameListByName } = await import('../microsoft-todo.js');
      await counted(stableSendId('ms-todo-rename-list', oldRemoteName, newName), () => renameListByName(oldRemoteName, newName));
    },
    async deleteProjectRemote(args: { project: string; remoteList?: string; tasks: Task[] }) {
      const { deleteListForProject } = await import('../microsoft-todo.js');
      await counted(stableSendId('ms-todo-delete-list', args.project, args.remoteList ?? ''), () => deleteListForProject(args));
      // The list AND the twins in it are gone — core detaches the local tasks.
      return { outcome: 'container-deleted' as const };
    },
    async fullPull(): Promise<RemoteSyncItem[]> {
      const { fullPullAllTasks } = await import('../microsoft-todo.js');
      return fullPullAllTasks();
    },
    extractRemoteId(task: Task): string | undefined {
      return (task.ext?.['ms-todo'] as Record<string, unknown>)?.id as string | undefined;
    },
    extractRemoteIdAliases(task: Task): string[] {
      // Old ids from list migrations (pushTask DELETE+POST re-keys the item).
      const prev = (task.ext?.['ms-todo'] as Record<string, unknown>)?.previous_ids;
      return Array.isArray(prev) ? prev.filter((v): v is string => typeof v === 'string') : [];
    },
    async confirmRemoteDeleted(remoteId: string, remoteList?: string | null): Promise<boolean> {
      if (!remoteList) return true; // no list recorded — nothing more we can do
      const { deleteMsTodoTask } = await import('../microsoft-todo.js');
      try {
        await counted(deleteSendId(remoteList, remoteId), () => deleteMsTodoTask(remoteList, remoteId));
        return true;
      } catch (err) {
        // Counted as sent before (the plugin's own delete, or an earlier confirm): it is gone.
        if (knownOpState(err) === 'sent') return true;
        // 404 = already gone = confirmed. graphRequest throws plain Errors with
        // the status embedded in the message ("Graph API DELETE … returned 404: …").
        const msg = err instanceof Error ? err.message : String(err);
        return /returned 404\b/.test(msg);
      }
    },
  };

  api.registerSync(sync);

  api.registerExtIndex({
    source: 'ms-todo',
    // UNIQUE: two local tasks holding one remote id is the task-forking bug
    // (three rounds: Apr 2026, Aug 2026, Sep 2026). Enforced by the DB so it
    // cannot depend on a racy read winning.
    paths: [{ key: 'id', json: '$."ms-todo".id', unique: true }],
  });

  api.registerSourceClaim(() => {
    // MS To-Do claims any project not claimed by a higher-priority plugin.
    // priority 0 = below higher-priority plugins (10) but above local (-1).
    return true;
  }, { priority: 0 });

  api.registerDisplay({
    badge: 'M',
    badgeColor: '#0078D4',
    externalLinkLabel: 'Microsoft To-Do',
    getExternalUrl: () => 'https://to-do.microsoft.com',
    isSynced: (task) => !!(task.ext as any)?.['ms-todo']?.id,
    syncTooltip: (task) => task.sync_error ? `Sync error: ${task.sync_error}` : 'Synced to Microsoft To-Do',
  });

  // The account link: Settings shows it, and the human signs in from there.
  // Renewal never needs them; only a revoked refresh token does.
  api.registerConnection({
    async status() {
      const { getAuthStatus } = await import('../microsoft-todo.js');
      return getAuthStatus();
    },
    async signIn() {
      const { beginSignIn } = await import('../microsoft-todo.js');
      return beginSignIn();
    },
  });

  api.registerAgentContext(
    'Tasks with source "ms-todo" sync bidirectionally with Microsoft To-Do. ' +
    'Phase maps to 3 MS To-Do statuses: notStarted/inProgress/completed.'
  );

  // Migration: ms_todo_id → ext['ms-todo'], double-nesting repair, list → list_id normalization
  api.registerMigration((tasks) => {
    for (const task of tasks) {
      const raw = task as any;

      // A: Legacy field migration (ms_todo_id → ext['ms-todo'])
      if (raw.ms_todo_id && !task.ext?.['ms-todo']) {
        if (!task.ext) task.ext = {};
        task.ext['ms-todo'] = {
          id: raw.ms_todo_id,
          list_id: raw.ms_todo_list,
        };
        delete raw.ms_todo_id;
        delete raw.ms_todo_list;
      } else if (raw.ms_todo_id) {
        // Legacy field exists but ext['ms-todo'] already present — clean up legacy fields
        // Warn if IDs conflict (data corruption indicator)
        const existingId = (task.ext?.['ms-todo'] as Record<string, unknown>)?.id;
        if (existingId && existingId !== raw.ms_todo_id) {
          api.logger.warn('migration conflict: ms_todo_id differs from ext id', {
            taskId: task.id, legacyId: raw.ms_todo_id, extId: existingId,
          });
        }
        delete raw.ms_todo_id;
        delete raw.ms_todo_list;
      }

      // B: Repair double-nested ext['ms-todo']['ms-todo'] (caused by server.ts bug)
      const msExt = task.ext?.['ms-todo'] as Record<string, unknown> | undefined;
      if (msExt && typeof msExt === 'object' && msExt['ms-todo'] && typeof msExt['ms-todo'] === 'object') {
        const inner = msExt['ms-todo'] as Record<string, unknown>;
        task.ext!['ms-todo'] = {
          id: inner.id ?? msExt.id,
          list_id: inner.list_id ?? inner.list ?? msExt.list_id ?? msExt.list,
        };
      }

      // C: Normalize 'list' → 'list_id' (field name mismatch fix)
      const msExtNorm = task.ext?.['ms-todo'] as Record<string, unknown> | undefined;
      if (msExtNorm && msExtNorm.list) {
        if (!msExtNorm.list_id) {
          msExtNorm.list_id = msExtNorm.list;
        }
        delete msExtNorm.list; // Always remove deprecated field
      }
    }
    return tasks;
  });
}
