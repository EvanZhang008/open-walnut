/**
 * His answer to a decision settles every card that certainly asks it (2026-12-15, a replay on the
 * deployed build: two cards asked him one decision, he pressed the choice on one, and the other still
 * read Needs you with its buttons live). His message filed on a card (threads-store.ts
 * fileThreadMessage) ends that card's needs, or answers the task's own question shown there
 * (ask-threads.ts repliedSinceAsk); a second open card asking the same decision was left as it was.
 *
 * The rule: when his own message on a card answers a decision it asked (its needs ended, or the task's
 * own question there is answered), every other open card that CERTAINLY asks that decision is settled
 * in the same write. Certainly is the merge rule's (thread-merge-way.ts): a decision id of the same
 * kind and the same key, never one given by likeness of words (ask-id-words.ts certainAskId). Settled:
 *  - a card that stores that needs reads the node's turn (working) with no buttons, as his answer on
 *    it would have left it (threads-model.ts fileMessage); this write leaves its decision id on it as it was,
 *    but with threads_reply_tag on a later write that puts the card in needs again drops that id
 *    (thread-popup-rules.ts keepThreadDecisions): it names no decision once the card asks none;
 *  - a card holding the task's own question of that id gives its place to the card he answered on, so
 *    the task's ask reads as answered there (repliedSinceAsk) and the place rule keeps it there
 *    (thread-report-ask.ts placeAsk keeps a held place) instead of drawing it again on the other card.
 * A card that only looks alike (another id, or an id given by words) stays as it is. A letter or a
 * Board choice answers through its own door: neither side here. No new field. A question an earlier plain reply left open on a
 * card (undecided.ts) is asked by the message that holds it, not by the card's state: undecided-write.ts endDecided, the last
 * look of every write, ends it too.
 *
 * His answer to the task's own question where no card holds it (2026-12-15, a replay on the deployed
 * build: the task's question stood in the decision box at the top of the chat, a needs card of the node
 * stood beside it, he answered in the box and the card kept asking). Every way he answers a task's
 * question reaches its session as his message, and the task's Threads file that message
 * (hints/hint-send.ts captureThread for a send: the box, his chat words, the phone's route, his
 * request card; org/thread-reply.ts for his press or reply on a card); his message after the report
 * asked is his answer to it (user-status.ts askStands: the same fact that ends the task's question
 * when he answers on the node's card instead, a card of the asking task's own Threads). So his own
 * filing on any card of the task, after the question it stands on was asked (standingAskOf, read
 * before the write), answers that question too: every open needs card that certainly asks it (its
 * decision id, of the decision kind and the same key) settles as above. A card whose id was given by
 * likeness of words (ask-id-words.ts), or one asking under an id of its own (`ak-`), is no certain tie
 * and stays as it is. The place of the task's question is not moved for it: the task's status reads
 * his message (it shows no ask then) and the card holding the place reads as stored.
 *
 * Only HIS own answer settles (review 2026-12-15: a reply a session sent on a card through the reply
 * route, thread-reply.ts, came with no `writer`, its author kept as `delivery.by`, and settled the
 * other card: a decision he never answered was shown nowhere). Nor a test run's press, which the reply
 * route files as his, nor one from a browser under automation, which it files as an agent's (second
 * review, 2026-12-15).
 * hisAnswerSettles below; every caller of fileThreadMessage is listed with its author in
 * tests/core/org/one-decision-answered-authors-guard.test.ts.
 */
import { log } from '../../logging/index.js';
import { ambientStandIn } from '../sessions/stand-in-client.js';
import { answerOn, endedBy, owesHim } from './answered-there.js';
import { repliedSinceAsk } from './ask-threads.js';
import { askTakenOf } from './ask-taken-report.js';
import { asksBack } from './his-answers.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { askPlaceOn, decisionKey, sameKey, waitingOn, type DecisionKey } from './thread-merge-way.js';
import type { FileMessageInput, FileMessageResult, OrgThread, ThreadMessage, ThreadsFile } from './threads-model.js';
import { isDecisionId } from '../ask-decision.js';
import { askIdByWords } from './ask-id-words.js';
import { pickedIn, withReplies } from './thread-picked.js';
import { eachMessageRead } from './reads-nothing.js';
import { askStands, type ThreadReply } from './thread-requests.js';

/** A card whose needs belongs to a letter or a Board choice: answered by that item's own door. */
const itemCard = (t: OrgThread): boolean => !!t.letter || !!t.choice;

/** The keys of the needs `t` stores (its decision id, given for certain, and the task's ask it names). */
const needsKeys = (t: OrgThread): DecisionKey[] =>
  waitingOn(t).filter((w) => w.kind === 'needs' && !!w.key).map((w) => w.key!);

/** The task's own question shows on `t` and he has not answered it there since it was put there. */
const placeAsks = (t: OrgThread): boolean => askPlaceOn(t) !== null && !repliedSinceAsk(t, t.reportAsk!.at);

/**
 * The task's own question standing when his message is filed: its decision id and the time of the
 * report that asks it (his message at or after it answers it: user-status.ts askStands). `onCard`: a card
 * took it off the report (ask-taken-report.ts), while the task's stored status shows it as the report's own
 * for a second more: it is that card's decision by then, which chat words alone never end (2026-12-25: a
 * message he had queued, sent as the turn ended, took a decision off its card before he saw it).
 */
export interface StandingAsk { id: string; at: string; onCard?: true }

/**
 * The question task `taskId` stands on now (thread-report-ask.ts taskAskNow), or null. Only a task
 * whose ask lives on its Threads (status-threads.ts placesAskOnThread): Main's and a lead's Threads
 * hold many subjects and their own asks never go on them, so his word on one of their cards is no
 * answer to the node's own question (review 2026-12-15). Never throws.
 */
export async function standingAskOf(taskId: string): Promise<StandingAsk | null> {
  try {
    const [{ getTask }, { taskAskNow }, { placesAskOnThread }] = await Promise.all([import('../task-manager.js'), import('./thread-report-ask.js'), import('../sessions/status-threads.js')]);
    const task = await getTask(taskId).catch(() => null);
    if (!placesAskOnThread(task)) return null;
    const ask = taskAskNow(task);
    const at = task?.status_report?.at;
    return ask && at && isDecisionId(ask.id) ? { id: ask.id, at, ...(askTakenOf(task?.status_report)?.ask.ask_id === ask.id ? { onCard: true as const } : {}) } : null;
  } catch {
    return null;
  }
}

/** The key of the task's own question his message `m` answers (it came at or after the report asked; one on a card by then, only by its id), or none. Pure. */
export function answersStanding(standing: StandingAsk | null | undefined, m: Pick<ThreadMessage, 'at' | 'via' | 'answers'>): DecisionKey | undefined {
  // His words to a letter answer that letter, never the question beside it.
  if (!standing || m.via === 'letter' || Date.parse(m.at) < Date.parse(standing.at)) return undefined;
  if (standing.onCard && m.answers?.ask_id !== standing.id) return undefined;
  // His chat words end no question of a card by being written after it was asked (asked-answer.ts): only by its id.
  if (eachMessageRead() && (m.via === 'chat' || m.via === 'import') && m.answers?.ask_id !== standing.id) return undefined;
  return decisionKey('report', standing.id);
}

/** The decisions `before` asked him that `after`, the same card with his message filed, asks no more. Pure. */
export function answeredOn(before: OrgThread, after: OrgThread): DecisionKey[] {
  if (itemCard(before) || after.closed || after.movedTo) return [];
  const out: DecisionKey[] = [];
  if (before.state === 'needs' && after.state !== 'needs') out.push(...needsKeys(before));
  if (placeAsks(before) && askPlaceOn(after) && !placeAsks(after)) {
    const key = decisionKey('report', before.reportAsk!.id);
    if (key) out.push(key);
  }
  return out;
}

/** The question `r`, settled by his message `m` on the card `on`, with why it is over (answered-there.ts). */
const withWhy = (r: ThreadReply, m: ThreadMessage, on: OrgThread): ThreadReply => endedBy(r, answerOn(on, r.ask, { pick: pickedIn(r, m)?.label, chose: m.text, at: m.at }));

/** `next` with each question that waited on it as `t`, and that `its` says is the decision he answered, answered by his message `m`. */
function withQuestionsAnswered(t: OrgThread, next: OrgThread, its: (k: DecisionKey | undefined) => boolean, m: ThreadMessage, on: OrgThread): OrgThread {
  // The card's own question may be the task's by the owner it names (waitingOn), under an id of its own.
  const own = t.state === 'needs' && needsKeys(t).some(its);
  const asks = (r: ThreadReply): boolean => askStands(r, t) && ((own && !r.undecided && (!r.askId || r.askId === t.askId)) || (!r.askIdAlike && !(askIdByWords(t) && r.askId === t.askId) && its(decisionKey('askId', r.askId))));
  return withReplies(next, (r) => (asks(r) ? withWhy(r, m, on) : r));
}

const answers = (keys: readonly DecisionKey[], key: DecisionKey | undefined): boolean => keys.some((k) => sameKey(k, key));

/**
 * `file` with every other open card that certainly asks a decision he just answered on `after`
 * settled (above). `before`: that card as it was before his message. The same file when none. Pure.
 */
export function settleSameDecision(file: ThreadsFile, before: OrgThread | undefined, after: OrgThread, at: string, task?: DecisionKey, m?: ThreadMessage): ThreadsFile {
  const keys = before ? answeredOn(before, after) : [];
  // The task's own question his message answered (answersStanding): only its needs cards settle, its place stays.
  const needsOnly = task && !answers(keys, task) ? [task] : [];
  if (!keys.length && !needsOnly.length) return file;
  let place: OrgThread['reportAsk'];
  let changed = false;
  const threads = file.threads.map((t) => {
    if (t.id === after.id || t.closed || t.movedTo || itemCard(t) || owesHim(t)) return t;
    let next = t;
    const its = (k: DecisionKey | undefined): boolean => answers(keys, k) || answers(needsOnly, k);
    if (t.state === 'needs' && needsKeys(t).some(its)) {
      const { options: _options, ...rest } = next;
      next = { ...rest, state: 'working', updatedAt: at };
    }
    // The question itself, in needs or left open there by a plain reply (undecided.ts): his answer is its answer too.
    if (m) next = withQuestionsAnswered(t, next, its, m, after);
    if (placeAsks(t) && answers(keys, decisionKey('report', t.reportAsk!.id))) {
      // The place goes as the place rule takes one off (no clock moves: nothing he reads changed there).
      place = t.reportAsk;
      const { reportAsk: _place, ...rest } = next;
      next = rest as OrgThread;
    }
    if (next !== t) changed = true;
    return next;
  });
  if (!changed) return file;
  // The task's ask now sits where he answered it, read as answered there (repliedSinceAsk).
  const given = place && !after.reportAsk ? place : undefined;
  return { ...file, threads: given ? threads.map((t) => (t.id === after.id ? { ...t, reportAsk: given } : t)) : threads };
}

/**
 * The filing is his own answer, the only one that settles other cards: no writer but him, the message
 * as filed his own (thread-answer-facts.ts hisOwnMessage: no session's or agent's `delivery.by`, never
 * a session's import as his, never a reply that never went), not the same send again, and not a stale
 * press (`answers.stale`: he pressed a button the card had since replaced, so it answers no id the
 * cards ask now), and not filed from a browser under automation or a test run: the request's own
 * facts, read as the send path reads them (sessions/stand-in-client.ts ambientStandIn). A filing whose
 * author is not certainly he settles nothing: the other card keeps asking him, which he can still
 * answer; a wrong settle would hide a decision. Pure but for that request scope.
 */
export function hisAnswerSettles(input: Pick<FileMessageInput, 'writer'>, r: Pick<FileMessageResult, 'duplicate' | 'message'>): boolean {
  return !r.duplicate && (!input.writer || input.writer === 'human') && hisOwnMessage(r.message) && !r.message.answers?.stale
    && !ambientStandIn();
}

/**
 * The file fileThreadMessage writes for the filing `r` (`was`: its card before it): with the other
 * cards of the decision he answered settled when it is his own answer (hisAnswerSettles). A throw in
 * the settle never refuses the write of his message: his message is stored as filed, the failure logged.
 */
export function fileAfterHisMessage(input: Pick<FileMessageInput, 'writer' | 'at'>, r: FileMessageResult, was: OrgThread | undefined, standing?: StandingAsk | null): ThreadsFile {
  // He asked back: that answers no other card.
  if (!hisAnswerSettles(input, r) || asksBack(r.message.text, was?.options?.find((o) => o.label.trim() === r.message.text.trim())?.label)) return r.file;
  try {
    return settleSameDecision(r.file, was, r.thread, input.at, answersStanding(standing, r.message), r.message);
  } catch (err) {
    log.task.warn('org threads: the other cards of the decision he answered were not settled', { threadId: r.thread.id, messageId: r.message.id, error: err instanceof Error ? err.message : String(err) });
    return r.file;
  }
}
