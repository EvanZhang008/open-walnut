/**
 * Which askings are one question and when one is over: the rules at the top of ask-id-words.ts.
 *
 * A task's own ask lives on its thread. Kept apart, one matter would show twice with two states: the
 * thread as Done in the Threads pane, and the task's ask card in the chat still waiting for an
 * answer. For a task the status question asks about its threads and that is no Org node
 * (status-threads.ts placesAskOnThread), what the task asks the user IS that thread's needs state:
 * one card, one decision.
 *
 * The place is stored, the state is read. When a report asks the user something (a real FOR_USER_ASK,
 * with its decision id), Walnut puts that decision on one open thread (`reportAsk` on it): the one
 * the status answer names (FOR_USER_ASK_THREAD), else the thread the user's newest message was filed to,
 * else the only open thread, else none (the ask stays a plain ask, as before). On every read
 * (threads-store.ts withTaskAsks) that thread reads `needs`, with `askId` = the decision id, its
 * summary leading with the question, and `heldAsk` beside it, while the task's own Action needed
 * item still asks that decision; the moment it asks no more (an answer, a newer report, a snooze,
 * another decision) the thread reads its stored state again, which its FOR_USER_THREAD lines kept
 * current meanwhile. Nothing is stored as needs, so no phone buzz of its own (the task's ask has
 * its own), no overdue clock of its own (thread-view.ts threadOverdue), and its `needs` count
 * leaves it out (thread-view.ts threadCounts): the task's status already counts it once.
 *
 * Data an older build wrote: a task whose current report asks and whose threads hold no place for
 * that decision gets one at its next status derive (keepAskOnThread, user-status-sync.ts), once. A
 * report that asks nothing any more takes the places off (here at its answer, or at that derive).
 *
 * One decision is shown once, whichever way the session put it up (2026-11-25): which decision a card
 * of the task carries, and whether the task's ask is it, is card-decision.ts (needsThreadOf,
 * cardDecision; only a certain id or the same words exactly make two places one). Here the joins are
 * written: a status answer that names a card's decision is stored asking nothing (askOnNeedsThread),
 * a report that asked it before the line stops asking when the line is written (askNowOnThread), or
 * at the next status derive when the task's own session put the card in needs by another door (a
 * thread_create or thread_update: keepAskOnThread), a line naming the task's id declares it
 * (declareTaskDecision), and no place is kept for it (placeAsk).
 */
import type { ViewClock } from './view-clock.js';
import type { AskOption, StatusReport, UserStatus } from '../user-status.js';
import type { Task } from '../types.js';
import { openNotWaiting, snoozedNow, type ThreadHeldAsk } from './thread-view.js';
import { threadIdNow, type OrgThread, type ThreadMessage, type ThreadReportAsk, type ThreadsFile } from './threads-model.js';
import { answerContextOf, ASK_OVER, askedOnCard, isDecisionId, mintAskId, readDeclared, stampSaidDecision, type DecisionWords } from '../ask-decision.js';
import { choiceShapes } from './ask-card.js';
import { askedExactly, declaresTaskDecision, keptRead, putTwice, sameDecisionExactly, stillAsks, threadWords, type DecisionLine } from './ask-alike.js';
import { asksHim, asksOwn, decisionOn, hadByAnother, inNeeds, needsThreadOf, openTaskAsk, putUpByTask, reportWords } from './card-decision.js';
import { askedOn, newCountedAs, newOnCard, withApart, type AskedOnCard } from './ask-apart.js';
import type { ThreadPatch } from './thread-patch-types.js';
import { eachMessageRead } from './reads-nothing.js';
import { endedUnanswered, owedSinceAsk, repliesOn } from './thread-return.js';
import { ownItemOf, type ActionItem } from '../action-needed.js';
import { answerFor, answersOf, askedInWords } from '../same-ask.js';
import { statusReportAt } from '../report-written.js';
import { placesAskOnThread } from '../sessions/status-threads.js';
import { placeWithin } from './ask-place-brake.js';
import { askedElsewhere, askNotPlaced, askThreadAsOpened, holdsKept, askScopeOf, closeEndedAskThreads, repliedSinceAsk, reportOwnDecision, reportQuestion, standingAskId, type AskNotPlacedWhy, type AskScope } from './ask-threads.js';

export { repliedSinceAsk };
import { askThreadsNow, threadsOnNow } from './keeps-threads.js';
import { endedByHisAct } from './ask-ended-by-him.js';
import { hisOwnMessage, personsReply } from './thread-answer-facts.js';
import { heldOn } from './held-ask-view.js';
import { saidUnder, sayOnPlace, saysElse } from './report-said.js';
import { COMPLETE_CLOSE_WHY } from './thread-complete-close.js';
import { notItsItem } from './held-over.js';
import { askSinceOf } from '../sessions/user-spoke.js';
import { endHeld, type HoldChange } from '../sessions/hold-items.js';
import { log } from '../../logging/index.js';
import { oneCardNow } from './one-card.js';
import { rethrowFrozenWrite } from './frozen-read.js';
import { askHeldThroughBox, askedSince } from './held-through-box.js';
import { judged } from './asked-answer.js';
import { answersPlace } from './thread-repick.js';
import { askMarkId } from './ask-thread-mark.js';
import { answersDecision } from './thread-picked.js';
import { hisOwnAct, type ThreadReply } from './thread-requests.js';
import { askIdByWords, holdsDecisionId, holdsDecisionIdCertainly, sameDecisionId, shownAskId, withAskId, type AskIdHow } from './ask-id-words.js';
import { besideQuestion } from '../turn-said.js';
import { openOwed } from '../peers/structured-reply.js';
import { askTakenOf, saysWhatItAsks, stampedAsCardHolds, stillTaken, takenAskedBack, takenFull, takenOff, underCardsId, withoutOwnAsk, type AskTaken } from './ask-taken-report.js';

// The report-level part of a taken ask lives in ask-taken-report.ts; its readers keep importing it from here too.
export { askTakenOf, takenAsksOf, takenAskedAt, takenOff, withTakenAskBack, withTakenCarried, withoutOwnAsk, type AskTaken } from './ask-taken-report.js';

/** The question kept on the place, for the record. */
const ASK_KEPT_MAX = 400;
/** The longest detail of a task's ask a thread carries under the question (the card reads it whole on the task). */
const ASK_MORE_MAX = 1200;

/**
 * `since`: when this decision began to be asked (askBegan); absent when unknown. `asked`: the decision
 * whole as its report asks it (card-decision.ts reportWords: its question uncut, its choices), what a
 * card is compared with (taskAskWords): the shown `ask` may be a summary cut short, and a standing ask
 * shows no choices.
 */
export interface TaskAsk { id: string; /** StatusReport.ask_also. */ also?: string[]; ask: string; /** What stands under the question on the task's own card (its ask's detail). */ more?: string; options?: AskOption[]; /** When the report that asks it was made. */ reported?: string; since?: string; asked?: DecisionWords & { /** He answers it with Yes or No: a report has no choices for that. */ yesNo?: true }; /** More than one of its options may be picked. */ several?: true; /** What its report says under the question, whole ('': nothing): its card says that in place of what it said before (report-said.ts sayOnPlace). */ explained?: string }

type AskingTask = Pick<Task, 'id' | 'phase' | 'status' | 'user_status' | 'org_role' | 'threads_on'> & Partial<Pick<Task, 'status_report' | 'session_id' | 'ask_answered' | 'asks_answered'>>;

/**
 * The report's ask is not his to answer now: a lead, VP or Main answered it in his place and that
 * answer still holds (same-ask.ts answerFor, the fact his status reads), or it is folded under
 * another task's ask (user_status.sameAsk). No card takes such an ask off the report, at any door
 * (review 2026-12-16): the take would end that answer or that fold, and the card would put a
 * decision already answered back on his Needs you. A snooze is no answer: the card takes it. Pure.
 */
export function askNotHisNow(
  task: Pick<Task, 'user_status'> & Partial<Pick<Task, 'ask_answered' | 'asks_answered' | 'due_date'>>, report: StatusReport | null | undefined, nowMs = Date.now(),
): boolean {
  if (!report?.ask?.trim()) return false;
  return !!task.user_status?.sameAsk || !!answerFor(answersOf(task), report.ask, nowMs, answerContextOf(report, task.due_date));
}

/**
 * The ask the task shows him now, as its Action needed item (action-needed.ts): its id (the
 * decision id) and words; null when it asks nothing of its own, or the ask sleeps (snoozed), went
 * to another task asking the same (sameAsk) or was answered for him. Pure.
 */
export function taskAskNow(t: Pick<Task, 'phase' | 'status' | 'user_status'> | null | undefined): TaskAsk | null {
  if (!t || t.phase === 'COMPLETE' || t.status === 'done') return null;
  const s: UserStatus | undefined = t.user_status ?? undefined;
  if (!s || s.sameAsk || s.answeredFor || s.snoozed) return null;
  // Its own before one it keeps beside it, which has a box of its own (`hold`).
  const asks = (s.actions ?? []).filter((i) => i.kind === 'ask'), item = asks.find((i) => !i.hold) ?? asks[0] ?? (s.state === 'needs' && s.source === 'session' ? ownItemOf(s) : null);
  return !item || item.snoozedUntil ? null : askOfItem(item);
}

/** An ask item of the status as a card shows it. */
function askOfItem(item: ActionItem): TaskAsk {
  // Its choices are the thread's (ask-options.ts: one shape wherever a choice is shown).
  const options = item.options ?? item.form?.options;
  return { id: item.id, ask: item.summary, ...(item.detail?.trim() ? { more: item.detail.trim().slice(0, ASK_MORE_MAX) } : {}), ...(options?.length ? { options } : {}), ...(item.form?.kind === 'multi' ? { several: true as const } : {}) };
}

/** `task` as read under another status: a view for the checks here, never stored. */
const readWith = <T extends AskingTask>(task: T, status: T['user_status']): T => ({ ...task, user_status: status });
/** The decision a stored report asks him: its id and words; null for none, or one another task holds. Pure. */
/** The questions of `task` that a refused close alone asks now, as its status lists them (sessions/hold-items.ts). */
const keptItems = (task: AskingTask | null | undefined): ActionItem[] => (task?.user_status?.actions ?? []).filter((i) => i.kind === 'ask' && !!i.left && !!i.form);

export const reportAskOf = (r: StatusReport | null | undefined): TaskAsk | null => askOfReport(r, reportOwnDecision(r));

function askOfReport(r: StatusReport | null | undefined, d: { id: string; ask: string } | null): TaskAsk | null {
  if (!d || !r) return null;
  const since = askBegan(r);
  return { ...d, ...(r.ask_also?.length ? { also: r.ask_also } : {}), ...(since ? { since } : {}), asked: { ...reportWords(r, d.id), ...(r.ask_kind === 'yes_no' ? { yesNo: true as const } : {}) }, ...(r.ask_kind === 'multi' ? { several: true as const } : {}), explained: saidUnder(r.ask_more) };
}

/**
 * The question of the task's report that a card of its own may hold: its own (reportAskOf), or one it left to another place
 * (same_as, decision_owner), unless its status waits on that place (`sameAsk`). The status alone reads what he is asked there
 * now, at every change of it (same-ask.ts foldSameAsk), so a place that went out of his sight after the report was set counts
 * as one that was out of it before (2026-12-27: Threads were turned off on the task above, the task below read Needs you, and
 * its question had no card anywhere). Pure.
 */
export function askHereOf(task: AskingTask | null | undefined): TaskAsk | null {
  const r = task?.status_report, own = reportAskOf(r);
  return own ?? (task?.user_status && !task.user_status.sameAsk ? askOfReport(r, reportQuestion(r)) : null);
}

/**
 * The id the task's shown ask is placed under: its item's own id when that is its report's decision,
 * the report's decision for a standing ask (standingAskId, experiment on), else none. Pure.
 */
function placedAskId(task: AskingTask, now: TaskAsk | null, reported: TaskAsk | null): string | undefined {
  if (!now || !reported) return undefined;
  if (now.id === reported.id) return reported.id;
  // While a turn runs its item alone names the decision (asks-through-turn.ts): the status is no ask then.
  const named = task.user_status?.state === 'needs' ? undefined : task.user_status?.actions?.find((i) => i.id === now.id)?.decision;
  return askThreadsNow() && (named ?? standingAskId(task.user_status, task.status_report)) === reported.id ? reported.id : undefined;
}

/**
 * When the decision a report asks began, for its place: the report's own time when the decision is
 * new in it (its ask_since is its own turn's stamp, user-spoke.ts askSinceStamp, which a report
 * written mid-turn gets from the turn before), else the start it keeps from the reports before. Pure.
 */
function askBegan(r: StatusReport): string | undefined {
  const own = askSinceOf({ at: r.at, turn_ended_at: r.turn_ended_at });
  if (!r.ask_since || (own && Date.parse(r.ask_since) >= Date.parse(own))) return r.at;
  return r.ask_since;
}

/**
 * A decision line already up on its card, given again naming the task's decision id (decision="ask-...",
 * the Stop check's `alike` send-back asks it): the card now holds that id for certain, and the task's
 * own ask goes onto it (askNowOnThread), so the two show as one. Nothing when the line names no id, or
 * another than the task's open ask's. Never throws; true when it wrote.
 */
export async function declareTaskDecision(taskId: string, card: DecisionLine & { thread: string }): Promise<boolean> {
  if (!card.decisionId) return false;
  try {
    const [{ getTask }, store] = await Promise.all([import('../task-manager.js'), import('./threads-store.js')]);
    const report = (await getTask(taskId).catch(() => null))?.status_report;
    const before = (await store.readThreads(taskId)).threads.find((t) => t.id === card.thread);
    const own = openTaskAsk(report);
    // A card holding it by the older bare mark (on screen, not for a merge) is upgraded: the session named it.
    if (!before || !asksHim(before) || !own || !declaresTaskDecision(card, own) || holdsDecisionIdCertainly(before, own.id)) return false;
    const wrote = await markThreadDecision(taskId, card.thread, own.id, 'certain');
    if (wrote) log.task.info('reply card lines: the line said it asks the task\'s own decision, its card holds that id now', { taskId, threadId: card.thread });
    await askNowOnThread(taskId);
    return wrote;
  } catch {
    return false;
  }
}

/**
 * Store on an open needs thread the decision id it carries, with how it
 * was given (`how`, ask-id-words.ts): an id it already holds for certain stays certain. Quiet but
 * for one change event, so a status pass reads it. Never throws; true when it wrote.
 */
export async function markThreadDecision(taskId: string, threadId: string, id: string, how: AskIdHow): Promise<boolean> {
  if (!isDecisionId(id)) return false;
  try {
    const { writeThreadsFor } = await import('./threads-store.js');
    return await writeThreadsFor(taskId, (cur) => {
      const t = cur.threads.find((x) => x.id === threadId);
      if (!t || !inNeeds(t) || (t.askId === id && (how === 'words' || !askIdByWords(t)))) return { file: cur, out: false };
      return { file: { ...cur, threads: cur.threads.map((x) => (x.id === threadId ? withAskId(x, id, how) : x)) }, out: true, changed: { kind: 'updated', threadId } };
    });
  } catch {
    return false;
  }
}

/**
 * `t` holds words that ended a decision there and have no answer yet (thread-return.ts endedUnanswered), so the question `ask` is not put on it.
 * That very decision asked again by a task that knows those words (`heard`) still is: on any other card, one matter would stand on two.
 */
const answersFirst = (t: OrgThread, ask?: DecisionWords): boolean => endedUnanswered(t) && !(ask?.heard && (holdsDecisionId(t, ask.id) || askedExactly(t, ask)));

/** The task's question `ask` may be put on `t`: it asks nothing now, and the words on it do not wait for their answer first (answersFirst). */
const takesAsk = (t: OrgThread, ask?: DecisionWords): boolean => openNotWaiting(t) && !answersFirst(t, ask);

/**
 * The id the report `report` names, where an open card of the task keeps that question and asks it no more, for what the user wrote there came after it: the report asks
 * that one, in any words. A new id would put it on another card, or leave it off every one while the card waits to answer the user.
 */
export async function idOnItsCard(taskId: string, report: StatusReport): Promise<string | undefined> {
  const { id } = readDeclared(report.ask_id, undefined);
  if (!id || report.state !== 'needs' || !report.ask?.trim()) return undefined;
  const { threads } = await (await import('./threads-store.js')).readThreads(taskId);
  return threads.some((t) => openNotWaiting(t) && holdsDecisionIdCertainly(t, id)) ? id : undefined;
}

/** The card is another decision's: Walnut opened it for that one, or its letter or Board choice still waits on the user. */
const notForIt = (t: OrgThread, words: DecisionWords): boolean => askThreadOfAnother(t, words) || notItsItem(t, words);

/**
 * The thread an ask goes on, or null: the one named (if it can take it), else the open thread the
 * user's newest message was filed to, else the only open thread. `since` (when the decision began to
 * be asked): only what the user wrote up to then counts, because an ask older than a message is not
 * about it (otherwise a session's standing request for more input would be put on each thread opened
 * later, and every answered card would read Needs you). So the user's newest message is the newest
 * one not after it, and the only open thread takes it unless every user message there came after it. A thread named takes it whatever the times. `decision`: the ask being
 * placed; a thread that is another decision's never takes it, nor counts as the only open
 * one (notForIt). Pure.
 */
export function askThreadFor(threads: readonly OrgThread[], named?: string, since?: string, decision?: DecisionWords): string | null {
  const began = since ? Date.parse(since) : NaN;
  const before = (at: string) => !Number.isFinite(began) || Date.parse(at) <= began;
  const open = threads.filter((t) => takesAsk(t, decision) && !(decision && notForIt(t, decision)));
  if (named && open.some((t) => t.id === named)) return named;
  let newest: { id: string; at: string } | null = null;
  for (const t of threads) {
    if (t.movedTo) continue;
    for (const m of t.messages) if (before(m.at) && (!newest || m.at > newest.at)) newest = { id: t.id, at: m.at };
  }
  if (newest && open.some((t) => t.id === newest!.id)) return newest.id;
  return open.length === 1 && (!open[0].messages.length || open[0].messages.some((m) => before(m.at))) ? open[0].id : null;
}

/** His message `m` on `t` is to the question `id`: its answer, or words he wrote with that question before him, as any on a card that Walnut opened for that question alone. Pure. */
const wroteTo = (t: OrgThread, m: ThreadMessage, id: string): boolean => hisOwnMessage(m) && !m.delivery?.withdrawn && (sameDecisionId(m.onQuestion?.askId, id) || sameDecisionId(askMarkId(t), id) || answersDecision(t, m, id));

/** Words of his to a question, and the card they are on. */
export interface WordsTo { at: string; /** The task has not replied to them yet. */ waits: boolean; text: string; threadId: string; title: string }
/**
 * The newest words he wrote after `since` to the question `q` on a card of the task, by its id or asked there in these very words.
 * `since` null: no report asks it now, so a card that asks it holds them as read already, and there are none.
 */
export async function hisWordsTo(taskId: string, q: DecisionWords, since: string | null): Promise<WordsTo | undefined> {
  const { threads } = await (await import('./threads-store.js')).readThreads(taskId);
  if (since === null && decisionOn(threads, { ...q, heard: true })) return undefined;
  const to = threads.flatMap((t) => {
    const ids = [q.id, ...repliesOn(t).flatMap((r) => (r.kind === 'ask' && r.askId && sameDecisionExactly({ ask: r.ask, options: r.options }, { ask: q.ask, options: q.options }) ? [r.askId] : []))].filter((id): id is string => !!id);
    return t.messages.filter((m) => m.at > (since ?? '') && ids.some((id) => wroteTo(t, m, id))).map((m) => ({ t, m }));
  }).sort((a, b) => a.m.at.localeCompare(b.m.at)).pop();
  return to && { at: to.m.at, waits: owedSinceAsk(to.t, true).some((m) => m.id === to.m.id), text: to.m.text, threadId: to.t.id, title: to.t.title };
}

/**
 * He answered the decision `t` holds, and a later report asks it again under the same id: the place is made anew, with the
 * time, the words and the choices it is asked with now. Kept as it was, his next answer was read against the question he
 * had answered already: a pick from new choices was no pick, and his own words took nothing's place (2026-12-26). Asked knowing his words, any
 * of them the question keeps as its answer count, typed in its box too: kept as it was, the place read them as an answer given since.
 */
const answeredPlace = (t: OrgThread, ask: TaskAsk): boolean => t.reportAsk?.id === ask.id && !!ask.reported
  && t.messages.some((m) => (answersPlace(m, t.reportAsk!) || (!!ask.asked?.heard && wroteTo(t, m, ask.id))) && personsReply(m) && m.at > t.reportAsk!.at && m.at < ask.reported!);

/** When the report last asked: the session's own write keeps its time, for the end of its turn moves `at` and asks nothing anew (own-ask-write.ts keepOwnTurnWrite). Pure. */
export const askedAtBy = (r: StatusReport): string => r.own_write_at ?? r.at;

/**
 * The card where his act on the question `ask` stands on its own message that asks it (an option, his Acknowledge, any words he wrote to it
 * there, words the agent said answer it, his close of the card), not taken back, and the task has not asked it anew since: it is over by that record, whether or not
 * the agent's reply stands there yet, so a place it has there stays as it is. Taken off until that reply came, it was placed again as asked
 * after his answer, and the card asked him once more. Found by the question's id on its message, never by the place: the card lets the
 * place go once it takes the question off the report, or closes, and a pass that had read the task before that would find no answer and
 * put the question up again on a new card. A press an agent or a test run sent is stored as an
 * act too, but its message is not his own: it ends nothing. Pure.
 */
const overByHisAct = (threads: readonly OrgThread[], ask: TaskAsk): OrgThread | undefined => endedByHisAct(threads, [ask.id], ask.reported);

/** The card on which the question of the report ended: by his act, or as its task put a newer one in its place by its id (`supersedes`, undecided-write.ts endReplaced) after the report asked it.
 * The newer one counts only where a question stays till he answers it or the task takes it back (undecided.ts, each message read by itself): elsewhere a write that only says waiting
 * takes it from him, and with the older one over too nothing asked him; there the older one comes back (ask-taken.ts replacedBy).
 * With threads_request_response always on, the check of eachMessageRead here goes, and with it the case without that switch in task-ask-card-leaves-needs.test.ts. Pure but for the switch. */
const overThere = (threads: readonly OrgThread[], ask: TaskAsk): OrgThread | undefined => overByHisAct(threads, ask) ?? (!ask.reported || !eachMessageRead() ? undefined
  : threads.find((t) => !t.movedTo && repliesOn(t).some((r) => r.kind === 'ask' && r.askId === ask.id && !!r.replacedBy && (r.acted?.at ?? '') > ask.reported!)));

/**
 * The task has read his act on the question `id` on `t`: it wrote there or ended a turn since, or his act was no message to it (his close).
 */
function spokeSince(t: OrgThread, r: StatusReport, id: string): boolean {
  const act = repliesOn(t).filter((x) => x.kind === 'ask' && x.askId === id && x.acted).map((x) => x.acted!).sort((a, b) => a.at.localeCompare(b.at)).pop();
  if (!act || !t.messages.some((m) => m.at === act.at)) return true;
  return (r.turn_ended_at ?? '') > act.at || (t.replyAt ?? '') > act.at || repliesOn(t).some((x) => x.at > act.at);
}

/**
 * The question the report `was` asks, over on one of `threads` (overThere), is taken off the report, which remembers it
 * with what ended it. Its other words stay. One write, checked against the report as it stands then; true when it changed.
 */
async function offByHisAct(taskId: string, was: StatusReport, ask: TaskAsk, threads: readonly OrgThread[]): Promise<boolean> {
  const on = overThere(threads, ask);
  if (!on) return false;
  // What a refused close left him (sessions/hold-items.ts) ends with the question and does not come back with it: it ends once the task has read his answer, which he may take back till then.
  if (!spokeSince(on, was, ask.id)) {
    const { getTask } = await import('../task-manager.js');
    if (openOwed((await getTask(taskId).catch(() => null))?.result_report)) return false;
  }
  const shut = repliesOn(on).find((r) => r.kind === 'ask' && r.askId === ask.id && r.acted?.how === 'close' && !r.acted.ended)?.acted, closed = !!shut;
  const [{ changeReportAsk }, { askEnded }] = await Promise.all([import('../sessions/report-set.js'), import('../sessions/decision-twins.js')]);
  const changed = await changeReportAsk(taskId, (r) => (r.at !== was.at || r.ask !== was.ask || r.ask_id !== was.ask_id ? null
    : askEnded(r, (asked) => ({ why: shut ? ASK_OVER.closed : ASK_OVER.card, at: shut?.at ?? new Date().toISOString(), asked }))));
  if (changed) log.task.info('task ask: he ended it on its card, the report asks it no more', { taskId, threadId: on.id, closed });
  return changed;
}

/**
 * The question his answer took off the report (offByHisAct) is asked by it again once he took that back: the message that asks it
 * stands open, with nothing of his on it. Without this it waited on him nowhere, as no later report asks it. One his close ended
 * comes back as he opens the card (sessions/decision-twins.ts closedOnReport), from that time on. Read from the store, never from threads a caller read before. True when the report changed.
 */
async function askAgainIfTakenBack(task: AskingTask): Promise<boolean> {
  const was = task.status_report, id = was?.last_ask?.id;
  if (!id || !was!.last_ask!.over?.asked || was!.last_ask!.over.why !== ASK_OVER.card || was!.ask) return false;
  const { threads } = await (await import('./threads-store.js')).readThreads(task.id);
  const asks = askingLast(threads, id);
  if (!standsOpen(asks)) return false;
  // A card that asks it as its own by now carries it: the report only says no more that it is over, or he had it twice.
  const carried = !!needsThreadOf([asks!.t], reportWords(was!.last_ask!.over.asked as StatusReport, id));
  const { changeReportAsk } = await import('../sessions/report-set.js');
  const changed = await changeReportAsk(task.id, (r) => {
    const here = r.last_ask?.id === id && !r.ask ? r.last_ask.over?.asked : undefined;
    if (!here) return null;
    const { last_ask, ...rest } = r, { over: _ended, ...asked } = last_ask!;
    return carried ? { ...rest, last_ask: { ...asked, since: new Date().toISOString() } } : besideQuestion(rest, here);
  });
  if (!changed) return false;
  log.task.info('task ask: he took back what ended it, the report asks it again', { taskId: task.id, threadId: asks!.t.id });
  await placeWhereItStands(task.id);
  return true;
}

/** The question the report of `taskId` asks again, on the card whose message still asks it: left to the next pass, it goes to the one he wrote on last. */
export async function placeWhereItStands(taskId: string): Promise<void> {
  const [{ getTask }, store] = await Promise.all([import('../task-manager.js'), import('./threads-store.js')]);
  const task = await getTask(taskId).catch(() => null), ask = reportAskOf(task?.status_report);
  const on = ask && askingLast((await store.readThreads(taskId)).threads, ask.id);
  if (ask && on && standsOpen(on)) await store.placeTaskAsk(taskId, { ...ask, reported: askedAtBy(task!.status_report!) }, await askScopeNow(task!, task!.status_report), on!.t.id);
}

/** Whether the question report `r` of `taskId` asks him is over on its card (overThere), so nothing of it is his to decide. */
export async function reportAskAnswered(taskId: string, r: StatusReport): Promise<boolean> {
  const ask = reportAskOf(r);
  return !!ask && !!overThere((await (await import('./threads-store.js')).readThreads(taskId)).threads, { ...ask, reported: askedAtBy(r) });
}

/**
 * The file with `ask` placed on its thread: once per decision (a thread that already holds it keeps
 * it, unless the task now names another, asks it again after his answer: answeredPlace; what it says under it now takes the place of what it said: report-said.ts sayOnPlace), and one decision per task (an
 * older one's place goes).
 * `ask` null: the report asks nothing now, so every place goes (asked again later, it is placed
 * again by the rule); so does an ask a thread in needs already carries (needsThreadOf). The same
 * file when nothing changes. The place moves no clock: nothing he reads changed yet. Pure.
 */
export function placeAsk(file: ThreadsFile, ask: TaskAsk | null, at: string, named?: string): ThreadsFile {
  const over = ask && overThere(file.threads, ask);
  // Over by his act: its place stays on that card, and no other card keeps one of this task's.
  if (over) return file.threads.some((t) => t.reportAsk && t !== over) ? { ...file, threads: file.threads.map((t) => (t === over ? t : withoutPlace(t))) } : file;
  // A decision a thread already carries in needs is that thread's: no place beside it (needsThreadOf).
  if (ask && needsThreadOf(file.threads, taskAskWords(ask))) ask = null;
  const words = ask ? taskAskWords(ask) : null;
  // A thread that is another decision's never takes this one, the experiment on or off.
  const other = (t: OrgThread) => !!words && notForIt(t, words);
  const held = ask ? file.threads.find((t) => t.reportAsk?.id === ask.id && !other(t) && !answersFirst(t, words!)) : undefined;
  const namedOk = !!ask && !!named && file.threads.some((t) => t.id === named && takesAsk(t, words!) && !other(t));
  const target = !ask ? null : namedOk ? named! : held ? held.id : askThreadFor(file.threads, undefined, ask.since, words!);
  const stale = file.threads.some((t) => t.reportAsk && (t.reportAsk.id !== ask?.id || other(t) || answersFirst(t, words ?? undefined)));
  const holds = held && ask && held.id === target ? { held, ask } : null;
  const anew = !!holds && answeredPlace(holds.held, holds.ask), choosing = ask && { ...ask, choices: askPlaceOf(ask, at).options }, said = !!holds && !anew && saysElse(holds.held, choosing!);
  if (!stale && !anew && !said && (!target || held?.id === target)) return file;
  if (!ask) return { ...file, threads: file.threads.map(withoutPlace) };
  return {
    ...file,
    threads: file.threads.map((t) => {
      if (t.id === target) return said ? sayOnPlace(t, choosing!, ask.reported ?? at, at) : held?.id === target && !anew ? t : withWordsBeside({ ...t, reportAsk: placeAfter(t.reportAsk, askPlaceOf(ask, at)) }, ask.reported);
      // A thread that holds it and cannot be moved from (no other one takes it) keeps it.
      if (!target && t.reportAsk?.id === ask.id && !other(t) && !answersFirst(t, words!)) return t;
      return withoutPlace(t);
    }),
  };
}

/** The newest message of this task's cards that asks the question `id`, with its card. */
const askingLast = (threads: readonly OrgThread[], id: string): { t: OrgThread; r: ThreadReply } | undefined =>
  threads.filter((t) => !t.movedTo).flatMap((t) => repliesOn(t).filter((r) => r.kind === 'ask' && r.askId === id).map((r) => ({ t, r }))).sort((a, b) => a.r.at.localeCompare(b.r.at)).pop();
/**
 * What the cards of its task say of the question `id`, by that id alone: it waits on him on one of them (asked anew after an answer, or
 * an answer he took back, too), or his own act ended it. Undefined: they hold no word of it, or something else ended it. Pure.
 */
export function questionOnCards(threads: readonly OrgThread[], id: string): 'waits' | 'ended' | undefined {
  if (threads.some((t) => !t.closed && !t.movedTo && stillAsks(t, id))) return 'waits';
  const last = askingLast(threads, id);
  if (standsOpen(last)) return 'waits';
  return last && overByHisAct([last.t], { id, ask: last.r.ask ?? '', reported: last.r.at }) ? 'ended' : undefined;
}
/** The task's own word on its open card ended the question `id` there last: another question of the card takes its place (`supersedes`), or it is void, with why. Pure. */
export function overOnCard(threads: readonly OrgThread[], id: string | undefined): boolean {
  // Its words stay as a message to read once it asks nothing (thread-requests-replies.ts wasAsked).
  const last = id && threads.filter((t) => !t.movedTo && !t.closed).flatMap((t) => repliesOn(t)).filter((r) => r.askId === id && (r.kind === 'ask' || !!r.voidWhy)).sort((a, b) => a.at.localeCompare(b.at)).pop();
  return !!last && !!last.voidWhy && (last.kind !== 'ask' || !!last.acted) && !hisOwnAct(last.acted?.how);
}
/** It stands open there: nothing of his is on it, on an open card. */
const standsOpen = (on: { t: OrgThread; r: ThreadReply } | undefined): boolean => !!on && !on.t.closed && !on.r.acted && !on.r.voidWhy;
/**
 * placeAsk with the experiment ask_threads (ask-threads.ts): `scope` undefined is placeAsk itself.
 * With it, the place rule reads the threads the task may hold an ask on (a holder only, its ask
 * threads alone; never an ask thread opened for another decision), and when none takes the ask its
 * own ask thread takes it again (opened again if it closed) or `open` opens one for it. Another
 * decision's ask thread loses its place, and an ask thread with nothing left open closes. The same
 * file when nothing changes. Pure but for `open`'s new id.
 */
export function placeOnThreads(
  file: ThreadsFile, ask: TaskAsk | null, at: string, named: string | undefined, scope: AskScope | undefined,
  open: (file: ThreadsFile, ask: TaskAsk) => ThreadsFile,
): ThreadsFile {
  // Off, the write already reads the threads as readers see them then (ask-threads.ts
  // askThreadsWriteView): the threads Walnut opened that nobody wrote on are not in `file`.
  if (!scope) return placeAsk(file, ask, at, named);
  // A place on a thread that is no longer open: one closed on his word keeps it (closedOnHisWord:
  // his close stands, the ask is not put on another thread); any other close, or a move, frees it,
  // so the standing ask gets a thread again (2026-12-01, a copy of real data: an agent's close held one).
  // One Walnut opened for another decision takes it only when it holds its place and asks it by its
  // words (a merge moved the place there), never while it waits on him for something else: no read
  // shows the ask on a card in needs, so its own thread, which does, would close. Who keeps the place (onePlace) and who may take it (the
  // pool) are one rule: judged by two, a place was taken off here and given back there on every
  // look, for as long as the server ran (2026-12-23, ask-place-brake.ts).
  const words = ask ? taskAskWords(ask) : null, over = (ask && overThere(file.threads, ask)) ?? undefined;
  const takes = (t: OrgThread) => t === over || !holdsKept(t, scope) && (!scope.markedOnly || !!t.askThread)
    && (!t.askThread || t.askThread.id === ask?.id || (!!words && t.reportAsk?.id === words.id && (openNotWaiting(t) || closedOnHisWord(t)) && !askThreadOfAnother(t, words)));
  const base = ask ? onePlace(freeClosedPlace(file, ask.id), ask.id, takes, over) : file;
  const pool: ThreadsFile = { ...base, threads: base.threads.filter(takes) };
  const holder = ask && !over && needsThreadOf(pool.threads, taskAskWords(ask)), asked = ask && !over && !holder ? ask : null;
  // Its own ask thread first, so the same decision (and the experiment turned on again) finds the same thread.
  const start = asked && !pool.threads.some((t) => t.reportAsk?.id === asked.id) ? ownAskThreadAgain(pool, asked, at) ?? pool : pool;
  let placed = placeAsk(start, ask, at, named);
  if (asked && !placed.threads.some((t) => t.reportAsk?.id === asked.id)) placed = open(placed, asked);
  const inPool = new Set(pool.threads.map((t) => t.id));
  const byId = new Map(placed.threads.map((t) => [t.id, t] as const));
  let changed = placed !== pool || base !== file;
  const threads: OrgThread[] = [];
  for (const t of base.threads) {
    if (inPool.has(t.id)) { const n = byId.get(t.id); if (n) threads.push(n); continue; }
    // Another decision's ask thread keeps no place for this one.
    if (t.askThread && t.reportAsk && t.reportAsk.id !== ask?.id && !holdsKept(t, scope)) { threads.push(withoutPlace(t)); changed = true; } else threads.push(t);
  }
  for (const t of placed.threads) if (!inPool.has(t.id)) threads.push(t);
  const merged = (scope.again ?? []).reduce((f, kept) => (kept.id === ask?.id || f.threads.some((t) => t.reportAsk?.id === kept.id) ? f : ownAskThreadAgain(f, kept, at) ?? f), changed ? { ...file, threads } : file);
  return closeEndedAskThreads(merged, scope, ask ? (holder ? askedOnCard(holder.title) : ASK_OVER.replaced) : ASK_OVER.unasked, at);
}

/**
 * A close that rests on his reaction or his own words, whoever wrote it: his own close or
 * Acknowledge (`by: 'human'`), his Acknowledge the node then filed as Closed and every close of a
 * reaction of his (`reacted`, thread-ack.ts nodePlaced, threads-model.ts ackReaction,
 * held-thread-model.ts), the settled rule's close after he read it in the chat (`settled: 'chat'`,
 * thread-settle.ts), and a session's close quoting his words or covered by his Acknowledge
 * (`onHisWord`, threads-model.ts updateThread). A card he closed so never comes back for the same ask: its place
 * stays on it. Only a close Walnut or a session made with no word of his (an ended task, a
 * superseded or merged card, a day passed, an ask thread with nothing left) hands the ask on.
 * Table: tests/core/org/ask-threads.test.ts. Pure.
 */
export function closedOnHisWord(t: Pick<OrgThread, 'closed'>): boolean {
  const c = t.closed;
  return !!c && (c.by === 'human' || !!c.reacted || c.settled === 'chat' || !!c.onHisWord);
}

/**
 * The close of `t` ended a question asked at `asked` as the user's own act: made by the user, or by a session that gave no reason of its own and quoted words
 * written on the card after that question. Older words say nothing of it, and with a reason the close is the session's: kept as the user's, the task
 * would be refused a question the user never ended. Pure.
 */
export const endedByClose = (t: Pick<OrgThread, 'closed' | 'messages'>, asked: string): boolean => !!t.closed && (t.closed.by === 'human' || !!t.closed.reacted
  || (!t.closed.why && t.messages.some((m) => m.id === t.closed!.quoted?.message && m.at > asked)));

/**
 * The user took back the close of `was`, which rested on the user's word: opened it again by itself, or undid that close. A new line on the card, or an agent,
 * opens it too and takes nothing back: the question it was closed on stays over. So does one of a card a repair put back with that very close on it (OrgThread.putBack). Pure.
 */
export const closeTakenBack = (was: OrgThread, now: OrgThread): boolean => !!was.closed && closedOnHisWord(was) && !now.closed && was.putBack?.closed !== was.closed.at
  && ((now.reopenedByHim ?? '') > was.closed.at || (was.ackUndo?.length ?? 0) > (now.ackUndo?.length ?? 0));

/** His close of `t` stands for the question `ask`: he closed it after it was asked. Asked anew since, with what changed, it opens again. Pure. */
const shutFor = (t: Pick<OrgThread, 'closed'>, ask: Pick<TaskAsk, 'reported'>): boolean => closedOnHisWord(t) && !(ask.reported && ask.reported > t.closed!.at);

/** The thread holding a place that is no longer open, but not by a close on his word (placeOnThreads). */
const placeFreed = (t: OrgThread, id: string): boolean => t.reportAsk?.id === id && (!!t.movedTo || (!!t.closed && !closedOnHisWord(t)));

/**
 * One holder per decision (2026-12-01 review: with the experiment off the place moved to a thread
 * of the task's own, the thread Walnut had opened stayed out of sight still holding it, and turned
 * on again both read as the ask's card): a thread Walnut did not open for it before the one it
 * opened, the first among equals; the others lose the place, and an ask thread left with nothing
 * closes (closeEndedAskThreads). Only one that may take the ask (`takes`) keeps it. The same file
 * when no other holds it. Pure.
 */
function onePlace(file: ThreadsFile, id: string, takes: (t: OrgThread) => boolean, over?: OrgThread): ThreadsFile {
  const holders = file.threads.filter((t) => t.reportAsk?.id === id);
  const able = holders.filter(takes);
  const keep = over ?? able.find((t) => !t.askThread) ?? able[0];
  if (holders.every((t) => t === keep)) return file;
  return { ...file, threads: file.threads.map((t) => (t.reportAsk?.id === id && t !== keep ? withoutPlace(t) : t)) };
}

/** `t`, closed at `shut` for its own matter alone, without the place of the task's question `id`; itself when it is open again. Pure. */
export const placeGivenBack = (t: OrgThread, id: string, shut: string): OrgThread => (t.closed?.at === shut && t.reportAsk?.id === id ? withoutPlace(t) : t);

function freeClosedPlace(file: ThreadsFile, id: string): ThreadsFile {
  if (!file.threads.some((t) => placeFreed(t, id))) return file;
  return { ...file, threads: file.threads.map((t) => (placeFreed(t, id) ? withoutPlace(t) : t)) };
}

/**
 * The thread opened for this decision, its place given back: opened again if Walnut or a session
 * closed it with no word of his; one closed on his word keeps its close and holds the place there
 * (closedOnHisWord). Of two opened for it (a look while the first was away on a merge opened the
 * other, closed since), the open one is its own: the closed one would stand beside it, the question
 * asked twice. Null when it has none. Pure.
 */
function ownAskThreadAgain(file: ThreadsFile, ask: TaskAsk, at: string): ThreadsFile | null {
  const all = file.threads.filter((t) => t.askThread?.id === ask.id && !t.movedTo), own = all.find((t) => !t.closed) ?? all[0];
  if (!own) return null;
  const place = { reportAsk: askPlaceOf(ask, at) }, choosing = { ...ask, choices: place.reportAsk.options };
  // What it says under it now, in place of what the card has from before.
  const { closed: _closed, ...rest } = saysElse(own, choosing) ? sayOnPlace({ ...own, ...place }, choosing, at, at) : own;
  // Opened again, it is Walnut's quiet thread again from now (ask-threads.ts askThreadAsOpened).
  const back: OrgThread = own.closed && !shutFor(own, ask) ? { ...rest, state: 'pending' as const, updatedAt: at, askThread: { ...own.askThread!, at }, ...place } : { ...rest, ...(own.closed ? { closed: own.closed } : {}), ...place };
  return { ...file, threads: file.threads.map((t) => (t === own ? back : t)) };
}

/** The question kept on an ask thread's place, as placeAsk keeps it. */
export function askPlaceWords(ask: TaskAsk): string {
  return ask.ask.replace(/\s+/g, ' ').trim().slice(0, ASK_KEPT_MAX);
}

/** The place of `ask` on a thread: its decision id, when it was put there, and its words then (for the record). Every place is written here. Pure. */
export function askPlaceOf(ask: TaskAsk, at: string): ThreadReportAsk {
  const words = askPlaceWords(ask);
  const options = ask.asked?.yesNo ? choiceShapes([], 'yes_no').map((o) => o.label) : taskAskWords(ask).options;
  return { id: ask.id, ...(ask.also ? { also: ask.also } : {}), at, ...(words ? { ask: words } : {}), ...(ask.asked?.heard ? { heard: true as const } : {}), ...(options?.length ? { options: [...options], ...(ask.several ? { several: true as const } : {}) } : {}), ...(ask.explained !== undefined ? { explained: ask.explained } : {}) };
}

/**
 * `t` as the question its report asked at `since` comes onto it. What he wrote in the chat after that may have been filed here a moment before the
 * question was, with nothing on the card it could stand beside: it is judged now as it would have been then (asked-answer.ts judged). With no such
 * word it read as his answer, and the card did not ask him. Pure.
 */
function withWordsBeside(t: OrgThread, since: string | undefined): OrgThread {
  if (!since) return t;
  const messages = t.messages.map((m) => (m.at > since ? judged(t, m) : m));
  return messages.some((m, i) => m !== t.messages[i]) ? { ...t, messages } : t;
}

/** At most this many questions a place remembers of those before it. */
const PLACE_WAS_MAX = 3;
/** The place `next` where `was` stood: it remembers the questions it takes the place of (ThreadReportAsk.was), each once and none with its own id. Pure. */
function placeAfter(was: ThreadReportAsk | undefined, next: ThreadReportAsk): ThreadReportAsk {
  if (!was) return next;
  const { was: older = [], ...one } = was, all = [one, ...older].filter((p) => p.id !== next.id).slice(0, PLACE_WAS_MAX);
  return all.length ? { ...next, was: all } : next;
}

/**
 * A thread Walnut opened for a decision other than `ask` (ask-threads.ts): the mark names another id,
 * or, asked with no id, its question is not in the very same words. It takes only its own decision. Pure.
 */
export function askThreadOfAnother(t: Pick<OrgThread, 'askThread' | 'reportAsk' | 'title'>, ask: DecisionWords): boolean {
  if (!t.askThread) return false;
  if (ask.id && t.askThread.id.toLowerCase() === ask.id.toLowerCase()) return false;
  return isDecisionId(ask.id) || !askedInWords(t.reportAsk?.ask || t.title, ask.ask);
}

/**
 * The task's ask as the threads compare it: its decision id, and the decision whole as its report asks
 * it when known (`asked`), else its shown words and choices (2026-12-16: a standing ask's item had no
 * choices, so a card asking it word for word read as another decision). Pure.
 */
export function taskAskWords(a: TaskAsk): DecisionWords {
  if (a.asked) return { ...a.asked, id: a.id };
  return { id: a.id, ask: a.ask, ...(a.options?.length ? { options: a.options.map((o) => o.label) } : {}) };
}

function withoutPlace(t: OrgThread): OrgThread {
  if (!t.reportAsk) return t;
  const { reportAsk: _gone, ...rest } = t;
  return rest as OrgThread;
}

/** A card shows the question whose place it holds: threads_one_card, or ask_threads (ask-threads.ts), either one. With neither, the place is kept and says nothing to him. */
export const cardsShowAsks = (): boolean => oneCardNow() || askThreadsNow();

/**
 * The threads as he reads them: the one holding the task's ask now reads needs, with that ask's id,
 * its words as the thread's `ask`, its summary leading with the question, and `heldAsk`; every other
 * thread as stored (2026-11-25, a live walk: a thread's own `ask` of an older decision stayed beside
 * the held ask's new choices and id, so its card asked the old question over the new buttons). One he
 * answered since the task asked reads as stored (his message made it working) until the task asks
 * again. A question he typed in one of its boxes is no answer: while a turn answers it (the status
 * shows no ask then), the card keeps the decision its task's report still asks (held-through-box.ts).
 * With threads_one_card off (one-card.ts) every thread reads as stored: the places are kept, unread.
 * Each question a refused close keeps asking beside that one (sessions/hold-items.ts) is asked on the card that holds it, the same way.
 */
export function withHeldAsk<T extends OrgThread>(task: AskingTask | null | undefined, threads: readonly T[], clock?: ViewClock): Array<T & { heldAsk?: ThreadHeldAsk }> {
  // His snooze reads the time: through the view's clock when it has one (view-clock.ts).
  const snoozed = (t: T) => (clock ? clock.snoozed(t) : snoozedNow(t));
  const on = cardsShowAsks() && placesAskOnThread(task);
  const ask = on ? taskAskNow(task) : null;
  const kept = on ? keptItems(task).filter((i) => !i.snoozedUntil && i.id !== ask?.id) : [];
  if (kept.length) {
    const besides = readWith(task!, { ...task!.user_status!, actions: task!.user_status!.actions!.filter((i) => !kept.includes(i)) });
    return withHeldAsk(besides, threads, clock).map((t) => {
      const item = t.heldAsk || !openNotWaiting(t) || snoozed(t) ? undefined : kept.find((i) => i.id === t.reportAsk?.id);
      return item && !repliedSinceAsk(t, t.reportAsk!.at) ? heldOn(t, askOfItem(item), t.reportAsk!.at) : t;
    });
  }
  if (!ask) {
    // No ask on the status while a turn answers his question from one of a card's boxes: that card
    // keeps the decision its task's report still asks (held-through-box.ts; 2026-12-08 review, C2).
    const reported = on && threads.some((t) => !!t.reportAsk) ? askHereOf(task) : null;
    if (!reported) return [...threads];
    return threads.map((t) => {
      const at = t.reportAsk && askedSince(task, t, reported);
      if (!openNotWaiting(t) || snoozed(t) || !t.reportAsk || repliedSinceAsk(t, at)) return t;
      const kept = askHeldThroughBox(task, t, reported);
      return kept ? heldOn(t, kept, at) : t;
    });
  }
  // A standing ask is placed under its report's decision (standingAskId): its card asks that decision, as the message that put it does
  // (2026-12-28: read as two questions, it was drawn twice), and `heldAsk` names the item, which the page draws the choices from.
  const reported = askHereOf(task), placedId = placedAskId(task!, ask, reported) ?? ask.id, asked = reported?.asked ? { asked: reported.asked } : {};
  // A card keeps that very decision open (a place from before the report's was taken off): it is asked there alone, by its own message.
  const decided = threads.some((t) => t.reportAsk?.id === placedId) ? decisionOn(threads, taskAskWords({ ...ask, id: placedId, ...asked })) : null;
  if (decided && decided.as !== decided.card) return [...threads];
  // He answered it there before the turn that asked it ended: the end moved the status's time and asked nothing anew.
  if (task?.status_report && overThere(threads, { ...ask, id: placedId, reported: askedAtBy(task.status_report) })) return [...threads];
  return threads.map((t) => {
    // Put aside by him (its Snoozed section), it reads as stored: the task's own ask still shows where it lives.
    if (!openNotWaiting(t) || t.reportAsk?.id !== placedId || snoozed(t)) return t;
    const at = statusReportAt(task?.user_status) ?? t.reportAsk?.at;
    return repliedSinceAsk(t, at) ? t : heldOn(t, ask, at, placedId);
  });
}

/** The task as stored now, when what it asks changed since `task` was read; null: it reads the same, or is not stored. */
async function taskSince(task: AskingTask): Promise<AskingTask | null> {
  const cur = await (await import('../task-manager.js')).getTask(task.id).catch(() => null);
  const asks = (t: AskingTask & Partial<Pick<Task, 'result_report'>>) => JSON.stringify([t.phase, t.status, t.user_status, t.status_report, t.result_report]);
  return cur && asks(cur) !== asks(task) ? cur : null;
}

/**
 * One placement for `task`, under the brake of ask-place-brake.ts; true when it changed the threads. The task is read again on both
 * sides of it: changed before, the look starts over; changed while this was written, the newer look may have found nothing to do yet, so
 * it is looked at once more. Held by the brake, it is looked at when the brake lets go.
 */
async function placeFor(task: AskingTask, key: string, place: () => Promise<boolean>): Promise<boolean> {
  const since = await taskSince(task);
  if (since) return await keepAskOnThread(since);
  const wrote = await placeWithin(task.id, key, place, undefined, () => {
    void import('../task-manager.js').then((m) => m.getTask(task.id)).then((t) => keepAskOnThread(t)).catch(() => {});
  });
  const after = wrote ? await taskSince(task) : null;
  if (after) await keepAskOnThread(after);
  return wrote;
}

/**
 * Today's data brought in line (at boot, and when its status is next derived): a task whose shown
 * ask is its current report's, and whose threads hold no place for it, gets the place by the same
 * rule, once per decision; a task whose report asks nothing any more loses its places. Idempotent.
 * Judged again on the task as it is, where it changed since `task` was read (taskSince): a look from before another
 * write must not take back what that write's own look placed. So a status is stored before it is passed here.
 * Never throws; true when it wrote.
 */
export async function keepAskOnThread(task: AskingTask, threads?: readonly OrgThread[]): Promise<boolean> {
  if (!placesAskOnThread(task)) return false;
  // The ask a card took off the report, asked again once that card stopped asking without his
  // answer (ask-taken.ts askAgainIfCardLeft). True: the report changed; its place follows at the next derive.
  if (askTakenOf(task.status_report)) {
    if (await (await import('./ask-beside-ask.js')).backOverChat(task, threads)) return true;
    // What that report says under it first, when the write that puts it on the card failed or was cut off: one he answered meanwhile leaves the report there.
    await (await import('./ask-explained.js')).explainOnCard(task.id, null, { ...(threads ? { threads } : {}) });
    if (await (await import('./ask-taken.js')).askAgainIfCardLeft(task, threads)) {
      // Only older ones his word settled left it, and the report asks its own as before: the status says nothing new then, so no later look would put that one on a card.
      const after = await (await import('../task-manager.js')).getTask(task.id).catch(() => null), asks = reportAskOf(task.status_report);
      if (after && asks && reportAskOf(after.status_report)?.id === asks.id) await keepAskOnThread(readWith(after, task.user_status));
      return true;
    }
  }
  if (await askAgainIfTakenBack(task)) return true;
  const now = taskAskNow(task);
  const here = askHereOf(task), own = !!reportAskOf(task.status_report);
  // One left to another place is his here once the status asks it, by its id.
  const reported = own || (here && now?.id === here.id) ? here : null;
  // A status a step behind its report never places an older decision; none at all clears the places.
  const placedId = placedAskId(task, now, reported);
  // Compared with the threads as its report asks it (taskAskWords), whatever words the status shows.
  const ask = !reported ? null : placedId ? { ...now!, id: placedId, ...(task.status_report?.at ? { reported: askedAtBy(task.status_report) } : {}), ...(reported.since ? { since: reported.since } : {}), ...(reported.asked ? { asked: reported.asked } : {}), ...(reported.explained !== undefined ? { explained: reported.explained } : {}) } : undefined;
  // ask_threads: an asking task whose ask no rule places says why, once (ask-threads.ts askNotPlaced).
  if (!now) askNotPlaced(task.id, null);
  else if (!reported) askNotPlaced(task.id, unplacedWhy(task));
  try {
    const store = await import('./threads-store.js');
    let list = threads;
    const read = async () => (list ??= (await store.readThreads(task.id)).threads);
    // The status says neither (a turn runs, he snoozed it, its report is an older one): a card that holds it keeps it.
    if (here && !reported && (await read()).some((t) => t.reportAsk?.id === here.id)) return false;
    // The report stops asking its decision when a card the task's own session put in needs is that
    // decision, whatever door wrote the card (2026-12-15 replay: its thread_create into needs left the
    // ask standing beside the card), and whatever the status reads now: judged by the report's own
    // question and choices, before any check of the status's shape (2026-12-16, QA, 5 of 27: a
    // standing ask's item had no choices, so even a card asking it word for word stayed a decision of
    // its own beside it). Only a card the task's own session put up (putUpByTask): a lead's leaves the
    // report asking (review 2026-12-15). True: the report changed, its places went with it.
    // Not an ask answered in his place or folded under another task's (askNotHisNow; askNowOnThread
    // holds the same rule for every door, on the task as it is at the write).
    const join = !!reported && !askNotHisNow(task, task.status_report);
    if (join && ownCardAsks(task.id, await read(), task.status_report) && await askNowOnThread(task.id, (t) => putUpByTask(t, task.id))) return true;
    // Over by his act on its card: the report asks it no more, or the task would go on reading Needs you with no card that asks him.
    // Its place goes in this same pass: left to the next one, that would write the card again after everything had settled.
    if (ask && own && join && await offByHisAct(task.id, task.status_report!, ask, await read())) {
      const after = await (await import('../task-manager.js')).getTask(task.id).catch(() => null);
      if (after && !reportAskOf(after.status_report)) await keepAskOnThread(readWith(after, undefined));
      return true;
    }
    if (ask === undefined) {
      if (now) askNotPlaced(task.id, 'status_behind');
      return now || !reported ? false : await (await import('./ask-explained.js')).explainAnswered(task.id, reported, task.status_report!.at, await read());
    }
    // One a thread in needs already carries keeps no place (needsThreadOf): it clears like none.
    const carried = ask && !overThere(await read(), ask) ? needsThreadOf(await read(), taskAskWords(ask)) : null;
    const placed = ask && !carried ? ask : null;
    const placeKey = task.status_report?.at ?? '';
    // ask_threads (ask-threads.ts): the same rule, run on the file as read, says whether anything moves.
    const base = reported ? askScopeOf(task, task.status_report) : await askScopeNow(task, task.status_report);
    const again = base?.kept ? keptItems(task).filter((i) => base.kept!.includes(i.id)).map(askOfItem) : [];
    const kept = base && again.length ? { ...base, again } : base, scope = carried ? askedElsewhere(kept, ask!.id, placeKey, carried.id) : kept;
    if (scope) {
      const file: ThreadsFile = { version: 1, taskId: task.id, threads: [...(await read())] };
      const next = store.askThreadsPlaced(task.id, file, placed, new Date().toISOString(), undefined, scope);
      // Said before the write: a look that starts over there says its own after it.
      if (placed) askNotPlaced(task.id, placeMissing(next.threads, placed.id));
      return next !== file && await placeFor(task, placeKey, () => store.placeTaskAsk(task.id, placed, scope));
    }
    const cur = await read();
    if (placed ? cur.some((t) => t.reportAsk?.id === placed.id && !askThreadOfAnother(t, taskAskWords(placed)) && !answeredPlace(t, placed) && !saysElse(t, placed)) || !askThreadFor(cur, undefined, placed.since, taskAskWords(placed)) : !cur.some((t) => t.reportAsk)) return false;
    return await placeFor(task, placeKey, () => store.placeTaskAsk(task.id, placed));
  } catch (err) {
    rethrowFrozenWrite(err);
    return false;
  }
}

/** askScopeOf, with where the question went when the report leaves it to another task's place (decision_owner): its own card says which. */
export async function askScopeNow(task: Parameters<typeof askScopeOf>[0] & Pick<Task, 'id'>, report: StatusReport | null | undefined): Promise<AskScope | undefined> {
  const scope = askScopeOf(task, report), ref = report?.decision_owner;
  if (!scope || scope.over || !report?.ask_id || !ref || ref.apart) return scope;
  return { ...scope, over: { id: report.ask_id, why: await (await import('../sessions/decision-twins.js')).askedThereNow(task.id, ref), at: report.at } };
}

/**
 * What a completed task asked him is moot: the question of its report (`id`) and each one a refused close kept (sessions/hold-items.ts)
 * off its cards, the ones opened for them closed with that as their reason, but for one that had ended with a reason of its own. The completion is
 * the task's last word: no report comes after it, so what the user wrote before it waits for no answer on such a card. Never throws.
 */
export async function endAskOnCompletion(task: Pick<Task, 'id' | 'org_role' | 'threads_on' | 'status_report' | 'result_report' | 'completed_at'>, id = task.status_report?.ask_id): Promise<boolean> {
  const scope = askScopeOf(task, task.status_report);
  if (!scope) return false;
  const { kept: _kept, ended: ends = [], ...rest } = scope, moot = { why: COMPLETE_CLOSE_WHY, at: new Date().toISOString() };
  // The close itself settles the rest of the hold: a lead's word on it is their reason, a person's close says no more than that the task is done.
  const whole = task.result_report?.owed?.settled, ended = whole && !whole.by?.startsWith('task:') ? ends.filter((e) => e.at !== whole.at || e.why !== whole.note) : ends;
  const left = Object.values(task.result_report?.owed?.ids ?? {}).filter((x) => x !== id && !ended.some((e) => e.id === x));
  const store = await import('./threads-store.js'), last = task.completed_at;
  // One whose question had ended before still has its card open, while an answer on it was unread.
  if (!id && !left.length && !ended.length && !(await store.readThreads(task.id)).threads.some((t) => askThreadAsOpened(t) && !t.closed)) return false;
  return store.placeTaskAsk(task.id, null, { ...rest, ...(last && !(rest.reportAt && rest.reportAt > last) ? { reportAt: last } : {}), ...(id ? { over: { id, ...moot } } : {}), ended: [...ended, ...left.map((x) => ({ id: x, ...moot }))] });
}

/**
 * After a write that placed the task's question `id` (threads-store.ts, both writers): a task completed since that writer
 * read it had its question ended already (endAskOnCompletion), and no later pass looks at a completed task, so the place
 * would stand for good. Ended again here.
 */
export async function endAskPlacedLate(taskId: string, id: string): Promise<void> {
  const task = await (await import('../task-manager.js')).getTask(taskId).catch(() => null);
  if (task?.phase === 'COMPLETE') await endAskOnCompletion(task, id);
}

/**
 * A card of the task changed. No status pass looks at a completed task, so a card opened for its question that stayed open over an unread answer is
 * looked at again here: the user's Acknowledge would leave it at work for good. Any other task's cards are its status pass's. Never throws.
 */
export async function endAskCardsOfCompleted(taskId: string): Promise<void> {
  try {
    const task = await (await import('../task-manager.js')).getTask(taskId);
    if (task?.phase !== 'COMPLETE') return;
    const open = (await (await import('./threads-store.js')).readThreads(taskId)).threads.some((t) => askThreadAsOpened(t) && !t.closed);
    if (open) await endAskOnCompletion(task);
  } catch (err) { rethrowFrozenWrite(err); }
}

/**
 * One of the asks cards took off the report asked again as it was (`back`), and the ones his word or
 * his close settled taken off it (`settled`; `unnamed`: of those, the ones no word of his named); ask-taken.ts
 * askAgainIfCardLeft decides which, in one write that checks the report is still the one they were judged on and, for `back`, asks nothing
 * of its own and still holds it. Throws only what the write throws; true when the report changed.
 */
export async function askTakenBack(taskId: string, was: StatusReport, back: AskTaken | null, settled: readonly AskTaken[] = [], unnamed: readonly AskTaken[] = []): Promise<boolean> {
  if (!back && !settled.length) return false;
  const { updateTaskRaw } = await import('../task-manager.js');
  const { changed } = await updateTaskRaw(taskId, (cur) => {
    const now = cur.status_report;
    // Another report, or this one asking or changed meanwhile: that one stands as it is.
    if (cur.phase === 'COMPLETE' || cur.status === 'done' || !now || now.at !== was.at || !askTakenOf(now) || (back && (asksOwnAsk(now) || !stillTaken(now, back)))) return null;
    const at = new Date().toISOString(), over = { at, by: 'human', note: ASK_OVER.card };
    // What he settled there is off what the task left him at its refused close too (sessions/hold-items.ts).
    const held = settled.filter((t) => !unnamed.includes(t)).reduce<HoldChange>((h, t) => ({ ...h, ...endHeld((h.result_report ?? cur.result_report), { ask: t.ask.ask, id: t.ask.ask_id }, over) }), {});
    return { status_report: takenAskedBack(now, back, settled, at), ...held };
  }, { emitEvent: true, source: 'status-report' });
  return changed;
}
const asksOwnAsk = (r: StatusReport): boolean => asksOwn(r) || saysWhatItAsks(r);

const takeRefusedFor = new Map<string, string>();
/**
 * A take refused as full (ask-taken-report.ts takenFull: the report keeps asking it beside its card)
 * is logged once per task, card and ask, not at every derive that tries the take again (review
 * 2026-12-16); `card` null: no refusal now, so the next one is told again. True when it logged.
 */
export function takeRefusedTold(taskId: string, card: string | null, ask?: string): boolean {
  if (!card) { takeRefusedFor.delete(taskId); return false; }
  const key = `${card}\n${ask ?? ''}`;
  if (takeRefusedFor.get(taskId) === key) return false;
  takeRefusedFor.set(taskId, key);
  if (takeRefusedFor.size > 2000) takeRefusedFor.delete(takeRefusedFor.keys().next().value!);
  log.task.info('task ask: too many questions taken by cards already, this one stays asked on the task beside its card', { taskId, threadId: card });
  return true;
}

/**
 * A status answer on its way to the store (sessions/status-question.ts saveStatusAnswer, before its
 * decision is stamped): when its ask is the decision one of the task's threads already carries in
 * needs, or names one of its cards as the place that asks it (`same_as`), it is stored asking nothing, exactly as if the
 * session had left FOR_USER_ASK out. The report door runs it too, before it keeps an earlier open question (open-ask-kept.ts
 * keepOpenQuestion). Never throws.
 */
export async function askOnNeedsThread(taskId: string, report: StatusReport): Promise<StatusReport> {
  if (report.state !== 'needs' || !report.ask?.trim() || !threadsOnNow()) return report;
  const given = report;
  try {
    const { readThreads } = await import('./threads-store.js');
    // Before stamping: the decision id is the one the session said, if any.
    const file = await readThreads(taskId), threads = file.threads;
    // One of its own cards named as the place that asks it (`same_as`): that card, in whatever words.
    const id = report.same_as && threadIdNow(file, report.same_as.toLowerCase()), card = id ? threads.find((t) => t.id === id && asksHim(t)) : undefined;
    if (card) { const { same_as: _card, ...local } = report; report = local; }
    if (!asksOwn(report)) return given;
    const { getTask } = await import('../task-manager.js');
    const task = await getTask(taskId).catch(() => null);
    if (!card) report = withApart(report, task?.status_report, threads);
    const declared = card ? { id: shownAskId(card) } : readDeclared(report.ask_id, undefined);
    const words = reportWords(report, declared.id);
    const on = card ? { card, as: card } : decisionOn(threads, words), held = on?.card;
    // Said in other words with no id: stored as said, and both show.
    if (!held) return report;
    log.session.info('status answer: its ask is the decision a thread already carries, kept there only', { taskId, threadId: held.id });
    // Remembered as stamped against the report before it (as the caller stamps it), so it is asked
    // again as it was if that card stops asking without his answer (ask-taken.ts).
    // Answered in his place, or folded under another task's ask: the answer keeps its ask, the card takes nothing.
    if (task && askNotHisNow(task, report)) return report;
    const prev = task?.status_report;
    // Full (ask-taken-report.ts TAKEN_MAX): it keeps asking beside the card, two places at worst, never none.
    if (takenFull(prev, words)) { takeRefusedTold(taskId, held.id, report.ask); return report; }
    takeRefusedTold(taskId, null);
    // Kept under the id the card holds when the session named it, so the derive after finds that card (stampedAsCardHolds).
    let asked = stampedAsCardHolds(stampSaidDecision(report, prev), on!.as, declared.id);
    // The id it kept word for word may be one another card had: then this card's question gets a new one (hadByAnother).
    if (card && !declared.id && !asked.ask_said && asked.ask_id && hadByAnother(threads, asked.ask_id, card.id)) asked = { ...asked, ask_id: mintAskId() };
    if (card && !declared.id && asked.ask_id) await markThreadDecision(taskId, card.id, asked.ask_id, 'certain');
    // Found by its words alone: the report holds the id the card does.
    if (!card && !holdsDecisionId(on!.as, declared.id)) asked = underCardsId(asked, on!.as);
    return takenOff(withoutOwnAsk(report), asked, held.id, new Date().toISOString());
  } catch {
    return given;
  }
}

/** What a report that calls its question new is told where it is counted as one asked already (ask-apart.ts newCountedAs). Never throws. */
export async function newCountedNote(taskId: string, given: StatusReport, prev: StatusReport | null | undefined): Promise<string | undefined> {
  if (!readDeclared(given.ask_id, undefined).isNew) return undefined;
  try {
    const [{ sameAsSaid }, { readThreads }] = await Promise.all([import('./asked-answer.js'), import('./threads-store.js')]);
    return sameAsSaid(newCountedAs(given, prev, (await readThreads(taskId)).threads));
  } catch { return undefined; }
}

/** The task's report says the question `q` of card `card`, put as a new one, is not the one it asks in the same words (ask-apart.ts newOnCard). What that read; never throws. */
async function tellApart(taskId: string, card: string, q: AskedOnCard | undefined, since: string | undefined): Promise<'apart' | 'same' | undefined> {
  let is: 'apart' | 'same' | undefined;
  try {
    const { updateTaskRaw } = await import('../task-manager.js');
    await updateTaskRaw(taskId, (cur) => {
      const read = newOnCard(cur.status_report, q, since), next = read && 'apart' in read ? read.apart : undefined;
      is = next ? 'apart' : read && 'same';
      return next && next !== cur.status_report ? { status_report: next } : null;
    }, { emitEvent: true, source: 'status-report' });
  } catch (err) {
    log.task.warn('a card\'s new question was not told apart from the report\'s in the same words', { taskId, threadId: card, error: err instanceof Error ? err.message : String(err) });
  }
  return is;
}

/**
 * Before the write `patch` of card `id`, where it puts a new question: the report is told first, with the id the question will get, which is
 * returned for the write (ThreadDoor.newId); `counted`: it is the report's own. Told only after, a status pass between the two writes (askNowOnThread) joins them by their words.
 */
export async function apartAhead(taskId: string, id: string, patch: ThreadPatch, since: string | undefined): Promise<{ newId?: string; counted?: boolean }> {
  if (patch.decision !== 'new') return {};
  const [{ askPut }, { readThreads }] = await Promise.all([import('./threads-model.js'), import('./threads-store.js')]);
  const t = (await readThreads(taskId)).threads.find((x) => x.id === id), put = t && askPut(patch), askId = mintAskId();
  // The same write sent twice puts none.
  if (!t || !put || putTwice(t, () => put)) return {};
  const is = await tellApart(taskId, id, { id: askId, read: keptRead(put) }, since);
  return is === 'apart' ? { newId: askId } : { counted: is === 'same' };
}

/** A write put the question of card `id` as a new one: told to the report as it stands on the card, before askNowOnThread joins the two. 'same': it is the report's, which its writer is told. Never throws. */
export async function keepApartFromCard(taskId: string, id: string, since: string | undefined): Promise<'apart' | 'same' | undefined> {
  const file = await (await import('./threads-store.js')).readThreads(taskId).catch(() => undefined);
  return tellApart(taskId, id, askedOn(file?.threads.find((x) => x.id === id)), since);
}

/**
 * The other order: a thread of the task was just put in needs (a card line, reply-card-decision.ts
 * applyNeedsCard), and its stored report already asked that decision. The report stops asking it
 * now, not at its next status answer (one may never come), remembering the decision so the same
 * ask later keeps its id; its place goes with it. Its times stay, so the turn's own status answer
 * still replaces it. Also run right after a status answer is stored (sessions/status-question.ts):
 * a line written while that answer was on its way (askOnNeedsThread read the threads before it)
 * meets it there, whichever lands last. Nothing is settled for him here: the decision still waits
 * on him, on the thread that asks it, so none of his words can go unread (sessions/user-spoke.ts).
 * Never throws; true when the report changed.
 */
export async function askNowOnThread(taskId: string, only?: (t: OrgThread) => boolean): Promise<boolean> {
  try {
    const [{ getTask, updateTaskRaw }, store] = await Promise.all([import('../task-manager.js'), import('./threads-store.js')]);
    const task = await getTask(taskId).catch(() => null);
    if (!task || !placesAskOnThread(task) || !asksOwn(task.status_report) || askNotHisNow(task, task.status_report)) return false;
    // `only`: the threads that may take it (keepAskOnThread: a card the task's own session put up).
    const threads = (await store.readThreads(taskId)).threads;
    const on = decisionOn(only ? threads.filter(only) : threads, reportWords(task.status_report, task.status_report.ask_id)), held = on?.card;
    if (!on || !held) return false;
    const was = task.status_report, id = was.ask_id;
    // Found by the same words exactly (needsThreadOf): the card carries the report's decision from now
    // on, under its id, for certain (the one a teammate's fold named, thread-held-decision.ts). One found
    // by the older bare mark (an id given by likeness) is upgraded only when it asks the report's question
    // with its choices word for word: the report's ask_said says nothing about the card (review round 3, R1).
    // Never an id another card had (hadByAnother), nor on a card that asks nothing now: that one keeps its own, and the report
    // leaves the question to it under that id (underCardsId). One left open keeps the id it was asked with: the card's own field is of what the card asks in needs.
    const gives = on.as === held && inNeeds(held) && isDecisionId(id) && !hadByAnother(threads, id, held.id) && (!holdsDecisionId(held, id) || (!holdsDecisionIdCertainly(held, id) && sameDecisionExactly(threadWords(held), reportWords(was, id))));
    const asCard = (r: StatusReport): StatusReport => (gives || holdsDecisionId(on.as, id) ? r : underCardsId(r, on.as));
    let full = false;
    const { changed } = await updateTaskRaw(taskId, (cur) => {
      // Another report came meanwhile: that one is judged when it is stored (status-question.ts runs this again then).
      if (cur.phase === 'COMPLETE' || cur.status === 'done' || cur.status_report?.at !== was.at || cur.status_report?.ask !== was.ask) return null;
      // Answered in his place meanwhile (an answer recorded while the threads were read): nothing is taken.
      if (askNotHisNow(cur, cur.status_report)) return null;
      // Full (ask-taken-report.ts TAKEN_MAX): the report keeps asking it beside the card, two places at worst, never none.
      if (takenFull(cur.status_report, reportWords(cur.status_report, cur.status_report.ask_id))) { full = true; return null; }
      // Asking nothing of its own, stamped as every report is (ask-decision.ts): the decision stays as
      // last_ask, and the ask as it was, asked again if that card stops asking without his answer (ask-taken.ts).
      const asked = asCard(cur.status_report);
      return { status_report: takenOff(stampSaidDecision(withoutOwnAsk(asked), asked), asked, held.id, new Date().toISOString()) };
    }, { emitEvent: true, source: 'status-report' });
    takeRefusedTold(taskId, full ? held.id : null, was.ask);
    if (!changed) return false;
    log.task.info('reply card lines: the task\'s own ask is the decision the line put up, kept on its thread only', { taskId, threadId: held.id });
    if (gives) await markThreadDecision(taskId, held.id, id!, 'certain');
    await store.placeTaskAsk(taskId, null, askedElsewhere(askScopeOf(task, was), was.ask_id, was.at, held.id));
    // What it said under the question goes on the card with it.
    await (await import('./ask-explained.js')).explainOnCard(taskId, was);
    return true;
  } catch {
    return false;
  }
}

/**
 * A card the task's own session put in needs is the decision its report asks (needsThreadOf: its id
 * for certain, or the report's question and choices word for word, as askNowOnThread judges it): the
 * take is due. Pure.
 */
export function ownCardAsks(taskId: string, threads: readonly OrgThread[], report: StatusReport | null | undefined): boolean {
  return asksOwn(report) && !!needsThreadOf(threads.filter((t) => putUpByTask(t, taskId)), reportWords(report, report.ask_id));
}

/** Why a task that asks has no report ask to place (keepAskOnThread): a close's hold, another task's decision, or none. */
function unplacedWhy(task: AskingTask): AskNotPlacedWhy {
  if (task.user_status?.heldAsk) return 'close_hold';
  const r = task.status_report;
  return r?.state === 'needs' && r.ask?.trim() && (r.same_as || r.decision_owner) ? 'another_task' : 'no_report_ask';
}

/** Null when an open thread holds the decision; else why not (his own close keeps it on a closed one). Pure. */
function placeMissing(threads: readonly OrgThread[], id: string): AskNotPlacedWhy | null {
  const holder = threads.find((t) => t.reportAsk?.id === id);
  if (holder && !holder.closed && !holder.movedTo) return null;
  return holder && closedOnHisWord(holder) ? 'closed_by_him' : 'write_failed';
}
