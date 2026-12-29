/**
 * A card whose listed tasks are all complete, said once to the agent that keeps it (2026-12-29).
 *
 * Until then a sweep read "every task it names is complete" as "the matter is over" and closed the card
 * (thread-ended.ts, six-hourly and at every start). On one card a lead took a finished task off, the
 * other one was finished too, and the card closed with a step left that nobody had yet. Whether a
 * matter is over takes knowing the matter, so only the keeper says it: the list of the threads it
 * holds (threads-held.ts), which it reads anyway, names such a card in one line, and nothing closes it.
 *
 * Once per card: what was said is kept on it (`tasksDoneSaid`, the last completion it was said for), so
 * no later list or conversation says it again; a task completed after that is new, and so is a new keeper. It is kept
 * on the card and never worked out from the time of the last list: a card comes to this state by a task
 * taken off, a snooze that ended or his answer too, long after the completion (review 2026-12-29).
 * Snoozed, answered and waiting cards are not named: they say already where they stand. Pure, but for tasksDoneOf and noteTasksDoneSaid.
 */
import { THREADS_MARKED } from '../../lib/threads-change.js';
import { log } from '../../logging/index.js';
import { snoozedNow } from './thread-view.js';
import { isOpen, type OrgThread } from './threads-model.js';
import type { Task } from '../types.js';

/** The line names at most this many, the longest complete first; the rest come with the next list. */
export const TASKS_DONE_NAMED = 8;
/** The states in which a card still says its matter goes on. */
const GOES_ON = new Set<string>(['new', 'working', 'pending']);

/** A card whose listed tasks are all complete, and when the last of them was. */
export interface TasksDone { id: string; at: string }
/** The cards a message named to `node`. */
export interface TasksDoneSaid { node: string; said: readonly TasksDone[] }

const mayBe = (t: OrgThread, now: number): boolean => isOpen(t) && !t.movedTo && GOES_ON.has(t.state) && !!t.tasks?.length && !snoozedNow(t, now);

/**
 * The cards of `node` whose listed tasks (its own apart: it never completes) are all complete by the
 * store's record, and that it was not told of. A task not in the store is not known to be complete. Pure.
 */
export function tasksDone(node: string, threads: readonly OrgThread[], tasks: ReadonlyMap<string, Pick<Task, 'phase' | 'completed_at' | 'updated_at'>>, now: number): TasksDone[] {
  return threads.filter((t) => mayBe(t, now)).flatMap((t) => {
    const others = t.tasks!.filter((id) => id !== node);
    const ends = others.map((id) => { const x = tasks.get(id); return x?.phase === 'COMPLETE' ? x.completed_at ?? x.updated_at ?? '' : undefined; });
    if (!ends.length || ends.some((at) => at === undefined)) return [];
    const at = (ends as string[]).sort().pop()!;
    return t.tasksDoneSaid !== undefined && t.tasksDoneSaid >= at ? [] : [{ id: t.id, at }];
  }).sort((a, b) => a.at.localeCompare(b.at));
}

/** Those the line names; the rest are named by the next list. Pure. */
export const tasksDoneNamed = (done: readonly TasksDone[]): readonly TasksDone[] => done.slice(0, TASKS_DONE_NAMED);

/** The list's line for the cards of `done`, or ''. Pure. */
export function tasksDoneLine(done: readonly TasksDone[]): string {
  if (!done.length) return '';
  const more = done.length - TASKS_DONE_NAMED;
  return `Every task on ${tasksDoneNamed(done).map((d) => d.id).join(', ')} is complete${more > 0 ? ` (${more} more like it: in your next list)` : ''}. Is the matter over? Only you know, and nothing closes it for you. `
    + 'Over: write him the result and say it done. Not over: its tldr says what is left, and add_tasks the task that does it.';
}

/** tasksDone over a node's own threads, the task store read only when one may be. */
export async function tasksDoneOf(node: string, threads: readonly OrgThread[], now: number): Promise<TasksDone[]> {
  const some = threads.filter((t) => mayBe(t, now));
  if (!some.length) return [];
  const { listTasksByIds } = await import('../task-manager.js');
  return tasksDone(node, some, new Map((await listTasksByIds([...new Set(some.flatMap((t) => t.tasks!))])).map((t) => [t.id, t] as const)), now);
}

/** The message that named the cards of `said` went out: kept on each. A mark of Walnut's own: the card does not change. Never throws. */
export async function noteTasksDoneSaid({ node, said }: TasksDoneSaid): Promise<void> {
  try {
    const { writeThreadsFor } = await import('./threads-store.js');
    const at = new Map(said.map((d) => [d.id, d.at]));
    await writeThreadsFor(node, (cur) => ({
      file: { ...cur, threads: cur.threads.map((t) => (at.has(t.id) ? { ...t, tasksDoneSaid: at.get(t.id)! } : t)) }, out: undefined,
      ...(said.length ? { changed: { kind: THREADS_MARKED, threadId: said[0]!.id } } : {}),
    }), { marksOnly: true, keepsChatOnly: true });
  } catch (err) {
    log.task.warn('org threads: the cards whose tasks are all complete were not marked as said', { taskId: node, threads: said.map((d) => d.id), error: err instanceof Error ? err.message : String(err) });
  }
}
