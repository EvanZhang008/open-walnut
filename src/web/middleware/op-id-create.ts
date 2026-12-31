/**
 * The answer to a create sent again under an op id the applied-ops ledger holds (op-id.ts), where the
 * ledger's own row cannot say it right: the task it made, as it is now, marked `reused`, the answer the
 * create route gives a key asked again (task-create-idempotency.ts).
 *
 *   a host drain made it          its row has no answer, only the task's id (offline-handover.ts applyTaken):
 *                                 a duplicate with no task in it read as a create that had failed
 *   a keyed create answered here  the first answer reads as a task just made, whose start is still to come;
 *                                 meanwhile the host that asked may have started it
 *
 * Any other create keeps its first answer. A task gone since is named by its id: it is never made again.
 */
import { taskIdForKey } from '../../core/task-create-key.js';
import type { LedgerOutcome } from '../../core/offline-merge/ledger.js';

const CREATE_ROUTE_RE = /^POST \/api\/(v1\/)?tasks\/?$/;

/** The task a create sent again is answered with, or null: the ledger's own row answers it. */
export function taskOfCreateAgain(first: LedgerOutcome, route: string, body: unknown): string | null {
  if (first.outcome !== 'applied' || !CREATE_ROUTE_RE.test(route)) return null;
  if (first.source === 'drain') return first.taskId ?? null;
  const key = (body as { idempotency_key?: unknown } | null | undefined)?.idempotency_key;
  return typeof key === 'string' && key ? taskIdForKey(key) : null;
}

/** That answer, in the route's own shape. Null: the task is gone and the first answer still names it. */
export async function answerOfCreateAgain(first: LedgerOutcome, route: string, id: string): Promise<{ task: unknown; reused: true } | null> {
  const { getTask } = await import('../../core/task-manager.js');
  const task = await getTask(id).catch(() => null);
  if (task?.id !== id) return first.body === undefined ? { task: { id }, reused: true } : null;
  const { projectTask } = await import('../../core/task-projection.js');
  return { task: CREATE_ROUTE_RE.exec(route)?.[1] ? projectTask(task) : task, reused: true };
}
