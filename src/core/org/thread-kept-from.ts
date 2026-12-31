/**
 * Who has a thread a task keeps private (main, 2026-12-31), the one rule every door asks: the private task itself, a task
 * the thread was handed to (named on it, `tasks`, by the private task or by one that has it already), Main, and he himself on his
 * page (the route's gate: web/routes/thread-kept-gate.ts). Every other task is kept from it: it may add plain messages there
 * and nothing else (the store's rule, thread-kept-write.ts), it is told the id alone, and no refusal quotes its question,
 * title or choices. Kept local is thread-popup.ts keptFrom.
 */
import type { OrgThread } from './threads-model.js';

/** The one sentence a kept thread is told by: nothing of it beside its id. */
export const keptWords = (id: string): string => `Thread ${id} is kept private by its task.`;

/** Whether task `viewer` is kept from `thread`, which lives on `node` (`tasks` as they stood before the call). */
export async function keptFromTask(viewer: string, node: string | undefined, thread: Pick<OrgThread, 'tasks'> | undefined): Promise<boolean> {
  if (!node || node === viewer || (thread?.tasks ?? []).includes(viewer)) return false;
  return keptNodeFrom(viewer, node);
}

/** Whether every thread on `node` is kept from task `viewer` but those handed to it: Main has them all (main, 2026-12-31). */
export async function keptNodeFrom(viewer: string, node: string): Promise<boolean> {
  if (node === viewer || !(await (await import('./thread-popup.js')).keptFromViewer(viewer))(node)) return false;
  if (!viewer) return true;
  const { isMainAgentTask } = await import('./main-stays-active.js');
  return !isMainAgentTask(await (await import('../task-manager.js')).getTask(viewer).catch(() => null));
}
