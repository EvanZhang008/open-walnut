/**
 * A task that left its decision to another task (`same_as`, decision-owner.ts): how it is told that he
 * answered it there, and why its own ask is before him again when that task asks it no more.
 *
 * The pointer names the decision that task asked then. Asked under another id, or in other words with no
 * id, that task may ask something else by now, and no code can tell: the pointer holds no more, this
 * task's own ask is his again, and its next status question says why (ownerEndLine). He may then be
 * asked one thing twice; his answer to another question never counts for this one.
 *
 * That he answered the pointed ask reaches a task that named it whether or not its session runs, as
 * with a card (card-answered.ts).
 */
import type { DecisionPointer } from '../org/card-pointer.js';
import { onceAsked } from '../org/card-pointer.js';
import { foldKept, isTaskPointer, overByALine } from '../decision-owner.js';
import type { SameAskFold } from '../same-ask.js';
import type { Task } from '../types.js';
import { sendPointerNote, sessionToTell } from './card-answered.js';
import { mayBeTold, quoted } from './card-end.js';
import { movePointer } from './report-set.js';

const finished = (t: Task): boolean => t.phase === 'COMPLETE' || t.status === 'done';

/** Why a pointer an older Walnut marked `apart` holds no more, in the task's next status question. */
const APART: Readonly<Record<NonNullable<DecisionPointer['apart']>, string>> = {
  other: 'asks him another decision now',
  unread: 'asks him in other words now, and it could not be read whether that is still yours',
  ended: 'asked him something else since, which ended before it was read whether that was yours',
};

/**
 * Why its own ask is on him, for a task whose pointer to another task holds no more and that was not told (card-end.ts
 * pointerEndLine). `named`: it may be told that task's title (mayBeTold); else its id, with the call that reads it;
 * `kept`: that task keeps its threads from this one (org/thread-kept-from.ts), so the call would read none of its ask:
 * its id alone, and what it asks now is not said either. Pure.
 */
export function ownerEndLine(ref: DecisionPointer, owner: Pick<Task, 'id' | 'title' | 'user_status'> | undefined, named: boolean, kept = false): string {
  const END = 'so your own ask is before him again: keep it only if you still need it.';
  // Whatever it asked him before that: a task that is gone asks nothing now.
  if (!owner) return `You had left this decision to task ${ref.taskId}, which is gone, ${END}`;
  if (kept) return `You had left this decision to task ${owner.id}, which keeps its threads private: whether it still asks him that is not known here, ${END}`;
  const who = named ? `"${quoted(owner.title, 80)}" (${owner.id})` : `task ${owner.id} (task_get ${owner.id} reads it)`;
  // It may well ask him the same in other words: the session reads that, no code does.
  const asks = ref.apart ? APART[ref.apart] : owner.user_status?.state === 'needs' ? 'asks him in other words, or something else, now' : 'asks him nothing now';
  return `You had left this decision to ${who}. That task ${asks}, ${END}`;
}

/** An ask at a task, with the tasks its card lists. */
type AskedThere = Pick<SameAskFold, 'id' | 'ask'> & { tasks?: readonly string[] };

/** What was asked at `owner`, with the tasks its card lists. An Org node asks on its cards alone: with none found, nothing says whose words they are, and none are told. */
async function askedThere(owner: Task | undefined, fold: Pick<SameAskFold, 'id' | 'ask'>): Promise<AskedThere[]> {
  const rows = owner ? await (await import('../org/threads-store.js')).readThreads(owner.id).then((f) => f.threads, () => []) : [];
  const card = rows.find((t) => onceAsked(t, fold.ask));
  return card ? [{ ...fold, tasks: card.tasks }] : owner?.org_role ? [] : [fold];
}

/** Whether `task` may be told what it was folded behind (`fold`): that ask's words, who answered it and what. A fold is made by one team or one matter, so also between tasks that may not be told. */
export async function foldMayBeTold(task: Task, fold: Pick<SameAskFold, 'id' | 'ask'>, all: readonly Task[]): Promise<boolean> {
  const asks = await askedThere(all.find((t) => t.id === fold.id), fold);
  const may = await Promise.all(asks.map((a) => mayBeTold(task, a.id, a.tasks, all)));
  return may.length > 0 && may.every(Boolean);
}

/** He answered there: `task`, which named that task, is told once, its session stopped or not (ask-answer.ts tellFoldAnswered writes the words). */
export async function tellOwnerAnswered(task: Task, ref: DecisionPointer, all: readonly Task[], body: string): Promise<boolean> {
  if (ref.told_at || finished(task) || task.plugin_only) return false;
  const to = await sessionToTell(task, all);
  if (!to) return false;
  const told = { ...ref, told_at: new Date().toISOString(), ...(await overByALine(all.find((t) => t.id === ref.taskId), ref) ? { unanswered: true as const } : {}) };
  if (!(await movePointer(task.id, ref, told))) return false;
  if (await sendPointerNote(task, to.sid, { from: 'Walnut', note: 'your ask was answered in a teammate', body }, { holder: ref.taskId, end: 'answered' })) return true;
  await movePointer(task.id, told, ref);
  return false;
}

/** The clock's pass of the same (needs-recheck.ts), for a send that failed, a session that was not there or a restart. A pointer with no time (an older Walnut set it) was told then, or not: never again. */
export async function runOwnerAnswers(): Promise<string[]> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const { tellFoldAnswered } = await import('./ask-answer.js');
  const told: string[] = [];
  for (const t of await taskStoreSnapshot()) {
    const ref = t.status_report?.decision_owner;
    const fold = foldKept(t.user_status, t.status_report?.ask);
    if (isTaskPointer(ref) && ref.at && !ref.told_at && fold?.answered && await tellFoldAnswered(t, fold)) told.push(t.id);
  }
  return told;
}
