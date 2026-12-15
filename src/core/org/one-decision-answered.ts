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
 * Board choice answers through its own door: neither side here. No new field.
 *
 * Only HIS own answer settles (review 2026-12-15: a reply a session sent on a card through the reply
 * route, thread-reply.ts, came with no `writer`, its author kept as `delivery.by`, and settled the
 * other card: a decision he never answered was shown nowhere). Nor a press from a browser under
 * automation or a test run, which the reply route files as his (second review, 2026-12-15).
 * hisAnswerSettles below; every caller of fileThreadMessage is listed with its author in
 * tests/core/org/one-decision-answered-authors-guard.test.ts.
 */
import { log } from '../../logging/index.js';
import { ambientAutomatedClient } from '../sessions/automated-client.js';
import { ambientTestRun } from '../test-run.js';
import { repliedSinceAsk } from './ask-threads.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { askPlaceOn, decisionKey, sameKey, waitingOn, type DecisionKey } from './thread-merge-way.js';
import type { FileMessageInput, FileMessageResult, OrgThread, ThreadsFile } from './threads-model.js';

/** A card whose needs belongs to a letter or a Board choice: answered by that item's own door. */
const itemCard = (t: OrgThread): boolean => !!t.letter || !!t.choice;

/** The keys of the needs `t` stores (its decision id, given for certain, and the task's ask it names). */
const needsKeys = (t: OrgThread): DecisionKey[] =>
  waitingOn(t).filter((w) => w.kind === 'needs' && !!w.key).map((w) => w.key!);

/** The task's own question shows on `t` and he has not answered it there since it was put there. */
const placeAsks = (t: OrgThread): boolean => askPlaceOn(t) !== null && !repliedSinceAsk(t, t.reportAsk!.at);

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

const answers = (keys: readonly DecisionKey[], key: DecisionKey | undefined): boolean => keys.some((k) => sameKey(k, key));

/**
 * `file` with every other open card that certainly asks a decision he just answered on `after`
 * settled (above). `before`: that card as it was before his message. The same file when none. Pure.
 */
export function settleSameDecision(file: ThreadsFile, before: OrgThread | undefined, after: OrgThread, at: string): ThreadsFile {
  const keys = before ? answeredOn(before, after) : [];
  if (!keys.length) return file;
  let place: OrgThread['reportAsk'];
  let changed = false;
  const threads = file.threads.map((t) => {
    if (t.id === after.id || t.closed || t.movedTo || itemCard(t)) return t;
    let next = t;
    if (t.state === 'needs' && needsKeys(t).some((k) => answers(keys, k))) {
      const { options: _options, ...rest } = next;
      next = { ...rest, state: 'working', updatedAt: at };
    }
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
 * facts, read as the send path reads them (hints/hint-send.ts prepareHintedSend: ambientAutomatedClient,
 * set only where the install counts automation as no person, and ambientTestRun). A filing whose
 * author is not certainly he settles nothing: the other card keeps asking him, which he can still
 * answer; a wrong settle would hide a decision. Pure but for that request scope.
 */
export function hisAnswerSettles(input: Pick<FileMessageInput, 'writer'>, r: Pick<FileMessageResult, 'duplicate' | 'message'>): boolean {
  return !r.duplicate && (!input.writer || input.writer === 'human') && hisOwnMessage(r.message) && !r.message.answers?.stale
    && !ambientAutomatedClient() && ambientTestRun() === undefined;
}

/**
 * The file fileThreadMessage writes for the filing `r` (`was`: its card before it): with the other
 * cards of the decision he answered settled when it is his own answer (hisAnswerSettles). A throw in
 * the settle never refuses the write of his message: his message is stored as filed, the failure logged.
 */
export function fileAfterHisMessage(input: Pick<FileMessageInput, 'writer' | 'at'>, r: FileMessageResult, was: OrgThread | undefined): ThreadsFile {
  if (!hisAnswerSettles(input, r)) return r.file;
  try {
    return settleSameDecision(r.file, was, r.thread, input.at);
  } catch (err) {
    log.task.warn('org threads: the other cards of the decision he answered were not settled', { threadId: r.thread.id, messageId: r.message.id, error: err instanceof Error ? err.message : String(err) });
    return r.file;
  }
}
