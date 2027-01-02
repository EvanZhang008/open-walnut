/**
 * Setting a task's own line from outside its turn. Each task manages its own line and says what it
 * waits on next; others, such as its VP, can change it.
 *
 * A task writes where it stands at every turn end (its self-report, `task.status_report`, read by
 * user-status.ts as the status's `line`). Its lead, VP or Main, or a person, may change it: the change
 * is stored as the task's report with `by`, and it moves the phase the way the task's own report would
 * (report-phase.ts). The task's next own report replaces it. A Needs you line always names the ask:
 * there is no bare Needs you.
 */
import type { Task } from '../types.js';
import type { DecisionPointer } from '../org/card-pointer.js';
import { userKindVerdict } from '../org/user-kind.js';
import { ASK_KINDS, ASK_MORE_MAX, ASK_OPTIONS_MAX, ASK_OPTIONS_MIN, choiceCountHolds, type AskKind, type AskOption, type StatusLineBy, type StatusReport, type WaitKind } from '../user-status.js';
import { AskOptionsError, readAskOptions } from '../ask-options.js';
import { askSinceStamp, askedKnowing, decisionSinceOf, needsSinceOf, settleCheck, type UserSaid } from './user-spoke.js';
import { answerContextOf, readCloseSaid, readDeclared, stampSaidDecision, type AskOver } from '../ask-decision.js';
import { reportWords } from '../org/card-decision.js';
import { openOwed } from '../peers/structured-reply.js';
import { ANSWERED_THERE, endHeld, heldAfterReport, heldAgain, heldAsks, heldForHim, idBesideHeld, type HoldChange } from './hold-items.js';
import { asksItAgain, askStamped, heardCarried, openQuestion, closeFor, idUnused, keepOpenQuestion, type CloseOf } from '../open-ask-kept.js';
import { placesAskOnThread } from './status-threads.js';
import { SameAskError, answersOf, sameAskReasonOf, askedInWords } from '../same-ask.js';
import { askSnoozeCarried, wordsItemId } from '../action-needed.js';
import { saidOnce } from '../hints/standing-lines.js';
import { closeWhyOf } from '../org/thread-node-close.js';
import { sameDecisionId } from '../org/ask-id-words.js';
import { waitSaid } from '../wait-said.js';
import { withFileLock } from '../../utils/file-lock.js';

export interface ReportChange {
  state: 'needs' | 'working' | 'waiting';
  /** needs: the one thing the user must decide or do. */
  ask?: string;
  /** waiting: on whom or what. */
  waiting_on?: string;
  waiting_kind?: WaitKind;
  /** working (or any state): who does what next. */
  next?: string;
  /** needs: how the user answers (yes_no | single | multi | text), its options and its detail. */
  ask_kind?: AskKind;
  ask_options?: Array<string | AskOption>;
  ask_more?: string;
  /** needs, set by a task (not a person): which of the user's own kinds the ask is, and why (org/user-kind.ts). */
  user_kind?: string;
  user_kind_why?: string;
  /** needs: the user's earlier words user_kind_why rests on, and what they were about (org/user-kind.ts). Never stored. */
  user_kind_words?: string;
  user_kind_about?: string;
  /** Why a question the task asked him before is over, though he did not answer it (open-ask-kept.ts closeOf); led by its id beside a new question (ask-decision.ts readCloseSaid). */
  close_why?: string;
  /** needs: the decision it is (ask-decision.ts): its id, kept in other words, or "new" for another decision. working or waiting, with close_why: the id of the question that is over. */
  ask_id?: string;
  /** needs, the same decision: what is really new about it (a fact, an option, a deadline). */
  ask_new?: string;
  /** needs: the existing task that owns this same decision, or the card (`th-…`) or open letter (`lt-…`) that asks it. Walnut stores a pointer, not another ask.
   *  Or the request (`rq-…`) the task handed a node above it to put before the user: stored as a wait on it (handed-asks.ts). */
  same_as?: string;
  /** needs: why it asks what a task in its tree already asks the user (same-ask.ts). Never stored. */
  same_ask_reason?: string;
  /** Set by a task over the task's ask after the user wrote there: his words, passed back (user-spoke.ts). Never stored. */
  user_words?: string;
}

export class ReportChangeError extends Error {
  constructor(message: string, readonly code = 'bad_request', readonly status = 400) {
    super(message);
    this.name = 'ReportChangeError';
  }
}

const WAIT_KINDS: readonly WaitKind[] = ['task', 'time', 'machine', 'outside', 'own', 'you', 'lead', 'other'];
const MAX = 300;
const text = (v: unknown): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new ReportChangeError('ask, waiting_on and next are strings');
  const t = v.replace(/\s+/g, ' ').trim();
  if (t.length > MAX) throw new ReportChangeError(`ask, waiting_on and next are at most ${MAX} characters`);
  return t || undefined;
};

/** The change as a report, checked. Pure. */
export function reportOfChange(raw: unknown, by: StatusLineBy, byName: string | undefined, nowMs: number): StatusReport {
  const c = (raw ?? {}) as Record<string, unknown>;
  if (c.state !== 'needs' && c.state !== 'working' && c.state !== 'waiting') {
    throw new ReportChangeError('report.state must be one of: needs, working, waiting');
  }
  const kind = c.waiting_kind;
  if (kind !== undefined && !(typeof kind === 'string' && (WAIT_KINDS as readonly string[]).includes(kind))) {
    throw new ReportChangeError(`report.waiting_kind must be one of: ${WAIT_KINDS.join(', ')}`);
  }
  const ask = text(c.ask);
  const waitingOn = text(c.waiting_on);
  const next = text(c.next);
  // The one field for "over, and why" (org/thread-node-close.ts): of the question the report before asked, never of one asked now.
  const said = saidDecisionOf(c), ends = typeof c.close_why === 'string' ? readCloseSaid(c.close_why) : undefined;
  const closeWhy = c.close_why === undefined ? undefined : closeWhyOf(ends?.close_why ?? c.close_why);
  // Which one: led by its id, or `ask_id` of a report that asks nothing itself.
  const closes = ends?.close_ask ?? (c.state !== 'needs' && !readDeclared(said.ask_id, undefined).isNew ? said.ask_id : undefined);
  // It ends a question he has not answered: with no reason he would only see it gone.
  if (closeWhy === '') throw new ReportChangeError('report.close_why is empty: say in one line why the question is over.');
  // Needs you always carries a concrete ask, so the line shows what is actually being waited on.
  if (c.state === 'needs' && (!ask || ask.length < 3)) throw new ReportChangeError('report.state needs takes the concrete ask: what the user must decide or do');
  if (c.state === 'waiting' && !waitingOn) throw new ReportChangeError('report.state waiting takes waiting_on: on whom or what it waits');
  const shape = c.state === 'needs' ? askShapeOf(c) : {};
  // A Needs you a task or lead puts on the user names which of their kinds it is, as a letter does
  // (org/user-kind.ts); a person's own line is never asked. The task's own turn-end report is judged
  // in readStatusReport (an ask with no kind reads as a report to its lead).
  let own: { kind: string; why: string } | undefined;
  if (c.state === 'needs' && by !== 'human') {
    const verdict = userKindVerdict({ ...c, subject: ask });
    if (!verdict.ok) throw new ReportChangeError(verdict.message.replace(/^Not sent to the user:/, 'Not put on the user:'), 'user_kind', 409);
    own = { kind: verdict.kind, why: verdict.why };
  }
  const at = new Date(nowMs).toISOString();
  return {
    state: c.state,
    ...(ask && c.state === 'needs' ? { ask } : {}),
    ...(own ? { ask_own: own } : {}),
    ...(c.state === 'needs' && typeof c.same_as === 'string' && c.same_as.trim()
      ? /^rq-[0-9a-f]{12}$/i.test(c.same_as.trim()) ? { same_as_request: c.same_as.trim().toLowerCase() } : { same_as: c.same_as.trim() } : {}),
    ...(waitingOn && c.state === 'waiting' ? waitOf(waitingOn, kind as WaitKind | undefined) : {}),
    ...(next ? { next } : {}),
    ...(closeWhy !== undefined ? { close_why: closeWhy } : {}),
    ...(closeWhy !== undefined && closes ? { close_ask: closes } : {}),
    ...shape,
    ...(c.state === 'needs' ? said : {}),
    // The session's own ask outlives its turn-end summaries while it asks that decision (own-ask-write.ts).
    ...(c.state === 'needs' && by === 'self' ? { ask_by_self: true as const } : {}),
    at, turn_ended_at: at,
    // The session's own write of any state stands over the status answer of the turn it was written in (own-ask-write.ts).
    ...(by === 'self' ? { own_write_at: at } : {}),
    ...(by !== 'self' ? { by, ...(byName ? { by_name: byName.slice(0, 120) } : {}) } : {}),
    // `by` comes from the route's own caller resolution (setTaskReport: human only with no caller
    // header), never from the body, so a person's line records the primary; a body's source_host is never read.
    ...(by === 'human' ? { source_host: 'local' as const } : {}),
  };
}

/** What it waits on, its kind read off its first word as a status answer's is (wait-said.ts), where the caller names no other. */
function waitOf(words: string, given: WaitKind | undefined): Pick<StatusReport, 'waiting_on' | 'waiting_kind'> {
  const { kind, on } = waitSaid(words);
  if (given && kind !== given) return { waiting_on: words, waiting_kind: given };
  return { waiting_on: on, ...(kind ? { waiting_kind: kind } : {}) };
}

/** What the caller said of the decision (ask-decision.ts): the id it keeps, or "new", and a new fact. */
function saidDecisionOf(c: Record<string, unknown>): Pick<StatusReport, 'ask_id' | 'ask_new'> {
  const id = c.ask_id;
  if (id !== undefined && id !== null && typeof id !== 'string') throw new ReportChangeError('report.ask_id is a string: the decision id the task asks, or "new"');
  const fact = text(c.ask_new);
  return { ...(typeof id === 'string' && id.trim() ? { ask_id: id.trim() } : {}), ...(fact ? { ask_new: fact } : {}) };
}

/** The ask's answer shape from a change, checked: a choice takes 1 to ASK_OPTIONS_MAX options (choiceCountHolds; a
 *  multi with one is a single: one button), yes_no and text none. */
function askShapeOf(c: Record<string, unknown>): Pick<StatusReport, 'ask_kind' | 'ask_options' | 'ask_more'> {
  const given = c.ask_kind;
  if (given !== undefined && !(typeof given === 'string' && (ASK_KINDS as readonly string[]).includes(given))) {
    throw new ReportChangeError(`report.ask_kind must be one of: ${ASK_KINDS.join(', ')}`);
  }
  let options: AskOption[];
  // The one reader of a choice's options (ask-options.ts), the thread's too.
  try { options = readAskOptions(c.ask_options, 'report.ask_options'); } catch (err) {
    if (err instanceof AskOptionsError) throw new ReportChangeError(err.message);
    throw err;
  }
  const choice = given === 'single' || given === 'multi';
  if (choice && !choiceCountHolds(options.length)) {
    throw new ReportChangeError(`report.ask_kind ${given} takes ${ASK_OPTIONS_MIN} to ${ASK_OPTIONS_MAX} ask_options`);
  }
  // Several to pick from with one: that one is the only button, a single choice.
  const kind = given === 'multi' && options.length === 1 ? 'single' : given;
  if (!choice && options.length) throw new ReportChangeError('report.ask_options go only with ask_kind single or multi');
  const more = c.ask_more;
  if (more !== undefined && more !== null && typeof more !== 'string') throw new ReportChangeError('report.ask_more is a string');
  const detail = typeof more === 'string' ? more.trim() : '';
  if (detail.length > ASK_MORE_MAX) throw new ReportChangeError(`report.ask_more is at most ${ASK_MORE_MAX} characters`);
  return {
    ...(kind ? { ask_kind: kind as AskKind } : {}),
    ...(choice ? { ask_options: options } : {}),
    ...(detail ? { ask_more: detail } : {}),
  };
}

/** Who sets a report: a resolved caller task (with the session it called from), or a session
 *  caller Walnut could not resolve (`unknown`: never stored as a person). */
export type ReportSetter = { taskId: string; title?: string; sessionId?: string } | { unknown: true };

/**
 * Store the change as the task's report and move its phase as its own report would. `setter`: the
 * caller's task (its id, title and session), an unresolved session caller, or null for a person;
 * the task's own session is `self`.
 */
export async function setTaskReport(
  taskId: string, raw: unknown, setter: ReportSetter | null, nowMs = Date.now(),
): Promise<{ task: Task; phase: string | null; userSaid?: UserSaid; ask_kept?: string }> {
  // Words it cites as his are in his record (org/cited-words.ts), read before any lock.
  if (setter && 'taskId' in setter && (raw as ReportChange | null)?.state === 'needs') {
    const c = raw as ReportChange & Record<string, unknown>;
    const refusal = await (await import('../org/cited-words.js')).citedWordsNotHis(taskId, setter.taskId, { kind: c.user_kind ?? c.userKind, words: c.user_kind_words ?? c.userKindWords });
    if (refusal) throw new ReportChangeError(refusal.replace(/^Not sent to the user:/, 'Not put on the user:'), 'user_kind', 409);
  }
  if ((raw as ReportChange | null)?.same_as) {
    const { WALNUT_HOME } = await import('../../constants.js');
    // Two tasks referencing each other must recheck under the same lock, not both pass on stale reads.
    return withFileLock(`${WALNUT_HOME}/cache/decision-owner.json`, async () => saveTaskReport(taskId, raw, setter, nowMs));
  }
  return saveTaskReport(taskId, raw, setter, nowMs);
}

/**
 * Mark the report's pointer to `place`, a card or a letter, as told at `toldAt` (sessions/card-answered.ts,
 * sessions/letter-answered.ts), or with
 * `undo` take that very mark off again (the send failed), under the task's lock. `answered` false: the place ended with no
 * answer of his, so his question is still open (hold-items.ts). False when the
 * report points there no more, or the mark is not this one's to set or take. Quiet.
 */
export async function markCardAnswerTold(taskId: string, place: string, toldAt: string, undo = false, answered = true): Promise<boolean> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const marked = await updateTaskRaw(taskId, (cur) => {
    const r = cur.status_report;
    const held = r?.decision_owner;
    if (!r || !held || (held.thread ?? held.letter) !== place || (undo ? held.told_at !== toldAt : !!held.told_at)) return null;
    const { told_at: _was, unanswered: _not, ...pointer } = held;
    // How a letter ended is no answer of his by itself: its question ends with the task's next report (heldWith).
    return { status_report: { ...r, decision_owner: { ...pointer, ...(undo ? {} : { told_at: toldAt, ...(answered ? {} : { unanswered: true as const }) }) } }, ...(held.thread && answered ? heldTold(cur, r, toldAt, undo) : {}) };
  }, { push: false, source: 'card-answered' });
  return marked.changed;
}

/** The task was told at `toldAt` what he answered where its report left its question: that question is off its hold (hold-items.ts), and on it again with `undo`, when the word never reached the task. */
const heldTold = (cur: Pick<Task, 'result_report'>, r: StatusReport, toldAt: string, undo: boolean): HoldChange =>
  (undo ? heldAgain(cur.result_report, (e) => e.at === toldAt) : endHeld(cur.result_report, { ask: r.ask, id: r.ask_id }, { at: toldAt, by: 'human', note: ANSWERED_THERE }));

/**
 * Put `to` where the report's pointer stands as `from` (sessions/owner-answered.ts), under the task's lock.
 * False when it is another pointer by now. Read by the status sync: it may take the task's own ask off him, or put it back.
 */
export async function movePointer(taskId: string, from: DecisionPointer, to: DecisionPointer): Promise<boolean> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const was = JSON.stringify(from);
  if (was === JSON.stringify(to)) return false;
  const moved = await updateTaskRaw(taskId, (cur) => {
    const r = cur.status_report;
    if (!r?.decision_owner || JSON.stringify(r.decision_owner) !== was) return null;
    const told = to.told_at ?? from.told_at;
    return { status_report: { ...r, same_as: to.taskId, decision_owner: to }, ...(told && !to.unanswered && to.told_at !== from.told_at ? heldTold(cur, r, told, !to.told_at) : {}) };
  }, { push: false, emitEvent: true, source: 'card-answered' });
  return moved.changed;
}

/**
 * The question of a task's report ends by his answer on another card, or is asked again as it was once he takes that answer
 * back (sessions/decision-twins.ts): `next` of the report as it stands under the task's lock, null when it has no such question
 * by now. True when it was written.
 */
export async function changeReportAsk(taskId: string, next: (r: StatusReport) => StatusReport | null): Promise<boolean> {
  const [{ updateTaskRaw }, { withTakenCarried }] = await Promise.all([import('../task-manager.js'), import('../org/ask-taken-report.js')]);
  const { changed } = await updateTaskRaw(taskId, (cur) => {
    const r = cur.status_report, report = r && cur.phase !== 'COMPLETE' && cur.status !== 'done' ? next(r) : null;
    return report ? { status_report: withTakenCarried(report, r), ...heldAfterReport(cur.result_report, r, report, false) } : null;
  }, { emitEvent: true, source: 'status-report' });
  return changed;
}

/** What the task's hold of now becomes with the report `next` in place of `prev` (hold-items.ts heldAfterReport), for the write that stores it. */
export async function heldWith(task: Task, prev: StatusReport | null | undefined, over?: EndsBeside): Promise<(cur: Pick<Task, 'result_report'>, next: StatusReport) => HoldChange> {
  if (!openOwed(task.result_report)) return () => ({});
  const { answeredWhereLeft } = await import('../decision-owner.js');
  const answered = await answeredWhereLeft(task, prev);
  return (cur, next) => {
    const h = heldAfterReport(cur.result_report, prev, next, answered);
    return over ? { ...h, ...endHeld(h.result_report ?? cur.result_report, over.q, over.end) } : h;
  };
}

/** A question that waited beside the report's own, on the report or in the hold of a refused close, over by its task's word (open-ask-kept.ts closeOf): off both. */
export interface EndsBeside { q: { id: string; ask: string }; end: { at: string; by: string; note: string }; over: AskOver }
export function endsBeside(said: StatusReport, close: CloseOf, by: string): EndsBeside | undefined {
  const { at } = said, why = closeWhyOf(said.close_why);
  return close.beside && { q: close.beside, end: { at, by, note: why }, over: { why, by, at } };
}

/** What a report is told of the question `id` it left standing (`card`: beside the one it asks, on that card, which `how` ends it on): how to end it. */
const askKeptLine = (ask: string, id: string | undefined, own: boolean, card?: string, how?: string): string =>
  `${own ? 'Your' : 'Its'} question still waits on the user, who has not answered it: "${ask.slice(0, 120)}"${card !== undefined ? `, ${card ? `on card ${card}, ` : ''}beside the new one` : ''}. Over? ${card ? how : `Send a working or waiting report with ${id ? `ask_id ${id} and ` : ''}close_why (one line he reads on its card)`}.${card !== undefined && id ? ` The new one is that question in other words? Send this report again with ask_id ${id}: he is asked once.` : ''}`;

/** The same once the session read it whole of that question: that it waits still. */
const keptShort = (id: string | undefined, own: boolean): string => `${own ? 'Your' : 'Its'} question${id ? ` (${id})` : ''} still waits on the user.`;

const asReportError = (err: unknown): never => { throw err instanceof SameAskError ? new ReportChangeError(err.message, err.code, err.status) : err; };

async function saveTaskReport(
  taskId: string, raw: unknown, setter: ReportSetter | null, nowMs: number,
): Promise<{ task: Task; phase: string | null; userSaid?: UserSaid; ask_kept?: string }> {
  const { getTask, updateTask, updateTaskRaw } = await import('../task-manager.js');
  const found = await getTask(taskId).catch(() => null);
  if (!found) throw new ReportChangeError(`task ${taskId} not found`, 'not_found', 404);
  let task = found;
  if (task.phase === 'COMPLETE' || task.status === 'done') throw new ReportChangeError('the task is complete: reopen it first', 'conflict', 409);
  const known = setter && 'taskId' in setter ? setter : null;
  const by: StatusLineBy = !setter ? 'human' : !known ? 'unknown' : known.taskId === task.id ? 'self' : `task:${known.taskId}`;
  /** An ask its tree asks already, or one he answered, is refused (same-ask.ts); `names`: the decision id the caller said. */
  const refuseAsked = async (report: StatusReport, names: string | undefined): Promise<boolean | void> => {
    const { refuseSameAsk } = await import('../same-ask-tree.js');
    return refuseSameAsk(task.id, report.ask, 'report', raw as Record<string, unknown>, { ...answerContextOf(report, task.due_date), ...(names ? { names } : {}) }, known?.taskId).catch(asReportError);
  };
  /**
   * `r` as asked knowing his words, where no door found an answer in them: words to a question the report asked till now leave it there until the
   * task reads them, so the reason the task gives says it knows them. Null: none such.
   * `untold`: no door told the task of them yet, so it is told them first (ask-repeat.ts refuseOverWords).
   */
  const knowingHis = async (r: StatusReport, untold = false): Promise<StatusReport | null> => {
    const was = task.status_report;
    if (by === 'human' || r.state !== 'needs' || !r.ask?.trim() || r.decision_owner) return null;
    // One the session says is new has an id made for this try alone: its words find what he wrote, and what the task has replied to is of the earlier one.
    const isNew = !!readDeclared(given.ask_id, undefined).isNew, q = reportWords(r, isNew ? undefined : r.ask_id);
    const his = await (await import('../org/thread-report-ask.js')).hisWordsTo(task.id, q, openQuestion(was) && was.ask_id === r.ask_id ? decisionSinceOf(was) : null);
    return his && (!isNew || his.waits) && (r.ask_distinct || (untold && await (await import('../ask-repeat.js')).refuseOverWords(task.id, 'report', q, his, known?.taskId).catch(asReportError))) ? askedKnowing(r, his.at) : null;
  };
  let given = reportOfChange(raw, by, known && by !== 'self' ? known.title : undefined, nowMs);
  // One it asked before, named by its id: that one is what it asks (org/ask-named-again.ts).
  const again = by === 'human' ? null : await (await import('../org/ask-named-again.js')).askNamedAgain(task.id, given);
  if (again) {
    if (again.answered && !sameAskReasonOf(raw as Record<string, unknown>)) throw new ReportChangeError('The user already answered this, in the chat after you asked it: his words are in your conversation. Act on them. To ask it all the same, send this again.', 'same_ask', 409);
    given = again.said;
    task = await getTask(task.id);
  }
  // A question of the task's that its close_why ends: named, or the only one. Several and none named, or an id nobody knows: nothing is written.
  const close = await closeFor(task, given, task.status_report);
  if (close.line && !close.stored) throw new ReportChangeError(close.line, 'close_which', 409);
  let parsed = given;
  // Its ask is one it handed a node above it (handed-asks.ts): a wait on that node.
  if (parsed.same_as_request) {
    const { handedAsksOf, handedReport } = await import('../handed-asks.js');
    parsed = handedReport(parsed, by === 'self' ? await handedAsksOf(task.id) : []);
    if (parsed.state === 'needs') throw new ReportChangeError('same_as names no request this task handed a node above it in the last 12 hours.', 'same_ask', 409);
  }
  // It names a card of its own that he answered: told his answer, and nothing is stored, unless it says why it asks all the same.
  const { answeredOnNamed, refuseAnsweredOnNamed } = await import('../ask-repeat.js');
  const answered = parsed.same_as && placesAskOnThread(task) ? await answeredOnNamed(task.id, parsed, task.status_report) : null;
  if (answered) {
    if (!sameAskReasonOf(raw as Record<string, unknown>)) await refuseAnsweredOnNamed(answered, known?.taskId).catch(asReportError);
    const { same_as: _answered, ...asked } = parsed;
    parsed = asked;
  }
  // A reason given for asking it anyway is the session saying it is another decision: its cards and the fold keep it apart too.
  if (parsed.ask && by !== 'human' && !parsed.same_as && sameAskReasonOf(raw as Record<string, unknown>)) parsed = { ...parsed, ask_distinct: true };
  // A card of its own threads, named or asking it already: that card's decision alone (org/thread-report-ask.ts askOnNeedsThread).
  if (parsed.same_as || (by !== 'human' && placesAskOnThread(task))) {
    const asks = parsed = heardCarried(parsed, task.status_report);
    parsed = await (await import('../org/thread-report-ask.js')).askOnNeedsThread(task.id, parsed);
    // Not named as that card's: one he answered already is told his answer, whichever card has it.
    const heard = !asks.same_as && asks.ask && !parsed.ask ? await refuseAsked(stampSaidDecision(asks, task.status_report, { answered: answersOf(task) }), asks.ask_id) : false;
    // Asked all the same, knowing his words: the card that waits to answer them asks nothing, so the question stays the report's.
    // But for one that names another question in the very words of the one it asks him now: that one stands as it is.
    if (heard) { if (!(asks.ask_id && openQuestion(task.status_report) && askedInWords(asks.ask, task.status_report.ask) && !asksItAgain(asks, task.status_report))) parsed = askedKnowing(asks); }
    else if (asks.ask && !parsed.ask && !asks.same_as) parsed = await knowingHis(stampSaidDecision(asks, task.status_report, { answered: answersOf(task) }), true) ?? parsed;
  }
  if (parsed.same_as) {
    const { listTasks } = await import('../task-manager.js');
    const { bindDecisionOwnerNow, unboundReason } = await import('../decision-owner.js');
    const all = await listTasks();
    const bound = await bindDecisionOwnerNow(task, parsed, all);
    if (!bound) throw new ReportChangeError(await unboundReason(task, parsed.same_as, all), 'same_ask', 409);
    parsed = bound;
  }
  // A decision it names by its id, which a card of a task above or below asks him already, waits behind that card (decision-twins.ts).
  else if (by === 'self') parsed = await (await import('./decision-twins.js')).pointedAtTwin(task, parsed, readDeclared(parsed.ask_id, undefined).id, await (await import('../task-manager.js')).taskStoreSnapshot(), raw as Record<string, unknown>);
  // The writer's session comes from the resolved caller only, never from the request body.
  const { session_id: _fromBody, ...rest } = parsed;
  const sid = known?.sessionId?.trim();
  // A question he has not answered outlives a report that asks nothing (open-ask-kept.ts).
  const prev = task.status_report;
  const closer = known ? `task:${known.taskId}` : 'agent';
  const countedAs = await (await import('../org/thread-report-ask.js')).newCountedNote(task.id, given, prev);
  const open = await keepOpenQuestion(task, given, close.last ? rest : { ...rest, close_why: undefined }, prev, closer);
  const changed: StatusReport = sid ? { ...open.report, session_id: sid } : open.report;
  const needsSince = needsSinceOf(changed, task.status_report);
  // The decision it asks: the one it names by its id or puts in its very words, one a refused close keeps too (hold-items.ts) or a card that asks it no more, else a new one (ask-decision.ts).
  const decided: StatusReport = askStamped(needsSince ? { ...changed, needs_since: needsSince } : changed, prev, { ...open, answered: answersOf(task) }, open.kept ? undefined : idBesideHeld(task, changed) ?? await (await import('../org/thread-report-ask.js')).idOnItsCard(task.id, changed));
  // When that decision began to be asked: the user's words for it must follow (user-spoke.ts).
  const askSince = askSinceStamp(decided, task.status_report);
  let report: StatusReport = askSince ? { ...decided, ask_since: askSince } : decided;
  // Another task taking the ask off the user's Needs you (any line but the same ask) reads his words
  // in the task first, and passes back any he wrote since it asked (user-spoke.ts).
  let userSaid: UserSaid | undefined;
  if (known && by.startsWith('task:')) {
    const { openAskOf } = await import('./ask-answer.js');
    const open = openAskOf(task);
    // Only the same words leave his ask as it was: a reworded ask is checked against what he wrote
    // there too (the decision id only keeps it from being news, ask-decision.ts).
    // Only a report or chat ask is the report's to take off; a choice, prompt or letter stays where it lives.
    if ('ask' in open && (open.where === 'report' || open.where === 'chat') && !(report.state === 'needs' && askedInWords(report.ask, open.ask))) {
      const { listTasks } = await import('../task-manager.js');
      const userWords = typeof (raw as ReportChange | null)?.user_words === 'string' ? (raw as ReportChange).user_words : undefined;
      const check = await settleCheck(task, known.taskId, userWords, 'changed', await listTasks().catch(() => []));
      if (check?.refusal) throw new ReportChangeError(check.refusal, 'user_spoke_since', 409);
      userSaid = check?.said;
    }
  }
  // A Needs you its tree already asks the user is not put on them twice (same-ask.ts); a person's own line is never asked.
  // Nor one kept from the report before: it passed these when it was asked.
  let untold = false;
  if (report.state === 'needs' && by !== 'human' && !report.decision_owner && !open.kept) {
    // Its own question word for word is that decision, as if it had said the id (open-ask-kept.ts asksItAgain).
    const heard = await refuseAsked(report, rest.ask_id ?? (asksItAgain(given, prev) ? report.ask_id : undefined));
    if (heard) report = askedKnowing(report);
    untold = !heard;
  }
  report = await knowingHis(report, untold) ?? report;
  // The ask a card took off the stored report goes on with this one while it asks nothing itself,
  // his own too; `task.status_report` is what this one was made from (org/ask-taken-report.ts withTakenCarried).
  const { withoutAnswered, withoutTaken, withTakenCarried } = await import('../org/ask-taken-report.js');
  const over = endsBeside(given, close, closer), held = await heldWith(task, prev, over);
  // It asks another question while his answer to the last one is owed: that one waits beside it (org/ask-beside-ask.ts).
  const { cardForBeside, endsOn, keptBeside } = await import('../org/ask-beside-ask.js');
  const another = open.beside && !sameDecisionId(report.ask_id, prev!.ask_id), beside = another ? keptBeside(task, report, prev!) : null, stored = beside ?? report;
  await updateTaskRaw(task.id, (cur) => ({ status_report: withoutAnswered(withoutTaken(withTakenCarried(stored, cur.status_report, task.status_report), over?.q.id, over?.over), answersOf(cur)), ...askSnoozeCarried(cur, report), ...held(cur, stored) }), { emitEvent: true, source: 'report-set' });
  const card = beside ? await cardForBeside(task, prev!) : undefined;
  // The question of one of its cards: what this report says under it goes on that card (org/ask-explained.ts).
  await (await import('../org/ask-explained.js')).explainOnCard(task.id, task.status_report, { counted: !!countedAs });
  // The line that an earlier place did not hold (status-question.ts) is over: this one does.
  if (report.decision_owner && sid) (await import('./status-riding.js')).unrideLine(sid, `same-as:${task.id}`);
  // The phase follows as the task's own report would move it (report-phase.ts), written as the
  // deliberate change it is (a lead or a person set it), so a parked task moves too. Not inside a
  // running turn: that turn's own report decides.
  const { phaseForReport, reportNeedsEvidence } = await import('./report-phase.js');
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const rec = task.session_id ? await getSessionByClaudeId(task.session_id).catch(() => null) : null;
  let phase: string | null = null;
  if (rec?.process_status !== 'running' && !rec?.pendingPermission) {
    let next = phaseForReport(report, task, rec?.process_status === 'idle', 'unknown');
    if (next === 'WAITING' && reportNeedsEvidence(report, task)) {
      const { outsideWaitEvidence } = await import('./outside-wait.js');
      next = phaseForReport(report, task, rec?.process_status === 'idle', !!(await outsideWaitEvidence(task).catch(() => null)));
    }
    // A task that asks the user stays Needs you, whatever a session's or lead's report waits on
    // (user-ask-park.ts); a person's own report (no setter) parks it as he says.
    const { asksUserFresh } = await import('../user-ask-park.js');
    if (next === 'WAITING' && setter && await asksUserFresh(task, { report })) next = task.org_role ? null : 'NEED_ACTION';
    if (next && next !== task.phase) {
      // Only from the phase read above: a turn that started since, or a close, is the newer word, and
      // the answer says where the task really is.
      phase = (await updateTask(task.id, { phase: next }, { source: 'api', ifPhase: task.phase, byReport: report, ...(setter ? {} : { byPerson: true }) })).task.phase;
    }
  }
  const { log } = await import('../../logging/index.js');
  log.task.info('task report set', { taskId: task.id, by, state: report.state, phase });
  // What it asks beside, or left standing, by the id that ends it; with none of those, one a refused close asks still.
  const now = (await getTask(task.id).catch(() => task)) ?? task, self = by === 'self';
  const waits = open.kept || beside || (another && heldForHim(task.result_report, prev!)) ? prev! : report.ask ? undefined : heldAsks(now.status_report, now.result_report)[0];
  const how = card && waits ? await endsOn(task.id, card, waits.ask_id!) : undefined;
  const whole = waits && (!close.line || close.over) ? askKeptLine(waits.ask!, waits.ask_id, self, another ? card ?? '' : undefined, how) : undefined;
  // The same question waits through many reports: how to end it is said once (hints/standing-lines.ts), and to a session that tried to and did not.
  const kept = !whole || another || given.close_why ? whole : await saidOnce(sid, 'ask-kept', waits!.ask_id ?? wordsItemId(waits!.ask!), whole, keptShort(waits!.ask_id, self));
  const lines = [by === 'human' ? undefined : await idUnused(now, given, report, prev), countedAs, close.line, kept].filter(Boolean);
  return { task: now, phase, ...(userSaid ? { userSaid } : {}), ...(lines.length ? { ask_kept: lines.join(' ') } : {}) };
}
