/**
 * Compact on one node's threads (experiment threads_compact; src/web/routes/org-threads-compact-v1.ts):
 * several replies he has not read on one thread, combined into one. Neither call marks anything read.
 * The page draws nothing from their answers: the record comes with the node's next read of its threads.
 */
import { apiPost } from './client';
import { ApiError } from './api-error';
import { errorBodyCode } from './coming-back-codes';

/**
 * What a run did: the threads it combined, and the ones it left with why (`few`, `changed`, `later`, ...).
 * `at`: the time of the record the run wrote on that thread, which an Undo of it names (a server from
 * before it answers none).
 */
export interface ThreadsCompactRun {
  compacted: Array<{ thread: string; title: string; parts: number; model: boolean; at?: string }>;
  skipped: Array<{ thread: string; why: string }>;
}

const QUIET = { quietStatuses: [400, 404, 409, 501] };

/** Combine the unread replies of one thread of `node` (left out: every thread of the node that has some). */
export async function runThreadsCompact(node: string, thread?: string): Promise<ThreadsCompactRun> {
  return apiPost<ThreadsCompactRun>('/api/v1/org/threads-compact/run', { node, ...(thread ? { thread } : {}) }, QUIET);
}

/**
 * Take a thread's compact off: its replies are separate again. `undone` false: it had none. `at`: the
 * time of the record the caller saw drawn; when the thread's record is another one by now, the server
 * answers 409 `stale` and changes nothing.
 */
export async function undoThreadsCompact(node: string, thread: string, at?: string): Promise<{ undone: boolean }> {
  return apiPost<{ undone: boolean }>('/api/v1/org/threads-compact/undo', { node, thread, ...(at ? { at } : {}) }, QUIET);
}

/** The server refused an Undo because the thread's record is another one by now (409 `stale`): nothing was undone. Pure. */
export function compactUndoStale(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && errorBodyCode(err.body) === 'stale';
}
