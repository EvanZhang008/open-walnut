/**
 * A thread's message, its answer, its delivery to the owner's session, and who writes a change
 * (threads-model.ts and thread-answer-write.ts hold the rules and re-export
 * them). Types and their plain constants only.
 */
import type { Reaction } from '../../lib/card-react.js';
import type { ThreadAnswerOff } from './thread-answer-off.js';
import type { ReplyCardMessageFields } from './thread-reply-fields.js';
import type { Repick } from './thread-repick.js';
import type { RequestFields } from './thread-requests.js';
import type { AskOption } from '../user-status.js';
import type { ThreadSnoozed } from './thread-types.js';
import type { ThreadState } from './threads-model-facts.js';
import type { ThreadVia } from './thread-row-words.js';
import type { UserKind } from './user-kind.js';
import type { WhichMessage } from './which-message.js';

/** Who made a change: the user, or a task's session. */
export type ThreadWriter = 'human' | 'agent' | `task:${string}`;

/**
 * Which rule once placed his message on the matter's thread (ThreadMessage.home; the experiment
 * threads_matter_home, removed 2026-12-19): read on old data and dropped when unknown (normalizeMessage).
 */
export type MatterHome = 'quote' | 'recent';

export interface ThreadMessage extends ReplyCardMessageFields, RequestFields {
  id: string;
  at: string;
  /** The user's words as he sent them (attachment headers taken off), up to THREAD_ANSWER_MAX. */
  text: string;
  /** They were longer and are cut here (threads-model.ts hisWordsKept), as an answer's `clipped`: his chat holds them whole. Additive: an older release keeps it unread. */
  clipped?: true;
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
   * Which rule once filed it on the matter's thread (the experiment threads_matter_home, removed
   * 2026-12-19): his quote of the node's words there, or his previous message. Always beside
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
   * When that merge brought it here. His Acknowledge, his later message and the known mark on this card
   * read only what stood on it then: one made before this never read this message's answer
   * (choice-card-at.ts joinedCardAt). Taken off with `mergedFrom`. Absent on a merge made before
   * 2026-12-24: read as it was. An older release keeps it as it is.
   */
  mergedAt?: string;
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
   * With `replyTo`: his send named that reply, by its id (FileMessageInput.reReply), so it is what he typed on. Absent, it is
   * what Walnut took his words for a reply to (thread-message-numbers.ts boxTarget), or a row from before 2026-12-27, which
   * may be either: no box is chosen by it (same-question.ts typedAt). Additive: an older release keeps it unread.
   */
  pressedReply?: true;
  /**
   * The question that stands in the box he answered, by its id: a button of a question the card only keeps open sends the message that asked it and no
   * id, so this alone says which question his message is to. Absent on one an older Walnut stored, which is read as it was then.
   */
  boxAsk?: string;
  /**
   * How far the card before him went when he wrote or pressed this: the time the server filed the newest message it drew (box-ref.ts
   * BoxRef.drewTo), and which of them had not been on his screen (box-ref.ts drewLess). These, and what was filed after it, are his to
   * read (request-replied.ts hadBefore). Absent (the phone, a page from before,
   * words typed in no card): what stood there at `at` counts as seen. Additive: an older release keeps it unread.
   */
  drewTo?: string;
  /**
   * Beside `reReplies` NO_REPLY (box-ref.ts): when the chat card he pressed Reply on was written, the time of its row.
   * That card's words are no whole reply of the thread (an earlier part of one, or words it holds no more), so no reply
   * names the card, and this does: his words stand under it after a reload too (web chat-card-reply-model.ts
   * sentRepliesOf). It reads nothing. Additive: an older build keeps it unread.
   */
  fromCard?: string;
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
   * Its first line is one of the choices the decision showed him (a press, thread-return.ts
   * picksChoice), written with threads_answer_before_ask on: the choices leave the card with his
   * reply, so nothing later could tell his pick from a question. Added 2026-12-23; the release before ignores it.
   */
  picked?: true;
  /**
   * His words from the chat, on a card whose decision waited on him, that the agent has not said answer it: his message
   * there, which ends no question (asked-answer.ts, the one that sets it and takes it off). Added 2026-12-27: a message
   * filed before has none and reads as it did; an older release ignores it.
   */
  beside?: true;
  /**
   * His chat words the agent said answer a decision: it quoted them (asked-answer.ts, its one writer). Which decision, and
   * the choice the quoted words are, `answers` and `onQuestion` say, as for a press. Added 2026-12-27; an older release ignores it.
   */
  quoted?: true;
  /**
   * The decision these words ended when they were filed, its choices leaving the thread with them: what his
   * take-back of them, before anything read them, puts back (thread-take-back.ts). Additive: an older release keeps it unread.
   */
  took?: TookDecision;
  /**
   * The question he had before him in the place he wrote these words, recorded once as they are filed (fileMessage): where
   * they belong (same-question.ts placeOf) and which question they answered (answeredAsk), never read off the thread later.
   * `took` is no such record: on a card that showed its task's question it holds an older decision's id. Empty: none was
   * open. Absent on a row from before 2026-12-26, which reads as it did. Additive: an older release keeps it unread.
   */
  onQuestion?: OnQuestion;
  /** His pick on a decision, changed by these words: what it was (thread-repick.ts). Additive: an older release keeps it unread. */
  repick?: Repick;
  /**
   * His act on an answered card, decided once when it was filed (fileMessage): his Acknowledge of a decision, or
   * a thanks or a receipt as an older release filed it, never a new request. Every reader of the act
   * reads this mark (actMarked), never his words again (tests/core/org/settle-seen-act-guard.test.ts).
   * Additive: absent on data written before it and on every message filed before this was the rule, which
   * read as before; an older release keeps it and never reads it.
   */
  act?: true;
  /**
   * It asked for nothing (thanks, half a sentence), as the agent said with its emoji on it (message-reactions.ts) or a list named
   * it (thread-answered-list.ts): it asks no answer (thread-answer-facts.ts asksAnswer), and that is all. `act` is not it: that one
   * also lets the thread close by itself. Who marked it and when; `true` on one marked before 2026-12-29. An older release keeps
   * `true` unread and drops the other: it reads the words then.
   */
  asksNothing?: true | { by: string; at: string };
  /**
   * The emoji the agent put on it in place of words that only say it was received (message-reactions.ts): drawn beside it,
   * nothing to read, and no answer. Additive: an older release keeps it unread.
   */
  reactions?: Reaction[];
  /**
   * The card was done, or put aside with its time, when this message made it the agent's turn. An emoji that says he is owed nothing puts
   * that back (message-reactions.ts); a state anyone writes after it takes the record off (threads-model.ts). Additive: an older release keeps it unread.
   */
  cardWas?: { state: ThreadState; snoozed?: ThreadSnoozed };
  /** A turn that read it ended, and its line or its emoji left it waiting: only words above a line answer it since, never a later turn's words in the chat (message-needs-line.ts). Additive: an older release keeps it unread. */
  needsLine?: true;
  /**
   * Only an answer in its own Request stands for it (request-groups.ts answerStands): written on every message of his filed
   * while threads_request_response is on, so one stored before that rule reads as it did, until an answer comes while it still
   * waits: that write gives it the mark (unnamed-answer.ts keepAsWaited). An older release keeps it unread.
   */
  ownAnswer?: true;
  /**
   * When words of the node's left this one unanswered, though it had it before the turn that said them (unnamed-answer.ts
   * keepAsWaited): what he asks in the same Request after that is another question beside it, and an answer to the one is none to
   * the other. Those passed over by one write are one saying, until an answer names one of them alone, which writes it anew on the
   * others (namedAlone). Additive: absent, it is one with its Request, and an older release keeps it unread.
   */
  passedAt?: string;
}

/**
 * A decision as his words ended it (ThreadMessage.took): its question and choices, and which asking of it that was.
 * `state`: the thread showed the task's own question while it stood there; absent, it waited on him (needs).
 */
export interface TookDecision { state?: ThreadState; ask?: string; options?: AskOption[]; askId?: string; askIdByWords?: string; needsAt?: string; userKind?: UserKind }

/** How he gave a choice. */
export type PickBy = 'press' | 'typed';

/** A question he wrote on (ThreadMessage.onQuestion): its own id, or for one with none his message it stood under. `thanks`: he only thanked for it, which stands with it and answers nothing.
 * `named`: the send itself said which question it was, by its id or by quoting it (pressed-question.ts), so it is no guess from what the card asked by then; `pick`: the option he pressed, whatever words he sent with it. Both added 2026-12-27.
 * `several`: the option his words name is one that two questions waiting in the Request he typed in offer, so it is the pick of neither (request-replied.ts, 2026-12-28); an older release reads it as a pick.
 * `by`, with `pick`: the send said he pressed the option, or typed its label in the question's own field; none: it does not say, and nobody may tell his agent he did either (thread-pressed.ts). */
export interface OnQuestion { askId?: string; under?: string; thanks?: true; named?: true; pick?: string; by?: PickBy; several?: true }

/**
 * A reply's way to the owner's session (experiment threads_pop_up): `pending` (filed, not sent
 * yet: the session is gone or the wake is still gathering), `claimed` (in the session's queue as
 * `queued`), `delivered` (the session read it), `dropped` (the thread settled before it went), `sent` (it was in a
 * session's queue once and nothing more is known: a card a repair put back, thread-put-back.ts. Added 2027-01-02;
 * an older version shows it as sent and does nothing with it).
 */
export const DELIVERY_STATES = ['pending', 'claimed', 'delivered', 'dropped', 'sent'] as const;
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
  /**
   * An agent's reply that a stand-in wrote (a test run, a browser under automation with no session:
   * thread-caller.ts files it as `agent`): which one, as its send source (sessions/stand-in-client.ts
   * standInSourceOf). The reply goes after its request ended, so the queue row it rides takes this
   * (QueuedMessage.standIn): held for the end of a running turn, it is released as the stand-in's
   * send, never as a task's, which would reopen a finished task. Additive: older builds drop it.
   */
  standIn?: string;
  /** The words whole while they wait to be read, where the stored message holds them cut (`clipped`): what the session is sent. Gone once it read them, as its chat holds them then. Additive: an older build sends the cut ones. */
  whole?: string;
  /** Dropped because he took it back: from the queue before the task read it (thread-reply.ts markWithdrawn), or an answer it had read (`wasRead`). */
  withdrawn?: true;
  /** With `withdrawn`: the task had read it by then, and was told he took it back (sessions/answer-taken-back.ts). Additive: older builds say it was not read. */
  wasRead?: true;
  /** Delivered because the task read it in its own Threads before its queue row went: written by builds before 2026-12-01 only (a read no longer takes his row, thread-reply.ts repliesSeenByOwner). */
  read?: 'threads';
  /**
   * When the task read the thread whole (thread_get) while this reply was still on its way: a
   * reply it writes may answer it (thread-requests-edit.ts unreadByNode). It stays open and still goes as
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

export interface ThreadAnswer {
  /** Which stored message its words are, by id (which-message.ts). Added 2027-01-01; an older release keeps it unread, or leaves it out: the next write names it again. */
  whichMessage?: WhichMessage;
  /** The node's reply as its chat shows it (Markdown, its rich markup kept for the chat renderer). */
  text: string;
  at: string;
  /** The tasks the reply is about (its `<walnut-about>` line, or the history parse). */
  about?: string[];
  clipped?: boolean;
  /** Read from the letter's own thread (a letter note's answer, thread-answers.ts letterAnswerOf). */
  from?: 'letter';
  /**
   * Put here by the answered check (removed 2026-12-19 with threads_each_question): a model judged this
   * reply the answer to his question. Kept on old data and read as before; nothing writes it now. An
   * older build keeps the field (normalizeMessage spreads it) and reads the answer as before.
   */
  judged?: true;
  /**
   * The words of the reply above this thread's line (its part), filed under
   * each message of his its turn answered (reply-part-answers.ts), so each thread reads its own words,
   * never the whole reply that spoke for several. A whole reply read from the chat never goes over it
   * (fileAnswer). An older build keeps the field (normalizeMessage spreads it) and reads the answer
   * as before.
   */
  part?: true;
  /**
   * Beside `part` only: the part of a line that held the work (working, waiting), not its result
   * (thread-answer-facts.ts isInterim). Words that may fill it (mayFillHeld) take its place: a later
   * part, a summary that answers the thread, the answered check's `replace`; the chat's whole reply
   * never does. An older build keeps the field and reads the answer as before. Also on a whole reply
   * (no `part`) whose turn handed his request on (thread-handed-on.ts handOffHold).
   */
  interim?: true;
  /**
   * The answer under his act alone (ThreadMessage.act) that holds no new result
   * for him, so it needs no reaction of his to be seen (thread-settle.ts actAnswered): a part a done,
   * working or waiting line filed (reply-part-answers.ts partAnswer). An answered line's words never get it, nor
   * a whole reply with no line (rows of before 2026-12-27 may). An older build keeps the field unread.
   */
  forAct?: true;
  /**
   * Beside `interim` only: the reply handed his request on, to these tasks (thread-handed-on.ts;
   * empty when none is known): his card says the result is with them. Gone with the holding words once a result fills them.
   * An older build keeps the field unread.
   */
  handedTo?: string[];
  /**
   * Beside `handedTo` only: the reply requests the hand-off made (`rq-...`, session-requests.ts),
   * when it made one (a send or a start that expects a reply). Read back when a result is filed:
   * the request answered by that task, or settled by its completion, links the result to it
   * (thread-handed-result.ts). An older build keeps the field unread.
   */
  handedAsks?: string[];
  /**
   * Beside `handedAsks` only: those requests were found in the request records for a row written
   * before that field (thread-handed-settle.ts requestsOfRow), not recorded by the hand-off itself.
   * A settle of a found request before the row was written answers nothing; a recorded one counts
   * whenever (thread-answer-facts.ts recordedAsks). An older build keeps the field unread.
   */
  handedAsksFound?: true;
  /**
   * Beside `handedTo` only: when every reply request of the hand-off (`handedAsks`, recorded by the
   * hand-off or found for an older row: `handedAsksFound`) was settled by the task it went to,
   * answered or completed: the latest of those settles, read from the request records
   * (thread-handed-settle.ts settleHandedHolds). Never earlier than the row for found requests. A
   * result written at or after it, and after the row, answers the question (thread-answer-facts.ts
   * resultOfHandOff). An older build keeps the field unread.
   */
  handedSettledAt?: string;
  /**
   * On a result only: the hand-off requests it is the result of, each answered by its task (or
   * settled by its completion) within the turn that wrote it (thread-handed-result.ts withResultOf).
   * Held words that made one of them are answered by it (thread-answer-facts.ts handedResultIn).
   * Absent on every other answer. An older build keeps the field unread.
   */
  resultOfAsks?: string[];
  /**
   * The session whose words these are: the transcript they were read from, or the letter turn's
   * recorded writer. Absent = not recorded (an answer kept before 2026-11-07, or a letter turn with
   * no writer on it): a path in it opens nowhere until the user picks a machine.
   */
  sid?: string;
  /** That session's host as Walnut read it then ('__local__' = the primary). */
  host?: string;
  /**
   * When this leader filed it (its own clock; fileAnswer's `filedAt`): `at` is the transcript row's time
   * on the node's host, which can be long before the answer reached his card (a late attach: a turn's
   * words filed at its end, a host link that was down, a background read) or skewed. The later of
   * the two counts (thread-view.ts seenFrom), so a message of his sent before the answer
   * was on his card never reads it (2026-12-05 review, S1). Kept when the same answer is filed again;
   * a replacement gets its own. Absent (an answer filed before it, or by a pure caller that states no
   * time): `at` alone, as before. An older build keeps the field unread (normalizeMessage spreads it).
   */
  filedAt?: string;
  /**
   * A whole reply read from the chat (thread-answers.ts): the id of the chat message it is (the
   * transcript's message id, the one its text deltas carried), so a turn's end tells its own message
   * from an earlier turn's (earlierTurnAnswer; review 2026-12-05, M2 round 2, R2-1). Absent on an
   * answer filed before it, and on a part. An older build keeps the field unread (normalizeMessage
   * spreads it).
   */
  msgId?: string;
}

/**
 * Who wrote a piece of a thread (its summary, its first post), as Walnut verified it: the caller's
 * own session record behind `x-walnut-caller-sid`, never a sid or host from a request body
 * (2026-11-07: a summary's path opened on the node's current machine, not the writer's).
 */
export interface ThreadTextSource {
  sid: string;
  /** '__local__' = the primary. */
  host?: string;
}

/** The readable version kept on a request's head (RequestFields.readable). */
export interface ReadableVersion {
  title: string;
  summary: string;
  /** The language it is written in, as the setting names it ("Chinese"), else "his own". */
  lang: string;
  at: string;
  /** A mark of the words it was made from (thread-requests.ts answerMark's hash): new words of the request make it again. */
  of: string;
}
