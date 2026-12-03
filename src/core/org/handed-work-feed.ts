/**
 * The server's reader of the handed work (review round 2, F1): every reader of the reply clock that
 * holds no list of tasks (the view's overdueShown, the status question's overdue marks and its need
 * ranks, thread-view.ts threadOverdue) asks the same fact the reminder and the card use,
 * handedWorkOf over the tasks as they stand. The list is the task store's own snapshot, read again
 * after a task changes (a task event, or a store write a reader finds unread; one read at a time, a
 * change during it reads once more), never on the caller's path: a reader gets the last list read,
 * and the lookup is built from it once per list.
 * Started by every server at boot (web/server.ts), an ephemeral one too; stopped, nothing is read.
 */
import { log } from '../../logging/index.js';
import { handedWorkOf, setHandedWorkRead, type HandedWorkOf, type StampedTask } from './thread-at-work.js';

const SUBSCRIBER = 'org-handed-work';
const TASK_EVENTS = ['task:created', 'task:updated', 'task:completed', 'task:deleted', 'task:phase-changed'];

export function startHandedWorkFeed(): { stop: () => void } {
  let stopped = false;
  let tasks: readonly StampedTask[] | null = null;
  let built: { from: readonly StampedTask[]; work: HandedWorkOf } | null = null;
  let reading = false;
  let again = false;
  // The store's write count when the list was read: a write no event told of reads it again on the next read.
  let generation: (() => number) | null = null;
  let readAt = -1;
  const read = (): void => {
    if (stopped) return;
    if (reading) { again = true; return; }
    reading = true;
    void import('../task-manager.js').then((m) => { generation = m.taskStoreGeneration; const gen = m.taskStoreGeneration(); return m.taskStoreSnapshot().then((list) => ({ list, gen })); })
      .then(({ list, gen }) => { if (!stopped) { tasks = list; readAt = gen; } })
      .catch((err) => log.task.warn('org threads: handed work not read', { error: err instanceof Error ? err.message : String(err) }))
      .finally(() => { reading = false; if (again) { again = false; read(); } });
  };
  setHandedWorkRead(() => {
    if (generation && generation() !== readAt) read();
    if (!tasks) return undefined;
    if (built?.from !== tasks) built = { from: tasks, work: handedWorkOf(tasks) };
    return built.work;
  });
  void import('../event-bus.js').then(({ bus }) => {
    if (stopped) return;
    bus.subscribe(SUBSCRIBER, (event) => { if (TASK_EVENTS.includes(event.name)) read(); }, { global: true, interest: TASK_EVENTS });
  });
  read();
  return {
    stop: () => {
      stopped = true;
      setHandedWorkRead(() => undefined);
      void import('../event-bus.js').then(({ bus }) => bus.unsubscribe(SUBSCRIBER));
    },
  };
}
