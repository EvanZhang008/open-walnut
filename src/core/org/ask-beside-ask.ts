/**
 * The question a task still asks him when its next report asks another one: it goes on a card of its own that waits on him,
 * under its id, and the report keeps it as one that card took (ask-taken-report.ts), so both show, he answers each apart, and
 * the older one is asked again if its card stops asking without his answer. Nothing guesses that the new question replaces it:
 * only the task's own word ends it (open-ask-kept.ts).
 */
import type { Task } from '../types.js';
import type { StatusReport } from '../user-status.js';
import { ASK_OVER } from '../ask-decision.js';
import { log } from '../../logging/index.js';
import { askScopeOf, isCardOfAsk } from './ask-threads.js';
import { offItsCard, takenAsksOf, takenOff, takenOnCard } from './ask-taken-report.js';
import { snoozeOfItem, writeSnooze } from '../action-needed.js';
import { heldForHim } from '../sessions/hold-items.js';
import { reportQuestionIds } from '../sessions/person-inputs.js';
import { hisSnoozeRuns, type OrgThread, type ThreadPatch } from './threads-model.js';
import { keepsThreads } from './keeps-threads.js';
import { CLOSE_CARD, decisionsAsked, endOnCard, endsAlone } from './ask-alike.js';
import { holdsDecisionId } from './ask-id-words.js';
import { openNotWaiting } from './thread-view.js';
import { markThreadDecision, reportAskOf } from './thread-report-ask.js';
import { placesAskOnThread } from '../sessions/status-threads.js';

/** The card that asks him `prev`'s question from now on, or '' where the task keeps no Threads (he has no page that shows the card) or the write failed: the report alone keeps it then. */
async function ownCardFor(task: Task, prev: StatusReport): Promise<string> {
  const ask = reportAskOf(prev);
  if (!ask || !keepsThreads(task) || !placesAskOnThread(task)) return '';
  const store = await import('./threads-store.js');
  const placed = async () => (await store.readThreads(task.id)).threads.find((t) => isCardOfAsk(t, ask.id) && openNotWaiting(t));
  let card = await placed();
  if (!card) {
    await store.placeTaskAsk(task.id, ask, askScopeOf(task, prev));
    card = await placed();
  }
  if (!card) return '';
  const now = new Date().toISOString(), until = asideUntil(task, card, prev, now);
  // What the question was explained with goes with it.
  const says = (card.reportAsk?.id === ask.id && card.reportAsk.explained?.trim()) || prev.ask_more?.trim(), words: Pick<ThreadPatch, 'reply'> = says ? { reply: says } : {};
  await store.patchThread(task.id, card.id, {
    state: 'needs', ask: prev.ask!, ...words, ...(prev.ask_own ? { user_kind: prev.ask_own.kind, user_kind_why: prev.ask_own.why } : {}),
    ...(prev.ask_options?.length ? { options: prev.ask_options.map((o) => ({ label: o.label, ...(o.detail ? { detail: o.detail } : {}), ...(o.recommended ? { recommended: true } : {}) })) } : {}),
  }, `task:${task.id}`, undefined, { author: true, openOnly: true, decision: () => ask.id });
  await markThreadDecision(task.id, card.id, ask.id, 'certain');
  // Put before him anew, it would end the time he set himself: that stands.
  const id = card.id;
  if (until) await store.writeThreadsFor(task.id, (file) => ({ file: { ...file, threads: file.threads.map((t) => (t.id === id && !t.closed ? { ...t, snoozed: { until, at: new Date().toISOString(), by: 'human' as const } } : t)) }, out: null, changed: { kind: 'updated', threadId: id } }));
  return id;
}

/** `report`, about to be stored in place of `prev` and asking another question, with `prev`'s question kept beside it, on no card yet (cardForBeside). Null, nothing kept: for Main and a lead, who ask him on their Threads and never by a report, and where a refused close holds the question, which asks it itself (sessions/hold-items.ts heldAfterReport). Pure. */
export const keptBeside = (task: Task, report: StatusReport, prev: StatusReport): StatusReport | null => (task.org_role || heldForHim(task.result_report, prev) ? null : takenOff(report, prev, '', report.at));

/** Once that report is stored: the question of `prev` it keeps goes on a card of its own (its id, '' for none, and the report keeps it then). Never before: a report that is not taken puts up no card. Never throws. */
export async function cardForBeside(task: Task, prev: StatusReport): Promise<string> {
  try {
    const once = () => ownCardFor(task, prev);
    // The status of the new report, read in between, may have closed the card: it is put up again, twice at most.
    const card = keepsThreads(task) ? await once().catch(() => '') || await once().catch(() => '') || await once() : '';
    if (card) {
      const { changeReportAsk } = await import('../sessions/report-set.js');
      await changeReportAsk(task.id, (r) => { const next = takenOnCard(r, prev.ask_id!, card); return next === r ? null : next; });
    }
    log.task.info('task ask: another question is asked, the older one waits beside it', { taskId: task.id, threadId: card, decision: prev.ask_id });
    return card;
  } catch (err) {
    log.task.warn('task ask: the older question got no card, its report keeps it', { taskId: task.id, decision: prev.ask_id, error: err instanceof Error ? err.message : String(err) });
    return '';
  }
}

/** How the task ends the question `id` on that card of its own (ask-alike.ts endOnCard). */
export async function endsOn(taskId: string, card: string, id: string): Promise<string> {
  const t = (await (await import('./threads-store.js')).readThreads(taskId)).threads.find((x) => x.id === card);
  const how = t ? endOnCard(t, id) : CLOSE_CARD;
  return how === CLOSE_CARD ? `${how} (one line he reads on its card)` : how;
}

/**
 * He turned the Threads of `task` off while questions Walnut keeps on cards of them wait on him: no page of his shows such a card, so each
 * comes back to the report, which asks it over the chat (user-status-sync.ts noCardItems), a snooze he set on the card with it, and its card
 * closes and says so, or, where it asks another question too, says it of that one alone. Never one the task's own words put up: that is on Threads he turned off, as every card there. Never throws; true when it wrote.
 */
export async function backOverChat(task: Pick<Task, 'id' | 'org_role' | 'threads_on' | 'status_report'>, threads?: readonly OrgThread[]): Promise<boolean> {
  if (keepsThreads(task) || task.org_role) return false;
  const kept = takenAsksOf(task.status_report).filter((e) => e.thread && e.beside && e.ask.ask_id);
  if (!kept.length) return false;
  try {
    const store = await import('./threads-store.js'), list = threads ?? (await store.readThreads(task.id)).threads, at = new Date().toISOString();
    const cards = kept.flatMap((e) => { const t = list.find((x) => x.id === e.thread && decisionsAsked(x).some((as) => holdsDecisionId(as, e.ask.ask_id))); return t ? [{ id: e.ask.ask_id!, card: t }] : []; });
    if (!cards.length) return false;
    const [{ updateTaskRaw }, { changeReportAsk }] = await Promise.all([import('../task-manager.js'), import('../sessions/report-set.js')]);
    const aside = cards.filter((c) => hisSnoozeRuns(c.card, at));
    if (aside.length) await updateTaskRaw(task.id, (cur) => ({ action_snoozes: aside.reduce((all, c) => writeSnooze(all, c.id, c.card.snoozed!.until, Date.parse(at), 'human'), cur.action_snoozes ?? []) }), { source: 'status-report' });
    const changed = await changeReportAsk(task.id, (r) => { const next = cards.reduce((out, c) => offItsCard(out, c.id, c.card.id), r); return next === r ? null : next; });
    if (!changed) return false;
    for (const { id, card } of cards) {
      await store.patchThread(task.id, card.id, endsAlone(card, id) ?? { close: 'dropped', close_why: ASK_OVER.beside }, 'agent', undefined, { openOnly: true });
    }
    log.task.info('task ask: Threads are off, the older questions are asked over the chat', { taskId: task.id, threads: cards.map((c) => c.card.id) });
    return true;
  } catch (err) {
    log.task.warn('task ask: Threads are off, an older question stays on its card', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** Until when he put that question aside: its card, or the question in his list. */
function asideUntil(task: Task, card: OrgThread, prev: StatusReport, now: string): string | undefined {
  if (hisSnoozeRuns(card, now)) return card.snoozed!.until;
  return reportQuestionIds(prev).map((id) => id && snoozeOfItem(task.action_snoozes, id, Date.parse(now))).find((until) => !!until) || undefined;
}
