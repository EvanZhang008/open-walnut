/**
 * Canonical session status labels, colors, and CSS class mappings.
 *
 * THIS IS THE SINGLE SOURCE OF TRUTH for all session status display.
 * Every component that shows session status must import from here.
 * Do NOT define local label/color maps in individual components.
 */
import type { Task } from '@open-walnut/core';
import type { ProcessStatus, TaskPhase } from '@/types/session';
import { USER_STATE_LABELS, shownState, snoozedAhead, stateWord, storedUserState } from '@open-walnut/user-status';
import { idleCompactingStore } from '@/stores/idle-compacting-store';

// ── Session ID resolution ──

/** Resolve the best session ID for a task, falling back through all available slots.
 *  Used by FocusDock and TodoPanel to find a displayable session. */
export function resolveTaskSessionId(task: Task): string | null {
  return task.session_id
    || task.exec_session_id
    || task.plan_session_id
    || (task.session_ids?.length ? task.session_ids[task.session_ids.length - 1] : null)
    || null;
}

/** The task a session belongs to: any of its session slots names it. */
export function taskOfSession(tasks: Iterable<Task>, sessionId: string): Task | undefined {
  for (const task of tasks) {
    if (task.session_id === sessionId || task.exec_session_id === sessionId
      || task.plan_session_id === sessionId || task.session_ids?.includes(sessionId)) return task;
  }
  return undefined;
}

/** "Human action needed" — the task-level red treatment (whole row/card tint).
 *
 *  PHASE-driven, deliberately NOT the `unread` marker (2026-08-14 user report:
 *  "任务是 Agent Complete 为什么没有提醒" — the red tint had been switched to the
 *  unread marker, which clears the moment the task is OPENED, so a task that
 *  still needed action went quiet after one glance). Two distinct semantics,
 *  two distinct affordances:
 *    - red tint  = needs action (this fn) — clears only when the human ACTS
 *      (complete the task, or a new turn pulls the phase back to IN_PROGRESS)
 *    - red dot   = unread output (task.unread) — clears on open
 */
export function taskNeedsAction(task: Task): boolean {
  if (task.status === 'done' || task.phase === 'COMPLETE') return false;
  // The one user status (src/core/user-status.ts) when the server has derived it: a turn
  // that ended with nothing for the user is not "needs you" (2026-10-25). The phase is
  // the fallback for a task not derived yet.
  if (task.user_status) return task.user_status.state === 'needs' && !snoozedAhead(task.user_status, task.start_date, task.org_role === 'main');
  return task.phase === 'NEED_ACTION';
}

export type TaskUserState = 'needs' | 'read' | 'working' | 'waiting' | 'done';

/**
 * The one user state of a task on the web: the server's `user_status` (src/core/user-status.ts,
 * where a snooze, a park and a report are already weighed), else the phase as an older Walnut meant
 * it (`fallbackUserState`). `snoozed`: the caller's own reading of the start date, used only for a
 * task the server has not derived yet. Every web surface that says Needs you, Working or Waiting
 * reads this (tests/core/task-state-ratchet.test.ts).
 */
export function taskUserState(task: Pick<Task, 'phase' | 'status' | 'user_status'> & Partial<Pick<Task, 'start_date' | 'org_role'>>, snoozed = false): TaskUserState {
  if (task.status === 'done' || task.phase === 'COMPLETE') return 'done';
  // A snooze just written reads as one at once, not after the server's next pass (about 1.5 s,
  // the row sat under Needs you that long, at its top).
  if (task.user_status && snoozedAhead(task.user_status, task.start_date, task.org_role === 'main')) return 'waiting';
  if (task.user_status) return storedUserState(task.user_status);
  if (task.phase === 'NEED_ACTION') return snoozed ? 'waiting' : 'needs';
  // Working stays Working while snoozed, as on the server (user-status.ts snoozeOf).
  return task.phase === 'IN_PROGRESS' ? 'working' : 'waiting';
}

/** Color class for the task circle (the clickable open ↔ Completed toggle).
 *
 *  THREE colors, deliberately (2026-08-14 user request — the short-lived
 *  5-state version with red/green circles was "过于复杂"):
 *    grey        = plain task, no session attached
 *    blue        = session attached, not actively working
 *    blue, pulse = session actively running a turn
 *  (done keeps its green check — that's the complete toggle, not a live state.)
 *
 *  Error and waiting are NOT circle states: a session error drives the task
 *  phase to NEED_ACTION which turns the whole row red (taskNeedsAction),
 *  and a permission wait shows as the SessionPill's red "Waiting". The circle
 *  only answers "is anything attached / is it working right now".
 *
 *  `liveStatus` comes from the session-status store (see useTaskCircle) so
 *  the circle updates in real time; callers without a store subscription can
 *  pass the task's enrichment snapshot (`session_status`) instead. */
export function taskCircleClass(
  task: Task,
  liveStatus?: {
    process_status?: string;
    errorMessage?: string | null;
    pendingPermissionTool?: string | null;
  } | null,
): string {
  const isDone = task.status === 'done' || task.phase === 'COMPLETE';
  if (isDone) return 'task-circle-done';
  const sessionId = resolveTaskSessionId(task);
  if (!sessionId) return 'task-circle-todo';
  const s = liveStatus ?? task.session_status ?? null;
  // Walnut's idle compaction runs the CLI but is no work of the task's: it does not read as Working.
  if (s?.process_status === 'running' && !idleCompactingStore.has(sessionId)) return 'task-circle-running';
  return 'task-circle-session';
}

// ── Labels ──

/** Whether a process status is a live process: a turn running or waiting for the next one. */
export function processIsLive(status: string | null | undefined): boolean {
  return status === 'running' || status === 'idle';
}

export const PROCESS_LABELS: Record<ProcessStatus, string> = {
  running: 'Running',
  idle: 'Idle',
  stopped: 'Stopped',
  error: 'Error',
};

/** A task nobody started yet (its phase TODO, its user status a wait of kind `not-started`). */
export const NOT_STARTED_LABEL = 'Not started';
/** A task its session's usage limit stopped, which Walnut continues at the reset (user_status.limit). */
export const LIMITED_LABEL = 'Limited';

/**
 * The words for a PHASE, in the user's status names (2026-11-03, the user's call: no surface he reads
 * shows a phase name such as "Need Action" or "In Progress"). THE one phase-to-words map of the web:
 * filters and the phase menu show these and still store and send the phase itself. A spot that shows
 * the state of one task and holds the task reads `taskStatusLabel` instead, which weighs its real
 * user status. Guard: tests/web/no-phase-words-on-user-surfaces.test.ts.
 */
export const PHASE_LABELS: Record<TaskPhase, string> = {
  TODO: NOT_STARTED_LABEL,
  WAITING: stateWord('waiting'),
  IN_PROGRESS: USER_STATE_LABELS.working,
  NEED_ACTION: USER_STATE_LABELS.needs,
  COMPLETE: USER_STATE_LABELS.done,
};

/**
 * The status words of ONE task, as the user reads it everywhere: its user status (`taskUserState`),
 * To read drawn as Needs you (`shownState`), a wait read as Not started, Snoozed or Waiting.
 * `snoozed`: the caller's reading of the start date, for a task the server has not derived yet.
 */
export function taskStatusLabel(task: Pick<Task, 'phase' | 'status' | 'user_status'> & Partial<Pick<Task, 'session_id'>>, snoozed = false): string {
  const state = shownState(taskUserState(task, snoozed));
  if (state !== 'waiting') return USER_STATE_LABELS[state];
  const us = task.user_status;
  const isSnoozed = us ? !!us.snoozed : snoozed;
  if (!isSnoozed && us?.limit) return LIMITED_LABEL;
  if (!isSnoozed && notStarted(task)) return NOT_STARTED_LABEL;
  return stateWord('waiting', isSnoozed);
}

/** Not started means no session (2026-11-16): a TODO with one is not, as on the server. */
function notStarted(task: Pick<Task, 'phase' | 'user_status'> & Partial<Pick<Task, 'session_id'>>): boolean {
  return task.user_status ? task.user_status.kind === 'not-started' : task.phase === 'TODO' && !task.session_id;
}

/**
 * The status option a status control shows as the task's (its icon, its picked option): the one
 * its label names (taskStatusLabel), never the bare phase. 2026-11-23, the user, on a task parked
 * on its four workers that read "Status: Working" beside a lit Waiting option: "Waiting 就是
 * waiting，working 就是 working。有 sub agent，它也就是 working 啊". Picking an option still
 * writes that phase.
 */
export function taskStatusPhase(task: Pick<Task, 'phase' | 'status' | 'user_status'> & Partial<Pick<Task, 'session_id'>>, snoozed = false): TaskPhase {
  const state = shownState(taskUserState(task, snoozed));
  if (state === 'done') return 'COMPLETE';
  if (state === 'needs') return 'NEED_ACTION';
  if (state === 'working') return 'IN_PROGRESS';
  const us = task.user_status;
  return !(us ? us.snoozed : snoozed) && !us?.limit && notStarted(task) ? 'TODO' : 'WAITING';
}

/**
 * The hover of a task's complete toggle. "Waiting:" only for a task its status control shows as
 * Waiting (taskStatusPhase), never for one not started yet: since 9bcc4b4350 read the user status,
 * every not-started row (its status is waiting, kind not-started) said "Waiting: click to complete".
 */
export function completeToggleTitle(task: Pick<Task, 'phase' | 'status' | 'user_status'> & Partial<Pick<Task, 'session_id'>>, done: boolean): string {
  if (done) return 'Done: click to reopen';
  return taskStatusPhase(task) === 'WAITING' ? 'Waiting: click to complete' : 'Click to complete';
}

// ── Colors ──

export const PROCESS_COLORS: Record<ProcessStatus, string> = {
  running: 'var(--success)',
  idle: 'var(--warning)',
  stopped: 'var(--fg-muted)',
  error: 'var(--error)',
};

/** RED for the derived "Waiting" display state: a pendingPermission
 *  (permission prompt / AskUserQuestion) means the CLI is BLOCKED on a human
 *  click — that is the single most actionable state a session can be in, so it
 *  must be unmissable. Was amber (--warning), which read as "background hum"
 *  next to idle's identical amber; user feedback 2026-08-13: "ask 的时候应该变红".
 *  Keep a dedicated constant so all surfaces stay in sync if it diverges. */
export const WAITING_COLOR = 'var(--error, #ef4444)';

/** DERIVED display state for the status badge — the source of truth stays the
 *  4-value ProcessStatus (frozen /api/v1 contract; iOS parses it). 'waiting'
 *  exists only at the display layer: the CLI reported requires_action (paused
 *  on a permission / plan-approval prompt) — without this derivation the badge
 *  showed a green "Running" while the CLI sat blocked on a human click
 *  (incident 7e26389d: 15h of fake Running on an unapproved ExitPlanMode).
 *  'running' AND 'idle' both derive to waiting: turn-lifecycle races routinely
 *  leave the record 'idle' while a question sits unanswered (incident 67b22d72:
 *  a 2h-pending AskUserQuestion showed a calm amber "Idle"). Staleness is now
 *  handled at the SOURCE (control_cancel_request handler + attach cross-check
 *  + startup heal), so a pendingPermission on a live record is trustworthy.
 *  stopped/error still win: a prompt cannot outlive its process, and those
 *  states must never be masked. */
export function deriveDisplayStatus(
  processStatus: ProcessStatus,
  pendingPermission?: { requestId?: string } | null,
): ProcessStatus | 'waiting' {
  return processIsLive(processStatus) && pendingPermission
    ? 'waiting'
    : processStatus;
}

/** Hover title for the derived 'waiting' badge: which tool + how long. */
export function waitingBadgeTitle(pp: { toolName?: string; receivedAt?: string }, now = Date.now()): string {
  const tool = pp.toolName || 'a tool';
  const since = pp.receivedAt ? Date.parse(pp.receivedAt) : NaN;
  if (!Number.isNaN(since)) {
    const mins = Math.max(0, Math.round((now - since) / 60000));
    const dur = mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
    return `Waiting for approval: ${tool} (${dur})`;
  }
  return `Waiting for approval: ${tool}`;
}

export const PHASE_COLORS: Record<TaskPhase, string> = {
  TODO: '#6b7280',
  WAITING: '#8b5cf6',
  IN_PROGRESS: '#f59e0b',
  NEED_ACTION: '#3b82f6',
  COMPLETE: '#22c55e',
};

// ── Phase picker choices (simplified) ──

/**
 * Phases offered in ALL phase-picker menus: just Not started and Completed.
 * The full lifecycle (IN_PROGRESS → NEED_ACTION → …) still exists in the
 * data model and is set by agents/automation; it's only hidden from manual
 * pickers. If the task currently sits in a hidden phase, that phase is
 * included (between the two) so the active state stays visible and escapable.
 */
export function phasePickerChoices(current?: TaskPhase | string | null): string[] {
  if (current && current !== 'TODO' && current !== 'COMPLETE') {
    return ['TODO', current, 'COMPLETE'];
  }
  return ['TODO', 'COMPLETE'];
}

/**
 * Phase-filter matching for the simplified two-state UI:
 * 'TODO' means "not complete" (any phase except COMPLETE, WAITING included),
 * 'COMPLETE' matches exactly. Other filter values (deep links, saved prefs)
 * still match exactly.
 */
export function matchesPhaseFilter(filter: string, phase: TaskPhase | string | undefined): boolean {
  if (!filter) return true;
  if (filter === 'TODO') return phase !== 'COMPLETE';
  return phase === filter;
}

// ── Composite helpers ──

/** Single color for indicators that combine process status and task phase.
 *  Running = IN_PROGRESS color, error = red, otherwise = PHASE_COLORS[phase]. */
export function compositePhaseColor(ps: ProcessStatus, phase: TaskPhase | undefined): string {
  if (ps === 'running') return PHASE_COLORS.IN_PROGRESS;
  if (ps === 'error') return PROCESS_COLORS.error;
  return phase ? (PHASE_COLORS[phase] ?? '#6b7280') : '#6b7280';
}

// ── CSS class suffix for SessionPill ──

/** Maps phase to the CSS class suffix used by .task-session-pill-{suffix}.
 *  These match the renamed CSS classes in globals.css. */
export function pillPhaseClassSuffix(phase: TaskPhase | string | undefined): string {
  switch (phase) {
    case 'IN_PROGRESS': return 'running';
    case 'NEED_ACTION': return 'agent-complete';
    case 'COMPLETE': return 'completed';
    case 'TODO': return 'agent-complete';
    case 'WAITING': return 'agent-complete';
    default: return 'agent-complete';
  }
}
