/**
 * A thread as threads.json stores it, and the marks on it. threads-model.ts holds the rules over it
 * and re-exports every type here; its messages are in thread-message-types.ts, the marks other
 * modules write in thread-mark-types.ts. Types and their plain constants only, no server import.
 */
import type { AskOption } from '../user-status.js';
import type { ThreadOutdated } from './organize/outdated.js';
import type { ThreadCompact } from './thread-compact.js';
import type { ThreadBranchOf } from './thread-layers-view.js';
import type {
  AckUndo, CompleteCloseFields, ThreadBranchRefused, ThreadChoice,
  ThreadLetter, ThreadMerged, ThreadOpened,
} from './thread-mark-types.js';
import type { ReplyItemFields } from './thread-message-fields.js';
import type { ThreadMessage, ThreadWriter } from './thread-message-types.js';
import type { ReplyCardThreadFields } from './thread-reply-fields.js';
import type { RequestFields, RequestThreadFields } from './thread-requests.js';
import type { BranchBefore, TakenFrom } from './thread-undoable.js';
import type { AckPlaced } from './thread-view.js';
import type { ThreadWordsOver } from './thread-words-over.js';
import type { ThreadState } from './threads-model-facts.js';
import type { TurnWrite } from './turn-write-mark.js';
import type { UserKind } from './user-kind.js';
import type { WhichMessage } from './which-message.js';

/** How the id of a thread looks. */
export const THREAD_ID_RE = /^th-[a-f0-9]{6,32}$/;

export const THREAD_CLOSE_HOWS = ['acked', 'dropped'] as const;
export type ThreadCloseHow = typeof THREAD_CLOSE_HOWS[number];

/** Where in the org the work of a thread sits, as a list read serves it (thread-where.ts). */
export interface WhereNamed { id: string; title: string }

export interface ThreadWhere {
  /** The project of the work; '' is the Inbox. Absent on a VP's own threads, which are of no single project. */
  project?: string;
  /** The VP the project is under. */
  vp?: WhereNamed;
  /** The top task of the team that does it (below the viewer): the task itself when it has none above it. Absent on an Org node's own threads. */
  leader?: WhereNamed;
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
  /** Which stored message its words are (which-message.ts). */
  whichMessage?: WhichMessage;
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
   * line (thread-node-close.ts, threads_node_closes_finished): his card in Done shows it. An older build keeps it (normalizeThread spreads the close) and an
   * older phone, which decodes only how, at and by, reads an ordinary close by the node.
   */
  why?: string;
  /**
   * A node's close: the messages he had not read then, by id (the first post by its own), handled with it
   * (thread-close-handled.ts). The close undone, they are his to read again; while closed, the thread is
   * never out of sight (closedKept). Empty only inside the write that closes. An older build keeps it.
   */
  unread?: string[];
  /**
   * Who ran the Organize action that closed it (it closed cards itself until 2026-12-28; only with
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
  /** Its time came and was dealt with (thread-snooze-wake.ts: a session woken, or nobody to wake), when; `pending`: the wake is on its way, in the note `note` (its id: sent again, the queue takes it once). */
  ended?: { at: string; pending?: true; note?: string };
  /** On one he set: the snooze that still ran then, whoever set it, which his Undo puts back. */
  over?: Omit<ThreadSnoozed, 'over'>;
  /** On one of his that he set by his words, not by the button (snooze-said.ts): when he wrote them. */
  wordsAt?: string;
  /** Nobody chose this time: a session left the thread waiting without one (thread-wait-time.ts). A number for what is stored: until 2026-12-27 it counted such times in a row, each longer. */
  byDefault?: number;
  /** With `byDefault`: the time is that of the clock its parked task comes back by, so it wakes nobody (thread-wait-settle.ts). */
  clock?: true;
}

/** What an older version's quoted hand-off settle kept on a thread (OrgThread.quoteKept): unread since the follow rule that read it is gone. */
export interface QuoteKept { owners: string; at: string }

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
  /** On `movedFrom`: the move that had brought it to that node before, so an Undo of this one gives it back. */
  was?: ThreadMove;
  /** `work`: Walnut's rule moved it after its tasks; `hand`: a node or the user handed it on (thread-follow.ts). */
  kind?: ThreadMoveKind;
  /** Written by an older version on a `hand` move (its tasks' nodes then, for a follow rule that is gone): unread. */
  owners?: string;
  /** The queue rows of the last messages of his that went with it, and the questions each spoke to (same-question.ts spokeOf): this task's own question reads it (sessions/person-inputs.ts). */
  said?: Array<{ rows: string[]; to?: string[] }>;
  /** Merged there into this thread (thread-tree-merge.ts): a follow-up from an old card goes to it. */
  merged?: string;
}

export type ThreadMoveKind = 'work' | 'hand';

/** Listed in his Watching group while open, whatever its state, until unwatched. */
export interface ThreadWatched {
  /** When the watch began, or where he dragged it to: its place in Watching (oldest first). */
  at: string;
  by: ThreadWriter;
  /** When something was last written on it for him, and when he last opened it from the bar: its red dot (thread-watch-news.ts). */
  newsAt?: string;
  /** The time the first message on it he has not seen says; none: only its latest line is new (thread-watch-news.ts newsSince). An older version keeps it unread. */
  newsFrom?: string;
  seenAt?: string;
}

/** Why a thread his message opened is another subject than the threads it could have joined. */
export interface ThreadApart { reason: string; at: string; by: ThreadWriter; from: string[] }
/** His tangent a reply line marked apart left this card for `to` (experiment threads_apart_own_card, reply-card-apart.ts): a line kept apart with this title names `to`, from any session of the task (`sid`, `at`: the split's, kept for reading the file). A line with no title: `title` empty and `why` its reason, which names `to` (QA r27); an older release reads the entry and matches no line. `msg`, an untitled record's: his first message that left; the record names `to` only for a line of the same session's turn that read it (review r27 M3). */
export interface ThreadApartOut { to: string; title: string; why?: string; msg?: string; sid: string; at: string; by: ThreadWriter }

/**
 * One field of the kept thread a merge changed: what it held before (`was`; absent: it had none) and what the
 * merge left, as a signature. A long text is kept as an edit of what the merge left (thread-kept-fields.ts):
 * the length of its same start and end, the part of its own between them, and its signature.
 */
export interface KeptField { was?: unknown; edit?: { head: number; tail: number; text: string; sig: string }; left: string }

/**
 * One Request of a card, as a short record on it (request-records.ts writes them). `id`: that of its first message, his or the
 * agent's, kept when another comes before it. `said`: where the agent said it stands. `sawTo`: his newest message there the agent
 * had. `with`: the tasks it went to, whose result has not come. Here, with no imports, so a reader of the card's type reads no more.
 */
export interface RequestRecord { id: string; n: number; title?: string; about?: string; said: 'wip' | 'done' | 'snoozed'; sawTo?: string; with?: string[] }

/**
 * What a merge keeps on the record of the thread it merged away, so the merge can be taken back
 * (thread-unmerge.ts unmergeThread):
 *  - `from`: the merged thread as it stood, every field but its messages (they live in the kept
 *    thread, never twice): its summary and latest line, its first post, its read marks, its numbers;
 *  - `marks`: per message that carried one, the merge mark and arrival time the merge wrote over;
 *  - `into`: per field of the kept thread the merge changed, its value before and a signature of
 *    what the merge left. Taking the merge back gives a field its old value only while it still
 *    reads as the merge left it: anything written to the kept thread since stays;
 *  - `edits`: the same for a summary or a reply with a long text kept as an edit, all its fields. Never in `into`:
 *    a version that does not know the edit would drop it there and take the field for one that was not there before;
 *  - `branches`: the threads that hung under the merged one (the merge hung them under the kept one);
 *  - `home`: the node it came from to be merged here (thread-tree-merge.ts): it goes back there;
 *  - `asked`: both waited on his decision, one for the two: the id the kept thread asks it by ('': none);
 *  - `note`: what the merge leaves open, written on the kept thread with it (thread-merge-left.ts): when,
 *    the replies it filed there and what it changed of that thread's fields, so it goes with the merge;
 *  - `on`: when those changes were put on the thread it is in now, when that is later than the merge: the thread it
 *    went into was a split since taken back, so its words went on into another (thread-change-undo.ts unsplit);
 *  - `notesOff`: the words of such notes of earlier merges, taken back while this one's summary still held them:
 *    they go when this one is taken back, and no one misses them;
 *  - `cardsOff`: the threads such earlier merges gave back meanwhile, each with the node it went to: their words in
 *    this one's summary are on their own card, wherever either of them moved since.
 */
export interface MergeKept {
  from: Omit<OrgThread, 'messages'>;
  marks?: Record<string, { mergedFrom?: string; mergedAt?: string; arrivedAt?: string }>;
  into: Record<string, KeptField>;
  edits?: Record<string, KeptField>;
  branches?: string[];
  home?: string;
  asked?: string;
  note?: { at: string; replies: string[]; into: Record<string, KeptField>; edits?: Record<string, KeptField> };
  notesOff?: string[];
  cardsOff?: Array<{ id: string; task: string }>;
  on?: string;
}

export interface OrgThread extends ReplyCardThreadFields, RequestThreadFields, CompleteCloseFields {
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
   * thread-said.ts descriptionOf). Additive: an older version keeps it unread.
   */
  description?: string;
  /** He wrote the description himself: no node's write replaces it. Absent: a node's. */
  descriptionBy?: 'human';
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
   * The id of the message `reply` is the words of (a reply's, or the first post's), named by the write that stored both. Absent:
   * a card from before 2026-12-29, or words no message of the agent holds. An Undo reads it: that message is not taken off with the merge.
   */
  last?: string;
  /** Which stored messages `reply` is, by id (which-message.ts): more than one where a write joined several for the card, and none for words of its own. `last` is another fact: whose turn put the words here, whatever became of them since. Added 2027-01-01; an older release keeps it unread. */
  whichMessage?: WhichMessage;
  /** Its Requests, each a short record (request-records.ts), in the order the card draws them. Which one a message is in is its `in`. Added 2026-12-30; an older release keeps it unread. */
  reqs?: RequestRecord[];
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
   * it. An older build keeps it unread.
   */
  doneAt?: string;
  /**
   * A title a status line gave this untitled thread that clearly repeats open thread `like`: held, not
   * written, until the node's next status answer says merge or names it again (sessions/status-thread-title.ts).
   */
  titleHeld?: { title: string; like: string; at: string };
  /** Tasks the thread went to: shown with their live status. */
  tasks?: string[];
  /** The last completion its keeper was told of that left every task of `tasks` complete (thread-tasks-done.ts): told once. */
  tasksDoneSaid?: string;
  /**
   * The ids of the threads merged into this one, newest first (at most THREAD_WAS_MAX): a card line
   * or an op that still names one means this thread (threadIdNow). A thread handed to a task can be
   * merged into the task's own thread there while the task keeps the id it was given; without this
   * list its card lines would be refused as naming no thread of its own.
   */
  was?: string[];
  /**
   * Who merged each id of `was` into it, when (a later write's `by` is not the merger: threads-held.ts), and
   * the title it had: the merged thread's record goes after its week, and a search for the matter by
   * that title must still find it (search/thread-docs.ts).
   */
  wasBy?: Record<string, { by: ThreadWriter; at: string; title?: string }>;
  /**
   * When its one message was taken out of another thread (splitThreadMessage): the user, the node or one
   * of Walnut's checks said it is its own subject, so no rule of Walnut's puts it back under
   * another (thread-one-reply.ts).
   */
  splitOut?: string;
  /** With splitOut: the thread its words were taken out of, by whom, and which (thread-undoable.ts): what an Undo puts back. */
  splitFrom?: TakenFrom;
  /** Of the note of a merge taken back, what was not on this node then (thread-unmerge.ts): the replies it filed, and what it changed of others. It goes when the message they hang under is put back. */
  notesGone?: { replies: string[]; fields?: Record<string, KeptField> };
  /** Messages an agent moved here straight out of other threads (thread_split with merge_into), newest first. */
  tookIn?: TakenFrom[];
  /** The parent it had before this one, or before it was taken out (thread-undoable.ts): what an Undo puts back. */
  branchBefore?: BranchBefore;
  /**
   * When Walnut opened it for his chat message and it is still unplaced
   * (thread-for-now.ts): the turn that answers it places it (joins it to the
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
  /** It branched out of that thread or named parent of the same matter (experiment threads_layers, thread-layers.ts); stored by threads-store.ts, never by updateThread. An older version keeps it unread. */
  branchOf?: ThreadBranchOf;
  /** It only groups the threads under it (thread-layers.ts groupThread): Done by itself while no message is on it. */
  group?: true;
  /** Closed with a thread under it (thread-layers.ts parentsKept): kept past its week, so no chain loses its middle. */
  holds?: true;
  /** Closed, when the last thread under it left (parentsKept): its week runs from then, so an Undo of that finds it. */
  heldUntil?: string;
  /**
   * When a repair brought this card, or messages on it, back to him (thread-put-back.ts): a mark made at one of these times is that repair's, not his press.
   * `boxes`: what it ended that is no reply yet, by the key of its box: `opener` (its mark, entriesRead, has no time of its own), or the message of
   * his an older answer is kept on. `summary`: the time of each summary it ended; another one since is not its. `closed`: the close a whole card came back with, whose questions are over for good; none where only messages on it were put back.
   * `read`: when he had read one of these before, by the same key, where the put-back's mark took the place of that time. An older version keeps the field and does not read it. Added 2027-01-02.
   */
  putBack?: { at: string[]; boxes?: string[]; summary?: string[]; closed?: string; read?: Record<string, string> };
  /** He took it out of a parent or moved it elsewhere, or anyone did so with a parent Walnut placed (thread-layers.ts withBranch): what it was taken from (`apart`). A release that still places threads by itself (until 2026-12-28) never puts it back there. */
  branchRefused?: ThreadBranchRefused;
  /** A status line's words went above the result he has not read, kept here (experiment threads_line_words_current, thread-words-over.ts). Holds only while `at` is `replyAt`; an older version keeps it unread. */
  wordsOver?: ThreadWordsOver;
  /**
   * The digest of the `reply` whose earlier note a merge wrote from words he had read, or progress
   * only (thread-merge-carry.ts): nothing of it is news (thread-view.ts joinedNoteUnread). Holds only beside that `reply`: any other write of the summary
   * leaves it stale by itself, nothing has to clear it (as wordsOver). Absent on every other card; an
   * older version keeps it unread.
   */
  seenNote?: string;
  /**
   * When a merge put a result he had not read on top as this summary (`key`: replyKeyOf of that `reply`, so
   * any other write of the summary leaves it stale by itself): what he did on this card before never read
   * it (thread-view.ts summaryUnread). Its own time stays in `replyAt`. An older version reads it by `replyAt` alone.
   */
  replyJoined?: { key: string; at: string };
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
  /** His last say on the snooze: his press of Snooze, Unsnooze or Undo, or when he wrote the words that set one. Only newer words set another (snooze-said.ts). */
  snoozeHeardAt?: string;
  /** In his Watching group (thread-view.ts watchingOf). */
  watched?: ThreadWatched;
  /** When its last move into needs buzzed his phone (push/thread-push.ts): one buzz per absence. */
  needsBuzzedAt?: string;
  /** An older version's quoted hand-off settle kept it here, for a follow rule that is gone: unread, kept as stored (a move drops it). */
  quoteKept?: QuoteKept;
  /** When a node last put it in needs (thread-return.ts: his words after it bring it back only with an answer first). */
  needsAt?: string;
  /** The `needsAt` of a question a turn's report asked (ask-on-reply.ts): while the two are equal, no thread_update asked it (reply-card-op.ts opAskedThisTurn). */
  reportAskedAt?: string;
  /** Walnut woke the node about the overdue stretch that began at `since` (thread-recheck.ts): once per stretch. */
  recheck?: ThreadRecheck;
  /** Closed here as `moved`: the node it went to (the open copy lives there now). */
  movedTo?: ThreadMove;
  /** Closed here as merged: the thread it went into (thread-merged-record.ts), its messages there. */
  mergedInto?: ThreadMerged;
  /** On a merged record only: who opened the thread, the node or a message of his (thread-merged-record.ts). An older version keeps it unread. */
  opened?: ThreadOpened;
  /** On a merged record only, of a merge that can be taken back: what taking it back needs (thread-merged-record.ts MergeKept). An older version keeps it unread. */
  mergeKept?: MergeKept;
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
  /** The sign-in letters this card shows (human-inbox/sign-in-card.ts): the ones that close with it. */
  signInLetters?: string[];
  /** The Board choice this thread holds (experiment brief_off, choice-thread-model.ts). */
  choice?: ThreadChoice;
  /**
   * He acknowledged it while its work was still open (experiment ack_means_known, thread-ack.ts):
   * he knows where it stands, so it went pending instead of closing: Known (thread-known.ts). An
   * older build keeps it unread.
   */
  ackedAt?: string;
  /** News for him opened this card again after an agent or Walnut closed it (news-opens-card.ts): when, and the close it had. The next reopen takes it off. */
  openedAgain?: { at: string; was: Omit<ThreadClosed, 'unread' | 'told' | 'quoted'> };
  /** When he opened this closed card again himself: no rule closes it until something new is said on it (thread-closed-by.ts openedByHim). The next reopen takes it off. */
  reopenedByHim?: string;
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
  /** In needs: which of the user's own kinds the decision is, as the write that asked it named it (user-kind.ts); kept and gone as `options` is. Absent: asked before it was stored. An older version keeps it unread. */
  userKind?: UserKind;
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
  /** Its choices when it was placed: his press on one of them is told from a question of his (thread-return.ts picksChoice). Added 2026-12-23. */
  options?: string[];
  /** More than one of them may be picked: sent joined with ", ". Added 2026-12-31. */
  several?: true;
  /** What the report says under it ('': nothing), whole. Its first ones stay while he may choose from the same (report-said.ts worded); for other choices the words for those take their place. Added 2026-12-26. */
  explained?: string;
  /** When the report said them, once they are other words than it was placed with: the time the card shows (choice-reads.ts saidUnderAt). Added 2026-12-26. */
  explainedAt?: string;
  /** The task asks it knowing what the user wrote on this card (StatusReport.ask_heard): only words to this very question answer it, never one more line on the card. */
  heard?: true;
  /** The questions this one took the place of, the newest first, at most a few: his page may still draw one as he presses, and his answer is kept with the question he saw (pressed-question.ts). Added 2026-12-27. */
  was?: ThreadReportAsk[];
  /** Other ids its task asked this same question under, before it said they are one (ask-named-again.ts): a press from a page that drew it so answers this one. */
  also?: string[];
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
  /** His messages it was about (tm-...), with those told before; absent on an older mark: every one he had sent (thread-reminded.ts untold). */
  named?: string[];
  /** Recorded before the send and not confirmed after it: not delivered (yet). */
  pending?: boolean;
}

export interface ThreadsFile {
  version: 1;
  taskId: string;
  threads: OrgThread[];
}
