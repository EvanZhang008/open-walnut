/**
 * An answer given in the user's place can be taken back. The answer may rest on something the user has
 * since changed, and withdrawing it in words alone would leave the stored answer in place: the ask
 * would never come back to the user's Needs you.
 *
 * `task_ask_answer_withdraw` (POST /api/v1/tasks/:id/ask-answer/withdraw, and the Withdraw button
 * where the answer shows) removes one answer from Task.asks_answered / ask_answered, so answeredAbove
 * (same-ask.ts) no longer reads the ask answered: while the task's report still asks it, it is back on
 * the user's Needs you at the next status pass. A teammate whose same ask was folded under it and
 * read answered there loses that answer too (foldSameAsk reads Task.asks_withdrawn). Who may: the
 * person, the task that gave the answer, or any task that may answer it (ask-answer.ts standsAbove).
 * A session says why.
 *
 * Each such task is told once, never woken for it while its ask simply returns to the user: a running
 * turn hears it now (it may be acting on the answer); otherwise it rides the task's next message
 * (pendingWithdrawnNote, read by session-message-queue.ts sendMessageToSession from the stored
 * record, so a restart or a late resume keeps it). When the report no longer asks (it took the answer
 * and moved on), a live idle session hears it now, since it may have acted on the answer. A COMPLETE
 * task is never told (a message would reopen it). The record stays (Task.asks_withdrawn).
 */
import { log } from '../../logging/index.js';
import { ambiguousIdMessage, matchIdRef, missingIdMessage } from '../../lib/id-ref.js';
import type { SessionRecord, Task } from '../types.js';
import { isLiveSessionStatus, pickDeliverySession } from '../routines/session-target.js';
import { ASKS_WITHDRAWN_MAX, answerFor, answerHolds, answersOf, sameAnswered, type AskAnswer, type AskAnswerWithdrawal, askedInWords } from '../same-ask.js';
import { takesMessages } from './switch-flight.js';
import { answerContextOf } from '../ask-decision.js';
import { takenAgain } from '../org/ask-taken-report.js';
import { foldKept } from '../decision-owner.js';
import { liveDelivery, liveSendGuard, notDeliveredLive, standsAbove, unansweredHold } from './ask-answer.js';

export class AskWithdrawError extends Error {
  constructor(readonly code: 'not_above' | 'no_answer' | 'reason' | 'not_found', message: string, readonly status = 409) {
    super(message);
    this.name = 'AskWithdrawError';
  }
}

export interface AskWithdrawResult {
  task: Task;
  withdrawn: AskAnswerWithdrawal;
  /** The task's report still asks it, so it is back on the user's Needs you. */
  needsAgain: boolean;
  /** Teammates whose same ask read answered there, told too. */
  teammates: Array<{ id: string; title: string; told: AskAnswerWithdrawal['told'] }>;
}

/** The answer a withdrawal takes back: the one named by its ask, else the one the status shows, else the newest. Pure. */
export function answerToWithdraw(t: Pick<Task, 'user_status' | 'status_report' | 'ask_answered' | 'asks_answered'> & Partial<Pick<Task, 'due_date'>>, ask?: string): AskAnswer | null {
  const answers = answersOf(t);
  if (!answers.length) return null;
  if (ask?.trim()) return answerFor(answers, ask) ?? answers.find((a) => askedInWords(a.ask, ask)) ?? null;
  const shown = t.user_status?.answeredFor;
  if (shown) {
    const hit = answers.find((a) => a.at === shown.at && a.ask === shown.ask);
    if (hit) return hit;
  }
  return answerFor(answers, t.status_report?.ask, Date.now(), answerContextOf(t.status_report, t.due_date)) ?? answers[0];
}

/** Whether the task's own report still asks what `answer` answered (the hold's clock aside), as the status reads it. Pure. */
export function reportStillAsks(t: Pick<Task, 'phase' | 'status_report'> & Partial<Pick<Task, 'due_date'>>, answer: Pick<AskAnswer, 'key' | 'ask' | 'at' | 'askId' | 'decisionKey'>): boolean {
  if (t.phase === 'COMPLETE') return false;
  const r = t.status_report;
  return r?.state === 'needs' && !!r.ask && answerHolds(answer as AskAnswer, r.ask, Date.parse(answer.at), answerContextOf(r, t.due_date));
}

/**
 * The Walnut note a task hears once. `told`: it may be told the words of the task that held the ask (`via`,
 * owner-answered.ts foldMayBeTold); else its id alone, with the call that reads them, and none once that task is `gone`. Pure.
 */
export function withdrawnNoteBody(w: AskAnswerWithdrawal, o: { told: boolean; gone?: boolean }): string {
  const one = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);
  const where = w.via
    ? `to the ask of the user that "${one(w.via.title, 80)}" (${w.via.id}) asked, the same as yours, which you were told was answered there`
    : 'to your ask of the user';
  return [
    ...(w.via && !o.told ? [
      `The answer given in the user's place to the ask of the task ${w.via.id}${o.gone ? ', which is gone' : ''}, the same as yours, which you were told was answered there, was taken back${o.gone ? '' : ` (task_get {"id":"${w.via.id}","fields":["asks_withdrawn"]} reads it and why)`}.`,
    ] : [
      `${one(w.byTitle, 80)} took back the answer ${one(w.answeredByTitle, 80)} gave in the user's place (${w.answeredAt.slice(0, 16).replace('T', ' ')} UTC) `
        + `${where}: "${one(w.ask, 200)}". The answer was: "${one(w.text, 300)}".`,
      ...(w.reason ? [`Why: ${one(w.reason, 300)}`] : []),
    ]),
    'Do not act on that answer any more.',
    w.needsAgain
      ? 'The ask is back on the user\'s Needs you: wait for his own answer. If what you ask has changed, ask it again in your status in its new words.'
      : 'If that decision is still open, ask the user it again in your status. If you already acted on the answer, say what you did in that status, so he can decide.',
  ].join('\n');
}

/** The note for `task`, judged as it is written: one that rides a later message may be hours old. */
const noteOf = async (task: Task, w: AskAnswerWithdrawal): Promise<string> => {
  const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
  let o: { told: boolean; gone?: boolean } = { told: true };
  if (w.via) {
    const { id } = w.via;
    const all = await (await import('../task-manager.js')).taskStoreSnapshot();
    o = { told: await (await import('./owner-answered.js')).foldMayBeTold(task, { id, ask: w.ask }, all), gone: !all.some((t) => t.id === id) };
  }
  return buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'answer-withdrawn', note: 'an answer given in the user\'s place was taken back' }, body: withdrawnNoteBody(w, o) });
};

const sameEntry = (a: AskAnswerWithdrawal, b: AskAnswerWithdrawal) => a.at === b.at && a.key === b.key && a.via?.id === b.via?.id;

/** Keep `w` on the task (oldest first), or change its `told` once it was told. */
async function storeEntry(taskId: string, w: AskAnswerWithdrawal, extra?: (cur: Readonly<Task>) => Partial<Task> | null): Promise<Task | undefined> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const out = await updateTaskRaw(taskId, (cur) => {
    const more = extra ? extra(cur) : {};
    if (more === null) return null;
    const list = (cur.asks_withdrawn ?? []).filter((x) => !sameEntry(x, w));
    return { ...more, asks_withdrawn: [...list, w].slice(-ASKS_WITHDRAWN_MAX) } as Partial<Task>;
  }, { emitEvent: true, source: 'ask-withdraw' });
  return out.task;
}

/**
 * Take back an answer given in the user's place. `callerTaskId` null = the person. `ask`: which ask's
 * answer, when the task holds several (default: the one its status shows).
 */
export async function withdrawAskAnswer(
  callerTaskId: string | null, targetTaskId: string, opts: { ask?: string; reason?: string } = {},
): Promise<AskWithdrawResult> {
  const { listTasks, getTask } = await import('../task-manager.js');
  const everything = await listTasks();
  // The whole id wins over a prefix (src/lib/id-ref.ts); a prefix only when it names one task.
  const matches = matchIdRef(everything, targetTaskId);
  if (matches.length > 1) throw new AskWithdrawError('not_found', ambiguousIdMessage(targetTaskId, matches), 400);
  const target = matches[0];
  if (!target) throw new AskWithdrawError('not_found', missingIdMessage(targetTaskId), 404);
  const answer = answerToWithdraw(target, opts.ask);
  if (!answer) {
    throw new AskWithdrawError('no_answer', `"${target.title}" (${target.id}) holds no answer given in the user's place${opts.ask ? ` to "${opts.ask.slice(0, 120)}"` : ''}: nothing to take back.`);
  }
  const caller = callerTaskId ? everything.find((t) => t.id === callerTaskId) : undefined;
  if (callerTaskId && (!caller || (caller.id !== answer.by && !standsAbove(caller, target, everything)))) {
    throw new AskWithdrawError('not_above',
      `Not withdrawn: only the task that gave the answer, a task "${target.title}" (${target.id}) is under, its lead or VP, Main, or the user takes back an answer given in the user's place.`);
  }
  const reason = (opts.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (caller && !reason) {
    throw new AskWithdrawError('reason', 'Not withdrawn: say why in reason; the task is told it with the withdrawal.');
  }
  const base = {
    key: answer.key, ask: answer.ask, text: answer.text, answeredBy: answer.by, answeredByTitle: answer.byTitle, answeredAt: answer.at,
    ...(answer.askId ? { askId: answer.askId } : {}),
    by: caller ? caller.id : 'human', byTitle: caller ? caller.title : 'The user', at: new Date().toISOString(),
    ...(reason ? { reason } : {}),
  };
  const same = (a: AskAnswer) => a.key === answer.key && a.at === answer.at;
  // One that waited beside another goes back beside it.
  const { waited } = answer, needsAgain = reportStillAsks(target, answer) || (!!waited && target.phase !== 'COMPLETE');
  const plan = await toldPlan(target, needsAgain);
  const entry: AskAnswerWithdrawal = { ...base, needsAgain, told: plan.told };
  let removed = false;
  // Under the row's lock: only that answer goes, one recorded meanwhile stays.
  const stored = await storeEntry(target.id, entry, (cur) => {
    const before = answersOf(cur);
    const kept = before.filter((a) => !same(a)).reverse();
    if (kept.length === before.length) return null;
    removed = true;
    return {
      asks_answered: kept.length ? kept : null,
      ask_answered: kept.length ? kept[kept.length - 1] : null,
      // A close hold that answer ended holds again (ask-answer.ts answeredHold).
      ...(cur.phase !== 'COMPLETE' ? unansweredHold(cur.result_report, answer) : {}),
      ...(waited && cur.phase !== 'COMPLETE' && cur.status_report ? { status_report: takenAgain(cur.status_report, waited) } : {}),
    } as unknown as Partial<Task>;
  });
  if (!removed || !stored) throw new AskWithdrawError('no_answer', `"${target.title}" (${target.id}): that answer was already taken back.`);
  const told = await tellNow(stored, entry, plan.live);

  // Teammates whose same ask was folded under it and read answered there (same-ask.ts).
  const teammates: AskWithdrawResult['teammates'] = [];
  for (const t of everything) {
    const fold = foldKept(t.user_status, t.status_report?.ask);
    if (t.id === target.id || fold?.id !== target.id || !fold.answered || t.phase === 'COMPLETE') continue;
    const theirs = reportStillAsks(t, { key: fold.key, ask: fold.ask, at: answer.at }) || t.status_report?.state === 'needs';
    const p = await toldPlan(t, theirs);
    const w: AskAnswerWithdrawal = { ...base, needsAgain: theirs, via: { id: target.id, title: target.title }, told: p.told };
    const kept = await storeEntry(t.id, w).catch(() => undefined);
    teammates.push({ id: t.id, title: t.title, told: kept ? await tellNow(kept, w, p.live) : 'not' });
  }

  log.task.info('ask-answer: withdrawn', { taskId: target.id, by: entry.by, answeredBy: answer.by, told, needsAgain, teammates: teammates.length });
  // The status the user reads, derived again now rather than after the sync's debounce (a no-op where it does not run).
  const { settleUserStatusSync } = await import('../user-status-sync.js');
  await settleUserStatusSync().catch(() => {});
  const task = await getTask(target.id).catch(() => stored);
  return { task, withdrawn: { ...entry, told }, needsAgain, teammates };
}

/** How a task hears it: now into a running turn (or an idle one that moved on), else with its next message. */
async function toldPlan(task: Task, stillAsks: boolean): Promise<{ told: AskAnswerWithdrawal['told']; live?: SessionRecord }> {
  if (task.phase === 'COMPLETE') return { told: 'not' };
  const { getSessionsForTask } = await import('../session-tracker.js');
  const sessions = (await getSessionsForTask(task.id).catch(() => [] as SessionRecord[])).filter(takesMessages);
  if (!sessions.length && !task.session_id) return { told: 'not' };
  const live = pickDeliverySession(sessions.filter((s) => isLiveSessionStatus(s.process_status)));
  // 'now' is stored first, so no other message carries it while this one goes.
  if (live && (live.process_status === 'running' || !stillAsks)) return { told: 'now', live };
  return { told: 'next_message' };
}

/** Send it now when the plan says so; a session that stopped meanwhile hears it with its next message. */
async function tellNow(task: Task, w: AskAnswerWithdrawal, live: SessionRecord | undefined): Promise<AskAnswerWithdrawal['told']> {
  if (w.told !== 'now' || !live) return w.told;
  try {
    const guard = await liveSendGuard(await liveDelivery(live.claudeSessionId));
    const { sendMessageToSession } = await import('../session-message-queue.js');
    const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
    await sendMessageToSession(live.claudeSessionId, await noteOf(task, w), {
      source: WAIT_UNTIL_SEND_SOURCE, taskId: task.id, ...guard,
      // Its report no longer asks: it may have acted on the answer, so an idle session hears it now.
      wakeReason: 'an answer it may have acted on was taken back',
    });
    return 'now';
  } catch (err) {
    if (!(await notDeliveredLive(err))) throw err;
    await storeEntry(task.id, { ...w, told: 'next_message' }).catch(() => {});
    return 'next_message';
  }
}

/**
 * The withdrawals a session's task has not heard yet, for the message going into it now
 * (session-message-queue.ts), or null. One answered again since (that same decision, later than it was taken back) is dropped (marked not told). Never throws.
 */
export async function pendingWithdrawnNote(sessionId: string): Promise<{ text: string; markTold: () => Promise<void> } | null> {
  try {
    const { getSessionByClaudeIdSync } = await import('../session-tracker.js');
    const taskId = getSessionByClaudeIdSync(sessionId)?.taskId;
    if (!taskId) return null;
    const { getTask } = await import('../task-manager.js');
    const task = await getTask(taskId).catch(() => null);
    const owed = (task?.asks_withdrawn ?? []).filter((w) => w.told === 'next_message');
    if (!task || !owed.length || task.phase === 'COMPLETE') return null;
    const holderOf = async (w: AskAnswerWithdrawal) => (w.via ? await getTask(w.via.id).catch(() => null) : task);
    const live: AskAnswerWithdrawal[] = [];
    const stale: AskAnswerWithdrawal[] = [];
    for (const w of owed) ((answersOf(await holderOf(w)).some((a) => a.at > w.at && sameAnswered(a, w))) ? stale : live).push(w);
    const mark = async (told: AskAnswerWithdrawal['told'], which: AskAnswerWithdrawal[]) => {
      if (!which.length) return;
      const { updateTaskRaw } = await import('../task-manager.js');
      await updateTaskRaw(task.id, (cur) => ({
        asks_withdrawn: (cur.asks_withdrawn ?? []).map((x) => (x.told === 'next_message' && which.some((y) => sameEntry(x, y)) ? { ...x, told } : x)),
      }) as Partial<Task>, { source: 'ask-withdraw' }).catch(() => {});
    };
    // Answered again since: the newer answer is what it hears, not this.
    await mark('not', stale);
    if (!live.length) return null;
    const text = (await Promise.all(live.map((w) => noteOf(task, w)))).join('\n\n');
    return { text, markTold: () => mark('now', live) };
  } catch {
    return null;
  }
}
