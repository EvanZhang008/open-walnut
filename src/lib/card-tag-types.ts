/**
 * The types of the card line reader (card-tag.ts, which re-exports each): how a reply's lines are read, one line
 * as read, and what a reply's read holds. Moved out of card-tag.ts to keep it under 500 lines.
 */
import type { CardState, CARD_DECISIONS } from './card-tag.js';
import type { PairCarry } from './card-pairs.js';
import type { CardReact } from './card-react.js';

/**
 * How a reply's lines are read. `under`: threads_layers is on, so a line may hang its thread under
 * another (the server says; a page reading lines only to hide them says yes). `reply`:
 * the reply is the card (Threads are on), so a line is read wherever it stands, carries its part of the reply,
 * and may give `latest`.
 */
import type { PartKind } from './card-line-words.js';
export interface CardReadOptions {
  under?: boolean; reply?: boolean;
  /** A line may say which requests it continues and which answer it replaces. */
  said?: boolean;
  /** threads_request_response is on: a line may say what his newest message there asks: a question of his again, a follow-up to one, and the question in one plain line. */
  request?: boolean;
  /** threads_followup_joins is on: a line's under may carry apart, why a separate piece of work hangs there (core/org/thread-followup-joins.ts). */
  underApart?: boolean;
  /**
   * A merge line standing in its target's open words closes that pair when no later line of the target does
   * (card-pairs.ts). The server's readers and CARD_SHOW_READ; the live card only with the phone's port of it.
   */
  mergeCloses?: boolean;
  /**
   * A merge line may carry the reply's state there (answered, or needs with its decision on the thread it joins), latest
   * and title (card-merge-line.ts). The server's readers and CARD_SHOW_READ; the live card only with the phone's port of it.
   */
  mergeRides?: boolean;
  /**
   * A line with a wrong part is refused whole, as before 2026-12-30, in place of being read without that part (`CardRead.left`): the live
   * card only, until the phone's port of it (ios-native CardLineCheck.swift) leaves parts out too, so both draw the same while a turn streams.
   * Words right above the lines of two cards are both lines' there too, until that port reads them as the turn's end does (card-merge-line.ts sharedRuns).
   */
  wholeLine?: boolean;
  /** With `reply`: what the turn's earlier messages left open (card-pairs.ts), and whether this is its last (card-turn.ts readCardTurn). */
  carry?: PairCarry; last?: boolean;
}

/** What a line names of his by a message's id (tm-...) where a number may stand: continues, replaces, same, follows, request. */
export interface NamedById { continues?: string[]; replaces?: { id: string; name?: string }; same?: string[]; follows?: string[]; request?: string }

/** One card line, read. `state` is absent only with `merge` (a merge line's state="answered" is read as the merge alone). */
export interface CardTag {
  thread: string;
  state?: CardState;
  /** With waiting or `aside`: when the wait ends, as written ("4h", an ISO time). */
  until?: string;
  /** A wip or snoozed line that said needs="nothing": its words only tell how the work goes. Without it they are his to read (core/org/reply-said.ts onlyTold). */
  nothing?: true;
  /** With `update`: the line said snoozed, not wip, so its thread waits once he has read these words. */
  aside?: true;
  title?: string;
  summary?: string;
  /** The open thread this one joins. */
  merge?: string;
  /** He reacted to the earlier answer in his own words. */
  seen?: boolean;
  /** owed="yes": what he asked there still waits, so the line takes no words from elsewhere in the turn (card-turn.ts endsOnWords). */
  owed?: true;
  /** Set by the turn's end only (core/org/turn-arrivals.ts): the id of the newest message of his these words could read ('': none), where another came before the last line of their card. They answer nothing he wrote after it. */
  asked?: string;
  /** The line puts an emoji on his message (card-react.ts). With `owed` it is a receipt (isReceipt): the words above it stay in the chat, and the card shows the emoji and that the work goes on. */
  emoji?: true;
  /** covers="yes" on a decision: its words hold all he has not read of its Request, so those messages go (core/org/ask-beside-reply.ts). */
  covers?: boolean;
  /** supersedes="ask-...; ask-..." on a decision: the questions of its card it replaces, by their ids, as thread_update's `supersedes` (threads-store.ts). */
  supersedes?: string[];
  /** With needs: what he decides, the choices (the recommended one first), which of his kinds it is and why. */
  ask?: string;
  /** The line held no ask= of its own (card-tag.ts): its `ask` is its latest= or title= (lib/card-question.ts namesNoQuestion reads this, never the texts). */
  noAsk?: true;
  options?: string[];
  kind?: string;
  why?: string;
  /** With needs, after his message on the thread: what was done about it. */
  since?: string;
  /** With needs on a thread that asked before: the same decision again, or a new one. */
  decision?: (typeof CARD_DECISIONS)[number];
  /** decision="ask-...": the task's decision this line asks, named (decision reads "same"; org/ask-alike.ts). */
  decisionId?: string;
  /** His own words, quoted: on a thread whose decision waits, his answer to it; with done, his ask to close the thread; with merge, his ask to combine. */
  words?: string;
  /** With `words`: the id of the decision they answer, where several wait on the thread (decision="..."). */
  answersId?: string;
  /** It said "done" with words that answer the thread's decision: a reply there, whose card stays open (org/answer-said.ts toAnswer). */
  keptOpen?: true;
  /** Why the thread his message opened is another subject than the open ones (org/thread-for-now.ts). */
  apart?: string;
  /** The open thread this one is a separate question of: it hangs under it (threads_layers, org/thread-under.ts). */
  under?: string;
  /** One short line of what is newest on it (lib/thread-latest.ts). */
  latest?: string;
  /** With CardReadOptions `said`: the line said state="update" (news for him, the work goes on); `state` is working. */
  update?: true;
  /** His messages the line names by their own ids, by attribute, until the card is known (core/org/request-by-id.ts). */
  byId?: NamedById;
  /** With CardReadOptions `said`: the numbers of his requests this reply is for, as written (the newest is its place). */
  continues?: number[];
  /** Its words are for a message of his that stands on another thread (org/reply-card-named-chat.ts): an update here, the answer to none of his. Never read off a line. */
  elsewhere?: true;
  /** With CardReadOptions `said`: the request whose answer this reply corrects, and the reply it names there, if any. */
  replaces?: { req: number; name?: string };
  /** `continues` was written as request="#57" (core/org/request-place.ts requestLines). */
  viaRequest?: true;
  /** His new message of the turn, which no line takes, goes in the Request of this number, and waits there. Never read off a line. */
  alongTo?: number;
  /** A line of no words that names several: the answer one of them has is for the others too (core/org/answers-too.ts). Never read off a line. */
  answersToo?: readonly number[];
  /** With CardReadOptions `request`: his messages his newest one there asks the same question as, by number; empty, that grouping is taken off. */
  same?: number[];
  /** With `request`: the message of his his newest one there goes on from, by number; empty, it goes on from none. */
  follows?: number[];
  /** With `request`: what his newest message there asks, in one plain line of the agent's (ASKS_MAX). */
  asks?: string;
  /** With `request`: the Request this line's title and description are for: "new", the one of his newest message there, or the one a message of his is in, by number (0: written in no form this reads). */
  request?: 'new' | number;
  /** That Request's title and description (card-said-places.ts requestTitled). An untitled thread takes the title too. */
  requestTitle?: string;
  requestAbout?: string;
  /**
   * Read with CardReadOptions `reply` only: the reply's text this line stands under, raw (card lines
   * out, trimmed; the server takes its other internal lines out: core/org/reply-part.ts). '' for a
   * line with no words above it.
   */
  part?: string;
  /**
   * Set by core/org/turn-words.ts joined only: the turn's words for this thread, joined across its
   * messages, were this many characters and `part` holds them cut to the card's cap (the newest whole).
   */
  turnTotal?: number;
  /**
   * Set by core/org/turn-words.ts cardsWithWords only: what the turn's earlier lines of this thread said for other Requests
   * than this line's, each with its own words and the Request it names. Each is a reply of its own there.
   */
  also?: CardTag[];
  /** Set by the turn's end only (core/org/thread-requests-also.ts ownPlaces, turn-arrivals.ts): the line named no Request, `continues` is where Walnut keeps its words. */
  kept?: true;
  /** Set by core/org/turn-words.ts cardsWithWords only, on a close that ends what earlier lines of its thread said this turn: this line's words, theirs too, are filed with it. */
  close?: 'files';
  /**
   * Set by core/org/turn-words.ts cardsWithWords only: the state of the close or decision line (done, needs) whose words
   * this line with no state carries to the thread his message is on after its thread's merge. Those words keep
   * that line's reading (a result, or a question to him), never a hand-off's holding words. Absent for a merge line's words.
   */
  carriedState?: string;
  /**
   * A decision a merge line carried (state="needs" with merge=, CardReadOptions mergeRides): the thread whose merge
   * into this one it rode. The two are one unit: read, refused and written together (card-merge-line.ts,
   * reply-card-merged.ts writeMerges), and the words above the line are the decision's. Absent otherwise.
   */
  rides?: string;
  /**
   * Set by the server's reading only (core/org/reply-card-decision.ts cardsNowRead): the thread id the line
   * named, when a merge put that thread under `thread`. Such a line never writes the title of `thread`, and
   * one kept apart nothing of it (core/org/reply-card-named.ts). Absent for a line that names its thread's own id.
   */
  named?: string;
}

/** A line that was not read, by the thread it names (when that much can be read), whether it asked him to decide, and why it was not read (one of `errors`). */
export interface CardUnread {
  thread: string; needs: boolean; error: string;
  /** A start with no end: read off a shape that may have cut the tag (the Stop hook's), it is no fault of the line. */
  unclosed?: true;
}

/** Words that are no card's, for the lines of `threads` all stand right below them (card-merge-line.ts sharedRuns). */
export interface SharedWords { text: string; threads: string[] }

export interface CardRead {
  /** The text without its card lines. */
  text: string;
  /** The lines read, one per thread, in the reply's order. */
  cards: CardTag[];
  /** Why a line was not read: one reason each. */
  errors: string[];
  /** Of `errors`, those no turn is sent back for: told once after it, for writing the line again would write his words again. Absent when none. */
  told?: string[];
  /** What a line that was read got wrong, left out of it: told once after the turn. Never in `errors`. Absent when none. */
  left?: PartFault[];
  /** The threads of the lines not read (one unreadable, or one of two naming a thread), where the line names one. */
  unread: CardUnread[];
  /**
   * What stood where a thread id belongs, in the state lines that named no thread ("none", a
   * placeholder, a made-up id): such a line has no thread to write and is no error to send back
   * (2026-11-26, the first hours of real use: 6 of 17 replies with a line named none, all in turns
   * no message of his started, where no note gave the session an id). A decision without a thread
   * id is still an error: it would be lost.
   */
  unnamed: string[];
  /** The emoji its lines put on his messages, in order (card-react.ts). Absent when none. */
  reacts?: CardReact[];
  /** Words that are no card's, for the lines of two cards stand right below them (card-merge-line.ts sharedRuns). Absent when none. */
  shared?: SharedWords[];
  /** The reply held a card line, read or not. */
  tagged: boolean;
  /**
   * The errors (each also in `errors`) of starts with no end within CARD_SPAN_MAX lines: the whole
   * reply holds a tag that never closes, while a shape of it (the Stop hook's last lines: an older
   * hook, the 16-line window, a line over its byte limit) may only have cut one. Absent when none.
   */
  unclosed?: string[];
  /** The threads opening lines opened, in order, each once (an opening is no card line). Absent when none. */
  opens?: string[];
  /** What went wrong with an opening line or its pair (`reply` only): its words went on no card. Never in `errors`. Absent when none. */
  faults?: CardFault[];
  /** What a line that was read said and is not written (card-merge-line.ts): told once after the turn, as a fault is. Never in `errors`. Absent when none. */
  notes?: CardFault[];
  /** Read by pairs: the message's text outside every thread's words, its tags left out (card-turn.ts textOutside). */
  outside?: string;
  /** With CardReadOptions `carry`: the state for the turn's next message. */
  carry?: PairCarry;
  /** The opening tags written inline, moved to lines of their own first (card-open-inline.ts): their ids, '' for one naming none. Absent when none. */
  inline?: string[];
}

/** A pair that went wrong: the thread it opened when that much can be read, and what to tell the session. */
export interface CardFault { thread?: string; error: string }
/** A part a read line got wrong and was read without, and its kind (card-line-words.ts LINE_PARTS). */
export interface PartFault extends CardFault { part: PartKind }
