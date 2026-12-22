/**
 * The Threads of an Org node (Main, a VP, a lead): the user's own requests to it, one thread per
 * subject (2026-11-01, the user: "every user request becomes a thread ... I can acknowledge, or
 * do follow up actions ... this brief is focused on task, but this thread is my own request";
 * then "if my multiple ask is about the same thread, add it below that thread").
 *
 * Walnut files every message the user types into the node's chat as a thread message
 * (thread-capture.ts), so none is forgotten; the node keeps each thread current itself
 * (`thread_update`: a short title, its state, a one-line reply, the tasks it went to) and puts
 * a message about an open subject under that thread (`merge_into`). A wrong merge is split back
 * out (`splitThreadMessage`). The user closes a thread with Acknowledge; asking again about a
 * closed subject opens a new thread that `follows` the old one. Under ack_means_known his
 * Acknowledge on a thread whose work is still open means he knows: it goes pending (thread-ack.ts).
 *
 * Each message carries the node's answer to it (`answer`), which Walnut reads from the node's own
 * chat (thread-answers.ts), so a thread reads as its conversation (2026-11-01, the user: "do it
 * like slack thread, make it clear what is the conversation in this thread"). What he already
 * knows folds to one line of context (thread-view.ts). An answer counts as known only once he
 * reacted after it (2026-11-01, the user: "I had not replied ... so clearly I had not acknowledged
 * it"): a node may mark exchanges known (`known`) or close a thread only then (`reactedSince`).
 *
 * His view shows a thread only when it has something for him (thread-view.ts shownToHim): needs or
 * answered. His message in a thread makes it working, so it leaves his view at once (2026-11-01, the
 * user: "if i reply to a thread, it shoud go out of the thread immediately instead of just show
 * working"), and it stays out with the node's chat answer on it until the node gives it a state
 * (2026-11-07); `pending` stays hidden (a handoff the node judged no news: "if it is just assigned no
 * need to tell me ... thread pending, which is auto hide like closed"). A new summary written without
 * a state is news: answered. A summary replaces the node's earlier answers on the card (`replyAt`,
 * thread-view.ts supersededBySummary). A thread left new or working, or in needs with nothing new,
 * too long wakes the node once (`recheck`, thread-recheck.ts), then shows to him saying so.
 *
 * A node may also open a thread itself for something that reached it the user must act on or asked
 * to follow (2026-11-01, the user: "you can also create a new thread even if it is not from me ...
 * some new message, from somewhere like mail"): its first post is the node's (`opener`), his reply
 * is filed under it like any follow-up.
 *
 * He may put a thread aside until a time (`snoozed`, 2026-11-02, the user: "low priority, will follow
 * up later, actually in thread has a snoozed section, also a snoozed button"): it leaves his view for
 * a Snoozed section and comes back on its date, or earlier on real news (thread-view.ts snoozedNow).
 * His message in it, a move to needs or to answered takes the snooze off here; the node is not woken.
 *
 * He may watch a thread (`watched`; a pin from 2026-11-03, made a watch on 2026-11-23, the user,
 * translated: "turn it into a watch ... its own category ... of course it is still in working or
 * whatever, but at the same time it is in Watching ... the same idea as our tasks"): it is listed in
 * his Watching group (thread-view.ts watchingOf) as long as it is open, and stays in its own group
 * too; nothing else about it moves. The node may watch and unwatch too, but never ends a watch of
 * his: it cannot unwatch or close a thread he watches. A watch moves no clock (`updatedAt`); `watched.at` is its place in Watching, which he drags.
 *
 * A thread waiting on him to pick among choices carries them (`options`, thread-options.ts): his
 * card offers them as buttons, the recommended one first; they go when it leaves needs.
 *
 * Pure: every function takes the file and returns the next one, or throws ThreadError. The
 * store (threads-store.ts) runs them under the file lock.
 */
import type { ReplyItemFields } from './thread-message-fields.js';
import { tldrRefusal } from './thread-tldr-check.js';
import type { ThreadVia } from './thread-row-words.js';
import { mergedTurnWrites, normalizeTurnWrites, type TurnWrite } from './turn-write-mark.js';
import { userKindVerdict, type UserKindInput } from './user-kind.js';
import { askClarityRefusal, choiceLabels, choiceShapes, needsCardRefusal, questionOfCard, showsDesign, type CardShown } from './ask-clarity.js';
import { returnRefusal, returnedReply, wroteSinceNeeds } from './thread-return.js';
import { cardCheckNow, earlierResultOf, forNowMark, joinRefusal, waitsOnHisDecision, withEarlierOf, withoutEarlier } from './thread-one-matter.js';
import type { AskOption } from '../user-status.js';
import { AskOptionsError, checkNeedsOptions, threadOptionsOf } from './thread-options.js';
import { NO_BUTTONS_WORDS } from './ask-choice.js';
import { oneCardNow } from './one-card.js';
import { storedOptions } from '../ask-options.js';
import type { LetterLang } from '../human-inbox/walnut-letters/languages.js';
import { maskedView } from '../credential-originals.js';
import { CREDENTIAL_TITLE_WORDS, PICTURE_TITLE_WORDS, QUOTE_TITLE_WORDS } from '../human-inbox/walnut-letters/receipt-words.js';
import { CREDENTIAL_MASK, nothingLeft, withoutCredentials, writtenTitleWithoutCredentials } from '../credential-text.js';
import { ACK_PLACES, cardView, hasThreadNews, hasUnseenAnswer, readAfter, readsWhatCameBefore, seenFrom, sharedAnswers, threadReactionAt, type AckPlaced } from './thread-view.js';
import { readsNothingOnItsThread } from './reads-nothing.js';
import { decisionBoxSeen } from './choice-reads.js';
import { choiceSeenReadOn } from './choice-reads-seen.js';
import { choiceReadsNow } from './choice-reads-switch.js';
import { boxFollowUpOn, namesBoxOf, takesBoxInput, withLiveRe } from './thread-box-follow-up.js';
import { marksAskId } from './ask-id-words.js';
import { BRANCH_OUT } from './box-ref.js';
import { isLateFor, placedByTime, withLateMessage } from './thread-late.js';
import { readsAsPlainReaction, readsAsThanks } from './plain-reaction.js';
import { settleSeenOwnNow } from './settle-seen-switch.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import { ackAnswersOn, ackOwedState, ackSeenOf, ownBoxPress, type AckSeen } from './thread-answer-ack.js';
import { hisLastAt, reachedAt } from './thread-reply-standing.js';
import { sameDecisionWords } from '../ask-decision.js';
import crypto from 'node:crypto';
import { threadsPopUpNow } from './thread-popup-rules.js';
import { normalizeThreadLetter, type ThreadLetter } from './letter-thread-model.js';
import { normalizeThreadChoice, type ThreadChoice } from './choice-thread-model.js';
import { carryJoin, normalizeJoinAfter, type ThreadJoinAfter } from './thread-join-later.js';
import { foldedMergeRefusal, normalizeFoldedUnder, type ThreadFoldedUnder } from './thread-fold-mark.js';
import { heldResult, normalizeWordsOver, wordsOverMark, type ThreadWordsOver } from './thread-words-over.js';
import { carriedSummaryOf, mergeCarryOf, type CarriedSummary, type MergeCarry } from './thread-merge-carry.js';
import { normalizeFullTold, type ThreadFullTold } from './card-full-told.js';
import { normalizeAskRead, type AskReadMark } from './ask-read-mark.js';
import { ASKS_OUTSIDE_NEEDS, asksHimNow, holdsChoices, summaryPointsElsewhere, summaryRepeatsHim } from './thread-summary-content.js';
import { ackHoldsResult, isKnown, lineMay, NO_LINE_REPLY } from './thread-known.js';
import { repeatsAcknowledged } from './thread-ack-repeat.js';
import { MATTER_HOMES, quotedHome, quotedTitle, hasQuote, withoutQuoted, type MatterHome } from './thread-matter-home.js';
import { matterHomeNow } from './thread-matter-home-switch.js';
import { inHisSight, reactionHomeClear, timingJoinsNow } from './thread-agent-files.js';
import { explicitOpenNow } from './thread-agent-files-switch.js';
import { asksQuestion, eachQuestionFilingNow, inReplyTurn, isPlainReaction, mergedState, ownQuestionOf, ownQuestionRefusal, wordsKey, type ReplyTurn } from './thread-question.js';
import { mergedAway, normalizeMergedRecord, threadsAfterMerge, validMerged, type ThreadMerged, type ThreadOpened } from './thread-merged-record.js';
import { carryAnswer, normalizedAnswerOff, takeAnswerOff, type ThreadAnswerOff } from './thread-answer-off.js';
import { fileAnswer, letterAnswerMissing, THREAD_ANSWER_MAX, verifiedSource, withSource, type ThreadAnswer, type ThreadTextSource } from './thread-answer-write.js';
import { normalizeRequestFields, validTno, type RequestFields, type RequestThreadFields } from './thread-requests.js';
import { HANDED_TO_MAX } from './thread-handed-on.js';
import { actMarked, heldForHisAct, heldOpen, mayFillHeld, personsReply, resultOfHandOff, waitsForAnswer } from './thread-answer-facts.js';
import { fullAnswer } from './thread-answer-earlier.js';
import { owedBefore } from './reply-part.js';
import { lastReactionAt, reactedSince } from './thread-reacted.js';
import type { ReplyCardMessageFields, ReplyCardThreadFields } from './thread-reply-fields.js';
import type { ThreadEnteredFields } from './thread-entered.js';
import type { CompleteCloseFields } from './thread-complete-close.js';
export { fileAnswer, letterAnswerMissing, setAnswers, THREAD_ANSWER_MAX, verifiedSource, type ThreadAnswer, type ThreadTextSource } from './thread-answer-write.js';
// A reply he wrote himself: one rule, kept with the answer facts (thread-answer-facts.ts personsReply).
export { answerShareable, personsReply } from './thread-answer-facts.js';
import { cardAsksHim, closeSettles, namingOpenSubCards, reopenSettled, settledByWalnut } from './thread-settle.js';
import { closedByHim, closeStillOpens, opensForLine, reopened, reopenedState, settledUpdate } from './thread-closed-by.js';
import { withoutOpeningTagsIn } from './thread-open-tags.js';
import { branchesAfterMerge, normalizeBranchOf, normalizeBranchRefused, type BranchVia, type ThreadBranchOf, type ThreadBranchRefused } from './thread-layers.js';
import { isEngineErrorText } from '../sessions/engine-error-row.js';
import { applyDescription, applyLatest, closeNeedsTldr, closedLabelOnly, noteTitleTaken, onlyLatestMoved, titleKept, writeClosedLabel } from './thread-latest-write.js';
import { asideStale, carriedNote, descriptionOf, replyKeyOf } from './thread-reply-view.js';
import { answeredReadable, nothingToReadText } from './thread-answered-readable.js';
import { replyEarlierOf, replyWithEarlier } from './reply-earlier.js';
import { THREAD_REPLY_MAX, clipTo as clip } from './thread-answer-max.js';
import { closeWhyOf, finishedCloseRefusal, FINISHED_DOOR, nodeClosesNow } from './thread-node-close.js';
import { questionRefusal } from './thread-owed.js';

export { isPlainReaction };

import { HIDDEN_STATES, THREAD_STATES, THREAD_TITLE_MAX, type ThreadState } from './threads-model-facts.js';
export { HIDDEN_STATES, THREAD_STATES, THREAD_TITLE_MAX, type ThreadState };
export const THREAD_CLOSE_HOWS = ['acked', 'dropped'] as const;
export type ThreadCloseHow = typeof THREAD_CLOSE_HOWS[number];
/** Where a thread message came from (defined with the row match, thread-row-words.ts, which the web shares). */
export type { ThreadVia };
import { validAckUndo, type AckUndo, type AckUndoTarget } from './thread-ack-undo.js';
import { carriedDecision, shareDecisionId, waitingOn, wayRefusal, type MergeRefusal } from './thread-merge-way.js';
import { normalizeCompact, type ThreadCompact } from './thread-compact.js';
import { OUTDATED_WITH_CLOSE, outdatedHolds, outdatedWhyOf, validOutdated, type ThreadOutdated } from './organize/outdated.js';
import { boxAnswersDecision, replyBoxSeen } from './thread-requests-ack.js';
/** Who made a change: the user, or a task's session. */
export type ThreadWriter = 'human' | 'agent' | `task:${string}`;

export const THREAD_ASK_MAX = 400;
export { THREAD_REPLY_MAX };
export const THREAD_MESSAGE_MAX = 8000;
export const THREAD_TASKS_MAX = 12;
/** How many ids of threads merged into one it keeps (OrgThread.was). */
export const THREAD_WAS_MAX = 20;
export const THREAD_IMAGES_MAX = 12;
/** Closed threads kept at most, newest first; open threads are never dropped. */
export const CLOSED_KEPT = 200;
/**
 * A closed thread is kept this long, then deleted for good: long enough to undo a mistaken
 * Acknowledge, reopen it, or link a new ask back to it (2026-11-01, the user: "once I acknowledge
 * it, just delete it ... for me Open is enough").
 */
export const CLOSED_KEEP_MS = 7 * 24 * 3600_000;

export const THREAD_ID_RE = /^th-[a-f0-9]{6,32}$/;
export const THREAD_MESSAGE_ID_RE = /^tm-[a-f0-9]{6,32}$/;

export interface ThreadMessage extends ReplyCardMessageFields, RequestFields {
  id: string;
  at: string;
  /** The user's words as he sent them (attachment headers taken off), capped. */
  text: string;
  /** Paths of the pictures he attached. */
  images?: string[];
  via: ThreadVia;
  /** A letter answer: the letter's subject, so the words read in context. */
  about?: string;
  /** A letter answer: the letter's id, whose own thread holds the node's answer (thread-answers.ts). */
  letter?: string;
  /** The send's own id (the phone's qm- id): the same send again is the same message. */
  key?: string;
  /** The node session it was sent to, where its answer is read. */
  sid?: string;
  /** The node's answer, read from its chat by Walnut (thread-answers.ts). */
  answer?: ThreadAnswer;
  /** What was visible when the user reacted; kept through split, merge and move. */
  readAt?: string;
  /** His reply from a card above the task that owns the thread, on its way to that task's session (thread-reply.ts). */
  delivery?: ThreadDelivery;
  /** The ask this reply answers (OrgThread.askId as his card showed it); `stale`: the thread asked something else by then. */
  answers?: { ask_id: string; stale?: boolean };
  /**
   * `recent`: filed here only for coming right after his last message (SAME_CONVERSATION_MS), and the
   * node has not said yet whether it is this subject: its status question asks once
   * (sessions/status-thread-split.ts), and a split or that answer takes the mark off.
   */
  joined?: 'recent';
  /**
   * threads_matter_home: which rule filed it on the matter's thread (thread-matter-home.ts): his quote
   * of the node's words there, or his previous message. Always beside
   * `joined` 'recent': whatever takes the join mark off takes it too (withoutJoin). Optional: an older
   * release keeps it unread.
   */
  home?: MatterHome;
  /**
   * The node took Walnut's answer off it (thread_update `answer_off`, thread-answer-off.ts): that
   * reply never goes back under it; a later one in other words may, and keeping it ends the mark.
   * Additive: an older release keeps it and may put the answer back.
   */
  answerOff?: ThreadAnswerOff;
  /**
   * When a merge brought it under this thread's summary, written before it came (mergeThreads): the
   * reply rule reads it from then (thread-reply-standing.ts reachedAt). Absent: it reached the thread
   * when he wrote it. Optional, so an older file reads the same and an older release ignores it.
   */
  arrivedAt?: string;
  /**
   * The id of the thread a merge brought it from (mergeThreads; Walnut's merge or a node's). For a split
   * with merge_into (splitMessageInto) that is the short-lived thread the split made in the same write,
   * which leaves no record. A split that takes such a message back out is an undo: the new thread stands alone,
   * never under the one it leaves (threads-store.ts splitThread). Taken off at the split. Absent: it
   * was filed here, or merged before 2026-12-03. Optional; an older release keeps it as it is.
   */
  mergedFrom?: string;
  /**
   * A Follow up not sent live from a card showing the thread as it is now: filed after the fact (a
   * drained send, FileMessageInput.filedLate; a filing only, `fileOnly`), or one whose own time was
   * older than its arrival by more than LIVE_SEND_MS (FileMessageInput.notLive). His card may have
   * shown an older thread: it is no receipt there (reads-nothing.ts sentLive; unsure is unseen,
   * 2026-12-05 review, S1). Only `true` is kept; an older build keeps it unread.
   */
  notLive?: true;
  /**
   * Typed in one box of the card (threads_box_input, thread-box-follow-up.ts): that box's ack id (his
   * last message there, or "opener" / "description"). The filing read that box alone and nothing else;
   * the message reads nothing before it on its thread (reads-nothing.ts typedInBox). Kept only
   * while it names a box of its thread (withLiveRe). Additive: an older build keeps it.
   */
  re?: string;
  /**
   * With `re`: the replies of that box's request his words answer (a Reply from one named reply card:
   * ["A1"], or the names of a fold). The filing read those
   * replies alone, in the request layer (thread-requests-write.ts boxReplies) and their old entries
   * (thread-requests-ack.ts replyBoxSeen). Additive: an older build keeps it.
   */
  reReplies?: string[];
  /**
   * Typed in one box of the card, the box kept (`re`) or not (refused at the send, gone since): it
   * never reads more than that box (reads-nothing.ts typedInBox). Set on every box follow-up beside
   * `notLive` and `readsNothing`, so the release before reads it as no receipt too; never taken off.
   */
  inBox?: true;
  /**
   * His choice on the decision waiting on him (an option clicked, words typed in the decision's own
   * field: a Follow up filed on a thread in needs), filed with threads_choice_reads_box on: it answered
   * the decision and read the decision's own box alone (choice-reads.ts), and reads nothing else, on
   * its thread or another (reads-nothing.ts readsOneBox), switch or not. Set beside `notLive` and
   * `readsNothing`, so the release before reads it as no receipt too. Never taken off; a choice filed
   * without it keeps reading what it read.
   */
  chose?: true;
  /**
   * His act on an answered card, decided once when it was filed (fileMessage, actOnAnswered, with
   * threads_settle_seen_own on): a thanks or a receipt, never a new request. Every reader of the act
   * reads this mark (actMarked), never his words again (tests/core/org/settle-seen-act-guard.test.ts).
   * Additive: absent on data written before it and on every message filed with the switch off, which
   * read as before; an older release keeps it and never reads it.
   */
  act?: true;
}

/**
 * A reply's way to the owner's session (experiment threads_pop_up): `pending` (filed, not sent
 * yet: the session is gone or the wake is still gathering), `claimed` (in the session's queue as
 * `queued`), `delivered` (the session read it), `dropped` (the thread settled before it went).
 */
export const DELIVERY_STATES = ['pending', 'claimed', 'delivered', 'dropped'] as const;
export type ThreadDeliveryState = typeof DELIVERY_STATES[number];
export interface ThreadDelivery {
  state: ThreadDeliveryState;
  at: string;
  /** The node whose card he answered on. */
  via?: string;
  /** The queue row (qm-) that carries it, once claimed. */
  queued?: string;
  /** The leaders above were told it arrived (once). */
  told?: boolean;
  /** Written by an agent, not by him (an agent may do what he does): it goes as that agent's message. */
  by?: ThreadWriter;
  /**
   * His reply: the app he sent it from, as the `sent-from` hint's argument (`iphone`, `web.typed`:
   * sessions/sent-from.ts), so the message it goes in later still says it. Additive: older builds drop it.
   */
  from?: string;
  /** Dropped because he took it back from the queue before the task read it (thread-reply.ts markWithdrawn). */
  withdrawn?: true;
  /** Delivered because the task read it in its own Threads before its queue row went: written by builds before 2026-12-01 only (a read no longer takes his row, thread-reply.ts repliesSeenByOwner). */
  read?: 'threads';
  /**
   * When the task read the thread whole (thread_get) while this reply was still on its way: its
   * thread_update is no longer refused with reply_pending. The reply stays open and still goes as
   * his own message (thread-reply.ts repliesSeenByOwner). Additive: older builds ignore it.
   */
  seen?: string;
  /**
   * Read there while its row waited in the queue of the host that runs the session, and that host
   * could not be asked to take it back: the sweep asks again until it answers (thread-reply.ts).
   */
  hostRow?: true;
  /**
   * The queue rows it was sent under before `queued`, oldest first: a reply whose row left unsent goes
   * again under a new row (thread-reply-rows.ts), and a read, a withdrawal or a delivered event of any
   * of them settles it. Additive: absent on data an older version wrote, which kept only `queued`.
   */
  earlierRows?: string[];
}

/** His reply has not reached the owner's session yet. */
export function deliveryOpen(m: Pick<ThreadMessage, 'delivery'>): boolean {
  return m.delivery?.state === 'pending' || m.delivery?.state === 'claimed';
}

/**
 * The thread holds a reply of his not in its owner's session yet: whatever closed it, it is kept
 * (never pruned, nor dropped from the database past its week) until his words went (prune,
 * threads-db.ts closedAt), so a closed thread never takes them with it.
 */
export function holdsHisWords(t: Pick<OrgThread, 'messages'>): boolean {
  return t.messages.some((m) => deliveryOpen(m) && personsReply(m));
}

/**
 * A closed thread no prune, cap or sweep takes, whatever its age (prune, threads-db.ts closedAt): one
 * holding a reply of his on its way (holdsHisWords), and one its node closed as finished with its
 * reason (closed.why, thread-node-close.ts, thread-complete-close.ts) holding an answer or a summary he
 * has not read (hasUnseenAnswer, hasThreadNews: a summary that covers the answer is his to read too):
 * nothing of his unread vanishes. Once he read it, it goes as any closed thread. Known limit: opening a
 * closed card records no read of his yet, so one he never reads is kept for good (a later change
 * records it). It still shows Done for a day, then Archived (thread-groups.ts archivedNow). Pure.
 */
export function closedKept(t: OrgThread): boolean {
  return holdsHisWords(t) || (!!t.closed?.why && t.closed.by !== 'human' && (hasUnseenAnswer(t) || hasThreadNews(t)));
}

/**
 * When a closed thread's week (CLOSED_KEEP_MS) runs from, or null: open, kept (closedKept) or no
 * readable close time. The stored close time (threads-db.ts) and the database cache's expiry
 * (threads-sync.ts keepCache) both read it: 2026-12-17 05:00Z on the Mac a node holding a kept thread
 * closed over a week before expired its cache at every read, and its threads were loaded from the
 * store 854 times in ten minutes (417 MB of text). Pure.
 */
export function closedSinceMs(t: OrgThread): number | null {
  if (!t.closed || closedKept(t)) return null;
  const ms = Date.parse(t.closed.at);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * His reply the owner has not read yet: on its way and not `seen` in a thread_get that showed his
 * words whole. What a reader of "he waits on the task" asks (the reply_pending gate, a thread's
 * close by quiet, its card's "Sent, not read yet"); the delivery itself still asks deliveryOpen, as
 * a seen reply still goes as his message.
 */
export function replyUnread(m: Pick<ThreadMessage, 'delivery'>): boolean {
  return deliveryOpen(m) && !m.delivery?.seen;
}

/** Where a thread the node opened came from. */
export const THREAD_SOURCES = ['mail', 'task', 'letter', 'trigger', 'node'] as const;
export type ThreadSource = typeof THREAD_SOURCES[number];

/** The first post of a thread the node opened itself: what reached it, in its words. */
/** Its id, TL;DR and snooze as a message of the node like its replies (thread-message-fields.ts). */
export interface ThreadOpener extends RequestFields, Pick<ReplyItemFields, 'id' | 'tldr' | 'snoozed'> {
  text: string;
  at: string;
  from: ThreadSource;
  /** What it points at: a task id, a letter id (lt-...), a mail's subject. */
  ref?: string;
  by: ThreadWriter;
  /** The writing session, when Walnut verified it (ThreadTextSource); absent for the user and for an unknown writer. */
  sid?: string;
  host?: string;
}

/** The node decided the user already knows every exchange through this message (thread-view.ts). */
export interface ThreadKnown {
  through: string;
  by: ThreadWriter;
  at: string;
}

export interface ThreadClosed {
  /** Auto-acknowledged after its follow-up left; real news may reopen it. */
  reacted?: boolean;
  how: ThreadCloseHow;
  at: string;
  by: ThreadWriter;
  /** The node was told it closed (the threads hint), so it is not told again. */
  told?: boolean;
  /**
   * Walnut closed it as settled (thread-settle.ts): `chat`, he read its answer in the chat and went
   * on. The closed row says so (web closed-reason.ts). An older build keeps it (normalizeThread
   * spreads the close) and reads an ordinary close by Walnut.
   */
  settled?: ThreadSettled;
  /**
   * A node's close that rests on his word: it quotes words of his (`user_words`), or his Acknowledge
   * covered its result (threads-model.ts updateThread). It counts as his close (thread-report-ask.ts
   * closedOnHisWord). An older build keeps it (normalizeThread spreads the close) and reads a close
   * by the node.
   */
  onHisWord?: boolean;
  /**
   * A node's close that quotes his words (`user_words`): the message of his the quote is in and where
   * in its words (closeQuoteOf), never the words. The Threads benchmark reads it to tell a close he
   * asked an agent for from one an agent made on his reaction, and from his own close in the list
   * (2026-12-16, thread-benchmark-rules.ts closeClass). Beside `onHisWord`, which his Acknowledge of
   * the result sets too. An older build keeps it (normalizeThread spreads the close) and never reads it.
   */
  quoted?: { message: string; from: number; to: number };
  /**
   * The node closed it as finished or no longer valid, with no reaction of his, and said why in one
   * line (thread-node-close.ts, threads_node_closes_finished): his card in Done shows it. Nothing of
   * his is marked read by it. An older build keeps it (normalizeThread spreads the close) and an
   * older phone, which decodes only how, at and by, reads an ordinary close by the node.
   */
  why?: string;
  /**
   * Who ran the Organize action that closed it (organize/close.action.ts; only with
   * `settled: 'organize'`). Never in `by`: a close `by: 'human'` is his Acknowledge to every reader
   * of the close, and a close by rule acknowledges nothing. An older build keeps it (normalizeThread
   * spreads the close) and reads a close by Walnut.
   */
  pressedBy?: ThreadWriter;
}

/** `chat`: he read its answer in the chat and went on (thread-settle.ts); `day`: a done thread a day after its newest answer (thread-done-kind.ts); `complete`: answered on a task completed a day ago (thread-complete-close.ts); `organize`: closed by the Organize key's close action, every reply seen and nothing waiting on anyone (organize/close.action.ts; `by` is `agent` as every close by rule, `pressedBy` who ran it, `why` its one line). */
export type ThreadSettled = 'chat' | 'day' | 'complete' | 'organize';

/** He put the thread aside until `until` (the node may too); it comes back then, or on news. */
export interface ThreadSnoozed {
  until: string;
  at: string;
  by: ThreadWriter;
}

/** One hand-off that listed a task on a thread by his quoted words (OrgThread.handQuoted). */
export interface HandQuoteMark {
  /** The task the work went to. */
  task: string;
  /** The caller's session that sent it: its turn end settles the mark. */
  sid?: string;
  at: string;
  /** His messages the text quoted. */
  messages: string[];
}
/**
 * A quoted hand-off's settle left the thread on its node (OrgThread.quoteKept): the node answered him
 * itself, asked him, or quoted him to several tasks. `owners`: its listed tasks' nodes then
 * (thread-follow.ts ownersKey), which also says which tasks the keep covers: one listed later is not.
 */
export interface QuoteKept { owners: string; at: string }
/** Marks kept on one thread at most (a hand-off to the same task again replaces its mark). */
export const HAND_QUOTE_MARKS_MAX = 8;

/**
 * The marks two threads carry into the one a merge keeps (`into`'s first): the hand-offs of both, so
 * the sender's turn end judges the kept thread on every task quoted to (2026-12-04, review: a reply
 * merged his burst's two threads, the mark stayed on the closed one, and nothing moved). Pure.
 */
function mergedHandQuoted(into: Pick<OrgThread, 'handQuoted'>, from: Pick<OrgThread, 'handQuoted'>): HandQuoteMark[] {
  return [...(into.handQuoted ?? []), ...(from.handQuoted ?? [])].slice(-HAND_QUOTE_MARKS_MAX);
}

/** A thread went from one node to another with its work (thread-follow.ts): the other node, and why. */
export interface ThreadMove {
  /** The other node's task id. */
  task: string;
  /** Its name as the Org page shows it. */
  title: string;
  at: string;
  by: ThreadWriter;
  /** One line: why it moved (its work is now in that team, or the node handed it on). */
  why?: string;
  /** `work`: Walnut's rule moved it after its tasks; `hand`: a node or the user handed it on (thread-follow.ts). */
  kind?: ThreadMoveKind;
  /**
   * A `hand` move only: the nodes its tasks did their work in when it was handed on (ownerKey in
   * thread-follow.ts). While they still do, the work has not moved since and the follow rule leaves
   * the thread where it was handed, however many hands it went through.
   */
  owners?: string;
  /** Merged there into this thread (thread-tree-merge.ts): a follow-up from an old card goes to it. */
  merged?: string;
}

export type ThreadMoveKind = 'work' | 'hand';

/**
 * Closed here because it moved to another node (thread-follow.ts). Stored as a `dropped` close plus
 * `movedTo`, never a close kind of its own: a release that knows only acked and dropped reads it
 * closed, so going back to it never reopens a thread that lives elsewhere now.
 */
export function movedAway(t: Pick<OrgThread, 'closed' | 'movedTo'>): boolean {
  return !!t.closed && !!t.movedTo;
}

/** Listed in his Watching group while open, whatever its state, until unwatched. */
export interface ThreadWatched {
  /** When the watch began, or where he dragged it to: its place in Watching (oldest first). */
  at: string;
  by: ThreadWriter;
}

/** Why a thread his message opened is another subject than the threads it could have joined. */
export interface ThreadApart { reason: string; at: string; by: ThreadWriter; from: string[] }
/** His tangent a reply line marked apart left this card for `to` (experiment threads_apart_own_card, reply-card-apart.ts): a line kept apart with this title names `to`, from any session of the task (`sid`, `at`: the split's, kept for reading the file). A line with no title: `title` empty and `why` its reason, which names `to` (QA r27); an older release reads the entry and matches no line. `msg`, an untitled record's: his first message that left; the record names `to` only for a line of the same session's turn that read it (review r27 M3). */
export interface ThreadApartOut { to: string; title: string; why?: string; msg?: string; sid: string; at: string; by: ThreadWriter }

export interface OrgThread extends ReplyCardThreadFields, ThreadEnteredFields, RequestThreadFields, CompleteCloseFields {
  id: string;
  /** A few words. Walnut's first line of the first message until the node writes one. */
  title: string;
  /** The node wrote the title (Walnut's stand-in until then). */
  titled?: boolean;
  /** One line: what the user wants, in the node's words. */
  ask?: string;
  /**
   * What the thread is about, as its node wrote it when it opened it and keeps it (thread_create and
   * thread_update `description`, experiment threads_explicit_open: thread-explicit-open.ts); folded on
   * his card under the subject and `latest`. Not the card's "description" a reply makes (`reply`,
   * thread-reply-view.ts descriptionOf). Additive: an older version keeps it unread.
   */
  description?: string;
  /**
   * Who opened it for his chat with thread_create (threads_explicit_open, thread-explicit-open.ts): a
   * thread his message made holds no opener, so the open-thread list reads here that it is the node's
   * own and no news to it (threads-held.ts). Additive: an older version keeps it unread.
   */
  chatOpenedBy?: ThreadWriter;
  state: ThreadState;
  /** The node's latest answer or result, Markdown, one or two lines. */
  reply?: string;
  /** When the node last wrote `reply` (thread-view.ts supersededBySummary: an older answer leaves the card). */
  replyAt?: string;
  /**
   * Who wrote `reply`, set only by a write that changed it (a watch, a close or a state move keeps
   * it): `reply_by` the writer, `reply_sid`/`reply_host` its verified session (ThreadTextSource).
   * None of them on a summary written before 2026-11-07: its writer is unknown, never guessed.
   */
  reply_by?: ThreadWriter;
  reply_sid?: string;
  reply_host?: string;
  /**
   * When the task's status answer last moved this thread's state (sessions/status-threads.ts,
   * updateThread's `line`); gone once any other write sets it. A pending with none (the task's own thread_update, his
   * Acknowledge, Walnut's own park) is kept: a status line never moves it back to working.
   */
  lineState?: string;
  /**
   * When a status line last wrote the summary: equal to `replyAt` while the summary is a line's,
   * NO_LINE_REPLY once anyone else wrote it (thread-known.ts ackHoldsResult tells a line's rewording
   * from news by it). Absent on summaries written before 2026-11-23.
   */
  lineReplyAt?: string;
  /**
   * When a status line said done on his own request (thread-done-kind.ts): finished, nothing for him
   * to review. It stays answered; any later write of its state or summary, or a word of his, ends
   * it. Written only with threads_close_settled on; an older build keeps it unread.
   */
  doneAt?: string;
  /**
   * A title a status line gave this untitled thread that clearly repeats open thread `like`: held, not
   * written, until the node's next status answer says merge or names it again (sessions/status-thread-title.ts).
   */
  titleHeld?: { title: string; like: string; at: string };
  /** Tasks the thread went to: shown with their live status. */
  tasks?: string[];
  /**
   * The ids of the threads merged into this one, newest first (at most THREAD_WAS_MAX): a card line
   * or an op that still names one means this thread (threadIdNow). 2026-11-27, real use: a thread
   * handed to a task was merged into the task's own thread there, the task kept the id it had been
   * given, and five of its card lines in a day were refused as naming no thread of its own.
   */
  was?: string[];
  /** Who merged each id of `was` into it, and when (a later write's `by` is not the merger: threads-held.ts). */
  wasBy?: Record<string, { by: ThreadWriter; at: string }>;
  /**
   * When its one message was taken out of another thread (splitThreadMessage): he, the node or one
   * of Walnut's checks said it is its own subject, so no rule of Walnut's puts it back under
   * another (thread-one-reply.ts).
   */
  splitOut?: string;
  /**
   * When Walnut opened it for his chat message and it is still unplaced (experiment
   * threads_one_matter, thread-for-now.ts): the turn that answers it places it (joins it to the
   * thread of its subject, or keeps it apart saying why), and every turn end clears it. An older
   * version reads and keeps it.
   */
  forNow?: string;
  /**
   * With `forNow`, when threads_chat_first marked it (thread-chat-first.ts): his message is chat until a
   * line of the node's takes it, and a turn end that places it nowhere removes it. An older version keeps it unread.
   */
  chatOnly?: string;
  /** The node kept it apart from these threads, saying why (a card line's apart, thread-for-now.ts): no check flags those pairs. */
  apart?: ThreadApart;
  /** His tangents that left it for a card of their own, newest last (reply-card-apart.ts): a line of theirs names that card. An older version keeps it unread. */
  apartOut?: ThreadApartOut[];
  /** A join refused because its target waited on his decision, made once it does not (experiment threads_join_later, thread-join-due.ts). An older version keeps it unread. */
  joinAfter?: ThreadJoinAfter;
  /** Out of his sight under the new decision that superseded it, its answer kept on that card (experiment threads_decision_one_card, thread-decision-fold.ts). An older version keeps it unread. */
  foldedUnder?: ThreadFoldedUnder;
  /** It branched out of that thread or named parent of the same matter (experiment threads_layers, thread-layers.ts); stored by threads-store.ts, never by updateThread. An older version keeps it unread. */
  branchOf?: ThreadBranchOf;
  /** He took it out of a parent or moved it elsewhere, or anyone did so with a parent Walnut placed (thread-layers.ts withBranch): Walnut never places it again, nor groups it with `apart` (thread-layers-auto-rules.ts). An older version keeps it unread. */
  branchRefused?: ThreadBranchRefused;
  /** When Walnut's reading judged this one (experiment threads_layers_auto, thread-layers-auto.ts: the read of a new thread, or of the node's open threads for groups): a set it judged is not read again. An older version keeps it unread. */
  layersRead?: string;
  /** A status line's words went above the result he has not read, kept here (experiment threads_line_words_current, thread-words-over.ts). Holds only while `at` is `replyAt`; an older version keeps it unread. */
  wordsOver?: ThreadWordsOver;
  /**
   * The digest of the `reply` whose earlier note a merge wrote from words he had read, or progress
   * only (thread-merge-carry.ts): his reading time then counts the summary's own words
   * (thread-view.ts summaryReadText). Holds only beside that `reply`: any other write of the summary
   * leaves it stale by itself, nothing has to clear it (as wordsOver). Absent on every other card; an
   * older version keeps it unread.
   */
  seenNote?: string;
  /**
   * The session turns that wrote this thread for him (a new thread, summary, answered or needs), newest
   * last (experiment reply_turn_threads, turn-wrote.ts): the chat reply of each such turn shows its
   * thread line. Additive: absent on data written before it; an older version keeps it unread.
   */
  turnWrites?: TurnWrite[];
  messages: ThreadMessage[];
  /** The closed thread this one asks again about. */
  follows?: string;
  createdAt: string;
  updatedAt: string;
  /** Who made the last change. */
  by?: ThreadWriter;
  closed?: ThreadClosed;
  /** Answers he reacted to, automatically recorded on a follow-up or checked by the node. */
  known?: ThreadKnown;
  /** The user's last reaction, independent of where its message was later filed. */
  reactedAt?: string;
  /** The node opened this thread itself (not one of his requests): its first post. */
  opener?: ThreadOpener;
  /**
   * A node entry of his card he acknowledged on its own (a boxed card's box, threads_card_boxes,
   * thread-answer-ack.ts nodeEntriesOn): the time of the opener or the description he read; it reads
   * that entry while it is still the one of that time. An older version keeps it unread.
   */
  entriesRead?: { opener?: string; description?: string };
  /** Put aside until a time (thread-view.ts snoozedNow says whether it still is). */
  snoozed?: ThreadSnoozed;
  /** In his Watching group (thread-view.ts watchingOf). */
  watched?: ThreadWatched;
  /** When its last move into needs buzzed his phone (push/thread-push.ts): one buzz per absence. */
  needsBuzzedAt?: string;
  /** The card-full tellings its node got (card-full-told.ts), kept so a restart never resets them. An older version keeps it unread. */
  fullTold?: ThreadFullTold;
  /** The read its card got while it asks him (ask-read-mark.ts, card-owed.ts): none for its words now, it is owed one. An older version keeps it unread. */
  askRead?: AskReadMark;
  /**
   * Tasks a hand-off listed on it because its text quoted his waiting words (experiment
   * threads_hand_quoted, thread-hand-quote.ts): settled at the caller's turn end (handed on as if
   * named, or left listed), then taken off; a move never carries it. An older version keeps it unread.
   */
  handQuoted?: HandQuoteMark[];
  /**
   * The settle of a quoted hand-off kept it here (threads_hand_quoted, thread-hand-quote-settle.ts):
   * the follow rule leaves it while its listed tasks' work is where it was then (thread-follow.ts
   * planThreadFollows), so a card the node answered is not taken to a lead that did not. A move
   * clears it (moveThreadIn); a later quoted hand-off's settle writes it again or moves the thread.
   * An older version keeps it unread.
   */
  quoteKept?: QuoteKept;
  /** When a node last put it in needs (thread-return.ts: his words after it bring it back only with an answer first). */
  needsAt?: string;
  /** Walnut woke the node about the overdue stretch that began at `since` (thread-recheck.ts): once per stretch. */
  recheck?: ThreadRecheck;
  /** Walnut told the node that the work this thread is with ended at `end` (thread-work-ended.ts): once per end. An older version keeps it unread. */
  endedTold?: ThreadEndedTold;
  /** Walnut asked the node how the batch of unread replies whose newest is `batch` is shown (thread-unseen-ask.ts): once per batch. An older version keeps it unread. */
  unseenTold?: ThreadUnseenTold;
  /** Closed here as `moved`: the node it went to (the open copy lives there now). */
  movedTo?: ThreadMove;
  /** Closed here as merged: the thread it went into (thread-merged-record.ts), its messages there. */
  mergedInto?: ThreadMerged;
  /** On a merged record only: who opened the thread, the node or a message of his (thread-merged-record.ts). An older version keeps it unread. */
  opened?: ThreadOpened;
  /** It came from this node with its work: his messages and that node's answers came with it. */
  movedFrom?: ThreadMove;
  /** The node said this thread's ask is the decision a task of its team already asks (thread-task-ask.ts). */
  askOwner?: ThreadAskOwner;
  /** The decision it waits on him for: minted each time it enters needs, kept while only its words change (thread-popup.ts stampAskIds). */
  askId?: string;
  /**
   * The `askId` Walnut gave this card because its words look like another question's (ask-id-words.ts):
   * no certain match for a merge. Applies only while it names `askId` (the bare id, or `apart:<id>` written
   * since the screen reads it too: ask-id-words.ts WORDS_APART); absent: certain. An older version keeps it unread.
   */
  askIdByWords?: string;
  /** The decision letter this thread holds (experiment letters_as_threads, letter-thread-model.ts). */
  letter?: ThreadLetter;
  /** The Board choice this thread holds (experiment brief_off, choice-thread-model.ts). */
  choice?: ThreadChoice;
  /**
   * He acknowledged it while its work was still open (experiment ack_means_known, thread-ack.ts):
   * he knows where it stands, so it went pending instead of closing: Known (thread-known.ts). An
   * older build keeps it unread.
   */
  ackedAt?: string;
  /**
   * Whether what he acknowledged held its result (thread-known.ts ackHoldsResult): true when it
   * stood answered or needs then, and no status line writes it again; false when he acknowledged it
   * before its result was in. Absent on older acks: read as true.
   */
  ackedResult?: boolean;
  /** When nothing was open any more on that acknowledged thread (the node was told then): once per ack; Walnut settles it KNOWN_CLOSE_MS later. */
  ackDone?: string;
  /** Where it went from Acknowledged (the node's `place`, or Walnut's rule after KNOWN_CLOSE_MS), with why (thread-known.ts). */
  ackPlaced?: AckPlaced;
  /** The task's own ask (its report's FOR_USER_ASK) lives on this thread: it reads needs while the task asks it (thread-report-ask.ts). */
  reportAsk?: ThreadReportAsk;
  /** Walnut opened it for the task's question (experiment ask_threads, org/ask-threads.ts): the decision it was opened for. */
  askThread?: ThreadAskMark;
  /** In needs: the choices he picks from with one click, 1 to ASK_OPTIONS_MAX (thread-options.ts); gone when it leaves needs. */
  options?: AskOption[];
  /** His presses on it still in reach of their Undo: what each changed (thread-ack-undo.ts). An older build keeps it unread. */
  ackUndo?: AckUndo[];
  /**
   * Several replies he has not read, combined into one (experiment threads_compact, thread-compact.ts):
   * an added record that marks nothing read and changes no other field; drawn only while its newest
   * part and two or more of its parts are still unread (compactDrawnOf). After his Undo it stays as a
   * memory with `undone` and no words, never drawn. An older build keeps it unread (normalizeThread
   * spreads unknown fields).
   */
  compact?: ThreadCompact;
  /**
   * Its agent flagged its words as no longer holding, with one line of why (experiment threads_organize,
   * organize/outdated.ts): it never closes or moves the card and marks nothing read. Dropped when the
   * node writes a new answer or summary on it, or it closes. An older build keeps it unread
   * (normalizeThread spreads unknown fields).
   */
  outdated?: ThreadOutdated;
}

/**
 * Walnut put the task's own ask on this thread (thread-report-ask.ts): the decision id the task's
 * Action needed item carries, and when. Stored as the place only; whether the thread reads needs is
 * read from the task on every read. An older build keeps it unread (normalizeThread spreads unknown fields).
 */
export interface ThreadReportAsk {
  id: string;
  at: string;
  /** The question when it was placed, for the record (the read shows the task's words now). */
  ask?: string;
}

/**
 * The mark of a thread Walnut opened for a task's question (org/ask-threads.ts): the decision id it
 * was opened for, and when. A task that does not keep Threads is served only threads with it. An
 * older build keeps it unread (normalizeThread spreads unknown fields).
 */
export interface ThreadAskMark {
  id: string;
  at: string;
}

/**
 * The task whose Needs you asks the decision a thread waits on him for (patch `ask_owner`,
 * threads-store.ts): the thread reads as a pointer to that ask, not a second ask, while that task
 * still asks it (thread-task-ask.ts threadAskedIn). `decision`/`ask`: that task's decision id and
 * words when it was named, so a different decision there later restores the thread's own ask.
 * An older build keeps it unread (normalizeThread spreads unknown fields).
 */
export interface ThreadAskOwner {
  task: string;
  decision?: string;
  ask?: string;
  at: string;
  by: ThreadWriter;
}

export interface ThreadRecheck {
  since: string;
  at: string;
  why: 'reply' | 'needs';
  /** Recorded before the send and not confirmed after it: not delivered (yet). */
  pending?: boolean;
  /** Reply reminders before this one in a row, with no new message from him between them: each
   *  repeat waits twice as long as the one before (thread-recheck.ts repeatGapMs). Absent = 0. */
  repeats?: number;
}

/** The end of its work a thread's node was last told about (thread-work-ended.ts): `end` when that work ended, `at` when the note went. */
export interface ThreadEndedTold {
  end: string;
  at: string;
  /** Recorded before the send and not confirmed after it: not delivered (yet). */
  pending?: boolean;
}

/** The batch of unread replies a thread's node was last asked about (thread-unseen-ask.ts): `batch` names its newest reply, `at` when the note went. */
export interface ThreadUnseenTold {
  batch: string;
  at: string;
  /** Recorded before the send and not confirmed after it: not delivered (yet). */
  pending?: boolean;
}

export interface ThreadsFile {
  version: 1;
  taskId: string;
  threads: OrgThread[];
}

export type ThreadErrorCode = 'no_thread' | 'no_message' | 'bad_input' | 'thread_closed' | 'thread_changed' | 'last_message' | 'same_thread' | 'not_reacted' | 'user_kind' | 'watched_by_user' | 'same_ask' | 'same_node' | 'reply_pending' | 'needs_options' | 'returned_ask' | 'other_open_asks' | 'same_subject' | 'he_has_it' | 'own_question' | 'not_on_card' | 'no_answer' | 'already_read' | 'undo_gone' | 'first_request' | 'nothing_to_read' | 'thread_elsewhere';

export class ThreadError extends Error {
  /** A merge's refusal: its reason (thread-merge-way.ts MERGE_REFUSALS). */
  mergeRefusal?: MergeRefusal;
  constructor(public code: ThreadErrorCode, public status: number, message: string) {
    super(message);
    this.name = 'ThreadError';
  }
}

/** The keys of a patch that only acknowledge: a patch of nothing else carries nothing but its Acknowledge. */
const ACK_ONLY_KEYS: ReadonlySet<string> = new Set(['ack_answer', 'ack_answer_at', 'ack_answers', 'ack_skip_stale', 'user_words']);
/** The patch carries something besides its Acknowledge (a state, a reply, a close...). Pure. */
export function patchCarriesMore(patch: object): boolean {
  return Object.entries(patch).some(([k, v]) => v !== undefined && !ACK_ONLY_KEYS.has(k));
}

/**
 * What a write by `by` names in ack_answers that it may not read: holding words with real words
 * (heldForHisAct) are his own to read, so a node's or an agent's write leaves them out, each told as
 * `he_has_it` (the store's `door.told`, the op's "Not read"). His own press (`human`) names none. Pure.
 */
export function heldNamedOf(t: Pick<OrgThread, 'messages'>, patch: Pick<ThreadPatch, 'ack_answer' | 'ack_answer_at' | 'ack_answers'>, by: ThreadWriter): Array<{ id: string; code: 'he_has_it' }> {
  if (by === 'human') return [];
  return (ackSeenOf(patch) ?? []).filter((s) => heldForHisAct(t.messages.find((m) => m.id === s.id)?.answer)).map((s) => ({ id: s.id, code: 'he_has_it' as const }));
}

/**
 * The answers a write acknowledges (ackSeenOf), as `by` may read them: the ones heldNamedOf names are
 * left out. A write that names only such words is refused (409 he_has_it) when it carries nothing
 * else (`more`, patchCarriesMore); with a state or a reply beside it the rest of the write goes on and
 * its Acknowledge reads nothing (null). His own press (`human`) reads what it names. The ONE reading
 * of it for both places a write reads ack_answers (updateThread, threads-store.ts ackLastIsClose).
 */
export function ackSeenFor(t: Pick<OrgThread, 'id' | 'messages'>, patch: Pick<ThreadPatch, 'ack_answer' | 'ack_answer_at' | 'ack_answers'>, by: ThreadWriter, more = patchCarriesMore(patch)): AckSeen[] | null {
  const named = ackSeenOf(patch);
  if (!named || by === 'human') return named;
  const held = new Set(heldNamedOf(t, patch, by).map((s) => s.id));
  const seen = named.filter((s) => !held.has(s.id));
  if (named.length && !seen.length) {
    if (more) return null;
    throw new ThreadError('he_has_it', 409, `Thread ${t.id}: the holding words named are his to read on his card; only his own Acknowledge or reply there reads them.`);
  }
  return seen;
}


export function newThreadId(): string { return `th-${crypto.randomBytes(6).toString('hex')}`; }

/**
 * A new thread holding one message of his: the ONE place such a thread is made (fileMessage, the
 * split; tests/core/org/thread-for-now.test.ts counts its callers and refuses a thread literal with
 * his message anywhere else). `filed`: Walnut filed his message here, so with threads_one_matter the
 * thread is still unplaced until the turn that answers it places it (forNowMark, thread-for-now.ts).
 * `split`: the node took the message out of another thread, which placed it. Pure but for the switch.
 */
export function hisMessageThread(message: ThreadMessage, t: { id?: string; title: string; createdAt: string; updatedAt: string; by: ThreadWriter }, how: { filed: { via: string; threadId?: string; asksLines?: boolean } } | { split: string }): OrgThread {
  return {
    id: t.id && THREAD_ID_RE.test(t.id) ? t.id : newThreadId(),
    title: t.title, state: 'new', messages: [message], createdAt: t.createdAt, updatedAt: t.updatedAt, by: t.by,
    ...('filed' in how ? forNowMark(how.filed, t.createdAt) : { splitOut: how.split }),
  };
}
export function newThreadMessageId(): string { return `tm-${crypto.randomBytes(6).toString('hex')}`; }
/**
 * The id of a message of the node (a reply, its first post): opaque, never its number
 * (thread-message-numbers.ts). From `seed` (the write and the message's place in it) when given, so
 * a write's step run again (the database may) gives the same ids; else random.
 */
export function newReplyId(seed?: string): string {
  return `rp-${seed === undefined ? crypto.randomBytes(6).toString('hex') : crypto.createHash('sha256').update(seed).digest('hex').slice(0, 12)}`;
}

export function emptyThreads(taskId: string): ThreadsFile {
  return { version: 1, taskId, threads: [] };
}

/**
 * Walnut's stand-in title: the first line with words in it, cut to a readable length; a picture
 * alone is named in the letter language. A code or a password is never its words (credential-text.ts):
 * a line that is only one is skipped, one named in a line is masked, and a message of nothing else
 * is named as one.
 */
export function fallbackTitle(text: string, lang: LetterLang = 'en', quoteOff = false): string {
  // threads_matter_home: his own words name it, never the words he quoted (thread-matter-home.ts withoutQuoted).
  if (quoteOff) {
    const own = withoutQuoted(text);
    if (own !== text) return own.trim() ? fallbackTitle(own, lang) : QUOTE_TITLE_WORDS[lang]();
  }
  const cleaned = withoutCredentials(text);
  if (text.trim() && nothingLeft(cleaned)) return CREDENTIAL_TITLE_WORDS[lang]();
  const line = cleaned.split('\n').map((l) => l.replace(/^[>#*\-\s]+/, '').trim()).find(Boolean) ?? '';
  return clip(line || PICTURE_TITLE_WORDS[lang](), 80);
}

/**
 * A thread title as stored, whoever wrote it: Walnut's own stand-in (`derived`, the thread not yet
 * `titled`) by the whole rule, so one cut before the rule existed reads clean; a title the node or he
 * wrote by the rule for written titles (a ticket number stays). A title of nothing else gives way to
 * the stand-in of the thread's first words (`firstText`). Every read (normalizeThreads) and write
 * (mutateThreads, updateThread, openThread) goes through it.
 */
export function credentialFreeTitle(
  title: string, firstText: string | undefined, lang: LetterLang = 'en', derived = false,
  /** The thread it names (`<task>:<thread>`): a written title's original is kept for a better rule (credential-originals.ts). */
  key?: string,
): string {
  const standIn = (): string => (firstText?.trim() ? fallbackTitle(firstText, lang) : CREDENTIAL_TITLE_WORDS[lang]());
  if (derived) {
    // Walnut's stand-in with a mask in it is cut again from the first message's words, so a better rule redoes it;
    // one with none stays as it is (another writer may have set it).
    if (firstText?.trim() && title.includes(CREDENTIAL_MASK)) return fallbackTitle(firstText, lang);
    const cleaned = withoutCredentials(title);
    return title.trim() && nothingLeft(cleaned) ? standIn() : cleaned;
  }
  return key ? maskedView({ kind: 'thread', key, field: 'title' }, title, 'written', standIn) : writtenTitleWithoutCredentials(title, standIn);
}

/** The file with every title through credentialFreeTitle (the held one and a merged record's too); the same file when none changes. */
export function credentialFreeTitles(file: ThreadsFile, lang: LetterLang = 'en'): ThreadsFile {
  let changed = false;
  const threads = file.threads.map((t) => {
    // Its first lines are all a stand-in title reads (a long first message is not walked whole on every read).
    const first = (t.opener?.text ?? t.messages[0]?.text)?.slice(0, 4000);
    let title = t.title ? credentialFreeTitle(t.title, first, lang, !t.titled, `${file.taskId}:${t.id}`) : t.title;
    // A write that knew no language (updateThread, openThread) named it in English: his language here.
    if (lang !== 'en' && title === CREDENTIAL_TITLE_WORDS.en()) title = CREDENTIAL_TITLE_WORDS[lang]();
    const held = t.titleHeld ? credentialFreeTitle(t.titleHeld.title, first, lang) : undefined;
    // A merged thread's record keeps the title of the thread it went into, as it was then.
    const into = t.mergedInto ? credentialFreeTitle(t.mergedInto.title, undefined, lang) : undefined;
    if (title === t.title && held === t.titleHeld?.title && into === t.mergedInto?.title) return t;
    changed = true;
    return {
      ...t, title,
      ...(t.titleHeld && held !== undefined ? { titleHeld: { ...t.titleHeld, title: held } } : {}),
      ...(t.mergedInto && into !== undefined ? { mergedInto: { ...t.mergedInto, title: into } } : {}),
    };
  });
  return changed ? { ...file, threads } : file;
}

const isStr = (v: unknown): v is string => typeof v === 'string';

/**
 * The summary's writer as read from disk: kept only with a summary and a writer named. A summary
 * from before the writer was recorded keeps none, so it reads as unknown, never as the node's
 * current session.
 */
function normalizeReplySource(t: OrgThread): void {
  const { reply_by: by, reply_sid: sid, reply_host: host } = t;
  delete t.reply_by;
  delete t.reply_sid;
  delete t.reply_host;
  if (!t.reply || !isStr(by) || !by) return;
  t.reply_by = by;
  const s = by === 'human' ? undefined : verifiedSource({ sid: sid ?? '', host });
  if (s) { t.reply_sid = s.sid; if (s.host) t.reply_host = s.host; }
}

/**
 * The summary written: its writer goes with it. Called only when the words change. The one writer of
 * a thread's `reply` (tests/core/org/reply-writers-guard.test.ts).
 * `by` null: a word whose writer was never recorded stays unknown (mergeThreads), never guessed.
 */
export function setReply(next: OrgThread, text: string | undefined, by: ThreadWriter | null, source: ThreadTextSource | undefined): void {
  // Any other write of the summary is no longer the chat reply itself (OrgThread.replyIs).
  delete next.replyIs;
  delete next.replyWhole;
  delete next.replyEarlier;
  delete next.replyKey;
  // New words: the latest line over the old ones goes, unless the same write gives one (thread-latest-write.ts applyLatest).
  // threads_explicit_open: `latest` is the thread's TL;DR, what it is and where it stands, written at its
  // open and kept current by the node: new words never take it off, and it keeps no time older than
  // theirs, so the card's head goes on showing it (QA 2026-12-18: the reply wiped it, the card showed a title alone).
  if (explicitOpenNow() && next.latest) delete next.latest_at;
  else { delete next.latest; delete next.latest_at; }
  delete next.reply_by;
  delete next.reply_sid;
  delete next.reply_host;
  if (!text) { delete next.reply; return; }
  next.reply = text;
  if (by === null) return;
  next.reply_by = by;
  const s = by === 'human' ? undefined : verifiedSource(source);
  if (s) { next.reply_sid = s.sid; if (s.host) next.reply_host = s.host; }
}

function normalizeMessage(m: unknown): ThreadMessage | null {
  if (!m || typeof m !== 'object') return null;
  const x = m as Partial<ThreadMessage>;
  if (!isStr(x.id) || !isStr(x.at) || !isStr(x.text)) return null;
  const next = { ...x, via: isStr(x.via) ? x.via : 'chat', ...(Array.isArray(x.images) ? { images: x.images.filter(isStr) } : {}) } as ThreadMessage;
  if (next.readAt !== undefined && !(isStr(next.readAt) && Number.isFinite(Date.parse(next.readAt)))) delete next.readAt;
  if (next.joined !== undefined && next.joined !== 'recent') delete next.joined;
  if (next.home !== undefined && !MATTER_HOMES.includes(next.home)) delete next.home;
  if (next.readsNothing !== undefined && next.readsNothing !== true) delete next.readsNothing;
  if (next.arrivedAt !== undefined && !(isStr(next.arrivedAt) && Number.isFinite(Date.parse(next.arrivedAt)))) delete next.arrivedAt;
  if (next.mergedFrom !== undefined && !isStr(next.mergedFrom)) delete next.mergedFrom;
  if (next.notLive !== undefined && next.notLive !== true) delete next.notLive;
  if (next.inBox !== undefined && next.inBox !== true) delete next.inBox;
  if (next.chose !== undefined && next.chose !== true) delete next.chose;
  if (next.act !== undefined && next.act !== true) delete next.act;
  if (next.delivery?.earlierRows !== undefined && !(Array.isArray(next.delivery.earlierRows) && next.delivery.earlierRows.every(isStr))) {
    const { earlierRows: _bad, ...delivery } = next.delivery;
    next.delivery = delivery;
  }
  if (next.answer && !(typeof next.answer === 'object' && isStr(next.answer.text) && isStr(next.answer.at))) delete next.answer;
  else if (next.answer) next.answer = withFiledAt(withHandedTo(withSource(next.answer, false)));
  return normalizeRequestFields(normalizedAnswerOff(withoutErrorAnswer(next)));
}

/** A stored answer's `filedAt` as kept: a time, else none (it reads by `at` alone, as before). */
function withFiledAt(a: ThreadAnswer): ThreadAnswer {
  if (a.filedAt === undefined || (isStr(a.filedAt) && Number.isFinite(Date.parse(a.filedAt)))) return a;
  const { filedAt: _bad, ...rest } = a;
  return rest;
}

/**
 * A stored answer's id lists (`handedTo`, `handedAsks`, `resultOfAsks`) as kept: a short list of ids each, else none
 * (a hand-edited file, another writer: the card maps it).
 */
function withHandedTo(a: ThreadAnswer): ThreadAnswer {
  let out = a;
  for (const k of ['handedTo', 'handedAsks', 'resultOfAsks'] as const) {
    const v = out[k];
    if (v === undefined) continue;
    if (Array.isArray(v) && v.every((x) => isStr(x) && x.length > 0 && x.length <= 128)) { if (v.length > HANDED_TO_MAX) out = { ...out, [k]: v.slice(0, HANDED_TO_MAX) }; continue; }
    const { [k]: _bad, ...rest } = out;
    out = rest;
  }
  // When the hand-off's requests were all settled: an ISO time, else none.
  if (out.handedSettledAt !== undefined && !(isStr(out.handedSettledAt) && Number.isFinite(Date.parse(out.handedSettledAt)))) { const { handedSettledAt: _bad, ...rest } = out; out = rest; }
  // Found in the records for an older row: true beside its requests, else none.
  if (out.handedAsksFound !== undefined && !(out.handedAsksFound === true && out.handedAsks?.length)) { const { handedAsksFound: _bad, ...rest } = out; out = rest; }
  return out;
}

/**
 * A stored answer that is an engine's error line reads as no answer (engine-error-row.ts; 2026-12-01,
 * one was kept as his answer): the message waits for the node's words, which are filed under it as
 * usual. Read so by both stores (here and threads-db.ts loadNode); a write stores the message
 * without it. An older release reads such a message as unanswered and looks for its answer again.
 */
export function withoutErrorAnswer<M extends { answer?: { text?: unknown } }>(m: M): M {
  if (!m.answer || !isEngineErrorText(typeof m.answer.text === 'string' ? m.answer.text : '')) return m;
  const { answer: _error, ...rest } = m;
  return rest as M;
}

/** OrgThread.handQuoted as kept: well-formed marks only, at most HAND_QUOTE_MARKS_MAX. Pure. */
function normalizeHandQuoted(raw: unknown): HandQuoteMark[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((m): m is HandQuoteMark => !!m && typeof m === 'object' && isStr(m.task) && isStr(m.at)
    && Array.isArray(m.messages) && m.messages.every(isStr) && (m.sid === undefined || isStr(m.sid)))
    .map((m) => ({ task: m.task, at: m.at, messages: m.messages.slice(0, 20), ...(m.sid ? { sid: m.sid } : {}) }))
    .slice(-HAND_QUOTE_MARKS_MAX);
}

/** One thread read from disk: what every reader relies on is there, or the thread is left out. */
function normalizeThread(t: unknown): OrgThread | null {
  if (!t || typeof t !== 'object') return null;
  const x = t as Partial<OrgThread>;
  if (!isStr(x.id) || !Array.isArray(x.messages)) return null;
  const messages = x.messages.map(normalizeMessage).filter((m): m is ThreadMessage => !!m);
  // A merged thread's record (thread-merged-record.ts): only where it went.
  const record = normalizeMergedRecord(x, messages.length);
  if (record) return record;
  // A moved thread's pointer (relocateThreadOut): only where it lives now.
  if (!messages.length && !x.opener && validMove(x.movedTo) && x.closed && isStr(x.title) && isStr(x.updatedAt)) {
    // No record of his presses: a pointer is no card he can take a press back on (thread-ack-undo.ts).
    // Nor a record of combined replies: a pointer holds no reply (thread-compact.ts).
    // Nor an Outdated flag: a pointer holds no words (organize/outdated.ts).
    const { ackUndo: _undo, compact: _compact, outdated: _outdated, ...kept } = x;
    return { ...kept, id: x.id, title: x.title, state: THREAD_STATES.includes(x.state as ThreadState) ? x.state as ThreadState : 'new', messages: [], createdAt: isStr(x.createdAt) ? x.createdAt : x.updatedAt, updatedAt: x.updatedAt, closed: { ...x.closed, by: isStr(x.closed.by) ? x.closed.by : 'human', at: isStr(x.closed.at) ? x.closed.at : x.updatedAt } } as OrgThread;
  }
  const o = x.opener;
  const opener = o && typeof o === 'object' && isStr(o.text) && isStr(o.at)
    ? withSource({ ...o, from: THREAD_SOURCES.includes(o.from) ? o.from : 'node' } as ThreadOpener, o.by === 'human')
    : undefined;
  if (!messages.length && !opener) return null;
  const firstAt = opener?.at ?? messages[0].at;
  const updatedAt = isStr(x.updatedAt) ? x.updatedAt : messages[messages.length - 1]?.at ?? firstAt;
  const next: OrgThread = {
    ...x, id: x.id, messages, updatedAt, createdAt: isStr(x.createdAt) ? x.createdAt : firstAt,
    title: isStr(x.title) && x.title.trim() ? x.title : fallbackTitle(opener?.text ?? messages[0].text),
    state: THREAD_STATES.includes(x.state as ThreadState) ? x.state as ThreadState : 'new',
  };
  if (x.closed) {
    if (typeof x.closed === 'object' && THREAD_CLOSE_HOWS.includes(x.closed.how)) {
      next.closed = { ...x.closed, at: isStr(x.closed.at) ? x.closed.at : updatedAt, by: isStr(x.closed.by) ? x.closed.by : 'human' };
    } else delete next.closed;
  }
  if (opener) next.opener = normalizeRequestFields(opener); else delete next.opener;
  if (next.tno !== undefined && !validTno(next.tno)) delete next.tno;
  if (next.splitOut !== undefined && !isStr(next.splitOut)) delete next.splitOut;
  if (next.forNow !== undefined && !isStr(next.forNow)) delete next.forNow;
  if (next.description !== undefined && (!isStr(next.description) || !next.description.trim())) delete next.description;
  if (next.chatOpenedBy !== undefined && (!isStr(next.chatOpenedBy) || !next.chatOpenedBy)) delete next.chatOpenedBy;
  // The chat-only mark rides on forNow: without it, it goes too.
  if (next.chatOnly !== undefined && (!isStr(next.chatOnly) || next.forNow === undefined)) delete next.chatOnly;
  if (next.apart !== undefined && !(next.apart && typeof next.apart === 'object' && isStr(next.apart.reason) && Array.isArray(next.apart.from))) delete next.apart;
  // A record's `why` that is no short string, or a `msg` that is no string, is dropped (review r27 m5: reply-thread.ts apartOutTo reads them).
  if (next.apartOut !== undefined) { const o = Array.isArray(next.apartOut) ? next.apartOut.filter((e) => e && typeof e === 'object' && isStr(e.to) && isStr(e.title) && isStr(e.sid) && isStr(e.at)).map((e) => (e.why === undefined || (isStr(e.why) && e.why.length <= 300) ? e : (({ why: _w, ...rest }) => rest)(e))).map((e) => (e.msg === undefined || isStr(e.msg) ? e : (({ msg: _m, ...rest }) => rest)(e))) : []; if (o.length) next.apartOut = o; else delete next.apartOut; }
  if (next.joinAfter !== undefined) { const j = normalizeJoinAfter(next.joinAfter); if (j) next.joinAfter = j; else delete next.joinAfter; }
  if (next.foldedUnder !== undefined) { const f = normalizeFoldedUnder(next.foldedUnder); if (f) next.foldedUnder = f; else delete next.foldedUnder; }
  if (next.wordsOver !== undefined) { const w = normalizeWordsOver(next.wordsOver); if (w) next.wordsOver = w; else delete next.wordsOver; }
  if (next.branchOf !== undefined) { const b = normalizeBranchOf(next.branchOf, next.id); if (b) next.branchOf = b; else delete next.branchOf; }
  if (next.branchRefused !== undefined) { const r = normalizeBranchRefused(next.branchRefused); if (r) next.branchRefused = r; else delete next.branchRefused; }
  if (next.layersRead !== undefined && !(isStr(next.layersRead) && Number.isFinite(Date.parse(next.layersRead)))) delete next.layersRead;
  if (next.fullTold !== undefined) { const f = normalizeFullTold(next.fullTold); if (f) next.fullTold = f; else delete next.fullTold; }
  if (next.askRead !== undefined) { const m = normalizeAskRead(next.askRead); if (m) next.askRead = m; else delete next.askRead; }
  if (next.handQuoted !== undefined) { const q = normalizeHandQuoted(next.handQuoted); if (q.length) next.handQuoted = q; else delete next.handQuoted; }
  if (next.turnWrites !== undefined) { const w = normalizeTurnWrites(next.turnWrites); if (w) next.turnWrites = w; else delete next.turnWrites; }
  if (next.quoteKept !== undefined && !(next.quoteKept && typeof next.quoteKept === 'object' && isStr(next.quoteKept.owners) && isStr(next.quoteKept.at))) delete next.quoteKept;
  normalizeReplySource(next);
  if (next.snoozed && !(typeof next.snoozed === 'object' && isStr(next.snoozed.until) && isStr(next.snoozed.at) && Number.isFinite(Date.parse(next.snoozed.until)))) delete next.snoozed;
  if (next.replyAt !== undefined && !(isStr(next.replyAt) && next.reply)) delete next.replyAt;
  if (next.recheck && !(typeof next.recheck === 'object' && isStr(next.recheck.since) && isStr(next.recheck.at))) delete next.recheck;
  if (next.endedTold !== undefined && !(next.endedTold && typeof next.endedTold === 'object' && isStr(next.endedTold.end) && isStr(next.endedTold.at))) delete next.endedTold;
  if (next.unseenTold !== undefined && !(next.unseenTold && typeof next.unseenTold === 'object' && isStr(next.unseenTold.batch) && isStr(next.unseenTold.at))) delete next.unseenTold;
  // A repeat count that is not a whole number of at least 1 is dropped (absent reads as none, thread-recheck.ts repeatGapMs).
  if (next.recheck && 'repeats' in next.recheck) {
    const n = next.recheck.repeats;
    if (!(typeof n === 'number' && Number.isInteger(n) && n > 0)) {
      const { repeats: _drop, ...rest } = next.recheck;
      next.recheck = rest;
    }
  }
  liftLegacyWatch(next);
  if (next.watched && !(typeof next.watched === 'object' && isStr(next.watched.at) && Number.isFinite(Date.parse(next.watched.at)))) delete next.watched;
  else if (next.watched && !isStr(next.watched.by)) next.watched = { ...next.watched, by: 'human' };
  if (next.known && !(typeof next.known === 'object' && isStr(next.known.through) && messages.some((m) => m.id === next.known!.through))) delete next.known;
  if (next.reactedAt !== undefined && !(isStr(next.reactedAt) && Number.isFinite(Date.parse(next.reactedAt)))) delete next.reactedAt;
  if (next.entriesRead !== undefined) {
    const r = next.entriesRead as Record<string, unknown> | null;
    const kept = r && typeof r === 'object' ? Object.fromEntries((['opener', 'description'] as const).filter((k) => isStr(r[k])).map((k) => [k, r[k] as string])) : {};
    if (Object.keys(kept).length) next.entriesRead = kept; else delete next.entriesRead;
  }
  if (next.needsAt !== undefined && !(isStr(next.needsAt) && Number.isFinite(Date.parse(next.needsAt)))) delete next.needsAt;
  if (!validMove(next.movedTo)) delete next.movedTo;
  if (next.mergedInto !== undefined && !(next.closed && validMerged(next.mergedInto))) delete next.mergedInto;
  if (next.was !== undefined) {
    const was = Array.isArray(next.was) ? next.was.filter((id) => isStr(id) && id !== next.id).slice(0, THREAD_WAS_MAX) : [];
    if (was.length) next.was = was; else delete next.was;
  }
  if (next.wasBy !== undefined) {
    const by = typeof next.wasBy === 'object' && next.wasBy ? Object.entries(next.wasBy).filter(([id, v]) => next.was?.includes(id) && isStr(v?.by) && isStr(v?.at)) : [];
    if (by.length) next.wasBy = Object.fromEntries(by); else delete next.wasBy;
  }
  if (!validMove(next.movedFrom)) delete next.movedFrom;
  // A keep older than the thread's last move came along with it (an older version moves it and keeps
  // the field): it was made on the node the thread left, so it says nothing here (review 2026-12-04).
  if (next.quoteKept && next.movedFrom && next.movedFrom.at > next.quoteKept.at) delete next.quoteKept;
  // A mark of an id the card no longer holds says nothing (ask-id-words.ts).
  if (next.askIdByWords !== undefined && !marksAskId(next.askIdByWords, next.askId)) delete next.askIdByWords;
  if (next.askOwner && !(typeof next.askOwner === 'object' && isStr(next.askOwner.task) && next.askOwner.task && isStr(next.askOwner.at))) delete next.askOwner;
  if (next.ackedResult !== undefined && typeof next.ackedResult !== 'boolean') delete next.ackedResult;
  if (next.lineReplyAt !== undefined && !isStr(next.lineReplyAt)) delete next.lineReplyAt;
  if (next.doneAt !== undefined && !(isStr(next.doneAt) && Number.isFinite(Date.parse(next.doneAt)))) delete next.doneAt;
  // A titled thread holds nothing (an older build titled it without clearing the hold: review).
  if (next.titleHeld !== undefined && (next.titled || !(typeof next.titleHeld === 'object' && isStr(next.titleHeld.title) && THREAD_ID_RE.test(String(next.titleHeld.like)) && isStr(next.titleHeld.at)))) delete next.titleHeld;
  for (const k of ['ackedAt', 'ackDone'] as const) if (next[k] !== undefined && !(isStr(next[k]) && Number.isFinite(Date.parse(next[k]!)))) delete next[k];
  if (next.ackPlaced !== undefined && !validAckPlaced(next.ackPlaced)) delete next.ackPlaced;
  if (next.ackUndo !== undefined) { const kept = validAckUndo(next.ackUndo); if (kept.length) next.ackUndo = kept; else delete next.ackUndo; }
  if (next.compact !== undefined) { const c = normalizeCompact(next.compact); if (c) next.compact = c; else delete next.compact; }
  // An Outdated flag stands only whole, on an open card the node wrote nothing on since (organize/outdated.ts).
  if (next.outdated !== undefined) { const o = validOutdated(next.outdated); if (o && outdatedHolds({ ...next, outdated: o })) next.outdated = o; else delete next.outdated; }
  const letter = next.letter !== undefined ? normalizeThreadLetter(next.letter) : undefined;
  if (letter) next.letter = letter; else delete next.letter;
  const choice = next.choice !== undefined ? normalizeThreadChoice(next.choice) : undefined;
  if (choice) next.choice = choice; else delete next.choice;
  if (next.reportAsk && !(typeof next.reportAsk === 'object' && isStr(next.reportAsk.id) && next.reportAsk.id && isStr(next.reportAsk.at))) delete next.reportAsk;
  if (next.askThread !== undefined && !(next.askThread && typeof next.askThread === 'object' && isStr(next.askThread.id) && next.askThread.id && isStr(next.askThread.at))) delete next.askThread;
  if (next.options !== undefined) { const o = next.state === 'needs' && !next.closed ? storedOptions(next.options) : undefined; if (o) next.options = o; else delete next.options; }
  // A raw opening tag stored before the readers took inline ones reads as none (thread-open-tags.ts);
  // a box a message names that is no box here any more is dropped (thread-box-follow-up.ts).
  return withLiveRe(withoutOpeningTagsIn(next));
}

function validAckPlaced(p: unknown): p is AckPlaced {
  const x = p as Partial<AckPlaced> | undefined;
  return !!x && typeof x === 'object' && (ACK_PLACES as readonly string[]).includes(x.to as string) && (x.by === 'node' || x.by === 'walnut')
    && isStr(x.at) && Number.isFinite(Date.parse(x.at)) && (x.why === undefined || isStr(x.why));
}

function validMove(m: unknown): m is ThreadMove {
  const x = m as Partial<ThreadMove> | undefined;
  return !!x && typeof x === 'object' && isStr(x.task) && isStr(x.title) && isStr(x.at);
}

/** A file read from disk, made safe to work on (an old or hand-edited one included). */
/**
 * A summary written before `replyAt` existed gets the best time Walnut can still tell, once, at the
 * first write after (threads-store.ts mutateThreads, before the write itself): the node's last
 * change when it made the last one, else the node's latest words before his last message, else the
 * thread's start. Never later than the truth can be once he wrote after it, so a state-only write of
 * the node afterwards never makes an old summary read current (review 2026-11-08: "Is it you?" stayed
 * on the card after he answered, once the node set a state). Pure; the same file when none lacks it.
 */
export function stampLegacyReplyAt(file: ThreadsFile): ThreadsFile {
  let changed = false;
  const threads = file.threads.map((t) => {
    if (t.replyAt || !t.reply?.trim()) return t;
    changed = true;
    return { ...t, replyAt: legacySummaryAt(t) };
  });
  return changed ? { ...file, threads } : file;
}

/**
 * The best time Walnut can still tell for a summary written before `replyAt` existed. The node's last
 * change stands in only while it is older than his last message: one after it may have been only a
 * state or a title, and stamped it would read as the reply to him (thread-reply-standing.ts), so the
 * node's newest word before his message stands in then (he is reminded once more at worst).
 */
function legacySummaryAt(t: OrgThread): string {
  const lastHis = hisLastAt(t);
  if (t.by && t.by !== 'human' && t.updatedAt && (!lastHis || t.updatedAt < lastHis)) return t.updatedAt;
  const said = [t.opener?.at, ...t.messages.map((m) => m.answer?.at)]
    .filter((at): at is string => !!at && (!lastHis || at < lastHis));
  return said.reduce((a, at) => (at > a ? at : a), '') || t.createdAt;
}

export function normalizeThreads(raw: unknown, taskId: string, lang: LetterLang = 'en'): ThreadsFile {
  const f = raw && typeof raw === 'object' ? raw as Partial<ThreadsFile> : {};
  const threads = Array.isArray(f.threads) ? f.threads.map(normalizeThread).filter((t): t is OrgThread => !!t) : [];
  // Every title the file holds as it is read, a merged or moved thread's record and one written before the rule too.
  return credentialFreeTitles({ version: 1, taskId, threads }, lang);
}

export function isOpen(t: OrgThread): boolean { return !t.closed; }

/**
 * A thread Walnut opened for the task's question (experiment ask_threads, ask-threads.ts) that still
 * holds it: while the ask stands its card IS that question, so no line closes it, no merge moves it
 * away and no check pairs it as a repeat (its place would go with it). Pure.
 */
export function askQuestionStands(t: Pick<OrgThread, 'askThread' | 'reportAsk' | 'closed' | 'movedTo'>): boolean {
  return !!t.askThread && !!t.reportAsk && !t.closed && !t.movedTo;
}

/**
 * A pin (the watch's older name, 2026-11-03 to 11-23) is read as a watch from that time, by whoever
 * pinned it; the old field goes. In place, on a thread read from a file or the Threads database.
 */
export function liftLegacyWatch(t: OrgThread): OrgThread {
  const raw = t as OrgThread & { pinned?: unknown };
  if (!('pinned' in raw)) return t;
  const pin = raw.pinned as Partial<ThreadWatched> | null | undefined;
  delete raw.pinned;
  if (!raw.watched && pin && typeof pin === 'object' && typeof pin.at === 'string' && !raw.closed) raw.watched = { at: pin.at, by: (typeof pin.by === 'string' ? pin.by : 'human') as ThreadWriter };
  return t;
}

/** Open threads first (newest change first), then closed ones (newest close first). */
export function sortedThreads(threads: readonly OrgThread[]): OrgThread[] {
  const open = threads.filter(isOpen).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const closed = threads.filter((t) => !isOpen(t)).sort((a, b) => (b.closed!.at).localeCompare(a.closed!.at));
  return [...open, ...closed];
}

/** Drop the closed threads past their week (and past the cap), as of `at`. */
function prune(threads: OrgThread[], at: string): OrgThread[] {
  const now = Date.parse(at);
  const expired = (t: OrgThread) => Number.isFinite(now) && now - Date.parse(t.closed!.at) > CLOSED_KEEP_MS;
  // A closed thread still holding a reply of his on its way, or a finished close he has not read, stays (closedKept).
  const closed = threads.filter((t) => !isOpen(t) && !closedKept(t)).sort((a, b) => b.closed!.at.localeCompare(a.closed!.at));
  const drop = new Set([...closed.filter(expired), ...closed.slice(CLOSED_KEPT)].map((t) => t.id));
  return drop.size ? threads.filter((t) => !drop.has(t.id)) : threads;
}

/** The primary's sweep: closed threads past their week are deleted for good. */
export function sweepClosed(file: ThreadsFile, at: string): { file: ThreadsFile; dropped: number } {
  const threads = prune(file.threads, at);
  return { file: threads === file.threads ? file : { ...file, threads }, dropped: file.threads.length - threads.length };
}

/**
 * The id `id` names on this node now: itself while a thread here has it, else the thread a merge
 * put it under (OrgThread.was), else itself (unknown here: the caller's own no_thread says so).
 * A thread that lives here wins over the pointer a moved thread left behind, by its own id and by
 * its record alike. Every way in that takes a thread id from a node or a person reads it through
 * this (the card lines of a reply, the status question's lines, the thread routes, a hand-off);
 * the model's own functions take the id as it is. Pure.
 */
export function threadIdNow(file: Pick<ThreadsFile, 'threads'>, id: string): string {
  // A merged thread's record names where it went (`was`), as a moved thread's pointer does.
  const here = (t: OrgThread) => !movedAway(t) && !mergedAway(t);
  const was = (t: OrgThread) => Array.isArray(t.was) && t.was.includes(id);
  const all = file.threads;
  return (all.find((t) => t.id === id && here(t)) ?? all.find((t) => here(t) && was(t)) ?? all.find((t) => t.id === id) ?? all.find(was))?.id ?? id;
}

/**
 * Ids of threads that moved to this node and were merged into a thread here, written into the
 * thread each joined (`was`), for the merges made before a merge kept the id (2026-11-27): their
 * only record is the pointer on the node each left (movedTo.merged), which the caller reads
 * (thread-merged-ids.ts). Left alone: an id a thread here still has (it moved in and was never
 * merged, or came back), one already kept, a thread it joined that is not here, and a list
 * already full. `into` is read as it names a thread now, so a thread merged on since still takes
 * it. Nothing else of the thread changes: this is a record, not news. Pure.
 */
export function keepMergedIds(file: ThreadsFile, joined: ReadonlyArray<{ id: string; into: string }>): { file: ThreadsFile; added: Array<{ id: string; into: string }> } {
  let threads = file.threads;
  const added: Array<{ id: string; into: string }> = [];
  for (const j of joined) {
    if (threads.some((t) => t.id === j.id || (Array.isArray(t.was) && t.was.includes(j.id)))) continue;
    const into = threadIdNow({ threads }, j.into);
    const t = threads.find((x) => x.id === into);
    if (!t || (t.was?.length ?? 0) >= THREAD_WAS_MAX) continue;
    // Older than any merge that kept its id: after them.
    const next: OrgThread = { ...t, was: [...(t.was ?? []), j.id] };
    threads = threads.map((x) => (x === t ? next : x));
    added.push({ id: j.id, into });
  }
  return added.length ? { file: { ...file, threads }, added } : { file, added };
}

/**
 * Lines that each name a thread, as they name it now (threadIdNow), one line per thread. Where two
 * name one thread now, the one with the higher `weight` stays (a decision before a state), then
 * the one that wrote the thread's own id, then the last written. `dropped`: the lines left out,
 * with the thread each is under. Both kinds of line go through this: a reply's card lines
 * (reply-card-decision.ts cardsNow) and the status question's (sessions/status-threads.ts). Pure.
 */
export function linesNow<T>(file: Pick<ThreadsFile, 'threads'>, lines: readonly T[], idOf: (line: T) => string, withId: (line: T, id: string) => T, weight: (line: T) => number = () => 0): { lines: T[]; dropped: Array<{ line: T; under: string }> } {
  const read = lines.map((line) => {
    const id = threadIdNow(file, idOf(line));
    const own = id === idOf(line);
    return { line: own ? line : withId(line, id), given: line, id, own, weight: weight(line) };
  });
  const kept = new Map<string, number>();
  read.forEach((x, i) => {
    const k = kept.get(x.id);
    const cur = k === undefined ? undefined : read[k];
    if (!cur || x.weight > cur.weight || (x.weight === cur.weight && (x.own || !cur.own))) kept.set(x.id, i);
  });
  return {
    lines: read.filter((x, i) => kept.get(x.id) === i).map((x) => x.line),
    dropped: read.filter((x, i) => kept.get(x.id) !== i).map((x) => ({ line: x.given, under: x.id })),
  };
}

function find(file: ThreadsFile, id: string): OrgThread {
  const t = file.threads.find((x) => x.id === id);
  if (!t) throw new ThreadError('no_thread', 404, `No thread ${id} on this node.`);
  return t;
}

function replace(file: ThreadsFile, next: OrgThread, at: string): ThreadsFile {
  return { ...file, threads: prune(file.threads.map((t) => (t.id === next.id ? next : t)), at) };
}

export interface FileMessageInput {
  text: string;
  /** Who wrote it when not he (an agent posting on a node's own Threads): no words of his (thread-below-heard.ts). */
  writer?: ThreadWriter;
  images?: string[];
  via: ThreadVia;
  about?: string;
  letter?: string;
  /**
   * Put it under this thread (the Follow up button). A thread he closed himself minutes ago opens
   * again with it (`FOLLOW_UP_REOPENS_MS`); one closed longer ago opens a new thread that follows it.
   */
  threadId?: string;
  /**
   * A chat message with no thread named joins the open thread his last message went to when that
   * came at most this many ms before (the send path sets `SAME_CONVERSATION_MS`; thread-capture.ts).
   */
  joinRecent?: number;
  /** A Follow up reopens a thread he closed at most this many ms before (default `FOLLOW_UP_REOPENS_MS`). */
  reopenWithin?: number;
  /** Ids chosen ahead (the send path tells the node the id before the message is stored). */
  newThreadId?: string;
  messageId?: string;
  /** The send's own id: a message already filed under it is not filed again (a retry). */
  key?: string;
  /** The node session it goes to (its answer is read there). */
  sid?: string;
  /**
   * Its session ends its reply with card lines for its threads (reply-card.ts tagsReplies, the same
   * condition its turn end settles under): only then is a new thread of his chat words chat only
   * (threads_chat_first, thread-one-matter.ts forNowMark). The send path sets it (thread-capture.ts).
   */
  asksLines?: boolean;
  /**
   * Filed after the fact, as its caller states (a send the leader files when it drains its record:
   * delivered-send-filing.ts): a message older than the node's newer writes, or than
   * `nodeTurnEnd` (when its session last ended a turn), is filed late (thread-late.ts). A live
   * filing never sets it, and is filed as a live message always is.
   */
  filedLate?: { nodeTurnEnd?: string };
  /** Not sent live from a card showing the thread now (ThreadMessage.notLive): its caller states it; `filedLate` implies it. */
  notLive?: true;
  /**
   * Typed in one box of the named thread's card (threads_box_input): the box (ThreadMessage.re) and,
   * when the box drew an Acknowledge, the time it drew (`reAt`): that box is read as its Acknowledge
   * reads it. Kept only in the named thread, open (takesBoxInput: one waiting on his decision too, the decision kept),
   * where it names a box (thread-box-follow-up.ts); `reAt` read only on a live filing. Given, the
   * message is always marked typed in a box (ThreadMessage.inBox): kept or refused, it never reads
   * more than that box.
   */
  re?: string;
  reAt?: string;
  /** With `re`: the switch (threads_box_input) is off where it was filed: the box is refused, the mark kept. */
  boxOff?: true;
  /** With `re`: the replies of that box's request his words answer (ThreadMessage.reReplies); the box is kept whatever threads_box_input says. */
  reReplies?: string[];
  /**
   * His choice or his reply on the named card waiting on his decision: every entry of that card's
   * boxes as drawn at his press (the wire's `threadSeen`, box-ref.ts seenOfWire). Read with the
   * decision's box, as his "Acknowledge all" would at that moment, only on a live filing that reads
   * the decision's box (`chose`: choice-reads-seen.ts). None (an older client): the decision's box alone.
   */
  cardSeen?: AckSeen[];
  /** His reply from a card above the owner: its way there (thread-reply.ts). */
  delivery?: ThreadDelivery;
  answers?: ThreadMessage['answers'];
  at: string;
  /** The letter language, for Walnut's stand-in title (threads-store fills it). */
  lang?: LetterLang;
}

export interface FileMessageResult {
  file: ThreadsFile;
  thread: OrgThread;
  message: ThreadMessage;
  /** A new thread was opened for it. */
  created: boolean;
  /** This send was already filed (its key, or its message id): nothing changed. */
  duplicate: boolean;
  /**
   * Why it went to a thread it did not name: `reopened`, a Follow up on a thread he had closed
   * minutes ago; `recent`, a chat message right after his last one, which went to that thread (marked
   * on the message: ThreadMessage.joined); `reaction`, a bare reaction filed with the node's newest answer.
   */
  joined?: 'reopened' | 'recent' | 'reaction';
  /** threads_matter_home: which rule placed it on the matter's thread (ThreadMessage.home). */
  home?: MatterHome;
}

/**
 * A Follow up this soon after he closed the thread himself is a word on it, not a new ask: the
 * thread opens again (2026-11-10, the user, after acknowledging a thread and following up on it:
 * "I send but u don't know which thread").
 */
export const FOLLOW_UP_REOPENS_MS = 10 * 60_000;
/**
 * A chat message this soon after his last one stays in that conversation: it joins the thread the
 * last one went to, never one thread per sentence (2026-11-10: "look", "this is crazy", "OMG" each
 * opened a thread of its own). The node splits it out when it is another subject.
 */
export const SAME_CONVERSATION_MS = 3 * 60_000;

/** The open thread his latest message went to, when it came at most `SAME_CONVERSATION_MS` before `at`. */
export function recentConversation(file: ThreadsFile, at: string, within = SAME_CONVERSATION_MS): OrgThread | undefined {
  const now = Date.parse(at);
  let best: { t: OrgThread; ms: number } | undefined;
  for (const t of file.threads) {
    for (const m of t.messages) {
      const ms = Date.parse(m.at);
      if (Number.isFinite(ms) && (!best || ms > best.ms)) best = { t, ms };
    }
  }
  if (!best || !Number.isFinite(now) || now - best.ms > within || now < best.ms - 60_000) return undefined;
  // The node opened a thread of its own since that he can see (it waits on him, or holds an answer
  // for him): the conversation may have moved on to it, so his next message is not joined to the
  // one before. A thread it opened for its own bookkeeping (working, pending: out of his sight) moves
  // nothing; his next words still follow the subject he was on (2026-11-20, the user, after a
  // follow-up on a thread he had just read went to a thread of its own and the read one stayed up:
  // he had been following up on that thread all along, so it had no need to stay on show).
  const since = best.ms;
  if (file.threads.some((t) => t.opener && Date.parse(t.opener.at) > since && inHisSight(t, now))) return undefined;
  return isOpen(best.t) ? best.t : undefined;
}

/** Within this, a bare reaction goes to the thread of the node's newest answer. */
const REACTION_JOINS_MS = 24 * 3_600_000;

/**
 * The open thread that holds the node's newest word (its opener, an answer or its summary), within a
 * day, whatever its state: his reaction is about what the node said last (review 2026-11-23: an "ok"
 * after an answer on a working thread must not go to an older answered one).
 */
function latestAnswered(file: ThreadsFile, at: string): OrgThread | undefined {
  const now = Date.parse(at);
  let best: { t: OrgThread; ms: number } | undefined;
  for (const t of file.threads) {
    if (!isOpen(t)) continue;
    for (const when of [t.opener?.at, t.replyAt, ...t.messages.map((m) => m.answer?.at)]) {
      const ms = when ? Date.parse(when) : NaN;
      if (Number.isFinite(ms) && ms <= now + 60_000 && now - ms <= REACTION_JOINS_MS && (!best || ms > best.ms)) best = { t, ms };
    }
  }
  return best?.t;
}

/** He closed it himself (not moved, not the node's close) at most `FOLLOW_UP_REOPENS_MS` before `at`. */
function closedByHimJustNow(t: OrgThread, at: string, within: number): boolean {
  if (!t.closed || t.movedTo || t.closed.by !== 'human') return false;
  const gap = Date.parse(at) - Date.parse(t.closed.at);
  return Number.isFinite(gap) && gap <= within;
}

/**
 * His message reads nothing before it (`readsNothing`): threads_reply_is_card in force, as last read
 * (reply-is-card-switch.ts), and it is not a plain reaction (plain-reaction.ts readsAsPlainReaction:
 * his "ok, thanks" or "looks good, thanks" still reads the answer; review round 3, S4). A follow-up is
 * another question, never his receipt for the answers before it (2026-12-03, the user, paraphrased:
 * every follow-up's answer must be read, not only the last). His answer to a decision waiting on him
 * (`into` in needs) is not marked: he answers what he read, as before. A Follow up typed on the
 * thread's card is marked too, for the node's other threads: on its own thread it is his receipt for
 * what the card showed (reads-nothing.ts readsNothingOnItsThread, 2026-12-04).
 */
export function readsNothingNow(text: string, into?: Pick<OrgThread, 'state'>): boolean {
  return replyIsCardNow() && !readsAsPlainReaction(text) && into?.state !== 'needs';
}

/**
 * His messages `ids`, filed before their send reached a node session, take `sid`: the session they
 * were sent to (ThreadMessage.sid; threads-store.ts noteSentToSession). One that names a session keeps
 * it. The file as it was when nothing changed. Pure.
 */
export function sentToSession(file: ThreadsFile, ids: ReadonlySet<string>, sid: string): ThreadsFile {
  const to = sid.slice(0, 80);
  const takes = (m: ThreadMessage) => ids.has(m.id) && !m.sid;
  let changed = false;
  const threads = file.threads.map((t) => {
    if (!t.messages.some(takes)) return t;
    changed = true;
    return { ...t, messages: t.messages.map((m) => (takes(m) ? { ...m, sid: to } : m)) };
  });
  return changed ? { ...file, threads } : file;
}

/**
 * The session his reply from a card above names (ThreadMessage.sid) once its delivery moves to `next`
 * (threads-store.ts updateReplyDeliveries). Claimed for, or delivered to, session `sid`: that one, in
 * the same write as the claim, before the send (review r28c r1, m2: a stamp after the send missed a
 * short turn's read). The claim's is provisional: the delivered event's own session replaces it
 * (thread-reply.ts markDelivered; m1: a late event of an earlier row says which session read it).
 * Back to pending: none, as it is in no session's hands (no turn's read mark counts it, and its
 * answer is read in the session it goes to next). Else as it was. Pure.
 */
export function deliverySid(m: Pick<ThreadMessage, 'sid'>, next: ThreadDelivery, sid?: string): string | undefined {
  if (next.state === 'pending') return undefined;
  if (sid && (next.state === 'claimed' || next.state === 'delivered')) return sid.slice(0, 80);
  return m.sid;
}

/** File one message of the user's. Never throws on a missing thread: the message is never lost. */
export function fileMessage(file: ThreadsFile, input: FileMessageInput): FileMessageResult {
  const text = clip(input.text, THREAD_MESSAGE_MAX);
  const images = (input.images ?? []).filter((p) => typeof p === 'string' && p).slice(0, THREAD_IMAGES_MAX);
  // The same send again (a retry with its id): filed once. Words alone never decide it: "yes" to
  // two questions a minute apart is two answers.
  for (const t of file.threads) {
    const seen = t.messages.find((m) => (input.key && m.key === input.key) || (input.messageId && m.id === input.messageId));
    if (seen) return { file, thread: t, message: seen, created: false, duplicate: true };
  }
  const message: ThreadMessage = {
    id: input.messageId && THREAD_MESSAGE_ID_RE.test(input.messageId) ? input.messageId : newThreadMessageId(),
    at: input.at, text, via: input.via,
    ...(images.length ? { images } : {}),
    ...(input.about ? { about: clip(input.about, THREAD_TITLE_MAX) } : {}),
    ...(input.letter ? { letter: input.letter.slice(0, 80) } : {}),
    ...(input.key ? { key: input.key.slice(0, 80) } : {}),
    ...(input.sid ? { sid: input.sid.slice(0, 80) } : {}),
    ...(input.delivery ? { delivery: input.delivery } : {}),
    ...(input.answers ? { answers: input.answers } : {}),
  };
  // Typed in one box of its card (threads_box_input): kept or refused below, it never reads more than
  // that box, on this release and the one before (reads-nothing.ts typedInBox; sentLive).
  const inBox = input.via === 'follow-up' && input.re !== undefined;
  if (inBox) { message.inBox = true; message.notLive = true; message.readsNothing = true; }
  const named = input.threadId ? file.threads.find((t) => t.id === input.threadId) : undefined;
  // Filed late on a thread closed since (thread-late.ts): kept in its place there, never opening it or a new one.
  const late = (t: OrgThread): boolean => !!input.filedLate && isLateFor(t, input.at, input.filedLate.nodeTurnEnd);
  if (named?.closed && !named.movedTo && !named.mergedInto && late(named)) {
    const next = withLateMessage(named, message);
    return { file: replace(file, next, next.updatedAt), thread: next, message, created: false, duplicate: false };
  }
  // His message in a thread Walnut closed by itself opens it again too (thread-settle.ts settledByWalnut).
  const reopened = !!named && (closedByHimJustNow(named, input.at, input.reopenWithin ?? FOLLOW_UP_REOPENS_MS) || settledByWalnut(named));
  // threads_matter_home (thread-matter-home.ts): his quote of the node's words on one open thread
  // places his chat message there; every other message is filed as with the switch off (the lead's
  // option A, 2026-12-13). The send path's filing alone (it sets joinRecent; 0 turns only the 3-minute rule off).
  const homeOn = !input.threadId && input.via === 'chat' && input.joinRecent !== undefined && matterHomeNow();
  // A quote that fits no thread, two, or a decision waiting on him places nothing: today's path files it (option A).
  const quoted = homeOn && hasQuote(text) ? quotedHome(file, text) : undefined;
  // threads_each_question (thread-question.ts): a question he types in the chat opens its own thread, never joins one;
  // with the matter home too, unless it quotes one thread's words (it goes there then).
  const ownQuestion = !quoted && !input.threadId && input.via === 'chat' && eachQuestionFilingNow() && asksQuestion(text);
  // threads_agent_files (thread-agent-files.ts): no join for its timing; the agent places it.
  const talk = !input.threadId && !ownQuestion && !quoted && input.joinRecent && input.via === 'chat' && timingJoinsNow() ? recentConversation(file, input.at, input.joinRecent) : undefined;
  // A bare reaction ("Done", "ok, thanks") is about the node's newest answer, never a subject of its own
  // (2026-11-23: his "Done" became a third thread of one issue). threads_settle_seen_own: his act on that
  // answer joins too (actOnAnswered: a thanks or a receipt, several phrases in a row, "ok, understood,
  // thanks." in Chinese, on an answered card that asks him nothing), where the older rule's two words at
  // most made it a new request on a card of its own; and right after his last word on that same card it
  // joins as his act, never as words left for the node to place (QA r33). A card waiting on his decision
  // (needs, an ask, options) or the node's turn (working) keeps the older path: his words answer it or
  // stay his request (review r33 r1, M2).
  const bare = !named && !ownQuestion && !quoted && !!input.joinRecent && input.via === 'chat';
  const plain = bare && isPlainReaction(text);
  const answeredNewest = bare && (plain || settleSeenOwnNow()) ? latestAnswered(file, input.at) : undefined;
  const actsOnNewest = !!answeredNewest && actOnAnswered(answeredNewest, message);
  const newest = (plain || actsOnNewest) && answeredNewest && reactionHomeClear(file, input.at, answeredNewest, REACTION_JOINS_MS) ? answeredNewest : undefined;
  const reaction = newest && (!talk || (actsOnNewest && newest === talk)) ? newest : undefined;
  const recent = reaction ? undefined : talk;
  const home: MatterHome | undefined = quoted ? 'quote' : recent && homeOn && !waitsOnHisDecision(recent) ? 'recent' : undefined;
  // His new request on the matter's thread, the node's turn: by his quote alone; the three-minute rule keeps today's state rule.
  const request = home === 'quote';
  // The join mark, with the rule that placed it (threads_matter_home); off, the mark alone as before.
  const joinMark = { joined: 'recent' as const, ...(home ? { home } : {}) };
  const target = named ?? recent ?? reaction ?? quoted;
  // Words that are not his (an agent's, an automation's or a test run's reply on an owner's card, which
  // the reply route files with its writer: thread-reply.ts `delivery.by`) move the card as any reply
  // does (an agent may do what he does: its answer in his place settles the decision, a guard holds
  // it: tests/core/org/thread-choice-no-request.test.ts), but nothing of them is his: the card is
  // written by that writer, no reaction, read or act of his is recorded (2026-12-15: an automated
  // browser's press and a lead's reply each wrote the card `by: 'human'`, as his answer). On a closed
  // card (closed, or merged into one not here) they are refused: nothing would deliver them there
  // (thread-reply.ts deliverPending drops a reply on a closed thread unless it is his), and only his
  // own reply reopens a card. The store follows a moved or merged id to the thread first.
  const notHis = !!input.delivery && !personsReply(input);
  const writer: ThreadWriter = notHis ? input.delivery!.by! : 'human';
  const reacted = (t: OrgThread): OrgThread => (notHis ? t : recordReaction(t, input.at));
  if (named && notHis && !isOpen(named)) throw new ThreadError('thread_closed', 409, `${named.id} is closed${named.mergedInto ? ` (merged into ${named.mergedInto.id})` : ''}: only the user's own reply reopens it. Reply on an open thread instead.`);
  if (notHis) message.readsNothing = true;
  if (inBox || readsNothingNow(text, target && (isOpen(target) || reopened) ? target : undefined)) message.readsNothing = true;
  // Typed in one box of the named card: about that box alone, read as its Acknowledge reads it, only
  // on a live filing. Every refusal (BOX_REFUSALS, tests/core/org/thread-box-lost-guard.test.ts) keeps the marks above.
  const box = inBox && !input.boxOff && named && isOpen(named) && takesBoxInput(named) && !reopened && !late(named) && namesBoxOf(named, input.re) ? input.re : undefined;
  if (box) message.re = box;
  if (box && input.reReplies?.length) message.reReplies = input.reReplies;
  // A Reply from one card of the retired request view reads those replies' old entries alone; any other box what its Acknowledge drew.
  const live = !input.notLive && !input.filedLate;
  const boxSeen = !box || !live ? null
    : input.reReplies?.length ? replyBoxSeen(named!, box, input.reReplies, sharedAnswers(file.threads))
    : input.reAt !== undefined ? { id: box, at: input.reAt } : null;
  // His answer to the decision waiting on him, from its card (threads_choice_reads_box): it reads the
  // decision's own box alone (not sent live, only one written before he sent); never a box message, a chat message, a reopen.
  const chose = !notHis && choiceReadsNow() && input.via === 'follow-up' && !inBox && !!named && named === target && isOpen(named) && !reopened && named.state === 'needs';
  if (chose) { message.chose = true; message.notLive = true; message.readsNothing = true; }
  // A Follow up filed after the fact, or stated not live, may answer an older card than this thread now (ThreadMessage.notLive).
  if (input.via === 'follow-up' && (input.notLive || input.filedLate)) message.notLive = true;
  if (target && (isOpen(target) || reopened)) {
    // Filed after the node's newer write (thread-late.ts): in its place by time, the standing state and its options kept.
    if (late(target)) {
      // threads_settle_seen_own: his thanks typed on the answered card is his act here too (review r31 r2, m5: found by the act guard's behaviour test).
      const acts = (target === named || target === reaction) && actOnAnswered(target, message, inBox || reopened);
      const filed: ThreadMessage = (recent || quoted) && !named ? { ...message, ...joinMark } : acts ? { ...message, act: true } : message;
      const next = withLateMessage(readsNothingOnItsThread(filed) ? target : reacted(target), filed);
      if (named) { delete next.forNow; delete next.chatOnly; }
      const joined = target === reaction ? 'reaction' as const : (recent || quoted) && !named ? 'recent' as const : undefined;
      return { file: replace(file, next, next.updatedAt), thread: next, message: filed, created: false, duplicate: false, ...(joined ? { joined } : {}), ...(joined === 'recent' && home ? { home } : {}) };
    }
    // A bare reaction moves nothing: it is his "ok" to what the node said, never an answer to a
    // decision nor a new turn for the node (review 2026-11-23).
    // threads_settle_seen_own: a thanks or a receipt joined so is his act on that answer, decided as on its card (QA r33).
    if (target === reaction) {
      const filed: ThreadMessage = actOnAnswered(target, message) ? { ...message, act: true } : message;
      const next: OrgThread = { ...recordReaction(target, input.at), messages: [...target.messages, filed], updatedAt: input.at, by: 'human' };
      return { file: replace(file, next, input.at), thread: next, message: filed, created: false, duplicate: false, joined: 'reaction' };
    }
    // threads_settle_seen_own: his bare "ok, thanks" typed on an answered card is his act on it, never a
    // new request (2026-12-13, QA r31: the card went working and no line or settle could close it again).
    // It reads the answers before it, and the card keeps its state (thread-settle.ts actsOnly).
    // The act is decided here, once, and kept as a mark on the message (ThreadMessage.act): every reader reads the mark.
    // Typed in one box of the card (threads_box_input, every answered card's field there): his act too when
    // the box is kept and names what its Acknowledge drew (QA r33: every thanks from a card's box made the card
    // working). It reads that box alone, as its Acknowledge does; the whole card only once no unread box is left.
    const boxReads = !!box && (Array.isArray(boxSeen) ? boxSeen.length > 0 : !!boxSeen) && !input.reReplies?.includes(BRANCH_OUT);
    if (target === named && actOnAnswered(named, message, reopened || (inBox && !boxReads))) {
      const acted: ThreadMessage = { ...message, act: true };
      const next: OrgThread = boxReads ? boxActOn(named, acted, boxSeen, input.at, sharedAnswers(file.threads))
        : { ...recordReaction(named, input.at), messages: [...named.messages, acted], updatedAt: input.at, by: 'human' };
      delete next.forNow;
      delete next.chatOnly;
      return { file: replace(file, next, input.at), thread: next, message: acted, created: false, duplicate: false };
    }
    // A message joined only for coming right after his last one moves nothing (2026-11-23, the user,
    // of an answered card that left his view when he chatted on: "我随便一聊，它就直接就消失"): the
    // card keeps its state, and no reaction is read into it (a known mark took it out of his view
    // too); the node's status answer then says whether it is that subject (its line writes the thread,
    // and his words read as his reaction once the mark is off) or another (status-thread-split.ts
    // splits it out). A decision waiting on him is the exception: his words right after his own there
    // answer it (2026-11-20: no card stays on Needs you once he followed it up), and the status
    // question never lists a thread in needs, so nothing else would ever move it.
    if (recent && !named && target.state !== 'needs' && !request) {
      const filed: ThreadMessage = { ...message, ...joinMark };
      const next: OrgThread = { ...target, messages: [...target.messages, filed], updatedAt: input.at, by: 'human' };
      return { file: replace(file, next, input.at), thread: next, message: filed, created: false, duplicate: false, joined: 'recent', ...(home ? { home } : {}) };
    }
    // threads_matter_home: his quote of the node's words there is a new request on that matter
    // (thread-matter-home.ts; never a card waiting on his decision): the node's turn again, as for any
    // word of his on a card. Marked joined, so the session's line with a title and apart= takes it out
    // when it is another matter (reply-card-apart.ts). It reads what he answered as any word of his on
    // a card does (recordReaction; review step 2a r2, R3).
    if (request && !named) {
      const filed: ThreadMessage = { ...message, ...joinMark };
      const { snoozed: _hs, ...unsnoozed } = target;
      const back = readsNothingOnItsThread(filed) ? unsnoozed : recordReaction(unsnoozed, input.at);
      const next: OrgThread = { ...back, messages: [...back.messages, filed], updatedAt: input.at, by: 'human', ...(target.state === 'answered' || target.state === 'pending' ? { state: 'working' as ThreadState } : {}) };
      return { file: replace(file, next, input.at), thread: next, message: filed, created: false, duplicate: false, joined: 'recent', home };
    }
    // His own message in a snoozed thread brings it back; one he closed minutes ago opens again.
    // His answer ends its needs, and its options with it (a choice clicked is filed as his words).
    // Typed in one box of a card waiting on his decision: about that box's question, not the decision's
    // answer, so the decision, its options and its state stay (that box read when kept, below), and the
    // node gets his question.
    // Sent to the decision's own box (its card's field, Change answer): his answer to it, never a box question.
    const answers = !!box && !!input.reReplies?.length && boxAnswersDecision(target, box, input.reReplies);
    const keepsDecision = inBox && !reopened && target.state === 'needs' && !answers;
    const { snoozed: _s, closed: _c, options: _o, ...unasked } = target;
    const rest = keepsDecision && target.options ? { ...unasked, options: target.options } : unasked;
    // A message that reads nothing there writes no receipt on what came before it (readsNothingNow); a
    // Follow up typed on this card does, its mark kept for the node's other threads (reads-nothing.ts).
    // His choice reads the decision's box as his card drew it (choice-reads.ts); not sent live, that box
    // only when it was written before he sent and nothing newer was asked since (his send's own time).
    const choiceSeen = chose ? decisionBoxSeen(target, sharedAnswers(file.threads), input.notLive || input.filedLate ? input.at : undefined) : null;
    // Live from his card, it reads every entry the card showed at his press too (choice-reads-seen.ts).
    const read = chose ? choiceSeenReadOn(rest, choiceSeen, live ? input.cardSeen : undefined, input.at, sharedAnswers(file.threads)) : readsNothingOnItsThread(message) ? rest : reacted(rest);
    const added: OrgThread = { ...read, messages: [...read.messages, recent ? { ...message, joined: 'recent' as const } : message], updatedAt: input.at, by: writer };
    // From one box (its box kept, or refused on a card that takes box fields no more or never named
    // it): that box read when kept, and the node's turn only once no unread box is left
    // (thread-box-follow-up.ts). His answer to a decision, or words that open a card again, move it as before;
    // his answer in the decision's own field reads the entries its box names too (round 4, D2).
    const next: OrgThread = answers ? { ...boxFollowUpOn(added, boxSeen, input.at, sharedAnswers(file.threads)), state: 'working' as ThreadState }
      : box || (inBox && !reopened && target.state !== 'needs')
      ? boxFollowUpOn(added, boxSeen, input.at, sharedAnswers(file.threads))
      : keepsDecision ? added
      // He spoke again in it: a thread answered, waiting on him or pending is the node's turn again.
      : { ...added, ...(reopened || target.state === 'answered' || target.state === 'needs' || target.state === 'pending' ? { state: 'working' as ThreadState } : {}) };
    // He named this thread himself: that places it (threads_one_matter), no turn end judges it again.
    if (named) { delete next.forNow; delete next.chatOnly; }
    const filed = next.messages[next.messages.length - 1];
    const joined = reopened ? 'reopened' as const : recent ? 'recent' as const : undefined;
    return { file: replace(file, next, input.at), thread: next, message: filed, created: false, duplicate: false, ...(joined ? { joined } : {}) };
  }
  const thread: OrgThread = {
    // threads_matter_home: never titled by the words he quoted (thread-matter-home.ts quotedTitle, withoutQuoted).
    ...hisMessageThread(message, { id: input.newThreadId, title: matterHomeNow() ? quotedTitle(file, text) ?? fallbackTitle(text, input.lang, true) : fallbackTitle(text, input.lang), createdAt: input.at, updatedAt: input.at, by: 'human' }, { filed: input }),
    ...(named ? { follows: named.id } : {}),
  };
  return { file: { ...file, threads: prune([...file.threads, thread], input.at) }, thread, message, created: true, duplicate: false };
}

/**
 * Persist what he saw before a follow-up can leave this subject. Silence never sets this receipt,
 * and a message he sent before he could have read an answer (thread-view.ts readAfter) does not
 * either: that answer stays unread, and its known mark stops before it.
 */
function recordReaction(t: OrgThread, at: string): OrgThread {
  const reactedAt = threadReactionAt(t) > at ? threadReactionAt(t) : at;
  // Holding words with real words are read only by his act on their box (heldForHisAct), never by a later message.
  const messages = t.messages.map((m) => m.answer && !heldForHisAct(m.answer) && readAfter(m.answer, at)
    ? { ...m, readAt: m.readAt && m.readAt > at ? m.readAt : at } : m);
  // The known mark covers the answers before the first one he could not have read yet.
  const firstUnread = messages.findIndex((m) => m.answer && !m.readAt && seenFrom(m.answer) <= at);
  const last = [...(firstUnread < 0 ? messages : messages.slice(0, firstUnread))].reverse().find((m) => m.answer && m.readAt);
  return { ...t, reactedAt, messages,
    ...(last && (!t.known || messages.findIndex((m) => m.id === last.id) >= messages.findIndex((m) => m.id === t.known!.through))
      ? { known: { through: last.id, at: reactedAt, by: 'human' as const } } : {}),
  };
}

/** The states his act in a box hands back to the node: none, the card keeps its state (boxFollowUpOn `turnStates`). */
const ACT_KEEPS_STATE: ReadonlySet<string> = new Set();

/**
 * Card `t` once his act `acted` typed in one of its boxes is filed (fileMessage): the box `seen` names read
 * as its Acknowledge reads it (boxFollowUpOn), the card's state kept; with no unread box left, his reaction
 * to the whole card recorded as on the card's other doors (recordReaction). The card stays answered only
 * when nothing on it is still owed him: a question of his still owed an answer takes the state his
 * Acknowledge of that box gives it (ackOwedState: working, or pending on a hand-off; review r33 r1, M3). Pure.
 */
function boxActOn(t: OrgThread, acted: ThreadMessage, seen: Parameters<typeof boxFollowUpOn>[1], at: string, shared: ReadonlySet<string>): OrgThread {
  const withAct: OrgThread = { ...t, messages: [...t.messages, acted], updatedAt: at, by: 'human' as const };
  const read = boxFollowUpOn(withAct, seen, at, shared, ACT_KEEPS_STATE);
  if ((cardView(read, shared, { reply: true }).entries ?? []).length) return read;
  // His act holds no answer: recordReaction leaves it as it is. What is owed him is read on the card as it
  // was before his act, his Acknowledge of that box (his act asks nothing).
  const list: readonly AckSeen[] = !seen ? [] : 'id' in seen ? [seen] : seen;
  const owed = list.length ? ackOwedState(t, ackAnswersOn(t, list, at, shared), shared) : undefined;
  const reacted = recordReaction(read, at);
  return owed ? { ...reacted, state: owed } : reacted;
}

/**
 * His message on card `t` only acts on its answer (threads_settle_seen_own on): `t` answered, the
 * message a thanks or a receipt (plain-reaction.ts readsAsThanks: never a bare consent such as "yes" or
 * "ok", which may say yes to something) with no picture, not a letter's, not opening it again nor typed in
 * a box of it that reads nothing (`otherDoor`; a kept box that reads its entries is his act on that box,
 * QA r33), and nothing on the card asks him anything (thread-settle.ts
 * cardAsksHim, the settled rule's own ask check). The lead's rule: a thanks is an act, not a request.
 * Decided only when the message is filed (fileMessage), kept as its `act` mark. Pure but for the switch.
 */
export function actOnAnswered(t: Pick<OrgThread, 'state' | 'closed' | 'messages' | 'reply'>, m: Pick<ThreadMessage, 'text' | 'via' | 'images' | 'delivery'>, otherDoor = false): boolean {
  if (!settleSeenOwnNow() || otherDoor || t.closed || t.state !== 'answered') return false;
  // Only his own words are his act: an agent's, an automation's or a test run's reply is not (personsReply).
  if (!personsReply(m)) return false;
  if (m.via === 'letter' || m.images?.length || !readsAsThanks(m.text)) return false;
  // A reply to an answer that asks him something (an offer, a "shall I?") answers it: the node's turn, as before.
  return !cardAsksHim(t);
}

// The one reading of his act's mark (actMarked) lives with the readers the web shares (thread-answer-facts.ts).
export { actMarked };

/**
 * Every answer on `t` read as of `seenAt` (`readAt`), and the known mark through its last message:
 * the answers the settled rule found he plainly read (thread-settle.ts; `seenAt` is his first
 * message in that chat late enough to have read them, judged with readAfter there). Pure.
 */
export function markSeen(t: OrgThread, seenAt: string, by: ThreadWriter, at: string): OrgThread {
  const messages = t.messages.map((m) => (m.answer && !heldForHisAct(m.answer) && !(m.readAt && m.readAt >= seenAt) ? { ...m, readAt: seenAt } : m));
  return messages.length ? { ...t, messages, known: { through: messages[messages.length - 1].id, by, at } } : t;
}

/** Materialize legacy inferred reactions before messages change subjects. */
function preserveReaction(t: OrgThread): OrgThread {
  // A message joined only for its timing is no reaction until the node checked it, nor one that reads nothing (thread-view.ts readsWhatCameBefore).
  const at = t.messages.reduce((last, m) => readsWhatCameBefore(m) && m.at > last ? m.at : last, t.reactedAt ?? '');
  let next = at ? recordReaction(t, at) : t;
  // Legacy marks lack per-message receipts; new marks already carry their exact checked prefix.
  // Holding words with real words (heldForHisAct) are never read by a mark, his own act on their box only.
  if (t.known && !t.messages.some((m) => m.readAt) && !t.reactedAt) {
    const through = t.messages.findIndex((m) => m.id === t.known!.through);
    next = { ...next, messages: next.messages.map((m, i) => i <= through && m.answer && !heldForHisAct(m.answer)
      && (!t.known!.at || seenFrom(m.answer) <= t.known!.at) ? { ...m, readAt: m.readAt && m.readAt > (t.known!.at ?? seenFrom(m.answer)) ? m.readAt : t.known!.at ?? seenFrom(m.answer) } : m) };
  }
  return next;
}

/** A split source with no unanswered work and no unseen words is finished, not a fresh result. */
function ackReaction(t: OrgThread, by: ThreadWriter, at: string): OrgThread {
  if (t.closed || t.state === 'needs' || t.watched || !t.reactedAt || hasThreadNews(t)) return t;
  if (t.messages.some((m) => waitsForAnswer(t, m))) return t;
  return { ...t, closed: { how: 'acked', at, by, reacted: true } };
}

export interface ThreadPatch {
  title?: string;
  ask?: string;
  state?: ThreadState;
  reply?: string;
  /** Back to needs after his message: what the node did about it, first on the card (thread-return.ts). */
  since_you_wrote?: string;
  /** Back to needs, or new choices while in needs, on a thread that asked before: the same decision or a new one. */
  decision?: 'same' | 'new';
  /** Asks of the writer's task this one replaces (th-..., lt-...): they leave his Needs you (thread-supersede.ts). */
  supersedes?: string[];
  /** Asks of the writer's task left open beside this one: why they are other decisions (thread-supersede.ts). */
  separate_reason?: string;
  /** The tasks it went to, all of them (replaces the list). */
  tasks?: string[];
  /** Add these tasks to the list. */
  add_tasks?: string[];
  close?: ThreadCloseHow;
  /** With close from the node itself, threads_node_closes_finished on: one line why it is over; no reaction of his needed (thread-node-close.ts). Stored as `closed.why`. */
  close_why?: string;
  reopen?: boolean;
  /** He already knows every exchange through this message (tm-...), or "all": they fold to context. */
  known?: string;
  /** He read the answer to this message of his (tm-...): that one answer leaves his card, the rest stay (thread-answer-ack.ts). */
  ack_answer?: string;
  /** The answer's time as his card drew it, with ack_answer: an answer filed in its place since is refused as stale. */
  ack_answer_at?: string;
  /** Several answers he read, each { id, at } as his card drew it: exactly these leave his card ("Acknowledge all"). */
  ack_answers?: AckSeen[];
  /** Replies he acknowledged by name (`ack_replies`; thread-requests-write.ts actOnNamed): only these are read. */
  ack_replies?: Array<{ req: number; node?: string; name: string }>;
  /**
   * With ack_answers naming one entry, from his own box's Acknowledge on a page that reads `skipped`:
   * an entry filed anew since he saw it is taken and reads nothing (said in `skipped`), never refused.
   * Without it (an older phone app, a node, an agent) the press is refused as before (thread-answer-ack.ts ownBoxPress).
   */
  ack_skip_stale?: boolean;
  /** His Undo of one press of his (an Acknowledge): its time and the boxes it named; goes alone (thread-ack-undo.ts). */
  unack?: AckUndoTarget;
  /** Put it aside until this time: an ISO datetime or a duration from now ("4h", "3d"); "" takes the snooze off. */
  snooze?: string;
  /** true lists it in his Watching group (it stays in its own group too), false ends the watch (a node never ends one of his). */
  watch?: boolean;
  /** Its place in Watching (an ISO time; Watching lists the oldest first): where he dragged it. Only on a watched thread. */
  watch_at?: string;
  /** With state needs from an agent: which of the user's kinds this is, and why (user-kind.ts). Never stored. */
  user_kind?: string;
  user_kind_why?: string;
  /** With user_kind: the user's earlier words the reason rests on, and what they were about (user-kind.ts). Never stored. */
  user_kind_words?: string;
  user_kind_about?: string;
  /** With a design or picture in it: who reviewed it and what they checked (ask-clarity.ts). Never stored. */
  design_review?: string;
  /** With state needs from an agent: why it asks what a task in the node's team already asks (same-ask.ts). Never stored. */
  same_ask_reason?: string;
  /** With close from a node: his own words asking for it (closeAskOf). Never stored. */
  user_words?: string;
  /** The task that already asks the user this thread's decision ("" clears it): stored as `askOwner` by threads-store.ts, never by updateThread. */
  ask_owner?: string;
  /** From the node, on a thread he acknowledged: where it goes (working, waiting or closed) and why, one line his card shows (thread-ack.ts ackPlace). Stored as `ackPlaced` by threads-store.ts, never by updateThread. */
  place?: string;
  place_why?: string;
  /** With state needs: the choices he picks from (thread-options.ts); [] clears them. */
  options?: unknown;
  /**
   * `reply` is the node's chat reply itself (its part above a card line, reply-part.ts; experiment
   * threads_reply_is_card): kept whole up to THREAD_ANSWER_MAX (`replyWhole` when longer than `reply`
   * holds, `reply` its head) and marked `replyIs`. Only Walnut's own
   * writes from a reply give it (never an op's or a route's input).
   */
  reply_is?: 'reply';
  /** One short line of what is newest on it (thread-latest-write.ts): written cut to its cap; "" clears it. */
  latest?: string;
  /** What the thread is about (OrgThread.description): written cut to its cap; "" clears it. */
  description?: string;
  /** A message of his (tm-...) whose answer Walnut put there wrongly: it comes off and its question waits again (thread-answer-off.ts). */
  answer_off?: string;
  /** A status line's done on his own request (sessions/status-threads.ts): true stores `doneAt`, false ends it; only with `line` (never an op's). */
  line_done?: boolean;
  /** A status line's words written above a result he has not read: that result, stored as `wordsOver` (thread-words-over.ts); only with `line` (never an op's). */
  words_over?: string;
  /** The thread (th-...) or named parent (tp-...) it branched from, "" takes it out: stored as `branchOf` by threads-store.ts (thread-layers.ts), never by updateThread. */
  branch_of?: string;
  /** With branch_of a named parent no thread carries any more (an Undo of the last one taken out): its name. */
  branch_name?: string;
  /** With branch_of, an Undo of a move: who hung it there and how, so the record goes back as it was, never as his move. */
  branch_was?: { by: ThreadWriter; at: string; via?: BranchVia };
  /** Its words no longer hold: one line of why, stored as `outdated` (organize/outdated.ts); null or "" takes the flag off. Never closes or moves the card, marks nothing read. */
  outdated?: string | null;
}

/**
 * An agent hands the user a question by moving a thread to needs, or opening one that waits on
 * them: Walnut asks which of the user's kinds it is (user-kind.ts). The user's own writes and a
 * thread already waiting on them are never asked.
 */
const waitsOnUser = (state: ThreadState): boolean => state === 'needs';

/**
 * A thread's card as he reads it (ask-clarity.ts CardShown): its title and question, and under them
 * its summary (with none, the first line of the node's post) and the line each choice has of its own.
 * Every door that hands him a thread, or rewords one that waits on him, passes it: tests/core/org/ask-clarity-doors.test.ts.
 */
export function threadCardShown(card: { title: string; ask?: string; summary?: string; opener?: string; options?: unknown }): CardShown {
  const under = card.summary?.trim() ? card.summary : (card.opener ?? '').trim().split('\n').find((l) => l.trim()) ?? '';
  return { headlines: [card.title, card.ask].filter(isStr), body: [under, ...choiceShapes(card.options).map((c) => c.detail ?? '')] };
}

/**
 * The question is the card's question (questionOfCard: its title and ask), never the body under it:
 * the body goes as `detail` (2026-12-01, a full card refused over words in its body). `askWords`: the
 * ask's own words, where the ids of cited words are looked for.
 */
function checkHandedToUser(by: ThreadWriter, input: UserKindInput & { options?: unknown }, askWords: string, detail: string, shown: CardShown): void {
  if (by === 'human') return;
  const v = userKindVerdict({ ...input, subject: questionOfCard(shown), detail: isStr(detail) ? detail : '', labels: choiceLabels(input.options), choices: choiceShapes(input.options), shown }, { askWords });
  // A choice asked with no buttons is the same refusal as choices listed with none (thread-options.ts).
  if (!v.ok) throw new ThreadError(v.message.includes(NO_BUTTONS_WORDS) ? 'needs_options' : 'user_kind', 409, v.message.replace(/^Not sent to the user:/, 'Not handed to the user:'));
}

const SNOOZE_UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };
/** The longest snooze: a year. */
const SNOOZE_MAX_MS = 366 * 86_400_000;

/**
 * When a snooze ends: an ISO datetime, a date alone (that day's local midnight, as a task's start
 * date reads), or a duration from `at` ("90m", "4h", "3d"); never a time already begun, at most a year.
 */
export function parseSnoozeUntil(raw: string, at: string): string {
  const text = raw.trim();
  const now = Date.parse(at);
  const d = /^(\d+(?:\.\d+)?)\s*(m|h|d)$/i.exec(text);
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const ms = d ? now + Math.floor(Number(d[1]) * SNOOZE_UNIT_MS[d[2].toLowerCase()])
    : day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime()
    : Date.parse(text);
  if (Number.isFinite(ms) && ms - now > SNOOZE_MAX_MS) throw new ThreadError('bad_input', 400, `snooze "${text}" is more than a year away.`);
  if (!Number.isFinite(ms)) throw new ThreadError('bad_input', 400, `snooze "${text}" is neither an ISO datetime nor a duration like "4h" / "3d".`);
  if (ms <= now) throw new ThreadError('bad_input', 400, `snooze "${text}" is not in the future.`);
  return new Date(ms).toISOString();
}

function checkPatch(p: ThreadPatch): void {
  if (p.title !== undefined && (typeof p.title !== 'string' || !p.title.trim())) throw new ThreadError('bad_input', 400, 'title must be a few words.');
  if (p.state !== undefined && !THREAD_STATES.includes(p.state)) throw new ThreadError('bad_input', 400, `state must be one of ${THREAD_STATES.join(', ')}.`);
  if (p.close !== undefined && !THREAD_CLOSE_HOWS.includes(p.close)) throw new ThreadError('bad_input', 400, `close must be one of ${THREAD_CLOSE_HOWS.join(', ')}.`);
  if (p.close_why !== undefined && !p.close) throw new ThreadError('bad_input', 400, 'close_why goes with close: acked (finished) or dropped (no longer valid).');
  if (p.close && p.reopen) throw new ThreadError('bad_input', 400, 'close and reopen cannot go together.');
  if (p.snooze !== undefined && typeof p.snooze !== 'string') throw new ThreadError('bad_input', 400, 'snooze must be an ISO datetime, a duration like "4h", or "".');
  if (p.close && p.snooze) throw new ThreadError('bad_input', 400, 'close and snooze cannot go together.');
  if (p.decision !== undefined && p.decision !== 'same' && p.decision !== 'new') throw new ThreadError('bad_input', 400, 'decision must be "same" or "new".');
  if (p.watch !== undefined && typeof p.watch !== 'boolean') throw new ThreadError('bad_input', 400, 'watch must be true or false.');
  if (p.watch && p.close) throw new ThreadError('bad_input', 400, 'watch and close cannot go together.');
  if (p.watch_at !== undefined && !(typeof p.watch_at === 'string' && Number.isFinite(Date.parse(p.watch_at)))) throw new ThreadError('bad_input', 400, 'watch_at must be an ISO datetime.');
  if (p.watch_at !== undefined && p.watch === false) throw new ThreadError('bad_input', 400, 'watch_at places a watched thread: it cannot go with watch false.');
  if (p.known !== undefined && p.known !== 'all' && !(typeof p.known === 'string' && THREAD_MESSAGE_ID_RE.test(p.known))) {
    throw new ThreadError('bad_input', 400, 'known must be a message id of this thread (tm-...) or "all".');
  }
  if (p.answer_off !== undefined && !(typeof p.answer_off === 'string' && THREAD_MESSAGE_ID_RE.test(p.answer_off))) {
    throw new ThreadError('bad_input', 400, 'answer_off must be a message id of this thread (tm-...).');
  }
  if (p.answer_off !== undefined && p.close) throw new ThreadError('bad_input', 400, 'answer_off and close cannot go together: the question waits again.');
  if (p.outdated !== undefined && outdatedWhyOf(p.outdated) === undefined) throw new ThreadError('bad_input', 400, 'outdated must be one line saying why its words no longer hold, or null to take the flag off.');
  if (p.outdated && p.close) throw new ThreadError('bad_input', 400, OUTDATED_WITH_CLOSE);
}

export { lastReactionAt, lastUserAt, reactedSince } from './thread-reacted.js';

/** When the node last spoke in the exchanges through `upTo` (its answers, its first post); '' = never. */
/** The node's newest word in `t` up to message `upTo` (its opener or an answer), with its text. */
function nodeWordOf(t: OrgThread, upTo: number): { at: string; text?: string } | null {
  let word: { at: string; text?: string } | null = t.opener ?? null;
  for (const m of t.messages.slice(0, upTo + 1)) if (m.answer && m.answer.at > (word?.at ?? '')) word = m.answer;
  return word;
}

function nodeWordAt(t: OrgThread, upTo: number): string {
  return nodeWordOf(t, upTo)?.at ?? '';
}

/** A plain acknowledgement ("ok, thanks", "got it", a short Chinese "ok"): no question in it, a few words. */
export function isAcknowledgement(text: string): boolean {
  const t = text.trim();
  return !!t && t.length <= 40 && !/[?\uff1f]/.test(t);
}

/**
 * A node may close his thread only once he reacted after its last answer: an answer he did not
 * answer is not known, however clear it was (2026-11-01, the user: "I had not replied ... clearly
 * I had not acknowledged it ... you cannot remove it"). His last message may be that reaction
 * ("ok, thanks", the node replying to it is fine); a question of his the node is still answering,
 * or answered and he has not reacted to, is not, unless the node quotes his own words asking for
 * the close (`user_words`, closeAskOf). His own Acknowledge needs no check.
 */
function checkClose(file: ThreadsFile, t: OrgThread, by: ThreadWriter, words?: string): void {
  if (by === 'human') return;
  // His quoted words close it.
  if (closeAskOf(t, words)) return;
  // threads_reply_is_card: a question of his on holding words is owed whatever the state (review round 3, M3),
  // until the node answered the thread past it and past his last message (answered-since.ts heldOwed).
  // The record's reading, never stillWaits: whether the node may close moves a card to Done.
  // The read's own rule (thread-owed.ts): the refusal names the message and the call that answers it.
  const held = questionRefusal(t, 'closed', 'holding');
  if (held) throw new ThreadError(held.code, held.status, held.message);
  const lastIdx = t.messages.length - 1;
  const last = t.messages[lastIdx];
  // His Acknowledge kept it pending while its work ran (thread-ack.ts): his reaction to all said before it, until either wrote again.
  if (t.ackedAt && t.state === 'pending' && (!last || last.at <= t.ackedAt) && nodeWordAt(t, lastIdx) <= t.ackedAt && (!t.replyAt || t.replyAt <= t.ackedAt)) return;
  if (!last) {
    // Only the node's own post: closed once he wrote to it after it (anywhere, the node's judgment).
    if (t.opener && reactedSince(file, t.opener)) return;
    throw notReacted('closed', t.opener?.at ?? '', words);
  }
  if (last.answer && reactedSince(file, last.answer)) return;
  // His last message is a plain reaction to what the node said before it, sent after he could read
  // it (thread-view.ts readAfter: an "ok" a second after a long answer is not his reading of it).
  const before = nodeWordOf(t, lastIdx - 1);
  if (before && readAfter(before, last.at) && isAcknowledgement(last.text)) return;
  throw notReacted('closed', last.answer?.at ?? nodeWordAt(t, lastIdx), words);
}

/**
 * The rule that refuses a node's close of a card he acknowledged (Known: thread-known.ts isKnown, or
 * one his Acknowledge still covers: ackHoldsResult, as one Walnut placed at work) that still owes him
 * an answer (thread-owed.ts, the read's rule), threads_reply_is_card in force. His Acknowledge read what
 * was on it, never a question of his still without its answer, so neither it (ackHoldsResult) nor
 * the Known checks of checkClose let the close through (review of 2026-12-06: a settle pass told the
 * node to close one). His own words asking for the close still close it.
 */
function refuseOwedKnownClose(t: OrgThread, words?: string): void {
  if (!replyIsCardNow() || (!isKnown(t) && !ackHoldsResult(t))) return;
  if (closeAskOf(t, words)) return;
  // The read's own rule (thread-owed.ts): his Acknowledge read what came before the question it names.
  const owed = questionRefusal(t, 'closed');
  if (owed) throw new ThreadError(owed.code, owed.status, owed.message);
}

/** The shortest quote that names a message of his, unless it is the whole message: a word or two is no quote. */
const USER_WORDS_MIN = 6;
const quotes = (text: string, quote: string): boolean => {
  const said = wordsKey(text);
  return said.includes(quote) && (quote.length >= USER_WORDS_MIN || quote === said);
};

/**
 * He asked the node in his own words to close the thread, or said it is done or no longer wanted
 * (2026-11-07: a VP was refused closing a thread on the user's 72-character "... close this
 * thread", which the 40-character acknowledgement test did not read as one). The node quotes them
 * (`user_words`); they count when they are in a message of his in this thread (one filed elsewhere
 * is merged in first, so his words about one subject never close another) written after every
 * word the node said in it, except its own reply to that message, and after his every other
 * message in it. Silence still is not knowing: an answer the node gave after those words (to an
 * earlier question of his) keeps the thread open, and no known mark rides on them.
 */
export function closeAskOf(t: OrgThread, words: string | undefined): ThreadMessage | null {
  const quote = wordsKey(words ?? '');
  if (!quote) return null;
  return t.messages.find((m) => quotes(m.text, quote) && afterAllSaid(t, m)) ?? null;
}

/** A task's write on a thread of another node's Threads (any task writes any thread, 2026-12-19). Pure. */
export const otherNodeWrites = (file: Pick<ThreadsFile, 'taskId'>, by: ThreadWriter): boolean => by.startsWith('task:') && by !== `task:${file.taskId}`;

/** Whether `text` (a message of his) holds his words `words` as a close or merge quotes them. Pure. */
export const quotesHim = (text: string, words: string | undefined): boolean => {
  const quote = wordsKey(words ?? '');
  return !!quote && quotes(text, quote);
};

/**
 * His message that holds `words`, read on another node (the chat of the task whose line or call
 * writes thread `id` of this node: any task writes any thread, 2026-12-19), filed under `id` as his
 * copy, in its place by time, so the close or merge that quotes it reads it where it writes
 * (closeAskOf, askedToCombine), as carryHisWords does for his words on another thread of the same
 * node. The file as it is when `id` holds those words already, or is closed or moved. Pure.
 */
export function withHisWordsFrom(file: ThreadsFile, id: string, words: string | undefined, his: Pick<ThreadMessage, 'at' | 'text' | 'via'>): ThreadsFile {
  const t = file.threads.find((x) => x.id === id);
  if (!t || t.closed || t.movedTo || !quotesHim(his.text, words) || t.messages.some((m) => quotesHim(m.text, words))) return file;
  const copy: ThreadMessage = { id: newThreadMessageId(), at: his.at, text: clip(his.text, THREAD_MESSAGE_MAX), via: his.via };
  const messages = [...t.messages, copy].sort((a, b) => a.at.localeCompare(b.at));
  return { ...file, threads: file.threads.map((x) => (x.id === id ? { ...x, messages } : x)) };
}

/**
 * The words of his a node's close quoted, for ThreadClosed.quoted: the message they are in, on this
 * thread (closeAskOf) or else the newest one on any thread of the node (one message of his that
 * closes several threads, "close those three", is filed on one of them only), and where the quote
 * is in its words as keyed (wordsKey). Null when no message of his holds them. Pure.
 */
export function closeQuoteOf(file: ThreadsFile, t: OrgThread, words: string | undefined): NonNullable<ThreadClosed['quoted']> | null {
  const quote = wordsKey(words ?? '');
  if (!quote) return null;
  let hit = closeAskOf(t, words);
  if (!hit) for (const x of file.threads) for (const m of x.messages) if (quotes(m.text, quote) && (!hit || m.at > hit.at)) hit = m;
  if (!hit) return null;
  // The last place they are: in a card answer his own words come after the ask it quotes.
  const from = wordsKey(hit.text).lastIndexOf(quote);
  return { message: hit.id, from, to: from + quote.length };
}

/**
 * His words about a thread go with it (2026-11-26, a trial with a real session, 7 runs of 7: he wrote
 * "that first one is done, close it"; the thread he meant was closed, and his message, filed right
 * after another one and then taken out as a subject of its own, stayed as a card telling him the
 * thread was closed, waiting for his Acknowledge). When a node closes thread `id`, or merges into
 * it, quoting words of his (`user_words`) that are in a message filed on ANOTHER open thread of this
 * node, that message moves under `id`: with its whole thread when it is the only message there,
 * else alone. Only a message that asks nothing (thread-question.ts asksQuestion): one that also asks
 * something keeps its thread, where that question is answered. `holds` says the words are where
 * they must be (default: some message of `id` holds them); the file as it was when they already
 * are, no such message is found, the move is refused, or `holds` still fails after it. Pure.
 */
export function carryHisWords(
  file: ThreadsFile, id: string, words: string | undefined, by: ThreadWriter, at: string, lang: LetterLang = 'en',
  holds: (t: OrgThread) => boolean = (t) => t.messages.some((m) => quotes(m.text, wordsKey(words ?? ''))),
  /** The reply carrying the merge: his words of its turn are answered by it (mergedState). */
  turn?: ReplyTurn,
): ThreadsFile {
  const quote = wordsKey(words ?? '');
  const target = file.threads.find((t) => t.id === id);
  if (by === 'human' || !quote || !target || target.closed || target.movedTo || holds(target)) return file;
  let hit: { thread: OrgThread; message: ThreadMessage } | undefined;
  for (const t of file.threads) {
    if (t.id === id || t.closed || t.movedTo) continue;
    for (const m of t.messages) {
      if (m.via === 'letter' || !quotes(m.text, quote) || asksQuestion(m.text)) continue;
      if (!hit || m.at > hit.message.at) hit = { thread: t, message: m };
    }
  }
  if (!hit) return file;
  try {
    const moved = hit.thread.messages.length === 1 && !hit.thread.opener
      ? mergeThreads(file, hit.thread.id, id, by, at, { questionMoves: false, ...(turn ? { replyTurn: turn } : {}) }).file
      : splitMessageInto(file, hit.thread.id, hit.message.id, id, by, at, lang, { keepOpen: true, ...(turn ? { replyTurn: turn } : {}) }).file;
    const now = moved.threads.find((t) => t.id === id);
    return now && holds(now) ? moved : file;
  } catch (err) {
    if (err instanceof ThreadError) return file;
    throw err;
  }
}

/** `m` came after everything said in `t` but the node's own reply to it. */
function afterAllSaid(t: OrgThread, m: ThreadMessage): boolean {
  if (t.opener && t.opener.at >= m.at) return false;
  return t.messages.every((x) => x.id === m.id || (x.at <= m.at && !(x.answer && x.answer.at > m.at)));
}

/**
 * What he knows, as the node may mark it: the exchanges through the latest message of his whose
 * answer Walnut has read and he wrote after. A later mark asked for is cut back to it; none at all
 * is refused.
 */
function knownThrough(file: ThreadsFile, t: OrgThread, upTo: number, by: ThreadWriter): number {
  if (by === 'human') return upTo;
  for (let k = upTo; k >= 0; k--) {
    const a = t.messages[k].answer;
    if (a && reactedSince(file, a)) return k;
  }
  throw notReacted('marked known', nodeWordAt(t, upTo));
}

function notReacted(what: string, at: string, words?: string): ThreadError {
  const quoted = !!words?.trim();
  // He has not written since (the time rule).
  const why = `${at ? `the user has not written to you since your last word in it (${at})` : 'there is no answer of yours in it he could have reacted to yet'}. `
      + 'An answer he has not reacted to is not known: the thread stays open (answered, your answer in full) until he replies, says ok or '
      + 'thanks, follows up, or acknowledges it. '
      + (quoted
        ? 'The user_words you quoted are not in a message of his in this thread written after everything said in it: quote his words exactly, from his latest message (merge it into this thread first when it was filed elsewhere).'
        : 'If he asked you in his own words to close it, or said it is done or no longer wanted, close it with user_words quoting them.');
  // threads_node_closes_finished: a close names the door that needs no reaction of his (thread-node-close.ts).
  return new ThreadError('not_reacted', 409, `Not ${what}: ${why}${what === 'closed' && nodeClosesNow() ? ` ${FINISHED_DOOR}` : ''}`);
}

/** He watches it: a node's write may not end his watch (an unwatch, or a close that takes it out of Watching). */
function checkHisWatch(t: OrgThread, by: ThreadWriter, what: string): void {
  if (by !== 'human' && t.watched?.by === 'human') {
    throw new ThreadError('watched_by_user', 409, `Not ${what}: the user watches thread ${t.id} (it is on his Watching list); only he stops watching it.`);
  }
}

/** Only a watch, an unwatch or a new place in Watching asked: the thread's change time stays as it is. */
function onlyWatch(p: ThreadPatch): boolean {
  return (p.watch !== undefined || p.watch_at !== undefined) && Object.entries(p).every(([k, v]) => k === 'watch' || k === 'watch_at' || v === undefined);
}

function taskList(ids: readonly unknown[]): string[] {
  return [...new Set(ids.filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(x)))].slice(0, THREAD_TASKS_MAX);
}

/** Whether this patch hands the thread to the user: needs, from a state it was not in, or a closed thread reopened into it. */
export function patchHandsToUser(cur: Pick<OrgThread, 'state' | 'closed'>, patch: Pick<ThreadPatch, 'state' | 'reopen'>): boolean {
  const target = patch.state ?? cur.state;
  return waitsOnUser(target) && (cur.state !== target || (patch.reopen === true && !!cur.closed && target === 'needs'));
}

/** A node's write that rewords a question already waiting on him (its title, ask, summary or choices), and leaves it waiting. */
export function patchRewordsAsk(cur: Pick<OrgThread, 'state' | 'closed'>, patch: Pick<ThreadPatch, 'state' | 'close' | 'title' | 'ask' | 'reply' | 'options'>): boolean {
  return cur.state === 'needs' && !cur.closed && !patch.close && (patch.state === undefined || patch.state === 'needs')
    && (patch.title !== undefined || patch.ask !== undefined || patch.reply !== undefined || patch.options !== undefined);
}

/**
 * `source`: the writer's own session as Walnut verified it (ThreadTextSource); absent for the user
 * and for a caller Walnut could not place, whose summary then reads as written by an unknown session.
 */
export function updateThread(file: ThreadsFile, id: string, patch: ThreadPatch, by: ThreadWriter, at: string, source?: ThreadTextSource, opts: { line?: boolean; nodeCloses?: boolean; author?: boolean; readTo?: string } = {}): { file: ThreadsFile; thread: OrgThread } {
  checkPatch(patch);
  // A node's summary must say something on its own: his card shows only it (org/thread-summary-content.ts),
  // a closed card too, for its week in Done (a close needs no summary, but words given with one are his card's).
  // A status line's words are judged where the line is read (status-threads.ts lineWords).
  if (by !== 'human' && !opts.line && isStr(patch.reply)) {
    const was = find(file, id);
    // A chat reply itself (reply_is) may quote him: he read it so in the chat already.
    const empty = summaryPointsElsewhere(patch.reply, { needs: (patch.state ?? was.state) === 'needs', holdsChoices: holdsChoices(patch.options ?? was.options) }) ?? (patch.reply_is === 'reply' ? null : summaryRepeatsHim(patch.reply, was.messages.map((m) => m.text)));
    if (empty) throw new ThreadError('bad_input', 422, empty);
    // A decision of his asked from a thread out of his Needs you reads as a result with no buttons.
    if ((patch.state ?? was.state) !== 'needs' && asksHimNow(patch.reply)) throw new ThreadError('bad_input', 422, ASKS_OUTSIDE_NEEDS);
  }
  file = stampLegacyReplyAt(file);
  const cur = find(file, id);
  // threads_explicit_open: a node's TL;DR that says its title again or names nothing of the thread is not written: a call
  // is refused in words, a card line's goes (the Stop check sent it back in its turn: reply-card-stop.ts) (thread-tldr-check.ts).
  const tldrWhy = by !== 'human' && isStr(patch.latest) ? tldrRefusal({ id, title: isStr(patch.title) ? patch.title : cur.title, description: isStr(patch.description) ? patch.description : cur.description }, patch.latest) : null;
  if (tldrWhy && !opts.line) throw new ThreadError('bad_input', 422, tldrWhy);
  if (tldrWhy) { patch = { ...patch }; delete patch.latest; }
  // threads_explicit_open: a closed thread's own TL;DR and description, written on it as its label (thread-latest-write.ts).
  if (closedLabelOnly(cur, patch as Record<string, unknown>, by)) {
    const next = writeClosedLabel(cur, patch as { latest?: string; description?: string }, at);
    return { file: replace(file, next, cur.updatedAt), thread: next };
  }
  const tldrAsked = closeNeedsTldr(cur, patch, by, opts);
  if (tldrAsked) throw new ThreadError('bad_input', 422, tldrAsked);
  // A node's finished close (close with close_why, thread-node-close.ts) of a thread that is closed already.
  // A closed thread still reads its last state (answered), so a node may well close it again (2026-12-17:
  // such a close of a thread the node had dropped an hour before went down the reaction path, was refused
  // not_reacted, and the hint offered the very call it had sent). A close a later write of the node's
  // would undo (thread-closed-by.ts closeStillOpens) is replaced by this one, with its reason, further
  // down. Any other close stands: nothing is left to close, so the call is read as if it named no close
  // at all, and what else it carries meets every rule of a write on a closed thread (he closed it, Walnut
  // settled it over a day ago, it moved or was merged away). Nothing else in it: nothing is written.
  // The finished close is asked for: close with close_why by a node, while its switch is on. Off, close_why means nothing.
  const finishedAsked = !!patch.close && patch.close_why !== undefined && by !== 'human' && (opts.nodeCloses ?? nodeClosesNow());
  if (finishedAsked && cur.closed) {
    const why = closeWhyOf(patch.close_why);
    if (typeof why !== 'string') throw new ThreadError(why.code, why.status, why.message);
    if (!closeStillOpens(cur, Date.parse(at))) {
      const { close: _c, close_why: _w, user_words: _u, ...rest } = patch;
      patch = rest;
      if (!Object.values(patch).some((v) => v !== undefined)) return { file, thread: cur };
    }
  }
  // A node's close that closes nothing (the thread is closed that way already) frees no write from the
  // rules of a thread he closed or Walnut settled over a day ago (review of 2026-12-17: the same words
  // with no close were refused, with it they were written on his closed card).
  const closesNothing = by !== 'human' && !!patch.close && cur.closed?.how === patch.close && !finishedAsked;
  // A thread Walnut closed by itself (thread-closed-by.ts): a card line comes reopened by its own rule
  // (status-thread-line.ts lineOutcome); a thread_update meets the same rule there (settledUpdate): news
  // within the day opens it, a state alone or a short progress update is its latest line only, the
  // answer he read kept, and past the day it is refused as the line is. One he closed, or one dropped, keeps its close and the checks below.
  if (by !== 'human' && opts.line && !patch.close && !patch.reopen && opensForLine(cur, Date.parse(at)) && (patch.state !== undefined || (isStr(patch.reply) && patch.reply !== cur.reply))) patch = { ...patch, reopen: true };
  // A session's own write (by task, or `author`: its door's, threads-store.ts ThreadDoor, which a session Walnut
  // cannot place writes as 'agent' too): Walnut's own writes ('agent', no door) on its closed threads stay as they were.
  if (by !== 'human' && (by !== 'agent' || opts.author) && !opts.line) {
    const { close: _same, ...noClose } = patch;
    const settled = settledUpdate(cur, closesNothing ? noClose : patch, Date.parse(at));
    if (settled && 'refused' in settled) throw new ThreadError('thread_closed', 409, `Thread ${id} ${settled.refused}`);
    // Within the day such a write is as it was: its words on the card, the close kept.
    if (settled && !closesNothing) {
      patch = settled.patch;
      // Nothing left for the card (a state alone): it stays as he left it.
      if (!Object.values(patch).some((v) => v !== undefined)) return { file, thread: cur };
    }
  }
  // A status line never shows him again what he already has (thread-known.ts lineMay): every line path goes through here.
  if (opts.line && !lineMay(cur, patch)) {
    throw new ThreadError('he_has_it', 409, `Thread ${id}: he acknowledged its result. A status line only closes it (done); something new for him is your thread_update.`);
  }
  // Nor a node's own words that say again what he acknowledged (a close carrying them, a reopen on news).
  if (by !== 'human' && !opts.line && !patch.close && isStr(patch.reply) && patch.state !== 'needs') {
    const again = repeatsAcknowledged(cur, patch.reply);
    if (again) throw new ThreadError('he_has_it', 409, `Thread ${id}: ${again}`);
  }
  // A thread that moved lives on at the other node: it is changed there, never opened again here.
  if (movedAway(cur) && (patch.reopen || patch.watch)) {
    throw new ThreadError('thread_closed', 409, `Thread ${id} moved to ${cur.movedTo!.title} (${cur.movedTo!.task}) with its work: it is open there.`);
  }
  // He closed it himself (Acknowledge, a drop, or a close on his word: thread-closed-by.ts closedByHim):
  // it stays closed (2026-11-20, the user: a thread he closed stays closed, he already knows it). Only
  // he opens it again (a Follow up on it); a node neither reopens it nor writes on it, as his card line
  // is refused (2026-12-11: the line was refused while the op changed his closed card's words, and
  // `reopen` went past the check). A node's news about it is a new thread.
  const writesCard = patch.state !== undefined || isStr(patch.reply) || isStr(patch.latest) || patch.ask !== undefined || patch.options !== undefined;
  // Whatever close the call names: one of another kind would put the node's close in the place of his, with its words on his card.
  if (by !== 'human' && (patch.reopen || writesCard) && closedByHim(cur)) {
    throw new ThreadError('thread_closed', 409, `Thread ${id} is closed: the user closed it himself, so it stays closed and nothing more is written on it. Something new about it is a new thread (thread_create); his own Follow up on it opens it again.`);
  }
  // A thread merged into another lives on there: its words would be on no card (thread-closed-by.ts `gone`).
  if (by !== 'human' && writesCard && cur.mergedInto && !cur.movedTo) {
    throw new ThreadError('thread_closed', 409, `Thread ${id} was merged into ${cur.mergedInto.id} (${cur.mergedInto.title}): write there.`);
  }
  // Back before him after his words, or a new choice while it waits: it starts from his words (thread-return.ts).
  const handing = patchHandsToUser(cur, patch);
  const back = returnRefusal(cur, patch, by, handing);
  if (back) throw new ThreadError('returned_ask', 409, back);
  // The summary the decision stands on, before what was done since his words goes under it: that
  // note is no background for the question, so the card's checks below read the summary without it.
  const decisionSummary = isStr(patch.reply) ? patch.reply : cur.reply ?? '';
  if (handing && by !== 'human' && wroteSinceNeeds(cur) && isStr(patch.since_you_wrote) && patch.since_you_wrote.trim()) {
    patch = { ...patch, reply: returnedReply(cur, patch.since_you_wrote, decisionSummary) };
  }
  // One matter, one card (threads_card_check): a decision asked on a card that held a result keeps
  // that result under the new question, unless an answer there still says it (thread-one-matter.ts).
  // A reply's part keeps the earlier result beside it instead, never inside it (reply-earlier.ts).
  const part = patch.reply_is === 'reply';
  if (handing && !part && by !== 'human' && cardCheckNow() && isStr(patch.reply) && patch.reply.trim()) {
    const earlier = earlierResultOf(cur);
    if (earlier && earlier !== withoutEarlier(patch.reply)) patch = { ...patch, reply: withEarlierOf(patch.reply, cur, earlier, THREAD_REPLY_MAX) };
  } else if (!handing && !part && by !== 'human' && !opts.line && !patch.close && (cardCheckNow() || otherNodeWrites(file, by)) && isStr(patch.reply) && patch.reply.trim() && cur.state === 'answered' && hasThreadNews(cur)) {
    // ...and a node's new summary over a result he has not read keeps that result under it: the
    // same-matter refusal sends a node's result to this card (thread-dup-words.ts sameMatterWords),
    // and a wrong "same" must never replace what he has not read. Another node's words on this
    // node's card (any task writes any thread, 2026-12-19) always go above the unread result as an
    // update, whatever the switch says: they never replace the holder's answer he has not read.
    const earlier = earlierResultOf(cur);
    if (earlier && earlier !== withoutEarlier(patch.reply)) patch = { ...patch, reply: withEarlierOf(patch.reply, cur, earlier, THREAD_REPLY_MAX) };
  }
  // Handed to the user: needs, from a state it was not in, or a closed thread reopened into it.
  if (handing) {
    // The card's shape first (no summary hides all below the first line), then the question's words.
    if (by !== 'human') {
      const own = decisionSummary;
      const card = needsCardRefusal({ title: patch.title ?? cur.title, summary: own || cur.opener?.text || '', hasSummary: !!own.trim(), opener: cur.opener?.text, options: choiceLabels(patch.options ?? cur.options) });
      if (card) throw new ThreadError('user_kind', 409, card);
    }
    // The ask's own words only: never older context, where a sender names its source (user-kind.ts).
    checkHandedToUser(by, { ...patch, options: patch.options ?? cur.options, ...(cur.opener ? {} : { own_words: [patch.ask, patch.reply ?? cur.reply].filter(isStr).join('\n') }) }, [patch.title ?? cur.title, patch.ask, patch.reply].filter(isStr).join('\n'), [patch.reply, cur.reply, cur.opener?.text].filter(isStr).join('\n'),
      threadCardShown({ title: patch.title ?? cur.title, ask: patch.ask ?? cur.ask, summary: decisionSummary, opener: cur.opener?.text, options: patch.options ?? cur.options }));
  } else if (by !== 'human' && patchRewordsAsk(cur, patch)) {
    // Leaving needs or closing is never held to it. A question already waiting on him, reworded: it
    // must still read on its own (ask-clarity.ts), judged as the card he reads after this write (its
    // stored summary and choices included), so a card stored before the bare-card check is rewritten
    // whole or left as it is. Walnut's own writes on such a card all leave needs.
    // The question is the card's question; its summary and opener are the body under it (questionOfCard).
    const shown = threadCardShown({ title: patch.title ?? cur.title, ask: patch.ask ?? cur.ask, summary: patch.reply ?? cur.reply, opener: cur.opener?.text, options: patch.options ?? cur.options });
    const unclear = askClarityRefusal(questionOfCard(shown), [patch.reply ?? cur.reply, cur.opener?.text].filter(isStr).join('\n'),
      choiceLabels(patch.options ?? cur.options),
      isStr(patch.design_review) ? patch.design_review : showsDesign([cur.title, cur.ask, cur.reply].filter(isStr).join('\n')) ? 'small: reviewed when it was handed over' : '',
      { ...(cur.opener ? {} : { ownWords: [patch.ask ?? cur.ask, patch.reply ?? cur.reply].filter(isStr).join('\n') }), choices: choiceShapes(patch.options), standalone: true,
        // The card keeps no kind: one handed with no buttons (a fact he answers in words) is not asked for them
        // again on a reword; taking its buttons off, or a kind it names now, is read as written (ask-choice.ts).
        freeText: patch.user_kind === 'user_info' || (patch.options === undefined && !choiceLabels(cur.options).length), shown });
    if (unclear) throw new ThreadError(unclear.includes(NO_BUTTONS_WORDS) ? 'needs_options' : 'user_kind', 409, unclear.replace(/^Not sent to the user:/, 'Not handed to the user:'));
  }
  if (patch.watch === false && cur.watched) checkHisWatch(cur, by, 'unwatched');
  if (patch.close && !cur.closed) checkHisWatch(cur, by, 'closed');
  // His reply from a card above has not reached the task yet: it is not done with it (thread-reply.ts).
  const unread = threadsPopUpNow() && by !== 'human' && !cur.closed && (patch.close || patch.state === 'answered') ? cur.messages.find(replyUnread) : undefined;
  if (unread) {
    throw new ThreadError('reply_pending', 409, `Thread ${id} holds his reply that has not reached you yet: read it whole first with thread_get {"id":"${id}","message":"${unread.id}"} (it also comes to you as his message).`);
  }
  if (onlyWatch(patch)) return watchOnly(file, cur, patch, by, at);
  // An Outdated flag alone (organize/outdated.ts): only the flag is written, so the card neither moves nor reads newer.
  if (onlyOutdated(patch)) return outdatedOnly(file, cur, patch, by, at);
  // A reopen is the one reopen write (thread-closed-by.ts reopened): its close, done mark and state mark go first; its state is settled below.
  const next: OrgThread = patch.reopen ? { ...reopened(cur, at, true), by } : { ...cur, updatedAt: at, by };
  if (patch.answer_off !== undefined) {
    const off = takeAnswerOff(patch.reopen ? { ...cur, closed: undefined } : cur, patch.answer_off, by, at);
    if (!Array.isArray(off)) throw new ThreadError(off.code, off.status, off.message);
    next.messages = off;
  }
  // threads_reply_is_card: a session's subject is taken once (thread-latest-write.ts); its caller tells a second one.
  if (patch.title !== undefined && !titleKept(cur, by, patch.title)) { next.title = clip(credentialFreeTitle(patch.title, cur.opener?.text ?? cur.messages[0]?.text), THREAD_TITLE_MAX); next.titled = true; delete next.titleHeld; noteTitleTaken(next, by, at); }
  if (patch.ask !== undefined) { if (patch.ask.trim()) next.ask = clip(patch.ask, THREAD_ASK_MAX); else delete next.ask; }
  // The summary's writer moves only with its words: the same words sent again (a state move that
  // repeats the reply) keep the writer they had, so a path in them still opens where it was written.
  // Repeating the same words is not news and never advances the summary receipt.
  if (patch.reply !== undefined) {
    const whole = patch.reply_is === 'reply';
    // A reply's part: kept whole, `reply` its bounded head (replyWhole beside it when longer).
    const full = patch.reply.trim() ? clip(patch.reply, whole ? THREAD_ANSWER_MAX : THREAD_REPLY_MAX) : undefined;
    // The result it replaces while he has not seen it stays beside it as one earlier note (reply-earlier.ts).
    const earlier = full && whole ? replyEarlierOf(cur, full, handing && by !== 'human' && cardCheckNow()) : undefined;
    const text = full && whole ? replyWithEarlier(full, earlier, THREAD_REPLY_MAX) : full;
    // A part compares with the whole it would replace; any other write with `reply`, as before the
    // experiment. Either way the summary's own words without the earlier note a write carried in are
    // the same words: sent again they keep the note and the summary's time, so a summary he read stays
    // read (review round 2 of 2026-12-06, F7).
    const desc = descriptionOf(cur);
    // The whole kept beside a part carries no note; else the summary less the note at its end (carriedNote).
    const own = cur.reply ? (desc !== cur.reply ? desc?.trim() : carriedNote(cur).head) : undefined;
    const same = !!full && full.trim() === own;
    if (!same && (whole ? full !== desc : text !== cur.reply)) {
      if (cur.reply && !cur.replyAt) next.replyAt = legacySummaryAt(cur);
      setReply(next, text, by, source);
      if (text && whole) {
        next.replyIs = 'reply';
        if (full !== text) next.replyWhole = full;
        if (earlier) next.replyEarlier = earlier;
        // Tied to the `reply` they were written beside (thread-reply-view.ts replyKeyOf).
        if (next.replyWhole !== undefined || next.replyEarlier) next.replyKey = replyKeyOf(text);
      }
      if (text) next.replyAt = at; else delete next.replyAt;
      // Whose words the summary is now: a line's, or anyone else's (thread-known.ts ackHoldsResult).
      next.lineReplyAt = opts.line && text ? at : NO_LINE_REPLY;
      // The result a line's words went above, for the next line (sessions/status-thread-line.ts); any other summary leaves none.
      if (opts.line && text && isStr(patch.words_over) && patch.words_over.trim()) next.wordsOver = wordsOverMark(cur, patch.words_over, at); else delete next.wordsOver;
    } else if (text && !next.replyAt) next.replyAt = legacySummaryAt(cur);
  }
  // A whole or a note written beside another `reply` (an older version's write, a rollback) goes now.
  if (asideStale(next)) { delete next.replyWhole; delete next.replyEarlier; delete next.replyKey; }
  applyLatest(next, cur, patch.latest, at);
  applyDescription(next, patch.description);
  if (patch.state !== undefined) next.state = patch.state;
  // Its answer taken off: the question waits again, on the node.
  else if (patch.answer_off !== undefined) next.state = 'working';
  // A new summary on a thread out of his sight is news: it shows (answered), unless the same write names a state.
  else if (HIDDEN_STATES.has(cur.state) && next.reply !== undefined && next.reply !== cur.reply) next.state = 'answered';
  // A summary that answers the thread (answered or needs, new words) goes under his messages whose holding
  // words it may fill (mayFillHeld: never when he has a newer message still waiting, which it answers
  // instead; or a hand-off it answers, resultOfHandOff: its requests all settled before it); a line's
  // part is filed by its own turn (reply-part-answers.ts).
  // A full answer of the node's own (answered, words that read on their own, never a status line's) also goes under
  // every message of his the session had read that is still owed one (thread-answer-earlier.ts owedPlain: no answer at
  // all, newer than the thread's last full reply before this write; `readTo`, what its last ended turn read). The one
  // rule of the turn's end (reply-part.ts owedBefore), over the same messages: no check of whose session a message went to,
  // as the turn's end has none (reply-card.ts sawMessage), so a lead's full summary on a thread moved in from a subtask
  // (moveThreadIn keeps the subtask's sid) or on messages with no sid fills them too (review r2, m-a).
  const owedTo = !part && by !== 'human' && !opts.line && opts.readTo && source?.sid && next.state === 'answered' && !!next.reply && next.reply !== cur.reply && fullAnswer({ text: next.reply }) ? opts.readTo : undefined;
  const owedIds = new Set(owedTo ? owedBefore(cur, { after: owedTo, upTo: owedTo }, () => true).map((m) => m.id) : []);
  const owed = (m: ThreadMessage) => owedIds.has(m.id);
  if (!part && by !== 'human' && next.reply && next.reply !== cur.reply && (next.state === 'answered' || next.state === 'needs') && next.messages.some((m) => heldOpen(cur, m) || owed(m))) {
    const said: ThreadAnswer = { text: next.reply, at, part: true, ...(verifiedSource(source) ?? {}) };
    const t0 = next;
    // A reply that handed his request on (handedTo) is filled only by the node's own word: a reply's
    // part (words above a card line) or its own thread_update. A line (a status answer, a bare card
    // line) leaves the row and its handedTo as they are, whatever its state (2026-12-03: a status
    // answer's line writes the state and the latest line only, never an answer under his message).
    const lineMayFill = (m: ThreadMessage) => !(opts.line && m.answer?.handedTo);
    // Held open before this write: the summary it writes is what may answer them.
    next.messages = next.messages.map((m) => (heldOpen(cur, m) ? fileAnswer(m, said, { replace: true, fillsHeld: (mayFillHeld(t0, m) || resultOfHandOff(m.answer, said)) && lineMayFill(m) }) : m));
    // Then the ones owed (no answer at all): after the held ones, so filling them never lets older holding words go (M1).
    next.messages = next.messages.map((m) => (owed(m) ? fileAnswer(m, said) : m));
  }
  // The node's done (thread-done-kind.ts): only a status line says it; any other move of its state or words ends it.
  if (opts.line && patch.line_done === true) next.doneAt = at;
  else if (next.doneAt && (patch.line_done === false || patch.state !== undefined || patch.answer_off !== undefined || (patch.reply !== undefined && next.reply !== cur.reply) || patch.reopen)) delete next.doneAt;
  // The status answer's mark (lineState): a state it moves is its own, one it leaves keeps whose it
  // was; a state anyone else sets (or a close, a reopen) is no longer the answer's.
  if (opts.line && patch.state !== undefined) { if (patch.state !== cur.state) next.lineState = at; }
  else if (patch.state !== undefined || patch.close || patch.reopen) delete next.lineState;
  if (handing && by !== 'human') next.needsAt = at;
  // Real news takes a snooze off: the thread now waits on him (needs) or its result is in (answered).
  if (next.snoozed && next.state !== cur.state && (next.state === 'needs' || next.state === 'answered')) delete next.snoozed;
  if (patch.snooze !== undefined) {
    if (!patch.snooze.trim()) delete next.snoozed;
    else {
      if (cur.closed && !patch.reopen) throw new ThreadError('thread_closed', 409, `Thread ${id} is closed: there is nothing to snooze.`);
      next.snoozed = { until: parseSnoozeUntil(patch.snooze, at), at, by };
    }
  }
  if (patch.options !== undefined) {
    const options = optionsOf(patch.options);
    if (options.length && next.state !== 'needs') throw new ThreadError('bad_input', 400, 'options go with state needs: he picks one while it waits on him.');
    if (options.length) next.options = options; else delete next.options;
  }
  // Its options are its needs: a thread that leaves needs keeps none.
  if (next.state !== 'needs') delete next.options;
  // A needs write whose summary lists choices in words carries them as options (his own request,
  // `ask`, is his words: never judged).
  if (next.state === 'needs' && (patch.state !== undefined || patch.reply !== undefined || patch.options !== undefined)) {
    checkChoicesAsOptions(by, [next.reply], next.options);
  }
  if (patch.tasks !== undefined) { const l = taskList(patch.tasks); if (l.length) next.tasks = l; else delete next.tasks; }
  if (patch.add_tasks?.length) next.tasks = taskList([...(next.tasks ?? []), ...patch.add_tasks]);
  // One answer read (threads_reply_is_card, thread-answer-ack.ts): its exchange as of now, no other.
  // A node's write of it rests on his word, as its close does (checkClose): his words asking for it,
  // or his reaction since.
  const seen = ackSeenFor(next, patch, by);
  if (seen) {
    const acked = ackAnswersOn(next, seen, at, undefined, ownBoxPress(by, patch));
    if (!acked.ok) throw new ThreadError(acked.code, acked.status, acked.message);
    const onHisWord = !!closeAskOf(cur, patch.user_words);
    const unreacted = acked.answers.find((a) => !reactedSince(file, a));
    if (by !== 'human' && !onHisWord && unreacted) throw notReacted('acknowledged', unreacted.at ?? '', patch.user_words);
    // A node entry read on its own (a boxed card's box): his own Acknowledge, or the node on his word.
    if (acked.entriesRead && by !== 'human' && !onHisWord) throw notReacted('acknowledged', Object.values(acked.entriesRead)[0] ?? '', patch.user_words);
    next.messages = acked.messages;
    if (acked.entriesRead) next.entriesRead = acked.entriesRead;
  }
  // Closing a closed thread again changes nothing (the node is not told twice).
  if (patch.known !== undefined) {
    const upTo = patch.known === 'all' ? cur.messages.length - 1 : cur.messages.findIndex((m) => m.id === patch.known);
    if (upTo < 0 && patch.known === 'all') throw new ThreadError('no_message', 409, `Thread ${id} holds no message of his yet: there is nothing he knows.`);
    if (upTo < 0) throw new ThreadError('no_message', 404, `No message ${patch.known} in thread ${id}.`);
    const through = knownThrough(file, cur, upTo, by);
    next.known = { through: cur.messages[through].id, by, at };
    // An agent's prefix mark never proves the user read this thread's summary.
    if (by === 'human') next.reactedAt = at;
    const readAt = by === 'human' ? at : lastReactionAt(file) ?? '';
    // His own mark covers what he marked; the node's covers only what his last message could follow.
    // The node's mark never reads holding words with real words (heldForHisAct); his own Acknowledge of the card does.
    next.messages = next.messages.map((m, i) => i <= through && m.answer && (by === 'human' ? seenFrom(m.answer) <= readAt : !heldForHisAct(m.answer) && readAfter(m.answer, readAt))
      ? { ...m, readAt: m.readAt && m.readAt > readAt ? m.readAt : readAt } : m);
  }
  // The node closes its own finished thread with its reason, no reaction of his (thread-node-close.ts):
  // none of the reaction checks below, only its own refusals (his decision, his question), whoever holds the thread.
  // `nodeCloses`: the switch as the store read it for this write (threads-store.ts patchThread, which skipped the seen check on it).
  // On a thread closed already this is the close it replaces (the top of this function): any other was read as no close.
  const finished = !!patch.close && finishedAsked;
  if (finished) {
    const why = closeWhyOf(patch.close_why);
    if (typeof why !== 'string') throw new ThreadError(why.code, why.status, why.message);
    const refused = finishedCloseRefusal(cur);
    if (refused) throw new ThreadError(refused.code, refused.status, refused.message);
    next.closed = { how: patch.close!, at, by, why };
    delete next.snoozed;
  } else if (patch.close && (!(cur.closed && cur.closed.how === patch.close) || by === 'human' && cur.closed.reacted)) {
    // A thread the node opened that he never answered may be dropped by it: he was never asked yet.
    const ownUnseen = patch.close === 'dropped' && !!cur.opener && !cur.messages.length && by === cur.opener.by;
    // A close of what he acknowledged with its result, by a line or the node's own thread_update: his
    // Acknowledge was his reaction (thread-known.ts ackHoldsResult; 2026-11-23, a node refused
    // not_reacted three times on cards he had acknowledged).
    if (by !== 'human' && !ownUnseen) refuseOwedKnownClose(cur, patch.user_words);
    const ackCovers = ackHoldsResult(cur);
    // Nothing left on it for him, by the settled rule (thread-settle.ts): no reaction of his is needed.
    // threads_branch_keeps_parent: a refusal says which open sub-card kept it (thread-settle.ts namingOpenSubCards).
    try {
      if (!ownUnseen && !ackCovers && !closeSettles(file, cur, at)) checkClose(file, cur, by, patch.user_words);
    } catch (err) { throw namingOpenSubCards(file, cur, err); }
    // A close that rests on his word: his words it quotes, or his Acknowledge of its result (thread-report-ask.ts closedOnHisWord).
    const onHisWord = by !== 'human' && (ackCovers || (typeof patch.user_words === 'string' && !!patch.user_words.trim()));
    // The words of his the close quotes, for the Threads benchmark's count of who closed (ThreadClosed.quoted).
    const quoted = by !== 'human' ? closeQuoteOf(file, cur, patch.user_words) : null;
    next.closed = { how: patch.close, at, by, ...(onHisWord ? { onHisWord: true } : {}), ...(quoted ? { quoted } : {}) };
    delete next.snoozed;
  }
  // Reopening preserves read receipts: the view still requires news.
  if (patch.reopen) next.state = reopenedState(next.state, patch.state !== undefined);
  // Only a system reaction-close may reopen on actual news, never an explicit user close.
  if (!patch.close && next.closed?.reacted && (next.state === 'needs' || hasThreadNews(next))) delete next.closed;
  if (next.closed) delete next.options;
  // A line given with a move of the state is that state's line: its time moves with it, so the store's
  // one rule for a state move keeps it (thread-latest-write.ts latestFollowsState, review round 1, S3).
  if (patch.latest !== undefined && next.latest && next.state !== cur.state) next.latest_at = at;
  applyWatch(next, cur, patch, by, at);
  // Only its ask in other words: the thread is the decision, so nothing moved (no news, no new
  // change time, no overdue clock reset; 2026-11-09, ask-decision.ts).
  // Nor its latest line alone (thread-latest-write.ts): his list does not re-sort for it.
  if (onlyAskReworded(cur, next) || onlyLatestMoved(cur, next)) { next.updatedAt = cur.updatedAt; next.by = cur.by; }
  // The Outdated flag given with other changes is set after them; one already there ends with a close or the node's new words.
  if (patch.outdated !== undefined) setOutdated(next, patch.outdated, by, at);
  if (next.outdated && !outdatedHolds(next)) delete next.outdated;
  // Never answered with nothing to read (thread-answered-readable.ts): a write that would leave it so
  // is refused and the thread keeps its state. A wrong answer taken off with no state of its own sets
  // working (above), so it is never refused; only a write that names answered over nothing is.
  // A line's write (`opts.line`, threads-store.ts writeOwnThreads) was judged where its plan is made
  // (status-thread-line.ts readablePlan), which knows the line's words and its turn: a line whose
  // turn's reply the answers job files under his message after this write is let through there, and
  // judged again here it would be refused in between (2026-12-12, main red: a reply's card lines,
  // then the answers).
  if (by !== 'human' && !opts.line && 'refuse' in answeredReadable(cur, next, undefined)) throw new ThreadError('nothing_to_read', 409, nothingToReadText(id));
  return { file: replace(file, next, at), thread: next };
}

/** Whether `next` differs from `cur` only in its ask, said in other words (and who wrote last). Pure. */
export function onlyAskReworded(cur: OrgThread, next: OrgThread): boolean {
  // Its words only: another target, number, "not" or direction is news (ask-decision.ts).
  if (cur.ask === next.ask || !cur.ask || !next.ask || !sameDecisionWords(cur.ask, next.ask)) return false;
  const skip = new Set(['ask', 'updatedAt', 'by']);
  const keys = new Set([...Object.keys(cur), ...Object.keys(next)].filter((k) => !skip.has(k)));
  const a = cur as unknown as Record<string, unknown>;
  const b = next as unknown as Record<string, unknown>;
  return [...keys].every((k) => a[k] === b[k] || JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/**
 * Watch (a closed thread first needs reopen) or unwatch `next`, then place it in Watching
 * (`watch_at`); a watch of his stays his when a node watches it again, and keeps its place.
 */
function applyWatch(next: OrgThread, cur: OrgThread, patch: Pick<ThreadPatch, 'watch' | 'watch_at'>, by: ThreadWriter, at: string): void {
  if (patch.watch === false) { delete next.watched; return; }
  if (patch.watch) {
    if (next.closed) throw new ThreadError('thread_closed', 409, `Thread ${cur.id} is closed: reopen it to watch it.`);
    if (!cur.watched) next.watched = { at, by };
    else if (by === 'human' && cur.watched.by !== 'human') next.watched = { at: cur.watched.at, by };
  }
  if (patch.watch_at !== undefined) {
    if (!next.watched) throw new ThreadError('bad_input', 409, `Thread ${cur.id} is not watched: watch it first (watch: true), then place it.`);
    next.watched = { ...next.watched, at: new Date(Date.parse(patch.watch_at)).toISOString() };
  }
}

/** A watch, an unwatch or a new place alone: nothing else of the thread moves (its change time keeps its place in its group). */
/** The patch names only the Outdated flag. */
function onlyOutdated(p: ThreadPatch): boolean {
  return p.outdated !== undefined && Object.entries(p).every(([k, v]) => k === 'outdated' || v === undefined);
}

/** The flag as the patch says it, on `next`: its line stored with who and when, or taken off. A closed card takes none. */
function setOutdated(next: OrgThread, raw: string | null, by: ThreadWriter, at: string): void {
  const why = outdatedWhyOf(raw);
  if (!why) { delete next.outdated; return; }
  if (next.closed) throw new ThreadError('thread_closed', 409, `Thread ${next.id} is closed: there is nothing to flag as outdated.`);
  next.outdated = { why, at, by };
}

/** A write of the Outdated flag alone: no other field moves (not `updatedAt`, not `by`, no read mark). */
function outdatedOnly(file: ThreadsFile, cur: OrgThread, patch: ThreadPatch, by: ThreadWriter, at: string): { file: ThreadsFile; thread: OrgThread } {
  const next: OrgThread = { ...cur };
  setOutdated(next, patch.outdated ?? null, by, at);
  if (next.outdated?.why === cur.outdated?.why) return { file, thread: cur };
  return { file: { ...file, threads: file.threads.map((t) => (t.id === next.id ? next : t)) }, thread: next };
}

function watchOnly(file: ThreadsFile, cur: OrgThread, patch: ThreadPatch, by: ThreadWriter, at: string): { file: ThreadsFile; thread: OrgThread } {
  const next: OrgThread = { ...cur };
  applyWatch(next, cur, patch, by, at);
  if (next.watched === cur.watched) return { file, thread: cur };
  return { file: replace(file, next, at), thread: next };
}

/**
 * He asked the node to combine threads, in his own words: the node's `user_words` are in a message
 * of his on one of this node's threads, open or closed (his words about cards are filed wherever
 * Walnut put them, often a thread of their own, so the two being merged need not hold them).
 */
function askedToCombine(file: ThreadsFile, words: string | undefined): boolean {
  const quote = wordsKey(words ?? '');
  return !!quote && file.threads.some((t) => t.messages.some((m) => quotes(m.text, quote)));
}

export interface MergeOptions {
  /** False: a split's one message that did not open its thread (splitMessageInto). */
  questionMoves?: boolean;
  /** His words asking to combine them (thread_update user_words, a merge line's words). */
  userWords?: string;
  /** The reply that carries this merge as it ends its turn (a card line): it answers his question there when that came in its turn (thread-question.ts ReplyTurn). */
  replyTurn?: ReplyTurn;
  /** False: the merged thread leaves no record (a thread made in the same write only to carry one message on). */
  record?: boolean;
  /**
   * The moving card's summary is carried onto the kept card, one card's words on top and the other's
   * under them as an earlier note (thread-merge-carry.ts, the one rule), so the merge takes no result
   * out of his sight. Unset: every merge but his own carries it (a node's merge line or merge_into, a
   * join made later: 2026-12-02, 7 of 10 node merges of a card with a summary lost it); his own is his
   * hand or a merge he asked for (`userWords`). Two cards the node opened always carry, whoever merges
   * (their words are the node's own posts, never his).
   */
  carry?: boolean;
  /** A try of the merge the other way, so a refusal names it only when it goes (thread-merge-way.ts): it tries no further way. */
  trial?: boolean;
  /**
   * The caller says the two cards ask him ONE decision (thread_update `decision: "same"` with
   * merge_into): two cards that both wait on him merge only so, or when a decision id agrees, never
   * on likeness of their words (thread-merge-way.ts).
   */
  sameDecision?: boolean;
}

/**
 * Put thread `fromId` under `intoId`: its messages join the target in time order, its tasks too,
 * and it is gone. The node does this when a new message is about an open subject. Two threads the
 * node opened itself merge too (2026-11-23: two such threads about one issue could only be closed):
 * the target keeps its first post, and the other's words are carried by the one rule
 * (thread-merge-carry.ts): until 2026-12-06 the other's newer word replaced the target's summary
 * whole, and a one-line progress post took the place of a result he had not read.
 */
export function mergeThreads(file: ThreadsFile, fromId: string, intoId: string, by: ThreadWriter, at: string, opts: MergeOptions = {}): { file: ThreadsFile; thread: OrgThread } {
  // Every refusal below names its reason (thread-merge-way.ts MERGE_REFUSALS; its guard enumerates them here).
  const refuse = (why: MergeRefusal, err: ThreadError): ThreadError => Object.assign(err, { mergeRefusal: why });
  if (fromId === intoId) throw refuse('same_thread', new ThreadError('same_thread', 400, 'A thread cannot be merged into itself.'));
  file = stampLegacyReplyAt(file);
  const fromFound = find(file, fromId);
  const intoFound = find(file, intoId);
  const from = preserveReaction(fromFound);
  // A thread Walnut closed by itself takes a join of its subject: it opens again (thread-settle.ts reopenSettled).
  let into = preserveReaction(settledByWalnut(intoFound) ? reopenSettled(intoFound, at) : intoFound);
  // A closed subject asked again is a new thread that follows it, never a reopened one.
  if (!isOpen(into)) throw refuse('into_closed', new ThreadError('thread_closed', 409, `Thread ${intoId} is closed; a new ask about it stays its own thread (it follows ${intoId}).`));
  // A thread the user closed stays closed: merging it would open it again unasked.
  if (!isOpen(from)) throw refuse('from_closed', new ThreadError('thread_closed', 409, `Thread ${fromId} is closed; reopen it first if it belongs under ${intoId}.`));
  // threads_decision_one_card: a folded card joins only its decision card (thread-fold-mark.ts), for every caller.
  const folded = foldedMergeRefusal(from, into, (id) => threadIdNow(file, id));
  if (folded) throw refuse('folded', new ThreadError('bad_input', 409, folded));
  // threads_each_question: a thread his question opened stays its own while it waits for its answer
  // (thread-question.ts). `questionMoves` false: a split's one message that did not open its thread
  // (splitMessageInto). `userWords`: he asked to combine them, in a message of his on this node.
  // `replyTurn`: the reply that carries the merge answers his question of its turn (questionAnswered).
  const own = opts.questionMoves === false ? null : ownQuestionRefusal(from, into, by, askedToCombine(file, opts.userWords), opts.replyTurn);
  if (own) throw refuse('own_question', new ThreadError('own_question', 409, own));
  // Which card stays when each holds something to keep: the one waiting on his decision, a card the
  // node opened, or the older of two asking one decision. Two cards that both wait on him are one
  // decision only by an id they share or the caller's word (`sameDecision`), never by likeness (thread-merge-way.ts).
  // The other way is named only once it was tried with this same rule (`trial`: no second try inside it).
  const stated = !!opts.sameDecision;
  const way = wayRefusal(from, into, (f, i, sameDecision) => {
    // Never reached by the rule (stayer gives one answer both ways); were it, it names no way.
    if (opts.trial) return 'neither way goes now.';
    try { mergeThreads(file, f, i, by, at, { ...opts, trial: true, sameDecision }); return null; } catch (err) { return (err as Error).message; }
  }, { by, node: file.taskId, stated });
  if (way) throw refuse(way.refusal, new ThreadError('bad_input', 409, way.message));
  // threads_one_matter: his words never join a thread waiting on his decision (thread-one-matter.ts).
  // It carries the join it refused: with threads_join_later the write that meets it remembers it (thread-join-due.ts).
  // A card that waits on him for the same decision is no loose words of his: it goes under the one that stays.
  // So is his request holding the task's own question (thread-merge-way.ts askPlaceOn): it gives way here
  // only once the way rule found the pair one decision for certain or as stated, and it stays then.
  // The caller's word that his words there are that decision (`sameDecision`) lets them join it (2026-12-15:
  // his request card, the task's question taken off it, and the node's needs card for that question were
  // refused both ways, naming no call); the refusal names that merge whenever it goes.
  const apart = waitingOn(from).length || stated ? null : joinRefusal(from, into, by, askedToCombine(file, opts.userWords));
  if (apart) {
    // Named only when that merge goes (a trial with the caller's word: nothing written).
    const sayIt = !opts.trial && (() => { try { mergeThreads(file, fromId, intoId, by, at, { ...opts, trial: true, sameDecision: true }); return true; } catch { return false; } })();
    const words = sayIt ? `${apart} If his words there are about that decision, say so in the merge: thread_update {"id":"${fromId}","merge_into":"${intoId}","decision":"same"}.` : apart;
    throw refuse('join', carryJoin(new ThreadError('bad_input', 409, words), { from: fromId, into: intoId, by, ...(opts.replyTurn ? { turn: opts.replyTurn } : {}) }));
  }
  // The decision `from` waits on him for goes onto the card that stays: its needs and the task's own question.
  into = carriedDecision(into, from, { certain: stated || shareDecisionId(from, into), stated });
  // The words the kept card carries (thread-merge-carry.ts). A moving card the node opened means both
  // were (refused above otherwise): those always carry, as since 2026-11-23. His words are always kept (messages).
  const hisOwn = by === 'human' || !!opts.userWords;
  const carry = from.opener || (opts.carry ?? !hisOwn) ? mergeCarryOf(from, into) : null;
  const carried = carry ? carriedSummaryOf(from, into, carry) : null;
  // Words he has not read are never cut by a merge he did not make: both do not fit on one card.
  if (carried?.cutUnread && !hisOwn) {
    const n = carried.cutUnread;
    throw refuse('cut_unread', new ThreadError('bad_input', 409, `Thread ${fromId} carries ${n.from} characters and ${intoId} ${n.into}, more than one card holds whole (${THREAD_REPLY_MAX}), and he has not read all of them: merging would cut them. Keep them apart, or shorten one with thread_update first.`));
  }
  // A watch goes with the messages: the thread he watches is the one they are in now (his watch wins).
  const watched = into.watched?.by === 'human' ? into.watched : from.watched?.by === 'human' ? from.watched : into.watched ?? from.watched;
  // His words reach `into` now; under a summary carried from `from` they are where they were.
  // Each says the thread it came out of: a split of it later is an undo (ThreadMessage.mergedFrom).
  const moved = arrived(from, into, at, opts.replyTurn, carry?.top ?? 'into').map((m) => ({ ...m, mergedFrom: fromId }));
  const messages = [...into.messages, ...moved].sort((a, b) => a.at.localeCompare(b.at));
  const wasIds = [...new Set([fromId, ...(from.was ?? []), ...(into.was ?? [])])].filter((id) => id !== intoId).slice(0, THREAD_WAS_MAX);
  // The phone buzz either one gave this absence stays with the merged thread (push/thread-push.ts).
  const needsBuzzedAt = [into.needsBuzzedAt, from.needsBuzzedAt].filter((x): x is string => !!x).sort().pop();
  // A needs clock only on a card left in needs: one held as the task's ask has none (thread-merge-way.ts heldAsTaskAsk).
  const needsAt = [into.needsAt, into.state === 'needs' ? from.needsAt : undefined].filter((x): x is string => !!x).sort().pop();
  const handQuoted = mergedHandQuoted(into, from);
  // A keep either thread had goes with the kept one, the older when both (review 2026-12-04): a kept
  // thread merged into one that is not would follow again.
  const quoteKept = [into.quoteKept, from.quoteKept].filter((k): k is QuoteKept => !!k).sort((a, b) => a.at.localeCompare(b.at))[0];
  const turn = mergedState(from, into, opts.replyTurn);
  // The turns that wrote `from` wrote this thread from now on: their replies list it (turn-wrote.ts).
  const turnWrites = mergedTurnWrites(into.turnWrites, from.turnWrites);
  const next: OrgThread = {
    ...into, messages, updatedAt: at, by,
    // Its id, and the ids merged into it before, name the target from now on (threadIdNow).
    was: wasIds,
    wasBy: Object.fromEntries(Object.entries({ ...from.wasBy, ...into.wasBy, [fromId]: { by, at } }).filter(([id]) => wasIds.includes(id))),
    ...(watched ? { watched } : {}),
    ...(needsBuzzedAt ? { needsBuzzedAt } : {}),
    ...(needsAt ? { needsAt } : {}),
    ...(handQuoted.length ? { handQuoted } : {}),
    ...(quoteKept ? { quoteKept } : {}),
    ...(from.tasks?.length || into.tasks?.length ? { tasks: taskList([...(into.tasks ?? []), ...(from.tasks ?? [])]) } : {}),
    ...(turnWrites ? { turnWrites } : {}),
    // His words joined it: the node's turn again, unless the merging reply answers them. A node's own post alone (no message of his) changes no turn.
    ...turn,
  };
  if (carry && carried) applyCarry(next, from, into, carry, carried);
  // The kept card's combined replies (thread-compact.ts) stand only while their parts do: one that
  // names the summary this merge just rewrote goes, so its words are never read for the new summary.
  // The moving card's own record never comes along (mergedRecord keeps none).
  if (carry && carried && next.compact?.parts.some((p) => p.id === 'description')) delete next.compact;
  // A result he has not read on top is in his sight, unless the card waits on his decision or his words wait for the node.
  if (carry?.raises && carried && next.state !== 'needs' && turn.state !== 'working') next.state = 'answered';
  // It stays as a closed record pointing at the thread it went into (thread-merged-record.ts).
  // Its branches hang under the thread it went into (thread-layers.ts).
  const threads = branchesAfterMerge(threadsAfterMerge(file.threads, from, next, by, at, opts.record !== false), fromId, intoId);
  return { file: { ...file, threads }, thread: threads.find((t) => t.id === intoId) ?? next };
}

/**
 * The messages of `from` as they reach `into`: one with no answer of its own, older than a reply
 * `into` already holds, reached it now (`arrivedAt`), so that reply, written before it came, is not
 * read as its reply (thread-reply-standing.ts) and the next full answer is owed to it
 * (thread-answer-earlier.ts owedPlain). A reply of `into` is its summary or an answer under one of
 * its messages, holding words included: a superset of the last full reply the fill reads
 * (lastFullAt), and every reply replyStanding reads (review r1, M2: q1 answered in full under `into`
 * at 10:10 left a message of 10:05 moved in at 10:20 read as answered, and owed nothing). When the
 * moving card's summary goes on top (`top` other than 'into'), `into`'s summary is only its earlier
 * note: only its answers count, and a message that summary of `from` already answered is left as it
 * is. One that carries its own answer, or came in the turn of the reply that writes this merge
 * (`turn`: that reply answers it, mergedState), is left as it is.
 */
function arrived(from: OrgThread, into: OrgThread, at: string, turn: ReplyTurn | undefined, top: MergeCarry['top']): ThreadMessage[] {
  let s = top === 'into' && into.reply?.trim() ? into.replyAt ?? '' : '';
  for (const m of into.messages) if (m.answer?.at && m.answer.at > s) s = m.answer.at;
  if (!s) return from.messages;
  // The moving card's own words on top (thread-merge-carry.ts applyCarry): their time.
  const over = top === 'into' ? '' : top === 'opener' ? from.opener?.at ?? '' : from.replyAt ?? from.updatedAt;
  return from.messages.map((m) => (m.answer || m.at >= s || (m.arrivedAt ?? '') >= at || inReplyTurn(m, turn) || (over && reachedAt(m) <= over) ? m : { ...m, arrivedAt: at }));
}

/**
 * The kept card takes the summary the carry composed (thread-merge-carry.ts): written by the writer
 * of the words on top, at their time; on the kept card's own words its time, its line mark and its
 * latest line stay, so a result he has not read stays unread. Mutates `next` (the kept card).
 */
function applyCarry(next: OrgThread, from: OrgThread, into: OrgThread, plan: MergeCarry, s: CarriedSummary): void {
  const top = plan.top === 'into' ? into : from;
  const o = plan.top === 'opener' ? from.opener! : undefined;
  // Its writer as recorded with it (none recorded stays unknown, never guessed).
  const by = o ? o.by ?? null : top.reply_by ?? null;
  const sid = o ? o.sid : top.reply_sid;
  const host = o ? o.host : top.reply_host;
  setReply(next, s.reply, by, sid ? { sid, ...(host ? { host } : {}) } : undefined);
  if (s.whole !== undefined) {
    next.replyIs = 'reply';
    next.replyWhole = s.whole;
    if (s.earlier) next.replyEarlier = s.earlier;
    next.replyKey = replyKeyOf(s.reply);
  }
  // Its note holds only words he had read, or progress: his reading time counts the summary's own words.
  if (s.seenNote) next.seenNote = replyKeyOf(s.reply);
  // The newest line stays: the top card's, or with the moving first post on top the moving card's when it has one, else the kept one's.
  const line = o && !from.latest ? into : top;
  if (line.latest) { next.latest = line.latest; if (line.latest_at) next.latest_at = line.latest_at; if (line.latestCut !== undefined) next.latestCut = line.latestCut; else delete next.latestCut; }
  // The card is no longer the write a line's mark names (thread-words-over.ts): its result is the summary now.
  if (plan.top !== 'into' || heldResult(into) !== undefined) delete next.wordsOver;
  if (plan.top === 'into') return;
  next.replyAt = o ? o.at : from.replyAt ?? from.updatedAt;
  if (!o && from.lineReplyAt) next.lineReplyAt = from.lineReplyAt; else delete next.lineReplyAt;
}

export interface MoveEnd { task: string; title: string }

/**
 * The thread leaves this node for `to` (thread-follow.ts): it is closed here (movedAway), pointing at
 * the node it went to, and the node is counted as told (the move tells it itself). Returns the thread
 * as it was the moment it left, the copy the other node gets. Refuses a closed thread.
 */
/** Only an open thread moves (moveThreadOut, relocateThreadOut). */
export function checkMovable(t: OrgThread): void {
  if (!t.closed) return;
  throw new ThreadError('thread_closed', 409, t.movedTo
    ? `Thread ${t.id} already moved to ${t.movedTo.title} (${t.movedTo.task}).`
    : `Thread ${t.id} is closed: only an open thread moves with its work.`);
}

export function moveThreadOut(file: ThreadsFile, id: string, to: MoveEnd, by: ThreadWriter, at: string, why?: string, kind: ThreadMoveKind = 'work', pointerOnly = false): { file: ThreadsFile; thread: OrgThread } {
  file = stampLegacyReplyAt(file);
  const cur = preserveReaction(find(file, id));
  checkMovable(cur);
  // His press records stay behind with nothing: a thread moved away is no card his Undo reaches (thread-ack-undo.ts).
  // Its record of combined replies goes with the thread (`cur`, the copy the other node gets), never stays on what is left.
  const { watched: _w, snoozed: _s, recheck: _r, endedTold: _e, unseenTold: _n, ackUndo: _u, compact: _k, ...rest } = cur;
  const movedTo: ThreadMove = { task: to.task, title: to.title, at, by, kind, ...(why ? { why: clip(why, THREAD_ASK_MAX) } : {}) };
  const closed: ThreadClosed = { how: 'dropped', at, by, told: true };
  // threads_pop_up: what stays is a pointer, never a copy: no message, no summary (relocateThreadOut).
  const gone: OrgThread = pointerOnly
    ? { id: cur.id, title: cur.title, state: cur.state, messages: [], createdAt: cur.createdAt, updatedAt: at, by, closed, movedTo, ...(cur.letter ? { letter: cur.letter } : {}), ...(cur.choice ? { choice: cur.choice } : {}), ...(cur.branchOf ? { branchOf: cur.branchOf } : {}) }
    : { ...rest, messages: rest.messages.map(leftBehind), updatedAt: at, by, closed, movedTo };
  return { file: replace(file, gone, at), thread: cur };
}

/**
 * A message of the copy a move leaves behind: a reply still on its way goes with the thread (the
 * copy that moved carries it to the node that owns it now, thread-reply-follow.ts), never from here too.
 */
function leftBehind(m: ThreadMessage): ThreadMessage {
  if (!deliveryOpen(m)) return m;
  const { delivery: _d, ...rest } = m;
  return rest;
}

/**
 * threads_pop_up: the thread leaves this node whole and keeps no copy here, only a pointer to
 * where it lives now (a closed `movedTo` with no message), so an old link and an older client's
 * Follow up still find it (threads-store.ts threadHolder). moveThreadIn put it on the other node first.
 */
export function relocateThreadOut(file: ThreadsFile, id: string, to: MoveEnd, by: ThreadWriter, at: string, why?: string, kind: ThreadMoveKind = 'work'): { file: ThreadsFile; thread: OrgThread } {
  return moveThreadOut(file, id, to, by, at, why, kind, true);
}

/**
 * The thread arrives from `from` with everything on it (his messages, the answers, its state, watch and
 * links), saying where it came from. A copy already here (a move retried after a crash, or run
 * again) keeps everything written here, a close he made of it included, and gains what the source
 * has that it lacks (mergeMovedCopy), so a move is safe to run again; only the tombstone of an
 * earlier move away is replaced (the thread came back). `prior` is what was here before, for an undo.
 */
export function moveThreadIn(file: ThreadsFile, thread: OrgThread, from: MoveEnd, by: ThreadWriter, at: string, why?: string, kind: ThreadMoveKind = 'work', owners?: string): { file: ThreadsFile; thread: OrgThread; prior?: OrgThread } {
  // Its parent goes with it (branchOf): this node's list shows it under that parent's name too (thread-layers.ts, rule 3).
  // A mark of a quoted hand-off (handQuoted) is the old holder's to settle: it never moves; nor its
  // settle's keep (quoteKept): the move is something new that handed it on.
  // What the old holder was told of its work's end (endedTold) is the old holder's: the new one hears the next end.
  const { closed: _c, movedTo: _t, recheck: _r, endedTold: _e, unseenTold: _n, handQuoted: _q, quoteKept: _k, ackUndo: _u, ...rest } = thread;
  const movedFrom: ThreadMove = {
    task: from.task, title: from.title, at, by, kind,
    ...(why ? { why: clip(why, THREAD_ASK_MAX) } : {}), ...(kind === 'hand' && owners !== undefined ? { owners } : {}),
  };
  const prior = file.threads.find((t) => t.id === thread.id);
  let next: OrgThread;
  if (prior && !movedAway(prior)) {
    // A copy already here (a move retried after a crash): it keeps everything written here, his
    // close of it included, and gains what the source has that it lacks.
    const merged = mergeMovedCopy(prior, rest);
    next = { ...merged, movedFrom, ...(prior.closed ? { state: prior.state } : {}) };
  } else next = { ...rest, updatedAt: at, movedFrom };
  const others = file.threads.filter((t) => t.id !== thread.id);
  return { file: { ...file, threads: prune([...others, next], at) }, thread: next, ...(prior ? { prior } : {}) };
}

/** The copy here, plus the source's messages and tasks it lacks (an answer the copy lacks too). */
function mergeMovedCopy(copy: OrgThread, src: Pick<OrgThread, 'messages' | 'tasks' | 'updatedAt' | 'reactedAt'>): OrgThread {
  const mine = new Map(copy.messages.map((m) => [m.id, m] as const));
  const messages = [...copy.messages.map((m) => {
    const theirs = src.messages.find((x) => x.id === m.id);
    const readAt = [m.readAt, theirs?.readAt].filter((x): x is string => !!x).sort().pop();
    // The answer either copy holds, unless a mark either holds refuses it (thread-answer-off.ts).
    return { ...carryAnswer(m, theirs), ...(readAt ? { readAt } : {}) };
  }), ...src.messages.filter((m) => !mine.has(m.id))].sort((a, b) => a.at.localeCompare(b.at));
  const reactedAt = [copy.reactedAt, src.reactedAt].filter((x): x is string => !!x).sort().pop();
  const added = messages.length > copy.messages.length;
  const tasks = [...new Set([...(copy.tasks ?? []), ...(src.tasks ?? [])])];
  return {
    ...copy, messages, ...(tasks.length ? { tasks } : {}), ...(reactedAt ? { reactedAt } : {}),
    updatedAt: src.updatedAt > copy.updatedAt ? src.updatedAt : copy.updatedAt,
    // He spoke again in the source: an open thread waiting on him or answered is the node's turn again.
    ...(added && (copy.state === 'answered' || copy.state === 'needs' || copy.state === 'pending') ? { state: 'working' as ThreadState } : {}),
  };
}

/**
 * What he wrote into the source while the copy was on its way (thread-follow.ts): his messages the
 * copy here lacks join it in time order. Everything written here meanwhile (his follow-up, the new
 * node's summary, a close) stays. A copy no longer here (he closed it here, it moved on) is left alone.
 */
export function addMovedMessages(file: ThreadsFile, left: OrgThread, at: string): ThreadsFile {
  const cur = file.threads.find((t) => t.id === left.id);
  if (!cur) return file;
  const merged = mergeMovedCopy(cur, { messages: left.messages, tasks: cur.tasks, updatedAt: cur.updatedAt, reactedAt: left.reactedAt });
  if (JSON.stringify(merged) === JSON.stringify(cur)) return file;
  const next: OrgThread = { ...merged, updatedAt: at > cur.updatedAt ? at : cur.updatedAt };
  // A copy he closed here stays closed with his words kept.
  if (cur.closed) next.state = cur.state;
  return { ...file, threads: file.threads.map((t) => (t.id === left.id ? next : t)) };
}

export interface SplitOptions {
  /**
   * Keep the source open even when nothing is left open on it (every message answered and he
   * reacted): by default such a source closes as acked (ackReaction), which a node splitting
   * out a thread's last message did not expect (2026-11-21).
   */
  keepOpen?: boolean;
  /** splitMessageInto: the reply moving it, whose turn's words of his it answers (mergedState). */
  replyTurn?: ReplyTurn;
  /**
   * More messages of the same thread that go with it, in one write (a request branched out with its
   * other messages and its follow-ups: thread-branch-out.ts). The first message names the new thread.
   */
  along?: readonly string[];
}

/** The message with its join mark off, and the rule that placed it (`home`) with it: every door that takes the mark off (a split, the line kept apart, the status answer). Pure. */
export function withoutJoin<M extends Pick<ThreadMessage, 'joined' | 'home'>>(m: M): Omit<M, 'joined' | 'home'> {
  const { joined: _j, home: _h, ...rest } = m;
  return rest;
}

/**
 * Take one message out of a thread into a thread of its own (a wrong merge undone).
 * `closedFrom`: the source closed with this split (nothing was left open on it).
 */
export function splitThreadMessage(file: ThreadsFile, threadId: string, messageId: string, by: ThreadWriter, at: string, newId?: string, lang: LetterLang = 'en', opts: SplitOptions = {}): { file: ThreadsFile; thread: OrgThread; from: OrgThread; closedFrom: boolean; undo?: boolean } {
  file = stampLegacyReplyAt(file);
  const found = find(file, threadId);
  const cur = preserveReaction(found);
  const msg = cur.messages.find((m) => m.id === messageId);
  if (!msg) throw new ThreadError('no_message', 404, `No message ${messageId} in thread ${threadId}.`);
  const going = new Set([messageId, ...(opts.along ?? []).filter((id) => cur.messages.some((m) => m.id === id))]);
  if (cur.messages.length <= going.size && !cur.opener) throw new ThreadError('last_message', 409, 'A thread keeps at least one message; this one is already its own thread.');
  const from: OrgThread = { ...cur, messages: cur.messages.filter((m) => !going.has(m.id)), updatedAt: at, by };
  // The mark stays on what is left: on the message before the ones taken out, or gone with them.
  if (from.known?.through && going.has(from.known.through)) {
    const i = cur.messages.findIndex((m) => m.id === from.known!.through);
    const prev = cur.messages.slice(0, i).reverse().find((m) => !going.has(m.id));
    if (prev) from.known = { ...from.known, through: prev.id }; else delete from.known;
  }
  // The first message names a thread Walnut titled: it follows the message that is now first.
  if (!from.titled && from.messages.length) from.title = fallbackTitle(from.messages[0].text, lang, matterHomeNow());
  // Out on its own, the question whether it belongs there is answered, and where it came from is its own thread now.
  const { mergedFrom, ...moved } = withoutJoin(msg);
  const first = hisMessageThread(moved, { id: newId, title: fallbackTitle(msg.text, lang, matterHomeNow()), createdAt: msg.at, updatedAt: at, by }, { split: at });
  const rest = cur.messages.filter((m) => m.id !== messageId && going.has(m.id)).map(withoutJoin);
  const thread: OrgThread = rest.length ? { ...first, messages: [first.messages[0]!, ...rest].sort((a, b) => a.at.localeCompare(b.at)) } : first;
  const settled = opts.keepOpen ? from : ackReaction(from, by, at);
  return {
    file: { ...file, threads: [...file.threads.map((t) => (t.id === threadId ? settled : t)), thread] },
    thread, from: settled, closedFrom: !cur.closed && !!settled.closed,
    // A message a merge brought in, taken back out alone: the merge is undone (ThreadMessage.mergedFrom).
    undo: !!mergedFrom && going.size === 1,
  };
}

/**
 * Take one message out of a thread straight into another open thread (thread_split with
 * merge_into): the split and the merge in one write, so nothing is written when either refuses
 * (the target closed, the message the source's only one). Answers the target as it is now.
 */
export function splitMessageInto(file: ThreadsFile, threadId: string, messageId: string, intoId: string, by: ThreadWriter, at: string, lang: LetterLang = 'en', opts: SplitOptions = {}): { file: ThreadsFile; thread: OrgThread; from: OrgThread; closedFrom: boolean } {
  if (intoId === threadId) throw new ThreadError('same_thread', 400, `The message is already in ${threadId}: name another open thread as merge_into.`);
  // The message moves alone: the question rule holds for it only when it opened its thread (ownQuestionOf).
  const opened = ownQuestionOf(find(file, threadId))?.id === messageId;
  const split = splitThreadMessage(file, threadId, messageId, by, at, undefined, lang, opts);
  // The thread the split made in this write leaves no record: it never stood on its own.
  const merged = mergeThreads(split.file, split.thread.id, intoId, by, at, { questionMoves: opened, record: false, ...(opts.replyTurn ? { replyTurn: opts.replyTurn } : {}) });
  return { file: merged.file, thread: merged.thread, from: split.from, closedFrom: split.closedFrom };
}

export interface OpenThreadInput {
  title: string;
  /** Walnut's own, never a route's: `title` is a stand-in no one wrote (a new decision's thread taking the old one's Walnut title), so no subject is taken with it. */
  titleStandIn?: true;
  text: string;
  from: ThreadSource;
  ref?: string;
  /** Asks of the writer's task this one replaces, and why others stay open beside it (thread-supersede.ts). */
  supersedes?: string[];
  separate_reason?: string;
  state?: ThreadState;
  tasks?: string[];
  id?: string;
  /** With state needs (the default): which of the user's kinds this is, and why (user-kind.ts). Never stored. */
  user_kind?: string;
  user_kind_why?: string;
  /** With user_kind: the user's earlier words the reason rests on, and what they were about (user-kind.ts). Never stored. */
  user_kind_words?: string;
  user_kind_about?: string;
  /** With a design or picture in it: who reviewed it and what they checked (ask-clarity.ts). Never stored. */
  design_review?: string;
  /** With state needs: why it asks what a task in the node's team already asks (same-ask.ts). Never stored. */
  same_ask_reason?: string;
  /** With state needs: the choices he picks from (thread-options.ts). */
  options?: unknown;
  /** The card's summary (as thread_update's reply); with none, a needs thread opened by an agent shows its opener as the summary. */
  reply?: string;
  /** threads_explicit_open: what he asked and why (OrgThread.description; thread-label-check.ts). */
  description?: string;
  /**
   * Walnut's own, never a route's: a thread whose conversation lives elsewhere (a topic's host
   * thread, topics/topic-post.ts) opens `pending` with this summary, out of his sight until the
   * node sets needs or answered or writes a new summary.
   */
  quiet_summary?: string;
  /**
   * Walnut's own, never a route's: the question a thread opened in needs asks, as thread_update's
   * `ask` stores it (a card line's new decision, org/reply-card-decision.ts).
   */
  ask?: string;
  /**
   * Walnut's own, never a route's: a held open replayed with state answered and nothing to read
   * opens `working` (threads-store.ts openNodeThread, offline-merge/held-replay-mark.ts).
   */
  heldWorking?: true;
}

/** A thread's options from a write, or a ThreadError naming what is wrong with them. */
function optionsOf(raw: unknown): AskOption[] {
  try { return threadOptionsOf(raw); } catch (err) {
    if (err instanceof AskOptionsError) throw new ThreadError('bad_input', 400, err.message);
    throw err;
  }
}

/** An agent's needs write whose words list choices with no options is refused (thread-options.ts), with threads_one_card on (one-card.ts). */
function checkChoicesAsOptions(by: ThreadWriter, words: readonly (string | undefined)[], options: readonly AskOption[] | undefined): void {
  if (by === 'human' || !oneCardNow()) return;
  try { checkNeedsOptions(words, options); } catch (err) {
    if (err instanceof AskOptionsError) throw new ThreadError('needs_options', 409, err.message);
    throw err;
  }
}

/** The node opens a thread itself: its first post is what reached it (thread_create). */
export function openThread(file: ThreadsFile, input: OpenThreadInput, by: ThreadWriter, at: string, source?: ThreadTextSource): { file: ThreadsFile; thread: OrgThread } {
  if (typeof input.title !== 'string' || !input.title.trim()) throw new ThreadError('bad_input', 400, 'title must be a few words.');
  if (typeof input.text !== 'string' || !input.text.trim()) throw new ThreadError('bad_input', 400, 'text (what reached you, for him) is required.');
  if (!THREAD_SOURCES.includes(input.from)) throw new ThreadError('bad_input', 400, `from must be one of ${THREAD_SOURCES.join(', ')}.`);
  if (input.state !== undefined && !THREAD_STATES.includes(input.state)) throw new ThreadError('bad_input', 400, `state must be one of ${THREAD_STATES.join(', ')}.`);
  const quiet = isStr(input.quiet_summary) && input.quiet_summary.trim() ? clip(input.quiet_summary, THREAD_REPLY_MAX) : undefined;
  // A thread the node opens is for him to act on or follow: never hidden from the start (but Walnut's quiet one).
  if (quiet && input.state !== undefined && input.state !== 'pending') throw new ThreadError('bad_input', 400, 'A quiet thread opens pending.');
  if (!quiet && input.state !== undefined && HIDDEN_STATES.has(input.state) && !(input.heldWorking && input.state === 'working')) throw new ThreadError('bad_input', 400, 'A thread you open is for him to see: open it as needs or answered.');
  const options = optionsOf(input.options);
  // The card's shape first (no summary hides all below the first line), then the question's words.
  if (!quiet && by !== 'human' && waitsOnUser(input.state ?? 'needs')) {
    const card = needsCardRefusal({ title: input.title, summary: isStr(input.reply) && input.reply.trim() ? input.reply : input.text, hasSummary: isStr(input.reply) && !!input.reply.trim(), opener: input.text, options: options.map((o) => o.label) });
    if (card) throw new ThreadError('user_kind', 409, card);
  }
  if (!quiet && waitsOnUser(input.state ?? 'needs')) {
    checkHandedToUser(by, input, [input.title, input.text].filter(isStr).join('\n'), [input.reply, input.text].filter(isStr).join('\n'),
      threadCardShown({ title: input.title, ask: isStr(input.ask) ? input.ask : undefined, summary: isStr(input.reply) ? input.reply : undefined, opener: input.text, options }));
  }
  if (options.length && !waitsOnUser(input.state ?? 'needs')) throw new ThreadError('bad_input', 400, 'options go with state needs: he picks one while it waits on him.');
  if (waitsOnUser(input.state ?? 'needs')) checkChoicesAsOptions(by, [input.text], options);
  const tasks = taskList(input.tasks ?? []);
  // The first post's writer: its verified session (never one the input names), none for the user.
  const s = by === 'human' ? undefined : verifiedSource(source);
  const thread: OrgThread = {
    id: input.id && THREAD_ID_RE.test(input.id) ? input.id : newThreadId(),
    title: clip(credentialFreeTitle(input.title, input.text), THREAD_TITLE_MAX), titled: true, state: quiet ? 'pending' : input.state ?? 'needs', messages: [],
    opener: {
      text: clip(input.text, THREAD_ANSWER_MAX), at, from: input.from, by,
      ...(input.ref?.trim() ? { ref: clip(input.ref, THREAD_TITLE_MAX) } : {}),
      ...(s ? { sid: s.sid, ...(s.host ? { host: s.host } : {}) } : {}),
    },
    createdAt: at, updatedAt: at, by, ...(tasks.length ? { tasks } : {}), ...(options.length ? { options } : {}),
    ...(!quiet && by !== 'human' && (input.state ?? 'needs') === 'needs' ? { needsAt: at } : {}),
    ...(!quiet && waitsOnUser(input.state ?? 'needs') && isStr(input.ask) && input.ask.trim() ? { ask: clip(input.ask, THREAD_ASK_MAX) } : {}),
  };
  if (quiet) { setReply(thread, quiet, by, source); thread.replyAt = at; }
  else if (isStr(input.reply) && input.reply.trim()) { setReply(thread, clip(input.reply, THREAD_REPLY_MAX), by, source); thread.replyAt = at; }
  if (isStr(input.description)) applyDescription(thread, input.description);
  // The title a session opens a thread with is its first subject (thread-latest-write.ts): kept, as one a line gave.
  // Not Walnut's quiet thread for a task's ask, titled with the question, nor a stand-in title no one wrote: a later line may name its subject.
  if (!quiet && !input.titleStandIn) noteTitleTaken(thread, by, at);
  return { file: { ...file, threads: prune([...file.threads, thread], at) }, thread };
}

/** Walnut woke the node about these threads' overdue stretches (thread-recheck.ts). Moves no clock. */
export function markRechecked(file: ThreadsFile, marks: ReadonlyMap<string, ThreadRecheck>): ThreadsFile {
  if (!marks.size) return file;
  return { ...file, threads: file.threads.map((t) => { const r = marks.get(t.id); return r ? { ...t, recheck: r } : t; }) };
}

/**
 * Walnut told the node that the work these threads are with ended (thread-work-ended.ts). Moves no
 * clock: `updatedAt` stays, so the same end is still "after the last write" and only this mark
 * keeps it from being told twice, and a later end is read against the node's own last write.
 */
export function markEndedTold(file: ThreadsFile, marks: ReadonlyMap<string, ThreadEndedTold>): ThreadsFile {
  if (!marks.size) return file;
  return { ...file, threads: file.threads.map((t) => { const m = marks.get(t.id); return m ? { ...t, endedTold: m } : t; }) };
}

/**
 * Walnut asked the node how these threads' unread replies are shown (thread-unseen-ask.ts). Moves no
 * clock, as markEndedTold. A mark for the batch already marked keeps the first ask's time, so the
 * node's answer time runs from it and a send that keeps failing never holds the batch for good.
 */
export function markUnseenTold(file: ThreadsFile, marks: ReadonlyMap<string, ThreadUnseenTold>): ThreadsFile {
  if (!marks.size) return file;
  return { ...file, threads: file.threads.map((t) => {
    const m = marks.get(t.id);
    if (!m) return t;
    const prev = t.unseenTold;
    return { ...t, unseenTold: prev && prev.batch === m.batch ? { ...m, at: prev.at } : m };
  }) };
}

/** The node was told these closes (the threads hint). */
export function markClosesTold(file: ThreadsFile, ids: readonly string[]): ThreadsFile {
  if (!ids.length) return file;
  const set = new Set(ids);
  return { ...file, threads: file.threads.map((t) => (t.closed && set.has(t.id) ? { ...t, closed: { ...t.closed, told: true } } : t)) };
}

/**
 * The threads a write moved into needs (a node handed it to the user): needs now, by a node, and
 * before it was not needs, was closed, or did not exist. His own write never counts (2026-11-04,
 * Walnut VP: a thread that waits on him buzzes his phone, once per entry; push/thread-push.ts).
 */
export function enteredNeeds(before: ThreadsFile, after: ThreadsFile): OrgThread[] {
  const was = new Map(before.threads.map((t) => [t.id, t]));
  return after.threads.filter((t) => {
    if (t.closed || t.state !== 'needs' || !t.by || t.by === 'human') return false;
    const prev = was.get(t.id);
    // A thread that moved in with its work is no new entry: its buzz, if any, came with it.
    if (t.movedFrom && (!prev || !!prev.movedTo) && t.updatedAt === t.movedFrom.at) return false;
    return !prev || !!prev.closed || prev.state !== 'needs';
  });
}
