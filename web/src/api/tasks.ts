import { ApiError, apiGet, apiPost, apiPatch, apiPut, apiDelete } from './client';
import { askedAt, tasksHeard } from './task-heard';
import { forThisWindow } from './test-run';
import { computeContentHashClient } from '@/utils/content-hash';
import type { Task, DashboardData, QuickTaskParse } from '@open-walnut/core';
import {
  seedTaskSessionStatuses,
  sessionStatusStore,
} from '@/stores/session-status-store';
import { hydrateSessionStatuses, hydrateTaskSessionStatuses, openTaskSessionIds } from './sessions';

async function seedTask<T extends Task>(res: { task: T }): Promise<T> {
  // A test run's task is ordinary work in its own test window (./test-run.ts).
  const task = forThisWindow(res.task);
  if (task) tasksHeard([task], askedAt(res));
  seedTaskSessionStatuses(task, 'rest:task');
  await hydrateTaskSessionStatuses([task]);
  return task;
}

/**
 * Seed the statuses a task list carries and hand the list back AT ONCE; the
 * authoritative per-session snapshots are fetched in the background.
 *
 * This used to await the hydration before returning. On a board of 6,440 tasks
 * that is ~50 sequential `/api/sessions/status` batches, and the list (already
 * parsed, 0.5s after the request) waited ~2.5s for them before a single row
 * could render (2026-09-23). Returning early is safe because the status store
 * is versioned: a snapshot older than what a row already shows is rejected, and
 * an unversioned seed never overrides a versioned one, so the order in which
 * the seed, the hydration and WS events land cannot move a status backwards.
 */
function seedTasks<T extends Task>(res: { tasks: T[] }): T[] {
  const tasks = res.tasks.map((t) => forThisWindow(t));
  tasksHeard(tasks, askedAt(res));
  sessionStatusStore.seedTaskList(tasks, 'rest:task-list');
  hydrateListInBackground(openTaskSessionIds(tasks));
  return tasks;
}

// One hydration chain at a time. A list refetch that lands while a chain runs
// (bulk-sync bursts refetch every few seconds) queues ONE follow-up with the
// newest ids instead of starting a second 50-request chain beside the first.
let listHydration: Promise<void> | null = null;
let nextListHydration: string[] | null = null;

function hydrateListInBackground(sessionIds: string[]): void {
  if (listHydration) {
    nextListHydration = sessionIds;
    return;
  }
  // hydrateSessionStatuses logs and swallows per-batch failures; the catch is
  // for anything unexpected, so a background chain can never surface as an
  // unhandled rejection.
  listHydration = hydrateSessionStatuses(sessionIds)
    .catch(() => undefined)
    .finally(() => {
      listHydration = null;
      const next = nextListHydration;
      nextListHydration = null;
      if (next) hydrateListInBackground(next);
    });
}

/** Test hook: resolves when the background status hydration (and its follow-up) is done. */
export async function settleTaskListHydrationForTesting(): Promise<void> {
  while (listHydration) await listHydration;
}

export interface TaskDependencyReference {
  id: string;
  title: string;
  phase: string;
}

export interface TaskFamilyReference {
  id: string;
  title: string;
  phase: Task['phase'];
  status: Task['status'];
  priority?: Task['priority'];
  /** The task's one user status, when the route sends it (the page reads the store's otherwise). */
  user_status?: Task['user_status'];
}

export interface TaskDetail extends Task {
  is_blocked?: boolean;
  resolved_dependencies?: TaskDependencyReference[];
  dependents?: TaskDependencyReference[];
  parent?: TaskFamilyReference;
  children?: TaskFamilyReference[];
}

/**
 * The canonical query contract, shared verbatim with REST and the agent tool
 * (`src/core/task-query.ts`). Replaces the old drifted client-side filter type,
 * whose three loose string fields matched neither the server's parser nor either
 * UI surface.
 *
 * Re-exported here only so UI modules keep importing their task types from one
 * place. `fetchTasks` deliberately takes NO query: it fetches the full minimal
 * list and every condition is evaluated in the browser, because `/` and `/tasks`
 * share one task cache and a server-filtered fetch would starve whichever
 * surface didn't ask for it. Server-side filtering has its own callers
 * (`GET /api/tasks?…`, the agent tool); it is not this function's job.
 */
export type { TaskQuery } from '@open-walnut/task-query';

export type { QuickTaskParse, QuickTaskParseLegs, LegStatus } from '@open-walnut/core';

/**
 * Background NL parse. Callers MUST pass a signal and abort the previous call
 * before starting another: the parse can take as long as the server's model
 * timeout, and abandoning one without aborting leaves it holding a connection
 * slot for that whole time even though its result is already unwanted.
 * `background: true` keeps it from outranking the GETs painting the screen.
 */
export async function quickParseTask(text: string, signal?: AbortSignal): Promise<QuickTaskParse> {
  // Browser timezone rides along so relative dates ("tomorrow 10am") resolve in the
  // user's zone even when the server runs elsewhere (e.g. a UTC cloud instance).
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return apiPost<QuickTaskParse>('/api/tasks/quick-parse', { text, timeZone }, { signal, background: true, readOnly: true });
}

// ── Suggestion accuracy ledger ───────────────────────────────────────────────

/** Rules generation stamped on every new ledger record. `visible-chips-v1`: every
 *  task field the parse writes is shown as a chip and can be changed in the draft.
 *  A version (not a cutoff date) follows the code, so clocks and rollbacks can't
 *  mix the two generations. */
export const SUGGEST_RULES_VERSION = 'visible-chips-v1';

/** A launch field the draft's background parse can propose. Same names as the
 *  server's SUGGEST_FIELDS (the server drops anything it doesn't recognise).
 *  `DraftAiField` (web/src/components/sessions/draft-column.ts) is a compile-time
 *  checked subset: every field but `endDate`, which only rides along with the start
 *  and so cannot be kept or changed on its own. */
export type SuggestField = 'project' | 'cwd' | 'pinTier' | 'priority' | 'dueDate' | 'startDate' | 'endDate';
export type SuggestVerdict = 'kept' | 'changed' | 'dropped';

export interface SuggestFeedbackEntry {
  field: SuggestField;
  suggested: string;
  /** Absent = the launch carried nothing for this field (the suggestion was dropped). */
  chosen?: string;
}

export interface SuggestFieldStats {
  kept: number;
  changed: number;
  dropped: number;
  total: number;
  /** kept / total, or null with no evidence yet. */
  accuracy: number | null;
}

export interface SuggestRecord {
  at: string;
  surface: string;
  textLen?: number;
  /** Rules generation that wrote the record (SUGGEST_RULES_VERSION); absent on legacy records. */
  rules?: string;
  entries: Array<SuggestFeedbackEntry & { verdict: SuggestVerdict }>;
}

export interface SuggestAccuracySummary {
  commits: number;
  fields: Record<SuggestField, SuggestFieldStats>;
  overall: SuggestFieldStats;
  recent: SuggestRecord[];
  /** Per-field stats grouped by rules generation. Key 'legacy' = records written
   *  without `rules` (tier never applied, dates applied silently). */
  byRules?: Record<string, Record<SuggestField, SuggestFieldStats>>;
  since?: string;
  until?: string;
}

/**
 * Record what the background parse suggested against what the launch carried.
 *
 * FIRE-AND-FORGET by contract: it rides a Start the user already committed, so it
 * must never delay or fail that launch. Callers must not await it, and every
 * failure is swallowed here rather than at each call site.
 */
export function recordSuggestFeedback(input: {
  surface: string;
  entries: readonly SuggestFeedbackEntry[];
  textLen?: number;
  /** Rules generation, sent verbatim (normally SUGGEST_RULES_VERSION). */
  rules?: string;
}): void {
  if (input.entries.length === 0) return;   // nothing was suggested — nothing to learn
  void apiPost('/api/tasks/suggest-feedback', input).catch(() => {
    /* telemetry — a lost record is strictly better than a disturbed launch */
  });
}

export async function fetchSuggestAccuracy(limit = 20): Promise<SuggestAccuracySummary> {
  return apiGet<SuggestAccuracySummary>(`/api/tasks/suggest-accuracy?limit=${limit}`);
}

export interface CreateTaskInput {
  title: string;
  priority?: string;
  /** Long-form body. POST /api/tasks passes it straight to addTask, which already
   *  accepts it — used by one-click capture, where the first typed line becomes the
   *  title and the rest becomes this. */
  description?: string;
  /** Target project. Omitted/'' = Inbox. A name with no registry row is created. */
  project?: string;
  due_date?: string;
  start_date?: string;
  end_date?: string;
  sprint?: string;
  /** Explicit platform/source for the new task (e.g. 'local', 'ms-todo'). Used by
   *  quick-add so a task lands on the user's configured Default Platform. NOTE: a
   *  project already claimed by a provider still wins — the registry row's source
   *  outranks this field (see task-manager addTask). */
  source?: string;
  /** Pin state + tier for the create's OWN store write. A create that lands in a
   *  tier must carry it here, not in a follow-up tier write: if the page dies (or
   *  the request fails) between the two, the task sits in the server's pin default
   *  (Satellite) instead of the tier the user saw it land in. */
  pinned?: boolean;
  focus_tier?: string;
  /** Born a Director under its VP (Task.director; src/core/task-director.ts). */
  director?: 'yes';
  /** Pure leader from the start (Task.pure_leader): true On, false Off; left out, Auto. */
  pure_leader?: boolean;
}

export interface UpdateTaskInput {
  title?: string;
  status?: string;
  phase?: string;
  priority?: string;
  /** Move to another project. '' = Inbox. */
  project?: string;
  due_date?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  /** Read/unread marker — true = agent output the human hasn't opened. */
  unread?: boolean;
  /** WAITING only: when the server wakes the task by itself (ISO datetime), '' to clear. */
  wait_until?: string;
  /** Watch: when the user started watching (ISO datetime), '' to stop. Keeps the task in the
   *  Watching section on top of the home task panel whatever its phase. */
  watched_at?: string;
  /** Background: when the task was put in the list's Background group (ISO datetime), '' to take
   *  it out. Holds an open task there whatever its status; ends a watch. */
  background_at?: string;
  parent_task_id?: string;  // Set parent (task ID) or '' to remove parent
  sprint?: string;  // Set sprint name or '' to clear
  add_tags?: string[];
  remove_tags?: string[];
  set_tags?: string[];
  add_depends_on?: string[];
  remove_depends_on?: string[];
  set_depends_on?: string[];
  /** An Undo of the task's last phase move: its phase_changed_at before that move. The server
   *  then marks a NEED_ACTION put back as the person's own ask only if it was one
   *  (src/core/sessions/person-needs.ts); '' when the row did not carry it. */
  undo_phase_changed_at?: string;
  /** Threads on for the task (its ⋮ menu; src/core/org/keeps-threads.ts). */
  threads_on?: boolean;
  /** Threads only for the task (the + menu's Threads row; src/core/org/keeps-threads.ts); null clears. */
  threads_only?: boolean | null;
  /** Pure leader for the task (the + menu's Pure leader row; src/core/org/pure-leader.ts); null clears. */
  pure_leader?: boolean | null;
  /** A Director under its VP (Task.director; src/core/task-director.ts): 'auto' or null clears. */
  director?: 'auto' | 'yes' | 'no' | null;
}

/**
 * How many days of completed tasks the home board loads with the open ones.
 * The board hides completed rows unless asked (Show completed, the COMPLETE
 * phase filter, search), so the rest of the archive is fetched only when one
 * of those asks for it (`ensureAllTasks` in useTasks). Measured on a live board
 * of 6,578 tasks, 6,400 of them completed: the list was 6.8MB of JSON on every
 * page load for 77 rendered rows.
 */
export const RECENT_COMPLETED_DAYS = 7;

export interface TaskListPage {
  tasks: Task[];
  /** Completed tasks the server left out because they are older than the window. */
  completedHidden: number;
}

/**
 * The list the board runs on. With `recentCompletedDays`, completed tasks older
 * than that many days stay on the server and are counted in `completedHidden`
 * (pinned and focus-tier tasks always come, whatever their age).
 */
export async function fetchTaskList(opts?: { recentCompletedDays?: number; onDispatch?: () => void }): Promise<TaskListPage> {
  const params: Record<string, string> = { fields: 'list' };
  if (opts?.recentCompletedDays !== undefined) params.completedWithinDays = String(opts.recentCompletedDays);
  const res = opts?.onDispatch
    ? await apiGet<{ tasks: Task[]; completedHidden?: number }>('/api/tasks', params, { onDispatch: opts.onDispatch })
    : await apiGet<{ tasks: Task[]; completedHidden?: number }>('/api/tasks', params);
  if (!Array.isArray(res?.tasks)) {
    throw new ApiError(200, 'Task list response is malformed');
  }
  return { tasks: seedTasks(res), completedHidden: typeof res.completedHidden === 'number' ? res.completedHidden : 0 };
}

export async function fetchTasks(opts?: { slim?: boolean; minimal?: boolean; onDispatch?: () => void }): Promise<Task[]> {
  const params: Record<string, string> = {};
  if (opts?.minimal) {
    // List payload: drops note/conversation_log AND summary/description/ext. The
    // detail pane lazy-loads the full task on focus via fetchTask(id). Use for the
    // home task list.
    //
    // Measured 2026-09-17 at 6,431 tasks: full 21.8MB → slim 9.3MB → list 6.3MB
    // (`note` alone is 11.7MB of the full payload, 62%). These numbers scale with
    // the board, so read them as "what the projections are worth", not as a budget:
    // `list` is still MEGABYTES, and the browser parses it on the main thread.
    params.fields = 'list';
  } else if (opts?.slim !== false) {
    // Slim omits note/conversation_log — the biggest single win (see above).
    params.slim = '1';
  }
  const query = Object.keys(params).length ? params : undefined;
  const res = opts?.onDispatch
    ? await apiGet<{ tasks: Task[] }>('/api/tasks', query, { onDispatch: opts.onDispatch })
    : await apiGet<{ tasks: Task[] }>('/api/tasks', query);
  if (!Array.isArray(res?.tasks)) {
    throw new ApiError(200, 'Task list response is malformed');
  }
  return seedTasks(res);
}

/**
 * The list rows for a handful of ids, in the same minimal projection as
 * fetchTasks. An id the server no longer has is simply absent from the answer.
 * Used to put back server truth for the rows a failed mutation touched; the
 * whole-list refetch it replaces cost a 5MB response per failure (and a
 * failing request that repeated made the list fetch repeat with it, 2026-09-28).
 */
export async function fetchTasksByIds(ids: readonly string[]): Promise<Task[]> {
  if (ids.length === 0) return [];
  const res = await apiGet<{ tasks: Task[] }>('/api/tasks', { fields: 'list', ids: ids.join(',') });
  if (!Array.isArray(res?.tasks)) {
    throw new ApiError(200, 'Task list response is malformed');
  }
  return seedTasks(res);
}

/** One projected row from /api/tasks/bulk. `error` replaces the fields. */
export interface BulkTaskRow {
  id: string;
  error?: string;
  title?: string;
  phase?: string;
  project?: string;
  org_role?: string;
  user_status?: Task['user_status'];
}

/**
 * Many tasks, few fields, ONE call — the route resolves unique id PREFIXES the
 * way task_get does and answers a per-item `error` for an id that resolves to
 * nothing, so a stale id costs its own row and not the batch.
 *
 * Used by the transcript's ✦ search card: the answer in a transcript carries
 * task ids only, and its titles must come from the live table (a title frozen
 * into a transcript goes stale the moment the task is renamed).
 */
export async function fetchTasksBulk(
  ids: readonly string[],
  fields: readonly string[],
  opts?: { timeoutMs?: number },
): Promise<BulkTaskRow[]> {
  if (ids.length === 0) return [];
  const res = await apiGet<{ tasks: BulkTaskRow[] }>(
    '/api/tasks/bulk',
    { ids: ids.join(','), fields: fields.join(',') },
    { timeoutMs: opts?.timeoutMs ?? 10_000 },
  );
  return Array.isArray(res?.tasks) ? res.tasks : [];
}

export async function fetchEnrichedTasks(): Promise<Task[]> {
  const res = await apiGet<{ tasks: Task[] }>('/api/tasks/enriched');
  return seedTasks(res);
}

export async function fetchTask(id: string): Promise<TaskDetail> {
  const res = await apiGet<{ task: TaskDetail }>(`/api/tasks/${id}`);
  return seedTask(res);
}

/**
 * `clientRequestId`: an opaque id the server echoes on the task:created event
 * (never stored), so an optimistic caller can recognise its own broadcast when it
 * lands before this response does — see useTasks.create.
 */
export async function createTask(input: CreateTaskInput, clientRequestId?: string): Promise<Task> {
  const res = await apiPost<{ task: Task }>('/api/tasks', clientRequestId
    ? { ...input, client_request_id: clientRequestId }
    : input);
  return seedTask(res);
}

/** A retried user action's op id (write-retry.ts): every attempt carries the same one. */
export interface WriteOpts { opId?: string }

export async function updateTask(id: string, updates: UpdateTaskInput, opts?: WriteOpts): Promise<Task> {
  const res = await apiPatch<{ task: Task }>(`/api/tasks/${id}`, updates, opts);
  return seedTask(res);
}

export async function completeTask(id: string): Promise<Task> {
  const res = await apiPost<{ task: Task }>(`/api/tasks/${id}/complete`);
  return seedTask(res);
}

export async function toggleCompleteTask(id: string, opts?: WriteOpts): Promise<Task> {
  const res = await apiPost<{ task: Task }>(`/api/tasks/${id}/toggle-complete`, undefined, opts);
  return seedTask(res);
}

export async function addNote(id: string, content: string): Promise<Task> {
  const res = await apiPost<{ task: Task }>(`/api/tasks/${id}/notes`, { content });
  return seedTask(res);
}

/**
 * A task's text, saved over the version the edit was made from (`expectedHash`: the content hash of that
 * text). Another text there is a 409 with it (keep-saving.ts movedText). Answers with the hash of the text
 * as stored; a server from before that answers none, and stored it as sent.
 */
async function saveTaskText(id: string, field: 'note' | 'description' | 'summary', content: string, expectedHash: string | undefined): Promise<{ contentHash: string }> {
  const res = await apiPut<{ task: Task; contentHash?: string }>(`/api/tasks/${id}/${field}`, { content, expectedHash });
  await seedTask(res);
  return { contentHash: res.contentHash ?? computeContentHashClient(content) };
}
export const updateNote = (id: string, content: string, expectedHash: string | undefined) => saveTaskText(id, 'note', content, expectedHash);
export const updateDescription = (id: string, content: string, expectedHash: string | undefined) => saveTaskText(id, 'description', content, expectedHash);
export const updateSummary = (id: string, content: string, expectedHash: string | undefined) => saveTaskText(id, 'summary', content, expectedHash);

export async function addSubtask(id: string, title: string): Promise<Task> {
  const res = await apiPost<{ task: Task }>(`/api/tasks/${id}/subtasks`, { title });
  return seedTask(res);
}

export async function toggleSubtask(taskId: string, subtaskId: string): Promise<Task> {
  const res = await apiPost<{ task: Task }>(`/api/tasks/${taskId}/subtasks/${subtaskId}/toggle`);
  return seedTask(res);
}

export function deleteTask(taskId: string, opts?: { force?: boolean } & WriteOpts): Promise<void> {
  const qs = opts?.force ? '?force=true' : '';
  return apiDelete(`/api/tasks/${taskId}${qs}`, opts?.opId ? { opId: opts.opId } : undefined);
}

export function deleteSubtask(taskId: string, subtaskId: string): Promise<void> {
  return apiDelete(`/api/tasks/${taskId}/subtasks/${subtaskId}`);
}

// ── Batch (multi-select) operations ──
// Both are PARTIAL-SUCCESS: the response always carries the tasks that DID change
// plus a `failed` list (active children / active sessions / unknown id). Callers
// apply the successes and surface `failed` — never treat a non-empty `failed` as a
// total failure.

/** One task's outcome in a batch op — mirrors the server's BatchTaskOutcome. */
export interface BatchTaskOutcome {
  id: string;
  title?: string;
  ok: boolean;
  error?: string;
  /** Set by the client layer for a task that DID change locally but whose external
   *  plugin push failed — so a warning can say "not synced", not "did not apply". */
  syncOnly?: boolean;
}

/**
 * Set the phase of many tasks in one round-trip (multi-select Complete / Reopen).
 *
 * `failed` = not applied (blocked / unknown id) — roll those back.
 * `syncFailed` = applied locally but the external push failed — do NOT roll back;
 * the phase change is real, only the plugin sync didn't land.
 */
export function batchSetPhase(taskIds: string[], phase: string, opts?: WriteOpts): Promise<{ changed: Task[]; failed: BatchTaskOutcome[]; syncFailed?: BatchTaskOutcome[] }> {
  return apiPost('/api/tasks/batch/phase', { task_ids: taskIds, phase }, opts);
}

/** Delete many tasks in one round-trip. `force` stops active sessions first. `delayMs`: the
 *  server deletes them after that long instead, unless cancelled (cancelScheduledDeletes) or
 *  deleted sooner: a held delete handed over by a page that is going. */
export function batchDeleteTasks(taskIds: string[], opts?: { force?: boolean; delayMs?: number; heldAt?: number } & WriteOpts): Promise<{ deleted: Task[]; failed: BatchTaskOutcome[] }> {
  return apiPost('/api/tasks/batch/delete', {
    task_ids: taskIds,
    ...(opts?.force ? { force: true } : {}),
    ...(opts?.delayMs ? { delay_ms: Math.round(opts.delayMs) } : {}),
    ...(opts?.heldAt ? { held_at: opts.heldAt } : {}),
  }, opts?.opId ? { opId: opts.opId } : undefined);
}

/** Take back deletes scheduled with `delayMs` (an Undo on the page that came back). `heldAt`:
 *  when that delete was asked (epoch ms); a schedule for it reaching the server later is
 *  ignored too. Sent with keepalive: an Undo followed at once by a reload still reaches it. */
export function cancelScheduledDeletes(taskIds: string[], heldAt?: number): Promise<{ cancelled: string[] }> {
  return apiPost('/api/tasks/batch/delete/cancel', { task_ids: taskIds, ...(heldAt ? { held_at: heldAt } : {}) }, { keepalive: true });
}

/** Reorder tasks within ONE project group. `project: ''` = Inbox (valid, not "unset"). */
export async function reorderTasks(project: string, taskIds: string[], opts?: WriteOpts): Promise<void> {
  await apiPatch<{ ok: boolean }>('/api/tasks/reorder', { project, taskIds }, opts);
}

export async function fetchDashboard(): Promise<DashboardData> {
  const dashboard = await apiGet<DashboardData>('/api/dashboard');
  const tasks = [
    ...dashboard.urgent_tasks,
    ...dashboard.today_tasks,
    ...dashboard.recent_tasks,
  ];
  tasksHeard(tasks, askedAt(dashboard));
  sessionStatusStore.seedTaskList(tasks, 'rest:dashboard');
  await hydrateSessionStatuses(openTaskSessionIds(tasks));
  return dashboard;
}

// Sprint helpers RETIRED (plugin taskFields, 2026-08-12): the console now
// renders plugin-declared fields generically — see PluginFieldPicker.tsx.
// Options come straight from /api/integrations/task-fields + the plugin's
// own options route; the GET /api/tasks/meta/sprints fallback had no callers.

// ── Plugin-declared task fields (manifest taskFields) ──

/**
 * The part of a declared field this module needs to write it: which plugin owns
 * it, its key, and whether it binds a core column. The full descriptor (label,
 * options route) lives in PluginFieldPicker.
 */
export interface PluginFieldRef {
  pluginId: string;
  key: string;
  /** Set when the value lands on a core column instead of ext.<pluginId>. */
  coreField?: 'sprint';
}

/** Write one field value on many tasks in one request. Partial success: `failed` lists what did not apply. */
export function batchSetPluginFieldValue(
  taskIds: string[],
  field: PluginFieldRef,
  value: string | null,
  opts?: WriteOpts,
): Promise<{ changed: Task[]; failed: BatchTaskOutcome[] }> {
  return apiPost('/api/tasks/batch/plugin-field', {
    task_ids: taskIds,
    pluginId: field.pluginId,
    key: field.key,
    value,
  }, opts);
}

/** Write a field value ('' or null clears) through the generic endpoint. */
export async function setPluginFieldValue(
  taskId: string,
  field: PluginFieldRef,
  value: string | null,
  opts?: WriteOpts,
): Promise<void> {
  await apiPut(`/api/tasks/${taskId}/plugin-field`, {
    pluginId: field.pluginId,
    key: field.key,
    value,
  }, opts);
}

// ── Tag helpers ──

export async function fetchTags(): Promise<{ tag: string; count: number }[]> {
  const res = await apiGet<{ tags: { tag: string; count: number }[] }>('/api/tasks/meta/tags');
  return res.tags;
}

export async function addTag(taskId: string, tag: string): Promise<Task> {
  return updateTask(taskId, { add_tags: [tag] });
}

export async function removeTag(taskId: string, tag: string): Promise<Task> {
  return updateTask(taskId, { remove_tags: [tag] });
}

// ── Dependency helpers ──

export async function setDependsOn(taskId: string, dependsOn: string[]): Promise<Task> {
  const res = await apiPut<{ task: Task }>(`/api/tasks/${taskId}/depends-on`, { depends_on: dependsOn });
  return seedTask(res);
}

export async function addDependency(taskId: string, depId: string): Promise<Task> {
  return updateTask(taskId, { add_depends_on: [depId] } as UpdateTaskInput);
}

export async function removeDependency(taskId: string, depId: string): Promise<Task> {
  return updateTask(taskId, { remove_depends_on: [depId] } as UpdateTaskInput);
}

// ── Folders (per-project, nestable; storage name "groups") ──

export interface TaskGroup {
  group_id: string;
  label: string;
  /** When true, the folder is collapsed/hidden from the Focus (pinned) area. */
  hidden?: boolean;
  member_ids: string[];
  /** Owning project ('' = Inbox). Every member is in this project. */
  project?: string;
  /** Parent folder id (nesting, same project). Absent = top-level. */
  parent_id?: string;
}

export async function fetchTaskGroups(): Promise<TaskGroup[]> {
  const res = await apiGet<{ groups: TaskGroup[] }>('/api/tasks/groups');
  return res.groups;
}

/** Create a group from ≥2 tasks. Label optional (AI-generated if omitted).
 *  `move`: the folder lives in the FIRST task's project; the others move there. */
export async function createTaskGroup(taskIds: string[], label?: string, opts?: { move?: boolean }): Promise<TaskGroup> {
  return apiPost<TaskGroup>('/api/tasks/groups', { task_ids: taskIds, ...(label ? { label } : {}), ...(opts?.move ? { move: true } : {}) });
}

/** `move`: a task from another project moves into the folder's project as it joins. */
export async function addTasksToGroup(groupId: string, taskIds: string[], opts?: { move?: boolean }): Promise<TaskGroup> {
  return apiPost<TaskGroup>(`/api/tasks/groups/${groupId}/add`, { task_ids: taskIds, ...(opts?.move ? { move: true } : {}) });
}

export async function removeTasksFromGroup(taskIds: string[]): Promise<{ removed_ids: string[]; dissolved_group_ids: string[] }> {
  return apiPost('/api/tasks/groups/remove', { task_ids: taskIds });
}

export async function renameTaskGroup(groupId: string, label: string): Promise<{ group_id: string; label: string }> {
  return apiPatch(`/api/tasks/groups/${groupId}`, { label });
}

/** Show/hide a group in the Focus (pinned) area (membership untouched). */
export async function setTaskGroupHidden(groupId: string, hidden: boolean): Promise<{ group_id: string; hidden: boolean }> {
  return apiPatch(`/api/tasks/groups/${groupId}/hidden`, { hidden });
}

/** Create an EMPTY folder under a project ('' = Inbox), optionally nested. */
export async function createEmptyFolder(
  label: string,
  project: string,
  parentId?: string,
): Promise<{ group_id: string; label: string; project: string; parent_id?: string }> {
  return apiPost('/api/tasks/folders', { label, project, ...(parentId ? { parent_id: parentId } : {}) });
}

/** Delete a folder: members fall back to the project in place, children re-parent. */
export async function deleteTaskFolder(
  groupId: string,
): Promise<{ group_id: string; released_task_ids: string[]; reparented_folder_ids: string[] }> {
  return apiDelete(`/api/tasks/folders/${groupId}`);
}

/** Move a folder in the nesting tree (null = make it top-level). */
export async function setTaskFolderParent(
  groupId: string,
  parentId: string | null,
): Promise<{ group_id: string; parent_id?: string }> {
  return apiPatch(`/api/tasks/folders/${groupId}`, { parent_id: parentId });
}

/**
 * Move a folder to another project ('' = Inbox). The whole subtree travels:
 * descendant folders and every member task move too, keeping their membership.
 * The folder becomes top-level in the destination (its old parent stays behind).
 */
export async function moveFolderToProject(
  groupId: string,
  project: string,
): Promise<{
  group_id: string;
  project: string;
  moved_task_ids: string[];
  moved_folder_ids: string[];
  /** Provider-backed members whose move failed (local members always move). */
  failed?: Array<{ id: string; error: string }>;
}> {
  return apiPatch(`/api/tasks/folders/${groupId}`, { project });
}

/** Cancel a start waiting in the start queue for a host slot (core/sessions/start-queue.ts). */
export async function cancelQueuedStart(id: string): Promise<{ taskId: string; cleared: boolean }> {
  return apiDelete<{ taskId: string; cleared: boolean }>(`/api/v1/tasks/${encodeURIComponent(id)}/start-queue?by=person`);
}

/** The user takes back an answer a lead, VP or Main gave in his place: the ask returns to his Needs you. */
export async function withdrawAskAnswer(id: string, reason?: string): Promise<{ task: Task; needsAgain: boolean }> {
  return apiPost<{ task: Task; needsAgain: boolean }>(`/api/v1/tasks/${encodeURIComponent(id)}/ask-answer/withdraw`, reason ? { reason } : {});
}

/** The user's own start of a task (the start route with no caller: it never waits for a host slot). */
export async function startTaskAsPerson(id: string, message?: string): Promise<{ taskId: string; sessionId?: string }> {
  // `message`: the user's own first words to it (the board's Sort reply), sent as his message.
  return apiPost<{ taskId: string; sessionId?: string }>(`/api/v1/tasks/${encodeURIComponent(id)}/start`, message ? { message } : {}, { timeoutMs: 60_000 });
}

/** Start a queued start now, as the user's own start (it never waits for a host slot). */
export async function startQueuedNow(id: string): Promise<{ taskId: string; sessionId?: string }> {
  return apiPost<{ taskId: string; sessionId?: string }>(`/api/v1/tasks/${encodeURIComponent(id)}/start-queue/start`, {}, { timeoutMs: 60_000 });
}
