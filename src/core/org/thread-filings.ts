/**
 * A person's message filed under one of a node's Threads after the send that carried it answered.
 *
 * Why (2026-12-08): on the Mac, the send's answer waited for that filing (a locked write of the
 * node's threads): 46 ms at the median and 80 ms at p90 of the sends whose server part took 100 ms
 * or more, the biggest step of the send, and 3 to 5 s in the slow ones. The user's send budget is
 * 200 ms from Enter to the answer on screen, and half his sends were over it.
 *
 * What stays the same: the filing still runs only after the message is safely queued, and in the
 * order the sends were made (one chain per node). Every read and write of that node's threads
 * through the store (threads-store.ts readThreads, mutateThreads) waits for the filings pending on
 * it first, so no reader sees the thread before the message the send told the session about. A
 * filing's own reads and writes of its node do not wait for themselves; a wait never lasts more
 * than FILING_WAIT_MS (a filing stuck behind a lock delays its readers, never holds them).
 *
 * Only the plain filing on the node's own thread is deferred (thread-capture.ts `afterAnswer`): a
 * Threads switch, a reply on another node's thread and a moved thread's follow-up still finish
 * before the send answers, as their readers (the task store, the other node) do not wait here.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { log } from '../../logging/index.js';

export const FILING_WAIT_MS = 2_000;

const pending = new Map<string, Promise<void>>();
/** The node whose filing this async context runs (its reads of that node do not wait for it). */
const filingOf = new AsyncLocalStorage<string>();

/** Run `write` after the filings already pending on `taskId`; answers at once. Never rejects. */
export function fileAfterSend(taskId: string, write: () => Promise<void>): Promise<void> {
  const prev = pending.get(taskId);
  const run = () => filingOf.run(taskId, write);
  const p = (prev ? prev.then(run) : run()).catch((err: unknown) => {
    log.session.warn('org threads: message not filed after its send', { taskId, error: err instanceof Error ? err.message : String(err) });
  });
  pending.set(taskId, p);
  void p.then(() => { if (pending.get(taskId) === p) pending.delete(taskId); });
  return p;
}

/** Wait (at most FILING_WAIT_MS) for the filings pending on `taskId`; none, or inside its own filing: no wait. */
export function filingsSettled(taskId: string): Promise<void> | undefined {
  if (filingOf.getStore() === taskId) return undefined;
  const p = pending.get(taskId);
  if (!p) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<void>((resolve) => { timer = setTimeout(resolve, FILING_WAIT_MS); });
  return Promise.race([p, cap]).finally(() => clearTimeout(timer));
}

/** Every pending filing, for a stop (bounded by its caller). */
export async function allFilingsSettled(): Promise<void> {
  await Promise.all([...pending.values()]);
}

/** Nodes with a filing still pending: for tests. */
export function pendingFilings(): number {
  return pending.size;
}
