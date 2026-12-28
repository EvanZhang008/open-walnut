/**
 * Setting a task's own line from outside its turn (2026-10-31, the user: "each task shoud be giving
 * the what is waiting next other like vp can chaneg it but each task mange it self").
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
import { choiceShapes } from '../org/ask-card.js';
import { ASK_KINDS, ASK_MORE_MAX, ASK_OPTIONS_MAX, ASK_OPTIONS_MIN, choiceCountHolds, type AskKind, type AskOption, type StatusLineBy, type StatusReport, type WaitKind } from '../user-status.js';
import { AskOptionsError, readAskOptions } from '../ask-options.js';
import { askSinceStamp, needsSinceOf, settleCheck, type UserSaid } from './user-spoke.js';
import { readDeclared } from '../ask-decision.js';
import { askFactsOf, askStamped, leavesQuestion, withOpenQuestion } from '../open-ask-kept.js';
import { askSnoozeCarried } from '../action-needed.js';
import { closeWhyOf } from '../org/thread-node-close.js';
import { withFileLock } from '../../utils/file-lock.js';
import type { CardFace, DoorRead } from '../org/card-whole.js';
import type { AskReadMark } from '../org/ask-read-mark.js';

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
  /** working or waiting: why the question its report asked him is over, though he did not answer it (open-ask-kept.ts). */
  close_why?: string;
  /** needs: the decision it is (ask-decision.ts): its id, kept in other words, or "new" for another decision. */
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
  // The one field for "over, and why" (org/thread-node-close.ts), on a report that asks nothing: a question asked now ends the one before it.
  if (c.close_why !== undefined && c.state === 'needs') throw new ReportChangeError('report.close_why ends the question the report before asked: it goes with working or waiting. A new question replaces the old one by itself.');
  const closeWhy = c.close_why === undefined ? undefined : closeWhyOf(c.close_why);
  // It ends a question he has not answered: with no reason he would only see it gone.
  if (closeWhy === '') throw new ReportChangeError('report.close_why is empty: say in one line why the question is over.');
  // Needs you always carries a concrete ask (2026-10-31, the user: "u need to show what are actually waiting").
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
    ...(waitingOn && c.state === 'waiting' ? { waiting_on: waitingOn } : {}),
    ...(kind && c.state === 'waiting' ? { waiting_kind: kind as WaitKind } : {}),
    ...(next ? { next } : {}),
    ...(closeWhy !== undefined ? { close_why: closeWhy } : {}),
    ...shape,
    ...(c.state === 'needs' ? saidDecisionOf(c) : {}),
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
): Promise<{ task: Task; phase: string | null; userSaid?: UserSaid; ask_kept?: string; to_fix?: string }> {
  // Words it cites as his are in his record (org/cited-words.ts), read before any lock.
  if (setter && 'taskId' in setter && (raw as ReportChange | null)?.state === 'needs') {
    const c = raw as ReportChange & Record<string, unknown>;
    const refusal = await (await import('../org/cited-words.js')).citedWordsNotHis(taskId, setter.taskId, { kind: c.user_kind ?? c.userKind, words: c.user_kind_words ?? c.userKindWords });
    if (refusal) throw new ReportChangeError(refusal.replace(/^Not sent to the user:/, 'Not put on the user:'), 'user_kind', 409);
  }
  // Read by meaning before any lock (org/card-whole.ts): a person's own line is never asked.
  const read = setter ? await readReportCard(taskId, raw, nowMs) : null;
  // What the card leaves unsaid is told on the answer; the write went as given.
  const answered = <T extends object>(out: T): T & { to_fix?: string } => (read?.gap ? { ...out, to_fix: `The report is set; ${read.gap}` } : out);
  if ((raw as ReportChange | null)?.same_as) {
    const { WALNUT_HOME } = await import('../../constants.js');
    // Two tasks referencing each other must recheck under the same lock, not both pass on stale reads.
    return withFileLock(`${WALNUT_HOME}/cache/decision-owner.json`, async () => answered(await saveTaskReport(taskId, raw, setter, nowMs, read)));
  }
  return answered(await saveTaskReport(taskId, raw, setter, nowMs, read));
}

/** The ask's card as he reads it: its task's title, the ask, ask_more and the buttons. The one builder, the door's and the later read's (org/card-owed.ts). Pure. */
export function reportFace(title: string, r: Pick<StatusReport, 'ask' | 'ask_more' | 'ask_kind' | 'ask_options'>): CardFace {
  return { title, question: r.ask, summary: r.ask_more, buttons: choiceShapes(r.ask_options, r.ask_kind) };
}

/**
 * Keep the card read `mark` (org/ask-read-mark.ts, org/card-owed.ts) with the task's ask, under the
 * task's lock, while the ask is still the one read (a new one since is its own door's). Quiet.
 */
export async function keepReportRead(taskId: string, mark: AskReadMark): Promise<void> {
  const [{ updateTaskRaw }, { wholeSig }] = await Promise.all([import('../task-manager.js'), import('../org/card-whole.js')]);
  await updateTaskRaw(taskId, (cur) => {
    const r = cur.status_report;
    return reportIsDoorCard(r) && wholeSig(reportFace(cur.title, r)) === mark.sig ? { status_report: { ...r, ask_read: mark } } : null;
  }, { push: false, source: 'card-owed' });
}

/**
 * Mark the report's pointer to `place`, a card or a letter, as told at `toldAt` (sessions/card-answered.ts,
 * sessions/letter-answered.ts), or with
 * `undo` take that very mark off again (the send failed), under the task's lock. False when the
 * report points there no more, or the mark is not this one's to set or take. Quiet.
 */
export async function markCardAnswerTold(taskId: string, place: string, toldAt: string, undo = false): Promise<boolean> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const marked = await updateTaskRaw(taskId, (cur) => {
    const r = cur.status_report;
    const held = r?.decision_owner;
    if (!r || !held || (held.thread ?? held.letter) !== place || (undo ? held.told_at !== toldAt : !!held.told_at)) return null;
    const { told_at: _was, ...pointer } = held;
    return { status_report: { ...r, decision_owner: { ...pointer, ...(undo ? {} : { told_at: toldAt }) } } };
  }, { push: false, source: 'card-answered' });
  return marked.changed;
}

/**
 * Put `to` where the report's pointer stands as `from` (sessions/owner-reask.ts), under the task's lock.
 * False when it is another pointer by now. Read by the status sync: it may take the task's own ask off him, or put it back.
 */
export async function movePointer(taskId: string, from: DecisionPointer, to: DecisionPointer): Promise<boolean> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const was = JSON.stringify(from);
  if (was === JSON.stringify(to)) return false;
  const moved = await updateTaskRaw(taskId, (cur) => {
    const r = cur.status_report;
    return r?.decision_owner && JSON.stringify(r.decision_owner) === was ? { status_report: { ...r, same_as: to.taskId, decision_owner: to } } : null;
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
    return report ? { status_report: withTakenCarried(report, r) } : null;
  }, { emitEvent: true, source: 'status-report' });
  return changed;
}

/** A report whose ask a call set (this file), not a person and not a turn end's own words: the card its door read. Pure. */
export function reportIsDoorCard(r: StatusReport | null | undefined): r is StatusReport & { ask: string } {
  return !!r && r.state === 'needs' && !!r.ask?.trim() && (r.ask_by_self === true || (!!r.by && r.by !== 'human'));
}

/**
 * The reads of a Needs you a call puts on the user (org/card-whole.ts readCardAtDoor): his card shows
 * the task's title, the ask, ask_more and the buttons, and nothing else. A step that sends words in his
 * name without them is refused; what the card leaves unsaid is told. Read once the field checks pass (a change they refuse is refused by the write itself); no answer from the model lets it go.
 */
async function readReportCard(taskId: string, raw: unknown, nowMs: number): Promise<DoorRead | null> {
  if ((raw as ReportChange | null)?.state !== 'needs') return null;
  const { readCardAtDoor, cardWholeOn } = await import('../org/card-whole.js');
  // Off (experiment threads_card_whole): nothing is read, as before.
  if (!(await cardWholeOn())) return null;
  let shown: StatusReport;
  try { shown = reportOfChange(raw, 'unknown', undefined, nowMs); } catch { return null; }
  const { getTask } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  if (!task) return null;
  // The kind it names, as checked (shown.ask_own), asks for the words read (org/card-kind-read.ts).
  const read = await readCardAtDoor(reportFace(task.title, shown), 'report', task.id, task.id, shown.ask_own ? { claim: { kind: shown.ask_own.kind } } : {});
  if (read.refusal) throw new ReportChangeError(read.refusal, 'not_on_card', 409);
  return read;
}

/** What a report that asks nothing is told of the question it left standing: how to end it. */
const askKeptLine = (ask: string, own: boolean): string =>
  `${own ? 'Your' : 'Its'} question still waits on the user, who has not answered it: "${ask.slice(0, 120)}". Over? Send this report again with close_why (one line he reads on its card), or ask the new question that replaces it.`;

async function saveTaskReport(
  taskId: string, raw: unknown, setter: ReportSetter | null, nowMs: number, read: DoorRead | null = null,
): Promise<{ task: Task; phase: string | null; userSaid?: UserSaid; ask_kept?: string }> {
  const { getTask, updateTask, updateTaskRaw } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  if (!task) throw new ReportChangeError(`task ${taskId} not found`, 'not_found', 404);
  if (task.phase === 'COMPLETE' || task.status === 'done') throw new ReportChangeError('the task is complete: reopen it first', 'conflict', 409);
  const known = setter && 'taskId' in setter ? setter : null;
  const by: StatusLineBy = !setter ? 'human' : !known ? 'unknown' : known.taskId === task.id ? 'self' : `task:${known.taskId}`;
  let parsed = reportOfChange(raw, by, known && by !== 'self' ? known.title : undefined, nowMs);
  // Its ask is one it handed a node above it (handed-asks.ts): a wait on that node.
  if (parsed.same_as_request) {
    const { handedAsksOf, handedReport } = await import('../handed-asks.js');
    parsed = handedReport(parsed, by === 'self' ? await handedAsksOf(task.id) : []);
    if (parsed.state === 'needs') throw new ReportChangeError('same_as names no request this task handed a node above it in the last 12 hours.', 'same_ask', 409);
  }
  // A card of its own threads: that card's decision alone (org/thread-report-ask.ts askOnNeedsThread).
  if (parsed.same_as) parsed = await (await import('../org/thread-report-ask.js')).askOnNeedsThread(task.id, parsed);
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
  const facts = leavesQuestion(rest, prev) ? await askFactsOf(task, prev) : {};
  const open = withOpenQuestion(rest, prev, facts, known ? `task:${known.taskId}` : 'agent', rest.at);
  const changed: StatusReport = sid ? { ...open.report, session_id: sid } : open.report;
  const needsSince = needsSinceOf(changed, task.status_report);
  // The decision it asks keeps its id across rewordings, unless the caller says it is new (ask-decision.ts).
  const decided: StatusReport = askStamped(needsSince ? { ...changed, needs_since: needsSince } : changed, prev, open);
  // When that decision began to be asked: the user's words for it must follow (user-spoke.ts).
  const askSince = askSinceStamp(decided, task.status_report);
  let report: StatusReport = askSince ? { ...decided, ask_since: askSince } : decided;
  // Another task taking the ask off the user's Needs you (any line but the same ask) reads his words
  // in the task first, and passes back any he wrote since it asked (user-spoke.ts).
  let userSaid: UserSaid | undefined;
  if (known && by.startsWith('task:')) {
    const { openAskOf } = await import('./ask-answer.js');
    const { askKey } = await import('../same-ask.js');
    const open = openAskOf(task);
    // Only the same words leave his ask as it was: a reworded ask is checked against what he wrote
    // there too (the decision id only keeps it from being news, ask-decision.ts).
    // Only a report or chat ask is the report's to take off; a choice, prompt or letter stays where it lives.
    if ('ask' in open && (open.where === 'report' || open.where === 'chat') && !(report.state === 'needs' && askKey(report.ask) === askKey(open.ask))) {
      const { listTasks } = await import('../task-manager.js');
      const userWords = typeof (raw as ReportChange | null)?.user_words === 'string' ? (raw as ReportChange).user_words : undefined;
      const check = await settleCheck(task, known.taskId, userWords, 'changed', await listTasks().catch(() => []));
      if (check?.refusal) throw new ReportChangeError(check.refusal, 'user_spoke_since', 409);
      userSaid = check?.said;
    }
  }
  // A Needs you its tree already asks the user is not put on them twice (same-ask.ts); a person's own line is never asked.
  // Nor one kept from the report before: it passed these when it was asked.
  if (report.state === 'needs' && by !== 'human' && !report.decision_owner && !open.kept) {
    const { refuseSameAsk } = await import('../same-ask-tree.js');
    const { SameAskError, answerContextOf } = await import('../same-ask.js');
    const { reportDecision } = await import('../ask-decision.js');
    await refuseSameAsk(task.id, report.ask, 'report', raw as Record<string, unknown>, [], { ...reportDecision(report, task.due_date), ...answerContextOf(report) }, undefined, known?.taskId).catch((err) => {
      throw err instanceof SameAskError ? new ReportChangeError(err.message, err.code, err.status) : err;
    });
    // Nor beside a card of its own that waits on him, unless it says which of the two it is (org/own-card-asks.ts).
    const beside = await (await import('../org/own-card-asks.js')).refuseBesideOwnCard(task.id, report, raw as Record<string, unknown>, known?.taskId);
    if (beside) throw new ReportChangeError(beside, 'same_ask', 409);
    // A reason given for asking it anyway is the session saying it is another decision: the fold keeps it apart too.
    const { sameAskReasonOf } = await import('../same-ask.js');
    if (sameAskReasonOf(raw as Record<string, unknown>)) report = { ...report, ask_distinct: true };
  }
  // The read its card got at the door, kept with the ask (org/ask-read-mark.ts); none: owed one, read soon (org/card-owed.ts).
  if (read?.mark && report.state === 'needs') report = { ...report, ask_read: read.mark };
  // The ask a card took off the stored report goes on with this one while it asks nothing itself,
  // his own too; `task.status_report` is what this one was made from (org/ask-taken-report.ts withTakenCarried).
  const { withTakenCarried } = await import('../org/ask-taken-report.js');
  await updateTaskRaw(task.id, (cur) => ({ status_report: withTakenCarried(report, cur.status_report, task.status_report), ...askSnoozeCarried(cur, report) }), { emitEvent: true, source: 'report-set' });
  // The question of one of its cards: what this report says under it goes on that card (org/ask-explained.ts).
  await (await import('../org/ask-explained.js')).explainOnCard(task.id, task.status_report);
  // The line that an earlier place did not hold (status-question.ts) is over: this one does.
  if (report.decision_owner && sid) (await import('./status-riding.js')).unrideLine(sid, `same-as:${task.id}`);
  if (read?.owed && report.state === 'needs') void import('../org/card-owed.js').then((m) => m.afterDoorWrite('report', task.id, read));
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
  return { task: (await getTask(task.id).catch(() => task)) ?? task, phase, ...(userSaid ? { userSaid } : {}), ...(open.kept ? { ask_kept: askKeptLine(prev!.ask!, by === 'self') } : {}) };
}
