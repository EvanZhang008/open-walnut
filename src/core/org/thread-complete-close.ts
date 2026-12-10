/**
 * A completed task's answered threads close by themselves, into his Done (experiment
 * threads_complete_task_closes; 2026-12-10, the user, paraphrased: a card whose matter clearly
 * changed status and is no longer valid may be closed directly; and his older rule: an answer he
 * has not acknowledged must not vanish). A task that completed has its session stopped, so nobody
 * is left to close its finished cards (thread-node-close.ts): they stood in For your information
 * waiting for his Acknowledge, many for days.
 *
 * Walnut closes thread `t` of task `task` when ALL hold:
 *   1. `task` is a task, never an org node (any `org_role`: Main, a VP, a router; thread-ended.ts
 *      hasOrgRole), whose phase is COMPLETE and has been for COMPLETE_CLOSE_AFTER_MS (`completed_at`;
 *      a task with no completion time does not count);
 *   2. `t` is open, answered, and nothing on it is newer than COMPLETE_CLOSE_QUIET_MS (his message,
 *      the node's answer, a summary write, any change);
 *   3. nothing waits on him or on the node: the checks a node's finished close makes
 *      (thread-node-close.ts finishedCloseRefusal: no decision asked, no options, no ask owner, no
 *      question of his on holding words or without its answer), and the one check every close Walnut
 *      makes by itself (thread-settle.ts waitsOnHim: watched or snoozed, Acknowledged, a held item,
 *      a reply of his on its way, a task it lists still open); no reply of his on its way
 *      (holdsHisWords). The two stays that only say what he read is not plainly its answer
 *      (UNSEEN_STAYS: an answer filed under several threads, a proof only its summary names) do not
 *      keep it: this close never rests on him having seen the answer (measured 2026-12-10 on a copy
 *      of real data: 36 of the 60 cards this rule left open on long-completed tasks stayed for those two);
 *   4. it was not closed this way for this same completion before (he reopened it, or wrote on it:
 *      `completeClosed` names the completion it was closed for; a later completion may close it).
 * The close is the existing one: `how: acked` (a value an older phone decodes), by Walnut (`agent`),
 * `settled: 'complete'` so his words on it open it again as any close Walnut made by itself
 * (thread-settle.ts settledByWalnut), and `why`, one sentence from a constant (no date: the closed row
 * shows when it closed), so his card follows the rule every close follows: Done for a day
 * (thread-groups.ts closedAsFinished), then the folded Archived group (archivedNow), kept while unread
 * (threads-model.ts closedKept), never deleted while it holds something he has not read. It marks
 * nothing as read, known or reacted and asks no model. Pure; the pass is thread-complete-close-run.ts.
 */
import { finishedCloseRefusal } from './thread-node-close.js';
import { hasOrgRole } from './thread-ended.js';
import { sharedAnswers } from './thread-view.js';
import { UNSEEN_STAYS, waitsOnHim, type SettleOpts, type SettleStay } from './thread-settle.js';
import { summaryAt } from './thread-reply-standing.js';
import { holdsHisWords, type OrgThread, type ThreadsFile } from './threads-model.js';
import type { Task } from '../types.js';

/** What a thread records of such a close (OrgThread). It outlives a reopen: the close is never made again for the same completion. */
export interface CompleteCloseFields {
  /** The `completed_at` of its task when Walnut closed it by this rule. */
  completeClosed?: string;
}

/** A task counts once it has been complete this long. */
export const COMPLETE_CLOSE_AFTER_MS = 24 * 3600_000;
/** A thread counts once nothing was written on it for this long. */
export const COMPLETE_CLOSE_QUIET_MS = 24 * 3600_000;
/** At most this many closes in one pass; the rest close on the next. */
export const COMPLETE_CLOSES_MAX = 50;

/** The sentence his closed card shows after "Closed by Walnut: " (`closed.why`); the row shows when it closed. */
export const COMPLETE_CLOSE_WHY = 'Its task was completed.';

/** Why a task's threads stay open by this rule. */
export const COMPLETE_TASK_STAYS = ['node', 'not_complete', 'no_completion', 'too_recent'] as const;
export type CompleteTaskStay = typeof COMPLETE_TASK_STAYS[number];
/** Why one thread stays open, one per condition. */
export const COMPLETE_CLOSE_STAYS = [...COMPLETE_TASK_STAYS, 'closed', 'not_answered', 'recent', 'reopened', 'his_words', 'decision', 'owed', 'waits'] as const;
export type CompleteCloseStay = typeof COMPLETE_CLOSE_STAYS[number];

export type CompleteCloseVerdict = { closes: true } | { closes: false; why: CompleteCloseStay; waits?: SettleStay };

/** The task fields the rule reads. */
export type CompleteTask = Pick<Task, 'id' | 'phase'> & Partial<Pick<Task, 'completed_at' | 'org_role'>>;

/** Why no thread of `task` closes by this rule now, or null when its threads may. Pure. */
export function completeTaskStay(task: CompleteTask, now: number): CompleteTaskStay | null {
  if (hasOrgRole(task)) return 'node';
  if (task.phase !== 'COMPLETE') return 'not_complete';
  const at = Date.parse(task.completed_at ?? '');
  if (!Number.isFinite(at)) return 'no_completion';
  return now - at >= COMPLETE_CLOSE_AFTER_MS ? null : 'too_recent';
}

/** The newest write on `t`: his messages, the node's answers, its summary, any change. Pure. */
function newestOn(t: OrgThread): string {
  let at = t.updatedAt;
  for (const m of t.messages) {
    if (m.at > at) at = m.at;
    if (m.answer && m.answer.at > at) at = m.answer.at;
  }
  const s = summaryAt(t);
  return s && s > at ? s : at;
}

/** What a verdict reads. `shared`: the file's shared answers (thread-view.ts sharedAnswers), computed once per file by completeCloseFile. */
export type CompleteCloseOpts = Pick<SettleOpts, 'now' | 'tasks' | 'extras'> & { shared?: ReadonlySet<string> };

/** Whether `t` of `file` closes by this rule now, and if not the first condition that keeps it. Pure. */
export function completeCloseVerdict(t: OrgThread, file: ThreadsFile, task: CompleteTask, opts: CompleteCloseOpts): CompleteCloseVerdict {
  const stay = (why: CompleteCloseStay, waits?: SettleStay): CompleteCloseVerdict => ({ closes: false, why, ...(waits ? { waits } : {}) });
  const off = completeTaskStay(task, opts.now);
  if (off) return stay(off);
  if (t.closed || t.movedTo || t.mergedInto) return stay('closed');
  if (t.state !== 'answered') return stay('not_answered');
  const newest = Date.parse(newestOn(t));
  if (!Number.isFinite(newest) || opts.now - newest < COMPLETE_CLOSE_QUIET_MS) return stay('recent');
  if (t.completeClosed && t.completeClosed === task.completed_at) return stay('reopened');
  if (holdsHisWords(t)) return stay('his_words');
  const refused = finishedCloseRefusal(file, t, `task:${file.taskId}`, opts.shared);
  if (refused) return stay(refused.code === 'no_answer' ? 'owed' : 'decision');
  const waits = waitsOnHim(t, file, opts);
  // This close rests on nothing he saw: the card goes to Done unread and is kept until he read it.
  return waits && !UNSEEN_STAYS.has(waits) ? stay('waits', waits) : { closes: true };
}

/** `t` closed by this rule at `at`: nothing of his marked, its options and snooze gone as every close does. Pure. */
export function completeClosedThread(t: OrgThread, completedAt: string, at: string): OrgThread {
  const { snoozed: _s, options: _o, ...rest } = t;
  return { ...rest, completeClosed: completedAt, closed: { how: 'acked', at, by: 'agent', settled: 'complete', why: COMPLETE_CLOSE_WHY } };
}

/** Every thread of `file` (task `task`'s) that closes now, at most `max`, closed; their ids. Pure. */
export function completeCloseFile(file: ThreadsFile, task: CompleteTask, opts: Pick<SettleOpts, 'now' | 'tasks' | 'extras'> & { max?: number }): { file: ThreadsFile; closed: string[] } {
  const closed: string[] = [];
  const max = opts.max ?? COMPLETE_CLOSES_MAX;
  if (max <= 0 || completeTaskStay(task, opts.now) || file.taskId !== task.id) return { file, closed };
  const at = new Date(opts.now).toISOString();
  // Once per file, not once per thread: every verdict of this file reads the same shared answers.
  const each = { ...opts, shared: sharedAnswers(file.threads) };
  const threads = file.threads.map((t) => {
    if (closed.length >= max || !completeCloseVerdict(t, file, task, each).closes) return t;
    closed.push(t.id);
    return completeClosedThread(t, task.completed_at!, at);
  });
  return closed.length ? { file: { ...file, threads }, closed } : { file, closed };
}
