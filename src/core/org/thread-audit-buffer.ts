/**
 * New threads gather, then the node's thread check runs (2026-11-29, the user, paraphrased: when
 * tasks below a node open threads, they gather in a buffer, and the parent is invoked to process
 * them once it holds about five or every thirty minutes). The check that finds two cards on one
 * matter (thread-audit.ts) is what processes the buffer: each node counts the threads opened since
 * its last pass that show on it (its own, and with threads_pop_up a task below's that waits on him),
 * and its pass runs once BUFFER_COUNT gathered or BUFFER_WAIT_MS after the first, whichever comes
 * first. Any pass of the node (the clock's, the soon read's) empties its buffer. The pass's own
 * conditions (leader, switch, org on, the node keeps Threads) decide whether it runs at all; a pair it
 * judges the same reaches the node as the check tells any finding (thread-audit-tell.ts).
 * Memory only: a restart forgets what gathered, and the clock's next pass reads it.
 */
import { log } from '../../logging/index.js';

/** How many new threads, or how long after the first, before the node's pass runs. */
export const BUFFER_COUNT = 5;
export const BUFFER_WAIT_MS = 30 * 60_000;

const envNumber = (name: string, min: number): number | undefined => {
  const raw = process.env[name];
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= min ? n : undefined;
};

/** The two numbers, with WALNUT_THREAD_BUFFER_COUNT and WALNUT_THREAD_BUFFER_MS for tests. */
export function bufferLimits(): { count: number; waitMs: number } {
  return { count: envNumber('WALNUT_THREAD_BUFFER_COUNT', 1) ?? BUFFER_COUNT, waitMs: envNumber('WALNUT_THREAD_BUFFER_MS', 0) ?? BUFFER_WAIT_MS };
}

/** In how many ms a buffer of `count` opens, the first at `firstAt`, is read: 0 for now. Pure. */
export function bufferDue(count: number, firstAt: number, now: number, limits = bufferLimits()): number {
  if (count >= limits.count) return 0;
  return Math.max(0, firstAt + limits.waitMs - now);
}

interface Gathered { count: number; firstAt: number; timer?: ReturnType<typeof setTimeout> }
const gathered = new Map<string, Gathered>();

function forget(nodeId: string): void {
  const g = gathered.get(nodeId);
  if (g?.timer) clearTimeout(g.timer);
  gathered.delete(nodeId);
}

/** The buffer read: one pass of the node, as the soon read runs it (buffered: no two-card floor). */
function flush(nodeId: string): void {
  forget(nodeId);
  void import('./thread-audit.js')
    .then((m) => m.runThreadAuditSoon(nodeId, Date.now(), { buffered: true }))
    .catch((err) => log.task.warn('thread audit: the buffered read failed', { taskId: nodeId, error: err instanceof Error ? err.message : String(err) }));
}

/** `n` new threads that show on `nodeId`: its pass runs now when the buffer is full, else when its wait ends. */
export function noteOpened(nodeId: string, n: number, now = Date.now()): void {
  if (!(n > 0)) return;
  const g = gathered.get(nodeId) ?? { count: 0, firstAt: now };
  g.count += n;
  gathered.set(nodeId, g);
  const wait = bufferDue(g.count, g.firstAt, now);
  if (wait === 0) { flush(nodeId); return; }
  if (!g.timer) {
    g.timer = setTimeout(() => flush(nodeId), wait);
    g.timer.unref?.();
  }
}

/** A pass of the node ran: what gathered was read with it. */
export function bufferPassed(nodeId: string): void {
  forget(nodeId);
}

/** Every buffer dropped (the check's clock stopped). */
export function clearBuffers(): void {
  for (const id of [...gathered.keys()]) forget(id);
}

/** Tests: each node's gathered count. */
export function buffersNow(): Record<string, number> {
  return Object.fromEntries([...gathered].map(([id, g]) => [id, g.count]));
}

/**
 * The nodes a change that opened `n` threads on `taskId` shows on: the task itself, and with
 * threads_pop_up the nodes above it when the thread it opened waits on him (thread-popup.ts
 * listedAbove lists only such). Never throws.
 */
export async function gatherOpened(taskId: string, threadId: string | undefined, n: number, now = Date.now()): Promise<void> {
  try {
    noteOpened(taskId, n, now);
    if (!threadId) return;
    const popup = await import('./thread-popup.js');
    if (!(await popup.threadsPopUpOn())) return;
    const t = (await (await import('./threads-store.js')).readThreads(taskId)).threads.find((x) => x.id === threadId);
    if (!t || t.closed || t.state !== 'needs') return;
    for (const viewer of await popup.viewerIdsOf(taskId)) noteOpened(viewer, 1, now);
  } catch (err) {
    log.task.warn('thread audit: new threads not gathered', { taskId, error: err instanceof Error ? err.message : String(err) });
  }
}
