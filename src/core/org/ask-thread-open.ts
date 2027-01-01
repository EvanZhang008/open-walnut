/**
 * A task with Threads off opens a thread itself (experiment ask_threads, ask-threads.ts): only for a
 * decision the user must make, and that decision is the task's own report ask. thread_create's
 * fields go through the report door (sessions/report-set.ts: its user_kind rule, its same-ask check
 * and its refusals), so the ask is the task's own (its item, its re-check, answers_ask, the phone's
 * buttons), and Walnut opens its thread (thread-report-ask.ts placeOnThreads). Any other open is
 * refused in one sentence: such a task keeps no Threads of its own.
 */
import type { Task } from '../types.js';
import { ASK_MORE_MAX } from '../user-status.js';
import { holdsDecisionId } from './ask-id-words.js';
import { askScopeOf, isCardOfAsk } from './ask-threads.js';
import { anotherQuoted, quotesAsk } from './card-answer-thread.js';
import type { ThreadCaller } from './thread-caller.js';
import { repliesOn } from './thread-return.js';
import type { OrgThread } from './threads-model.js';

/** The one sentence a holder only's other opens answer (409). */
export const ASK_THREAD_ONLY = 'Threads are off for this task: it can open a thread only for a decision the user must make (needs you, with user_kind and user_kind_why), which becomes its question to him. Tell him anything else in the chat.';

/** What thread_create carries that the report door reads. */
export interface AskThreadOpenInput {
  title: string; text: string; reply?: string; ask?: string; options?: unknown;
  user_kind?: string; user_kind_why?: string; user_kind_words?: string; user_kind_about?: string;
  same_ask_reason?: string;
}

/** A refusal of the report door, with its own code and status. */
export class AskThreadOpenError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); this.name = 'AskThreadOpenError'; }
}

/** The report change thread_create's fields make: the title (or ask) the question, the summary (or first post) its detail, the options its choices. Pure. */
export function askChangeOf(input: AskThreadOpenInput): Record<string, unknown> {
  const detail = (input.reply?.trim() || input.text.trim());
  const options = Array.isArray(input.options) && input.options.length ? input.options : undefined;
  return {
    state: 'needs',
    ask: (input.ask?.trim() || input.title.trim()),
    ...(detail ? { ask_more: detail.length > ASK_MORE_MAX ? `${detail.slice(0, ASK_MORE_MAX - 1).trimEnd()}\u2026` : detail } : {}),
    ...(options ? { ask_kind: 'single', ask_options: options } : {}),
    ...Object.fromEntries((['user_kind', 'user_kind_why', 'user_kind_words', 'user_kind_about', 'same_ask_reason'] as const)
      .flatMap((k) => (typeof input[k] === 'string' && input[k]!.trim() ? [[k, input[k]]] : []))),
  };
}

/**
 * Store the decision as the task's report ask, by `caller`, and open its thread. Returns the thread
 * holding it (null when the report asks nothing of its own: another task holds that decision).
 */
export async function openAskThreadAsReport(task: Task, input: AskThreadOpenInput, caller: ThreadCaller): Promise<{ thread: OrgThread | null; task: Task }> {
  const { setTaskReport, ReportChangeError } = await import('../sessions/report-set.js');
  const known = caller.by.startsWith('task:') ? caller.by.slice('task:'.length) : null;
  const title = known ? (await (await import('../task-manager.js')).getTask(known).catch(() => null))?.title : undefined;
  const setter = caller.by === 'human' ? null : known ? { taskId: known, ...(title ? { title } : {}), ...(caller.source?.sid ? { sessionId: caller.source.sid } : {}) } : { unknown: true as const };
  let stored: Task;
  try {
    stored = (await setTaskReport(task.id, askChangeOf(input), setter)).task;
  } catch (err) {
    if (err instanceof ReportChangeError) throw new AskThreadOpenError(err.message, err.code, err.status);
    throw err;
  }
  return { thread: await askCardOf(stored), task: stored };
}

/** What of a task its question's card is placed by. */
export type AskingTaskOf = Pick<Task, 'id' | 'org_role' | 'threads_on' | 'status_report' | 'result_report'>;

/** The card of the question `task`'s report asks, placed now when it has none yet; null when the report asks nothing of its own. */
async function askCardOf(task: AskingTaskOf): Promise<OrgThread | null> {
  const [{ askedAtBy, reportAskOf }, store] = await Promise.all([import('./thread-report-ask.js'), import('./threads-store.js')]);
  const report = task.status_report;
  const asked = reportAskOf(report);
  if (!asked) return null;
  const ask = report?.ask_more?.trim() ? { ...asked, more: report.ask_more.trim() } : asked;
  // Asked when the report was written: his answer may be older than this write, never than its question.
  await store.placeTaskAsk(task.id, ask, askScopeOf(task, report), undefined, askedAtBy(report!));
  return (await store.readThreads(task.id)).threads.find((t) => t.reportAsk?.id === ask.id && !t.closed) ?? null;
}

/**
 * His answer `sent` can be here before the card of its question: the card is placed by the status pass after the report. That
 * card, placed now, so the answer is filed on its question; placed after it, the card would wait for an answer he gave. Null when
 * the answer quotes another question or is older than this one, a card of `threads` has held this one or the answer, or another
 * question of the very same words waits on one.
 */
export async function askCardForAnswer(task: AskingTaskOf, threads: readonly OrgThread[], sent: { text: string; at: string; key?: string }): Promise<OrgThread | null> {
  const r = task.status_report, { ask, ask_id: id } = r ?? {};
  if (!r || !ask || !id || !askScopeOf(task, r) || !quotesAsk(ask, sent.text) || sent.at < (await import('./thread-report-ask.js')).askedAtBy(r)) return null;
  if (threads.some((t) => isCardOfAsk(t, id) || repliesOn(t).some((x) => holdsDecisionId(x, id)) || (!!sent.key && t.messages.some((m) => m.key === sent.key)))) return null;
  return anotherQuoted(threads, id, sent.text) ? null : askCardOf(task);
}
