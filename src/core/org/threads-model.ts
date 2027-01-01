/**
 * The Threads of an Org node (Main, a VP, a lead): the user's own requests to it, one thread per
 * subject. Each request can be acknowledged or followed up on its own, apart from the brief, which
 * is about tasks. Several requests about one subject share its thread.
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
 * chat (thread-answers.ts), so a thread reads as its conversation, like a thread in Slack. What he
 * already knows folds to one line of context (thread-view.ts). An answer counts as known only once
 * he reacted after it, since no reply is no acknowledgement: a node may mark exchanges known
 * (`known`) only then (`reactedSince`).
 *
 * His view shows a thread only when it has something for him (thread-view.ts shownToHim): needs or
 * answered. His message in a thread makes it working, so it leaves his view at once (the next move is
 * the node's), and it stays out with the node's chat answer on it until the node gives it a state;
 * `pending` stays hidden like a closed one (a handoff the node judged no news: work that is only
 * assigned needs nothing from him). A new summary written without
 * a state is news: answered. A summary replaces the node's earlier answers on the card (`replyAt`,
 * thread-view.ts supersededBySummary). A thread left new or working, or in needs with nothing new,
 * too long wakes the node once (`recheck`, thread-recheck.ts), then shows to him saying so.
 *
 * A node may also open a thread itself for something that reached it the user must act on or asked
 * to follow, such as a new message from a connected source: its first post is the node's (`opener`),
 * his reply is filed under it like any follow-up.
 *
 * He may put a low priority thread aside until a time (`snoozed`): it leaves his view for a Snoozed
 * section and comes back on its date, or earlier on real news (thread-view.ts snoozedNow).
 * His message in it, a move to needs or to answered takes the snooze off here; the node is not woken.
 *
 * He may watch a thread (`watched`), the same idea as a watched task: it is listed in his Watching
 * group (thread-view.ts watchingOf) as long as it is open, and stays in its own group (working or
 * any other) too; nothing else about it moves. The node may watch and unwatch too, but never ends a watch of
 * his: it cannot unwatch or close a thread he watches. A watch moves no clock (`updatedAt`); `watched.at` is its place in Watching, which he drags.
 *
 * A thread waiting on him to pick among choices carries them (`options`, thread-options.ts): his
 * card offers them as buttons, the recommended one first; they go when it leaves needs.
 *
 * Pure: every function takes the file and returns the next one, or throws ThreadError. The
 * store (threads-store.ts) runs them under the file lock.
 */
import type { ThreadVia } from './thread-row-words.js';
import { validReactions } from '../../lib/card-react.js';
import { LEFT_OPEN_ARG } from './thread-agent-files-switch.js';
import { mergedTurnWrites, normalizeTurnWrites } from './turn-write-mark.js';
import { kindNamed, userKindVerdict, type UserKindInput } from './user-kind.js';
import { askWords } from './ask-words.js';
import { SUMMARY_FIELDS } from './thread-kept-fields.js';
import { asksThere, endedReportAsk, givenByRefusal, picksChoice, returnRefusal, returnedReply, sameOptions, wroteSinceNeeds } from './thread-return.js';
import { answerBeforeAskNow } from './answer-before-ask-switch.js';
import { besideAsWritten, judged } from './asked-answer.js';
import { forNowMark, joinRefusal, oneMatterWords, waitsOnHisDecision } from './thread-one-matter.js';
import type { AskOption } from '../user-status.js';
import { AskOptionsError, threadOptionsOf } from './thread-options.js';
import { tookOf, validOnQuestion, validTook } from './thread-take-back.js';
import { askInBox, repickBy, validRepick, type RepickThread } from './thread-repick.js';
import { offersNoSuchPick, chosenInBox, pressedQuestion, repickedBy } from './pressed-question.js';
import { homeOf } from './thread-home.js';
import { asStored, changedFields } from './thread-kept-fields.js';
import { mergeMarks, validTaken, type BranchBefore, type TakenFrom } from './thread-undoable.js';
import { storedOptions } from '../ask-options.js';
import type { LetterLang } from '../human-inbox/walnut-letters/languages.js';
import { maskedView } from '../credential-originals.js';
import { CREDENTIAL_TITLE_WORDS, PICTURE_TITLE_WORDS } from '../human-inbox/walnut-letters/receipt-words.js';
import { CREDENTIAL_MASK, nothingLeft, withoutCredentials, writtenTitleWithoutCredentials } from '../credential-text.js';
import { joinedCardAt } from './choice-card-at.js';
import { ACK_PLACES, cardView, hisOpener, summaryAt, summaryReachedAt, summaryUnread, hasThreadNews, hasUnseenAnswer, newsSince, shownOnlyAnswered, readsWhatCameBefore, seenFrom, sharedAnswers, shownToHim, threadReactionAt, type AckPlaced } from './thread-view.js';
import { eachMessageRead, stoodThen } from './reads-nothing.js';
import { decisionBoxSeen } from './choice-reads.js';
import { decisionReadOn, decisionReads, repeatsSeen } from './choice-reads-seen.js';
import { heldAskSeen } from './held-marks.js';
import { choiceReadsNow } from './choice-reads-switch.js';
import { questionOn, taskAskWaits, waitingDecisions } from './thread-decision-waits.js';
import { boxFollowUpOn, namesBoxOf, takesBoxInput, withLiveRe } from './thread-box-follow-up.js';
import { holdsDecisionId, marksAskId } from './ask-id-words.js';
import { BRANCH_OUT, drewTime, type PressRef } from './box-ref.js';
import { isLateFor, withLateMessage } from './thread-late.js';
import { readsAsPlainReaction, readsAsThanks } from './plain-reaction.js';
import { ackAnswersOn, ackAsMarks, ackOwedState, ackSeenOf, ownBoxPress, owesHim, type AckSeen } from './thread-answer-ack.js';
import { hisLastAt, reachedAt } from './thread-reply-standing.js';
import { sameDecisionWords } from '../ask-decision.js';
import crypto from 'node:crypto';
import { liveHeld } from './held-marks.js';
import { normalizeThreadLetter } from './letter-thread-model.js';
import { normalizeThreadChoice } from './choice-thread-model.js';
import { normalizeWordsOver, wordsOverMark } from './thread-words-over.js';
import { carriedSummaryOf, leftReplyStands, mergeCarryOf, type CarriedSummary, type MergeCarry } from './thread-merge-carry.js';
import { ackHoldsResult, lineMay, NO_LINE_REPLY } from './thread-known.js';
import { reactionHomeClear } from './thread-agent-files.js';
import { inReplyTurn, isPlainReaction, mergedState, wordsKey, type ReplyTurn } from './thread-question.js';
import { mergedAway, mergeKeptOf, normalizeMergedRecord, threadsAfterMerge, validMerged } from './thread-merged-record.js';
import { carryAnswer, normalizedAnswerOff } from './thread-answer-off.js';
import { sharedAnswerStays, takeAnswerOff } from './answer-comes-off.js';
import { fileAnswer, THREAD_ANSWER_MAX, verifiedSource, withSource, type ThreadAnswer, type ThreadTextSource } from './thread-answer-write.js';
import { isTold, normalizeRequestFields, numberedHolds, stillHis, validTno, type RequestThread } from './thread-requests.js';
import { artifactsJoined, asideNow } from './thread-message-fields.js';
import { leftBefore, unnamedAnswer } from './unnamed-answer.js';
import { HANDED_TO_MAX } from './thread-handed-on.js';
import { actMarked, deliveryOpen, heldForHisAct, heldOpen, hisOwnMessage, mayFillHeld, personsReply, resultOfHandOff, rowsOf, waitsForAnswer } from './thread-answer-facts.js';
import { askMarkId } from './ask-thread-mark.js';
import { spokeOf } from './same-question.js';
import { fullAnswer } from './thread-answer-earlier.js';
import { itsRequestOnly, owedBefore } from './reply-part.js';
import { hadOn, lastReactionAt, reactedSince } from './thread-reacted.js';
export { fileAnswer, letterAnswerMissing, setAnswers, THREAD_ANSWER_MAX, verifiedSource, type ThreadAnswer, type ThreadTextSource } from './thread-answer-write.js';
// A reply he wrote himself, and one still on its way: one rule each, kept with the answer facts (thread-answer-facts.ts personsReply, deliveryOpen).
export { deliveryOpen, personsReply } from './thread-answer-facts.js';
import { asksDecision, keptDecisions, leftOutFrom } from './undecided.js';
import { choicesOf } from './thread-ask-choices.js';
import { withoutAsk } from './thread-text-stands.js';
import { endsOnQuestion, reopenSettled, settledByWalnut } from './thread-settle.js';
import { endedInHisWords } from './his-ended-words.js';
import { closedByHim, closedUpdate, closeGivesWay, reopened, reopenedState } from './thread-closed-by.js';
import { withoutOpeningTagsIn } from './thread-open-tags.js';
import { withMergeSaid } from './merge-message.js';
import { branchesAfterMerge, normalizeBranchOf, normalizeBranchRefused } from './thread-layers.js';
import { parentIds } from './thread-layers-view.js';
import { isEngineErrorText } from '../sessions/engine-error-row.js';
import { applyDescription, applyLatest, closedLabelOnly, onlyLatestMoved, onlyWordsMoved, replyHead, writeClosedLabel } from './thread-latest-write.js';
import { REPLY_ID_RE } from './thread-message-fields.js';
import { asideStale, carriedNote, descriptionOf, replyKeyOf, withoutCarriedNote } from './thread-reply-view.js';
import { THREAD_REPLY_MAX, clipTo as clip } from './thread-answer-max.js';
import { closeWhyOf, finishedCloseRefusal } from './thread-node-close.js';
import { mayVoid, outdatedEnds, pickRefusal } from './thread-owed.js';

export { isPlainReaction };

import { TELLS, HIDDEN_STATES, THREAD_STATES, THREAD_TITLE_MAX, type ThreadState } from './threads-model-facts.js';
export { HIDDEN_STATES, THREAD_STATES, THREAD_TITLE_MAX, type ThreadState };
/** Where a thread message came from (defined with the row match, thread-row-words.ts, which the web shares). */
export type { ThreadVia };
import { holdsForHim, type Status5Thread } from './thread-status5.js';
import { validAckUndo } from './thread-ack-undo.js';
import { carriedDecision, mergeCall, shareDecisionId, waitingOn, wayRefusal, type MergeRefusal } from './thread-merge-way.js';
import { withPlaceOf } from './report-said.js';
import { normalizeCompact } from './thread-compact.js';
import { OUTDATED_WITH_CLOSE, outdatedHolds, outdatedWhyOf, validOutdated } from './organize/outdated.js';
import { handledBy, type HisAct } from './request-replied.js';
import { boxAnswersDecision, namesReplyOn, repliedSeen, replyBoxSeen, replyDrawn, replyNamed, requestSeen } from './thread-requests-ack.js';
import {
  THREAD_CLOSE_HOWS, THREAD_SOURCES, type OrgThread, type ThreadClosed, type ThreadOpener, type ThreadSource,
  type ThreadWatched, type QuoteKept, type ThreadRecheck,
  type ThreadMove, type ThreadMoveKind, type ThreadSnoozed, type ThreadsFile,
} from './thread-types.js';
export {
  THREAD_CLOSE_HOWS, THREAD_SOURCES, type OrgThread, type ThreadApart, type ThreadApartOut, type ThreadClosed,
  type ThreadCloseHow, type ThreadSettled, type ThreadKnown, type ThreadOpener, type ThreadSource,
  type ThreadSnoozed, type ThreadWatched, type QuoteKept, type ThreadRecheck,
  type ThreadMove, type ThreadMoveKind, type ThreadAskOwner, type ThreadReportAsk,
  type ThreadAskMark, type ThreadsFile,
} from './thread-types.js';
import type { ThreadWriter, ThreadMessage, ThreadDelivery, MatterHome } from './thread-message-types.js';
export {
  DELIVERY_STATES, type ThreadWriter, type ThreadMessage, type ThreadDelivery, type ThreadDeliveryState,
  type MatterHome,
} from './thread-message-types.js';
import type { ThreadPatch } from './thread-patch-types.js';
import { isDecisionAck } from './decision-ack.js';
import { stillAsks } from './ask-alike.js';
export type { ThreadPatch } from './thread-patch-types.js';

export const THREAD_ASK_MAX = 400;
export { THREAD_REPLY_MAX };
export const THREAD_TASKS_MAX = 12;
/** How many ids of threads merged into one it keeps (OrgThread.was). */
export const THREAD_WAS_MAX = 20;
export const THREAD_IMAGES_MAX = 12;
/** Closed threads kept at most, newest first; open threads are never dropped. */
export const CLOSED_KEPT = 200;
const MATTER_HOMES: readonly MatterHome[] = ['quote', 'recent'];

/**
 * A closed thread is kept this long, then deleted for good: long enough to undo a mistaken
 * Acknowledge, reopen it, or link a new ask back to it. Open threads are the ones that matter, so
 * closed ones are not kept as an archive.
 */
export const CLOSED_KEEP_MS = 7 * 24 * 3600_000;

export const THREAD_ID_RE = /^th-[a-f0-9]{6,32}$/;
export const THREAD_MESSAGE_ID_RE = /^tm-[a-f0-9]{6,32}$/;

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
 * holding a reply of his on its way (holdsHisWords), one with a thread under it (`holds`:
 * thread-layers.ts parentsKept), and one its node closed as finished with its
 * reason (closed.why, thread-node-close.ts, thread-complete-close.ts) holding an answer or a summary he
 * has not read (hasUnseenAnswer, hasThreadNews: a summary that covers the answer is his to read too),
 * or one an agent's close counted as handled (closed.unread): nothing he never read vanishes. Once he read it, it goes as any closed thread. Known limit: opening a
 * closed card records no read of his yet, so one he never reads is kept for good (a later change
 * records it). It still shows Done for a day, then Archived (thread-groups.ts archivedNow). Pure.
 */
export function closedKept(t: OrgThread): boolean {
  return holdsHisWords(t) || (!!t.closed?.why && t.closed.by !== 'human' && (hasUnseenAnswer(t) || hasThreadNews(t))) || !!t.closed?.unread?.length || !!t.holds;
}

/**
 * When a closed thread's week (CLOSED_KEEP_MS) runs from, or null: open, kept (closedKept) or no
 * readable close time. Its close, or when the last thread under it left, the later (`heldUntil`). The stored close time (threads-db.ts) and the database cache's expiry
 * (threads-sync.ts keepCache) both read it: 2026-12-17 05:00Z on the Mac a node holding a kept thread
 * closed over a week before expired its cache at every read, and its threads were loaded from the
 * store 854 times in ten minutes (417 MB of text). Pure.
 */
export function closedSinceMs(t: OrgThread): number | null {
  if (!t.closed || closedKept(t)) return null;
  const ms = Math.max(Date.parse(t.closed.at), t.heldUntil ? Date.parse(t.heldUntil) : -Infinity);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * His reply the owner has not read yet: on its way and not `seen` in a thread_get that showed his
 * words whole. What a reader of "he waits on the task" asks (a thread's
 * close by quiet, its card's "Sent, not read yet"); the delivery itself still asks deliveryOpen, as
 * a seen reply still goes as his message.
 */
export function replyUnread(m: Pick<ThreadMessage, 'delivery'>): boolean {
  return deliveryOpen(m) && !m.delivery?.seen;
}

/**
 * Closed here because it moved to another node (thread-follow.ts). Stored as a `dropped` close plus
 * `movedTo`, never a close kind of its own: a release that knows only acked and dropped reads it
 * closed, so going back to it never reopens a thread that lives elsewhere now.
 */
export function movedAway(t: Pick<OrgThread, 'closed' | 'movedTo'>): boolean {
  return !!t.closed && !!t.movedTo;
}

export type ThreadErrorCode = 'no_thread' | 'no_message' | 'bad_input' | 'thread_closed' | 'thread_merged' | 'thread_changed' | 'last_message' | 'same_thread' | 'not_reacted' | 'user_kind' | 'watched_by_user' | 'same_ask' | 'same_node' | 'returned_ask' | 'he_has_it' | 'no_answer' | 'already_read' | 'undo_gone' | 'first_request' | 'nothing_to_read' | 'kept_private';

export class ThreadError extends Error {
  /** A merge's refusal: its reason (thread-merge-way.ts MERGE_REFUSALS). */
  mergeRefusal?: MergeRefusal;
  /** `gives`: his messages this refusal quotes whole: who gets it has their words (lines-told.ts). */
  constructor(public code: ThreadErrorCode, public status: number, message: string, public gives?: readonly ThreadMessage[]) {
    super(message);
    this.name = 'ThreadError';
  }
}

/** Words he wrote on a card are his: a node's description over them would lose them for good. */
const HIS_DESCRIPTION = 'He wrote this thread\'s description himself, so it stays. Send the call without description.';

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
    // Read by a node, words that say work is still owed him would leave his card before he saw them.
    throw new ThreadError('he_has_it', 409, `Thread ${t.id}: the holding words named are his to read on his card; only his own Acknowledge or reply there reads them.`);
  }
  return seen;
}


export function newThreadId(): string { return `th-${crypto.randomBytes(6).toString('hex')}`; }

/**
 * A new thread holding one message of his: the ONE place such a thread is made (fileMessage, the
 * split; tests/core/org/thread-for-now.test.ts counts its callers and refuses a thread literal with
 * his message anywhere else). `filed`: Walnut filed his message here, so the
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

export function emptyThreads(taskId: string): ThreadsFile {
  return { version: 1, taskId, threads: [] };
}

/**
 * Walnut's stand-in title: the first line with words in it, cut to a readable length; a picture
 * alone is named in the letter language. A code or a password is never its words (credential-text.ts):
 * a line that is only one is skipped, one named in a line is masked, and a message of nothing else
 * is named as one.
 */
export function fallbackTitle(text: string, lang: LetterLang = 'en'): string {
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
    // So do the titles of the threads merged into this one.
    const was = Object.entries(t.wasBy ?? {}).map(([id, w]) => [id, w.title ? { ...w, title: credentialFreeTitle(w.title, undefined, lang) } : w] as const);
    const wasSame = was.every(([id, w]) => w.title === t.wasBy![id]!.title);
    if (title === t.title && held === t.titleHeld?.title && into === t.mergedInto?.title && wasSame) return t;
    changed = true;
    return {
      ...t, title,
      ...(t.titleHeld && held !== undefined ? { titleHeld: { ...t.titleHeld, title: held } } : {}),
      ...(t.mergedInto && into !== undefined ? { mergedInto: { ...t.mergedInto, title: into } } : {}),
      ...(wasSame ? {} : { wasBy: Object.fromEntries(was) }),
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
  if (!isStr(t.last) || !REPLY_ID_RE.test(t.last)) delete t.last;
  if (!t.reply) { delete t.last; return; }
  if (!isStr(by) || !by) return;
  t.reply_by = by;
  const s = by === 'human' ? undefined : verifiedSource({ sid: sid ?? '', host });
  if (s) { t.reply_sid = s.sid; if (s.host) t.reply_host = s.host; }
}

/**
 * The summary written: its writer goes with it. Called only when the words change. The one writer of
 * a thread's `reply` (tests/core/org/reply-writers-guard.test.ts).
 * `by` null: a word whose writer was never recorded stays unknown (mergeThreads), never guessed.
 * `text` is kept whole up to an answer's cap: `reply` holds its head, and `replyWhole` all of it when it
 * is longer (2026-12-24: a summary over 2,000 characters lost its end, also in the reply filed from it).
 */
export function setReply(next: OrgThread, text: string | undefined, by: ThreadWriter | null, source: ThreadTextSource | undefined): void {
  // Any other write of the summary is no longer the chat reply itself (OrgThread.replyIs).
  delete next.replyIs;
  delete next.replyWhole;
  delete next.replyEarlier;
  delete next.replyKey;
  delete next.reportSaid;
  // `latest` is the thread's TL;DR, what it is and where it stands, written at its open and kept current
  // by the node: new words never take it off, and it keeps no time older than theirs, so the card's head
  // goes on showing it (QA 2026-12-18: the reply wiped it, the card showed a title alone). When it was
  // written is kept apart (`latestSaid`): the page still tells one from before his decision by it (thread-line-over.ts).
  if (next.latest && next.latest_at) next.latestSaid = next.latest_at;
  delete next.latest_at;
  delete next.reply_by;
  delete next.reply_sid;
  delete next.reply_host;
  delete next.last;
  if (!text) { delete next.reply; return; }
  next.reply = text.length > THREAD_REPLY_MAX ? clip(text, THREAD_REPLY_MAX) : text;
  if (text.trim().length > THREAD_REPLY_MAX) { next.replyWhole = clip(text, THREAD_ANSWER_MAX); next.replyKey = replyKeyOf(next.reply); }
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
  if (next.mergedAt !== undefined && !(next.mergedFrom && isStr(next.mergedAt) && Number.isFinite(Date.parse(next.mergedAt)))) delete next.mergedAt;
  if (next.notLive !== undefined && next.notLive !== true) delete next.notLive;
  if (next.inBox !== undefined && next.inBox !== true) delete next.inBox;
  if (next.fromCard !== undefined && !(isStr(next.fromCard) && Number.isFinite(Date.parse(next.fromCard)))) delete next.fromCard;
  if (next.chose !== undefined && next.chose !== true) delete next.chose;
  if (next.picked !== undefined && next.picked !== true) delete next.picked;
  if (next.act !== undefined && next.act !== true) delete next.act;
  if (next.clipped !== undefined && next.clipped !== true) delete next.clipped;
  if (next.asksNothing !== undefined && next.asksNothing !== true && !(isStr(next.asksNothing.by) && isStr(next.asksNothing.at) && Number.isFinite(Date.parse(next.asksNothing.at)))) delete next.asksNothing;
  if (next.reactions !== undefined && !validReactions(next.reactions)) delete next.reactions;
  if (next.ownAnswer !== undefined && next.ownAnswer !== true) delete next.ownAnswer;
  if (next.passedAt !== undefined && !(isStr(next.passedAt) && Number.isFinite(Date.parse(next.passedAt)))) delete next.passedAt;
  if (next.asksAgain !== undefined && !(Array.isArray(next.asksAgain) && next.asksAgain.every(isStr))) delete next.asksAgain;
  if (next.took !== undefined) { const took = validTook(next.took); if (took) next.took = took; else delete next.took; }
  if (next.onQuestion !== undefined) { const on = validOnQuestion(next.onQuestion); if (on) next.onQuestion = on; else delete next.onQuestion; }
  if (next.repick !== undefined) { const repick = validRepick(next.repick); if (repick) next.repick = repick; else delete next.repick; }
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
  if (next.splitFrom !== undefined && !validTaken(next.splitFrom)) delete next.splitFrom;
  if (next.notesGone !== undefined && !(Array.isArray(next.notesGone?.replies) && next.notesGone.replies.every(isStr))) delete next.notesGone;
  if (next.tookIn !== undefined) { const kept = Array.isArray(next.tookIn) ? next.tookIn.flatMap((x) => validTaken(x) ?? []) : []; if (kept.length) next.tookIn = kept; else delete next.tookIn; }
  if (next.branchBefore !== undefined) { const b = next.branchBefore as BranchBefore | null; const was = normalizeBranchOf(b?.was, next.id); if (was && isStr(b?.to)) next.branchBefore = { ...b!, was }; else delete next.branchBefore; }
  if (next.forNow !== undefined && !isStr(next.forNow)) delete next.forNow;
  if (next.description !== undefined && (!isStr(next.description) || !next.description.trim())) delete next.description;
  if (next.chatOpenedBy !== undefined && (!isStr(next.chatOpenedBy) || !next.chatOpenedBy)) delete next.chatOpenedBy;
  // The chat-only mark rides on forNow: without it, it goes too.
  if (next.chatOnly !== undefined && (!isStr(next.chatOnly) || next.forNow === undefined)) delete next.chatOnly;
  if (next.apart !== undefined && !(next.apart && typeof next.apart === 'object' && isStr(next.apart.reason) && Array.isArray(next.apart.from))) delete next.apart;
  // A record's `why` that is no short string, or a `msg` that is no string, is dropped (review r27 m5: reply-thread.ts apartOutTo reads them).
  if (next.apartOut !== undefined) { const o = Array.isArray(next.apartOut) ? next.apartOut.filter((e) => e && typeof e === 'object' && isStr(e.to) && isStr(e.title) && isStr(e.sid) && isStr(e.at)).map((e) => (e.why === undefined || (isStr(e.why) && e.why.length <= 300) ? e : (({ why: _w, ...rest }) => rest)(e))).map((e) => (e.msg === undefined || isStr(e.msg) ? e : (({ msg: _m, ...rest }) => rest)(e))) : []; if (o.length) next.apartOut = o; else delete next.apartOut; }
  // Marks of before 2026-12-25: a card folded under a decision was set pending with its answer still his to read, so it reads as answered.
  const old = next as { foldedUnder?: unknown; joinAfter?: unknown };
  if (old.foldedUnder && next.state === 'pending') next.state = 'answered';
  delete old.foldedUnder;
  delete old.joinAfter;
  if (next.wordsOver !== undefined) { const w = normalizeWordsOver(next.wordsOver); if (w) next.wordsOver = w; else delete next.wordsOver; }
  if (next.branchOf !== undefined) { const b = normalizeBranchOf(next.branchOf, next.id); if (b) next.branchOf = b; else delete next.branchOf; }
  if (next.group !== undefined && next.group !== true) delete next.group;
  if (next.holds !== undefined && next.holds !== true) delete next.holds;
  if (next.heldUntil !== undefined && !(isStr(next.heldUntil) && Number.isFinite(Date.parse(next.heldUntil)))) delete next.heldUntil;
  if (next.branchRefused !== undefined) { const r = normalizeBranchRefused(next.branchRefused); if (r) next.branchRefused = r; else delete next.branchRefused; }
  // The marks of the reads that graded a card (gone since 2026-12-27), or placed or described it (gone since 2026-12-28): off the thread with its next write.
  delete (next as { layersRead?: unknown }).layersRead;
  delete (next as { describeWas?: unknown }).describeWas;
  delete (next as { fullTold?: unknown }).fullTold;
  delete (next as { askRead?: unknown }).askRead;
  // A mark of the hand-off that went by his quoted words, gone since 2026-12-28 (threads_hand_quoted).
  delete (next as { handQuoted?: unknown }).handQuoted;
  if (next.turnWrites !== undefined) { const w = normalizeTurnWrites(next.turnWrites); if (w) next.turnWrites = w; else delete next.turnWrites; }
  if (next.quoteKept !== undefined && !(next.quoteKept && typeof next.quoteKept === 'object' && isStr(next.quoteKept.owners) && isStr(next.quoteKept.at))) delete next.quoteKept;
  if (next.tasksDoneSaid !== undefined && !isStr(next.tasksDoneSaid)) delete next.tasksDoneSaid;
  normalizeReplySource(next);
  if (next.snoozed && !(typeof next.snoozed === 'object' && isStr(next.snoozed.until) && isStr(next.snoozed.at) && Number.isFinite(Date.parse(next.snoozed.until)))) delete next.snoozed;
  if (next.snoozed?.over && !(typeof next.snoozed.over === 'object' && isStr(next.snoozed.over.until) && isStr(next.snoozed.over.at))) { const { over: _over, ...s } = next.snoozed; next.snoozed = s; }
  if (next.replyAt !== undefined && !(isStr(next.replyAt) && next.reply)) delete next.replyAt;
  if (next.recheck && !(typeof next.recheck === 'object' && isStr(next.recheck.since) && isStr(next.recheck.at))) delete next.recheck;
  // Written until 2026-12-26 for a reminder that is gone (thread-recheck.ts): never read, dropped at the thread's next write.
  delete (next as { unseenTold?: unknown }).unseenTold;
  // Written until 2026-12-27, when it came into its group on each list: every list is newest change first, so nothing reads them.
  delete (next as { entered?: unknown }).entered;
  delete (next as { enteredOn?: unknown }).enteredOn;
  // The mark of a reminder that is gone (2026-12-27).
  delete (next as { wipTold?: unknown }).wipTold;
  if (next.recheck?.named !== undefined && !Array.isArray(next.recheck.named)) { const { named: _n, ...mark } = next.recheck; next.recheck = mark as never; }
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
  delete (next as { askAfterAnswer?: unknown }).askAfterAnswer; // A build of 2026-12-22 set a decision aside here; his reply ends it now (thread-return.ts).
  if (next.needsAt !== undefined && !(isStr(next.needsAt) && Number.isFinite(Date.parse(next.needsAt)))) delete next.needsAt;
  if (!validMove(next.movedTo)) delete next.movedTo;
  if (next.mergedInto !== undefined && !(next.closed && validMerged(next.mergedInto))) delete next.mergedInto;
  if (next.was !== undefined) {
    const was = Array.isArray(next.was) ? next.was.filter((id) => isStr(id) && id !== next.id).slice(0, THREAD_WAS_MAX) : [];
    if (was.length) next.was = was; else delete next.was;
  }
  if (next.wasBy !== undefined) {
    const by = typeof next.wasBy === 'object' && next.wasBy ? Object.entries(next.wasBy).filter(([id, v]) => next.was?.includes(id) && isStr(v?.by) && isStr(v?.at)) : [];
    if (by.length) next.wasBy = Object.fromEntries(by.map(([id, v]) => { const { title, ...rest } = v; return [id, isStr(title) ? { ...rest, title } : rest]; })); else delete next.wasBy;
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
  const waits = next.state === 'needs' && !next.closed;
  if (next.options !== undefined) { const o = waits ? storedOptions(next.options) : undefined; if (o) next.options = o; else delete next.options; }
  if (next.userKind !== undefined && !(waits && isStr(next.userKind))) delete next.userKind;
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
 * the node afterwards never makes an old summary read current (else a question the user has already
 * answered would stay on the card once the node sets a state). A summary with no time is news to no
 * reader, and a time is none either: where he wrote after it, it is marked read as it gets one, or the
 * next write on a node would bring its old cards back to him. Pure; the same file when none lacks it.
 */
export function stampLegacyReplyAt(file: ThreadsFile): ThreadsFile {
  let changed = false;
  const threads = file.threads.map((t) => {
    if (t.replyAt || !t.reply?.trim()) return t;
    changed = true;
    const at = legacySummaryAt(t), timed = { ...t, replyAt: at };
    return at < hisLastAt(t) && !summaryUnread(t) && summaryUnread(timed) ? { ...timed, entriesRead: { ...t.entriesRead, description: at } } : timed;
  });
  return changed ? { ...file, threads } : file;
}

/**
 * The best time Walnut can still tell for a summary written before `replyAt` existed. The node's last
 * change stands in only while it is older than his last message: one after it may have been only a
 * state or a title, and stamped it would read as the reply to him (thread-reply-standing.ts), so the
 * node's newest word before his message stands in then (he is reminded once more at worst). Every write stamps this one, so a reader
 * that names the time of such words names it too (unread-here.ts): the store refused the time the hint gave.
 */
export function legacySummaryAt(t: OrgThread): string {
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

export { sortedThreads } from './thread-order.js';

/** Drop the closed threads past their week (and past the cap), as of `at`. */
function prune(threads: OrgThread[], at: string): OrgThread[] {
  const now = Date.parse(at);
  const expired = (t: OrgThread) => { const since = closedSinceMs(t); return since !== null && now - since > CLOSED_KEEP_MS; };
  // A closed thread still holding a reply of his on its way, or a finished close he has not read, stays (closedKept);
  // so does one a thread hangs under, read off the links here: a delete is for good, so no stored mark decides it.
  const parents = parentIds(threads);
  // The record of a merge that can be taken back is no closed card of his: in its week the cap neither counts nor takes it.
  const undoes = (t: OrgThread) => !!t.mergeKept && mergedAway(t) && !expired(t);
  const closed = threads.filter((t) => !isOpen(t) && !closedKept(t) && !parents.has(t.id) && !undoes(t)).sort((a, b) => b.closed!.at.localeCompare(a.closed!.at));
  // The cap takes none that held a thread this week: his Undo of that puts it back under one that is here.
  const drop = new Set([...closed.filter(expired), ...closed.filter((t) => !t.heldUntil).slice(CLOSED_KEPT)].map((t) => t.id));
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
 *
 * With `was` (the title the merged thread had, who merged it and when, from its record), a kept id
 * that has no title takes it, so a merge made before 2026-12-24 is found by that title too.
 */
export interface MergedId { id: string; into: string; was?: { by: ThreadWriter; at: string; title: string } }
export function keepMergedIds(file: ThreadsFile, joined: readonly MergedId[]): { file: ThreadsFile; added: Array<{ id: string; into: string }> } {
  let threads = file.threads;
  const added: Array<{ id: string; into: string }> = [];
  for (const j of joined) {
    // The copy a moved thread left behind is no holder: search reads the thread where it is now.
    const holder = threads.find((t) => !movedAway(t) && Array.isArray(t.was) && t.was.includes(j.id));
    if (holder) {
      if (!j.was?.title || holder.wasBy?.[j.id]?.title) continue;
      const titled: OrgThread = { ...holder, wasBy: { ...holder.wasBy, [j.id]: { ...j.was, ...holder.wasBy?.[j.id] } } };
      threads = threads.map((x) => (x === holder ? titled : x));
      added.push({ id: j.id, into: holder.id });
      continue;
    }
    if (threads.some((t) => t.id === j.id)) continue;
    const into = threadIdNow({ threads }, j.into);
    const t = threads.find((x) => x.id === into);
    if (!t || (t.was?.length ?? 0) >= THREAD_WAS_MAX) continue;
    // Older than any merge that kept its id: after them.
    const next: OrgThread = { ...t, was: [...(t.was ?? []), j.id], ...(j.was ? { wasBy: { ...t.wasBy, [j.id]: j.was } } : {}) };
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
  /** Written by a task the named card is kept from (thread-kept-write.ts): its words are added and the card moves no further. */
  wordsOnly?: true;
  /** What his press answers, as the page drew it: the question and the option (box-ref.ts PressRef; read by pressed-question.ts alone). */
  press?: PressRef;
  /** Who wrote it when not he (an agent posting on a node's own Threads): no words of his. */
  writer?: ThreadWriter;
  images?: string[];
  via: ThreadVia;
  about?: string;
  letter?: string;
  /**
   * Put it under this thread (the Follow up button, his answer from its card). A closed thread opens
   * again with it, whoever closed it; one merged or moved away takes it where it lives now.
   */
  threadId?: string;
  /**
   * The send path's chat filing (thread-capture.ts sets `SAME_CONVERSATION_MS`): a bare reaction may go
   * to the node's newest answer. No message joins another for its timing (thread-agent-files.ts).
   */
  joinRecent?: number;
  /** Ids chosen ahead (the send path tells the node the id before the message is stored). */
  newThreadId?: string;
  messageId?: string;
  /** The send's own id: a message already filed under it is not filed again (a retry). */
  key?: string;
  /** The node session it goes to (its answer is read there). */
  sid?: string;
  /**
   * Its session ends its reply with card lines for its threads (keeps-threads.ts keepsThreads, the same
   * condition its turn end settles under): only then is a new thread of his chat words chat only
   * (thread-one-matter.ts forNowMark). The send path sets it (thread-capture.ts).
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
  /** With `re`: the one reply of the named thread he pressed Reply on, by its id, and the time his card drew. It goes before the names, the time and the box; one the thread does not hold is left out. */
  reReply?: { id: string; at?: string };
  /** How far the card before him went (ThreadMessage.drewTo); a press may say it in `press`. */
  drewTo?: string;
  /** With `reReplies` NO_REPLY: the time of the chat card he pressed Reply on (ThreadMessage.fromCard). It reads nothing. */
  fromCard?: string;
  /** Typed on a card of the named thread, whatever way it came (an older card's answer box sends it as chat): its answer, never chat beside it (asked-answer.ts). */
  onCard?: true;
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
   * How it went in: `reopened`, his reply on a closed thread, which opens again; `reaction`, a bare
   * reaction filed with the node's newest answer (a thread it did not name).
   */
  joined?: 'reopened' | 'reaction';
}

/**
 * The window the send path states for his chat message (FileMessageInput.joinRecent): once a join of
 * it to the thread of his last one (2026-11-10), today only the mark that it came from the chat's send
 * path, where a bare reaction may go to the node's newest answer. Only the agent files his chat
 * message (thread-agent-files.ts): no message joins another for its timing.
 */
export const SAME_CONVERSATION_MS = 3 * 60_000;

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
    // A card waiting on his decision takes no bare word as his reaction: it would hang there while the
    // card stays on Needs you (review 2026-12-20 B8); his word goes the older way, the agent's to file.
    if (!isOpen(t) || waitsOnHisDecision(t)) continue;
    for (const when of [t.opener?.at, t.replyAt, ...t.messages.map((m) => m.answer?.at)]) {
      const ms = when ? Date.parse(when) : NaN;
      if (Number.isFinite(ms) && ms <= now + 60_000 && now - ms <= REACTION_JOINS_MS && (!best || ms > best.ms)) best = { t, ms };
    }
  }
  return best?.t;
}

/**
 * His message reads nothing before it (`readsNothing`): it is not a plain reaction (plain-reaction.ts readsAsPlainReaction:
 * his "ok, thanks" or "looks good, thanks" still reads the answer). A follow-up is another question,
 * never his receipt for the answers before it: every follow-up's answer must be read, not only the
 * last. His answer to a decision waiting on him
 * (`into` in needs) is marked where it is filed, with what it reads there: the decision's own box (fileMessage). A Follow up typed on the
 * thread's card is marked too, for the node's other threads: on its own thread it is his receipt for
 * what the card showed (reads-nothing.ts readTo).
 */
export function readsNothingNow(text: string, into?: Pick<OrgThread, 'state'>): boolean {
  return !readsAsPlainReaction(text) && into?.state !== 'needs';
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

/** His words as a card keeps them: up to the bound of an answer, one for both sides, and `clipped` when even that cut them (his chat holds them whole). Pure. */
export const hisWordsKept = (said: string): Pick<ThreadMessage, 'text' | 'clipped'> => {
  const text = clip(said, THREAD_ANSWER_MAX);
  return { text, ...(said.trim().length > THREAD_ANSWER_MAX ? { clipped: true as const } : {}) };
};

/** File one message of the user's. Never throws on a missing thread: the message is never lost. */
export function fileMessage(file: ThreadsFile, input: FileMessageInput): FileMessageResult {
  const words = hisWordsKept(input.text), { text } = words;
  const images = (input.images ?? []).filter((p) => typeof p === 'string' && p).slice(0, THREAD_IMAGES_MAX);
  // The same send again (a retry with its id): filed once. Words alone never decide it: "yes" to
  // two questions a minute apart is two answers.
  for (const t of file.threads) {
    const seen = t.messages.find((m) => (input.key && m.key === input.key) || (input.messageId && m.id === input.messageId));
    if (seen) return { file, thread: t, message: seen, created: false, duplicate: true };
  }
  // His letter answer, filed as the letter ended with it (held-his-words.ts), read again from the row that brings it to
  // the session: the one filing, whose session is stamped then. Once stamped, the same words again are another answer.
  if (input.via === 'letter' && input.letter && input.threadId) {
    const t = file.threads.find((x) => x.id === input.threadId);
    const same = t?.messages.find((m) => m.via === 'letter' && m.letter === input.letter && !m.key && !m.sid && m.text.trim() === text.trim());
    if (t && same) return { file, thread: t, message: same, created: false, duplicate: true };
  }
  const drewTo = input.drewTo ?? input.press?.drewTo;
  const message: ThreadMessage = {
    id: input.messageId && THREAD_MESSAGE_ID_RE.test(input.messageId) ? input.messageId : newThreadMessageId(),
    at: input.at, ...words, via: input.via,
    ...(images.length ? { images } : {}),
    ...(input.about ? { about: clip(input.about, THREAD_TITLE_MAX) } : {}),
    ...(input.letter ? { letter: input.letter.slice(0, 80) } : {}),
    ...(input.key ? { key: input.key.slice(0, 80) } : {}),
    ...(input.sid ? { sid: input.sid.slice(0, 80) } : {}),
    ...(drewTo ? { drewTo } : {}),
    // Not sent yet, this is the only copy: the session is sent all of them (thread-reply.ts wordsOf).
    ...(input.delivery ? { delivery: words.clipped && deliveryOpen(input) ? { ...input.delivery, whole: input.text.trim() } : input.delivery } : {}),
    ...(input.answers ? { answers: input.answers } : {}),
    ...(eachMessageRead() ? { ownAnswer: true as const } : {}),
  };
  // The thread his words name as it is now: an id a merge put under another names that one (threadIdNow).
  const namedId = input.threadId ? threadIdNow(file, input.threadId) : undefined;
  const named = namedId ? file.threads.find((t) => t.id === namedId) : undefined;
  // His words to a letter this card holds no more (another question took its place, or it ended): about that letter alone,
  // as words typed in one box are about that box. They answer and read nothing of what the card asks now (2026-12-25: a
  // line on the old letter took a new question, which he had never answered, off Needs you). A row that names no letter is
  // about the one the card holds.
  const toOldLetter = input.via === 'letter' && !!named && !(liveHeld(named, 'letter') && (input.letter === undefined || named.letter!.id === input.letter));
  // Typed in one box of its card (threads_box_input): kept or refused below, it never reads more than
  // that box, on this release and the one before (reads-nothing.ts typedInBox; sentLive).
  // His words to its letter from a box of its card keep that box: they reply to the Request it is in (held-his-words.ts).
  const inBox = ((input.via === 'follow-up' || input.via === 'letter') && input.re !== undefined) || toOldLetter;
  if (inBox) { message.inBox = true; message.notLive = true; message.readsNothing = true; }
  if (inBox && input.fromCard) message.fromCard = input.fromCard;
  // Filed late on a thread closed since (thread-late.ts): kept in its place there, never opening it or a new one.
  const late = (t: OrgThread): boolean => !!input.filedLate && isLateFor(t, input.at, input.filedLate.nodeTurnEnd);
  // His Acknowledge of a decision (decision-ack.ts): an act on that question alone. It asks nothing of the node, reads nothing beside it, and opens no closed card.
  const acks = isDecisionAck(text) && personsReply(input);
  if (acks) { message.act = true; message.readsNothing = true; }
  if (named?.closed && !named.movedTo && !named.mergedInto && (acks || late(named))) {
    const next = withLateMessage(named, message);
    return { file: replace(file, next, next.updatedAt), thread: next, message, created: false, duplicate: false };
  }
  // A task the card is kept from adds its words there and nothing else: they answer no decision there (beside), read nothing of
  // his, and go as that task's, never as his, whatever they say (a choice's label too).
  if (input.wordsOnly && named && !named.movedTo && !named.mergedInto) {
    const by = input.writer && input.writer !== 'human' ? input.writer : input.delivery?.by;
    const words = besideAsWritten(message, by);
    const next = { ...named, messages: [...named.messages, words], ...(by ? { by } : {}) };
    return { file: replace(file, next, named.updatedAt), thread: next, message: words, created: false, duplicate: false };
  }
  // His reply on a closed card (his Follow up, his answer from it) opens that card again, whoever closed
  // it and however long ago: a thread is one request of his, so a reply on it continues that request and
  // never opens a new `follows` thread. A card merged or moved away lives on elsewhere: his words go there (the store follows
  // the id first: threads-store.ts fileThreadMessage; thread-capture.ts sends a moved one on).
  // His words with a letter answer open the letter's thread too, whether the letter settled it before they came or
  // after (held-thread-model.ts settleHeldThread only ends the letter on a working thread): the session still owes him the
  // work. A bare button pick files no words (thread-row-words.ts letterWords), so it stays settled and closed.
  const reopened = !!named && !!named.closed && !named.movedTo && !named.mergedInto;
  // Only the agent files his chat message (thread-agent-files.ts): no join for its timing or for a quote.
  // A bare reaction ("Done", "ok, thanks") is about the node's newest answer, never a subject of its own
  // (filed alone it would add a needless thread about the same subject). His act on that
  // answer joins too (actOnAnswered: an acknowledgement in any supported language, also one made of
  // several short phrases, on an answered card with no open question): a limit of two words would make
  // it a new request on a card of its own. A card waiting on his decision (needs, an
  // ask, options) or the node's turn (working) keeps the older path: his words answer it or stay his
  // request. It joins only when that answer is the one in his sight he has not
  // reacted to yet (reactionHomeClear).
  const bare = !named && !!input.joinRecent && input.via === 'chat';
  const plain = bare && isPlainReaction(text);
  const answeredNewest = bare ? latestAnswered(file, input.at) : undefined;
  const actsOnNewest = !!answeredNewest && actOnAnswered(answeredNewest, message);
  const reaction = (plain || actsOnNewest) && answeredNewest && reactionHomeClear(file, input.at, answeredNewest, REACTION_JOINS_MS) ? answeredNewest : undefined;
  const target = named ?? reaction;
  // Words that are not his (an agent's, an automation's or a test run's reply on an owner's card, which
  // the reply route files with its writer: thread-reply.ts `delivery.by`) move the card as any reply
  // does, but never answer a decision there (they stand beside it, below; a guard holds it:
  // tests/core/org/thread-choice-no-request.test.ts AGENT_WORDS), and nothing of them is his: the card is
  // written by that writer, no reaction, read or act of his is recorded (for example, an automated
  // browser's press and a lead's reply each wrote the card `by: 'human'`, as his answer). On a closed
  // card (closed, or merged into one not here) they are refused: nothing would deliver them there
  // (thread-reply.ts deliverPending drops a reply on a closed thread unless it is his), and only his
  // own reply reopens a card. The store follows a moved or merged id to the thread first.
  const notHis = !!input.delivery && !personsReply(input);
  const writer: ThreadWriter = notHis ? input.delivery!.by! : 'human';
  // Said to one question by its name, they read that question's own Request alone (request-replied.ts handledBy).
  const reacted = (t: OrgThread): OrgThread => (readsWhatCameBefore(message) && !message.onQuestion?.named ? recordReaction(t, message) : t);
  if (named && notHis && !isOpen(named)) throw new ThreadError('thread_closed', 409, `${named.id} is closed${named.mergedInto ? ` (merged into ${named.mergedInto.id})` : ''}: only the user's own reply reopens it. Reply on an open thread instead.`);
  if (notHis) message.readsNothing = true;
  if (inBox || readsNothingNow(text, target && (isOpen(target) || reopened) ? target : undefined)) message.readsNothing = true;
  // Typed in one box of the named card: about that box alone, read as its Acknowledge reads it, only
  // on a live filing. Every refusal (BOX_REFUSALS, tests/core/org/thread-box-lost-guard.test.ts) keeps the marks above.
  // A closed card his words open again keeps no box: a line under it was typed with every answer there out of his sight, so it
  // reads none. But his reply to one message is his reading of that message, wherever the card stood (2026-12-25): one that names
  // a reply keeps its box and reads that reply, nothing else there.
  const opensOnReply = reopened && inBox && !input.boxOff && namesBoxOf(named, input.re) && namesReplyOn(named, input.re!, input);
  const box = inBox && !input.boxOff && named && isOpen(named) && takesBoxInput(named) && !reopened && !late(named) && namesBoxOf(named, input.re) ? input.re : opensOnReply ? input.re : undefined;
  if (box) message.re = box;
  // Another option of a decision he picked on already: his choice now, told as the change it is (thread-repick.ts). His alone to change, never a task's.
  const repick = box && !reopened && input.reReplies?.length && personsReply(input) && (input.writer ?? 'human') === 'human' ? repickBy(named as RepickThread, box, input.reReplies, text, input.press?.pick) : undefined;
  if (repick) { message.repick = repick; message.picked = true; }
  // An option he pressed or typed whole in the field of a question kept beside the card's own is his choice of it, by the send's own word.
  const inField = box && input.reReplies?.length && (!repick || input.press) && personsReply(input) && (input.writer ?? 'human') === 'human' ? chosenInBox(named!, box, input.reReplies, text, input.press) : undefined;
  if (inField) { message.onQuestion = inField; message.picked = true; }
  // A Reply from one card of the retired request view reads those replies' old entries alone; any other box what its Acknowledge drew.
  const live = !input.notLive && !input.filedLate;
  // The one reply he pressed Reply on, or that box drew, named on his message: the requests layer reads that one (thread-requests-write.ts boxReplies), as its old entry is read here.
  const pressed = box && input.reReply ? replyNamed(named!, input.reReply) : null;
  const drawn = !box ? null : pressed || (live && !input.reReplies?.length && input.reAt !== undefined ? replyDrawn(named!, box, input.reAt) : null);
  if (drawn) message.replyTo = { thread: named!.id, id: drawn.id };
  if (pressed) message.pressedReply = true;
  const boxAsk = box ? askInBox(named as RepickThread, box, input.reReplies ?? (drawn ? [drawn.n.name] : []))?.askId : undefined;
  if (boxAsk) message.boxAsk = boxAsk;
  // On a card his words open again the id says it all: the names beside it would answer a decision that card asked.
  if (box && input.reReplies?.length && !(reopened && drawn)) message.reReplies = input.reReplies;
  const boxSeen = !box || !live ? null
    : drawn ? repliedSeen(named!, [drawn.n], sharedAnswers(file.threads))
    : input.reReplies?.length ? replyBoxSeen(named!, box, input.reReplies, sharedAnswers(file.threads)).filter((x) => !drewTo || x.at <= drewTime(drewTo))
    : input.reAt !== undefined ? { id: box, at: input.reAt } : null;
  // His words to the letter this thread holds answer the decision there, wherever he typed them (its card, the inbox).
  const answersItsLetter = answerBeforeAskNow() && input.via === 'letter' && !!named && !toOldLetter;
  // His answer to the decision waiting on him, from its card (threads_choice_reads_box): it reads the
  // decision's own box alone (not sent live, only one written before he sent); never a box message, a reopen.
  // The question of its task's report waits on a card stored in another state: his answer to it reads nothing beside it either.
  const taskAsks = !!named && named.state !== 'needs' && taskAskWaits(named);
  // The question he answers, when the send says it: by its id, or by quoting it. `other`: not the one that waits on him now, which
  // he may never have seen, so nothing of that one is answered, read or taken off by these words (pressed-question.ts).
  // An option that question never offered is no answer to it (a door that could not refuse it: held-send.ts notForThatQuestion): his words, beside what waits.
  const stray = !!target && !inBox && !notHis && offersNoSuchPick(target, input.press);
  const said = target && !inBox && !stray ? pressedQuestion(target, text, input.press) : undefined, other = !!said && !said.waits;
  if (other) { message.notLive = true; message.readsNothing = true; }
  const chose = !notHis && choiceReadsNow() && (input.via === 'follow-up' || answersItsLetter) && !inBox && !stray && !!named && named === target && isOpen(named) && !reopened && !other && (named.state === 'needs' || taskAsks);
  if (chose) { message.chose = true; message.notLive = true; message.readsNothing = true; }
  // What he types in the chat reads no answer by itself, on a thread that waits on his decision as on any other: the decision's own box alone
  // (2026-12-26: his words there marked every answer of the card read in the old marks, and the agent's word could read none of them after).
  const chatOnDecision = !chose && !notHis && choiceReadsNow() && input.via === 'chat' && !inBox && !!named && named === target && isOpen(named) && named.state === 'needs' && readsNothingNow(text);
  if (chatOnDecision) message.readsNothing = true;
  // His chat words on a card that asks him stand beside the question, unless the send says which one it answers (`said`; asked-answer.ts).
  // An agent's words never answer him by themselves, whatever they say (a choice's label too): on a card that asks him they stand
  // beside it as that agent's. Only an agent that says they are his answer, with words Walnut finds in what he wrote, ends it
  // (answer-said.ts: thread_file `answers`, a line's words=, thread_update `user_words`).
  const agentWords = notHis || (!!input.writer && input.writer !== 'human');
  // A question left open on a card at work or answered still asks him (undecided.ts asksDecision), as the route reads it.
  const besideAgent = agentWords && !!named && isOpen(named) && (asksDecision(named) || taskAsks);
  const ruled = stray ? besideAsWritten(message) : besideAgent ? besideAsWritten(message, (notHis ? input.delivery!.by! : input.writer!) as ThreadWriter)
    : !notHis && !inBox && !!named && named === target && isOpen(named) && !input.onCard && !said ? judged(named, message) : message, beside = !!ruled.beside;
  if (ruled !== message) Object.assign(message, ruled);
  if (!beside && answerBeforeAskNow() && !toOldLetter && named && isOpen(named) && (said ? said.pick !== undefined : (asksThere(named) || (taskAsks && !inBox)) && picksChoice(named, text))) message.picked = true;
  // A Follow up filed after the fact, or stated not live, may answer an older card than this thread now (ThreadMessage.notLive).
  if (input.via === 'follow-up' && (input.notLive || input.filedLate)) message.notLive = true;
  if (target && (isOpen(target) || reopened)) {
    // Filed after the node's newer write (thread-late.ts): in its place by time, the standing state and its options kept.
    if (late(target)) {
      // His thanks typed on the answered card is his act here too (review r31 r2, m5: found by the act guard's behaviour test).
      const acts = (target === named || target === reaction) && actOnAnswered(target, message, inBox || reopened);
      const filed: ThreadMessage = acts ? { ...message, act: true } : message;
      const next = withLateMessage(reacted(target), filed);
      if (named) { delete next.forNow; delete next.chatOnly; }
      return { file: replace(file, next, next.updatedAt), thread: next, message: filed, created: false, duplicate: false, ...(target === reaction ? { joined: 'reaction' as const } : {}) };
    }
    // A bare reaction moves nothing: it is his "ok" to what the node said, never an answer to a
    // decision nor a new turn for the node (review 2026-11-23).
    // A thanks or a receipt joined so is his act on that answer, decided as on its card (QA r33).
    if (target === reaction) {
      const filed: ThreadMessage = actOnAnswered(target, message) ? { ...message, act: true } : message;
      const next: OrgThread = { ...target, messages: [...target.messages, filed], updatedAt: input.at, by: 'human' };
      return { file: replace(file, next, input.at), thread: next, message: filed, created: false, duplicate: false, joined: 'reaction' };
    }
    // His bare "ok, thanks" typed on an answered card is his act on it, never a
    // new request (2026-12-13, QA r31: the card went working and no line or settle could close it again).
    // It reads the answers before it, and the card keeps its state (thread-settle.ts actsOnly).
    // The act is decided here, once, and kept as a mark on the message (ThreadMessage.act): every reader reads the mark.
    // Typed in one box of the card (threads_box_input, every answered card's field there): his act too when
    // the box is kept and names what its Acknowledge drew (QA r33: every thanks from a card's box made the card
    // working). It reads that box alone, as its Acknowledge does; the whole card only once no unread box is left.
    const boxReads = !!box && (!!drawn || (Array.isArray(boxSeen) ? boxSeen.length > 0 : !!boxSeen)) && !input.reReplies?.includes(BRANCH_OUT);
    if (target === named && actOnAnswered(named, message, reopened || (inBox && !boxReads))) {
      const acted: ThreadMessage = { ...message, act: true };
      const next: OrgThread = boxReads ? boxActOn(named, acted, boxSeen, input.at, sharedAnswers(file.threads))
        : ((read) => ({ ...read, messages: [...read.messages, acted], updatedAt: input.at, by: 'human' as const }))(reacted(named));
      delete next.forNow;
      delete next.chatOnly;
      return { file: replace(file, next, input.at), thread: next, message: acted, created: false, duplicate: false };
    }
    // His own message in a snoozed thread brings it back; one he closed minutes ago opens again.
    // His answer ends its needs, and its options with it (a choice clicked is filed as his words).
    // Typed in one box of a card waiting on his decision: about that box's question, not the decision's
    // answer, so the decision, its options and its state stay (that box read when kept, below), and the
    // node gets his question.
    // Sent to the decision's own box (its card's field, Change answer): his answer to it, never a box question.
    // Any other box of the Request it waits in answers it too: his words there reply to all of it (request-replied.ts).
    // A press on an option, or words in a decision's own field, read that Request too, whichever question of the card they name, and answer that one alone.
    const press = said?.id && !notHis && (said.alone || input.via === 'follow-up') ? { onQuestion: { askId: said.id, named: true as const, ...(said.pick !== undefined ? { pick: said.pick } : {}), ...(said.by ? { by: said.by } : {}) } } : undefined;
    const { reads: its, ends, several } = target === named ? handledBy(target as never, { ...message, ...press }) : { reads: [], ends: [], several: undefined }, itsOwn = ends.some((w) => w.own);
    const answers = !!box && ((!!input.reReplies?.length && boxAnswersDecision(target, box, input.reReplies)) || itsOwn);
    const replied = [...(!boxSeen ? [] : 'id' in boxSeen ? [boxSeen] : boxSeen), ...(its.length ? requestSeen(target, its, message, sharedAnswers(file.threads)) : [])];
    const keepsDecision = (beside || ((inBox || other) && !reopened && !answers)) && target.state === 'needs';
    const { snoozed: _s, closed: _c, options: _o, userKind: _k, ...unasked } = target;
    // Opened again: its done mark and the status answer's state mark go with the close (thread-closed-by.ts reopened).
    if (reopened) { delete unasked.doneAt; delete unasked.lineState; }
    // The letter it held ended with these words and says so in its summary: now his message says them, once.
    if (reopened && endedInHisWords(unasked, message.text)) { delete unasked.reply; delete unasked.replyAt; delete unasked.reply_by; }
    if (!notHis && !beside && !keepsDecision && !other && !(inBox && !answers) && asksThere(target)) {
      message.took = tookOf(target);
      // His bare thanks stands with the question and answers it not: with threads_answer_before_ask on it ends all the same, as any reply ends it.
      message.onQuestion = questionOn(target, !images.length && readsAsThanks(text) && !(said ? said.pick !== undefined : picksChoice(target, text)));
    }
    if (inField) message.onQuestion = { ...message.onQuestion, ...inField };
    else if (several) message.onQuestion = { ...message.onQuestion, several };
    if (said && !notHis) {
      const thanks = said.pick === undefined && !images.length && readsAsThanks(text);
      message.onQuestion = { ...(said.waits ? message.onQuestion : {}), ...(said.id ? { askId: said.id } : {}), ...(thanks ? { thanks: true as const } : {}), named: true, ...(said.pick !== undefined ? { pick: said.pick } : {}), ...(said.by ? { by: said.by } : {}) };
      // The option alone, on a question no message of the card is asking now, is an act on the one that asked it, as a pick made on any other card is (thread-reply.ts).
      if (said.id && said.alone && !images.length && !message.answers && (acks ? said.waits || stillAsks(target, said.id) : other || taskAsks)) message.answers = { ask_id: said.id };
      const changed = repickedBy(target as RepickThread, said);
      if (changed && !message.repick && (input.writer ?? 'human') === 'human') { message.repick = changed; message.picked = true; }
    }
    const rest = keepsDecision ? { ...unasked, ...(target.options ? { options: target.options } : {}), ...(target.userKind ? { userKind: target.userKind } : {}) } : unasked;
    // Words he typed on this card read what it had drawn (recordReaction); typed in the chat, nothing.
    // His choice reads the decision's box as his card drew it (choice-reads.ts); not sent live, that box
    // only when it was written before he sent and nothing newer was asked since (his send's own time).
    const sentAt = input.notLive || input.filedLate ? input.at : undefined;
    const onDecision = chose || (chatOnDecision && !beside);
    // That question is a box of its own: the card's own words are another message.
    const choiceSeen = onDecision && !taskAsks ? decisionBoxSeen(target, sharedAnswers(file.threads), sentAt) : null;
    // With the words that box carries, and nothing else on the card (choice-reads-seen.ts).
    const reads = onDecision ? decisionReadOn(rest, [...(choiceSeen ? [choiceSeen] : []), ...repeatsSeen(target, sharedAnswers(file.threads), sentAt), ...(answerBeforeAskNow() ? heldAskSeen(target) : []), ...replied], input.at, sharedAnswers(file.threads)) : reacted(rest);
    const read = press && its.length && !onDecision ? decisionReadOn(reads, replied, input.at, sharedAnswers(file.threads)) : reads;
    // Words of his on the task's own question, shown on this card, end it as they end the card's own (thread-return.ts).
    const added: OrgThread = { ...read, ...(named && !notHis && !beside && !keepsDecision && !other && !(inBox && !answers) ? endedReportAsk(target) : {}), messages: [...read.messages, message], updatedAt: input.at, by: writer };
    // From one box (its box kept, or refused on a card that takes box fields no more or never named
    // it): that box read when kept, and the node's turn only once no unread box is left
    // (thread-box-follow-up.ts). His answer to a decision, or words that open a card again, move it as before;
    // his answer in the decision's own field reads the entries its box names too (round 4, D2).
    const next: OrgThread = answers ? { ...boxFollowUpOn(added, decisionReads(added, replied), input.at, sharedAnswers(file.threads)), state: 'working' as ThreadState }
      : box || (inBox && !toOldLetter && !reopened && target.state !== 'needs')
      ? { ...boxFollowUpOn(added, replied, input.at, sharedAnswers(file.threads)), ...(reopened ? { state: 'working' as ThreadState } : {}) }
      : keepsDecision ? added
      // He spoke again in it: a thread answered, waiting on him or pending is the node's turn again.
      : { ...added, ...(reopened || target.state === 'answered' || target.state === 'needs' || target.state === 'pending' ? { state: 'working' as ThreadState } : {}) };
    // Nothing is asked of the node by his Acknowledge: the question is over, and a card with nothing else owed him reads as done.
    if (acks) next.state = target.state !== 'needs' || keepsDecision ? target.state : owesHim(target, (m) => hisOwnMessage(m as ThreadMessage)) ? 'working' : 'answered';
    // He named this thread himself: that places it, no turn end judges it again.
    if (named) { delete next.forNow; delete next.chatOnly; }
    const filed = next.messages[next.messages.length - 1];
    return { file: replace(file, next, input.at), thread: next, message: filed, created: false, duplicate: false, ...(reopened ? { joined: 'reopened' as const } : {}) };
  }
  const thread: OrgThread = {
    ...hisMessageThread(message, { id: input.newThreadId, title: fallbackTitle(text, input.lang), createdAt: input.at, updatedAt: input.at, by: 'human' }, { filed: input }),
    ...(named ? { follows: named.id } : {}),
  };
  return { file: { ...file, threads: prune([...file.threads, thread], input.at) }, thread, message, created: true, duplicate: false };
}

/**
 * His words `by`, typed on card `t`, read what that card had drawn (reads-nothing.ts stoodThen): each answer, the first post and the
 * summary get their read mark here, once, and every reader goes by the marks, also after his message left this subject. What was filed
 * after his card was drawn, and what he put aside until later, stays his to read, and the known mark stops before it. Silence never
 * sets this, nor words typed in the chat (thread-view.ts readsWhatCameBefore).
 */
function recordReaction(t: OrgThread, by: HisAct): OrgThread {
  const to = by.drewTo ? drewTime(by.drewTo) : by.at, now = Date.parse(by.at), before = threadReactionAt(t), reactedAt = before > to ? before : to;
  const had = hadOn(t, by);
  // What an older mark on the card says of its answers ends with the first receipt on one: each gets its own first.
  // Holding words with real words are read only by his act on their box (heldForHisAct), never by a later message.
  const messages = knownAsReceipts(t).messages.map((m) => m.answer && !heldForHisAct(m.answer) && had(m.answer, joinedCardAt(m))
    ? { ...m, readAt: m.readAt && m.readAt > to ? m.readAt : to } : m);
  // The known mark covers the answers before the first one he had not before him.
  const firstUnread = messages.findIndex((m) => m.answer && !(m.readAt && m.readAt >= seenFrom(m.answer)) && seenFrom(m.answer) <= by.at);
  const last = [...(firstUnread < 0 ? messages : messages.slice(0, firstUnread))].reverse().find((m) => m.answer && m.readAt);
  const o = t.opener, summary = summaryAt(t), says = descriptionOf(t)?.trim() ?? '', saw = !!summary && !!says && had({ at: summary, text: says }, summaryReachedAt(t));
  const entries = { ...(o && !hisOpener(o) && had(o) && !asideNow({ from: 'opener' }, o, now) ? { opener: o.at } : {}), ...(saw ? { description: summary } : {}) };
  return { ...t, reactedAt, messages, ...(Object.keys(entries).length ? { entriesRead: { ...t.entriesRead, ...entries } } : {}),
    // A human known mark reads the summary of its time too: none over one he put aside, and of no later time than he read to, or marked himself.
    ...(last && (saw || !summary || !stoodThen(summary, by)) && (!t.known || messages.findIndex((m) => m.id === last.id) >= messages.findIndex((m) => m.id === t.known!.through))
      ? { known: { through: last.id, at: t.known?.by === 'human' && (t.known.at ?? '') > to ? t.known.at! : to, by: 'human' as const } } : {}),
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
  const reacted = recordReaction(read, acted);
  return owed ? { ...reacted, state: owed } : reacted;
}

/**
 * His message on card `t` only acts on its answer: `t` answered, the
 * message a thanks or a receipt (plain-reaction.ts readsAsThanks: never a bare consent such as "yes" or
 * "ok", which may say yes to something) with no picture, not a letter's, not opening it again nor typed in
 * a box of it that reads nothing (`otherDoor`; a kept box that reads its entries is his act on that box,
 * QA r33), no decision waits on the card and nothing on it ends
 * on a question (thread-settle.ts endsOnQuestion). The lead's rule: a thanks is an act, not a request.
 * Decided only when the message is filed (fileMessage), kept as its `act` mark. Pure.
 */
export function actOnAnswered(t: Pick<OrgThread, 'state' | 'closed' | 'messages' | 'reply'>, m: Pick<ThreadMessage, 'text' | 'via' | 'images' | 'delivery'>, otherDoor = false): boolean {
  if (otherDoor || t.closed || t.state !== 'answered') return false;
  // Only his own words are his act: an agent's, an automation's or a test run's reply is not (personsReply).
  if (!personsReply(m)) return false;
  if (m.via === 'letter' || m.images?.length || !readsAsThanks(m.text)) return false;
  return !keptDecisions(t).length && !endsOnQuestion(t);
}

// The one reading of his act's mark (actMarked) lives with the readers the web shares (thread-answer-facts.ts).
export { actMarked };

/**
 * Every answer on `t` read as of `seenAt` (`readAt`), and the known mark through its last message:
 * the answers the settled rule found he plainly read (thread-settle.ts; `seenAt` is his first
 * reaction on the card, judged there). Pure.
 */
export function markSeen(t: OrgThread, seenAt: string, by: ThreadWriter, at: string): OrgThread {
  const messages = t.messages.map((m) => (m.answer && !heldForHisAct(m.answer) && !(m.readAt && m.readAt >= seenAt) ? { ...m, readAt: seenAt } : m));
  return messages.length ? { ...t, messages, known: { through: messages[messages.length - 1].id, by, at } } : t;
}

/** What an older known mark says he read, on the answers themselves, and how far he had read, on the thread, before messages change subjects. */
function preserveReaction(t: OrgThread): OrgThread {
  const at = threadReactionAt(t);
  return knownAsReceipts(t, at ? { ...t, reactedAt: at } : t);
}

/**
 * `next`, `t` with a change of its marks, with the read mark of each answer that only the known mark of `t` says he read: a
 * receipt on any message ends what that mark says of the others (thread-view.ts exchangesOf). `next` itself when it says none.
 */
export function knownAsReceipts(t: OrgThread, next: OrgThread = t): OrgThread {
  // Legacy marks lack per-message receipts; new marks already carry their exact checked prefix.
  // Holding words with real words (heldForHisAct) are never read by a mark, his own act on their box only.
  if (t.known && !t.messages.some((m) => m.readAt) && !t.reactedAt) {
    const through = t.messages.findIndex((m) => m.id === t.known!.through);
    next = { ...next, messages: next.messages.map((m, i) => i <= through && m.answer && !heldForHisAct(m.answer)
      && (!t.known!.at || seenFrom(m.answer) <= t.known!.at) ? { ...m, readAt: m.readAt && m.readAt > (t.known!.at ?? seenFrom(m.answer)) ? m.readAt : t.known!.at ?? seenFrom(m.answer) } : m) };
  }
  return next;
}

/** A split source with no unanswered work and no message still his (holdsForHim) is finished, not a fresh result. */
function ackReaction(t: OrgThread, by: ThreadWriter, at: string): OrgThread {
  if (t.closed || t.state === 'needs' || t.watched || !t.reactedAt || hasThreadNews(t) || holdsForHim(t as unknown as Status5Thread, Date.parse(at))) return t;
  if (t.messages.some((m) => waitsForAnswer(t, m))) return t;
  return { ...t, closed: { how: 'acked', at, by, reacted: true } };
}

/**
 * An agent hands the user a question by moving a thread to needs, or opening one that waits on
 * them: Walnut asks which of the user's kinds it is (user-kind.ts). The user's own writes and a
 * thread already waiting on them are never asked.
 */
const waitsOnUser = (state: ThreadState): boolean => state === 'needs';

/**
 * What a card handed to him needs: its kind and why (`askWords`: the ask's own words, where the ids of words it cites are
 * looked for). Without the kind, a step that needs his own yes reads like any other question. How the card is written, its
 * summary and its buttons, is the instructions' to say (2026-12-26): a decision with neither still reaches him.
 */
function checkHandedToUser(by: ThreadWriter, input: UserKindInput, askWords: string): void {
  if (by === 'human') return;
  const v = userKindVerdict({ ...input, subject: askWords });
  if (!v.ok) throw new ThreadError('user_kind', 409, v.message.replace(/^Not sent to the user:/, 'Not handed to the user:'));
}

const SNOOZE_UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };
/** The longest snooze: a year. */
const SNOOZE_MAX_MS = 366 * 86_400_000;
/** The shortest one a session sets: its end is a turn of that session, so "1m" each time would be 60 turns an hour. His own is as he says. */
export const SNOOZE_MIN_MS = 5 * 60_000;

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
  if (p.decision !== undefined && p.decision !== 'same' && p.decision !== 'new') throw new ThreadError('bad_input', 400, 'decision must be "same", "new" or the id of a question that waits on this card.');
  if (p.watch !== undefined && typeof p.watch !== 'boolean') throw new ThreadError('bad_input', 400, 'watch must be true or false.');
  if (p.watch && p.close) throw new ThreadError('bad_input', 400, 'watch and close cannot go together.');
  if (p.watch_at !== undefined && !(typeof p.watch_at === 'string' && Number.isFinite(Date.parse(p.watch_at)))) throw new ThreadError('bad_input', 400, 'watch_at must be an ISO datetime.');
  if (p.watch_seen !== undefined && p.watch_seen !== true) throw new ThreadError('bad_input', 400, 'watch_seen must be true.');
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

/** The shortest quote that names a message of his, unless it is the whole message: a word or two is no quote. */
const USER_WORDS_MIN = 6;
const quotes = (text: string, quote: string): boolean => {
  const said = wordsKey(text);
  return said.includes(quote) && (quote.length >= USER_WORDS_MIN || quote === said);
};

/**
 * He asked the node in his own words to close the thread, or said it is done or no longer wanted
 * (a request to close can be longer than the 40 characters the acknowledgement test reads, so it
 * needs a check of its own). The node quotes them
 * (`user_words`); they count when they are in a message of his in this thread (one filed elsewhere
 * is merged in first, so his words about one subject never close another) written after every
 * word the node said in it, except its own reply to that message, and after his every other
 * message in it. Silence still is not knowing: an answer the node gave after those words (to an
 * earlier question of his) keeps the thread open, and no known mark rides on them. `turnAt`: the end of the turn that
 * read his words; an answer of that turn is said with the close it makes, so it keeps nothing open.
 */
export function closeAskOf(t: OrgThread, words: string | undefined, turnAt?: string): ThreadMessage | null {
  const quote = wordsKey(words ?? '');
  if (!quote) return null;
  return t.messages.find((m) => quotes(m.text, quote) && afterAllSaid(t, m, turnAt)) ?? null;
}

/** `words` are too few to tell which message they are from: they count only as the whole of one. Pure. */
export const mustBeWhole = (words: string): boolean => wordsKey(words).length < USER_WORDS_MIN;

/** Whether `text` (a message of his) holds his words `words` as a close or merge quotes them. Pure. */
export const quotesHim = (text: string, words: string | undefined): boolean => {
  // His Acknowledge of a decision is a press: nothing he said, so nothing to quote as his word.
  if (isDecisionAck(text)) return false;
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
  return withHisMessage(file, id, his).file;
}

/** A copy of his message `his` on thread `id`, in its place by time, and the copy's id. Pure. */
export function withHisMessage(file: ThreadsFile, id: string, his: Pick<ThreadMessage, 'at' | 'text' | 'via'>): { file: ThreadsFile; id: string } {
  const copy: ThreadMessage = { id: newThreadMessageId(), at: his.at, ...hisWordsKept(his.text), via: his.via };
  const placed = (messages: readonly ThreadMessage[]): ThreadMessage[] => [...messages, copy].sort((a, b) => a.at.localeCompare(b.at));
  return { id: copy.id, file: { ...file, threads: file.threads.map((x) => (x.id === id ? { ...x, messages: placed(x.messages) } : x)) } };
}

/** The newest message on any thread of the node that holds `words`; `inChat`: of those he typed himself in the chat alone. Pure. */
function hisQuoted(file: ThreadsFile, words: string | undefined, inChat = false): ThreadMessage | undefined {
  let hit: ThreadMessage | undefined;
  for (const x of file.threads) for (const m of x.messages) if ((!hit || m.at > hit.at) && (!inChat || (m.via === 'chat' && personsReply(m))) && quotesHim(m.text, words)) hit = m;
  return hit;
}

/**
 * The words of his a node's close quoted, for ThreadClosed.quoted: the message they are in, on this
 * thread (closeAskOf) or else the newest one on any thread of the node (one message of his that
 * closes several threads, "close those three", is filed on one of them only), and where the quote
 * is in its words as keyed (wordsKey). Null when no message of his holds them. Pure.
 */
export function closeQuoteOf(file: ThreadsFile, t: OrgThread, words: string | undefined, turnAt?: string): NonNullable<ThreadClosed['quoted']> | null {
  const quote = wordsKey(words ?? '');
  if (!quote) return null;
  const hit = closeAskOf(t, words, turnAt) ?? hisQuoted(file, words);
  if (!hit) return null;
  // The last place they are: in a card answer his own words come after the ask it quotes.
  const from = wordsKey(hit.text).lastIndexOf(quote);
  return { message: hit.id, from, to: from + quote.length };
}

/**
 * His words about a thread go with it: a message that only asks to close another thread, filed as a
 * subject of its own, would otherwise stay as a card telling him that thread is closed, waiting for
 * his Acknowledge. When a node closes thread `id`, or merges into
 * it, quoting words of his (`user_words`) that are in a message filed on ANOTHER open thread of this
 * node, that message moves under `id`: with its whole thread when it is the only message there,
 * else alone. Only a message quoted whole: one that says more keeps its thread, where the rest is
 * answered (whether it also asks something is not guessed from its words). `holds` says the words are where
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
      if (m.via === 'letter' || wordsKey(m.text) !== quote) continue;
      if (!hit || m.at > hit.message.at) hit = { thread: t, message: m };
    }
  }
  if (!hit) return file;
  try {
    const moved = hit.thread.messages.length === 1 && !hit.thread.opener
      ? mergeThreads(file, hit.thread.id, id, by, at, { ...(turn ? { replyTurn: turn } : {}) }).file
      : splitMessageInto(file, hit.thread.id, hit.message.id, id, by, at, lang, { keepOpen: true, ...(turn ? { replyTurn: turn } : {}) }).file;
    const now = moved.threads.find((t) => t.id === id);
    return now && holds(now) ? moved : file;
  } catch (err) {
    if (err instanceof ThreadError) return file;
    throw err;
  }
}

/**
 * `m` came after everything said in `t` but the node's own reply to it, and what it said at `turnAt`. An answer or a decision
 * is read from `replies` too: words another task gave on the card stand only there. A decision asked beside `m` itself holds;
 * words that only tell how the work goes, and a summary filed after the fact, do not.
 */
function afterAllSaid(t: OrgThread, m: ThreadMessage, turnAt?: string): boolean {
  const later = (at: string): boolean => at > m.at && at !== turnAt;
  const unheard = (x: Pick<ThreadMessage, 'replies'> | undefined, own = false): boolean => !!x?.replies?.some((r) => (r.kind === 'ask' || (!own && !isTold(r) && (!r.noAnswer || !!r.othersWaited))) && later(r.at));
  if (t.opener && (t.opener.at >= m.at || unheard(t.opener))) return false;
  return t.messages.every((x) => !unheard(x, x.id === m.id) && (x.id === m.id || (x.at <= m.at && !(x.answer && later(x.answer.at)))));
}

/**
 * What he knows, as the node may mark it: the exchange of the latest message of his whose answer he reacted to (reactedSince; `named`:
 * his chat message the node names), or his own mark: everything up to it. An answer given after his last message is passed over; one
 * given before it that he did not react to is refused, never an earlier one marked in its place.
 * The words of a decision that waits on him are no such answer: passed over too, for only his answer settles them (thread-decision-waits.ts).
 */
function knownThrough(file: ThreadsFile, t: OrgThread, upTo: number, by: ThreadWriter, named?: string): number {
  if (by === 'human') return upTo;
  const last = [named, lastReactionAt(file), threadReactionAt(t)].reduce<string>((a, b) => (b && b > a ? b : a), ''), waits = waitingDecisions(t, last || undefined);
  let decides = false;
  for (let k = upTo; k >= 0; k--) {
    const a = t.messages[k].answer;
    if (a && waits.says(t.messages[k].id, a.at, a.text)) { decides ||= seenFrom(a) <= last; continue; }
    if (a && reactedSince(t, a, named)) return k;
    if (a && seenFrom(a) <= last) break;
  }
  throw notReacted('marked known', decides ? { decides: true } : nodeWordAt(t, upTo));
}

/**
 * Why an agent may not mark an answer read for him: a mark takes it off his card, and he would never learn what was said.
 * `at`: when the node last spoke in it; `decides`: all he went on from is a decision that waits on him.
 */
export function notReacted(what: string, at: string | { decides: true }, words?: string): ThreadError {
  const why = typeof at === 'object'
    ? 'the last thing you said there before his message is a question that waits on him, and only his answer settles that. Nothing else there was left for him to read.'
    : `${at ? `the user has not replied on its card since your last word in it (${at})` : 'there is no answer of yours in it he could have reacted to yet'}. `
      + 'It stays on his card until he replies there or acknowledges it, or you quote his chat words that go on from it (user_words).'
      + (words?.trim() ? ' The user_words you quoted are not in a message of his in this thread written after everything said in it: quote his words exactly, from his latest message.' : '');
  return new ThreadError('not_reacted', 409, `Not ${what}: ${why}`);
}

/** He watches it: a node's write may not end his watch (an unwatch, or a close: a closed card leaves Watching, watchedNow), or what he chose to follow is gone from his list unsaid. */
function checkHisWatch(t: OrgThread, by: ThreadWriter, what: string): void {
  if (by !== 'human' && t.watched?.by === 'human') {
    throw new ThreadError('watched_by_user', 409, `Not ${what}: the user watches thread ${t.id} (it is on his Watching list); only he stops watching it.`);
  }
}

/** Only a watch, an unwatch or a new place in Watching asked: the thread's change time stays as it is. */
function onlyWatch(p: ThreadPatch): boolean {
  return (p.watch !== undefined || p.watch_at !== undefined || p.watch_seen !== undefined) && Object.entries(p).every(([k, v]) => k === 'watch' || k === 'watch_at' || k === 'watch_seen' || v === undefined);
}

const taskIds = (ids: readonly unknown[]): string[] => [...new Set(ids.filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(x)))];
const taskList = (ids: readonly unknown[]): string[] => taskIds(ids).slice(0, THREAD_TASKS_MAX);

/** Whether this patch hands the thread to the user: needs, from a state it was not in, or a closed thread reopened into it. */
export function patchHandsToUser(cur: Pick<OrgThread, 'state' | 'closed'>, patch: Pick<ThreadPatch, 'state' | 'reopen'>): boolean {
  const target = patch.state ?? cur.state;
  return waitsOnUser(target) && (cur.state !== target || (patch.reopen === true && !!cur.closed && target === 'needs'));
}

/** `turnAt`: the end of the turn whose line this is (closeAskOf). */
/** `hisAt`: with `known`, his message the session was shown and says goes on from the answer (status-thread-line.ts). */
export interface UpdateOpts { hisAt?: string; turnAt?: string; line?: boolean; author?: boolean; readTo?: string; snoozeSaidAt?: string; spoke?: boolean; /** The numbers of his the call's request names for its reply (request-call.ts replyPlace): it answers no other. */ names?: readonly number[] }

/** New choices under new words and no `ask`: the question of the choices before goes with them, or he would answer it by the new buttons. Pure. */
function withoutOldQuestion(t: OrgThread, patch: ThreadPatch, by: ThreadWriter): ThreadPatch {
  if (by === 'human' || !t.ask || patch.ask !== undefined || patch.decision === 'same' || !isStr(patch.reply) || !patch.reply.trim()) return patch;
  // His reply took the choices off with the decision it ended: new ones are a new question too.
  if (answerBeforeAskNow() && Array.isArray(patch.options) && patch.options.length && t.state !== 'needs' && wroteSinceNeeds(t)) return { ...patch, ask: '' };
  // The choices he sees: the card's own, else its live letter's or Board choice's.
  const shown = t.options?.length ? t.options : liveHeld(t, 'letter') ? t.letter!.options : liveHeld(t, 'choice') ? t.choice!.options.map((o) => ({ id: o.value, label: o.label })) : [];
  return !shown.length || !Array.isArray(patch.options) || !patch.options.length || sameOptions(patch.options, shown) ? patch : { ...patch, ask: '' };
}

/**
 * "The same decision" on a card whose letter or Board choice his words ended: its buttons went with the
 * item, so the choices it had are asked again when the write names none. With none he had nothing to press. Pure.
 */
function withItsChoices(t: OrgThread, patch: ThreadPatch, by: ThreadWriter): ThreadPatch {
  if (by === 'human' || patch.decision !== 'same' || patch.options !== undefined || (patch.state ?? t.state) !== 'needs' || t.options?.length) return patch;
  const { letter, choice } = t;
  const options: AskOption[] = letter?.done ? letter.options.map(({ description, ...o }) => ({ ...o, ...(description ? { detail: description } : {}) }))
    : choice?.done ? choice.options.map((o) => ({ id: o.value, label: o.label, ...(o.value === choice.recommended ? { recommended: true } : {}) })) : [];
  return options.length ? { ...patch, options } : patch;
}

/**
 * A status line took his decision off `t`: its time (lineState) is what says when the card stopped asking him
 * (card-pointer.ts stoppedAskingAt), so a close that moves no state keeps it, updateThread's and Organize's
 * (2026-12-25: a question long back on him was hidden at a close that dropped it). Pure.
 */
export const lineEndedAsk = (t: Pick<OrgThread, 'needsAt' | 'lineState'>): boolean => !!t.needsAt && (t.lineState ?? '') > t.needsAt;

/**
 * `patch` where it names the question it asks by id: the card's own reads as "same"; one left open beside it (a merge brought it) is put again
 * with what it stands with, where the write gives nothing else (leftOutFrom), and takes its own earlier asking alone (thread-requests-replies.ts
 * askedHere), so every other question of the card waits on. null: it names none that waits here. Pure.
 */
function askedById(t: OrgThread, patch: ThreadPatch): ThreadPatch | null {
  const { decision: id, ...rest } = patch;
  if (!id || id === 'same' || id === 'new') return null;
  if (id === t.askId) return { ...rest, decision: 'same' };
  const r = leftOutFrom(t, id, patch.ask);
  if (!r) return null;
  const stands = { ask: r.ask, ...(r.userKind ? { user_kind: r.userKind } : {}), ...(withoutAsk(r.text, r.ask) ? { reply: r.text } : {}), ...(choicesOf(r).length ? { options: choicesOf(r) } : {}) };
  const given = Object.fromEntries(Object.entries(rest).filter(([k, v]) => v !== undefined && !(k === 'reply' && !v))) as ThreadPatch;
  return { ...stands, ...given, state: given.state ?? 'needs' };
}

/**
 * `source`: the writer's own session as Walnut verified it (ThreadTextSource); absent for the user
 * and for a caller Walnut could not place, whose summary then reads as written by an unknown session.
 */
export function updateThread(file: ThreadsFile, id: string, patch: ThreadPatch, by: ThreadWriter, at: string, source?: ThreadTextSource, opts: UpdateOpts = {}): { file: ThreadsFile; thread: OrgThread } {
  const named = askedById(find(file, id), patch);
  if (named) return updateThread(file, id, named, by, at, source, opts); // its id is the store's to give (threads-store.ts underItsId)
  checkPatch(patch);
  patch = withItsChoices(find(file, id), withoutOldQuestion(find(file, id), patch, by), by);
  file = stampLegacyReplyAt(file);
  let cur = find(file, id);
  // The agent's word that the card's words no longer hold ends the question they ask (undecided.ts): the card stays, asking nothing.
  if (isStr(patch.outdated) && patch.outdated.trim() && by !== 'human' && patch.state === undefined && !patch.close && !cur.closed && cur.state === 'needs' && outdatedEnds(cur)) patch = { ...patch, state: 'answered' };
  // His Undo sent twice, or of a snooze that is gone: it takes nothing back.
  if (by === 'human' && patch.snooze_undo !== undefined && !undoesSnooze(cur, patch.snooze_undo)) return { file, thread: cur };
  // The writer says its reply holds what the unread ones say (`covers`, checked by threads-store.ts
  // under the lock): their words are not kept under it, as long as a numbered reply here holds them
  // (numberedHolds): else that note is their only copy. The same words sent again take off the note an
  // earlier write left there, and alone move nothing else: not its time, so nothing reads as new.
  const covered = isStr(patch.covers) && isStr(patch.reply) && !!patch.reply.trim() && !cur.closed && !movedAway(cur) && !cur.mergedInto;
  const bare = covered && numberedHolds(cur, carriedNote(cur).note) ? withoutCarriedNote(cur, patch.reply!) : null;
  if (bare) {
    cur = bare;
    file = { ...file, threads: file.threads.map((t) => (t.id === id ? bare : t)) };
    if (Object.entries(patch).every(([k, v]) => v === undefined || k === 'reply' || k === 'covers' || (k === 'state' && v === cur.state))) return { file, thread: cur };
  }
  if (by !== 'human' && cur.descriptionBy === 'human' && isStr(patch.description) && patch.description.trim() !== cur.description?.trim()) throw new ThreadError('bad_input', 409, HIS_DESCRIPTION);
  // An agent closes a thread that is closed already: the close it has stands (he may have made it), and the call is read
  // as if it named none, so what else it carries meets every rule of a write on a closed thread. Only a close nobody
  // chose for it (thread-closed-by.ts closeGivesWay) is replaced, further down. Nothing else in it: nothing is written.
  const nodeCloses = !!patch.close && by !== 'human';
  // '' with none: such a close goes through all the same, and nothing reads it as his words.
  const nodeWhy = nodeCloses ? closeWhyOf(patch.close_why) : '';
  if (nodeCloses && cur.closed && (nodeWhy || cur.closed.how !== patch.close) && !closeGivesWay(cur)) {
    const { close: _c, close_why: _w, user_words: _u, ...rest } = patch;
    patch = rest;
    if (!Object.values(patch).some((v) => v !== undefined)) return { file, thread: cur };
  }
  // A closed thread's own TL;DR and description, written on it as its label (thread-latest-write.ts); judged after a
  // finished close that closes nothing is taken off, so {latest, close, close_why} on it writes its label too.
  if (closedLabelOnly(cur, patch as Record<string, unknown>, by)) {
    const next = writeClosedLabel(cur, patch as { latest?: string; description?: string }, at);
    return { file: replace(file, next, cur.updatedAt), thread: next };
  }
  // A close goes through with or without a TL;DR: a missing summary is no reason to refuse it.
  // A status line never shows him again what he already has (thread-known.ts lineMay): every line path goes through here.
  if (opts.line && !lineMay(cur, patch)) {
    throw new ThreadError('he_has_it', 409, `Thread ${id}: he acknowledged its result. A status line only closes it (done); something new for him is your thread_update.`);
  }
  // A node's write on a card that is closed: news for him opens it, however long ago it was closed; a state alone or words
  // that only tell how the work goes are its latest line, the answer he read kept (thread-closed-by.ts closedUpdate). One he
  // closed keeps its close and the checks below. A close that closes nothing (the thread is closed that way already) with
  // words is read as those words alone (with the close they would be written on his closed card). A card line
  // comes judged by the same rule (status-thread-line.ts lineOutcome). A session's own write is by task, or `author`: its
  // door's (threads-store.ts ThreadDoor), which a session Walnut cannot place writes as 'agent' too.
  if (cur.closed && by !== 'human' && (by !== 'agent' || opts.author) && !opts.line) {
    const { close: _again, ...noClose } = patch;
    const shut = closedUpdate(cur, patch.close === cur.closed.how && !nodeWhy && isStr(patch.reply) ? noClose : patch);
    if (shut) {
      patch = shut;
      // Nothing left for the card (a state alone): it stays as he left it.
      if (!Object.values(patch).some((v) => v !== undefined)) return { file, thread: cur };
    }
  }
  // A thread that moved lives on at the other node: it is changed there, never opened again here.
  if (movedAway(cur) && (patch.reopen || patch.watch)) {
    throw new ThreadError('thread_closed', 409, `Thread ${id} moved to ${cur.movedTo!.title} (${cur.movedTo!.task}) with its work: it is open there.`);
  }
  // He closed it himself (Acknowledge, a drop, or a close on his word: thread-closed-by.ts closedByHim):
  // it stays closed, since he already knows what it says. Only he opens it again (a Follow up on it); a
  // node neither reopens it nor writes on it, as its card line is refused: the line, the op's words and
  // `reopen` all follow this one rule. A node's news about it is a new thread.
  const writesCard = patch.state !== undefined || isStr(patch.reply) || isStr(patch.latest) || patch.ask !== undefined || patch.options !== undefined;
  // Whatever close the call names: one of another kind would put the node's close in the place of his, with its words on his card.
  if (by !== 'human' && (patch.reopen || writesCard) && closedByHim(cur)) {
    throw new ThreadError('thread_closed', 409, `Thread ${id} is closed: the user closed it himself, so it stays closed and nothing more is written on it. Something new about it is a new thread (thread_create); his own Follow up on it opens it again.`);
  }
  // A thread merged into another lives on there: its words would be on no card (thread-closed-by.ts `gone`).
  if (by !== 'human' && (patch.reopen || writesCard) && cur.mergedInto && !cur.movedTo) {
    throw new ThreadError('thread_closed', 409, `Thread ${id} was merged into ${cur.mergedInto.id} (${cur.mergedInto.title}): write there.`);
  }
  // Another decision on a card that asked him before is its own card (thread-return.ts).
  const handing = patchHandsToUser(cur, patch);
  const back = returnRefusal(cur, patch, by, handing, opts.spoke);
  // A refusal that quotes him gave the agent his message, so what it writes next may answer it (lines-told.ts).
  if (back) { const gives = handing ? givenByRefusal(cur, patch, opts.spoke) : []; throw new ThreadError('returned_ask', 409, back, gives.length ? gives : undefined); }
  // A question put with no words stands with its own (ask-words.ts).
  const its = askWords(cur, patch, by);
  const since = handing && by !== 'human' && !answerBeforeAskNow() && wroteSinceNeeds(cur) && isStr(patch.since_you_wrote) && patch.since_you_wrote.trim() ? returnedReply(cur, patch.since_you_wrote, isStr(patch.reply) ? patch.reply : its ?? cur.reply ?? '') : its;
  if (since !== undefined) patch = { ...patch, reply: since, ...(its ? { reply_is: 'reply' as const } : {}) };
  const part = patch.reply_is === 'reply';
  // Handed to the user: needs, from a state it was not in, or a closed thread reopened into it.
  if (handing) {
    // The ask's own words only: never older context, where a sender names its source (user-kind.ts).
    checkHandedToUser(by, patch, [patch.title ?? cur.title, patch.ask, patch.reply].filter(isStr).join('\n'));
  }
  if (patch.watch === false && cur.watched) checkHisWatch(cur, by, 'unwatched');
  if (patch.close && !cur.closed) checkHisWatch(cur, by, 'closed');
  if (onlyWatch(patch)) return watchOnly(file, cur, patch, by, at);
  // An Outdated flag alone (organize/outdated.ts): only the flag is written, so the card neither moves nor reads newer.
  if (onlyOutdated(patch)) return outdatedOnly(file, cur, patch, by, at);
  // A reopen is the one reopen write (thread-closed-by.ts reopened): its close, done mark and state mark go first; its state is settled below.
  const next: OrgThread = patch.reopen ? { ...reopened(cur, at, true), by, ...(by === 'human' ? { reopenedByHim: at } : {}) } : { ...cur, updatedAt: at, by };
  if (patch.answer_off !== undefined) {
    const off = takeAnswerOff(patch.reopen ? { ...cur, closed: undefined } : cur, patch.answer_off, by, at);
    if ('code' in off) throw new ThreadError(off.code, off.status, off.message);
    next.messages = off.messages;
    if (off.opener) next.opener = off.opener;
  }
  // Any writer's title is written, as often as it changes (2026-12-21: no subject is kept from a later rename).
  if (patch.title !== undefined) { next.title = clip(credentialFreeTitle(patch.title, cur.opener?.text ?? cur.messages[0]?.text), THREAD_TITLE_MAX); next.titled = true; delete next.titleHeld; }
  if (patch.ask !== undefined) { if (patch.ask.trim()) next.ask = clip(patch.ask, THREAD_ASK_MAX); else delete next.ask; }
  // The summary's writer moves only with its words: the same words sent again (a state move that
  // repeats the reply) keep the writer they had, so a path in them still opens where it was written.
  // Repeating the same words is not news and never advances the summary receipt.
  if (patch.reply !== undefined) {
    const whole = patch.reply_is === 'reply';
    // A reply's part: kept whole, `reply` its bounded head (replyWhole beside it when longer).
    const full = patch.reply.trim() ? clip(patch.reply, THREAD_ANSWER_MAX) : undefined;
    // What it replaces is a reply of its own on the thread (thread-requests-replies.ts replacedWords), never copied under it.
    const text = full && whole ? replyHead(full, THREAD_REPLY_MAX) : full;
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
        // Tied to the `reply` it was written beside (thread-said.ts replyKeyOf).
        if (full !== text) { next.replyWhole = full; next.replyKey = replyKeyOf(text); }
      }
      if (text) next.replyAt = at; else delete next.replyAt;
      // Whose words the summary is now: a line's, or anyone else's (thread-known.ts ackHoldsResult).
      // The chat reply's own words after his Acknowledge are news, as its thread_update's are.
      next.lineReplyAt = opts.line && text && !(whole && ackHoldsResult(cur)) ? at : NO_LINE_REPLY;
      // The result a line's words went above, for the next line (sessions/status-thread-line.ts); any other summary leaves none.
      if (opts.line && text && patch.words_over) next.wordsOver = wordsOverMark(cur, at); else delete next.wordsOver;
    } else if (text && !next.replyAt) next.replyAt = legacySummaryAt(cur);
  }
  // A whole or a note written beside another `reply` (an older version's write, a rollback) goes now.
  if (asideStale(next)) { delete next.replyWhole; delete next.replyEarlier; delete next.replyKey; }
  applyLatest(next, cur, patch.latest, at);
  applyDescription(next, patch.description);
  // Who wrote it, once its words changed: his own stay his (refused above for a node).
  if (by === 'human' && next.description !== cur.description) { if (next.description) next.descriptionBy = 'human'; else delete next.descriptionBy; }
  if (patch.state !== undefined) next.state = patch.state;
  // Its answer taken off: the question waits again, on the node. A decision the card asks him stands beside it, with its choices.
  else if (patch.answer_off !== undefined && cur.state !== 'needs') next.state = 'working';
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
  // It names no message of his: the one Request that waits is answered by it, however old the question (unnamed-answer.ts).
  if (owedTo && !opts.names) for (const id of unnamedAnswer(leftBefore(cur, owedTo, at) as unknown as RequestThread)?.to ?? []) if (!cur.messages.find((m) => m.id === id)?.answer) owedIds.add(id);
  // Its request names the message it answers: no other takes it.
  const mine = (m: ThreadMessage) => !opts.names || (m.req !== undefined && opts.names.includes(m.req));
  const owed = (m: ThreadMessage) => owedIds.has(m.id) && mine(m);
  // threads_answer_before_ask: a decision's summary is never the answer to his words (thread-return.ts).
  if (!part && by !== 'human' && next.reply && next.reply !== cur.reply && (next.state === 'answered' || (next.state === 'needs' && !answerBeforeAskNow())) && next.messages.some((m) => heldOpen(cur, m) || owed(m))) {
    const said: ThreadAnswer = { text: descriptionOf(next) ?? next.reply, at, part: true, ...(verifiedSource(source) ?? {}) };
    const t0 = next;
    // A reply that handed his request on (handedTo) is filled only by the node's own word: a reply's
    // part (words above a card line) or its own thread_update. A line (a status answer, a bare card
    // line) leaves the row and its handedTo as they are, whatever its state (2026-12-03: a status
    // answer's line writes the state and the latest line only, never an answer under his message).
    const lineMayFill = (m: ThreadMessage) => !(opts.line && m.answer?.handedTo);
    // The one Request that waits (threads_request_response), or none of several: a summary names none.
    const open = next.messages.filter((m) => (heldOpen(cur, m) && mine(m)) || owed(m)).map((m) => m.id), its = new Set(opts.names ? open : itsRequestOnly(cur, open, { readTo: opts.readTo }));
    // Held open before this write: the summary it writes is what may answer them.
    next.messages = next.messages.map((m) => (heldOpen(cur, m) ? fileAnswer(m, said, { replace: true, fillsHeld: ((its.has(m.id) && mayFillHeld(t0, m)) || resultOfHandOff(m.answer, said)) && lineMayFill(m) }) : m));
    // Then the ones owed (no answer at all): after the held ones, so filling them never lets older holding words go (M1).
    next.messages = next.messages.map((m) => (owed(m) && its.has(m.id) ? fileAnswer(m, said) : m));
  }
  // The node's done (thread-done-kind.ts): a status line or its thread_update says it; any other move of its state or words ends it.
  if ((opts.line && patch.line_done === true) || (patch.done && by !== 'human' && next.state === 'answered' && (!!cur.doneAt || !stillHis(cur)))) next.doneAt = at;
  else if (next.doneAt && (patch.line_done === false || patch.state !== undefined || patch.answer_off !== undefined || (patch.reply !== undefined && next.reply !== cur.reply) || patch.reopen)) delete next.doneAt;
  // The status answer's mark (lineState): a state it moves is its own, one it leaves keeps whose it
  // was; a state anyone else sets (or a close, a reopen) is no longer the answer's. But a close that moves
  // no state keeps the time a line took his decision off the card (lineEndedAsk).
  const keepsLine = !!patch.close && !patch.reopen && (patch.state ?? cur.state) === cur.state && lineEndedAsk(cur);
  if (opts.line && patch.state !== undefined) { if (patch.state !== cur.state) next.lineState = at; }
  else if (!keepsLine && (patch.state !== undefined || patch.close || patch.reopen)) delete next.lineState;
  if (handing && by !== 'human') next.needsAt = at;
  // Real news takes a snooze off: the thread now waits on him (needs) or its result is in (answered). His own ends by what he has to
  // read or choose, never by a state alone (news-ends-snooze.ts): done with no new words brought the card back before his time.
  if (next.snoozed && next.state !== cur.state && (next.state === 'needs' || (next.state === 'answered' && !(eachMessageRead() && hisSnoozeRuns(next, at))))) delete next.snoozed;
  // One he set and that still runs is his: only he moves it or ends it (news took it off above).
  // Set on his words (`opts.snoozeSaidAt`, checked by the store: snooze-said.ts) it is his own too.
  const saidAt = opts.snoozeSaidAt, his = by === 'human' || !!saidAt;
  if (his && (patch.snooze !== undefined || patch.snooze_undo !== undefined)) next.snoozeHeardAt = saidAt && saidAt > (cur.snoozeHeardAt ?? '') ? saidAt : saidAt ? cur.snoozeHeardAt : at;
  if (patch.snooze_undo !== undefined && by === 'human') undoneSnooze(next, at);
  else if (patch.snooze !== undefined && (his || !hisSnoozeRuns(next, at))) {
    if (!patch.snooze.trim()) delete next.snoozed;
    else {
      if (cur.closed && !patch.reopen) throw new ThreadError('thread_closed', 409, `Thread ${id} is closed: there is nothing to snooze.`);
      const until = parseSnoozeUntil(patch.snooze, at);
      next.snoozed = { until: his ? until : new Date(Math.max(Date.parse(until), Date.parse(at) + SNOOZE_MIN_MS)).toISOString(), at, by: his ? 'human' : by, ...(his ? snoozeOver(cur, at) : {}), ...(saidAt ? { wordsAt: saidAt } : {}) };
    }
  }
  if (patch.options !== undefined) {
    const options = optionsOf(patch.options);
    if (options.length && next.state !== 'needs') throw new ThreadError('bad_input', 400, 'options go with needs you: he picks one while it waits on him.');
    if (options.length) next.options = options; else delete next.options;
  }
  // Its options are its needs: a thread that leaves needs keeps none.
  // Its kind is its needs' too: the one this write names. A write that names none keeps it while the same question waits; another question, or a thread that begins to wait, never takes an older one.
  if (next.state !== 'needs') { delete next.options; delete next.userKind; }
  else {
    const kind = by === 'human' ? undefined : kindNamed(patch); if (kind) next.userKind = kind; else if (handing || next.ask !== cur.ask) delete next.userKind;
    // A question has only the choices written for it: another one put with none never shows the one before's, where a press would
    // answer the wrong thing. Only a write that names it the same question (decision "same", or its id) carries them over.
    const same = patch.decision === 'same' || holdsDecisionId(cur, patch.decision);
    if (patch.options === undefined && next.ask !== cur.ask && !same) delete next.options;
  }
  if (patch.tasks !== undefined) { const l = taskList(patch.tasks); if (l.length) next.tasks = l; else delete next.tasks; }
  if (patch.drop_tasks?.length && next.tasks) { const l = next.tasks.filter((x) => !patch.drop_tasks!.includes(x)); if (l.length) next.tasks = l; else delete next.tasks; }
  // Full, an agent's new one still goes on and the oldest gives way, which its answer says (thread-listed.ts): the task just given the work was dropped unsaid (2026-12-28).
  if (patch.add_tasks?.length) { const all = taskIds([...(next.tasks ?? []), ...patch.add_tasks]); next.tasks = by === 'human' ? all.slice(0, THREAD_TASKS_MAX) : all.slice(-THREAD_TASKS_MAX); }
  // One answer read (thread-answer-ack.ts): its exchange as of now, no other.
  // A node's write of it rests on his word, as `known` does: his words asking for it,
  // or his reaction since.
  const seen = ackSeenFor(next, patch, by);
  if (seen) {
    const acked = ackAnswersOn(next, seen, at, undefined, ownBoxPress(by, patch));
    if (!acked.ok) throw new ThreadError(acked.code, acked.status, acked.message);
    const onHisWord = !!closeAskOf(cur, patch.user_words);
    const unreacted = acked.answers.find((a) => !reactedSince(cur, a));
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
    const named = by === 'human' ? undefined : opts.hisAt ?? hisQuoted(file, patch.user_words, true)?.at;
    const through = knownThrough(file, cur, upTo, by, named);
    // The user's own mark reads the thread up to there. The node's says he goes on from one answer: that one alone is
    // read (its exchange: messages in a row that share it), and an earlier one he never opened stays his to read:
    // reading one answer is no proof that another was read.
    const goneOn = cur.messages[through].answer;
    const reads = (m: ThreadMessage, i: number): boolean => (by === 'human' ? i <= through : !!goneOn && m.answer?.at === goneOn.at && m.answer.text === goneOn.text);
    // Holding words he must read himself (heldForHisAct) take no mark of the node's: none is kept, or a reader of old marks would take it for the whole start of the thread.
    if (by === 'human' || !goneOn || !heldForHisAct(goneOn)) next.known = { through: cur.messages[through].id, by, at };
    // An agent's prefix mark never proves the user read this thread's summary.
    if (by === 'human') next.reactedAt = at;
    const readAt = by === 'human' ? at : (goneOn && reactedSince(cur, goneOn, named)) || '';
    // The node's mark never reads holding words with real words (heldForHisAct); his own Acknowledge of the card does.
    // A mark from before each answer kept its own receipt gets them first: a new receipt would end its reading.
    if (by !== 'human' && cur.known && !cur.reactedAt && !next.messages.some((m) => m.readAt)) next.messages = preserveReaction({ ...cur, messages: next.messages }).messages;
    next.messages = next.messages.map((m, i) => reads(m, i) && m.answer && (by === 'human' ? seenFrom(m.answer) <= readAt : !heldForHisAct(m.answer) && !!readAt)
      ? { ...m, readAt: m.readAt && m.readAt > readAt ? m.readAt : readAt } : m);
  }
  // An agent's own call that says no new words, over a choice of his it said nothing about (thread-owed.ts pickRefusal).
  const wordless = (what: string) => (by === 'human' || opts.line || (next.reply?.trim() && next.reply !== cur.reply) || (patch.latest?.trim() && next.latest !== cur.latest) ? null : pickRefusal(cur, what));
  if (patch.close && (nodeWhy || !(cur.closed && cur.closed.how === patch.close) || by === 'human' && cur.closed.reacted)) {
    // An agent's close needs no reaction of his, whoever holds the thread (thread-node-close.ts). Refused over a decision he
    // has not made, unless the agent says why it is void (undecided.ts), over a question of his with no answer and over an
    // answer he has not read: off his list, he believes nobody answered. His own words asking for the close pass it. A card
    // the agent opened and he never wrote on may go over a letter, a Board choice or a report's question, which ends by its own item.
    const ownUnseen = patch.close === 'dropped' && !!cur.opener && !cur.messages.length && by === cur.opener.by;
    const refused = by === 'human' || closeAskOf(cur, patch.user_words, opts.turnAt) || (ownUnseen && !mayVoid(cur)) ? null : finishedCloseRefusal(cur, nodeWhy) ?? (nodeWhy ? null : wordless('closed'));
    if (refused) throw new ThreadError(refused.code, refused.status, refused.message);
    // The words of his the close quotes, for the Threads benchmark's count of who closed (ThreadClosed.quoted).
    const quoted = by !== 'human' ? closeQuoteOf(file, cur, patch.user_words, opts.turnAt) : null;
    // A close that rests on his word: words of his it quotes, or his Acknowledge of its result (thread-report-ask.ts closedOnHisWord).
    const onHisWord = by !== 'human' && (!!quoted || (!nodeWhy && ackHoldsResult(cur)));
    next.closed = { how: patch.close, at, by, ...(nodeWhy ? { why: nodeWhy } : {}), ...(onHisWord ? { onHisWord: true } : {}), ...(quoted ? { quoted } : {}), ...(by !== 'human' ? { unread: [] } : {}) };
    delete next.snoozed;
  }
  // Reopening preserves read receipts: the view still requires news.
  if (patch.reopen) next.state = reopenedState(next.state, patch.state !== undefined);
  // A close made for him by a reaction elsewhere gives way to a decision put on the card (news on it opens it in the store's write: news-opens-card.ts).
  if (!patch.close && next.closed?.reacted && next.state === 'needs') delete next.closed;
  if (next.closed) { delete next.options; delete next.userKind; }
  // A line given with a move of the state is that state's line: its time moves with it (review round 1, S3).
  if (patch.latest !== undefined && next.latest && next.state !== cur.state) { next.latest_at = at; delete next.latestSaid; }
  applyWatch(next, cur, patch, by, at);
  // Only its ask in other words: the thread is the decision, so nothing moved (no news, no new
  // change time, no overdue clock reset; 2026-11-09, ask-decision.ts).
  // Nor its latest line alone, its description alone, or its title in his words (thread-latest-write.ts): his list does not re-sort for it.
  // Its old words leave it with that (askWords): they are no news either, and stand in their own message.
  if (onlyAskReworded(cur, next, its === '') || onlyLatestMoved(cur, next) || onlyWordsMoved(cur, next, by)) {
    next.updatedAt = cur.updatedAt;
    // A task's latest line over a task's last write: the card's head names who wrote it (2026-12-23, two raters: another
    // task's new line on a decision named nobody). Over his own last write `by` stays his: it says whose write that time was.
    if (!(onlyLatestMoved(cur, next) && by.startsWith('task:') && cur.by?.startsWith('task:'))) next.by = cur.by;
  }
  // The Outdated flag given with other changes is set after them; one already there ends with a close or the node's new words.
  if (patch.outdated !== undefined) setOutdated(next, patch.outdated, by, at);
  if (next.outdated && !outdatedHolds(next)) delete next.outdated;
  // Never done over a choice he pressed with no word of what came of it: a line is judged where its plan is made (status-thread-line.ts endsWordless).
  const pick = patch.state === 'answered' && !next.closed && cur.state !== 'answered' ? wordless('marked done') : null;
  if (pick) throw new ThreadError('nothing_to_read', pick.status, pick.message);
  return { file: replace(file, next, at), thread: next };
}

/** Whether `next` differs from `cur` only in its ask, said in other words (and who wrote last); `bare`: the card's words left it with the old question. Pure. */
export function onlyAskReworded(cur: OrgThread, next: OrgThread, bare = false): boolean {
  // Its words only: another target, number, "not" or direction is news (ask-decision.ts).
  if (cur.ask === next.ask || !cur.ask || !next.ask || !sameDecisionWords(cur.ask, next.ask)) return false;
  const skip = new Set(['ask', 'userKind', 'updatedAt', 'by']);
  const keys = new Set([...Object.keys(cur), ...Object.keys(next)].filter((k) => !skip.has(k) && !(bare && k !== 'latest' && SUMMARY_FIELDS.has(k))));
  const a = cur as unknown as Record<string, unknown>;
  const b = next as unknown as Record<string, unknown>;
  return [...keys].every((k) => a[k] === b[k] || JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/**
 * Watch (a closed thread first needs reopen) or unwatch `next`, then place it in Watching
 * (`watch_at`); a watch of his stays his when a node watches it again, and keeps its place.
 */
function applyWatch(next: OrgThread, cur: OrgThread, patch: Pick<ThreadPatch, 'watch' | 'watch_at' | 'watch_seen'>, by: ThreadWriter, at: string): void {
  if (patch.watch === false) { delete next.watched; return; }
  if (patch.watch) {
    if (next.closed) throw new ThreadError('thread_closed', 409, `Thread ${cur.id} is closed: reopen it to watch it.`);
    if (!cur.watched) next.watched = { at, by };
    else if (by === 'human' && cur.watched.by !== 'human') next.watched = { ...cur.watched, by, ...(cur.watched.newsAt ? { seenAt: at } : {}) }; // what was written while a node watched it is no news to him
  }
  if (patch.watch_at !== undefined) {
    if (!next.watched) throw new ThreadError('bad_input', 409, `Thread ${cur.id} is not watched: watch it first (watch: true), then place it.`);
    next.watched = { ...next.watched, at: new Date(Date.parse(patch.watch_at)).toISOString() };
  }
  // Seen on one he watches no longer (another window took it off) is nothing to refuse.
  if (patch.watch_seen && next.watched) next.watched = { ...next.watched, seenAt: at };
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
  /** His words asking to combine them (thread_update user_words, a merge line's words). */
  userWords?: string;
  /** The reply that carries this merge as it ends its turn (a card line): it answers his question there when that came in its turn (thread-question.ts ReplyTurn). */
  replyTurn?: ReplyTurn;
  /** The turn's line for the kept card is written after this merge and says where the card stands: until then his words wait for their answer (mergeThreads `turn`). */
  lineToCome?: boolean;
  /** The reply that answers his words is older than what the kept card says now (an end filed behind a newer one): its state stays. */
  stateStays?: boolean;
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
  /** The node whose Threads it came from to be merged here (thread-tree-merge.ts), for its Undo. */
  home?: string;
  /** A try of the merge the other way, so a refusal names it only when it goes (thread-merge-way.ts): it tries no further way. */
  trial?: boolean;
  /**
   * The caller says the two cards ask him ONE decision (thread_update `decision: "same"` with
   * merge_into): two cards that both wait on him merge only so, or when a decision id agrees, never
   * on likeness of their words (thread-merge-way.ts).
   */
  sameDecision?: boolean;
  /**
   * The decision id the node's own report asks now ('' for none; threads-store.ts mergeThread reads it): the caller's word that
   * two cards are one decision holds a needs as the task's question only for a place of that one (thread-merge-way.ts
   * carriedDecision). Absent: every place is the node's own, as before.
   */
  ownAsk?: string;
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
  const from = ackAsMarks(preserveReaction(fromFound));
  // A thread Walnut closed by itself takes a join of its subject: it opens again (thread-settle.ts reopenSettled).
  let into = preserveReaction(settledByWalnut(intoFound) ? reopenSettled(intoFound, at) : intoFound);
  // A closed subject asked again is a new thread that follows it, never a reopened one.
  if (!isOpen(into)) throw refuse('into_closed', new ThreadError('thread_closed', 409, `Thread ${intoId} is closed; a new ask about it stays its own thread (it follows ${intoId}).`));
  // A thread the user closed stays closed: merging it would open it again unasked.
  if (!isOpen(from)) throw refuse('from_closed', new ThreadError('thread_closed', 409, `Thread ${fromId} is closed; reopen it first if it belongs under ${intoId}.`));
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
  // His words never join a thread waiting on his decision (thread-one-matter.ts).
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
    const words = sayIt ? oneMatterWords(intoId, fromId, mergeCall(fromId, intoId, true)) : apart;
    throw refuse('join', new ThreadError('bad_input', 409, words));
  }
  // The decision `from` waits on him for goes onto the card that stays: its needs and the task's own question.
  into = carriedDecision(into, from, { certain: stated || shareDecisionId(from, into), stated, ...(opts.ownAsk !== undefined ? { ownAsk: opts.ownAsk } : {}) });
  // The words the kept card carries (thread-merge-carry.ts). A moving card the node opened means both
  // were (refused above otherwise): those always carry, as since 2026-11-23. His words are always kept (messages).
  const hisOwn = by === 'human' || !!opts.userWords;
  const carry = from.opener || (opts.carry ?? !hisOwn) ? mergeCarryOf(from, into) : null;
  const carried = carry ? carriedSummaryOf(from, carry) : null;
  // A watch goes with the messages: the thread he watches is the one they are in now (his watch wins).
  const watched = into.watched?.by === 'human' ? into.watched : from.watched?.by === 'human' ? from.watched : into.watched ?? from.watched;
  // His words reach `into` now; under a summary carried from `from` they are where they were.
  // Each says the thread it came out of: a split of it later is an undo (ThreadMessage.mergedFrom).
  const moved = arrived(from, into, at, opts.replyTurn, carry?.top ?? 'into').map((m) => ({ ...m, mergedFrom: fromId, mergedAt: at }));
  const messages = [...into.messages, ...moved].sort((a, b) => a.at.localeCompare(b.at));
  const wasIds = [...new Set([fromId, ...(from.was ?? []), ...(into.was ?? [])])].filter((id) => id !== intoId).slice(0, THREAD_WAS_MAX);
  // The phone buzz either one gave this absence stays with the merged thread (push/thread-push.ts).
  const needsBuzzedAt = [into.needsBuzzedAt, from.needsBuzzedAt].filter((x): x is string => !!x).sort().pop();
  // A needs clock only on a card left in needs: one held as the task's ask has none (thread-merge-way.ts heldAsTaskAsk).
  const needsAt = [into.needsAt, into.state === 'needs' ? from.needsAt : undefined].filter((x): x is string => !!x).sort().pop();
  // A keep either thread had goes with the kept one, the older when both (review 2026-12-04): a kept
  // thread merged into one that is not would follow again.
  const quoteKept = [into.quoteKept, from.quoteKept].filter((k): k is QuoteKept => !!k).sort((a, b) => a.at.localeCompare(b.at))[0];
  // With the turn's line still to come, only that line says answered.
  const turn = opts.stateStays ? {} : mergedState(from, into, opts.lineToCome ? undefined : opts.replyTurn);
  // The turns that wrote `from` wrote this thread from now on: their replies list it (turn-wrote.ts).
  const turnWrites = mergedTurnWrites(into.turnWrites, from.turnWrites, fromId);
  // A thread of its own came in, not a chat message filed onto the card.
  const named = !!from.titled || (opts.record !== false && !from.forNow && !from.chatOnly);
  const next: OrgThread = {
    ...into, messages, updatedAt: at, by,
    // Its id, and the ids merged into it before, name the target from now on (threadIdNow), and its title finds
    // it (OrgThread.wasBy); a chat message filed onto the card, with no title of its own, is no merge of two cards and is found by its words.
    was: wasIds,
    wasBy: Object.fromEntries(Object.entries({ ...from.wasBy, ...into.wasBy, [fromId]: { by, at, ...(named ? { title: from.title } : {}) } }).filter(([id]) => wasIds.includes(id))),
    ...(watched ? { watched } : {}),
    ...(needsBuzzedAt ? { needsBuzzedAt } : {}),
    ...(needsAt ? { needsAt } : {}),
    ...(quoteKept ? { quoteKept } : {}),
    ...(from.tasks?.length || into.tasks?.length ? { tasks: taskList([...(into.tasks ?? []), ...(from.tasks ?? [])]) } : {}),
    ...(from.artifacts?.length ? { artifacts: artifactsJoined(into.artifacts, from.artifacts) } : {}),
    ...(turnWrites ? { turnWrites } : {}),
    // His words joined it: the node's turn again, unless the merging reply answers them. A node's own post alone (no message of his) changes no turn.
    ...turn,
  };
  if (carry && carried) applyCarry(next, from, into, carry.top === 'opener', carried);
  // Unread words of the moving card on top are read by nothing he did on this card before they came (the summary's own time stays).
  if (carry?.raises) next.replyJoined = { key: replyKeyOf(next.reply), at };
  // The kept card's combined replies (thread-compact.ts) stand only while their parts do: one that
  // names the summary this merge just rewrote goes, so its words are never read for the new summary.
  // The moving card's own record never comes along (mergedRecord keeps none).
  if (carried && next.compact?.parts.some((p) => p.id === 'description')) delete next.compact;
  // A result he has not read on top is in his sight, unless the card waits on his decision or his words wait for the node.
  // A card whose own work goes on stays working when that result is an unread reply, which keeps the card in his sight by
  // itself (hasUnreadReply): as answered it would close once he read it, its work still open. Where it stands is its own
  // line then too. A result that is no reply (a card the node opened) shows only on an answered card.
  // What an earlier merge left open is no answer, and as an unread reply it keeps the card in his sight by itself: the card stays, or goes back, at work.
  if (carry?.open && leftReplyStands(next)) { if (next.state === 'answered') next.state = 'working'; }
  else if (carry?.raises && next.state !== 'needs' && turn.state !== 'working') {
    if (into.state !== 'working' || shownOnlyAnswered(next)) next.state = 'answered';
    else lineFrom(next, into);
  }
  // A snooze goes with the kept thread (mergedSnooze), but takes nothing from his sight: a card in it (a decision, a reply he has not
  // read, whatever its state) gets none, and loses its own when what is his to see came with the merge.
  const inSight = (t: OrgThread, other: string): boolean => shownToHim(t, sharedAnswers(file.threads.map((x) => (x.id === t.id ? t : x)).filter((x) => x.id !== other)), Date.parse(at));
  const snoozed = mergedSnooze(into, from, at);
  if (!inSight({ ...next, snoozed: undefined }, fromId)) { if (snoozed && HIDDEN_STATES.has(next.state)) next.snoozed = snoozed; }
  else if (inSight(from, intoId)) delete next.snoozed;
  const heard = [into.snoozeHeardAt ?? '', from.snoozeHeardAt ?? ''].sort().pop();
  if (heard) next.snoozeHeardAt = heard;
  // It stays as a closed record pointing at the thread it went into (thread-merged-record.ts).
  // Its branches hang under the thread it went into (thread-layers.ts).
  // What `from` said under the question both held is an earlier wording of it (report-said.ts).
  let threads = branchesAfterMerge(threadsAfterMerge(file.threads, from, withPlaceOf(next, from, at), by, at, opts.record !== false), from, intoId);
  const kept = threads.find((t) => t.id === intoId) ?? next;
  // Every merge can be taken back whole (thread-change-undo.ts): its record keeps what that needs and no other
  // field holds, the merged thread's own fields and the kept thread's as they were (thread-merged-record.ts MergeKept).
  if (!opts.trial && opts.record !== false) {
    // The merged thread with his reading made marks (preserveReaction: its messages carry them on), and the kept
    // thread as the file held it: a reaction this merge writes on it, read off messages another merge brought in,
    // goes back with the merge (a summary of its own he had not read stays unread).
    const mergeKept = mergeKeptOf(from, intoFound, kept, file.threads.filter((t) => t.branchOf?.id === fromId).map((t) => t.id), opts.home);
    threads = threads.map((t) => (t.id === fromId && t.mergedInto ? { ...t, mergeKept } : t));
  }
  // The kept card says it in one message, like anything else said on it.
  if (named && !opts.trial) threads = threads.map((t) => (t.id === intoId ? withMergeSaid(t, { id: fromId, title: from.title }, by, at) : t));
  return { file: { ...file, threads }, thread: threads.find((t) => t.id === intoId) ?? kept };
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

/** `next` says where it stands in `card`'s line. */
function lineFrom(next: OrgThread, card: OrgThread): void {
  if (card.latest) next.latest = card.latest; else { delete next.latest; delete next.latest_at; }
  if (card.latest_at) next.latest_at = card.latest_at;
  if (card.latestSaid) next.latestSaid = card.latestSaid; else delete next.latestSaid;
  if (card.latestCut !== undefined) next.latestCut = card.latestCut; else delete next.latestCut;
}

/**
 * The kept card takes the moving card's words as its summary (thread-merge-carry.ts): written by their writer, at
 * their time, so a result he has not read stays unread. `post`: they are its first post. Mutates `next` (the kept card).
 */
function applyCarry(next: OrgThread, from: OrgThread, into: OrgThread, post: boolean, s: CarriedSummary): void {
  const o = post ? from.opener! : undefined;
  // Its writer as recorded with it (none recorded stays unknown, never guessed).
  const by = o ? o.by ?? null : from.reply_by ?? null;
  const sid = o ? o.sid : from.reply_sid;
  const host = o ? o.host : from.reply_host;
  setReply(next, s.reply, by, sid ? { sid, ...(host ? { host } : {}) } : undefined);
  if (s.whole !== undefined) {
    // A summary written apart is kept whole too, and is no chat reply.
    if (!o && from.replyIs === 'reply') next.replyIs = 'reply';
    next.replyWhole = s.whole;
    next.replyKey = replyKeyOf(s.reply);
  }
  // The message that says them comes with them, under its id.
  const last = o ? o.id : from.last;
  if (last) next.last = last;
  // The newest line stays: the moving card's, or the kept one's under a first post whose card has none.
  const line = o && !from.latest ? into : from;
  if (line.latest) lineFrom(next, line);
  // The card is no longer the write a line's mark names (thread-words-over.ts): its result is the summary now.
  delete next.wordsOver;
  next.replyAt = o ? o.at : from.replyAt ?? from.updatedAt;
  if (!o && from.lineReplyAt) next.lineReplyAt = from.lineReplyAt; else delete next.lineReplyAt;
}

export interface MoveEnd { task: string; title: string }

/**
 * The thread leaves this node for `to` (thread-follow.ts): it is closed here (movedAway), pointing at
 * the node it went to, and the node is counted as told (the move tells it itself). Returns the thread
 * as it was the moment it left, the copy the other node gets. Refuses a thread that lives elsewhere.
 */
/** A thread here moves, open or closed (moveThreadOut, relocateThreadOut); one moved or merged away does not. */
export function checkMovable(t: OrgThread): void {
  // A closed thread moves too, and stays closed where it goes (moveThreadIn; 2026-12-21). One that moved or was merged away lives elsewhere.
  if (t.movedTo) throw new ThreadError('thread_closed', 409, `Thread ${t.id} already moved to ${t.movedTo.title} (${t.movedTo.task}).`);
  if (mergedAway(t)) throw new ThreadError('thread_closed', 409, `Thread ${t.id} was merged into ${t.mergedInto?.id ?? 'another'}: move that one.`);
}

export function moveThreadOut(file: ThreadsFile, id: string, to: MoveEnd, by: ThreadWriter, at: string, why?: string, kind: ThreadMoveKind = 'work', pointerOnly = false): { file: ThreadsFile; thread: OrgThread } {
  file = stampLegacyReplyAt(file);
  const cur = preserveReaction(find(file, id));
  checkMovable(cur);
  // His press records stay behind with nothing: a thread moved away is no card his Undo reaches (thread-ack-undo.ts).
  // Its record of combined replies goes with the thread (`cur`, the copy the other node gets), never stays on what is left.
  const { watched: _w, snoozed: _s, recheck: _r, ackUndo: _u, compact: _k, ...rest } = cur;
  const movedTo: ThreadMove = { task: to.task, title: to.title, at, by, kind, ...(why ? { why: clip(why, THREAD_ASK_MAX) } : {}) };
  const closed: ThreadClosed = { how: 'dropped', at, by, told: true };
  // threads_pop_up: what stays is a pointer, never a copy: no message, no summary (relocateThreadOut). Which question of this task his words spoke to stays, by id.
  const said = cur.messages.map((m) => ({ rows: rowsOf(m), to: spokeOf(cur, m, askMarkId(cur)) })).filter((s) => s.rows.length).slice(-20);
  const gone: OrgThread = pointerOnly
    ? { id: cur.id, title: cur.title, state: cur.state, messages: [], createdAt: cur.createdAt, updatedAt: at, by, closed, movedTo: { ...movedTo, ...(said.length ? { said } : {}) }, ...(cur.letter ? { letter: cur.letter } : {}), ...(cur.choice ? { choice: cur.choice } : {}), ...(cur.branchOf ? { branchOf: cur.branchOf } : {}), ...(cur.tno !== undefined ? { tno: cur.tno } : {}) }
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
export function moveThreadIn(file: ThreadsFile, thread: OrgThread, from: MoveEnd, by: ThreadWriter, at: string, why?: string, kind: ThreadMoveKind = 'work'): { file: ThreadsFile; thread: OrgThread; prior?: OrgThread } {
  // Its parent goes with it (branchOf): this node's list shows it under that parent's name too (thread-layers.ts, rule 3).
  // What an older version kept on it (quoteKept) stays behind: the move is something new.
  // What its old keeper was told of its tasks (tasksDoneSaid) this one was not.
  const { closed, movedTo: _t, recheck: _r, quoteKept: _k, ackUndo: _u, tasksDoneSaid: _d, ...rest } = thread;
  // The old holder's snooze is this node's now: the work is, so this node is the one woken (thread-snooze-wake.ts).
  if (rest.snoozed?.by === `task:${from.task}`) rest.snoozed = { ...rest.snoozed, by: `task:${file.taskId}` };
  const movedFrom: ThreadMove = {
    task: from.task, title: from.title, at, by, kind,
    ...(why ? { why: clip(why, THREAD_ASK_MAX) } : {}), ...(thread.movedFrom ? { was: moveHops(thread.movedFrom) } : {}),
  };
  const prior = file.threads.find((t) => t.id === thread.id);
  let next: OrgThread;
  if (prior && !movedAway(prior)) {
    // A copy already here (a move retried after a crash): it keeps everything written here, his
    // close of it included, and gains what the source has that it lacks.
    const merged = mergeMovedCopy(prior, rest);
    next = { ...merged, movedFrom, ...(prior.closed ? { state: prior.state } : {}) };
  } else next = { ...rest, updatedAt: at, movedFrom, ...(closed && !thread.movedTo ? { closed } : {}) };
  const others = file.threads.filter((t) => t.id !== thread.id);
  return { file: { ...file, threads: prune([...others, next], at) }, thread: next, ...(prior ? { prior } : {}) };
}

/** An earlier move, as the next one keeps it: the last few (each Undo gives one back). Pure. */
function moveHops(m: ThreadMove, left = 4): ThreadMove {
  const { was, ...rest } = m;
  return { ...rest, ...(was && left > 1 ? { was: moveHops(was, left - 1) } : {}) };
}

/** The move that brought a thread to node `here`, once an Undo has it back there: one that says it came from there is over. Pure. */
export function moveStands(m: ThreadMove | undefined, here: string): { movedFrom?: ThreadMove } {
  while (m && m.task === here) m = m.was;
  return m ? { movedFrom: m } : {};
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
  /** It takes such a change back (thread-change-undo.ts): nothing is recorded to undo. */
  undoes?: true;
}

/** The message with its join mark off, and the rule that placed it (`home`) with it: every door that takes the mark off (a split, the line kept apart, the status answer). Pure. */
export function withoutJoin<M extends Pick<ThreadMessage, 'joined' | 'home'>>(m: M): Omit<M, 'joined' | 'home'> {
  const { joined: _j, home: _h, ...rest } = m;
  return rest;
}

/**
 * `cur` without the messages `going` (a split, a merge taken back): a thread keeps at least one
 * message or its first post, and its known mark stays on what is left, on the message before the
 * ones taken out, or goes with them. Throws `last_message`. Pure.
 */
export function withoutMessages(cur: OrgThread, going: ReadonlySet<string>, by: ThreadWriter, at: string): OrgThread {
  const left = cur.messages.filter((m) => !going.has(m.id));
  if (!left.length && !cur.opener) throw new ThreadError('last_message', 409, 'A thread keeps at least one message; this one is already its own thread.');
  const from: OrgThread = { ...cur, messages: left, updatedAt: at, by };
  // The node's mark is of that one answer: it goes with it, never back onto one he never went on from.
  if (from.known && from.known.by !== 'human' && going.has(from.known.through)) delete from.known;
  else if (from.known?.through && going.has(from.known.through)) {
    const i = cur.messages.findIndex((m) => m.id === from.known!.through);
    const prev = cur.messages.slice(0, i).reverse().find((m) => !going.has(m.id));
    if (prev) from.known = { ...from.known, through: prev.id }; else delete from.known;
  }
  return from;
}

/**
 * Take one message out of a thread into a thread of its own (a wrong merge undone).
 * `closedFrom`: the source closed with this split (nothing was left open on it).
 */
export function splitThreadMessage(file: ThreadsFile, threadId: string, messageId: string, by: ThreadWriter, at: string, newId?: string, lang: LetterLang = 'en', opts: SplitOptions = {}): { file: ThreadsFile; thread: OrgThread; from: OrgThread; closedFrom: boolean; undo?: boolean } {
  file = stampLegacyReplyAt(file);
  const found = find(file, threadId);
  const was = preserveReaction(found);
  if (!was.messages.some((m) => m.id === messageId)) throw new ThreadError('no_message', 404, `No message ${messageId} in thread ${threadId}.`);
  const going = new Set([messageId, ...(opts.along ?? []).filter((id) => was.messages.some((m) => m.id === id))]);
  // An answer that others of his here share is this thread's: an agent that takes one of them elsewhere leaves it (answer-comes-off.ts). His own Branch out keeps what he saw.
  const cur = by === 'human' ? was : sharedAnswerStays(was, going, by, at);
  const msg = cur.messages.find((m) => m.id === messageId)!;
  const from = withoutMessages(cur, going, by, at);
  // The first message names a thread Walnut titled: it follows the message that is now first.
  if (!from.titled && from.messages.length) from.title = fallbackTitle(from.messages[0].text, lang);
  // Out on its own, the question whether it belongs there is answered, and where it came from is its own thread now.
  const { mergedFrom, mergedAt: _mergedAt, ...moved } = withoutJoin(msg);
  const first = hisMessageThread(moved, { id: newId, title: fallbackTitle(msg.text, lang), createdAt: msg.at, updatedAt: at, by }, { split: at });
  const rest = cur.messages.filter((m) => m.id !== messageId && going.has(m.id)).map(withoutJoin);
  // The last message of a merged thread takes that thread's id and title along (OrgThread.was, wasBy): they name the thread its words are in.
  const left = new Set(from.messages.map((m) => m.mergedFrom));
  const origins = new Set(cur.messages.filter((m) => going.has(m.id) && m.mergedFrom && !left.has(m.mergedFrom)).map((m) => m.mergedFrom!));
  const ids = wasSplit(from, origins);
  const thread: OrgThread = { ...first, ...ids.out, ...(rest.length ? { messages: [first.messages[0]!, ...rest].sort((a, b) => a.at.localeCompare(b.at)) } : {}) };
  const settled = opts.keepOpen ? ids.kept : ackReaction(ids.kept, by, at);
  // What an Undo puts back (thread-undoable.ts): the thread the words came from, by its title as he knew it.
  const marks = Object.fromEntries(Object.entries(mergeMarks(cur.messages.filter((m) => going.has(m.id)))).filter(([, m]) => Object.keys(m).length));
  const homes = Object.fromEntries(cur.messages.flatMap((m) => { const id = going.has(m.id) ? homeOf(file, cur, m) : threadId; return id === threadId ? [] : [[m.id, id] as const]; }));
  const splitFrom: TakenFrom = {
    id: threadId, title: cur.title, at, by, on: file.taskId, messages: [...going], ...(!cur.closed && settled.closed ? { closed: true } : {}), ...(Object.keys(marks).length ? { marks } : {}),
    ...(Object.keys(homes).length ? { homes } : {}), ...(cur.known && going.has(cur.known.through) ? { known: cur.known } : {}),
  };
  const out: OrgThread = opts.undoes ? thread : { ...thread, splitFrom };
  return {
    file: { ...file, threads: [...file.threads.map((t) => (t.id === threadId ? settled : t)), out] },
    thread: out, from: settled, closedFrom: !cur.closed && !!settled.closed,
    // A message a merge brought in, taken back out alone: the merge is undone (ThreadMessage.mergedFrom).
    undo: !!mergedFrom && going.size === 1,
  };
}

/** The ids of `out` taken off `t` (`kept`), and the fields that put them on the thread their messages went to. Pure. */
function wasSplit(t: OrgThread, out: ReadonlySet<string>): { kept: OrgThread; out: Pick<OrgThread, 'was' | 'wasBy'> } {
  const goes = (t.was ?? []).filter((id) => out.has(id));
  if (!goes.length) return { kept: t, out: {} };
  const part = (ids: readonly string[]): Pick<OrgThread, 'was' | 'wasBy'> => {
    const by = Object.entries(t.wasBy ?? {}).filter(([id]) => ids.includes(id));
    return { ...(ids.length ? { was: [...ids] } : {}), ...(by.length ? { wasBy: Object.fromEntries(by) } : {}) };
  };
  const { was, wasBy: _by, ...rest } = t;
  return { kept: { ...rest, ...part(was!.filter((id) => !out.has(id))) }, out: part(goes) };
}

/**
 * Take one message out of a thread straight into another open thread (thread_split with
 * merge_into): the split and the merge in one write, so nothing is written when either refuses
 * (the target closed, the message the source's only one). Answers the target as it is now.
 */
export function splitMessageInto(file: ThreadsFile, threadId: string, messageId: string, intoId: string, by: ThreadWriter, at: string, lang: LetterLang = 'en', opts: SplitOptions = {}): { file: ThreadsFile; thread: OrgThread; from: OrgThread; closedFrom: boolean } {
  if (intoId === threadId) throw new ThreadError('same_thread', 400, `The message is already in ${threadId}: name another open thread as merge_into.`);
  const split = splitThreadMessage(file, threadId, messageId, by, at, undefined, lang, opts);
  // The thread the split made in this write leaves no record: it never stood on its own.
  const merged = mergeThreads(split.file, split.thread.id, intoId, by, at, { record: false, ...(opts.replyTurn ? { replyTurn: opts.replyTurn } : {}) });
  const before = find(split.file, intoId);
  // The thread it was carried in never stood on its own: no id of it names this one, only those of merged threads that came along.
  const { was, wasBy, ...rest } = merged.thread;
  const ids = (was ?? []).filter((id) => id !== split.thread.id);
  const byId = Object.fromEntries(Object.entries(wasBy ?? {}).filter(([id]) => id !== split.thread.id));
  const taken: OrgThread = { ...rest, ...(ids.length ? { was: ids } : {}), ...(Object.keys(byId).length ? { wasBy: byId } : {}) };
  // What it changed of this thread, for its Undo (thread-kept-fields.ts).
  const into = changedFields(before, taken);
  const thread: OrgThread = { ...taken, tookIn: [{ ...split.thread.splitFrom!, ...(Object.keys(into).length ? asStored(into) : {}) }, ...(merged.thread.tookIn ?? [])].slice(0, TOOK_IN_MAX) };
  return { file: { ...merged.file, threads: merged.file.threads.map((t) => (t.id === intoId ? thread : t)) }, thread, from: split.from, closedFrom: split.closedFrom };
}
/** How many of the messages' moves into one thread it remembers for their Undo. */
const TOOK_IN_MAX = 5;

export interface OpenThreadInput {
  title: string;
  /** Its first message, an ordinary one; a caller with only a summary (`reply`) gives that. */
  text: string;
  from: ThreadSource;
  /** The Request its first message starts (request-place.ts): what is wanted, and why in one line. */
  request?: { title: string; about?: string };
  /** The thread in one line (OrgThread.latest). */
  tldr?: string;
  ref?: string;
  /** Asks of the writer's task this one replaces (thread-supersede.ts). */
  supersedes?: string[];
  /** Why it opens beside another thread. */
  separate_reason?: string;
  state?: ThreadState;
  tasks?: string[];
  id?: string;
  /** With state needs (the default): which of the user's kinds this is (stored: OrgThread.userKind), and why (user-kind.ts; never stored). */
  user_kind?: string;
  user_kind_why?: string;
  /** With user_kind: the user's earlier words the reason rests on, and what they were about (user-kind.ts). Never stored. */
  user_kind_words?: string;
  user_kind_about?: string;
  /** With Threads off, where the call asks by a letter: why it is another decision than the one refused (same-ask-tree.ts). Never stored. */
  same_ask_reason?: string;
  /** With state needs: the choices he picks from (thread-options.ts). */
  options?: unknown;
  /** The card's summary (as thread_update's reply); with none, a needs thread opened by an agent shows its opener as the summary. The store keeps the two as one message: thread-one-body.ts. */
  reply?: string;
  /** threads_explicit_open: what he asked and why (OrgThread.description; thread-label-check.ts). */
  description?: string;
  /** With a description copied off another thread of his: whose words it is (OrgThread.descriptionBy). */
  description_by?: 'human';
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
}

/** A thread's options from a write, or a ThreadError naming what is wrong with them. */
function optionsOf(raw: unknown): AskOption[] {
  try { return threadOptionsOf(raw); } catch (err) {
    if (err instanceof AskOptionsError) throw new ThreadError('bad_input', 400, err.message);
    throw err;
  }
}

/** The node opens a thread itself (thread_create): its title, TLDR and description say what it is, and its first message is one like any other. */
export function openThread(file: ThreadsFile, input: OpenThreadInput, by: ThreadWriter, at: string, source?: ThreadTextSource): { file: ThreadsFile; thread: OrgThread } {
  if (typeof input.title !== 'string' || !input.title.trim()) throw new ThreadError('bad_input', 400, 'title must be a few words.');
  const text = [input.text, input.tldr, input.description].find((x) => isStr(x) && x.trim());
  if (!text) throw new ThreadError('bad_input', 400, 'text (what reached you, for him) is required, or reply (the card\'s summary).');
  if (!THREAD_SOURCES.includes(input.from)) throw new ThreadError('bad_input', 400, `from must be one of ${THREAD_SOURCES.join(', ')}.`);
  if (input.state !== undefined && !THREAD_STATES.includes(input.state)) throw new ThreadError('bad_input', 400, `state must be one of ${THREAD_STATES.join(', ')}.`);
  const quiet = isStr(input.quiet_summary) && input.quiet_summary.trim() ? clip(input.quiet_summary, THREAD_ANSWER_MAX) : undefined;
  if (quiet && input.state !== undefined && input.state !== 'pending') throw new ThreadError('bad_input', 400, 'A quiet thread opens pending.');
  const options = optionsOf(input.options);
  if (!quiet && waitsOnUser(input.state ?? 'needs')) {
    checkHandedToUser(by, input, [input.title, input.ask, text].filter(isStr).join('\n'));
  }
  if (options.length && !waitsOnUser(input.state ?? 'needs')) throw new ThreadError('bad_input', 400, 'options go with needs you: he picks one while it waits on him.');
  const tasks = taskList(input.tasks ?? []);
  // The first post's writer: its verified session (never one the input names), none for the user.
  const s = by === 'human' ? undefined : verifiedSource(source);
  const kind = !quiet && by !== 'human' && waitsOnUser(input.state ?? 'needs') ? kindNamed(input) : undefined;
  const thread: OrgThread = {
    // An id given (a decision's own, a host's for a thread opened there) that another thread has is not used twice.
    id: input.id && THREAD_ID_RE.test(input.id) && !file.threads.some((t) => t.id === input.id) ? input.id : newThreadId(),
    title: clip(credentialFreeTitle(input.title, text), THREAD_TITLE_MAX), titled: true, state: quiet ? 'pending' : input.state ?? 'needs', messages: [],
    opener: {
      text: clip(text, THREAD_ANSWER_MAX), at, from: input.from, by,
      ...(input.ref?.trim() ? { ref: clip(input.ref, THREAD_TITLE_MAX) } : {}),
      ...(input.request ? { asks: writtenTitleWithoutCredentials(input.request.title), ...(input.request.about ? { asksAbout: writtenTitleWithoutCredentials(input.request.about) } : {}) } : {}),
      ...(s ? { sid: s.sid, ...(s.host ? { host: s.host } : {}) } : {}),
    },
    createdAt: at, updatedAt: at, by, ...(tasks.length ? { tasks } : {}), ...(options.length ? { options } : {}), ...(kind ? { userKind: kind } : {}),
    ...(!quiet && by !== 'human' && (input.state ?? 'needs') === 'needs' ? { needsAt: at } : {}),
    ...(!quiet && waitsOnUser(input.state ?? 'needs') && isStr(input.ask) && input.ask.trim() ? { ask: clip(input.ask, THREAD_ASK_MAX) } : {}),
  };
  if (quiet) { setReply(thread, quiet, by, source); thread.replyAt = at; }
  else if (isStr(input.reply) && input.reply.trim()) { setReply(thread, input.reply.trim(), by, source); thread.replyAt = at; }
  if (isStr(input.tldr)) applyLatest(thread, thread, input.tldr, at);
  if (isStr(input.description)) applyDescription(thread, input.description);
  if (input.description_by && thread.description) thread.descriptionBy = input.description_by;
  return { file: { ...file, threads: prune([...file.threads, thread], at) }, thread };
}

/** Walnut woke the node about these threads' overdue stretches (thread-recheck.ts). Moves no clock. */
export function markRechecked(file: ThreadsFile, marks: ReadonlyMap<string, ThreadRecheck>): ThreadsFile {
  if (!marks.size) return file;
  return { ...file, threads: file.threads.map((t) => { const r = marks.get(t.id); return r ? { ...t, recheck: r } : t; }) };
}

/** What his Snooze of `t` at `at` keeps for its Undo: the snooze that still runs then. Pure. */
function snoozeOver(t: OrgThread, at: string): Pick<ThreadSnoozed, 'over'> {
  if (!t.snoozed || t.snoozed.ended || t.snoozed.until <= at || newsSince(t, t.snoozed)) return {};
  const { over: _over, ...s } = t.snoozed;
  return { over: s };
}

/** The snooze standing on `t` is his, and the one his Undo names by its time. Pure. */
const undoesSnooze = (t: OrgThread, until: string): boolean => t.snoozed?.by === 'human' && Date.parse(t.snoozed.until) === Date.parse(until);

/** `next` with his Snooze taken back: the one before it where its time is still to come, else none. */
function undoneSnooze(next: OrgThread, at: string): void {
  const over = next.snoozed?.over;
  if (over && over.until > at) next.snoozed = over; else delete next.snoozed;
}

/** A snooze he set on `t` still runs at `at`. Pure. */
export function hisSnoozeRuns(t: OrgThread, at: string): boolean {
  const s = t.snoozed;
  return s?.by === 'human' && !s.ended && s.until > at && !newsSince(t, s);
}

/** The snooze of a merged thread: of the two that still run at `at`, his own first, else the nearer, set anew by the merge so what it brought in is no news that ends it. Pure. */
function mergedSnooze(into: OrgThread, from: OrgThread, at: string): ThreadSnoozed | undefined {
  const s = [into, from].filter((t) => t.snoozed && !t.snoozed.ended && t.snoozed.until > at && !newsSince(t, t.snoozed)).map((t) => t.snoozed!)
    .sort((a, b) => Number(b.by === 'human') - Number(a.by === 'human') || a.until.localeCompare(b.until))[0];
  return s && { ...s, at };
}

/** These snoozes' time came and was dealt with (thread-snooze-wake.ts); one set anew since keeps nothing of it. Pure. */
export function markSnoozesEnded(file: ThreadsFile, ended: ReadonlyArray<{ id: string; until: string }>, mark: NonNullable<ThreadSnoozed['ended']>): ThreadsFile {
  const until = new Map(ended.map((e) => [e.id, e.until]));
  return { ...file, threads: file.threads.map((t) => (t.snoozed && t.snoozed.until === until.get(t.id) ? { ...t, snoozed: { ...t.snoozed, ended: mark } } : t)) };
}

/** The snoozes `next` answers for a thread put in place of its own; undefined leaves it. Pure. */
export function putSnoozes(file: ThreadsFile, next: (t: OrgThread) => ThreadSnoozed | undefined): ThreadsFile {
  const threads = file.threads.map((t) => { const s = next(t); return s && s !== t.snoozed ? { ...t, snoozed: s } : t; });
  return threads.some((t, i) => t !== file.threads[i]) ? { ...file, threads } : file;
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
    // Nor one that came back (a merge or a move taken back): he was asked before it went.
    if (prev && (prev.mergedInto || prev.movedTo)) return false;
    // A thread that moved in with its work is no new entry: its buzz, if any, came with it.
    if (t.movedFrom && !prev && t.updatedAt === t.movedFrom.at) return false;
    return !prev || !!prev.closed || prev.state !== 'needs';
  });
}
