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
 * `reused` tells the caller to start nothing (ops/tasks.ts), so a keyed create answered here says it only once
 * the task has a session. Until then its own start never came (this server stopped between the two, or
 * refused it for now): it keeps its first answer, and the caller's start goes on, under its own op id, which
 * two such calls at once share. Any other create keeps its first answer. The same op id with another key is
 * another create (`other-key`): never answered with the first one's task. A task gone since is named by its
 * id: it is never made again.
 */
import { taskIdForKey } from '../../core/task-create-key.js';
import type { LedgerOutcome } from '../../core/offline-merge/ledger.js';

const CREATE_ROUTE_RE = /^POST \/api\/(v1\/)?tasks\/?$/;

/** The id a create's idempotency_key gives its task; undefined for a create with none and for any other write. */
export function keyTaskIdOf(route: string, body: unknown): string | undefined {
  if (!CREATE_ROUTE_RE.test(route)) return undefined;
  const key = (body as { idempotency_key?: unknown } | null | undefined)?.idempotency_key;
  return typeof key === 'string' && key ? taskIdForKey(key) : undefined;
}

/** The task a stored answer names. */
function answeredTask(body: string | undefined): string | undefined {
  try {
    const id = (JSON.parse(body ?? '') as { task?: { id?: unknown } } | null)?.task?.id;
    return typeof id === 'string' ? id : undefined;
  } catch { return undefined; }
}

/** The task a create sent again is about, `other-key`, or null: the ledger's own row answers it. */
export function taskOfCreateAgain(first: LedgerOutcome, route: string, body: unknown): { id: string } | 'other-key' | null {
  if (first.outcome !== 'applied' || !CREATE_ROUTE_RE.test(route)) return null;
  const asked = keyTaskIdOf(route, body);
  const held = first.keyTaskId ?? first.taskId ?? answeredTask(first.body);
  if (asked !== undefined && held !== undefined && asked !== held) return 'other-key';
  const id = first.source === 'drain' ? first.taskId : asked;
  return id ? { id } : null;
}

/** That answer, in the route's own shape. Null: the first answer stands. */
export async function answerOfCreateAgain(first: LedgerOutcome, route: string, id: string): Promise<{ status: number; body: { task: unknown; reused?: true } } | null> {
  const { getTask } = await import('../../core/task-manager.js');
  const task = await getTask(id).catch(() => null);
  if (task?.id !== id) return first.body === undefined ? { status: 200, body: { task: { id }, reused: true } } : null;
  const started = first.source === 'drain' || await (await import('../../core/routines/run-start.js')).taskHasSession(id);
  if (!started && first.body !== undefined) return null;
  const { projectTask } = await import('../../core/task-projection.js');
  const shown = CREATE_ROUTE_RE.exec(route)?.[1] ? projectTask(task) : task;
  // Its first answer was too large to keep: said again, and still not `reused`.
  return started ? { status: 200, body: { task: shown, reused: true } } : { status: first.status ?? 201, body: { task: shown } };
}
