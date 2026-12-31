import type { AddTaskInput } from './task-manager.js';
import { addTask, getTask, TaskIdTakenError } from './task-manager.js';
import { createdByKey, KEY_CONFLICT_WORDS, taskIdForKey, validateIdempotencyKey } from './task-create-key.js';

export { createPayloadOf, fingerprint, stableJson, taskIdForKey, validateIdempotencyKey } from './task-create-key.js';

export class TaskCreateConflict extends Error {
  readonly status = 409;
  readonly code = 'idempotency_conflict';
}
/** The task row is the durable fingerprint ledger. Atomic explicit-id insertion is the claim. */
export async function addTaskIdempotently(input: AddTaskInput, key?: string, payload: unknown = input) {
  if (key === undefined) return { ...await addTask(input), reused: false };
  validateIdempotencyKey(key);
  const explicitId = taskIdForKey(key);
  const createdByOp = createdByKey(key, payload, input);
  try { return { ...await addTask({ ...input, explicitId, createdByOp }), reused: false }; }
  catch (error) {
    if (!(error instanceof TaskIdTakenError)) throw error;
    if (error.createdByOp !== createdByOp) throw new TaskCreateConflict(KEY_CONFLICT_WORDS);
    const task = await getTask(explicitId);
    if (task.id !== explicitId) throw new TaskCreateConflict('The original task is unavailable');
    return { task, syncResult: { success: true } as Awaited<ReturnType<typeof addTask>>['syncResult'], reused: true };
  }
}
