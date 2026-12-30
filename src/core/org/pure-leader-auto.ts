/**
 * Pure leader's Auto rule, in ONE module the server (org/leads-others.ts, a prompt input) and the
 * browser's + menu row (alias `@open-walnut/pure-leader-auto`, web/src/components/sessions/
 * pure-leader-choice.ts) share, so the row's "Auto · On" says what the server does. Browser-safe:
 * it imports only reviewer-task.ts and types.
 *
 * Decided 2026-12-12: a task on Auto leads, and only leads, once it has
 * PURE_LEADER_AUTO_SUBTASKS or more direct subtasks, one still open: done ones
 * count, so a leader of three stays one while it wraps up the last two. A reviewer subtask never
 * counts (2026-12-14: a coding task whose every review is a Walnut subtask, twelve finished, became
 * a Pure leader when the 13th opened and handed its last five lines to a subagent): it checks the
 * task's own work, it does none of it.
 */
import type { TaskRole } from '../types.js';
import { isReviewerTask } from '../agents/reviewer-task.js';

export const PURE_LEADER_AUTO_SUBTASKS = 3;

type Row = { parent_task_id?: string; phase?: string; role?: TaskRole };
export type SubtaskCount = { all: number; open: number };

/** Each task's direct subtasks among `rows` that are not reviewers, and how many of them are open (not COMPLETE). */
export function workerSubtaskCounts(rows: readonly Row[]): Map<string, SubtaskCount> {
  const out = new Map<string, SubtaskCount>();
  for (const t of rows) {
    if (!t.parent_task_id || isReviewerTask(t)) continue;
    const c = out.get(t.parent_task_id) ?? { all: 0, open: 0 };
    c.all += 1;
    if (t.phase !== 'COMPLETE') c.open += 1;
    out.set(t.parent_task_id, c);
  }
  return out;
}

/** Does a task with these counts lead on Auto. */
export const autoLeads = (c: SubtaskCount | undefined): boolean => !!c && c.all >= PURE_LEADER_AUTO_SUBTASKS && c.open > 0;

/** Does Auto make `taskId` a Pure leader, read from `rows` (the browser's task list). */
export function autoLeadsOf(rows: readonly Row[], taskId: string | null | undefined): boolean {
  if (!taskId) return false;
  let all = 0, open = 0;
  for (const t of rows) {
    if (t.parent_task_id !== taskId || isReviewerTask(t)) continue;
    all += 1;
    if (t.phase !== 'COMPLETE') open += 1;
  }
  return autoLeads({ all, open });
}
