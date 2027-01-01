import { matchParentRef } from '../../../src/lib/id-ref';
import { useState, useEffect, useCallback, useMemo, useRef, startTransition, type Dispatch, type SetStateAction } from 'react';
import { useLeanCallback } from './useLeanCallback';
import { useCommittedRef } from './useCommittedRef';
import { useHeldWhileTyping } from './useHeldWhileTyping';
import { INBOX_PROJECT, READ_MARKER_KEYS, defaultWaitUntil, isInboxProject, projectOrInbox } from '@open-walnut/core';
import { projectGroupKey } from '@/utils/project-display';
import type { Task } from '@open-walnut/core';
import { useEvent } from './useWebSocket';
import { wsClient, type ConnectionState } from '@/api/ws';
import * as tasksApi from '@/api/tasks';
import { withWriteRetry } from '@/api/write-retry';
import { perf } from '@/utils/perf-logger';
import { log } from '@/utils/log';
import { registerPageVital } from '@/utils/page-vitals';
import { scrollLog } from '@/utils/scroll-debug';
import { fetchWithRetry, isRetryableFetchError } from '@/utils/fetch-retry';
import { tasksShallowEqual, mergeFetchedTasks, mergeWindowedRefetch, overlayLaterEdits, changedFields, noteLocalEdits as noteEdits, settleLocalEdits as settleEdits, heldOverEcho, statusOlderThanEdit, mergeVisibleOrder, STATUS_EDIT_WINDOW_MS, RECHECK_BATCH_MS, type LocalEdit } from './task-list-merge';
import { folderRegistryOf, keptFolderMeta, keptLabels, keptSet } from './folder-registry';
import { useHeldState } from './held-state';
import { normalizeTags } from '../../../src/core/tag-model';
import { deletedTaskId } from '../../../src/core/task-deleted-id';
import { markFirstScreen } from '@/utils/after-first-screen';
import { isPluginOnlyTask } from '@open-walnut/org-tree';
import type { UserStatus } from '@open-walnut/user-status';
import { PREDICTION_MS, overPrediction, predictedForPhase, predictedForStart, statusKey, type PredictOptions, type StatusPrediction } from './status-prediction';
import { tasksHeard } from '@/api/task-heard';
import { forThisWindow } from '@/api/test-run';
import { randomId } from '@/utils/random-id';
import { typingBeganAt, typingNow } from '@/utils/typing-now';
import { noteListWriteCame, noteListWriteShown } from '@/utils/list-write-waiting';

/**
 * Optimistic default status for a newly-linked session (before the first
 * session:status-changed event arrives). Avoids the brief "? / ?" flash.
 */
const OPTIMISTIC_STARTING_STATUS = { process_status: 'running' as const };

/**
 * Merge an incoming WS task update with the existing local task,
 * preserving enriched fields (plan_session_status, exec_session_status)
 * that only come from the REST API, not from bus events.
 *
 * If a session slot changed (different ID or cleared), the stale status is dropped.
 * If a brand-new session ID appears, an optimistic in_progress/running default is used
 * so the badge never shows "? / ?".
 */
function mergeTask(existing: Task, incoming: Task): Task {
  // Preserve enriched session_id: REST API backfills it from session records,
  // but WS events send the raw task where session_id may be unset.
  // Don't preserve when the task is completed — applyPhase('COMPLETE') explicitly
  // clears all session slots and we must honor that.
  const completed = incoming.phase === 'COMPLETE' || incoming.status === 'done';
  const mergedSessionId = incoming.session_id ?? (completed ? undefined : existing.session_id);

  return {
    ...incoming,
    session_id: mergedSessionId,
    // Preserve enriched session status only if the slot ID is unchanged.
    // For a newly-linked session (different ID), use an optimistic default
    // so the badge doesn't flash "? / ?" while waiting for session:status-changed.
    session_status: incoming.session_status
      ?? (mergedSessionId && mergedSessionId === existing.session_id
        ? existing.session_status
        : mergedSessionId
          ? OPTIMISTIC_STARTING_STATUS
          : undefined),
    plan_session_status: incoming.plan_session_status
      ?? (incoming.plan_session_id && incoming.plan_session_id === existing.plan_session_id
        ? existing.plan_session_status
        : incoming.plan_session_id
          ? OPTIMISTIC_STARTING_STATUS
          : undefined),
    exec_session_status: incoming.exec_session_status
      ?? (incoming.exec_session_id && incoming.exec_session_id === existing.exec_session_id
        ? existing.exec_session_status
        : incoming.exec_session_id
          ? OPTIMISTIC_STARTING_STATUS
          : undefined),
  };
}

/** Rearrange tasks within ONE project group to match the given ID order.
 *  The Inbox's group is addressed as '' or `Inbox`, and holds rows saying either. */
function applyReorder(tasks: Task[], project: string, taskIds: string[]): Task[] {
  const idOrder = new Map(taskIds.map((id, i) => [id, i]));
  const result = [...tasks];
  const inGroup: Task[] = [];
  const slots: number[] = [];
  const key = projectGroupKey(project);
  for (let i = 0; i < result.length; i++) {
    if (projectGroupKey(result[i].project) === key) {
      inGroup.push(result[i]);
      slots.push(i);
    }
  }
  inGroup.sort((a, b) => (idOrder.get(a.id) ?? 0) - (idOrder.get(b.id) ?? 0));
  for (let i = 0; i < slots.length; i++) {
    result[slots[i]] = inGroup[i];
  }
  return result;
}


/** The echo key of a reorder in one project group: one key for the Inbox, however it is named. */
function reorderEcho(project: string): string {
  return `reorder:${projectGroupKey(project)}`;
}

// ── Optimistic prediction functions ──

/** Clear session slots and the read marker — mirrors server applyPhase('COMPLETE').
 *  The marker must go too, or a completed task keeps its dot alive. */
function clearSessionSlots(t: Task): Task {
  return {
    ...t,
    session_id: undefined,
    plan_session_id: undefined,
    exec_session_id: undefined,
    session_status: undefined,
    plan_session_status: undefined,
    exec_session_status: undefined,
    unread: undefined,
  };
}

function applyToggleComplete(tasks: Task[], id: string): Task[] {
  const now = new Date().toISOString();
  return tasks.map(t => {
    if (t.id !== id) return t;
    const completing = t.status !== 'done';
    const base = completing ? clearSessionSlots(t) : t;
    return {
      ...base,
      status: completing ? 'done' as const : 'todo' as const,
      phase: completing ? 'COMPLETE' : 'TODO',
      completed_at: completing ? now : undefined,
      updated_at: now,
    };
  });
}

/** A caller that words a refused write itself (the Board's toast): the store reports nothing. */
export interface WriteReport {
  onError?: (err: Error) => void;
}

/** How a row read by ids lands (resyncTasks). */
interface ResyncOpts {
  /** Leave a row the page wrote again after the read left as it is, its edits kept. */
  keepLaterEdits?: boolean;
}

/** One change's share of a prediction: how to make it again over the status under it. */
interface PredictionLayer {
  token: number;
  make: (row: Task) => UserStatus | undefined;
  /** True while more writes behind it are still out: a server status re-bases it. */
  live?: () => boolean;
  /** True for a server row that has not caught up with the change yet, though its status moved
   *  (an answer still on its way to the session): the prediction is made again over it. */
  holds?: (row: Task) => boolean;
}

/**
 * A prediction as the store keeps it: the server's last word (`base`), one layer per change
 * still predicted on the row, oldest first, and what they read together (`predicted`). A refused
 * write takes back only its own layer: the others are made again over the base (two threads
 * acted on, the second refused, keeps the first's count).
 */
interface StandingPrediction extends StatusPrediction {
  layers: PredictionLayer[];
  /** performance.now() when made: a list read that left earlier never answers it. */
  madeAt: number;
  timer: ReturnType<typeof setTimeout>;
}

/** What the layers read over `over` (a row carrying the status they build on). */
function remakePrediction(p: StandingPrediction, over: Task): UserStatus | undefined {
  let row = over;
  for (const layer of p.layers) row = { ...row, user_status: layer.make(row) } as Task;
  return row.user_status;
}

/** Map phases to their corresponding task status (WAITING is a To Do bucket, as on the server). */
function phaseToStatus(phase: string): 'done' | 'todo' | 'in_progress' {
  if (phase === 'COMPLETE') return 'done';
  if (phase === 'TODO' || phase === 'WAITING') return 'todo';
  return 'in_progress';
}

function applyPhaseChange(tasks: Task[], id: string, phase: string): Task[] {
  return applyPhaseChangeMany(tasks, new Set([id]), phase);
}

/** Multi-id form of applyPhaseChange — one pass for a whole multi-select batch, so
 *  every selected row flips in the SAME frame (a per-id map() per task would make
 *  the rows complete one-by-one and stagger the 3s vanish animation). */
function applyPhaseChangeMany(tasks: Task[], ids: Set<string>, phase: string): Task[] {
  const now = new Date().toISOString();
  const completing = phase === 'COMPLETE';
  const status = phaseToStatus(phase);
  return tasks.map((t): Task => {
    if (!ids.has(t.id)) return t;
    const base = completing ? clearSessionSlots(t) : t;
    // Mirrors the server (applyPhase + updateTask): wait_until belongs to WAITING
    // alone, so any move out of it drops the clock, and a move INTO it with no
    // clock named gets the default one. The write's own task:updated echo is
    // swallowed by the phase echo guard, so without this the row kept saying
    // "until Fri 9:00" after the change (or never learned the default).
    const clock = waitClockPatch(t, phase, undefined);
    return { ...base, ...clock, ...phaseStamp(t, phase, now), status, completed_at: completing ? now : undefined, updated_at: now };
  });
}

/** `phase_changed_at` moves with the phase, as the server stamps it (the list's
 *  "just parked" grace reads it the way the completion grace reads completed_at). */
function phaseStamp(t: Task, phase: string, now: string): Pick<Task, 'phase' | 'phase_changed_at'> {
  return { phase: phase as Task['phase'], phase_changed_at: t.phase === phase ? t.phase_changed_at : now };
}

/**
 * The wait_until a phase write lands on, mirroring task-manager.updateTask:
 * only a WAITING task keeps one; a task entering WAITING with none named gets
 * `defaultWaitUntil()`; '' names "no clock" on purpose; a task already waiting
 * keeps its clock unless the write names one.
 */
function waitClockPatch(t: Task, phase: string | undefined, named: unknown): { wait_until: string | undefined } {
  const nextPhase = phase ?? t.phase;
  if (nextPhase !== 'WAITING') return { wait_until: undefined };
  if (named !== undefined) return { wait_until: typeof named === 'string' && named ? named : undefined };
  if (t.phase !== 'WAITING') return { wait_until: defaultWaitUntil() };
  return { wait_until: t.wait_until };
}

/** Only spread direct-value task fields for optimistic update (not instruction fields like add_tags). */
const OPTIMISTIC_FIELDS = new Set([
  'title', 'status', 'phase', 'priority', 'project',
  'due_date', 'start_date', 'end_date', 'unread', 'parent_task_id',
  'wait_until', 'watched_at', 'background_at', 'threads_on', 'threads_only', 'pure_leader', 'director',
]);

/** Tag INSTRUCTION fields: they carry no value to spread, so the resulting
 *  `tags` array is computed per row by applyTagInstructions. */
const TAG_INSTRUCTION_FIELDS = new Set(['add_tags', 'remove_tags', 'set_tags']);

/** The tag instructions an update may carry (see UpdateTaskInput). */
export interface TagInstructions {
  add_tags?: string[];
  remove_tags?: string[];
  set_tags?: string[];
}

/** `sprint:<name>` is a convention tag the server redirects into the sprint column. */
const SPRINT_TAG_PREFIX = 'sprint:';

/**
 * What a tag-instruction update lands on for ONE row — mirrors task-manager's
 * applyUpdates step for step: `sprint:<name>` tags are intercepted into the
 * sprint column (last one wins; removing one clears it) and never reach the tag
 * list, `set_tags` replaces, otherwise add unions and remove filters, and an
 * empty result clears `tags` rather than storing [].
 *
 * Returns ONLY the fields the instructions touched, so a caller can spread it
 * over a row without inventing values it never asked to change.
 */
export function applyTagInstructions(
  task: { tags?: string[]; sprint?: string },
  updates: TagInstructions,
): { tags?: string[]; sprint?: string } {
  let sprint = task.sprint;
  let sprintTouched = false;
  const splitSprintTags = (
    list: string[] | undefined,
    onSprintTag: (name: string) => void,
  ): string[] | undefined => {
    if (!list) return undefined;
    const plain: string[] = [];
    for (const tag of list) {
      if (tag.startsWith(SPRINT_TAG_PREFIX)) onSprintTag(tag.slice(SPRINT_TAG_PREFIX.length));
      else plain.push(tag);
    }
    return plain;
  };
  const setSprint = (name: string) => { sprint = name || undefined; sprintTouched = true; };
  const added = splitSprintTags(updates.add_tags, setSprint);
  const replaced = splitSprintTags(updates.set_tags, setSprint);
  const removed = splitSprintTags(updates.remove_tags, () => { sprint = undefined; sprintTouched = true; });

  // In stored form, as the server writes them (src/core/tag-model.ts): `oncall` is `label:oncall`.
  let tags = task.tags;
  let tagsTouched = false;
  if (replaced !== undefined) {
    tags = normalizeTags(replaced);
    tagsTouched = true;
  } else {
    if (added?.length) { tags = [...new Set([...normalizeTags(tags), ...normalizeTags(added)])]; tagsTouched = true; }
    if (removed?.length) {
      const drop = new Set([...removed, ...normalizeTags(removed)]);
      tags = (tags ?? []).filter((t) => !drop.has(t));
      tagsTouched = true;
    }
  }
  const patch: { tags?: string[]; sprint?: string } = {};
  if (tagsTouched) patch.tags = tags && tags.length > 0 ? tags : undefined;
  if (sprintTouched) patch.sprint = sprint;
  return patch;
}

/**
 * The optimistic patch for a plugin-declared field write — mirrors the server's
 * setPluginTaskField: a `coreField` lands on that core column, anything else on
 * `ext.<pluginId>.<key>`, and a cleared value DELETES the ext key rather than
 * storing an empty string.
 *
 * `base` must be the RICHEST copy of the row the caller has: the home list
 * payload (`fields=list`) omits `ext` entirely, so patching a list row from
 * itself would drop every other key that plugin stores.
 */
export function applyPluginFieldPatch(
  base: { sprint?: string; ext?: Record<string, unknown> },
  field: tasksApi.PluginFieldRef,
  value: string | null,
): Partial<Task> {
  if (field.coreField === 'sprint') return { sprint: value || undefined };
  const prev = (base.ext?.[field.pluginId] ?? {}) as Record<string, unknown>;
  const next = { ...prev };
  if (value === null || value === '') delete next[field.key];
  else next[field.key] = value;
  return { ext: { ...base.ext, [field.pluginId]: next } };
}

function applyFieldUpdate(tasks: Task[], id: string, updates: Record<string, unknown>): Task[] {
  const now = new Date().toISOString();
  const filtered: Record<string, unknown> = {};
  for (const key of Object.keys(updates)) {
    if (OPTIMISTIC_FIELDS.has(key)) filtered[key] = updates[key];
  }
  const hasTagInstruction = Object.keys(updates).some((k) => TAG_INSTRUCTION_FIELDS.has(k));
  // The read marker (`unread`) is not content. Clearing it on focus must NOT
  // bump updated_at, or the task jumps to the top of an
  // updated_at-sorted list seconds after the user merely selects it. Mirror
  // task-manager.updateTask (same READ_MARKER_KEYS list).
  const changedKeys = Object.keys(updates).filter((k) => updates[k] !== undefined);
  const onlyReadMarker = changedKeys.length > 0 && changedKeys.every((k) => READ_MARKER_KEYS.includes(k));
  return tasks.map(t => {
    if (t.id !== id) return t;
    const tagPatch = hasTagInstruction ? applyTagInstructions(t, updates as TagInstructions) : undefined;
    const next = { ...t, ...filtered, ...tagPatch };
    // Mirrors task-manager: '' stops watching and the row holds no watched_at at all.
    if ('watched_at' in filtered && !filtered.watched_at) delete next.watched_at;
    // Mirrors task-director: 'auto' (or null) stores no choice.
    if ('director' in filtered && filtered.director !== 'yes' && filtered.director !== 'no') delete next.director;
    // Mirrors task-manager: Background and Watching hold a task one at a time, '' takes it out.
    if (filtered.watched_at && !('background_at' in filtered)) delete next.background_at;
    if ('background_at' in filtered) {
      if (!filtered.background_at) delete next.background_at;
      else if (!filtered.watched_at) delete next.watched_at;
    }
    // Mirrors task-manager: only a WAITING task keeps a wait_until, a move into
    // WAITING with none named gets the default, '' names "no clock".
    if ('wait_until' in filtered || 'phase' in filtered) {
      const phase = typeof filtered.phase === 'string' ? filtered.phase : undefined;
      Object.assign(next, waitClockPatch(t, phase, filtered.wait_until));
      if (phase !== undefined) Object.assign(next, phaseStamp(t, phase, now));
    }
    return onlyReadMarker ? next : { ...next, updated_at: now };
  });
}

// ── Retry helper: withWriteRetry (@/api/write-retry), one op id per user action across its attempts ──

/** How long (ms) an operation error banner stays visible before auto-dismissing. */
const OPERATION_ERROR_TIMEOUT_MS = 6000;

/**
 * Side-effect hooks for create(), fired in the SAME synchronous block as the
 * matching tasks state mutation so a caller (e.g. quick-add-to-focus) can keep
 * its own optimistic UI (Focus tier) in lockstep with no perceptible gap:
 *   - onOptimistic(tempId): right after the temp task is inserted
 *   - onReconcile(tempId, realId): right after the server task replaces the temp one
 *   - onError(tempId): after the temp task is rolled back on failure
 */
export interface CreateHooks {
  onOptimistic?: (tempId: string) => void;
  onReconcile?: (tempId: string, realId: string) => void;
  onError?: (tempId: string) => void;
}

interface UseTasksReturn {
  tasks: Task[];
  /**
   * The list as it is held here, every write in it: for a write or a check that works from the
   * whole list (a new order, the next pin's place, whether a task exists). `tasks` is what the
   * page shows and can be up to a typing burst older (useHeldWhileTyping.ts); never draw from
   * this one, it tells nobody when it changes.
   */
  liveTasks: () => Task[];
  /** How many of this page's own writes the list holds. A holder of the list lets it through
   *  when this moves (TasksHeldWhileAway). */
  ownWrites: number;
  loading: boolean;
  refreshing: boolean;
  /** Completed tasks older than the recent window that are not in `tasks` yet (0 once all are
   *  loaded). The count of the list `tasks` shows: held with it while the person types. */
  completedHidden: number;
  /**
   * Load the whole archive (every completed task) and keep loading it on later
   * refetches. Surfaces that show completed rows call this when they start to:
   * Show completed, the COMPLETE phase filter, search, the /tasks Done chip.
   */
  ensureAllTasks: () => void;
  error: string | null;
  operationError: string | null;
  clearOperationError: () => void;
  showOperationError: (msg: string) => void;
  refetch: () => void;
  create: (input: tasksApi.CreateTaskInput, hooks?: CreateHooks) => Promise<Task>;
  update: (id: string, updates: tasksApi.UpdateTaskInput) => Promise<boolean>;
  /** The other side of what the caller's row showed (`drawnDone`). A row already there writes nothing. */
  toggleComplete: (id: string, drawnDone: boolean) => Promise<boolean>;
  /** Close the task (never a toggle: a task already closed stays closed). */
  complete: (id: string, opts?: WriteReport) => Promise<boolean>;
  setPhase: (id: string, phase: string, opts?: { undoOf?: string; unread?: boolean } & WriteReport) => Promise<boolean>;
  /** Reorder within ONE project group. `project: ''` = Inbox. `drawnIds`: its rows in their new
   *  order, as the caller drew them; a row of the group the caller did not draw keeps its slot. */
  reorder: (project: string, drawnIds: string[]) => void;
  /** Move a task to another project ('' = Inbox), optionally next to a sibling. */
  moveTask: (taskId: string, project: string, insertNearTaskId?: string) => void;
  reparentTask: (taskId: string, newParentId: string | null, opts?: { insertAfterId?: string }) => void;
  /**
   * Rearrange the local tasks array so the given IDs stand in the given order, in the slots they
   * hold now; a task not in the list keeps its slot. Local-only (no backend sync).
   * Used by manual-sort auto-switch so the display doesn't reshuffle across sort modes.
   */
  bakeOrder: (drawnIds: string[]) => void;
  /** Optimistic remove + DELETE. `force` deletes past the active-session /
   *  active-children guard. Resolves TRUE when the server accepted it (never
   *  rejects — a failure shows the banner and refetches server truth). */
  deleteTask: (id: string, opts?: { force?: boolean }) => Promise<boolean>;
  /** Hide rows from every reader without touching the server (a delete that can still be
   *  undone: undo/TaskUndoContext.tsx). Refetches and echoes keep them hidden. */
  hideTasks: (ids: string[]) => void;
  unhideTasks: (ids: string[]) => void;
  /**
   * Write a plugin-declared task field (manifest `taskFields`) optimistically.
   * `donor` is the caller's richest copy of the row — the list payload omits
   * `ext`, so without it a write would drop that plugin's other keys.
   */
  setPluginField: (
    id: string,
    field: tasksApi.PluginFieldRef,
    value: string | null,
    donor?: { sprint?: string; ext?: Record<string, unknown> },
  ) => void;
  /** setPluginField on many tasks (a folder's or project's Sprint row): one optimistic pass, one request, partial success. */
  batchSetPluginField: (ids: string[], field: tasksApi.PluginFieldRef, value: string | null) => Promise<tasksApi.BatchTaskOutcome[]>;
  /**
   * Multi-select batch ops — ONE API round-trip + one optimistic setTasks pass for
   * the whole selection (a per-task fan-out would rewrite the store N times and
   * flicker the list row by row). Both are partial-success: they resolve with the
   * per-task `failed` list so the caller can warn without voiding the successes.
   */
  batchSetPhase: (ids: string[], phase: string) => Promise<tasksApi.BatchTaskOutcome[]>;
  batchDelete: (ids: string[], opts?: { force?: boolean }) => Promise<tasksApi.BatchTaskOutcome[]>;
  /**
   * Local-only batch patch (no API call, no echo guard) — one setTasks pass for
   * all entries. Used by optimistic flows that own their persistence (Focus Bar
   * pin/tier/reorder). Unknown ids are skipped. With `pending`, the patch wins over
   * every list read and echo until the returned settle runs: pass it when the
   * caller's own write is still out, and settle when it is answered.
   */
  patchTasksLocal: (patches: Record<string, Partial<Task>>, opts?: { pending?: boolean; server?: boolean }) => () => void;
  /** Show the status a change will derive to, now, on every surface, until the server's own
   *  arrives (status-prediction.ts). `make` gets the row as drawn. Returns the undo for a
   *  write the server refused. */
  predictStatus: (id: string, make: (row: Task) => UserStatus | undefined, opts?: PredictOptions) => () => void;
  /** Suppress the next WS echo for a key (e.g. `update:<id>`) — pair with own API call. */
  guardEcho: (key: string) => void;
  /** Folder name registry: group_id → label. */
  taskGroups: Record<string, string>;
  /** Set of group_ids currently hidden from the Focus (pinned) area. */
  hiddenGroups: Set<string>;
  /** Folder metadata: group_id → owning project / parent / live member count.
   *  Includes EMPTY folders (0 members) — they render as droppable rows. */
  folderMeta: Record<string, FolderMeta>;
  /** Create a folder from ≥2 same-project task ids (label AI-generated if omitted).
   *  `moveInto` (the first task's project): the others move there first. */
  groupTasks: (taskIds: string[], label?: string, opts?: { moveInto?: string }) => void;
  /** Add task(s) to an existing folder (used by drag-onto-a-foldered-task).
   *  `moveInto` (the folder's project): tasks from elsewhere move in as they join.
   *  `after`: the caller's own write (a drop's pin order) that must land first. */
  addToGroup: (groupId: string, taskIds: string[], opts?: { moveInto?: string; after?: PromiseLike<unknown> }) => void;
  /** Take task(s) out of their folder (they fall back to the project in place). */
  ungroupTasks: (taskIds: string[]) => void;
  /** Rename a folder. */
  renameGroup: (groupId: string, label: string) => void;
  /** Show/hide a folder in the Focus (pinned) area (membership untouched). */
  setGroupHidden: (groupId: string, hidden: boolean) => void;
  /** Create an EMPTY folder under a project ('' = Inbox), optionally nested. */
  createFolder: (label: string, project: string, parentId?: string) => void;
  /** Delete a folder: members fall back in place, child folders re-parent. */
  deleteFolder: (groupId: string) => void;
  /** Move a folder in the nesting tree (null = top-level). */
  setFolderParent: (groupId: string, parentId: string | null) => void;
  /** Move a folder to another project ('' = Inbox): subfolders + members come
   *  along. Resolves TRUE when the server accepted the move (callers use that to
   *  register the destination project locally), FALSE on failure or when a move
   *  for this folder is already in flight. Never rejects. */
  moveFolderToProject: (groupId: string, project: string) => Promise<boolean>;
}

export interface FolderMeta {
  project: string;
  parent_id?: string;
  memberCount: number;
}

/** `rootId` and every folder under it, by the registry's parent links. */
export function folderSubtreeIds(rootId: string, meta: Record<string, FolderMeta>): Set<string> {
  const out = new Set([rootId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [gid, m] of Object.entries(meta)) {
      if (m.parent_id && out.has(m.parent_id) && !out.has(gid)) { out.add(gid); grew = true; }
    }
  }
  return out;
}

/** How long a loaded archive is kept as it is before a refetch brings the whole list again. */
const ARCHIVE_REFRESH_MS = 30 * 60_000;

/** The list with every write in it, in the order they came, how many of them were this page's
 *  own, and how many completed rows the last list read left out of it. One state: a write that
 *  leaves the list as it is counts for nothing (it used to let go of everything a hold kept back,
 *  review r1 N3), the count of own writes moves in the draw that brings its rows, and the count of
 *  rows left out is written with the list it counts, so the two are never on show apart (review
 *  r4 S2: a state of its own, it was set ahead of its list, and a key typed in between left the
 *  old list on show with the new count for the whole burst). */
interface ListStore { list: Task[]; own: number; completedHidden: number }
type ListUpdate = (prev: Task[]) => Task[];

/** The list's writers. Module level: their scope holds the state's setter, never a render.
 *  A known limit (review r2 R2-5): an own write that leaves the list as it is counts for nothing,
 *  so when the list on screen is older than this one and the write only repeats what the server
 *  already did (an Unpin of a row unpinned while he typed), the row on screen stays as it was until
 *  the typing ends. A press of the pointer ends it a frame later; it lasts a whole burst only for
 *  an act made from a key the box keeps. Three writes ask for the list to show whatever they wrote
 *  (showNow): toggleComplete, hideTasks and unhideTasks. */
function listWriters(setStore: Dispatch<SetStateAction<ListStore>>) {
  // `completedHidden`: only a list read gives one, for the list it brings.
  const writer = (own: 0 | 1) => (update: ListUpdate, completedHidden?: number): void => setStore((s) => {
    const list = update(s.list);
    const hidden = completedHidden ?? s.completedHidden;
    if (list === s.list && hidden === s.completedHidden) return s;
    return { list, own: list === s.list ? s.own : s.own + own, completedHidden: hidden };
  });
  return {
    /** What the server sent, and what a timer does on its own (a recheck, a prediction that ran
     *  out): it may wait for the person's typing to end (useHeldWhileTyping.ts). */
    setServerList: writer(0),
    /** What the person did here: counted, so it shows at once through a hold. */
    setTasks: writer(1),
    /** Nothing to write, yet what the list holds shows now: he acted on a row the list already
     *  holds as he wants it. */
    showNow: (): void => setStore((s) => ({ ...s, own: s.own + 1 })),
  };
}

/** Whether a row already holds every value of a patch. */
function patchHeld(t: Task, patch: Partial<Task>): boolean {
  const row = t as unknown as Record<string, unknown>;
  return Object.entries(patch).every(([field, value]) => Object.is(row[field], value));
}

/** A row as its ring draws it: done or not. */
const rowDone = (t: Task) => t.status === 'done';

/** A task an event brought, as this window has it; what it asks him is told first, whatever becomes of the event (api/task-heard.ts). */
const heardHere = (raw: Task): Task => { const task = forThisWindow(raw); tasksHeard([task]); return task; };

const withoutHidden = (list: Task[], hidden: ReadonlySet<string>) => (hidden.size === 0 ? list : list.filter((t) => !hidden.has(t.id)));

export function useTasks(filter?: tasksApi.TaskQuery): UseTasksReturn {
  const [store, setStore] = useState<ListStore>({ list: [], own: 0, completedHidden: 0 });
  const { list: allTasks, own: ownWrites } = store;
  const { setServerList, setTasks, showNow } = useState(() => listWriters(setStore))[0];
  // What the page shows of it: while the person types, the server's writes wait for a pause, so a
  // key never draws the list's readers again (useHeldWhileTyping.ts). The page's own writes show
  // at once, with everything that came before them; the list still on its first load is not held.
  const [loading, setLoading] = useState(true);
  // The whole store is held as one: the list, and the count of completed rows its read left out.
  // The task search asks for the whole archive with its first words (ensureAllTasks) and the
  // answer comes while he still types them: shown as it came, apart from its list, that count
  // made the task context a new value between two keys, and Home drew twice (2026-12-18, the
  // typing spec's sweep in a browser).
  const { list: shownTasks, completedHidden: shownCompletedHidden } = useHeldWhileTyping(store, ownWrites, !loading);
  // Rows held back while their delete can still be undone. Every reader sees `shownRows` (the
  // hook's `tasks`); the writes below keep working on the full list. The list on screen is read
  // only here, while drawing: nothing that runs later (a write, an effect, a timer) works from it
  // (tests/web/list-writes-registry.test.ts).
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(() => new Set());
  const shownRows = useMemo(() => withoutHidden(shownTasks, hiddenIds), [shownTasks, hiddenIds]);
  // The same rows of the list as it is held here, for a write that works from the whole list
  // (`liveTasks`): the one on screen can be up to a typing burst older.
  const liveRows = useMemo(() => (shownTasks === allTasks ? shownRows : withoutHidden(allTasks, hiddenIds)), [allTasks, shownTasks, shownRows, hiddenIds]);
  // The folder registry. An unchanged re-read keeps the objects held (each is a value of the task
  // context: folder-registry.ts) and is no call at all: a setter handed a function that gave the
  // held value back left one call in each queue after every socket connect (held-state.ts). A write
  // builds on the ref, which is what was last written, drawn or not.
  const [taskGroups, taskGroupsNow, setTaskGroups] = useHeldState<Record<string, string>>({}, keptLabels);
  const [hiddenGroups, hiddenGroupsNow, setHiddenGroups] = useHeldState<Set<string>>(() => new Set(), keptSet);
  const [folderMeta, folderMetaNow, setFolderMeta] = useHeldState<Record<string, FolderMeta>>({}, keptFolderMeta);
  const [refreshing, setRefreshing] = useState(false);
  // Once a surface asks for the archive every later list fetch is the whole
  // list, so a refetch can keep dropping rows the answer no longer carries.
  const wantAllTasks = useRef(false);
  // When the whole archive last came (-Infinity: never). Until it is ARCHIVE_REFRESH_MS old, refetches
  // ask for the recent window only and keep the archive rows they hold (mergeWindowedRefetch);
  // after that the next refetch brings the whole list again, so an archive row deleted or
  // edited while the page was away is put right at most that late.
  const archiveAt = useRef(-Infinity);
  const [error, setError] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const opErrorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchGeneration = useRef(0);
  /** When the current list request left the admission queue (`at: null` = still
   *  queued). The post-connect refetch compares it with `wsConnectedAt`. */
  const listDispatch = useRef<{ generation: number; at: number | null } | null>(null);
  /** Last time the socket reached 'connected' (performance.now clock). A hook that
   *  mounts with the socket already up counts its mount as the connect: its own
   *  first request leaves after that. */
  const wsConnectedAt = useRef<number | null>(wsClient.state === 'connected' ? performance.now() : null);
  // Server events newer than an in-flight snapshot must survive its eventual merge.
  /** A write was refused and the whole list is read again for it: the answer that lands next is
   *  the page's own (refetch). Stays set until a list answer lands, whichever read brought it, or
   *  until the read fails for good: left set then, it made the next answer, minutes later and for
   *  another reason, a write of the page's own, shown in the middle of his typing (review r3 S2). */
  const rereadOwn = useRef(false);
  const retainedAtGen = useRef(new Map<string, number>());
  const retainServerTask = (id: string) => { retainedAtGen.current.set(id, fetchGeneration.current); };
  // The row object a retained task's latest server event left in the store: on an
  // equal updated_at it outranks the snapshot (mergeFetchedTasks), unless an
  // optimistic write replaced it since.
  const eventRowOf = useRef(new Map<string, Task>());
  // A write another client or an agent made, from the socket: drawn as a transition, so React renders
  // it in slices a key press or a paint can get between. 2026-12-08: one unrelated task write on /org
  // was a single 306 to 343 ms render (Chromium, 4x CPU throttle, 1,169 tasks); the Mac logged 768
  // main-thread blocks of 250 to 500 ms in two days. This page's own writes stay immediate.
  // A transition another update keeps interrupting may wait (React draws it whole after about 5 s):
  // a write drawn a second or more after it came says so, with how late (real use reads it).
  // Only a write that changes the list counts: most status writes change nothing (the list stays
  // the same array, nothing is drawn), and the first version of this line counted their wait until
  // the next real change as lateness (2026-12-08: 114 "late" lines, p50 1.7 s).
  const setTasksFromServer = (update: (prev: Task[]) => Task[]): void => {
    // A hidden page draws nothing until shown: its wait is the hiding, not lateness.
    const at = typeof document !== 'undefined' && document.visibilityState === 'hidden' ? Infinity : performance.now();
    const typed = typingNow();
    startTransition(() => {
      setServerList((prev) => {
        const next = update(prev);
        if (next !== prev && at !== Infinity && (serverWriteAt.current === null || at < serverWriteAt.current)) { serverWriteAt.current = at; serverWriteTyped.current = typed; noteListWriteCame(at); }
        return next;
      });
    });
  };
  const noteEventRow = (rows: Task[], row: Task): Task[] => {
    eventRowOf.current.set(row.id, row);
    return rows;
  };
  // Optimistic fields written after the current list request left (performance.now
  // clock): its answer was read before them, so the merge lays them back over it. A
  // refetch that left just before a second drag drop used to land after it and draw
  // that card back where it came from for a moment, then in the right folder at the
  // wrong place, then right. A `pending` edit (its write not answered yet) also wins
  // over a server echo: a drop's tier write is answered, and echoed, before its folder
  // write goes out, and that echo drew the card outside the folder for a moment.
  const localEdits = useRef(new Map<string, LocalEdit>());
  // The row a held edit was made on, for a task the list did not hold yet (holdOptimistic).
  const heldRows = useRef(new Map<string, Task>());
  // The list as last committed, for a write that has to know a row's fields up front.
  const tasksNow = useCommittedRef(allTasks);
  // The same without the rows held back for an Undo, for the page's writes (liveTasks).
  const liveRowsNow = useCommittedRef(liveRows);
  const hiddenNow = useCommittedRef(hiddenIds);
  const liveTasks = useLeanCallback(() => liveRowsNow.current, []);
  // When the oldest socket write not yet drawn came (setTasksFromServer), for the late-draw line.
  const serverWriteAt = useRef<number | null>(null);
  /** Whether he was typing the moment that write came (the quiet second after his last key counts). */
  const serverWriteTyped = useRef(false);
  // Drawn: on the list the page shows. A write that came while he typed is not late: it was held
  // on purpose, for at most the typing's bound. One that came with nobody typing is late by how
  // long it then waited with nobody typing: until it was drawn, or until a burst that began after
  // it took it over. A key that came later no longer hides that wait (until 2026-12-18 any key
  // after the write did, review r1 N10: real use reads this line to find such draws).
  useEffect(() => {
    const at = serverWriteAt.current;
    if (at === null) return;
    serverWriteAt.current = null;
    noteListWriteShown();
    const began = typingBeganAt();
    const lateMs = Math.round((began > at ? began : performance.now()) - at);
    if (lateMs >= 1000 && !serverWriteTyped.current && document.visibilityState === 'visible') log.warn('tasks', 'socket task write drawn late', { lateMs });
  }, [shownTasks]);
  // Every write says what its rows held before it (`befores`, LocalEdit.before): a status the
  // server derived for the row from before the write is told apart by it (statusOlderThanEdit).
  // Guard: tests/web/optimistic-edit-before-guard.test.ts.
  const noteLocalEdits = (patches: Record<string, Partial<Task>>, pending: boolean, befores: Record<string, Partial<Task>>) => {
    noteEdits(localEdits.current, patches, pending, performance.now(), befores);
  };
  /** What each patched row held in the patched fields just before the write, from the list as last
   *  committed; a row the list does not hold has none. */
  const beforesOf = (patches: Record<string, Partial<Task>>): Record<string, Partial<Task>> => {
    const out: Record<string, Partial<Task>> = {};
    for (const t of tasksNow.current) {
      const fields = patches[t.id];
      if (!fields) continue;
      const row = t as unknown as Record<string, unknown>;
      out[t.id] = Object.fromEntries(Object.keys(fields).map((k) => [k, row[k]])) as Partial<Task>;
    }
    return out;
  };
  // A server status held out as older than the page's own write (statusOlderThanEdit) is not the
  // last word: once the edit's window is over the row is read again, so a status another device or
  // the server wrote meanwhile, which the window could not tell apart, is drawn after all.
  // A row that takes a server status as it comes afterwards needs no read: that status is newer
  // than the one held out (recheckDone). Rows due within RECHECK_BATCH_MS of each other are read
  // in one request, so a run of keyboard edits costs one read, not one per row (2026-12-14 review:
  // the echo of every phase or date write held its status out and scheduled a read of its own).
  const recheckDue = useRef(new Map<string, number>());
  const recheckTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resyncRef = useRef<(ids: readonly string[], opts?: ResyncOpts) => void>(() => {});
  const armRechecks = () => {
    if (recheckTimer.current) clearTimeout(recheckTimer.current);
    recheckTimer.current = null;
    const dues = [...recheckDue.current.values()];
    if (dues.length === 0) return;
    const first = Math.min(...dues);
    const last = Math.max(...dues.filter((due) => due <= first + RECHECK_BATCH_MS));
    recheckTimer.current = setTimeout(fireRechecks, Math.max(0, last - performance.now()));
  };
  const fireRechecks = () => {
    recheckTimer.current = null;
    const now = performance.now();
    const ready: string[] = [];
    for (const [id, due] of recheckDue.current) {
      if (due > now) continue;
      const e = localEdits.current.get(id);
      if (e && (e.pending || now - (e.settledAt ?? e.at) < STATUS_EDIT_WINDOW_MS)) {
        recheckDue.current.set(id, now + STATUS_EDIT_WINDOW_MS);
        continue;
      }
      recheckDue.current.delete(id);
      ready.push(id);
    }
    if (ready.length > 0) resyncRef.current(ready, { keepLaterEdits: true });
    armRechecks();
  };
  const recheckWhenEditEnds = (id: string) => {
    recheckDue.current.set(id, performance.now() + STATUS_EDIT_WINDOW_MS);
    armRechecks();
  };
  /** A server row was merged with its status not held out: a status it carries (not the page's
   *  prediction laid over it) is the server's newest, so the row's pending read is dropped. */
  const recheckDone = (task: Task) => {
    if (!task.user_status || predictions.current.has(task.id) || !recheckDue.current.delete(task.id)) return;
    armRechecks();
  };
  useEffect(() => () => { if (recheckTimer.current) clearTimeout(recheckTimer.current); }, []);
  const settleLocalEdits = (ids: readonly string[]) => {
    settleEdits(localEdits.current, ids, performance.now());
  };
  // A one-row optimistic write (a rename, a complete, a phase) held as a pending edit
  // until it is answered: a list answer read before the write landed would draw the old
  // values back, and the write's own echo, eaten by guardEcho, would never correct them
  // (2026-10-17: a rename on a host replica, whose list read is answered while its write
  // waits on the host's journal, showed the old title until the next refetch). Returns
  // the settle to call once, when the write is answered or fails. `base`: the caller's copy of a
  // row the list does not hold yet (its first answer still on the way), so that answer, read
  // before the write, is laid under the edit too. Every later write for that id builds on the
  // row the edit holds (`heldRows`), so it replaces the held fields even when it names no row
  // itself (an Undo of that Complete, also made before the list came: 2026-11-10 review); a
  // write that cannot read its row at all drops the held edit rather than leave it in force.
  // The statuses this page predicted, until the server derives each again (status-prediction.ts).
  const predictions = useRef(new Map<string, StandingPrediction>());
  const predictionSeq = useRef(0);
  useEffect(() => () => { for (const p of predictions.current.values()) clearTimeout(p.timer); }, []);
  /**
   * A row the server sent, with a standing prediction laid over a status it has not derived
   * again. `sentAt` (performance.now): when a list read left; one that left before the
   * prediction was made carries an older status, which is never the server's answer to it.
   */
  const drawn = (task: Task, sentAt?: number): Task => {
    const p = predictions.current.get(task.id);
    if (!p) return task;
    if (sentAt !== undefined && sentAt < p.madeAt) return { ...task, user_status: p.predicted } as Task;
    const seen = overPrediction(task, predictions.current);
    if (!seen.answered) return seen.task;
    // More writes of the same kind are still out (a second thread acted on), or the server's
    // row has not caught up with the change yet: the server's status is the new base, and the
    // prediction is made again over it, not dropped.
    if (p.layers.some((l) => l.live?.() || l.holds?.(task))) {
      const again = remakePrediction(p, task);
      if (statusKey(again) !== statusKey(task.user_status)) {
        p.base = statusKey(task.user_status);
        p.predicted = again;
        return { ...task, user_status: again } as Task;
      }
    }
    clearTimeout(p.timer);
    predictions.current.delete(task.id);
    return seen.task;
  };
  const holdOptimistic = (id: string, apply: (rows: Task[]) => Task[], base?: Task): (() => void) => {
    const listed = tasksNow.current.find((t) => t.id === id);
    const held = !listed && localEdits.current.has(id) ? heldRows.current.get(id) : undefined;
    const current = listed ?? held ?? (base?.id === id ? base : undefined);
    if (!current) {
      localEdits.current.delete(id);
      heldRows.current.delete(id);
      return () => {};
    }
    const next = apply([current]).find((t) => t.id === id);
    if (!listed && next) heldRows.current.set(id, next);
    else heldRows.current.delete(id);
    const fields = next ? changedFields(current, next) : {};
    if (Object.keys(fields).length === 0) return () => {};
    const before = Object.fromEntries(Object.keys(fields).map((k) => [k, (current as unknown as Record<string, unknown>)[k]])) as Partial<Task>;
    noteLocalEdits({ [id]: fields }, true, { [id]: before });
    let settled = false;
    return () => { if (!settled) { settled = true; settleLocalEdits([id]); } };
  };
  // True once the first fetch has populated the list — gates the loading spinner so
  // later background re-syncs (WS / post-mutation) don't blank the list into a spinner.
  const hasLoadedRef = useRef(false);

  // Refresh the group-name registry (group_id → label). Cheap, separate from
  // the task list; called on initial load, on every WS connect, and whenever
  // groups change.
  //
  // The registry is the ONLY source of a folder's name (membership rides on
  // task.group_id, which the list fetch carries), so a lost answer here renders
  // every folder as a bare icon + count. This used to be one attempt with the
  // error swallowed: when it died at boot (2026-09-17, rejected by the
  // connection queue during a server stall) the names stayed blank until a
  // manual reload while the task list, which retries, recovered on its own.
  // Now it retries on the registry schedule and a failure leaves the map alone,
  // so the names the page already has survive a bad refetch.
  const groupsGeneration = useRef(0);
  const groupsAbort = useRef<AbortController | null>(null);
  const refetchGroups = useCallback(() => {
    // A newer call supersedes an older one still waiting between retries.
    groupsAbort.current?.abort();
    const abort = new AbortController();
    groupsAbort.current = abort;
    const generation = ++groupsGeneration.current;
    fetchWithRetry(() => tasksApi.fetchTaskGroups(), {
      subsystem: 'tasks', label: 'task folder registry', signal: abort.signal,
    })
      .then((groups) => {
        if (generation !== groupsGeneration.current) return;
        const next = folderRegistryOf(groups);
        setTaskGroups(next.labels);
        setHiddenGroups(next.hidden);
        setFolderMeta(next.meta);
      })
      // Logged by fetchWithRetry (an abort is not a failure). The next WS
      // connect or task:groups-changed event asks again.
      .catch(() => {});
  }, []);

  const showOperationError = useCallback((msg: string) => {
    setOperationError(msg);
    if (opErrorTimer.current) clearTimeout(opErrorTimer.current);
    opErrorTimer.current = setTimeout(() => setOperationError(null), OPERATION_ERROR_TIMEOUT_MS);
  }, []);

  const clearOperationError = useCallback(() => {
    setOperationError(null);
    if (opErrorTimer.current) clearTimeout(opErrorTimer.current);
  }, []);

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      fetchGeneration.current++;
      groupsGeneration.current++;
      groupsAbort.current?.abort();
      if (opErrorTimer.current) clearTimeout(opErrorTimer.current);
      if (retryTimer.current) clearTimeout(retryTimer.current);
    };
  }, []);

  // Suppress WS echoes of our own optimistic operations.
  // Counter-based: each guardEcho increments the count, each consumed echo decrements.
  // This correctly handles rapid repeated operations (e.g. double-click complete).
  // Auto-expire after 5s as safety net (decrements so counter never stays stuck).
  const echoGuard = useRef(new Map<string, number>());
  const guardEcho = useCallback((key: string) => {
    const map = echoGuard.current;
    map.set(key, (map.get(key) ?? 0) + 1);
    setTimeout(() => {
      const count = map.get(key) ?? 0;
      if (count <= 1) map.delete(key);
      else map.set(key, count - 1);
    }, 5000);
  }, []);
  /** Consume one echo guard for `key`. Returns true if an echo was suppressed. */
  const consumeEcho = useCallback((key: string): boolean => {
    const map = echoGuard.current;
    const count = map.get(key) ?? 0;
    if (count <= 0) return false;
    if (count <= 1) map.delete(key);
    else map.set(key, count - 1);
    return true;
  }, []);

  // `refetch` doubles as a background re-sync (WS groups-changed, post-mutation
  // reconcile) AND the genuine first load. Flipping `loading` blanks the whole
  // list into a spinner — fine on first load, but a jarring full-screen flicker
  // when we're just reconciling after a group/ungroup/bulk edit. So only show the
  // spinner until the first successful load; afterwards re-sync silently and let
  // the new data swap in place (the "natural, in-place" update the user expects).
  const refetch = useCallback((attempt = 0, existingGeneration?: number) => {
    const MAX_RETRIES = 3;
    const generation = existingGeneration ?? ++fetchGeneration.current;
    // Not dispatched yet: the request is still in the admission queue (see
    // listDispatch below for why that moment, not this one, is what counts).
    listDispatch.current = { generation, at: null };
    if (attempt === 0) {
      if (retryTimer.current) {
        clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
      if (!hasLoadedRef.current) setLoading(true);
      setRefreshing(true);
      setError(null);
      // Reset WS event counters on fresh fetch
      wsEventCounts.current = { created: 0, updated: 0, completed: 0, lastLogAt: 0 };
    }
    const endPerf = attempt === 0 ? perf.start('tasks:fetch') : undefined;
    const t0 = performance.now();
    log.info('tasks', 'fetch started', { attempt, filter, wsState: wsClient.state });
    // minimal: home list never renders summary/description/ext — the detail
    // pane lazy-loads them on focus. Cuts the list payload ~4MB -> ~0.4MB.
    // fetchTasks takes no query: `/` and `/tasks` share this one cache, so every
    // condition is evaluated in the browser (see api/tasks.ts). `filter` stays a
    // refetch key + log field only.
    const askAll = wantAllTasks.current && performance.now() - archiveAt.current >= ARCHIVE_REFRESH_MS;
    tasksApi.fetchTaskList({
      ...(askAll ? {} : { recentCompletedDays: tasksApi.RECENT_COMPLETED_DAYS }),
      onDispatch: () => {
        if (listDispatch.current?.generation === generation) listDispatch.current.at = performance.now();
      },
    })
      .then(({ tasks, completedHidden: hidden }) => {
        if (generation !== fetchGeneration.current) return;
        const elapsed = Math.round(performance.now() - t0);
        endPerf?.(`${tasks.length} tasks`);
        log.info('tasks', 'fetch complete', { count: tasks.length, completedHidden: hidden, elapsed, attempt });
        hasLoadedRef.current = true;
        if (askAll) archiveAt.current = performance.now();
        const keepArchive = !askAll && wantAllTasks.current;
        // startTransition: adopting ~6k tasks renders thousands of rows — as a
        // sync render that was a 2-3s main-thread block on every page load.
        // Time-sliced, the page stays responsive while rows mount. Loading
        // flips ride the same transition so there is no "loaded but empty"
        // flash between the states.
        for (const [id, gen] of retainedAtGen.current) {
          if (gen < generation) { retainedAtGen.current.delete(id); eventRowOf.current.delete(id); }
        }
        const sentAt = listDispatch.current?.generation === generation ? (listDispatch.current.at ?? t0) : t0;
        const answer = overlayLaterEdits(tasks.filter((t) => !isPluginOnlyTask(t)), localEdits.current, sentAt).map((t) => drawn(t, sentAt));
        // The list read again after a refused write is the page taking its own write back: it is
        // not held for the typing, as the write was not (review r2 R2-3: taken in as the server's,
        // the refused change stayed drawn under the error line until he stopped typing). It is
        // still a background draw like every list read: a key typed while it draws starts it
        // again, so on a heavy page it lands in the first gap between two keys that is long
        // enough for it, at the latest when he pauses. Drawn at once, the whole list would be on
        // the key that met it (review r3 R3-M1).
        const set = rereadOwn.current ? setTasks : setServerList;
        rereadOwn.current = false;
        startTransition(() => {
          // Events may arrive after this transition is queued but before React applies it.
          set((prev) => {
            const retain = new Set<string>();
            const eventRows = new Map<string, Task>();
            for (const [id, gen] of retainedAtGen.current) {
              if (gen < generation) continue;
              retain.add(id);
              const row = eventRowOf.current.get(id);
              if (row) eventRows.set(id, row);
            }
            return keepArchive
              ? mergeWindowedRefetch(prev, answer, tasksApi.RECENT_COMPLETED_DAYS, retain, eventRows)
              : mergeFetchedTasks(prev, answer, retain, eventRows);
            // The count of the rows this answer left out, in the same write as its rows.
          }, keepArchive ? 0 : hidden);
          setLoading(false);
          setRefreshing(false);
        });
      })
      .catch((e: Error) => {
        if (generation !== fetchGeneration.current) return;
        // Nothing landed, so nothing is covered: a socket connect during the
        // retry wait (or after a final failure) must fetch again right away.
        listDispatch.current = null;
        const elapsed = Math.round(performance.now() - t0);
        endPerf?.('error');
        const isRetryable = isRetryableFetchError(e);
        log.error('tasks', 'fetch FAILED', { error: e.message, elapsed, attempt, isRetryable, isTimeout: e.name === 'TimeoutError' });
        if (isRetryable && attempt < MAX_RETRIES) {
          const delayMs = 2000 * (attempt + 1);
          log.info('tasks', `auto-retry in ${delayMs}ms`, { attempt: attempt + 1 });
          retryTimer.current = setTimeout(() => {
            retryTimer.current = null;
            if (generation === fetchGeneration.current) {
              refetch(attempt + 1, generation);
            }
          }, delayMs);
        } else {
          rereadOwn.current = false;
          setError(e.message);
          setLoading(false);
          setRefreshing(false);
        }
      });
  }, [filter]);

  // The first answer (or failure) is on screen: work a phone deferred may start (N19).
  useEffect(() => {
    if (!loading) markFirstScreen();
  }, [loading]);

  // The page's memory line (page-vitals.ts) says how many tasks the list holds.
  const taskCount = shownRows.length;
  useEffect(() => registerPageVital('tasks', () => taskCount), [taskCount]);

  useEffect(() => {
    refetch();
    refetchGroups();
  }, [refetch, refetchGroups]);

  const [wsConnected, setWsConnected] = useState(wsClient.state === 'connected');
  useEffect(() => {
    const onStateChange = (state: ConnectionState) => {
      log.info('tasks', `ws state → ${state}`);
      if (state === 'connected') wsConnectedAt.current = performance.now();
      setWsConnected(state === 'connected');
    };
    wsClient.onConnectionChange(onStateChange);
    return () => { wsClient.offConnectionChange(onStateChange); };
  }, []);
  // First connect can miss commits after the initial fetch, just like a reconnect.
  useEffect(() => {
    if (wsConnected) {
      // Debounced: WS flaps (disconnect→connect within seconds) would otherwise
      // refetch the whole list per flap, contributing to reconnect-storm
      // main-thread freezes (starvation report 2026-07-15).
      const timer = setTimeout(() => {
        // A list request that LEFT the admission queue after the socket came up
        // was answered from a server read that already includes every commit
        // this socket could have missed (the server adds a client to the
        // broadcast set in the same tick it answers the upgrade, and API GETs
        // are no-store, so they always reach the server). Refetching then only threw that
        // answer away: on a reload the first list request sat queued ~2s, left
        // well after the connect, and the "safety" refetch discarded it and
        // pushed the list from ~5.5s to 10.8s (2026-09-23). A request still in
        // the queue will leave later still, so it is covered too.
        const d = listDispatch.current;
        const connectedAt = wsConnectedAt.current ?? 0;
        if (d && d.generation === fetchGeneration.current && (d.at === null || d.at >= connectedAt)) {
          log.info('tasks', 'ws connected → list request left after the connect; no refetch', {
            queued: d.at === null, sinceConnectMs: d.at === null ? null : Math.round(d.at - connectedAt),
          });
          refetchGroups();
          return;
        }
        log.info('tasks', 'ws connected → refetching tasks + folder registry');
        refetch();
        // The registry rides along: a socket that just came (back) up is the
        // one signal that a boot-time or mid-gap failure can now succeed. It
        // restarts the retry schedule; the 1s debounce above plus the socket's
        // own reconnect backoff bound how often that can happen.
        refetchGroups();
      }, 1_000);
      return () => clearTimeout(timer);
    }
  }, [wsConnected, refetch, refetchGroups]);

  // WS event counters for startup diagnostics — resets on refetch
  const wsEventCounts = useRef({ created: 0, updated: 0, completed: 0, lastLogAt: 0 });

  // Bulk-signal refetch coalescing: several payload-less bulk events inside a
  // window (multi-plugin syncs, git pull + import) used to trigger a full
  // list fetch EACH (5.5MB + parse + re-render per fetch). Trailing 2s debounce
  // folds a burst into one fetch.
  const bulkRefetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleBulkRefetch = useCallback(() => {
    if (bulkRefetchTimer.current) clearTimeout(bulkRefetchTimer.current);
    bulkRefetchTimer.current = setTimeout(() => {
      bulkRefetchTimer.current = null;
      refetch();
    }, 2_000);
  }, [refetch]);
  // Keyed on refetch (which changes with `filter`): a pending timer armed under
  // the OLD filter must not fire a stale-closure fetch after the filter changed.
  useEffect(() => () => {
    if (bulkRefetchTimer.current) {
      clearTimeout(bulkRefetchTimer.current);
      bulkRefetchTimer.current = null;
    }
  }, [refetch]);

  // Optimistic creates still waiting for their HTTP response, keyed by the
  // client_request_id the request carried. The server echoes that id on the
  // task:created broadcast, which is emitted before the response is written and
  // often reaches this browser first; whichever of the two arrives first runs
  // reconcileCreate, the other finds `realId` set and skips.
  const inflightCreates = useRef(new Map<string, { tmpId: string; hooks?: CreateHooks; real?: Task }>());

  const reconcileCreate = useCallback((tmpId: string, task: Task, hooks: CreateHooks | undefined, via: 'response' | 'event') => {
    // HTTP first: the broadcast is still coming — suppress it. (Event first: this
    // IS the broadcast, nothing to guard.)
    if (via === 'response') guardEcho(`create:${task.id}`);
    retainServerTask(task.id);
    setTasks((prev) => {
      const withoutTmp = prev.filter((t) => t.id !== tmpId);
      const idx = withoutTmp.findIndex((t) => t.id === task.id);
      if (idx === -1) return noteEventRow([task, ...withoutTmp], task);
      // Already present (a task:updated upsert can precede the create payload):
      // the created payload is the authoritative final state, merge it in like
      // the task:created fallthrough below does.
      withoutTmp[idx] = mergeTask(withoutTmp[idx], task);
      return noteEventRow(withoutTmp, withoutTmp[idx]);
    });
    hooks?.onReconcile?.(tmpId, task.id);
  }, [guardEcho]);

  const dropPluginOnly = useCallback((id: string) => {
    retainedAtGen.current.delete(id);
    eventRowOf.current.delete(id);
    setServerList((prev) => (prev.some((t) => t.id === id) ? prev.filter((t) => t.id !== id) : prev));
  }, []);

  /**
   * What a swallowed echo of this page's own write still hands over: the fields only
   * the server writes, which no optimistic write sets, so the optimistic row stays and
   * these come from the echo. `user_status` is derived by the server (user-status-sync);
   * 2026-10-31: a status it derived inside the 5 s echo window (a turn ending just after
   * a park) was swallowed with the echo, and the Home panel kept the task under Working
   * until a reload. `replica_sync` is a host replica's mark while the Mac is away ("Syncs
   * when your Mac is back"); the Mac's events never carry it. Every consumeEcho of a
   * task event calls this (tests/web/task-echo-server-fields.test.ts).
   */
  const takeServerOwned = useCallback((task: Task, fields?: readonly string[]) => {
    setServerList((prev) => {
      // Judged as the update is applied, not as the event came: a write the page made in between
      // (an Undo pressed while this waited its turn) makes the status older (statusOlderThanEdit).
      const statusOlder = statusOlderThanEdit(task, localEdits.current.get(task.id), fields, performance.now());
      if (statusOlder) recheckWhenEditEnds(task.id); else recheckDone(task);
      const idx = prev.findIndex((t) => t.id === task.id);
      if (idx === -1) return prev;
      const cur = prev[idx] as Task & { replica_sync?: unknown };
      const patch: Partial<Task> & { replica_sync?: unknown } = {};
      if (Object.prototype.hasOwnProperty.call(task, 'replica_sync')) {
        const mark = (task as { replica_sync?: unknown }).replica_sync ?? null;
        if ((cur.replica_sync ?? null) !== mark) patch.replica_sync = mark;
      }
      // A status the server has not derived again since this page changed it reaches here with
      // the page's prediction laid over it (drawn(): a snooze cleared, a phase set by hand).
      // One older than this page's own write of the row is not the answer to it (statusOlderThanEdit).
      if (!statusOlder && task.user_status && JSON.stringify(task.user_status) !== JSON.stringify(cur.user_status ?? null)) patch.user_status = task.user_status;
      if (Object.keys(patch).length === 0) return prev;
      const next = prev.slice();
      next[idx] = { ...cur, ...patch } as Task;
      return next;
    });
  }, []);

  // Real-time event handlers — single source of truth for state changes
  // Server emits { task: <Task> } wrapper objects
  useEvent('task:created', (data) => {
    const { task: raw, clientRequestId } = data as { task: Task; clientRequestId?: string };
    // A test run's task is ordinary work in its own test window (api/test-run.ts).
    const task = heardHere(raw);
    // Skip tasks with missing or empty titles (e.g. from sync race conditions)
    if (!task.title || task.title.trim() === '') return;
    // A plugin's own task belongs to that plugin's view, never this store (the list
    // answer leaves it out too): no board, count or picker can show it.
    if (isPluginOnlyTask(task)) { dropPluginOnly(task.id); return; }
    // Our own create, arriving BEFORE its HTTP response (the route emits first):
    // reconcile now — swap the optimistic row for the real one and fire the
    // caller's reconcile hook — and let the response find it already done.
    // Without this the row existed twice for the width of the response: the
    // pinned board showed the optimistic card AND the real one in the same tier.
    const inflight = clientRequestId ? inflightCreates.current.get(clientRequestId) : undefined;
    if (inflight && !inflight.real) {
      inflight.real = task;
      reconcileCreate(inflight.tmpId, task, inflight.hooks, 'event');
      return;
    }
    // Suppress the echo of our own optimistic create (already reconciled locally).
    if (consumeEcho(`create:${task.id}`)) { takeServerOwned(task); return; }
    wsEventCounts.current.created++;
    // Log every 10th event or first event (to spot event storms)
    const c = wsEventCounts.current;
    const now = Date.now();
    if (c.created === 1 || c.created % 10 === 0 || now - c.lastLogAt > 5000) {
      c.lastLogAt = now;
      log.info('tasks', 'ws event counts', { created: c.created, updated: c.updated, completed: c.completed });
    }
    // Upsert: merge when the task already exists (the task:updated upsert path
    // may have inserted it first — fork emits pin/tier updates BEFORE created —
    // and this created payload is the authoritative final state incl. group_id).
    retainServerTask(task.id);
    setTasksFromServer((prev) => {
      const idx = prev.findIndex((t) => t.id === task.id);
      if (idx === -1) return noteEventRow([task, ...prev], task);
      // Already here: a status older than this page's own write of the row stays out, judged as
      // the update is applied (statusOlderThanEdit).
      const statusOlder = statusOlderThanEdit(task, localEdits.current.get(task.id), undefined, performance.now());
      if (statusOlder) recheckWhenEditEnds(task.id); else recheckDone(task);
      const merged = mergeTask(prev[idx], statusOlder ? { ...task, user_status: prev[idx].user_status } as Task : task);
      if (tasksShallowEqual(prev[idx], merged)) return noteEventRow(prev, prev[idx]);
      const next = prev.slice();
      next[idx] = merged;
      return noteEventRow(next, merged);
    });
  });

  // Session phase hints are not task commits; see docs/decision/task-session-status.md.
  useEvent('task:updated', (data) => {
    wsEventCounts.current.updated++;
    const { task: raw, fields } = data as { task?: Task; fields?: string[] };
    const task = raw && drawn(heardHere(raw));
    if (!task) { log.info('tasks', 'ws task:updated bulk → refetch (debounced)'); scrollLog('drag-trace-ws-updated-bulk-refetch'); scheduleBulkRefetch(); return; }
    // Kept to a plugin's own view (now or since this write): out of the store.
    if (isPluginOnlyTask(task)) { dropPluginOnly(task.id); return; }
    if (consumeEcho(`move:${task.id}`)) { scrollLog('drag-trace-ws-updated-echo-move', { id: task.id.slice(0,12) }); takeServerOwned(task, fields); return; }
    if (consumeEcho(`update:${task.id}`)) { scrollLog('drag-trace-ws-updated-echo-update', { id: task.id.slice(0,12) }); takeServerOwned(task, fields); return; }
    if (consumeEcho(`phase:${task.id}`)) { scrollLog('drag-trace-ws-updated-echo-phase', { id: task.id.slice(0,12) }); takeServerOwned(task, fields); return; }
    retainServerTask(task.id);
    // An optimistic edit still waiting for its write wins over this echo (localEdits).
    const incoming = heldOverEcho(task, localEdits.current);
    setTasksFromServer((prev) => {
      const idx = prev.findIndex((t) => t.id === task.id);
      if (idx === -1) {
        // Upsert: server-side create flows (fork) can emit task:updated (pin/tier/
        // group writes) BEFORE their task:created. Dropping those events left the
        // task invisible until the created event — and, worse, any state carried
        // only in the updated payloads was lost. Insert instead of ignoring.
        // Same guard as task:created: skip empty-title metadata/sync artifacts.
        if (!task.title || task.title.trim() === '') return prev;
        scrollLog('drag-trace-ws-updated-UPSERT', { id: task.id.slice(0,12) });
        return noteEventRow([incoming, ...prev], incoming);
      }
      // A status older than this page's own write of the row stays out (task-list-merge.ts), judged
      // here, as the update is applied: it waits its turn behind the page's own (a transition), and
      // an Undo pressed meanwhile made the status of the event older (2026-12-13, keyboard-triage).
      // Not enough alone: React may draw the result worked out as the event came (its eager
      // state), so the page's own write also lays on the status it implies (predictStatus).
      const statusOlder = statusOlderThanEdit(task, localEdits.current.get(task.id), fields, performance.now());
      if (statusOlder) recheckWhenEditEnds(task.id); else recheckDone(task);
      const merged = mergeTask(prev[idx], statusOlder ? { ...incoming, user_status: prev[idx].user_status } as Task : incoming);
      if (tasksShallowEqual(prev[idx], merged)) {
        scrollLog('drag-trace-ws-updated-bail-shallowEqual', { id: task.id.slice(0,12) });
        return noteEventRow(prev, prev[idx]);
      }
      scrollLog('drag-trace-ws-updated-APPLY', { id: task.id.slice(0,12), parent: task.parent_task_id });
      const next = prev.slice();
      next[idx] = merged;
      return noteEventRow(next, merged);
    });
  });

  useEvent('task:completed', (data) => {
    wsEventCounts.current.completed++;
    const { task: raw } = data as { task?: Task };
    const task = raw && drawn(heardHere(raw));
    if (!task) { log.info('tasks', 'ws task:completed bulk → refetch (debounced)'); scheduleBulkRefetch(); return; }
    if (consumeEcho(`complete:${task.id}`)) { takeServerOwned(task); return; }
    setTasksFromServer((prev) => {
      const idx = prev.findIndex((t) => t.id === task.id);
      if (idx === -1) return prev;
      const merged = mergeTask(prev[idx], task);
      if (tasksShallowEqual(prev[idx], merged)) return prev;
      const next = prev.slice();
      next[idx] = merged;
      return next;
    });
  });

  useEvent('task:deleted', (data) => {
    // `id`, else the task's own: a merge sent `{ task }` alone, and the row stayed.
    const id = deletedTaskId(data);
    if (!id) return;
    retainedAtGen.current.delete(id);
    eventRowOf.current.delete(id);
    setTasksFromServer((prev) => { eventRowOf.current.delete(id); return prev.filter((t) => t.id !== id); });
  });

  // TASK_REORDERED payload is `{ project, taskIds }`; the Inbox's may say '' or `Inbox`. The
  // echo key must stay lock-step with the reorderEcho keys guarded below.
  useEvent('task:reordered', (data) => {
    const { project, taskIds } = data as { project: string; taskIds: string[] };
    if (consumeEcho(reorderEcho(project))) { scrollLog('drag-trace-ws-reordered-echo', { proj: project }); return; }
    scrollLog('drag-trace-ws-reordered-APPLY', { proj: project, count: taskIds.length });
    setServerList((prev) => applyReorder(prev, project, taskIds));
  });

  // Virtual task group created / renamed / dissolved. Membership lives on the
  // tasks' group_id (carried by task:created/task:updated) but the group LABEL
  // lives in a separate registry, so the simplest correct refresh is a refetch.
  // Coalesced like the bulk signals: filing N subtasks, or a create followed by
  // its AI label refine, emits a burst of these, and each one used to cost every
  // open window a full list fetch.
  // A phone back in front with a socket that may be dead (wsClient.resync, C62):
  // the list is read again over HTTP at once, one round trip after the phone
  // is back, not after the ping deadline and the new socket's connect. The
  // connect still refetches once more (what the gap between them missed).
  // A pull to refresh or a Retry is the user asking for the list again, so it
  // is read even when the socket was live (C90): before, a socket that had
  // said anything in the last 25 s took the no-ping path, which re-read the
  // notification feed but never the list or its statuses.
  useEvent('_ws:reconnected', (data) => {
    const d = data as { early?: boolean; resync?: string } | undefined;
    const asked = d?.resync === 'pull' || d?.resync === 'retry';
    if (d?.early !== true && !asked) return;
    log.info('tasks', d?.early === true ? 'resync → refetching tasks before the socket answers' : 'resync → refetching tasks on request', { reason: d?.resync });
    refetch();
  });

  useEvent('task:groups-changed', () => {
    log.info('tasks', 'ws task:groups-changed → refetch tasks (coalesced) + groups');
    scheduleBulkRefetch();
    refetchGroups();
  });

  // Shared error handler for optimistic operations: show banner + refetch truth from server
  // Put server truth back for exactly the rows a mutation touched. A row the
  // server no longer has leaves the list; one it has that we lack joins it.
  // `keepLaterEdits` (the recheck of a held-out status): a row the page wrote again after the read
  // left keeps what it has, edits and all. The read may predate that write, and the answer would
  // draw the old value back over it (2026-12-14 review). A refused write's resync has no such
  // option: the server's row replaces every edit, the refused one included.
  const resyncTasks = useCallback((ids: readonly string[], opts?: ResyncOpts) => {
    const wanted = [...new Set(ids)].filter((id) => !id.startsWith('tmp-'));
    if (wanted.length === 0) return;
    const sentAt = performance.now();
    tasksApi.fetchTasksByIds(wanted)
      .then((answer) => {
        const later = new Set(opts?.keepLaterEdits ? wanted.filter((id) => (localEdits.current.get(id)?.at ?? -Infinity) > sentAt) : []);
        // A read by ids answers a plugin's own task too; this store never holds one.
        const rows = answer.filter((t) => !isPluginOnlyTask(t) && !later.has(t.id)).map((t) => drawn(t));
        const byId = new Map(rows.map((t) => [t.id, t]));
        const asked = new Set(wanted.filter((id) => !later.has(id)));
        // The server's rows now: an optimistic edit the server refused must not come back.
        for (const id of asked) { localEdits.current.delete(id); heldRows.current.delete(id); }
        // A refused write's rows show at once, as the write did. A recheck is the server's word
        // on a timer: it waits for the person's typing like any other (review r1 N2).
        const set = opts?.keepLaterEdits ? setServerList : setTasks;
        set((prev) => {
          const seen = new Set<string>();
          const next: Task[] = [];
          for (const t of prev) {
            if (!asked.has(t.id)) { next.push(t); continue; }
            seen.add(t.id);
            const fresh = byId.get(t.id);
            if (fresh) next.push(fresh);
          }
          for (const t of rows) if (!seen.has(t.id)) next.push(t);
          return next;
        });
      })
      .catch((e: Error) => {
        log.warn('tasks', 'row resync failed; refetching the list', { ids: wanted, error: e.message });
        refetch();
      });
  }, [refetch]);
  useEffect(() => { resyncRef.current = resyncTasks; }, [resyncTasks]);

  // A failed mutation shows the banner and undoes its optimistic rows. With the
  // touched ids known, only those rows are re-read; without them (or for an
  // operation whose reach is unknown) the whole list is refetched.
  const onOpError = useCallback((err: Error, ids?: readonly string[]) => {
    showOperationError(err.message);
    if (ids && ids.length > 0) resyncTasks(ids);
    else { rereadOwn.current = true; refetch(); }
  }, [showOperationError, refetch, resyncTasks]);
  /** A refused write of one row: the caller's own report when it gives one (it words the
   *  reason itself), else the store's; the row is read again either way. */
  const refused = (err: Error, id: string, opts?: WriteReport) => {
    if (!opts?.onError) { onOpError(err, [id]); return; }
    opts.onError(err);
    resyncTasks([id]);
  };

  const create = useCallback(async (input: tasksApi.CreateTaskInput, hooks?: CreateHooks) => {
    // Optimistic local-first insert: show the task immediately under a temp id,
    // then reconcile with the server's real task (or roll back on failure).
    const tmpId = `tmp-${randomId()}`;
    const now = new Date().toISOString();
    const optimistic = {
      id: tmpId,
      title: input.title,
      status: 'todo',
      priority: (input.priority ?? 'none'),
      phase: 'TODO',
      project: projectOrInbox(input.project),
      ...(input.director ? { director: input.director } : {}),
      source: input.source ?? 'local',
      session_ids: [],
      created_at: now,
      updated_at: now,
    } as unknown as Task;
    setTasks((prev) => [optimistic, ...prev]);
    // Fired in the same tick as the insert so dependent optimistic UI (e.g. the
    // Focus tier) renders the card in the same frame — React 19 batches both.
    hooks?.onOptimistic?.(tmpId);
    // Correlates the task:created broadcast with THIS create (see inflightCreates).
    const clientRequestId = randomId();
    const inflight: { tmpId: string; hooks?: CreateHooks; real?: Task } = { tmpId, hooks };
    inflightCreates.current.set(clientRequestId, inflight);
    try {
      const task = await tasksApi.createTask(input, clientRequestId);
      // The broadcast may have reconciled this create already (event-first);
      // otherwise do it here and suppress the echo still on its way.
      if (!inflight.real) {
        inflight.real = task;
        reconcileCreate(tmpId, task, hooks, 'response');
      }
      return inflight.real;
    } catch (err) {
      // The broadcast proves the server committed the task even if its response
      // was lost in transit: keep the reconciled row, no error, no rollback.
      if (inflight.real) return inflight.real;
      setTasks((prev) => prev.filter((t) => t.id !== tmpId));
      hooks?.onError?.(tmpId);
      // The optimistic row is gone already; nothing on the server to re-read.
      showOperationError((err as Error).message);
      throw err;
    } finally {
      inflightCreates.current.delete(clientRequestId);
    }
  }, [reconcileCreate, showOperationError]);

  const predictStatus = useLeanCallback((id: string, make: (row: Task) => UserStatus | undefined, opts?: PredictOptions): (() => void) => {
    const row = tasksNow.current.find((t) => t.id === id);
    if (!row) return () => {};
    const prior = predictions.current.get(id);
    // A second prediction builds on the first; the server's last word stays the base.
    const from = prior ? { ...row, user_status: prior.predicted } as Task : row;
    const predicted = make(from);
    // Laid on even when the row reads it already: a server update queued before this write and not
    // drawn yet (a transition) may carry a status older than the write, and React draws it with the
    // result it worked out as it came (its eager state), whatever its updater would judge by now.
    // Only an update queued after it, as this one is, puts the status this write implies back over
    // it. 2026-12-13, keyboard-triage: the snooze's status pass came just before its Undo, the Undo
    // predicted nothing as the row on screen still read Needs you, and the snooze's Waiting was
    // drawn over the woken row (own-write-pins-status.test.ts).
    const pin = () => setTasks((prev) => {
      const i = prev.findIndex((t) => t.id === id);
      if (i === -1 || statusKey(prev[i].user_status) === statusKey(predicted)) return prev;
      const next = prev.slice();
      next[i] = { ...prev[i], user_status: predicted } as Task;
      return next;
    });
    // Nothing to predict: the status is laid on, and no prediction is made or kept longer.
    if (statusKey(predicted) === statusKey(from.user_status)) { pin(); return () => {}; }
    if (prior) clearTimeout(prior.timer);
    const layer: PredictionLayer = { token: ++predictionSeq.current, make, live: opts?.live, holds: opts?.holds };
    // Every layer goes and the server's last word is back on the row. `set`: a refused write's
    // undo shows at once; a prediction that ran out is a timer's doing and may wait for the
    // person's typing (review r1 N2).
    const drop = (cur: StandingPrediction, set: (update: ListUpdate) => void) => {
      clearTimeout(cur.timer);
      predictions.current.delete(id);
      const base = JSON.parse(cur.base) as UserStatus | null;
      set((prev) => prev.map((t) => (t.id === id ? { ...t, user_status: base ?? undefined } as Task : t)));
    };
    // No answer in time: the server derived the same status again, so it sent nothing and the
    // prediction was wrong. Its last word goes back; a re-read would also throw away another
    // write's held edit of this row.
    const expire = () => {
      const cur = predictions.current.get(id);
      if (cur && cur.layers.includes(layer)) drop(cur, setServerList);
    };
    // A refused write: only this change's layer goes; the others read again over the base.
    const back = () => {
      const cur = predictions.current.get(id);
      if (!cur || !cur.layers.includes(layer)) return;
      cur.layers = cur.layers.filter((l) => l !== layer);
      if (cur.layers.length === 0) return drop(cur, setTasks);
      const base = JSON.parse(cur.base) as UserStatus | null;
      const now = tasksNow.current.find((t) => t.id === id) ?? row;
      const again = remakePrediction(cur, { ...now, user_status: base ?? undefined } as Task);
      cur.predicted = again;
      setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, user_status: again } as Task : t)));
    };
    const entry: StandingPrediction = {
      base: prior?.base ?? statusKey(row.user_status), predicted, layers: [...(prior?.layers ?? []), layer], madeAt: performance.now(),
      timer: setTimeout(expire, opts?.keepMs ?? PREDICTION_MS),
    };
    predictions.current.set(id, entry);
    pin();
    return back;
  }, []);
  /** A phase set by hand: every badge reads the phase's state now, not after the server's pass. */
  const predictPhase = useLeanCallback((ids: readonly string[], phase: string): ((only?: readonly string[]) => void) => {
    const undo = new Map(ids.map((id) => [id, predictStatus(id, (row) => predictedForPhase(row, phase))] as const));
    // `only`: the ids the server refused (a batch); none named undoes them all.
    return (only) => { for (const [id, u] of undo) if (!only || only.includes(id)) u(); };
  }, [predictStatus]);

  const update = useCallback((id: string, updates: tasksApi.UpdateTaskInput) => {
    // Only guard echo + apply optimistic update when the update contains optimistic-safe fields.
    // Non-optimistic fields (description, summary, etc.) need the WS echo to propagate.
    // Tag instructions count: they carry no value to spread, but the resulting
    // `tags` array is computable from the row (applyTagInstructions).
    const hasOptimistic = Object.keys(updates).some(k => OPTIMISTIC_FIELDS.has(k) || TAG_INSTRUCTION_FIELDS.has(k));
    let settle = () => {};
    if (hasOptimistic) {
      const onlyReadMarker = Object.keys(updates).every((key) => READ_MARKER_KEYS.includes(key));
      // A read's generic echo guard can swallow an unrelated phase commit arriving first.
      if (!onlyReadMarker) guardEcho(`update:${id}`);
      const apply = (rows: Task[]) => applyFieldUpdate(rows, id, updates as Record<string, unknown>);
      // Held only when its echo is guarded: a read's echo flows, and a newer phase or
      // unread from the server must win over the read (task-store-mutators.test.ts).
      if (!onlyReadMarker) settle = holdOptimistic(id, apply);
      setTasks(apply);
    }
    const undoPhase = typeof updates.phase === 'string' ? predictPhase([id], updates.phase) : () => {};
    // A snooze cleared or moved: the row wakes (or sleeps until the new time) on every surface now.
    const undoStart = 'start_date' in updates ? predictStatus(id, (row) => {
      const next = { ...row, start_date: updates.start_date || undefined };
      return predictedForStart(next, next.start_date ? undefined : new Map(tasksNow.current.map((t) => [t.id, t] as const)));
    }) : () => {};
    // Resolves whether the server took it (an Undo's toast goes when it did not).
    return withWriteRetry((opId) => tasksApi.updateTask(id, updates, { opId }))
      .then(() => { settle(); return true; }, (err: Error) => { settle(); undoStart(); undoPhase(); onOpError(err, [id]); return false; });
  }, [guardEcho, onOpError, predictPhase, predictStatus]);

  // A toggle means the other side of what his row showed, and the caller says what that was
  // (`drawnDone`). The list a surface draws can be older than the one held here (it waits while he
  // types, useHeldWhileTyping.ts, and Home's waits while Home is away, TasksHeldWhileAway): a row
  // its agent or another window completed meanwhile is already where his press sends it, and a
  // toggle, here and on the server, would send it back (review r1 N1). Nothing is written then;
  // the row shows as it is. The store's own shown list stood in for the row before, and it is not
  // the list every surface draws (review r2 R2-6).
  const toggleComplete = useCallback((id: string, drawnDone: boolean) => {
    const held = tasksNow.current.find((t) => t.id === id);
    if (held && rowDone(held) !== drawnDone) {
      log.info('tasks', 'a toggle of a row that already went where it sends it: nothing written', { taskId: id, done: rowDone(held) });
      showNow();
      return Promise.resolve(true);
    }
    guardEcho(`complete:${id}`);
    const apply = (rows: Task[]) => applyToggleComplete(rows, id);
    const settle = holdOptimistic(id, apply);
    setTasks(apply);
    return withWriteRetry((opId) => tasksApi.toggleCompleteTask(id, { opId }))
      .then(() => { settle(); return true; }, (err: Error) => { settle(); onOpError(err, [id]); return false; });
  }, [guardEcho, onOpError]);

  // Close it, whatever it is now: a Close button on a row another window or the task's own
  // agent just closed must not open it again, as a toggle would.
  const complete = useLeanCallback((id: string, opts?: WriteReport) => {
    guardEcho(`complete:${id}`);
    const apply = (rows: Task[]) => applyPhaseChange(rows, id, 'COMPLETE');
    const settle = holdOptimistic(id, apply);
    setTasks(apply);
    return tasksApi.completeTask(id)
      .then(() => { settle(); return true; }, (err: Error) => { settle(); refused(err, id, opts); return false; });
  }, [guardEcho, onOpError]);

  // `undoOf`: an Undo of the task's last phase move, with its phase_changed_at before that move
  // (TaskUndoContext restorePhase; the server tells whether a NEED_ACTION was the person's ask).
  // `unread`: the read marker to keep rather than the one the phase implies (an Undo puts a
  // task the person had read back as read). `row`: the caller's copy of a row the list does
  // not hold yet (holdOptimistic).
  const setPhase = useCallback((id: string, phase: string, opts?: { undoOf?: string; unread?: boolean; row?: Task } & WriteReport) => {
    guardEcho(`phase:${id}`);
    const unread = opts?.unread;
    const apply = (rows: Task[]) => {
      const next = applyPhaseChange(rows, id, phase);
      return unread === undefined ? next : next.map((t) => (t.id === id && t.unread !== unread ? { ...t, unread } : t));
    };
    const settle = holdOptimistic(id, apply, opts?.row);
    setTasks(apply);
    // An Undo puts back a status the server knows better than the phase does: not predicted.
    const unpredict = opts?.undoOf === undefined ? predictPhase([id], phase) : () => {};
    return withWriteRetry((opId) => tasksApi.updateTask(id, {
      phase,
      ...(opts?.undoOf !== undefined ? { undo_phase_changed_at: opts.undoOf } : {}),
      ...(unread !== undefined ? { unread } : {}),
    }, { opId }))
      .then(() => { settle(); return true; }, (err: Error) => { settle(); unpredict(); refused(err, id, opts); return false; });
  }, [guardEcho, onOpError, predictPhase]);

  // `drawnIds`: the project's rows in their new order, as the caller drew them. The list a surface
  // draws can lack rows this one holds (what the server made while he typed, what a focus hides),
  // so the order written is this list's own with the drawn rows in their new places: a row the
  // caller could not see keeps its slot. Sent as given, such a row was left out of the order and
  // moved (review r2 R2-2).
  const reorder = useCallback((project: string, drawnIds: string[]) => {
    guardEcho(reorderEcho(project));
    const key = projectGroupKey(project);
    const taskIds = mergeVisibleOrder(tasksNow.current.filter((t) => projectGroupKey(t.project) === key).map((t) => t.id), drawnIds);
    setTasks((prev) => applyReorder(prev, project, taskIds));
    withWriteRetry((opId) => tasksApi.reorderTasks(project, taskIds, { opId }))
      .catch(onOpError);
  }, [guardEcho, onOpError]);

  const moveTask = useCallback((taskId: string, to: string, insertNearTaskId?: string) => {
    // A move to the Inbox ('' from an older caller) files the row under the Inbox's name, as the server does.
    const project = isInboxProject(to) ? INBOX_PROJECT : to;
    guardEcho(`move:${taskId}`);
    guardEcho(reorderEcho(project));

    // Optimistic local state: move task to the new project + reposition.
    // Also capture the new group order for the subsequent reorder API call.
    // Another project also takes the task out of its folder (the server does the
    // same, and its echo is eaten by the guard above).
    // Pending until the move is written, like a drop's folder write (localEdits): a list
    // answer read before it would draw the task back in its old project, and nothing
    // would correct that, because the move's own echo is eaten by the guard above.
    const current = tasksNow.current.find((t) => t.id === taskId);
    const sameProject = projectGroupKey(current?.project).toLowerCase() === projectGroupKey(project).toLowerCase();
    const movePatch = { [taskId]: sameProject ? { project } : { project, group_id: undefined } };
    noteLocalEdits(movePatch, true, beforesOf(movePatch));
    let settled = false;
    const settle = () => { if (!settled) { settled = true; settleLocalEdits([taskId]); } };
    let newGroupOrder: string[] = [];
    setTasks((prev) => {
      const result = prev.map((t) =>
        t.id !== taskId ? t
          : projectGroupKey(t.project).toLowerCase() === projectGroupKey(project).toLowerCase() ? { ...t, project }
          : { ...t, project, group_id: undefined }
      );
      let final: Task[];
      if (insertNearTaskId) {
        const task = result.find((t) => t.id === taskId);
        if (!task) return result;
        const without = result.filter((t) => t.id !== taskId);
        const targetIdx = without.findIndex((t) => t.id === insertNearTaskId);
        without.splice(targetIdx >= 0 ? targetIdx : without.length, 0, task);
        final = without;
      } else {
        final = result;
      }
      newGroupOrder = final
        .filter((t) => projectGroupKey(t.project) === projectGroupKey(project))
        .map((t) => t.id);
      return final;
    });

    withWriteRetry((opId) => tasksApi.updateTask(taskId, { project }, { opId }))
      .then(() => { settle(); return withWriteRetry((opId) => tasksApi.reorderTasks(project, newGroupOrder, { opId })); })
      .catch((err) => { settle(); onOpError(err); });
  }, [guardEcho, onOpError]);

  // Lean: it reads the tasks at the call, so a task update does not hand Home's task list a new
  // function and draw it again (2026-11-16: every agent status write did).
  const reparentTask = useLeanCallback((
    taskId: string,
    newParentId: string | null,
    opts?: { insertAfterId?: string }
  ) => {
    scrollLog('drag-trace-reparentTask-start', { id: taskId.slice(0,12), newParent: newParentId?.slice(0,12) ?? 'null', insertAfter: opts?.insertAfterId?.slice(0,12) });
    guardEcho(`move:${taskId}`);

    // Snapshot current state so we can derive the task's old parent + group
    // info for the unparent-specific reorder persistence below. The list held here, never the one
    // on screen: that one can lack what the server wrote while he typed (review r1 N4).
    const snapshot = liveRowsNow.current;
    const current = snapshot.find((t) => t.id === taskId);
    const isUnparent = newParentId === null;
    const oldParentFullId = current?.parent_task_id
      ? matchParentRef(snapshot, current)?.id ?? null
      : null;

    // Position priority for optimistic reposition:
    //   1. insertAfterId (drag drop target) — user's chosen drop spot, always respected
    //   2. Unparent fallback: just below old parent — keeps kebab Move-left visually stable
    //   3. Otherwise no reposition.
    let optimisticGroupIds: { project: string; ids: string[] } | null = null;
    setTasks((prev) => {
      const next = prev.map((t) =>
        t.id === taskId
          ? { ...t, parent_task_id: newParentId || undefined }
          : t
      );

      let anchorIdx = -1;
      if (opts?.insertAfterId) {
        anchorIdx = next.findIndex((t) => t.id === opts.insertAfterId);
      } else if (isUnparent && oldParentFullId) {
        anchorIdx = next.findIndex((t) => t.id === oldParentFullId);
      }

      if (anchorIdx !== -1) {
        const fromIdx = next.findIndex((t) => t.id === taskId);
        if (fromIdx !== -1 && fromIdx !== anchorIdx + 1) {
          const [moved] = next.splice(fromIdx, 1);
          // anchorIdx shifts left by 1 if we removed an item before it
          const effectiveAnchor = fromIdx < anchorIdx ? anchorIdx - 1 : anchorIdx;
          next.splice(effectiveAnchor + 1, 0, moved);
        }
      }

      if (isUnparent && current) {
        const project = projectGroupKey(current.project);
        optimisticGroupIds = {
          project,
          ids: next.filter((t) => projectGroupKey(t.project) === project).map((t) => t.id),
        };
      }
      return next;
    });

    // Backend does NOT cascade project on parent change
    // (verified in task-manager.ts updateTask: parent_task_id is the only
    // field touched). So the optimistic state above is authoritative; the
    // `move:<id>` echoGuard eats the primary WS event and the sync-echo
    // is filtered by tasksShallowEqual. Do NOT refetch — replacing the
    // whole tasks array unmounts every SortableTaskItem and causes the
    // post-drag flash in which the moved task seems to disappear.
    //
    // Unparent still persists the new ordering via reorderTasks so the
    // server doesn't send a stale order on next organic fetch.
    withWriteRetry((opId) => tasksApi.updateTask(taskId, { parent_task_id: newParentId ?? '' }, { opId }))
      .then((freshTask) => {
        scrollLog('drag-trace-reparentTask-response', { id: taskId.slice(0,12), isUnparent });
        if (isUnparent && optimisticGroupIds) {
          const { project, ids } = optimisticGroupIds;
          guardEcho(reorderEcho(project));
          return withWriteRetry((opId) => tasksApi.reorderTasks(project, ids, { opId }));
        }
        setTasks((prev) => {
          const idx = prev.findIndex((t) => t.id === freshTask.id);
          if (idx === -1) return prev;
          const merged = mergeTask(prev[idx], freshTask);
          if (tasksShallowEqual(prev[idx], merged)) {
            scrollLog('drag-trace-reparentTask-response-bail-shallowEqual', { id: taskId.slice(0,12) });
            return prev;
          }
          scrollLog('drag-trace-reparentTask-response-APPLY', { id: taskId.slice(0,12) });
          const next = prev.slice();
          next[idx] = merged;
          return next;
        });
      })
      .catch(onOpError);
  }, [guardEcho, onOpError]);

  // The order a list shows becomes the list's own order (a sort switched to Manual keeps what was
  // on screen). As reorder: the rows the caller drew take their new places among this list's own
  // rows, and a row it could not see keeps its slot (it went behind every drawn row before).
  const bakeOrder = useCallback((drawnIds: string[]) => {
    if (drawnIds.length === 0) return;
    setTasks((prev) => {
      const byId = new Map(prev.map((t) => [t.id, t] as const));
      const next = mergeVisibleOrder(prev.map((t) => t.id), drawnIds).flatMap((id) => byId.get(id) ?? []);
      return next.every((t, i) => t === prev[i]) ? prev : next;
    });
  }, []);

  // `force` rides through to the API: the "Task created" toast's Undo may have to
  // delete a task that already holds a live session slot, which a plain delete
  // correctly 409s on. Resolves rather than rejects so a caller can navigate on
  // success without owning the error reporting (the banner + refetch do that).
  const deleteTask = useCallback(async (taskId: string, opts?: { force?: boolean }): Promise<boolean> => {
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    try {
      await withWriteRetry((opId) => tasksApi.deleteTask(taskId, { ...opts, opId }));
      return true;
    } catch (err) {
      onOpError(err as Error, [taskId]);
      return false;
    }
  }, [onOpError]);

  // His own write, though the list keeps the rows: it counts as one, so a list that waits for his
  // typing (Home's, back on screen in the middle of a burst) follows it (review r2 R2-6).
  const hideTasks = useCallback((ids: string[]) => {
    if (ids.some((id) => !hiddenNow.current.has(id))) showNow();
    setHiddenIds((prev) => (ids.every((id) => prev.has(id)) ? prev : new Set([...prev, ...ids])));
  }, []);
  const unhideTasks = useCallback((ids: string[]) => {
    if (ids.some((id) => hiddenNow.current.has(id))) showNow();
    setHiddenIds((prev) => {
      if (!ids.some((id) => prev.has(id))) return prev;
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
  }, []);

  // Plugin-declared field write (manifest taskFields). NO echo guard,
  // deliberately: the server's task:updated carries the authoritative `ext` plus
  // the async plugin push's `sync_error`, and it agrees with the value written
  // here — swallowing it would hide a failed push behind a value that looks saved.
  const setPluginField = useCallback((
    id: string,
    field: tasksApi.PluginFieldRef,
    value: string | null,
    donor?: { sprint?: string; ext?: Record<string, unknown> },
  ) => {
    const now = new Date().toISOString();
    setTasks((prev) => prev.map((t) => {
      if (t.id !== id) return t;
      // Row over donor for what the row carries (it is the newer state), donor
      // for `ext` (the list payload has none at all).
      const base = { sprint: t.sprint ?? donor?.sprint, ext: { ...donor?.ext, ...t.ext } };
      return { ...t, ...applyPluginFieldPatch(base, field, value), updated_at: now };
    }));
    withWriteRetry((opId) => tasksApi.setPluginFieldValue(id, field, value, { opId })).catch((err: Error) => onOpError(err, [id]));
  }, [onOpError]);

  /** One plugin field on many tasks (a folder's or project's Sprint row): one optimistic pass, one request. */
  const batchSetPluginField = useCallback(async (
    ids: string[],
    field: tasksApi.PluginFieldRef,
    value: string | null,
  ): Promise<tasksApi.BatchTaskOutcome[]> => {
    if (ids.length === 0) return [];
    const idSet = new Set(ids);
    const now = new Date().toISOString();
    setTasks((prev) => prev.map((t) => (idSet.has(t.id)
      ? { ...t, ...applyPluginFieldPatch({ sprint: t.sprint, ext: { ...t.ext } }, field, value), updated_at: now }
      : t)));
    try {
      const { failed } = await withWriteRetry((opId) => tasksApi.batchSetPluginFieldValue(ids, field, value, { opId }));
      if (failed.length > 0) {
        resyncTasks(failed.map((f) => f.id));
        showOperationError(`${failed.length} of ${ids.length} tasks could not be updated.`);
      }
      return failed;
    } catch (err) {
      onOpError(err as Error, ids);
      return [{ id: ids.join(','), ok: false, error: (err as Error).message }];
    }
  }, [onOpError, resyncTasks, showOperationError]);

  // ── Multi-select batch ops ──
  // One round-trip + one optimistic pass for the whole selection. Partial success:
  // the server applies what it can and reports the rest in `failed`, so we roll the
  // FAILED ids back (refetch) rather than voiding the successes. Resolves with
  // `failed` so the caller can warn; rejects only on a transport-level failure.

  const batchSetPhase = useCallback(async (ids: string[], phase: string) => {
    if (ids.length === 0) return [];
    // One echo guard per id — the server emits a per-task event for each change
    // (deliberately, so surfaces reconcile incrementally instead of refetching).
    for (const id of ids) guardEcho(phase === 'COMPLETE' ? `complete:${id}` : `phase:${id}`);
    const idSet = new Set(ids);
    setTasks((prev) => applyPhaseChangeMany(prev, idSet, phase));
    const unpredict = predictPhase(ids, phase);
    try {
      const { failed, syncFailed } = await withWriteRetry((opId) => tasksApi.batchSetPhase(ids, phase, { opId }));
      // Only `failed` means "not applied" — our optimistic flip lied about those, so
      // refetch server truth. `syncFailed` tasks DID change locally (only their plugin
      // push failed), so they must NOT trigger a rollback; they're reported to the
      // caller as a warning alongside the real failures.
      if (failed.length > 0) { unpredict(failed.map((f) => f.id)); resyncTasks(failed.map((f) => f.id)); }
      // Tag the sync-only entries so the caller can word its warning honestly
      // ("completed, but not synced" vs "could not complete").
      return [...failed, ...(syncFailed ?? []).map((s) => ({ ...s, syncOnly: true }))];
    } catch (err) {
      unpredict();
      onOpError(err as Error, ids);
      return [{ id: ids.join(','), ok: false, error: (err as Error).message }];
    }
  }, [guardEcho, onOpError, resyncTasks, predictPhase]);

  const batchDelete = useCallback(async (ids: string[], opts?: { force?: boolean }) => {
    if (ids.length === 0) return [];
    const idSet = new Set(ids);
    // Capture the rows we're optimistically removing INSIDE the updater (not from a
    // closed-over `tasks`, which would be one render stale) so a partial failure can
    // restore the survivors without a refetch.
    let removed: Task[] = [];
    setTasks((prev) => {
      removed = prev.filter((t) => idSet.has(t.id));
      return prev.filter((t) => !idSet.has(t.id));
    });
    try {
      const { deleted, failed } = await withWriteRetry((opId) => tasksApi.batchDeleteTasks(ids, { ...opts, opId }));
      if (failed.length > 0) {
        // Put the NOT-deleted rows back: the failed ids are exactly what survived.
        const deletedIds = new Set(deleted.map((t) => t.id));
        const restore = removed.filter((t) => !deletedIds.has(t.id));
        if (restore.length > 0) {
          setTasks((prev) => {
            const present = new Set(prev.map((t) => t.id));
            const missing = restore.filter((t) => !present.has(t.id));
            return missing.length > 0 ? [...missing, ...prev] : prev;
          });
        }
      }
      return failed;
    } catch (err) {
      onOpError(err as Error, ids);
      return [{ id: ids.join(','), ok: false, error: (err as Error).message }];
    }
  }, [onOpError]);

  // Local-only batch patch — NO API call, NO echo guard. One setTasks pass for
  // all entries so dependent optimistic UI (e.g. a cross-tier drag that changes
  // focus_tier + several pin_orders) commits in a single frame. Callers own
  // persistence; the WS echo of their API call later merges as the correction.
  // Unknown ids are skipped (a patch for a task not yet in the list is a no-op).
  // `pending`: the caller's write is still out, so the patch is held like
  // holdOptimistic's until the returned settle runs. Without it, a list read that
  // LEFT after the patch but was answered before the write landed drew the old
  // values back (a project rename's rows jumped back to the old group header when
  // another writer's bulk event refetched the list mid-rename).
  // `server`: the patch is a snapshot the server answered (the Focus Bar's pull of another
  // window's change), not something the person did here: it may wait for his typing like any
  // server write. A row that already holds every patched value stays the same object, so a
  // snapshot that changes nothing writes nothing (review r1 N2, N3).
  const patchTasksLocal = useCallback((patches: Record<string, Partial<Task>>, opts?: { pending?: boolean; server?: boolean }): (() => void) => {
    const pending = opts?.pending === true;
    noteLocalEdits(patches, pending, beforesOf(patches));
    const ids = Object.keys(patches);
    let settled = !pending;
    const settle = () => { if (!settled) { settled = true; settleLocalEdits(ids); } };
    (opts?.server ? setServerList : setTasks)((prev) => {
      let changed = false;
      const next = prev.map((t) => {
        const patch = patches[t.id];
        if (!patch || patchHeld(t, patch)) return t;
        changed = true;
        return { ...t, ...patch };
      });
      return changed ? next : prev;
    });
    return settle;
  }, []);

  // ── Virtual task groups ── (optimistic group_id flips + API; WS groups-changed
  // reconciles labels/membership; on error we refetch to resync.)
  const groupTasksCb = useCallback((taskIds: string[], label?: string, opts?: { moveInto?: string }) => {
    // A move lands in the destination project at once; the folder follows the response.
    const moveInto = opts?.moveInto;
    if (moveInto !== undefined) {
      const movers = new Set(taskIds.slice(1));
      setTasks((prev) => prev.map((t) => movers.has(t.id) ? { ...t, project: moveInto, group_id: undefined } : t));
    }
    tasksApi.createTaskGroup(taskIds, label, { move: moveInto !== undefined })
      .then((g) => {
        setTasks((prev) => prev.map((t) => g.member_ids.includes(t.id) ? { ...t, group_id: g.group_id } : t));
        setTaskGroups({ ...taskGroupsNow.current, [g.group_id]: g.label });
        if (moveInto !== undefined) { refetch(); refetchGroups(); }
      })
      .catch((err) => { onOpError(err, taskIds); refetchGroups(); });
  }, [onOpError, refetch, refetchGroups]);

  const addToGroupCb = useCallback((groupId: string, taskIds: string[], opts?: { moveInto?: string; after?: PromiseLike<unknown> }) => {
    // Optimistic: flip the dragged tasks' group_id (and, for a move, project)
    // immediately. The backend absorbs any group the dragged task already belonged
    // to, so on success we refetch to pick up those side effects.
    const idSet = new Set(taskIds);
    const moveInto = opts?.moveInto;
    const fields: Partial<Task> = { group_id: groupId, ...(moveInto !== undefined ? { project: moveInto } : {}) };
    const groupPatch = Object.fromEntries(taskIds.map((id) => [id, fields]));
    noteLocalEdits(groupPatch, true, beforesOf(groupPatch));
    setTasks((prev) => prev.map((t) => idSet.has(t.id) ? { ...t, ...fields } : t));
    const send = () => tasksApi.addTasksToGroup(groupId, taskIds, { move: moveInto !== undefined })
      .then((g) => {
        settleLocalEdits(taskIds);
        setTasks((prev) => prev.map((t) => g.member_ids.includes(t.id) ? { ...t, group_id: g.group_id } : t));
        setTaskGroups({ ...taskGroupsNow.current, [g.group_id]: g.label });
        refetch(); refetchGroups();
      })
      .catch((err) => { settleLocalEdits(taskIds); onOpError(err, taskIds); refetchGroups(); });
    // Behind the caller's own write: the refetch after this one then reads both, not
    // a pin order from before the drop (which drew the card first in its folder).
    if (opts?.after) void Promise.resolve(opts.after).then(send, send);
    else void send();
  }, [onOpError, refetch, refetchGroups]);

  const ungroupTasksCb = useCallback((taskIds: string[]) => {
    const idSet = new Set(taskIds);
    const ungroupPatch = Object.fromEntries(taskIds.map((id) => [id, { group_id: undefined }]));
    noteLocalEdits(ungroupPatch, true, beforesOf(ungroupPatch));
    setTasks((prev) => prev.map((t) => idSet.has(t.id) ? { ...t, group_id: undefined } : t));
    // Removing a member can auto-dissolve the whole group (backend prunes groups left
    // with <2 members), which also ungroups the lone survivor — a task NOT in taskIds.
    // The optimistic flip above only clears the removed ids, so refetch on success to
    // pick up the survivor's cleared group_id (the WS event may also arrive, but a
    // direct refetch makes the resync deterministic).
    tasksApi.removeTasksFromGroup(taskIds)
      .then(() => { settleLocalEdits(taskIds); refetch(); refetchGroups(); })
      .catch((err) => { settleLocalEdits(taskIds); onOpError(err, taskIds); refetchGroups(); });
  }, [onOpError, refetch, refetchGroups]);

  const renameGroupCb = useCallback((groupId: string, label: string) => {
    setTaskGroups({ ...taskGroupsNow.current, [groupId]: label });
    tasksApi.renameTaskGroup(groupId, label)
      .catch((err) => { onOpError(err); refetchGroups(); });
  }, [onOpError, refetchGroups]);

  const setGroupHiddenCb = useCallback((groupId: string, hidden: boolean) => {
    // Optimistic flip so the group vanishes/reappears in the Focus area instantly.
    const nextHidden = new Set(hiddenGroupsNow.current);
    if (hidden) nextHidden.add(groupId); else nextHidden.delete(groupId);
    setHiddenGroups(nextHidden);
    tasksApi.setTaskGroupHidden(groupId, hidden)
      .catch((err) => { onOpError(err); refetchGroups(); });
  }, [onOpError, refetchGroups]);

  const createFolderCb = useCallback((label: string, project: string, parentId?: string) => {
    tasksApi.createEmptyFolder(label, project, parentId)
      .then((f) => {
        setTaskGroups({ ...taskGroupsNow.current, [f.group_id]: f.label });
        setFolderMeta({
          ...folderMetaNow.current,
          [f.group_id]: { project: f.project, ...(f.parent_id ? { parent_id: f.parent_id } : {}), memberCount: 0 },
        });
      })
      .catch((err) => { onOpError(err); refetchGroups(); });
  }, [onOpError, refetchGroups]);

  const deleteFolderCb = useCallback((groupId: string) => {
    // Optimistic: drop the folder row and release its members in place.
    const { [groupId]: _label, ...labels } = taskGroupsNow.current;
    setTaskGroups(labels);
    const { [groupId]: _meta, ...meta } = folderMetaNow.current;
    setFolderMeta(meta);
    let members: string[] = [];
    setTasks((prev) => {
      members = prev.filter((t) => t.group_id === groupId).map((t) => t.id);
      return prev.map((t) => t.group_id === groupId ? { ...t, group_id: undefined } : t);
    });
    tasksApi.deleteTaskFolder(groupId)
      .then(() => { refetch(); refetchGroups(); })
      .catch((err) => { onOpError(err, members); refetchGroups(); });
  }, [onOpError, refetch, refetchGroups]);

  const setFolderParentCb = useCallback((groupId: string, parentId: string | null) => {
    const cur = folderMetaNow.current[groupId];
    if (cur) {
      const next = { ...cur };
      if (parentId) next.parent_id = parentId; else delete next.parent_id;
      setFolderMeta({ ...folderMetaNow.current, [groupId]: next });
    }
    tasksApi.setTaskFolderParent(groupId, parentId)
      .catch((err) => { onOpError(err); refetchGroups(); });
  }, [onOpError, refetchGroups]);

  // Move a whole folder across projects. Optimistic on the two things the UI reads
  // to place a folder row, for the folder's whole subtree as the registry knows it:
  // each folder's project and every member's project (the server moves the same
  // subtree; its `task:groups-changed` event settles anything the registry missed).
  //
  // Three things this path is careful about:
  //  · It SNAPSHOTS what it overwrites and restores it on failure (same duty as
  //    create's tmp-row removal). Without that, a rejected move left the folder
  //    and its members drawn under a project the server never accepted.
  //  · The root's `parent_id` is dropped, not carried: it becomes TOP-LEVEL in
  //    the destination (its old parent stays behind), so keeping the stale id
  //    would nest it under a folder in another project until the refetch landed.
  //  · No success refetch — the WS `task:groups-changed` handler above already
  //    refetches both the task list and the folder registry.
  const movingFolders = useRef<Set<string>>(new Set());
  const moveFolderToProjectCb = useCallback((groupId: string, project: string): Promise<boolean> => {
    // One move per folder at a time: a second one would snapshot the FIRST
    // move's optimistic state as "previous" and restore that on failure.
    if (movingFolders.current.has(groupId)) {
      log.info('tasks', 'folder move already in flight → ignored', { groupId, project });
      return Promise.resolve(false);
    }
    movingFolders.current.add(groupId);
    // The server moves the folder's whole subtree (its subfolders and their cards).
    const heldMeta = folderMetaNow.current;
    const subtree = folderSubtreeIds(groupId, heldMeta);
    const prevMeta: Record<string, FolderMeta> = {};
    let prevProjects: Array<[string, string]> = [];
    if (heldMeta[groupId]) {
      const nextMeta = { ...heldMeta };
      for (const gid of subtree) {
        const cur = heldMeta[gid];
        if (!cur) continue;
        prevMeta[gid] = cur;
        const next: FolderMeta = { ...cur, project };
        if (gid === groupId) delete next.parent_id;
        nextMeta[gid] = next;
      }
      setFolderMeta(nextMeta);
    }
    setTasks((prev) => {
      prevProjects = prev.filter((t) => t.group_id && subtree.has(t.group_id)).map((t) => [t.id, t.project ?? '']);
      return prev.map((t) => (t.group_id && subtree.has(t.group_id) ? { ...t, project } : t));
    });
    return tasksApi.moveFolderToProject(groupId, project)
      .then((res) => {
        // Local members always move; provider-backed ones can fail individually.
        // The move itself succeeded, so no rollback — but silence here would
        // leave the user believing every task made it.
        if (res.failed?.length) {
          showOperationError(`Folder moved, but ${res.failed.length} synced task(s) failed to move: ${res.failed[0].error}`);
        }
        return true;
      })
      .catch((err) => {
        const next = { ...folderMetaNow.current };
        for (const [gid, meta] of Object.entries(prevMeta)) if (next[gid]) next[gid] = meta;
        setFolderMeta(next);
        if (prevProjects.length) {
          const restore = new Map(prevProjects);
          setTasks((prev) => prev.map((t) => (restore.has(t.id) ? { ...t, project: restore.get(t.id)! } : t)));
        }
        // onOpError shows the banner AND refetches the task list; the folder
        // registry needs its own refetch.
        onOpError(err as Error);
        refetchGroups();
        return false;
      })
      .finally(() => { movingFolders.current.delete(groupId); });
  }, [onOpError, refetchGroups, showOperationError]);

  const ensureAllTasks = useCallback(() => {
    if (wantAllTasks.current) return;
    wantAllTasks.current = true;
    log.info('tasks', 'loading the completed archive');
    refetch();
  }, [refetch]);

  return { tasks: shownRows, liveTasks, ownWrites, taskGroups, hiddenGroups, folderMeta, loading, refreshing, completedHidden: shownCompletedHidden, ensureAllTasks, error, operationError, clearOperationError, showOperationError, refetch, create, update, toggleComplete, complete, setPhase, reorder, moveTask, reparentTask, bakeOrder, deleteTask, hideTasks, unhideTasks, setPluginField, batchSetPluginField, batchSetPhase, batchDelete, patchTasksLocal, predictStatus, guardEcho, groupTasks: groupTasksCb, addToGroup: addToGroupCb, ungroupTasks: ungroupTasksCb, renameGroup: renameGroupCb, setGroupHidden: setGroupHiddenCb, createFolder: createFolderCb, deleteFolder: deleteFolderCb, setFolderParent: setFolderParentCb, moveFolderToProject: moveFolderToProjectCb };
}
