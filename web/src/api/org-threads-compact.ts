/**
 * Compact on one node's threads (experiment threads_compact; src/web/routes/org-threads-compact-v1.ts):
 * several replies he has not read on one thread, combined into one by the agent that keeps it. Neither call marks anything read.
 * The page draws nothing from their answers: the record comes with the node's next read of its threads.
 */
import { keepWrite } from './kept-writes';
import { ApiError } from './api-error';
import { errorBodyCode } from './coming-back-codes';
import { ownerField } from './thread-owner';
import type { OrganizeSent } from './org-organize';

/**
 * What a press did: whom it asked to combine the replies (`asked`; nothing is combined by the press
 * itself), and the threads nobody was asked about, with why (`few`, `closed`, ...).
 */
export interface ThreadsCompactRun {
  compacted: Array<{ thread: string; title: string; parts: number; model: boolean; at?: string }>;
  skipped: Array<{ thread: string; why: string }>;
  asked?: OrganizeSent;
}

const QUIET = [400, 404, 409, 501];

/**
 * Ask the agent that keeps it to combine the unread replies of one thread of `node` (left out: every thread of the node that has some).
 * `owner`: the task whose record the card drew (a card of a task below), so the server takes that
 * record and never the node's own by the same id (thread-owner.ts ownerField).
 */
export async function runThreadsCompact(node: string, thread?: string, owner?: string): Promise<ThreadsCompactRun> {
  return keepWrite<ThreadsCompactRun>({ method: 'POST', path: '/api/v1/org/threads-compact/run', body: { node, ...(thread ? { thread, ...ownerField(owner, node) } : {}) }, quiet: QUIET, ...(thread ? { node, thread } : {}) });
}

/**
 * Take a thread's compact off: its replies are separate again. `undone` false: it had none. `at`: the
 * time of the record the caller saw drawn (`owner`: as runThreadsCompact's); when the thread's record is another one by now, the server
 * answers 409 `stale` and changes nothing.
 */
export async function undoThreadsCompact(node: string, thread: string, at?: string, owner?: string): Promise<{ undone: boolean }> {
  return keepWrite<{ undone: boolean }>({ method: 'POST', path: '/api/v1/org/threads-compact/undo', body: { node, thread, ...(at ? { at } : {}), ...ownerField(owner, node) }, quiet: QUIET, node, thread });
}

/** The server refused an Undo because the thread's record is another one by now (409 `stale`): nothing was undone. Pure. */
export function compactUndoStale(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && errorBodyCode(err.body) === 'stale';
}
