/**
 * A thread, or a request of it, whose agent last said it works on it (`wip`) and on which nobody works any more
 * (2026-12-25, the user reads WIP as "wait for it"): he would wait for nothing. Once its session is between
 * turns the threads' reminder names it, one line with why (thread-recheck.ts NOTE_REASONS `wip`), and the session
 * goes on, says the result, or snoozes it to a time.
 *
 * Once until he writes on it again, whatever the session writes or makes its state meanwhile (thread-reminded.ts toRemind and
 * remindedAlready, shared with the overdue reminder: what one of them named, both did). A thread with a message of his the
 * agent wrote nothing after is the overdue reminder's.
 */
import { userStateOf } from './org-tree.js';
import { threadTaskIds, type WorkingTasks } from './thread-at-work.js';
import { hasWords, remindedAlready, toRemind } from './thread-reminded.js';
import type { HandedWorkOf } from './handed-work-read.js';
import { status5Of, type Status5Thread } from './thread-status5.js';
import type { ThreadWipTold } from './thread-types.js';
import type { OrgThread } from './threads-model.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { Task } from '../types.js';

type WorkTask = Pick<Task, 'id' | 'parent_task_id' | 'phase' | 'user_status'>;
type WatchedTask = WorkTask & Pick<Task, 'recheck_watch' | 'phase_changed_at' | 'status_report'>;

/**
 * Something of the task runs or wakes it by itself: its status is Working, or beside another status (it asks him) one of
 * its lines (task-lines.ts) is a turn or its own work (a background command, a subagent, a build it watches), or it has
 * an armed trigger that will wake it (`woken`). Pure.
 */
const goesOn = (t: WorkTask, woken: ReadonlySet<string>): boolean => {
  const state = userStateOf(t);
  return state !== 'done' && (state === 'working' || !!t.user_status?.lines?.some((l) => l.state === 'working') || woken.has(t.id));
};

/** The tasks at work now, and every task above one: a lead whose worker works has its threads worked on. `woken`: the tasks a trigger will wake. Pure. */
export function atWorkOrAbove(tasks: readonly WorkTask[], woken: ReadonlySet<string>): WorkingTasks {
  const byId = tasksByIdOf(tasks);
  const out = new Set<string>();
  for (const t of tasks) {
    if (!goesOn(t, woken)) continue;
    for (let id: string | undefined = t.id; id && !out.has(id); id = byId.get(id)?.parent_task_id) out.add(id);
  }
  return out;
}

/** atWorkOrAbove now, by the one rule for a trigger that will wake its task (user-status-sync.ts wakingTriggers). */
export async function tasksAtWork(tasks: readonly WatchedTask[]): Promise<WorkingTasks> {
  const { tasksTriggersWake } = await import('../user-status-sync.js');
  return atWorkOrAbove(tasks, await tasksTriggersWake(tasks));
}

/** What stands: his newest message there (none: its first post), and the numbers of his requests the agent holds with "on it". */
export interface WipLeft { on: string; requests: number[]; since: string; /** What the mark holds (thread-reminded.ts toRemind). */ named?: string[] }

const standing = (t: Pick<OrgThread, 'messages'>): string => t.messages.at(-1)?.id ?? 'opener';

/** What the session of `node` is told about `t` now, or null. `working`: atWorkOrAbove; unknown, nobody is told. `handed`: what each task a message of his went to does now. Pure. */
export function wipLeftDue(t: OrgThread & { owner?: { task_id: string } }, node: string, working: WorkingTasks | undefined, nowMs: number, retryMs: number, handed?: HandedWorkOf): WipLeft | null {
  if (!working || working.has(node) || threadTaskIds(t).some((id) => working.has(id))) return null;
  if (t.closed || t.owner || t.askOwner || t.state === 'new' || t.state === 'needs') return null;
  const s = status5Of(t as unknown as Status5Thread, nowMs);
  const { waiting, fresh, elsewhere, named } = toRemind(t, handed), held = waiting.filter((m) => hasWords(t, m) && s.boxes[m.id] === undefined);
  const own = t.state !== 'answered' && s.thread === 'wip' && !elsewhere && waiting.every((m) => hasWords(t, m));
  // One of his with no word under it is the other reminder's, which names the rest with it: one note, not two.
  if (waiting.some((m) => !hasWords(t, m)) || (!own && !held.length)) return null;
  if (t.wipTold?.pending ? nowMs - Date.parse(t.wipTold.at) < retryMs : waiting.length ? !fresh.length : remindedAlready(t)) return null;
  return { on: standing(t), requests: held.flatMap((m) => (m as { req?: number }).req ?? []), since: t.updatedAt, named };
}

export const wipToldMark = (f: WipLeft, at: string, pending: boolean): ThreadWipTold => ({ on: f.on, at, ...(f.named ? { named: f.named } : {}), ...(pending ? { pending: true } : {}) });

export const WIP_HEAD = 'The threads marked wip below are worked on by nobody now. He reads wip as "wait for it", so he would wait for nothing. '
  + 'For each: go on with it now, or write where it stands with thread_update, "state":"done" with the result as "reply", or "state":"snoozed" with "snooze":"<when you look again>".';
/** What stands for WIP_HEAD once the conversation holds it (hints/standing-lines.ts). */
export const WIP_HEAD_SHORT = 'The threads marked wip below are worked on by nobody now: go on with each, or write it done with the result, or snoozed with a time, so he does not wait for nothing.';

/** One thread's line. Pure. */
export function wipLeftLine(t: Pick<OrgThread, 'id' | 'title'>, f: WipLeft, ago: string): string {
  return `- ${t.id} ${JSON.stringify(t.title)}${f.requests.length ? ` (${f.requests.map((n) => `#${n}`).join(', ')})` : ''}: wip, last written ${ago}.`;
}
