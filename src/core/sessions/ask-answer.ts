/**
 * A lead, VP or Main answers a task's question to the user in the user's place (task_send
 * `answers_ask`). Without it, a question decided for the user and only written into the asker's record
 * would leave the asker in Needs you with it.
 *
 * Before the send: the caller must stand above the asking task (a task it is under, its lead or VP,
 * Main, or the person), and the task must hold an ask of the user now; the message is led by one
 * Walnut line telling the asker its ask was answered and taken off the user's list (the one time
 * it is told). After the send: the answer is recorded on the asker (Task.ask_answered), so the shown
 * status (same-ask.ts answeredAbove) is no longer Needs you while it asks the same, whatever its
 * next report repeats.
 *
 * An answer never starts work the task is not doing: a message to a task whose session has stopped
 * would wake it, and it could change files or arm triggers nobody asked for. Only an open task whose session's CLI is alive takes
 * the answer as a message (`answerReach`); a COMPLETE task, or one with no session running, has it
 * recorded and taken off the user's Needs you, and nothing more: work there needs a task_start.
 *
 * An answer in the user's place never goes against what the user already wrote in that task unseen,
 * since it could contradict a direct instruction: the answering task is shown the user's words there,
 * and any written after the ask appeared refuse the answer until it passes them back in user_words
 * (user-spoke.ts).
 */
import { taskIsOpen, tasksByIdOf } from '../task-tree-index.js';
import { log } from '../../logging/index.js';
import { needsUsersWords } from '../approval-kinds.js';
import { settlerFor, SettleError, type SettledVia } from './ask-settle.js';
import { asksPerson } from '../approvals/ask-me.js';
import { ambiguousIdMessage, matchIdRef, missingIdMessage } from '../../lib/id-ref.js';
import type { SessionRecord, Task } from '../types.js';
import type { StatusReport } from '../user-status.js';
import { isLiveSessionStatus } from '../routines/session-target.js';
import { briefTeam } from '../user-status.js';
import { decisionSinceOf, settleCheck, usersWordsLine, verifyUsersWords, type UsersWordsCheck, type UserSaid } from './user-spoke.js';
import { answerContextOf, besideAsks, reportDecision } from '../ask-decision.js';
import { sameDecisionId } from '../org/ask-id-words.js';
import { looseTaken, withoutTaken } from '../org/ask-taken-report.js';
import { answerFor, answersOf, answersToDecision, askAnswerLine, keptAnswers, recordOfAsk, type AskAnswer, type SameAskFold, askedInWords, exactWords } from '../same-ask.js';
import { awaitsUserDecision } from '../human-inbox/open-decision.js';
import { openOwed } from '../peers/structured-reply.js';
import { holdKind, holdNeedsUsersWords, OWED_KIND_UNKNOWN } from './owed-kind.js';
import { switchingFrom } from './switch-flight.js';
import { isSupersededSession } from './engine-switch-marker.js';
import { asksBeside, endHeld, heldAgain, heldItems, sameHeld, type HeldQuestion, type HoldChange } from './hold-items.js';

export class AskAnswerError extends Error {
  constructor(readonly code: 'not_above' | 'no_open_ask' | 'which_ask' | 'user_words' | 'user_spoke_since' | 'bad_request' | 'human_approval' | 'not_confirmed', message: string, readonly status = 409) {
    super(message);
    this.name = 'AskAnswerError';
  }
}

/**
 * Where an ask the user's Needs you shows lives, so an answer in his place settles it there:
 *  - `report`: the session's own question, its status report (FOR_USER line);
 *  - `chat`: an org node's own question, folded into its chat (user-status.ts asOrgNode);
 *  - `choice`: a Board choice, answered on its Board (boards/board-choice-answer.ts);
 *  - `prompt`: a prompt open in its session: an AskUserQuestion is answered, any other tool's
 *    prompt is denied with the answer as its message (a grant stays the person's);
 *  - `letter`: an open decision letter, answered (or settled) in the inbox with its own checks.
 * Every source of a Needs you line is placed here or named as no question
 * (tests/core/sessions/answers-ask-every-need-ratchet.test.ts).
 */
export type AskWhere = 'report' | 'chat' | 'choice' | 'prompt' | 'letter';

export type OpenAsk = { ask: string; where: AskWhere; choice?: { board: string; id: string } } | { none: string };

/**
 * The question to the user this task shows now, and where it lives, or why there is none to
 * answer here: an ask shown on another task (a fold) is answered there, where the user sees it.
 */
export function openAskOf(t: Pick<Task, 'user_status' | 'status_report'>): OpenAsk {
  const us = t.user_status;
  if (us?.sameAsk) return { none: `its ask shows on "${us.sameAsk.title}" (${us.sameAsk.id}), which asks the user the same: answer that ${us.sameAsk.letter ? 'letter' : 'task'}` };
  if (us?.state === 'needs' && us.ask) {
    if (us.source === 'session') return { ask: us.ask, where: 'report' };
    if (us.source === 'choice') return us.choice ? { ask: us.ask, where: 'choice', choice: { ...us.choice } } : { none: 'its Board choice names no Board: answer it on the Board (board_get)' };
    if (us.source === 'prompt') return { ask: us.ask, where: 'prompt' };
    if (us.source === 'letter') return { ask: us.ask, where: 'letter' };
    if (us.source === 'error') return { none: `its Needs you is a failure only the user can clear ("${us.ask.slice(0, 160)}"), not a question: once it is fixed, retry it (task_restart)` };
    // Only a person answers an approval (approvals-v1.ts personOnly): no lead says yes in his place.
    if (us.source === 'approval') return { none: `its Needs you is an approval ("${us.ask.slice(0, 160)}"): only the user approves it, on its row or its card` };
  }
  // An org node's own question, folded into its chat: settled where it lives (its report, a choice, a prompt, a letter).
  if (us?.state === 'waiting' && us.kind === 'you' && us.chatAsk) {
    const from = us.chatAskFrom;
    if (from === 'choice') return us.choice ? { ask: us.chatAsk, where: 'choice', choice: { ...us.choice } } : { none: 'its Board choice names no Board: answer it on the Board (board_get)' };
    return { ask: us.chatAsk, where: from ?? 'chat' };
  }
  const r = t.status_report;
  if (r?.state === 'needs' && r.ask && (us?.snoozed?.ask || us?.answeredFor || us?.transient || us?.state === 'working')) return { ask: r.ask, where: 'report' };
  if (us?.toRead) return { none: 'it asks nothing: it has a result for the user to read (complete it with task_complete once it is done)' };
  return { none: 'it asks the user nothing now' };
}

/**
 * A COMPLETE task reads Done, so its ask is the one its last report still asked, if any: answered,
 * it is recorded (a reopened task asking it again stays off Needs you), and never delivered.
 */
function finishedAskOf(t: Pick<Task, 'status_report'>): OpenAsk {
  const r = t.status_report;
  if (r?.state === 'needs' && r.ask) return { ask: r.ask, where: 'report' };
  return { none: 'it is complete and asks the user nothing (a message would reopen it; task_start it only if it must work again)' };
}

/**
 * When the ask shown was put to the user: the decision's own start for a report's ask (ask_since),
 * a letter's sending; null when Walnut keeps no time for it (a Board choice), so his words of the
 * last week count (user-spoke.ts verifyUsersWords).
 */
async function askPutAt(target: Task, where: AskWhere, asked: StatusReport | null | undefined): Promise<string | null> {
  if (where === 'letter') {
    try {
      const { openLettersNow } = await import('../human-inbox/store.js');
      const letters = await openLettersNow();
      const letter = letters.filter((l) => awaitsUserDecision(l) && l.sender?.taskId === target.id)
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      return letter ? new Date(letter.createdAt).toISOString() : null;
    } catch {
      return null;
    }
  }
  if (where === 'choice') return null;
  return decisionSinceOf(asked);
}

/** Whether `caller` stands above `target`: a task it is under, Main, or an open lead or VP whose team holds it (a closed one leads nothing). Pure. */
export function standsAbove(caller: Task, target: Task, everything: readonly Task[]): boolean {
  if (caller.id === target.id) return false;
  if (caller.org_role === 'main') return true;
  const byId = tasksByIdOf(everything);
  let cur = target.parent_task_id ? byId.get(target.parent_task_id) : undefined;
  for (let hops = 0; cur && hops < 12 && cur.id !== target.id; hops++) {
    if (cur.id === caller.id) return true;
    cur = cur.parent_task_id ? byId.get(cur.parent_task_id) : undefined;
  }
  return caller.org_role === 'lead' && taskIsOpen(caller) && briefTeam(caller, everything).some((t) => t.id === target.id);
}

/** Whether an answer for the user may be delivered as a message, or why it is only recorded. */
export type AnswerReach = { wakes: true } | { wakes: false; why: 'complete' | 'stopped' };

/**
 * Whether an answer for the user reaches the asking task as a message: only an open task with a
 * session whose CLI is alive (running or idle), so no answer ever resumes a stopped session or
 * reopens a finished task. The explicit ways to have it act on the answer: task_start, or `force`
 * with a reason (which leads the message, and reopens a COMPLETE task). Pure.
 */
export function answerReach(
  task: Pick<Task, 'phase'>,
  sessions: ReadonlyArray<Pick<SessionRecord, 'process_status' | 'archived'> & { claudeSessionId?: string }>,
  opts: { force?: boolean } = {},
): AnswerReach {
  if (opts.force === true) return { wakes: true };
  if (task.phase === 'COMPLETE') return { wakes: false, why: 'complete' };
  return sessions.some(runsOrMoves) ? { wakes: true } : { wakes: false, why: 'stopped' };
}

/** A live session, or one its task is leaving for the next now: what comes for it is held and goes on with the task (switch-flight.ts). */
function runsOrMoves(s: Pick<SessionRecord, 'process_status' | 'archived'> & { claudeSessionId?: string }): boolean {
  return (!s.archived && isLiveSessionStatus(s.process_status)) || (!!s.claudeSessionId && switchingFrom(s.claudeSessionId) !== undefined);
}

/** The one live session an answer was checked against, and its stop fence when it was checked. */
export interface LiveDelivery { sid: string; stopFence: string | null }

/** The answer's session was no longer the live one it was checked against when its row was stored. */
export class AnswerNotLiveError extends Error {
  constructor(readonly sid: string) { super(`session ${sid.slice(0, 8)} no longer takes the answer live`); this.name = 'AnswerNotLiveError'; }
}

/** The gate's check, read again where the row is stored (sendMessageToSession's stillWanted, stopFence). */
export async function liveDelivery(sid: string): Promise<LiveDelivery> {
  const { sessionStops } = await import('./session-stop.js');
  // The stop a switch or a move waits for is no word on the answer (switch-stop.ts).
  return { sid, stopFence: switchingFrom(sid) !== undefined ? (await sessionStops.lastStop(sid))?.id ?? null : await sessionStops.fence(sid) };
}

/** The send options that keep an answer from going into a session that stopped since it was checked. */
export async function liveSendGuard(live: LiveDelivery): Promise<{ stopFence: string | null; stillWanted: () => boolean }> {
  const { getSessionByClaudeIdSync } = await import('../session-tracker.js');
  return {
    // A Stop confirmed after the check supersedes the row (enqueueMessage, and the runner's dispatch).
    stopFence: live.stopFence,
    // Read synchronously right before the row is stored: no await between it and the write.
    stillWanted: () => {
      const rec = getSessionByClaudeIdSync(live.sid);
      // Replaced since the check: the send went on to the session that took over (engine-switch.ts activeSessionFor).
      return !!rec && (runsOrMoves(rec) || isSupersededSession(rec));
    },
  };
}

/** Whether a send failed only because its session was no longer live (nothing was queued). */
export async function notDeliveredLive(err: unknown): Promise<boolean> {
  if (err instanceof AnswerNotLiveError) return true;
  const { SendNoLongerWantedError } = await import('../session-message-queue.js');
  const { isSessionStopSuperseded } = await import('./session-stop.js');
  return err instanceof SendNoLongerWantedError || isSessionStopSuperseded(err);
}

/**
 * The question an answer is to, and the report that asks it (`asked`): one that waits beside the task's own is asked by the report kept
 * for it (hold-items.ts asksBeside: on the report, or by the hold of a refused close). A task may ask several, and the one its status shows is only the newest: where more than one waits
 * in its report and none is named (`named`, its id) the answer is refused with the list, for an answer to one never settles another. One on a card is
 * answered there, so it is none of them. `picked`: when that question was put to him, for one that is not simply what the task shows.
 */
function askMeant(target: Task, open: OpenAsk, named: string | undefined): { open: OpenAsk; asked: StatusReport | null | undefined; picked?: { since: string | null } } {
  const own = target.status_report, reads = 'ask' in open && (open.where === 'report' || open.where === 'chat');
  if (!named && 'ask' in open && !reads) return { open, asked: own };
  // What a refused close left him is on show in its own words: a question it keeps, or a thing under no id.
  const held = target.user_status?.heldAsk && 'ask' in open ? open.ask : undefined, its = asksBeside(own, target.result_report);
  const left = held === undefined ? undefined : its.find((q) => q.ask === held) ?? { ...own, ask: held, ask_id: undefined } as StatusReport;
  // Under a prompt, a letter or another thing that shows first, its report's question waits still, and its id names it. One shown on another task is answered there.
  const under = !!named && !reads && !target.user_status?.sameAsk && (target.user_status?.state === 'needs' || !!target.user_status?.chatAsk);
  const asks = left ?? (own?.state === 'needs' && own.ask ? own : undefined), shown = (reads || under) && asks ? [{ ...asks, thread: '' }] : [];
  // A finished task, or an Org node (it asks on its Threads), has its one question here.
  const beside = target.phase === 'COMPLETE' || target.org_role ? [] : [...besideAsks(own).filter((q) => !!q.thread), ...its.filter((q) => q !== left).map((q) => ({ ...q, thread: '' }))].filter((q) => !!q.ask_id);
  // One answered already waits no more: it is answered anew only where it is alone, or by its id.
  const waits = (q: StatusReport): boolean => !answerFor(answersOf(target), q.ask, Date.now(), answerContextOf(q, target.due_date));
  const here = [...shown.filter(waits), ...beside.filter((q) => !q.thread)], all = [...shown, ...beside];
  const list = (qs: typeof all): string => qs.map((q) => `${q.ask_id ?? 'no id'} "${oneLine(q.ask ?? '', 120)}"${q.thread ? ` (on its card ${q.thread})` : ''}`).join('; ');
  const hit = named ? all.find((q) => sameDecisionId(q.ask_id, named)) : here.length ? here[0] : 'none' in open && beside.length === 1 ? beside[0] : undefined;
  if (named && !hit) throw new AskAnswerError('no_open_ask', `Not sent: "${target.title}" (${target.id}) asks the user no question ${named.slice(0, 40)} now.${all.length ? ` It asks him: ${list(all)}.` : ''}`);
  if (!named && here.length > 1) throw new AskAnswerError('which_ask', `Not sent: "${target.title}" (${target.id}) asks the user more than one question: ${list(here)}. Send it again with ask_id, the id of the one you answer.`);
  if (!hit) return { open, asked: own };
  if (hit === shown[0]) return { open: named ? { ...(reads ? open : { where: 'report' as const }), ask: hit.ask! } as OpenAsk : open, asked: left?.ask_id ? left : own, ...(named ? { picked: { since: decisionSinceOf(hit) } } : {}) };
  if (hit.thread) throw new AskAnswerError('no_open_ask', `Not sent: ${hit.ask_id} waits on the user on card ${hit.thread} of "${target.title}" (${target.id}). Tell the task your decision in a plain message; it closes that card with close_why.`);
  return { open: { ask: hit.ask!, where: 'report' }, asked: hit, picked: { since: decisionSinceOf(hit) } };
}

/** The decision the answered ask carries (ask-decision.ts), recorded on the answer: its id and key. */
function decisionOfAsk(target: Task, r: StatusReport | null | undefined, ask: string): Pick<AskAnswer, 'askId' | 'decisionKey'> {
  if (r?.state !== 'needs' || !askedInWords(r.ask, ask)) return {};
  const d = reportDecision(r, target.due_date);
  return d ? { askId: d.id, decisionKey: d.key } : {};
}

export interface PreparedAnswer {
  /** Walnut's line that leads the answer: the one time the asker is told. */
  line: string;
  /** The asking task, as the answer found it. */
  target: Pick<Task, 'id' | 'title' | 'phase'>;
  /** What the user wrote in it, shown to the task that answers (user-spoke.ts); absent for the person's own answer. */
  userSaid?: UserSaid;
  /** Record it on the asker once the message is queued. */
  commit: () => Promise<void>;
  /** Where the ask lives (openAskOf). */
  where: AskWhere;
  /** For an ask that lives outside the task's report (a Board choice, a prompt, a letter): settle it
   *  there instead of sending a message (ask-settle.ts). */
  settle?: () => Promise<SettledVia>;
}

/**
 * Check an `answers_ask` send and shape its text. `callerTaskId` null = a person (their own answer).
 * `targetTaskId` is the task the message goes to (with in_reply_to, the request's asker).
 * `callerSessionId`: the resolved caller session's id (never a request field), kept on the answer.
 */
export async function prepareAskAnswer(
  callerTaskId: string | null, targetTaskId: string | undefined, text: string, userWords?: string,
  callerSessionId?: string, opts: { withdraw?: boolean; /** The question it answers, by its id. */ askId?: string } = {},
): Promise<PreparedAnswer> {
  if (!targetTaskId) throw new AskAnswerError('bad_request', 'answers_ask needs a task to answer: name it in `to` (or answer its request)', 400);
  const { listTasks, updateTaskRaw } = await import('../task-manager.js');
  const everything = await listTasks();
  // The whole id wins over a prefix (src/lib/id-ref.ts); a prefix only when it names one task.
  const matches = matchIdRef(everything, targetTaskId);
  if (matches.length > 1) throw new AskAnswerError('bad_request', ambiguousIdMessage(targetTaskId, matches), 400);
  const target = matches[0];
  if (!target) throw new AskAnswerError('bad_request', missingIdMessage(targetTaskId), 404);
  const caller = callerTaskId ? everything.find((t) => t.id === callerTaskId) : undefined;
  if (callerTaskId && (!caller || !standsAbove(caller, target, everything))) {
    throw new AskAnswerError('not_above',
      `Not sent: answers_ask answers a task's question to the user in the user's place, which only a task it is under, its lead or VP, or Main does; "${target.title}" (${target.id}) is not below you. `
      + 'Send it without answers_ask, or tell the task that leads it.');
  }
  const { open, asked, picked } = askMeant(target, target.phase === 'COMPLETE' ? finishedAskOf(target) : openAskOf(target), opts.askId);
  if ('none' in open) {
    throw new AskAnswerError('no_open_ask', `Not sent: "${target.title}" (${target.id}) has no ask to answer here: ${open.none}. Or send it without answers_ask.`);
  }
  const { ask, where } = open;
  // An ask of a kind only the user approves (an outward send, spending, credentials...) is answered in
  // their place only on their own words (2026-11-04 review: Main could otherwise approve a spend).
  // The Approvals switch settles none of these kinds since 2026-11-17 (approval-kinds.ts, the same
  // list the prompt's approvals-off line reads): an outward step stays his whatever it says.
  // The kind is the report's: it says what the ask approves only for the report's own ask (or an org
  // node's, from its report); a choice, prompt or letter carries its own checks where it is settled.
  // A prompt over a report that still asks keeps the report's kind (the prompt shows first, user-status.ts).
  const kind = where === 'report' || where === 'chat' || (where === 'prompt' && asked?.state === 'needs')
    ? asked?.ask_own?.kind : undefined;
  const askMe = await asksPerson();
  const words = (userWords ?? '').replace(/\s+/g, ' ').trim();
  // The user's words are checked in Walnut's own record, written after the ask, however short: a
  // minimum length would refuse a valid one-word or mistyped reply and leave the ask in Needs you.
  // Found, they go to the task with the answer; not found, the refusal says what to do.
  let usersWords: Extract<UsersWordsCheck, { ok: true }> | undefined;
  // A close hold this answer settles (answeredHold) is judged by its own kind (owed-kind.ts): one only
  // the user decides, or one written before kinds were kept that names none, needs the user's words
  // written since it was put to the user.
  const hold = openOwed(target.result_report);
  const decision = decisionOfAsk(target, asked, ask);
  const heldKind = hold && heldItems(hold, questionOf({ ask, ...decision })).length && holdNeedsUsersWords(hold, askMe) ? holdKind(hold) : undefined;
  const reportNeeds = !!kind && needsUsersWords(kind, askMe);
  // His words count only after the later of the ask and the hold (a hold newer than the ask included).
  const askAt = caller && (reportNeeds || opts.withdraw) ? await askPutAt(target, where, asked) : null;
  const putAt = heldKind && hold && !(askAt && askAt > hold.at) ? hold.at : askAt;
  if (caller && (reportNeeds || heldKind)) {
    const what = reportNeeds ? `${kind} ask` : heldKind === OWED_KIND_UNKNOWN ? 'held ask of no known kind' : `held ${heldKind} ask`;
    const verdict = await verifyUsersWords(target, caller.id, userWords, everything, what, putAt);
    if (!verdict.ok) throw new AskAnswerError('user_words', verdict.refusal);
    usersWords = verdict;
  }
  // A withdrawal ("don't remind me again") holds for good, so only the user's own words make one.
  if (opts.withdraw && caller && !usersWords) {
    const verdict = await verifyUsersWords(target, caller.id, userWords, everything, 'withdrawal of the ask', putAt);
    if (!verdict.ok) throw new AskAnswerError('user_words', `${verdict.refusal} Or answer it without withdraw_ask.`);
    usersWords = verdict;
  }
  // The user's words in the task come first: an answer in the user's place never goes against what
  // the user already wrote there unseen.
  const check = caller ? await settleCheck(target, caller.id, userWords, 'sent', everything, { anyAsk: true, ...(picked ? { picked } : {}) }) : null;
  if (check?.refusal) throw new AskAnswerError('user_spoke_since', check.refusal);
  const userSaid = check?.said;
  const byTitle = caller ? caller.title : 'The user';
  const answer: AskAnswer = {
    key: exactWords(ask), ask, text: text.replace(/\s+/g, ' ').trim().slice(0, 500),
    by: caller ? caller.id : 'human', byTitle, at: new Date().toISOString(),
    ...(caller && words ? { userWords: words.slice(0, 500) } : {}),
    // Only the resolved caller task's own session is recorded; a person's answer has none.
    ...(caller && callerSessionId?.trim() ? { sessionId: callerSessionId.trim() } : {}),
    // The decision it answers, so the same decision asked again in other words stays answered.
    ...decision,
    ...(opts.withdraw ? { withdrawn: true as const } : {}),
  };
  const base = opts.withdraw
    ? `${askAnswerLine(ask, byTitle).slice(0, -1)} The user withdrew this ask for good: never put it to them again, in any words, unless they bring it up.]`
    : askAnswerLine(ask, byTitle);
  const line = usersWords ? `${base.slice(0, -1)} ${usersWordsLine(usersWords)}]` : base;
  const settle = await asAnswerError(() => settlerFor({
    where, target, ...('choice' in open && open.choice ? { choice: open.choice } : {}), text, line, withdraw: opts.withdraw === true, byTitle,
    ...(caller ? { callerTaskId: caller.id } : {}), ...(callerSessionId?.trim() ? { callerSessionId: callerSessionId.trim() } : {}),
    ...(userWords ? { userWords } : {}), askMe,
  }));
  return {
    line,
    where,
    ...(settle ? { settle: () => asAnswerError(settle) } : {}),
    target: { id: target.id, title: target.title, phase: target.phase },
    ...(userSaid ? { userSaid } : {}),
    commit: async () => {
      // Kept beside the ones before it, read under the row's lock: one answer never takes another's
      // place, even one recorded while this message was on its way.
      await updateTaskRaw(target.id, (cur) => {
        // One that waited beside another is over for good: off the report, its record on the answer (AskAnswer.waited).
        const waited = looseTaken(cur.status_report, answer.askId), kept: AskAnswer = waited ? { ...answer, waited } : answer;
        return {
          ask_answered: kept,
          asks_answered: keptAnswers(cur.asks_answered ?? (cur.ask_answered ? [cur.ask_answered] : []), kept),
          ...(waited ? { status_report: withoutTaken(cur.status_report!, answer.askId) } : {}),
          // Only the hold checked above: one written since (another kind, maybe) is not settled unchecked.
          ...(hold && cur.result_report?.owed?.at === hold.at ? answeredHold(cur.result_report, answer) : {}),
        } as Partial<Task>;
      }, { emitEvent: true, source: 'ask-answer' })
        .catch((err) => log.task.warn('ask-answer: not recorded', { taskId: target.id, error: err instanceof Error ? err.message : String(err) }));
      log.task.info('ask-answer: answered for the user', { taskId: target.id, by: answer.by });
    },
  };
}

const ANSWERED_NOTE = 'Answered in the user\'s place by ';
const answeredNote = (answer: Pick<AskAnswer, 'byTitle' | 'text'>): string => `${ANSWERED_NOTE}${answer.byTitle}: ${answer.text}`.slice(0, 500);

/** The question an answer was given to. */
const questionOf = (answer: Pick<AskAnswer, 'ask' | 'askId'>): HeldQuestion => ({ ask: answer.ask, id: answer.askId });
const byOf = (answer: Pick<AskAnswer, 'by'>): string => (answer.by === 'human' ? 'human' : `task:${answer.by}`);

/**
 * The close hold (result_report.owed, owed-to-user.ts) once `answer` is given: the item it answers is no longer his, by its
 * decision id or word for word (hold-items.ts), and the hold ends with its last item, so every close (its own, its lead's, a
 * batch) goes through (2026-11-19: a VP answered a task's held ask with answers_ask, and the hold still refused every close
 * for want of the user's own words). Pure.
 */
export function answeredHold(report: Task['result_report'], answer: AskAnswer): HoldChange {
  return endHeld(report, questionOf(answer), { at: answer.at, by: byOf(answer), note: answeredNote(answer) });
}

/**
 * The item an answer of this answerer ended, his again once that answer is taken back (ask-withdraw.ts): by who answered and
 * the question, not the time (the same ask answered again leaves the item ended by the first). A hold an older Walnut settled
 * whole, so with no item's end on it, opens again by the note this very answer left on it, or by the question. Pure.
 */
export function unansweredHold(report: Task['result_report'], answer: AskAnswer): HoldChange {
  const owed = report?.owed, by = byOf(answer), note = answeredNote(answer);
  const its = (e: { by?: string; note?: string; ask: string; id?: string }): boolean =>
    e.by === by && !!e.note?.startsWith(ANSWERED_NOTE) && (e.note === note || sameHeld({ ask: e.ask, id: e.id }, questionOf(answer)));
  if (!report || !owed) return {};
  if (owed.ended?.length) return heldAgain(report, (e) => its({ ...e, ask: e.item }));
  if (owed.settled?.how !== 'taken' || !its({ ...owed.settled, ask: owed.ask })) return {};
  const { settled: _answered, ...open } = owed;
  return { result_report: { ...report, owed: open } };
}

/** A settle's refusal as answers_ask's own (ask-settle.ts SettleError, its code and status kept). */
async function asAnswerError<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (err) {
    if (err instanceof SettleError) throw new AskAnswerError(err.code, err.message, err.status);
    throw err;
  }
}

const oneLine = (s: string, max: number): string => s.replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * That the ask of `self` was answered at `holder` (undefined: gone from the store), which asked `fold.ask`.
 * `told`: it may be told that ask's words, who answered and what (owner-answered.ts foldMayBeTold); else ids alone,
 * with the call that reads the answer, and its own ask in its own words. Pure.
 */
export function foldAnsweredBody(self: Pick<Task, 'status_report'>, fold: Pick<SameAskFold, 'id' | 'title' | 'ask' | 'matter' | 'decision'>, holder: Pick<Task, 'ask_answered' | 'asks_answered'> | undefined, told: boolean): string {
  // Not the newest alone: that task may have had another question answered since. By the decision it folded under, in
  // whatever words; by the words only where one side has no id.
  const answers = answersOf(holder);
  const answer = answersToDecision(answers, fold.decision)[0] ?? answers.find((a) => recordOfAsk(a, fold.ask, fold.decision));
  const mine = told ? fold.ask : self.status_report?.ask;
  const read = answer ? `task_get {"id":"${fold.id}","fields":["ask_answered","asks_answered"]}` : `task_history ${fold.id}`;
  return [
    `Your ask of the user${mine?.trim() ? ` ("${oneLine(mine, 200)}")` : ''} was the same as the one of ${told ? `"${fold.title}" (${fold.id})` : `the task ${fold.id}`}, ${fold.matter ? 'in another team' : 'beside you in your team'}, and it was answered there.`,
    ...(!holder ? ['That task is gone, so the answer cannot be read. If you still need it, ask the user yourself, as a new decision.'] : [
      !told ? `${answer && answer.by !== 'human' ? 'Another task answered it for the user' : 'The user answered it there'}: read the answer (${read}).`
        : answer ? `${answer.byTitle} answered it for the user: "${oneLine(answer.text, 400)}".` : 'The user answered it in that task: read its answer there (task_history, or task_send it).',
      'Carry on with that answer, and do not ask the user again.',
    ]),
  ].join('\n');
}

/**
 * A teammate whose ask was folded under another task's, which the user (or a lead, VP or Main)
 * answered there, is told once (2026-11-04 review: it sat Waiting with nothing to wake it): which
 * task held it, and the answer when one was recorded. A Walnut note, as the re-check sends it.
 */
export async function tellFoldAnswered(task: Pick<Task, 'id' | 'title'>, fold: SameAskFold): Promise<boolean> {
  // A task that gave way to another team's place is told once when that place ends (standing-asks.ts).
  if (fold.elsewhere) return false;
  const { listTasks } = await import('../task-manager.js');
  const all = await listTasks();
  const self = all.find((t) => t.id === task.id);
  if (!self) return false;
  const { foldMayBeTold, tellOwnerAnswered } = await import('./owner-answered.js');
  const body = foldAnsweredBody(self, fold, all.find((t) => t.id === fold.id), await foldMayBeTold(self, fold, all));
  // It left the decision there itself, so it waits for this: told stopped or not, and tried again (owner-answered.ts).
  const ref = self.status_report?.decision_owner;
  // He may change that pick while its agent has not acted on it.
  const { followPick } = await import('./pick-follow.js');
  const follows = () => followPick(self.id, { node: fold.id, ...(fold.decision ?? ref?.decisionId ? { decision: fold.decision ?? ref?.decisionId } : {}), ask: exactWords(fold.ask) });
  if ((await import('../decision-owner.js')).isTaskPointer(ref)) {
    const told = await tellOwnerAnswered(self, ref!, all, body);
    if (told) await follows();
    return told;
  }
  // Told only while it runs: a stopped session is never resumed for it, it reads the fold in its
  // status when it is next started.
  const told = await noteToLiveSession(self, 'your ask was answered in a teammate', body);
  if (told) await follows();
  if (told) log.task.info('same-ask: a teammate told its folded ask was answered', { taskId: task.id, holder: fold.id });
  return !!told;
}

/**
 * A Walnut note into the task's live session (its CLI running or idle), which starts a turn there:
 * the task carries on with an answer the user already gave. A stopped session is never resumed for
 * it and a finished task never reopened (answerReach): null, and the caller says where the task
 * reads it instead. `note`: the envelope's one-line reason. The session the row was stored for, else null.
 */
export async function noteToLiveSession(task: Pick<Task, 'id' | 'phase'>, note: string, body: string): Promise<string | null> {
  const { getSessionsForTask } = await import('../session-tracker.js');
  const { pickDeliverySession } = await import('../routines/session-target.js');
  const sessions = (await getSessionsForTask(task.id).catch(() => [])).filter((s) => !s.archived && isLiveSessionStatus(s.process_status));
  if (!answerReach(task, sessions).wakes) return null;
  const target = pickDeliverySession(sessions);
  if (!target) return null;
  const guard = await liveSendGuard(await liveDelivery(target.claudeSessionId));
  const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
  const { sendMessageToSession } = await import('../session-message-queue.js');
  const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
  try {
    await sendMessageToSession(target.claudeSessionId, buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', note }, body }), { source: WAIT_UNTIL_SEND_SOURCE, taskId: task.id, ...guard });
  } catch (err) {
    // Stopped meanwhile.
    if (await notDeliveredLive(err)) return null;
    throw err;
  }
  return target.claudeSessionId;
}
