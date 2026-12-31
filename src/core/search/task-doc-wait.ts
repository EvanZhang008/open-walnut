/**
 * Whether a change of a task goes into the search index at once, or may wait out the document's
 * cooldown (wiring.ts TASK_REINDEX_MIN_INTERVAL_MS).
 *
 * What a person looks a task up by goes at once: its title, description, project and tags. The rest of
 * the document is the summary and the note, which Walnut rewrites at the end of every turn. Most task
 * events change neither (a status, a pin, a session's time), and before the cooldown each of them
 * carried a waiting note into the index within two seconds. A change someone makes to the note by hand
 * asks for the index itself (task-requeue.ts).
 */
import { createHash } from 'node:crypto';
import { joinParts } from './serializers.js';
import type { Task } from '../types.js';
import type { SearchIndex } from '../../lib/hybrid-search/index.js';

/** The parts of a stored document this reads (the index's own row). */
export interface IndexedTaskDoc { title: string; summary: string; meta: string }

/** Tasks remembered: past this they are compared with their documents again. */
const HEADS_MAX = 20_000;

const project = (task: Task): string => `Project: ${task.project || 'Inbox'}`;
const tags = (task: Task): string => (task.tags?.length ? `Tags: ${task.tags.join(', ')}` : '');

function headOf(task: Task): string {
  return createHash('sha1').update(JSON.stringify([task.title ?? '', task.description ?? '', project(task), tags(task), task.plugin_only ?? ''])).digest('base64');
}

/**
 * Whether the document holds the task's title, description, project and tags (serializers.ts taskToDoc).
 * The description is compared with the summary after it: a shorter one is part of the longer one it was,
 * so a new summary counts too, once a task a start.
 */
function holdsHead(doc: IndexedTaskDoc, task: Task): boolean {
  const lines = doc.meta.split('\n');
  const tagLine = tags(task);
  return doc.title === (task.title ?? '')
    && doc.summary === joinParts([task.description, task.summary])
    && lines.includes(project(task))
    && (tagLine ? lines.includes(tagLine) : !lines.some((l) => l.startsWith('Tags: ')));
}

/**
 * True when the task's title, description, project or tags are not the ones last seen for it. A task
 * not seen since the start is compared with its document, so a restart does not send every task again.
 */
export function createTaskHeadWatch(indexed: (id: string) => IndexedTaskDoc | null): (task: Task) => boolean {
  const seen = new Map<string, string>();
  return (task) => {
    const head = headOf(task);
    const was = seen.get(task.id);
    if (was === head) return false;
    if (seen.size >= HEADS_MAX) seen.clear();
    seen.set(task.id, head);
    if (was !== undefined) return true;
    try {
      const doc = indexed(task.id);
      return !doc || !holdsHead(doc, task);
    } catch { return true; } // Unread: not known to be there.
  };
}

/** When the newest task document's task last changed (0: there is none). */
export function newestTaskDoc(db: SearchIndex['db']): number {
  return (db.prepare(`SELECT max(updated_at) AS at FROM doc WHERE kind = 'task'`).get() as { at: number | null }).at ?? 0;
}

/** Point reads in a row before the loop gives way. */
const READ_YIELD_EVERY = 100;

/**
 * The tasks whose last change is not in their documents: what waited for its cooldown when the last
 * server stopped (a stop does not write it, or a server that restarts all day would have no cooldown).
 *
 * `newest`: the newest task document when this server started, before it wrote one (newestTaskDoc). The
 * change came at most a cooldown before the stop, and that document is no newer than the stop, so only
 * the tasks changed since it less twice the cooldown are read, however long no server ran.
 *
 * `now`: its title, description, project or tags changed too (in the last seconds before the stop).
 */
export async function tasksLeftWaiting(db: SearchIndex['db'], tasks: readonly Task[], newest: number, intervalMs: number): Promise<Array<{ id: string; now: boolean }>> {
  const floor = Math.min(newest, Date.now()) - 2 * intervalMs;
  const read = db.prepare(`SELECT updated_at AS at, title, summary, meta FROM doc WHERE kind = 'task' AND ref = ?`);
  const left: Array<{ id: string; now: boolean }> = [];
  let reads = 0;
  for (const task of tasks) {
    const changed = Date.parse(task.updated_at ?? '');
    if (!(changed >= floor)) continue;
    if (++reads % READ_YIELD_EVERY === 0) await new Promise<void>((resolve) => { setImmediate(resolve); });
    const doc = read.get(task.id) as ({ at: number } & IndexedTaskDoc) | undefined;
    if (!doc) left.push({ id: task.id, now: true });
    // The summary may be the turn's own, which waits: only a description it no longer starts with is new.
    else if (doc.at < changed) left.push({ id: task.id, now: !holdsHead({ ...doc, summary: doc.summary.startsWith(task.description ?? '') ? joinParts([task.description, task.summary]) : '' }, task) });
  }
  return left;
}
