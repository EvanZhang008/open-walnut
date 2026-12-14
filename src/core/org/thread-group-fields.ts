/**
 * The two fields a thread of GET /api/v1/tasks/:id/threads (and .../threads/:thread) carries while
 * `threads_working_by_task` is on: `group`, the group the one rule puts it in (thread-groups.ts
 * threadGroupOf, with the node's id and the tasks he reads as Working now), and `atWork: true` when
 * one of its tasks is working. A client draws by `group` and never re-implements the rule (the phone
 * holds no task statuses). Off, nothing is added and the answers are as before. One working-set build
 * per request, from the task store's read-only rows (no copy, nothing awaited per thread). With
 * them, `why`: the reason in a few plain words, and `unread`: the ids of his messages whose answers
 * he has not acknowledged, at most five, with `unreadTotal` when there are more (thread-group-why.ts,
 * read from the same rules, nothing stored).
 *
 * `entered` (threads_feed_stable only, thread-entry-read.ts): the group a read draws the thread in and
 * when it entered it, with the same inputs as `group` (entryInputsFor below).
 */
import { atWork, backingNode, workingTaskIds, type WorkingTasks } from './thread-at-work.js';
import { atWorkSwitchOn } from './thread-at-work-switch.js';
import { threadGroupWhy, type GroupedThread, type ThreadGroup } from './thread-groups.js';
import type { EntryInputs } from './thread-entered.js';
import { threadWhy } from './thread-group-why.js';
import { taskByIdIn } from '../task-tree-index.js';

/** `stands`: drawn for him for a reply he has not read (threads_reply_is_card), the group whose word its card reads (thread-groups.ts GroupWhy). */
export interface ThreadGroupFields { group: ThreadGroup; atWork?: true; stands?: ThreadGroup; why: string; unread?: string[]; unreadTotal?: number }

/** The tasks he reads as Working, one build per task-store snapshot (a frozen array per store version) for every reader of a request. */
const workingBySnapshot = new WeakMap<object, WorkingTasks>();
async function workingNow(): Promise<{ rows: readonly import('../types.js').Task[]; working: WorkingTasks }> {
  const rows = await (await import('../task-manager.js')).taskStoreSnapshot();
  let working = workingBySnapshot.get(rows);
  if (!working) workingBySnapshot.set(rows, (working = workingTaskIds(rows)));
  return { rows, working };
}

/**
 * Reads the switch and the tasks once; null with the switch off. `node`: the task whose Threads are read
 * (a lead never backs its own threads: backingNode). `shared`: the answers shared among the node's own
 * threads, as its listing reads them (thread-view.ts nodeShared).
 */
export async function threadGroupFields(node: { id: string; org_role?: string }, now: number): Promise<((t: GroupedThread, listed: boolean, shared?: ReadonlySet<string>) => ThreadGroupFields) | null> {
  if (!(await atWorkSwitchOn())) return null;
  const { working } = await workingNow();
  return (t, listed, shared) => {
    const why = threadGroupWhy(t, listed, now, working, backingNode(node), shared);
    return { group: why.group, ...(why.stands ? { stands: why.stands } : {}), ...(atWork(t, working) ? { atWork: true as const } : {}), ...threadWhy(why, t, now) };
  };
}

/**
 * The inputs a read of node `taskId`'s groups takes beyond its threads (thread-entered.ts
 * EntryInputs): the tasks he reads as Working (with threads_working_by_task on, as `group` above)
 * and the node that backs its own threads. The store stamps each write with the same ones, so a
 * write and a read agree on every thread's group. One task snapshot; never throws ({} on a failure:
 * the read settles what the write could not see).
 */
export async function entryInputsFor(taskId: string): Promise<EntryInputs> {
  try {
    if (!(await atWorkSwitchOn())) return {};
    const { rows, working } = await workingNow();
    // By the list's tree index, not a walk of the board (2026-12-14, his data: 7 to 10 ms a Threads read).
    return { working, backing: backingNode(taskByIdIn(rows, taskId)) };
  } catch {
    return {};
  }
}
