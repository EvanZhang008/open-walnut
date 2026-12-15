/**
 * A decision whose card leaves needs without his answer is asked again (2026-12-15, review of the
 * change where a needs card of the task's own session takes the task's question: thread-report-ask.ts
 * keepAskOnThread). Once a card takes it, the task's report asks nothing of its own. The card then
 * stops asking while the session is idle (an agent sets it pending or working, closes it, snoozes
 * it; Walnut moves it with its work): the session never sees it go, so its next status answer, the
 * only thing that asked it again, may never come, and the decision is asked by nothing. Of the two
 * evils, asked nowhere and asked twice, asked nowhere is the one a decision of his must never be.
 *
 * The rule: while a decision the task asked has no answer of his, it is asked in exactly one place
 * he sees. Every door that takes the question off the report (askNowOnThread: a card line, a node's
 * thread_create or thread_update, the status answer's own check after it is stored; askOnNeedsThread:
 * a status answer whose ask a card already carries) keeps the ask as it was on that same report
 * (`ask_taken`, thread-report-ask.ts takenOff). At every status derive that reads the task's Threads
 * (keepAskOnThread), a report holding one asks it again, word for word and under its decision id,
 * unless (takenAskHeld):
 *   - the report asks its own ask, or the task ended;
 *   - an open card of the task still carries the decision in needs (needsThreadOf: by its id or the
 *     one task's words rule; a card he snoozed carries it, one an agent snoozed does not), the card a
 *     merge kept included, or the card now points to another task's ask (askOwner);
 *   - the card went with its work to another node and waits on him there for it;
 *   - he closed the card himself or on his word (closedOnHisWord);
 *   - he wrote since the report asked (his own message on a card of the task, or his input to its
 *     session: the fact by which the task's status reads the ask as answered, user-status.ts askStands).
 * Exactly the same carry rule decides the take, so a decision asked again is never taken back by the
 * card that let it go (no write loop), and a second derive writes nothing. The place goes back on his
 * request card by the usual place rule at the derive after.
 *
 * Changes that write a newer report carry no `ask_taken`: the session said itself what it asks.
 * Guard: tests/core/org/ask-taken-exits-guard.test.ts (every way a card leaves needs, from the source);
 * e2e: tests/e2e/task-ask-card-leaves-needs.test.ts.
 */
import type { Task } from '../types.js';
import type { StatusReport } from '../user-status.js';
import type { OrgThread } from './threads-model.js';
import type { DecisionWords } from '../ask-decision.js';
import { log } from '../../logging/index.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { rethrowFrozenWrite } from './frozen-read.js';
import { askTakenOf, asksOwn, closedOnHisWord, needsThreadOf, withTakenAskBack, type AskTaken } from './thread-report-ask.js';

/** Why the ask a card took is not asked again now (takenAskHeld). */
export type TakenHeld = 'none' | 'ended' | 'asks' | 'carried' | 'moved' | 'his_close' | 'his_word';

type TakenTask = Pick<Task, 'id' | 'phase' | 'status'> & Partial<Pick<Task, 'status_report'>>;

/** The taken ask as the threads compare it: its decision id, its words, its choices. */
export function takenWords(t: AskTaken): DecisionWords {
  const a = t.ask;
  return { id: a.ask_id, ask: a.ask, ...(a.ask_options?.length ? { options: a.ask_options.map((o) => o.label) } : {}) };
}

/** The card points the decision at another task's ask, which asks it (thread-task-ask.ts). */
const pointsAway = (t: OrgThread | undefined): boolean => !!t && !t.closed && !t.movedTo && !!t.askOwner;

/**
 * Whether the ask a card took off the task's report stays off now, and why; null: it is asked again.
 * `moved` names a card that went to another node: the caller looks there (movedCarries). His input
 * to the task's session is the caller's to read (heSpokeSince). Pure.
 */
export function takenAskHeld(task: TakenTask, threads: readonly OrgThread[]): TakenHeld | null {
  const r = task.status_report;
  const taken = askTakenOf(r);
  if (!r || !taken) return 'none';
  if (task.phase === 'COMPLETE' || task.status === 'done') return 'ended';
  if (asksOwn(r)) return 'asks';
  const card = threads.find((t) => t.id === taken.thread);
  if (needsThreadOf(threads, takenWords(taken)) || pointsAway(card)) return 'carried';
  if (card && closedOnHisWord(card) && !card.movedTo) return 'his_close';
  const since = Date.parse(r.at);
  if (threads.some((t) => t.messages.some((m) => hisOwnMessage(m) && Date.parse(m.at) >= since))) return 'his_word';
  return card?.movedTo ? 'moved' : null;
}

/** The card that went to another node with its work waits on him there for the decision. */
async function movedCarries(card: OrgThread, taken: AskTaken): Promise<boolean> {
  const to = card.movedTo;
  if (!to?.task) return false;
  const { readThreads } = await import('./threads-store.js');
  const there = (await readThreads(to.task)).threads.filter((t) => t.id === (to.merged ?? card.id) && !t.movedTo);
  return !!needsThreadOf(there, takenWords(taken)) || there.some(pointsAway);
}

/** He wrote to the task's session at or after `at` (user-status.ts askStands reads the same fact). */
async function heSpokeSince(taskId: string, at: string): Promise<boolean> {
  const { getSessionsForTask } = await import('../session-tracker.js');
  const since = Date.parse(at);
  return (await getSessionsForTask(taskId)).some((s) => !!s.humanInputAt && Date.parse(s.humanInputAt) >= since);
}

/**
 * The ask a card took off the task's report asked again when nothing holds it off (takenAskHeld),
 * in one write that checks the report is still the one the card took it from. Never throws; true
 * when the report changed.
 */
export async function askAgainIfCardLeft(task: TakenTask, threads?: readonly OrgThread[]): Promise<boolean> {
  const was = task.status_report;
  const taken = askTakenOf(was);
  if (!was || !taken) return false;
  try {
    const list = threads ?? (await (await import('./threads-store.js')).readThreads(task.id)).threads;
    let held = takenAskHeld(task, list);
    if (held === 'moved') held = (await movedCarries(list.find((t) => t.id === taken.thread)!, taken)) ? 'carried' : null;
    if (held === null && await heSpokeSince(task.id, was.at)) held = 'his_word';
    if (held !== null) return false;
    const { updateTaskRaw } = await import('../task-manager.js');
    const { changed } = await updateTaskRaw(task.id, (cur) => {
      const now = cur.status_report as StatusReport | undefined;
      // Another report, or this one asking or changed meanwhile: that one stands as it is.
      if (cur.phase === 'COMPLETE' || cur.status === 'done' || !now || now.at !== was.at || asksOwn(now) || askTakenOf(now)?.at !== taken.at) return null;
      return { status_report: withTakenAskBack(now) };
    }, { emitEvent: true, source: 'status-report' });
    if (changed) log.task.info('task ask: the card that took its question stopped asking without his answer, asked again on the task', { taskId: task.id, threadId: taken.thread, askId: taken.ask.ask_id });
    return changed;
  } catch (err) {
    rethrowFrozenWrite(err);
    return false;
  }
}
