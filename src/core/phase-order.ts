/**
 * The task lifecycle's tables: the five phases in order, and how they map to the three statuses.
 * The ONE place the lifecycle is declared (phase.ts, the state machine, re-exports each). Its own
 * module, with no runtime imports, so the task ops (src/ops/tasks.ts), which the slim CLI bundles
 * whole (src/cli-fast.ts), read the phases without loading the state machine and the session store
 * behind it.
 */
import type { TaskPhase, TaskStatus } from './types.js';

// ── Phase → Status (5 → 3) ──

export const PHASE_TO_STATUS: Record<TaskPhase, TaskStatus> = {
  TODO: 'todo',
  WAITING: 'todo',
  IN_PROGRESS: 'in_progress',
  NEED_ACTION: 'in_progress',
  COMPLETE: 'done',
};

// ── Status → Default Phase (3 → 5, for migration) ──

export const STATUS_TO_DEFAULT_PHASE: Record<TaskStatus, TaskPhase> = {
  todo: 'TODO',
  in_progress: 'IN_PROGRESS',
  done: 'COMPLETE',
};

// ── Ordered phases (for cycle) ──

export const PHASE_ORDER: TaskPhase[] = [
  'TODO',
  'WAITING',
  'IN_PROGRESS',
  'NEED_ACTION',
  'COMPLETE',
];

export const VALID_PHASES = new Set<string>(PHASE_ORDER);
