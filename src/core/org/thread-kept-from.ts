/**
 * Who has a thread a task keeps private, the one rule every door asks: the private task itself, a task
 * the thread was handed to (named on it, `tasks`, by the private task or by one that has it already), Main, and he himself on his
 * page (the route's gate: web/routes/thread-kept-gate.ts). Every other task is kept from it: it may add plain messages there
 * and nothing else (the store's rule, thread-kept-write.ts), it is told the id alone, and no refusal quotes its question,
 * title or choices. Which tasks keep theirs is keptFrom below (private-tasks/agents-kept.ts).
 */
import type { OrgThread } from './threads-model.js';
import type { Task } from '../types.js';
import type { AgentsKeptTask } from '../private-tasks/agents-kept.js';

/** The one sentence a kept thread is told by: nothing of it beside its id. */
export const keptWords = (id: string): string => `Thread ${id} is kept private by its task.`;

/** Whether task `viewer` is kept from `thread`, which lives on `node` (`tasks` as they stood before the call). */
export async function keptFromTask(viewer: string, node: string | undefined, thread: Pick<OrgThread, 'tasks'> | undefined): Promise<boolean> {
  if (!node || node === viewer || (thread?.tasks ?? []).includes(viewer)) return false;
  return keptNodeFrom(viewer, node);
}

/** Whether every thread on `node` is kept from task `viewer` but those handed to it: Main has them all, as it leads every task. */
export async function keptNodeFrom(viewer: string, node: string): Promise<boolean> {
  if (node === viewer || !(await (await import('./thread-popup.js')).keptFromViewer(viewer))(node)) return false;
  if (!viewer) return true;
  const { isMainAgentTask } = await import('./main-stays-active.js');
  return !isMainAgentTask(await (await import('../task-manager.js')).getTask(viewer).catch(() => null));
}

/** A task as the rule reads it: its place, its hold, and the text its hold may be judged by. */
export type KeptTask = AgentsKeptTask & Pick<Task, 'org_role'>;

/**
 * Whether `ownerId`'s threads are kept from `viewerId`'s agent: never. A task kept off an outside service (any sync_hold)
 * reads like every other task for the user's other tasks and agents; only what leaves for an outside service is held back
 * (private-tasks/). The one judge every door asks, so no door keeps anything from another task.
 */
export function keptFrom(_ownerId: string, _viewerId: string, _byId: ReadonlyMap<string, KeptTask>): boolean {
  return false;
}

/** keptFromTask over tasks already read (`byId`): for the sentences composed for a reader with the tasks in hand. Pure. */
export function keptFromIn(viewer: string, node: string, thread: Pick<OrgThread, 'tasks'> | undefined, byId: ReadonlyMap<string, KeptTask>): boolean {
  if (node === viewer || (thread?.tasks ?? []).includes(viewer) || byId.get(viewer)?.org_role === 'main') return false;
  return keptFrom(node, viewer, byId);
}
