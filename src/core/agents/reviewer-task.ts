/**
 * Which subtasks are reviewers, in ONE module the server and the browser share (types only): the
 * engine split and Engines compared count a reviewer toward its parent's work (engine-split.ts,
 * usage/engine-compare.ts), and Pure leader's Auto never counts one (org/pure-leader-auto.ts:
 * 2026-12-14, a coding task with twelve finished reviews became a Pure leader when a 13th opened).
 * Whoever makes the subtask says it (Task.role), in any language; its title never does. One made before the
 * field is known by the score its review filed (Task.review_score).
 */
import type { Task, TaskRole } from '../types.js';

export function isReviewerTask(task: { parent_task_id?: string; role?: TaskRole; review_score?: Task['review_score'] }): boolean {
  return !!task.parent_task_id && (task.role === 'reviewer' || !!task.review_score);
}
