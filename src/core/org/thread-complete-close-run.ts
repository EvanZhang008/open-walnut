/**
 * When a completed task's answered threads close (thread-complete-close.ts, experiment
 * threads_complete_task_closes): on the thread follow pass (thread-follow.ts runThreadFollowPass),
 * which already runs on the primary every few minutes and on task and thread changes, with the task
 * store's snapshot in hand; and once when the switch turns on (user-status-sync.ts reads it on
 * every config change). Never on a replica, nor while the org is off; never on an ephemeral server (a
 * copy of his data) unless a test asks (WALNUT_EPHEMERAL_COMPLETE_CLOSES=1, the browser fixture).
 *
 * One pass reads the nodes that have Threads (a list of ids), keeps those whose task is complete
 * for a day (the snapshot, no read), and reads only their Threads through the shared reader (one
 * parse per version, threads-store.ts readThreads). A node with nothing to close is left without a
 * write; one with something is written once under its lock, the rule judged again on the file as it
 * is then. At most COMPLETE_CLOSES_MAX closes a pass, a yield between nodes. Never a model call.
 */
import { log } from '../../logging/index.js';
import { IS_EPHEMERAL } from '../../constants.js';
import { experimentCache } from '../experimental-cache.js';
import type { Task } from '../types.js';
import { COMPLETE_CLOSES_MAX, completeCloseFile, completeTaskStay } from './thread-complete-close.js';

const flag = experimentCache('threads_complete_task_closes');
/** The switch as last read. */
export const completeClosesNow = flag.now;
/** Tests only. */
export const forgetCompleteCloses = flag.forget;

let running: Promise<number> | null = null;

/**
 * One pass over the completed tasks' Threads, `all` the task store's rows (taskStoreSnapshot).
 * Returns how many threads closed. One pass at a time: a second call while one runs joins it.
 * Never throws.
 */
export function closeCompletedTaskThreads(all: readonly Task[], now: number = Date.now()): Promise<number> {
  running ??= (async () => {
    try {
      if (!(await flag.on())) return 0;
      const { isFollower } = await import('../server-role.js');
      const { isOrgEnabled } = await import('./org-enabled.js');
      if (isFollower() || (IS_EPHEMERAL && process.env.WALNUT_EPHEMERAL_COMPLETE_CLOSES !== '1') || !(await isOrgEnabled())) return 0;
      const byId = new Map(all.map((t) => [t.id, t] as const));
      const store = await import('./threads-store.js');
      let left = COMPLETE_CLOSES_MAX;
      for (const id of await store.threadTaskIds()) {
        if (left <= 0) break;
        const task = byId.get(id);
        if (!task || completeTaskStay(task, now)) continue;
        left -= (await closeOne(task, byId, all, now, left)).length;
        await new Promise<void>((r) => setImmediate(r));
      }
      const closed = COMPLETE_CLOSES_MAX - left;
      if (closed) log.task.info('org threads: completed tasks\' answered threads closed', { closed, more: left <= 0 });
      return closed;
    } catch (err) {
      log.task.warn('org threads: completed tasks\' threads not closed', { error: err instanceof Error ? err.message : String(err) });
      return 0;
    } finally {
      running = null;
    }
  })();
  return running;
}

/** One task's threads that close, closed (at most `max`); their ids. A read first (the shared parse): no write when none closes. */
async function closeOne(task: Task, byId: ReadonlyMap<string, Task>, all: readonly Task[], now: number, max: number): Promise<string[]> {
  const store = await import('./threads-store.js');
  const read = await store.readThreads(task.id);
  if (!completeCloseFile(read, task, { now, tasks: byId, max }).closed.length) return [];
  // A decision asked in a task, the node's own ask: what his view adds, read before the lock as the settle passes do.
  const extras = await (await import('./thread-settle-run.js')).extrasOf(task.id, read.threads, { byId, all });
  const opts = { now, tasks: byId, extras, max };
  if (!completeCloseFile(read, task, opts).closed.length) return [];
  const closed = await store.writeThreadsFor(task.id, (cur) => {
    const r = completeCloseFile(cur, task, opts);
    return { file: r.file, out: r.closed, ...(r.closed.length ? { changed: { kind: 'swept' as const } } : {}) };
  });
  if (closed.length) log.task.info('org threads: answered threads of a completed task closed', { taskId: task.id, completedAt: task.completed_at, closed: closed.length, threads: closed });
  return closed;
}

let seen: boolean | undefined;

/** The switch as every config change reads it (user-status-sync.ts): turned on, the standing cards close. */
export function noteCompleteClosesSwitch(on: boolean): void {
  flag.set(on);
  const turnedOn = seen === false && on;
  seen = on;
  if (!turnedOn) return;
  void import('../task-manager.js').then(async (m) => closeCompletedTaskThreads(await m.taskStoreSnapshot())).catch(() => {});
}

/** Tests only. */
export function resetCompleteClosesRun(): void { seen = undefined; }
