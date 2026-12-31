/**
 * Holds that must not outlive their reason (Task.sync_hold), kept in line with the records:
 *
 *   - One taken from a parent (`from_parent`) lasts only while that parent is kept local. Once the
 *     parent is not (sent, made local with its project, moved, swapped for another parent), the
 *     task is judged on its own text, like a new one. Before, no path did this: a subtask stayed
 *     out of its project's service, with a frozen copy there, long after its parent was free.
 *   - A check with no answer (`no_answer`: a timeout, a model error) runs again, later each time.
 *
 * Both go back to `checking` and through the one gate (sync-gate.ts), so nothing leaves unjudged.
 * A hold decided for the task itself (the rules, a person's or an agent's Local) is never touched.
 * It reads the rows, not the event that changed them, so a path added later is covered: an event
 * only makes it sooner. A parent that is gone keeps its subtasks local: nobody can say it was freed.
 *
 * A hold an older Walnut wrote has no mark. One whose parent is kept local since before it gets
 * the mark, which sends nothing; one whose parent was freed is left as it is, also when that
 * parent is kept local again later: lifting it would send what was written since with nobody
 * asking, so a person sends it (its Sync row).
 */
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { log } from '../../logging/index.js';
import { withBackgroundTurn } from '../background-turns.js';
import { bus, EventNames } from '../event-bus.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { SyncHold, Task } from '../types.js';
import { loopFailed, watchLoop, type WatchLoop } from '../watch-guard/loops.js';
import { asChecking, readsAsInherited } from './hold-owner.js';

export { asChecking };
import { keptFromAgents } from './agents-kept.js';

/** How often the rows are read when no event asked for it. */
const EVERY_MS = 5 * 60_000;
/** One pass asks a model per task: a freed parent with many subtasks takes a while. */
const HUNG_MS = 2 * 3600_000;
/** After a hold's or a task's place changed: one pass for a burst. */
const SOON_MS = 2_000;
const FIRST_RETRY_MS = 5 * 60_000;
const MAX_RETRY_MS = 6 * 3600_000;

/** When a check that had no answer `misses` times in a row runs again after the last one. */
export function retryAfterMs(misses: number): number {
  return Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.max(0, misses - 1));
}

type Row = Pick<Task, 'id' | 'source' | 'parent_task_id' | 'sync_hold' | 'org_role'>;

/** What a hold needs now: its mark, another check, or nothing. Pure. */
export function holdNeeds(task: Row, parentOf: (id: string) => Row | undefined, now: number): 'mark' | 'check' | null {
  const hold = task.sync_hold;
  if (task.source !== 'local' || !hold) return null;
  if (hold.state === 'checking') return 'check';
  const parent = task.parent_task_id ? parentOf(task.parent_task_id) : undefined;
  // As the gate reads it: a lead's own hold is not its workers'.
  const kept = parent?.source === 'local' && parent.org_role !== 'lead' ? parent.sync_hold : undefined;
  if (readsAsInherited(hold)) return kept && Date.parse(kept.at) <= Date.parse(hold.at) ? 'mark' : null;
  if (hold.from_parent) return kept || (task.parent_task_id && !parent) ? null : 'check';
  // Only a person sends it (moved here from another service, holdForProject): no check decides it.
  if (hold.asked === 'unknown') return null;
  if (hold.state === 'unjudged' && hold.no_answer) {
    const at = Date.parse(hold.at);
    return !Number.isFinite(at) || now - at >= retryAfterMs(hold.no_answer) ? 'check' : null;
  }
  return null;
}

async function pass(now: number): Promise<number> {
  const tm = await import('../task-manager.js');
  const { runSyncGate } = await import('./sync-gate.js');
  const tasks = await tm.taskStoreSnapshot();
  const held = tasks.filter((t) => t.sync_hold);
  if (!held.length) return 0;
  const byId = tasksByIdOf(tasks);
  let checked = 0;
  for (const task of held) {
    if (homeWritesStopped()) break;
    const needs = holdNeeds(task, (id) => byId.get(id), now);
    if (!needs) continue;
    const seen = task.sync_hold!;
    // Only the hold this pass read: a choice made meanwhile stands.
    const same = (t: Readonly<Task>) => t.sync_hold?.at === seen.at && t.sync_hold.state === seen.state;
    if (needs === 'mark') {
      // The mark also makes whether other tasks read it follow its parent (agents-kept.ts): one that would open what
      // its own hold keeps from them is left as it is (a task moved under a parent other tasks read), as one whose
      // parent was freed is.
      if (keptFromAgents(task, byId) && !keptFromAgents({ ...task, sync_hold: { ...seen, from_parent: true } }, byId)) continue;
      await tm.setTaskSyncHold(task.id, (t) => ({ ...t.sync_hold!, from_parent: true }), same);
      continue;
    }
    if (seen.state !== 'checking') {
      const set = await tm.setTaskSyncHold(task.id, (t) => asChecking(t.sync_hold!), same);
      if (!set) continue;
    }
    checked++;
    await runSyncGate(task.id);
  }
  if (checked) log.task.info('private tasks: checked tasks whose hold had lost its reason', { count: checked });
  return checked;
}


let running: Promise<number> | null = null;
let again = false;

/** Bring every hold in line with the rows as they are now; one pass at a time. Never throws. */
export function tendHolds(now = Date.now()): Promise<number> {
  if (running) { again = true; return running; }
  running = (async () => {
    let total = 0;
    try {
      do {
        again = false;
        const n = await pass(now);
        total += n;
        // A subtask freed in this pass may free its own subtasks.
        if (n && await freedMore(now)) again = true;
      } while (again && !homeWritesStopped());
    } catch (err) {
      loopFailed('private-holds', err);
      log.task.warn('private tasks: holds not looked after', { error: err instanceof Error ? err.message : String(err) });
    }
    return total;
  })().finally(() => { running = null; });
  return running;
}

/** Whether a hold taken from a parent is still to be lifted. */
async function freedMore(now: number): Promise<boolean> {
  const tasks = await (await import('../task-manager.js')).taskStoreSnapshot();
  const byId = tasksByIdOf(tasks);
  return tasks.some((t) => t.sync_hold?.from_parent && holdNeeds(t, (id) => byId.get(id), now) === 'check');
}

/** The task fields whose change can leave a subtask's hold without its reason. */
const FREEING = ['source', 'sync_hold', 'project', 'parent_task_id'];

const SUBSCRIBER = 'private-task-holds';
let timer: ReturnType<typeof setInterval> | null = null;
let soon: ReturnType<typeof setTimeout> | null = null;
let beat: WatchLoop | null = null;

/** Look after the holds from now on, and once now (the primary, at boot). */
export async function startHoldTending(): Promise<void> {
  if (!timer) {
    beat = watchLoop('private-holds', EVERY_MS, { hungMs: HUNG_MS });
    timer = setInterval(() => {
      if (homeWritesStopped()) return;
      beat?.tick(() => withBackgroundTurn('private-holds', async () => (homeWritesStopped() ? 0 : tendHolds())));
    }, EVERY_MS);
    timer.unref?.();
    bus.subscribe(SUBSCRIBER, (event) => {
      const { task, fields } = (event.data ?? {}) as { task?: Task; fields?: string[] };
      if (!task || soon || !fields?.some((f) => FREEING.includes(f))) return;
      soon = setTimeout(() => { soon = null; if (homeWritesStopped()) return; void tendHolds(); }, SOON_MS);
      soon.unref?.();
    }, { global: true, interest: [EventNames.TASK_UPDATED] });
  }
  await tendHolds();
}

/** Server stop. */
export function stopHoldTending(): void {
  if (timer) clearInterval(timer);
  if (soon) clearTimeout(soon);
  timer = null;
  soon = null;
  beat?.stop();
  beat = null;
  bus.unsubscribe(SUBSCRIBER);
}
