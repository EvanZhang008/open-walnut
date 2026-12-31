/**
 * Who has a thread a task keeps private (main, 2026-12-31), the one rule every door asks: the private task itself, a task
 * the thread was handed to (named on it, `tasks`, by the private task or by one that has it already), and he himself on his
 * page (the route's gate: web/routes/thread-kept-gate.ts). Every other task is kept from it: it may write a plain reply or an
 * update there and is told the id alone, it may not take or widen it (a merge on either side, a split, a move, an Undo of
 * those, naming tasks on it), and no refusal quotes its question, title or choices. Kept local is thread-popup.ts keptFrom.
 */
import type { OrgThread } from './threads-model.js';

/** The one sentence a kept thread is told by: nothing of it beside its id. */
export const keptWords = (id: string): string => `Thread ${id} is kept private by its task.`;

/** Whether task `viewer` is kept from `thread`, which lives on `node` (`tasks` as they stood before the call). */
export async function keptFromTask(viewer: string, node: string | undefined, thread: Pick<OrgThread, 'tasks'> | undefined): Promise<boolean> {
  if (!node || node === viewer || (thread?.tasks ?? []).includes(viewer)) return false;
  return (await (await import('./thread-popup.js')).keptFromViewer(viewer))(node);
}
