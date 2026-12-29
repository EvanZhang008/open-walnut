/**
 * How one of an Org node's Threads reads (threads-model.ts): as its conversation, each of the
 * user's messages with the node's answer under it, numbered (2026-11-01, the user: "do it like
 * slack thread ... 1. what is small mode, then your explanation, 2. why, who asked you to do it").
 *
 * The card shows only what he has not seen: the node's answers he has not reacted to that its
 * summary did not supersede, under that summary; what he already knew is gone from it (2026-11-01, the user: "I replied from the
 * first one to the ninth, so why still show the first to the eighth?"). The whole conversation
 * stays one click away. He knows an answer once he reacted after it: wrote again in
 * the thread, the node marked it known after he reacted elsewhere (`known`, checked by the
 * model), or he acknowledged the thread. Silence is not knowing ("I had not replied ... so clearly
 * I had not acknowledged it").
 *
 * One reply of the node's can cover messages he sent to different threads in one turn (a message
 * that came in while it was working). Walnut cannot tell which part answers which, so that reply
 * stays out of every card and only reads in the whole conversation (2026-11-01: an unrelated long
 * answer sat under his "also in create new task UI" message); the node's summary carries the news.
 *
 * Pure, shared by the web view (@open-walnut/thread-view) and the node's cleanup reminder.
 */
import { reachedAt, replyStanding, summaryAt, summaryBehindHim } from './thread-reply-standing.js';
import { answerIsDescription, carriedNote, descriptionOf, earlierNoteOf, joinedNote, noteSeen, mayHaveHost, replyDescription, replyKeyOf, replyWithNote, summaryHost, unsaidOf } from './thread-reply-view.js';
import { cardEntriesOf, type CardEntry } from './thread-card-entries.js';
import { handedWorkNow, type HandedWorkOf } from './handed-work-read.js';
import { answeredSince } from './answered-since.js';
import { answeredUpTo, asksAnswer, heldBeforeSwitch, heldForHisAct, heldOpen, holdReplaced, holdingAckRead, isInterim, personsReply, unreadReplyOf, waitsForAnswer } from './thread-answer-facts.js';
import { toldWaits } from './still-waits.js';
import { answerReplacedInRequests } from './thread-answer-replaced.js';
import { freezeKept, isReadOnlyThread, keptReadsSwitch, keptSwitchesKey, markReadOnly } from './thread-kept.js';
import { switchEpoch } from '../switch-epoch.js';
export { setAnswerReplacedRead } from './thread-answer-replaced.js';
import { NO_ANSWER_YET } from './thread-card-words.js';
import { waitsByMark } from './decision-mark.js';
import { oneReplyOf } from './one-reply.js';
import { openerAnswered } from './opener-answered.js';
import { boxAskWaits, choiceReadsRead, readsNothingOnItsThread, replyCardRead, statusReads } from './reads-nothing.js';
import { joinedCardAt, newestChoice, olderUnreadPossible, onCardAtChoice } from './choice-card-at.js';
import { markedAnswer, answerTo, cardSays } from './thread-said.js';
// The card is the conversation (phase 2): its unread entries, oldest first.
export { cardEntriesOf, messagesOnEntries, type CardEntry } from './thread-card-entries.js';
export { BARE_HOLD_MAX, HELD_READ_BY_HIM_KEY, actMarked, answerForHim, bareHold, handedResultIn, hasNodeWords, heldBeforeSwitch, heldForHisAct, heldOpen, heldReadMoment, setHeldReadRecorded, holdReplaced, holdingAckRead, isInterim, readableWords, setHoldingAckRead, unreadReplyOf, waitsForAnswer } from './thread-answer-facts.js';
/** What he is told still waits, by the server's mark (`result_since`): the web's boxes and holding rows ask it. */
export { toldWaits } from './still-waits.js';
/** Whether Threads are on, from the config's flags, so the reply is the card (the web asks this; the server asks keeps-threads.ts threadsOnNow). */
export { replyIsCardIn, replyIsCardWith } from './thread-reply-view.js';
export { LIVE_SEND_MS, boxAskWaits, readsNothing, readsNothingOnItsThread, sentLive, setChoiceReadsRead, setEachMessageRead, setReadsNothingRead, typedInBox, typedOnItsCard } from './reads-nothing.js';

// Whether his last message has its reply is one rule of its own (thread-reply-standing.ts).
export { hisLastUnanswered, replyStanding, summaryAt, summaryBehindHim } from './thread-reply-standing.js';

/**
 * Could his message sent at `hisAt` come after reading the node's words (an answer, its first
 * post)? Only when he had the time to read them: READ_CHARS_PER_SECOND characters a second, at least
 * READ_MIN_MS, counted from when the words were done. Unsure is unread (2026-11-21, the user: "最恶心
 * 的是什么？我没看，但是你把它给我 mark 了"): 17% of the automatic read marks on his Walnut VP came
 * from a message he sent seconds after a long answer, typed or dictated while it was still being
 * written. One rule for every place that takes a later message of his as having read what came
 * before it: exchangesOf, recordReaction, reactedSince and the node's known mark
 * (tests/core/org/thread-read-time.test.ts lists them). His own Acknowledge, known or close needs no time.
 */
export const READ_CHARS_PER_SECOND = 25;
export const READ_MIN_MS = 2_000;

/** How long reading `text` takes him at least, in ms. */
export function readMsFor(text: string | undefined): number {
  // Code points; with no surrogate pair in it a string's length is that, read with no copy (the list read, M6).
  const n = !text ? 0 : /[\uD800-\uDBFF]/.test(text) ? Array.from(text).length : text.length;
  return Math.max(READ_MIN_MS, Math.ceil((n / READ_CHARS_PER_SECOND) * 1000));
}

/**
 * The moment he could first see `word` (an answer, a first post): the later of its own time and
 * when this leader filed it (`filedAt`, thread-answer-write.ts ThreadAnswer.filedAt). A turn's end
 * heard late is dated when it ended, for order, but he saw nothing of it before it was filed, so
 * every reader of his reactions and of what he saw by timing asks this (review round 1 of Part A,
 * S4; tests/core/org/seen-from-readers-guard.test.ts). Pure.
 */
export function seenFrom(word: { at: string; filedAt?: string }): string {
  return word.filedAt && word.filedAt > word.at ? word.filedAt : word.at;
}

let timeReads: () => boolean = () => true;
keptReadsSwitch(() => timeReads());
/**
 * `fn` (synchronous: one that answers with a promise is no argument of it) with the time rule off: no message of his reads anything by when it came (readAfter), so what is still
 * read is read by a record. For the step that gives a mark to what only this rule reads (thread-read-by-time.ts). A reading
 * kept with the rule on never answers here, nor one of here after: the rule is in the kept key, and one read's memo is put aside.
 */
export function withoutTimeRule<T>(fn: () => T extends PromiseLike<unknown> ? never : T): T {
  const was = timeReads, prev = memo;
  timeReads = () => false;
  memo = null;
  try { return fn(); } finally { timeReads = was; memo = prev; }
}

/**
 * His message at `hisAt` came long enough after `word` to have read it. `word.filedAt`: when this
 * leader filed an answer (thread-answer-write.ts ThreadAnswer.filedAt); the later of it and `at`
 * counts, so an answer attached after his message, or written on a host whose clock runs behind, is
 * never read by it. Absent: `at` alone, as before. Pure.
 */
export function readAfter(word: { at: string; text?: string; filedAt?: string }, hisAt: string | null | undefined): boolean {
  if (!hisAt || !timeReads()) return false;
  const filed = word.filedAt ? Date.parse(word.filedAt) : NaN;
  const a = Math.max(Date.parse(word.at), Number.isFinite(filed) ? filed : -Infinity);
  const h = Date.parse(hisAt);
  if (!Number.isFinite(a) || !Number.isFinite(h)) return hisAt > seenFrom(word);
  return h - a >= readMsFor(word.text);
}

/** What the view reads of a message (threads-model.ts ThreadMessage, or the web's copy of it). */
export interface ViewMessage {
  id: string;
  at: string;
  text: string;
  /**
   * `part`: a reply's part filed as the answer: this thread's own words, never
   * one reply shared with another thread (sharedAnswers), even when two threads got the same words.
   * `interim`: a part from a line in state working or waiting, holding words until the thread's next
   * part or its answering summary replaces it (isInterim); also a reply whose turn handed the request
   * on, with `handedTo`, the tasks that have it (thread-handed-on.ts), and `handedAsks`, the reply
   * requests it made, and `handedSettledAt`, when all of them were settled. `resultOfAsks`: on a
   * result, the hand-off requests it is the result of (thread-answer-facts.ts handedResultIn).
   */
  answer?: { text: string; at: string; about?: string[]; part?: boolean; interim?: boolean; forAct?: true; handedTo?: string[]; handedAsks?: string[]; handedSettledAt?: string; resultOfAsks?: string[]; filedAt?: string };
  /** Answers through this time were visible when the user reacted; travels with the message. */
  readAt?: string;
  /** Filed here only for coming right after his last message, not yet checked by the node (threads-model.ts ThreadMessage.joined). */
  joined?: string;
  /** Filed as reading nothing before it (threads-model.ts ThreadMessage.readsNothing; readsWhatCameBefore). */
  readsNothing?: boolean;
  /** When a merge brought it under a summary written before it came (threads-model.ts ThreadMessage.arrivedAt). */
  arrivedAt?: string;
  /** The server's mark, never stored: the node answered past it, so it no longer waits as he is told (still-waits.ts). */
  result_since?: true;
  /** The server's mark, never stored: the node wrote on the card after it, so the card's top line says nothing of it (still-waits.ts nodeWroteSince). */
  node_wrote_since?: true;
  /** His reply to a thread of a task below, on its way to that task (threads-model.ts ThreadDelivery); `by`: an agent sent it in his place. */
  delivery?: { state: string; seen?: string; by?: string; via?: string };
  /** Where it came from (threads-model.ts ThreadVia): a letter's answer is not words he typed (unreadReplyOf); a Follow up is his receipt on its card (reads-nothing.ts typedOnItsCard). */
  via?: string;
  /** The thread a merge brought it from (threads-model.ts ThreadMessage.mergedFrom): typed on that card, not this one. */
  mergedFrom?: string;
  /** When it did (ThreadMessage.mergedAt). */
  mergedAt?: string;
  /** Not sent live from a card showing the thread now (threads-model.ts ThreadMessage.notLive): no receipt there. */
  notLive?: boolean;
  /** Typed in one box of the card (threads-model.ts ThreadMessage.re): it reads that box alone, never the card (reads-nothing.ts typedInBox). */
  re?: string;
  /** Typed in one box, the box kept or not (threads-model.ts ThreadMessage.inBox). */
  inBox?: boolean;
  /** His choice on the decision, filed reading its box alone (threads-model.ts ThreadMessage.chose; reads-nothing.ts readsOneBox). */
  chose?: boolean;
  /** His act on an answered card (threads-model.ts ThreadMessage.act): read only by actMarked, never asking an answer. */
  act?: boolean;
}

/** What the view reads of a thread. */
export interface ViewThread<M extends ViewMessage = ViewMessage> {
  messages: M[];
  /** Its state, where the reader has it (a holding answer waits whatever it is: heldOpen). */
  state?: string;
  known?: { through: string; at?: string; by?: string };
  /** The user's last reaction on this subject, retained when its message is split out. */
  reactedAt?: string;
  closed?: { by: string };
  /** The thread's first post: the node's, or his own (`by`: who wrote it, hisOpener). */
  opener?: { text: string; at: string; from: string; ref?: string; by?: string };
  /**
   * A node entry of his card he acknowledged on its own (a boxed card's box, thread-answer-ack.ts):
   * the time of the opener or of the description he read. It reads that entry only while the entry
   * is still the one of that time (threads-model.ts OrgThread.entriesRead).
   */
  entriesRead?: { opener?: string; description?: string };
  /** He put it aside until `until` (threads-model.ts ThreadSnoozed). */
  snoozed?: { until: string; at: string; by?: string; ended?: { at: string; pending?: true } };
  /** He (or the node) watches it: it is in his Watching group too (threads-model.ts ThreadWatched). */
  watched?: { at: string; by?: string };
  /** The node's summary, when it was last rewritten (`replyAt`; absent on threads written before 2026-11-07). */
  reply?: string;
  /** What he wants, in the node's words; and the thread's title. */
  ask?: string;
  title?: string;
  replyAt?: string;
  /** Who wrote the summary (threads-model.ts OrgThread.reply_by): one he wrote never answers him (thread-reply-standing.ts). */
  reply_by?: string;
  /** `reply` is the node's chat reply itself (threads-model.ts OrgThread.replyIs). */
  replyIs?: string;
  /** That reply whole, when `reply` holds only its head (OrgThread.replyWhole): read through descriptionOf. */
  replyWhole?: string;
  /** The result that part replaced while he had not seen it, its head (OrgThread.replyEarlier): drawn under it while the summary is unread. */
  replyEarlier?: string;
  /** The digest of the `reply` those two were written beside (OrgThread.replyKey): read through thread-reply-view.ts. */
  replyKey?: string;
  /** The digest of the `reply` whose earlier note a merge wrote from words he had read or progress only (OrgThread.seenNote). */
  seenNote?: string;
  /** When a merge put this summary here (OrgThread.replyJoined). */
  replyJoined?: { key: string; at: string };
  /** The last change and who made it (his writes are `human`). */
  updatedAt?: string;
  by?: string;
  /** Walnut woke the node about this thread's overdue stretch that began at `since` (thread-recheck.ts). */
  recheck?: { since: string; at: string; pending?: boolean };
  /** Projected on read, never stored (thread-task-ask.ts): a task asks him this thread's decision now. */
  askedIn?: ThreadAskedIn;
  /** Projected on read (thread-popup.ts): a thread of a task below, listed on this node's Threads. */
  owner?: { task_id: string; title: string };
  /**
   * Projected on read (thread-popup.ts poppedRow), with `owner`: the only reasons (ABOVE_REASONS) it
   * may be listed above for, a completed task's (DONE_TASK_REASONS); absent: every reason. Every
   * reader of such a row asks aboveReasonsOf, never the reasons over again.
   */
  above?: readonly AboveReasonName[];
  /**
   * Projected on read (thread-task-ask.ts carriedResults): with `owner`, this result of a task below
   * answers the subject of the listing node's own thread `carries`, which waits behind it.
   */
  carries?: string;
  /** The decision letter it holds (letter-thread-model.ts): the letter keeps its own re-check clock. */
  letter?: { id: string; done?: true; off?: true };
  /** Projected on read (thread-report-ask.ts): it reads needs because it holds the task's own ask. */
  heldAsk?: ThreadHeldAsk;
  /** It is the place of its task's question (thread-report-ask.ts), stored while the report asks it. */
  reportAsk?: { id: string };
  /** He acknowledged it while its work ran, and when that work ended (thread-known.ts). */
  ackedAt?: string;
  /** Whether what he acknowledged held its result (thread-known.ts ackHoldsResult): false when he acknowledged it before its result was in. */
  ackedResult?: boolean;
  ackDone?: string;
  /** Where it went from Acknowledged, who placed it and why (thread-known.ts). */
  ackPlaced?: AckPlaced;
  /** When a status line last moved its state, and wrote its summary (threads-model.ts updateThread `line`). */
  lineState?: string;
  lineReplyAt?: string;
  /** The node's status line said done on it: finished, nothing for him to review (thread-done-kind.ts). */
  doneAt?: string;
  /** When each thread merged into it joined (threads-model.ts OrgThread.wasBy): choice-card-at.ts reads it. */
  wasBy?: Readonly<Record<string, { at: string }>>;
}

/** Where a thread he acknowledged went, who placed it there (the node's AI or Walnut's rule) and why (thread-known.ts). */
export type AckPlace = 'working' | 'waiting' | 'closed';
export const ACK_PLACES = ['working', 'waiting', 'closed'] as const satisfies readonly AckPlace[];
/** Longest `place_why` kept: one line on his card. */
export const PLACE_WHY_MAX = 200;
export interface AckPlaced { to: AckPlace; by: 'node' | 'walnut'; at: string; why?: string }

/**
 * The task's own ask, read on its thread (thread-report-ask.ts): the thread reads `needs` with this
 * on it while the task asks that decision. `id` is the task's Action needed item id (its decision
 * id), `ask` its words now, `more` what the task's own card says under them (the ask's detail),
 * `reply` the thread's own summary under the question, `was` its stored state.
 * Never a second ask: the task's status counts it, so the thread's `needs` count leaves it out.
 */
export interface ThreadHeldAsk {
  id: string;
  ask: string;
  more?: string;
  reply?: string;
  was: string;
  /** When the task asked it: an answer of his from before is to an earlier asking. */
  at?: string;
}

/**
 * A thread in needs whose decision a task already asks him (thread-task-ask.ts threadAskedIn). The
 * read that finds it shows the thread as `pending` (a state every client, an older phone included,
 * already keeps out of his sight, out of the counts and off the overdue clock) with this pointer on
 * it; the stored state stays needs, so it waits on him again the moment that task stops asking.
 * `via`: the node named the task (`owner`).
 */
export interface ThreadAskedIn {
  task: string;
  title: string;
  ask: string;
  /** `thread`: this thread is a result that task's own thread (`thread`) holds: it asks him on its subject, or he answered it there. */
  via: 'owner' | 'thread';
  thread?: string;
  decision?: string;
  /** That decision was answered there (by a lead, VP or Main for him) or withdrawn: nothing is asked, the thread stays quiet. */
  answered?: true;
  /** With `thread`: that thread holds the task's newer result on this subject (it is listed here with `carries`); with `answered`, he read it there. */
  result?: true;
}

/** The nearest future deadline of this thread's open tasks, never stored on the thread. */
export function threadDeadline(t: { tasks?: readonly string[] }, tasks: readonly DeadlineTask[], now = Date.now()): string | undefined {
  if (!t.tasks?.length) return undefined;
  const byId = deadlineIndex(tasks);
  let due = Infinity;
  for (const id of t.tasks) {
    for (const task of byId.get(id) ?? []) {
      const at = Date.parse(task.due_date ?? '');
      if (task.phase !== 'COMPLETE' && at > now && at < due) due = at;
    }
  }
  return Number.isFinite(due) ? new Date(due).toISOString() : undefined;
}

type DeadlineTask = { id: string; due_date?: string; phase?: string };

/**
 * The tasks by id, built once per `tasks` array: every thread of a node (and every card of the
 * Threads view) asks for its deadline against the same whole board, so a scan of the board per
 * thread cost threads x tasks (2026-11-20, the threads re-check on 7,900 tasks). Keyed by the array
 * and its length: a caller never replaces rows of `tasks` in place.
 */
const deadlineIndexes = new WeakMap<readonly DeadlineTask[], { size: number; byId: Map<string, DeadlineTask[]> }>();
function deadlineIndex(tasks: readonly DeadlineTask[]): ReadonlyMap<string, readonly DeadlineTask[]> {
  const cached = deadlineIndexes.get(tasks);
  if (cached && cached.size === tasks.length) return cached.byId;
  const byId = new Map<string, DeadlineTask[]>();
  for (const task of tasks) (byId.get(task.id) ?? byId.set(task.id, []).get(task.id)!).push(task);
  deadlineIndexes.set(tasks, { size: tasks.length, byId });
  return byId;
}

/** One exchange: his message (or a few in a row the node answered at once) and the answer. */
export interface ThreadExchange<M extends ViewMessage = ViewMessage> {
  /** 1-based number of its first message in the thread. */
  n: number;
  messages: M[];
  answer?: NonNullable<M['answer']>;
  /** The first post of a thread the node opened (number 0, no message of his). */
  opener?: NonNullable<ViewThread['opener']>;
  /** He reacted after the answer: it is context now, not news. */
  known: boolean;
}

/**
 * A message of his that counts as his word on its thread: he wrote on it (since his Acknowledge, say:
 * lineWordsSinceAck, thread-known.ts quietSinceAck). One joined only for coming right after his last
 * message is not, until the node has checked it is this subject (2026-11-23, the user: his words on
 * another subject, joined to the card he had just read, made it read as known and leave his view:
 * "我随便一聊，它就直接就消失"). Whether it also says he read what came before it is
 * readsWhatCameBefore. Pure.
 */
export function readsAsReaction(m: Pick<ViewMessage, 'joined'>): boolean {
  // Its mark on, however old: never read as his reaction unchecked (the threads inspection, item 6:
  // a mark swept after a day read as his reaction, which could take an unread result out of his sight).
  return m.joined !== 'recent';
}

/**
 * A message of his that says he read what came before it in its thread (the answers, the first post,
 * the summary): his word there (readsAsReaction), and not one that reads nothing there
 * (reads-nothing.ts readsNothingOnItsThread: a message typed in
 * the chat that is not a plain reaction, filed `readsNothing`; 2026-12-03, the user, paraphrased: q1,
 * q2, q3 show a1, a2, a3, each to acknowledge or act on). A Follow up he typed on this thread's card is
 * his receipt for what the card showed then, its stored mark too (2026-12-04): the time rule
 * (readAfter) still leaves an answer that came after it, or seconds before it, unread. The mark is
 * read only while the switch is in force: data written before it, or read with it off, reads as
 * before. The ONE per-thread reading of a receipt (tests/core/org/thread-reaction-readers-guard.test.ts). Pure.
 */
export function readsWhatCameBefore(m: Pick<ViewMessage, 'joined' | 'readsNothing' | 'via' | 'delivery' | 'mergedFrom' | 'notLive'>): boolean {
  return readsAsReaction(m) && !readsNothingOnItsThread(m);
}

/** A join is checked within this time by the node's status answers; past it, his words show on the card unchecked (never as a reaction). */
export const JOIN_CHECK_MS = 24 * 3600_000;

/**
 * Joined only for coming right after his last message, and not checked by the node yet: not his word
 * on this card (no reaction, not shown on it, review 2026-11-23), though the node is woken for it
 * (threadOverdue). The node's next status answer takes the mark off (a needs thread's too:
 * status-threads.ts lists it for the check); one not checked within JOIN_CHECK_MS shows on the card
 * as his words, still never his reaction (readsAsReaction). Pure.
 */
export function uncheckedJoin(m: Pick<ViewMessage, 'joined' | 'at'>, now: number = Date.now()): boolean {
  return m.joined === 'recent' && !(now - Date.parse(m.at) > JOIN_CHECK_MS);
}

/** The messages his card shows: those not waiting on the node's check of their join (uncheckedJoin). Pure. */
export function cardMessages<M extends ViewMessage>(t: Pick<ViewThread<M>, 'messages'>, now: number = Date.now()): M[] {
  const waits = (m: M) => uncheckedJoin(m, now);
  return t.messages.some(waits) ? t.messages.filter((m) => !waits(m)) : t.messages;
}

/**
 * One read's shared view work (the list route, review round 1 of 2026-12-06, M6): inside inViewMemo
 * each thread object's exchanges, whether its summary is unread, and its summary's host are worked
 * out once. Only for a read whose threads do not change while it runs (one parse of a node per
 * version, never written in place: frozen-read.ts); outside it nothing is kept.
 */
export interface ViewMemo {
  ex: WeakMap<object, ThreadExchange<ViewMessage>[]>; unread: WeakMap<object, boolean>; host: WeakMap<object, ThreadExchange<ViewMessage> | null>;
  /** choiceLeftUnread, by the shared set it was asked with (at most the two a read passes: none, the node's). */
  chose: WeakMap<object, Map<ReadonlySet<string>, boolean>>;
  /** The thread as his card shows it (cardOnly), one object per thread in a read, so the memo above holds for it too. */
  card: WeakMap<object, object>;
  /** The readings of other files (keptReading), per thread, by the reading. */
  readings: WeakMap<object, Map<object, unknown>>;
}
let memo: ViewMemo | null = null;
export const newViewMemo = (): ViewMemo => ({ ex: new WeakMap(), unread: new WeakMap(), host: new WeakMap(), chose: new WeakMap(), card: new WeakMap(), readings: new WeakMap() });
/** `fn` with `m` as the memo of the view work it does (synchronous: the memo ends with it). */
export function inViewMemo<T>(m: ViewMemo, fn: () => T): T {
  const prev = memo;
  memo = m;
  try { return fn(); } finally { memo = prev; }
}
/** `fn` inside one read's memo: the one in force, else a fresh one for this call (a pure, synchronous read of threads it does not change). */
export function inOneRead<T>(fn: () => T): T {
  return memo ? fn() : inViewMemo(newViewMemo(), fn);
}

/**
 * exchangesOf's answer per thread object across reads, for a thread handed out read only
 * (thread-kept.ts), with what every switch it can reach answers: the switch epoch (an experiment's
 * cache, a hand-kept setter) and each switch handed in to the files it reads (thread-kept.ts
 * keptReadsSwitch). Pure on the thread but
 * for them. Every list, count and card of a read asks it of every thread (2026-12-14, Main's Threads
 * read on his data: 257 asks a read, 253 worked out again, 37 ms of 120).
 */
const keptExchanges = new WeakMap<object, { switches: string; out: ThreadExchange<ViewMessage>[] }>();
let exchangesWorked = 0;
/** How many times exchangesOf worked a thread's exchanges out (the work-per-read guard). */
export const exchangesWorkedOut = (): number => exchangesWorked;
/** What every switch a reading can reach answers now: a reading kept past a call is of these. */
export const switchesRead = (): string => `${switchEpoch()}|${keptSwitchesKey()}`;

/** Group the messages by the answer that covers them, in order. Messages after the last answer wait together. */
export function exchangesOf<M extends ViewMessage>(t: ViewThread<M>): ThreadExchange<M>[] {
  const hit = memo?.ex.get(t);
  if (hit) return hit as ThreadExchange<M>[];
  let out: ThreadExchange<M>[];
  if (isReadOnlyThread(t)) {
    const switches = switchesRead();
    const kept = keptExchanges.get(t);
    if (kept && kept.switches === switches) out = kept.out as ThreadExchange<M>[];
    else {
      out = freezeKept(exchangesOfNow(t));
      keptExchanges.set(t, { switches, out: out as ThreadExchange<ViewMessage>[] });
    }
  } else out = exchangesOfNow(t);
  memo?.ex.set(t, out as ThreadExchange<ViewMessage>[]);
  return out;
}

/**
 * A pure reading of a thread by another file, kept as exchangesOf keeps its own: once per thread in a read, and across
 * reads for a read-only thread under the same switches. `read` is the reading and its key: one function, made once.
 */
export function keptReading<T extends object, R>(t: T, read: { of: (t: T) => R; kept: WeakMap<object, { switches: string; out: R }> }): R {
  const mine = memo?.readings.get(t);
  if (mine?.has(read)) return mine.get(read) as R;
  let out: R;
  if (isReadOnlyThread(t)) {
    const switches = switchesRead();
    const was = read.kept.get(t);
    if (was && was.switches === switches) out = was.out;
    else { out = freezeKept(read.of(t)); read.kept.set(t, { switches, out }); }
  } else out = read.of(t);
  if (mine) mine.set(read, out);
  else memo?.readings.set(t, new Map([[read, out]]));
  return out;
}

/**
 * `t` with only the messages his card shows (cardMessages): `t` itself when that is all of them, else
 * one copy per thread in a read, and across reads for a read-only thread while the same messages
 * are shown, so the readings kept per object hold for it.
 */
function cardOnly<M extends ViewMessage, T extends ViewThread<M>>(t: T, now: number): T {
  const messages = cardMessages(t, now);
  if (messages === t.messages) return t;
  const kept = isReadOnlyThread(t);
  const had = (memo?.card.get(t) ?? (kept ? keptCards.get(t) : undefined)) as T | undefined;
  if (had && had.messages.length === messages.length && had.messages.every((m, i) => m === messages[i])) return had;
  const copy = { ...t, messages };
  memo?.card.set(t, copy);
  // The cut of a read-only thread is read only too, and the same cut while no join's check is due.
  if (kept) { markReadOnly(copy); keptCards.set(t, copy); }
  return copy;
}
const keptCards = new WeakMap<object, object>();

/**
 * The exchange of `t` whose answer its summary is (thread-reply-view.ts summaryHost), over the
 * messages his card shows (the list route's `reply_of`): once per thread in a read, and across reads
 * for a read-only thread while its card's exchanges are the same object (the card is one object while
 * it shows the same messages, cardOnly; its exchanges are kept with it under the switches, exchangesOf).
 * summaryHost reads nothing else but the card's own summary fields, so the host is the host of those
 * exchanges, whatever switch was in force when they were worked out. Main's Threads read worked it out
 * for every thread on every read (2026-12-14, his data: 5 ms of a read).
 */
export function cardHost<M extends ViewMessage>(t: ViewThread<M>, now: number = Date.now()): ThreadExchange<M> | undefined {
  const hit = memo?.host.get(t);
  if (hit !== undefined) return (hit ?? undefined) as ThreadExchange<M> | undefined;
  const host = mayHaveHost(t) ? hostOfCard(cardOnly(t, now)) : undefined;
  memo?.host.set(t, host ?? null);
  return host;
}
function hostOfCard<M extends ViewMessage>(card: ViewThread<M>): ThreadExchange<M> | undefined {
  const exchanges = exchangesOf(card);
  if (!isReadOnlyThread(card)) return hostNow(card, exchanges);
  const kept = keptHosts.get(card);
  if (kept && kept.exchanges === exchanges) return (kept.host ?? undefined) as ThreadExchange<M> | undefined;
  const host = hostNow(card, exchanges);
  keptHosts.set(card, { exchanges, host: host ?? null });
  return host;
}
const keptHosts = new WeakMap<object, { exchanges: readonly object[]; host: ThreadExchange<ViewMessage> | null }>();
let hostsWorked = 0;
/** How many times cardHost worked a summary's host out (the work-per-read guard). */
export const cardHostsWorkedOut = (): number => hostsWorked;
function hostNow<M extends ViewMessage>(card: ViewThread<M>, exchanges: readonly ThreadExchange<M>[]): ThreadExchange<M> | undefined {
  hostsWorked++;
  return summaryHost(card, exchanges, NONE, true);
}

/**
 * The first post is his own words (he opened the thread himself, `by: 'human'`): never words for him to
 * read. The ONE rule for it: the exchange it makes is read from the start (exchangesOf `known`), so no
 * entry, no count of the sweep, no news and no "last unread" of the server waits on it, and the page
 * draws it as his, with no Acknowledge (web thread-message-rows.ts). 2026-12-21 the page alone took the
 * Acknowledge off his opener: the sweep still counted it and the server still kept the card open for
 * it, so one Enter read the reply and left a box no key could read. Pure.
 */
export const hisOpener = (o: { by?: string } | null | undefined): boolean => o?.by === 'human';

/** When a merge put the summary on this card (OrgThread.replyJoined), or '' for one written here. Pure. */
const summaryJoinedAt = (t: Pick<ViewThread, 'reply' | 'replyJoined'>): string =>
  t.replyJoined?.at && t.replyJoined.key === replyKeyOf(cardSays(t)?.text) ? t.replyJoined.at : '';

/** `at`, something he did on this card, when it can have read the summary: '' when a merge brought the summary after it. Every reader that compares the two asks this. Pure. */
export const onSummarySince = (t: Pick<ViewThread, 'reply' | 'replyJoined'>, at: string | undefined): string => (at && at > summaryJoinedAt(t) ? at : '');

/** When the summary reached this card: when it was written, or later, when a merge brought it. Pure. */
export function summaryReachedAt(t: Pick<ViewThread, 'reply' | 'replyAt' | 'replyJoined'>): string {
  const [written, joined] = [t.replyAt ?? '', summaryJoinedAt(t)];
  return joined > written ? joined : written;
}

function exchangesOfNow<M extends ViewMessage>(t: ViewThread<M>): ThreadExchange<M>[] {
  exchangesWorked++;
  const out: ThreadExchange<M>[] = [];
  const knownThrough = t.known ? t.messages.findIndex((m) => m.id === t.known!.through) : -1;
  const ackedByHim = t.closed?.by === 'human';
  if (t.opener) {
    const o = t.opener;
    out.push({ n: 0, messages: [], opener: o, known: hisOpener(o) || ackedByHim || (!!t.ackedAt && t.ackedAt >= o.at) || t.entriesRead?.opener === o.at || openerAnswered(t) || readAfter(o, t.reactedAt) || t.messages.some((m) => readsWhatCameBefore(m) && readAfter(o, m.at)) });
  }
  // Read once per thread, not once per exchange (review round 1 of 2026-12-06, M6): whether any
  // message carries a read time, and from each place on the newest message of his that reads what
  // came before it (readAfter only grows with his time, so the newest one decides `later`).
  const anyRead = t.messages.some((m) => m.readAt);
  const reactsFrom: string[] = new Array(t.messages.length + 1).fill('');
  for (let k = t.messages.length - 1; k >= 0; k--) {
    const m = t.messages[k]!;
    reactsFrom[k] = readsWhatCameBefore(m) && m.at > reactsFrom[k + 1]! ? m.at : reactsFrom[k + 1]!;
  }
  let n = 1;
  let i = 0;
  while (i < t.messages.length) {
    const first = t.messages[i];
    let j = i + 1;
    let answer = markedAnswer(first);
    // The same answer (one reply to two messages sent in a row), or the unanswered tail; or one reply
    // filed whole under one and in part under the other (one-reply.ts oneReplyOf): one exchange, its
    // answer the words that hold the other's, never the same words in two (2026-12-19, "only one").
    const joins = (m: M | undefined): boolean => {
      if (!m) return false;
      if (sameAnswer(answer, markedAnswer(m))) return true;
      const one = oneReplyOf(answer, markedAnswer(m), m.at);
      if (one) answer = one;
      return !!one;
    };
    while (j < t.messages.length && joins(t.messages[j])) j++;
    // A message of his whose reply Walnut did not find, sent before that same reply covered a later
    // one, was covered by it too: one exchange, never the reply twice around it.
    if (answer) {
      for (let k = j; k < t.messages.length && !t.messages[k].answer && t.messages[k].at < answer.at; k++) {
        if (joins(t.messages[k + 1])) j = k + 2;
      }
      while (j < t.messages.length && joins(t.messages[j])) j++;
    }
    const messages = t.messages.slice(i, j);
    // The message whose answer the exchange shows: one reply's words joined from a later message's
    // answer (oneReplyOf may pick it) are read by that message's record, never the first's.
    const owner = answer && answer !== markedAnswer(first) ? messages.find((m) => sameAnswer(markedAnswer(m), answer)) ?? first : first;
    // On this card since: what he did here before it came never read it (joinedCardAt).
    const joined = joinedCardAt(owner);
    const later = !!answer && !!reactsFrom[j] && readAfter(answer, reactsFrom[j]) && reactsFrom[j]! > joined;
    const read = messages.some((m) => !!answer && !!m.readAt && m.readAt >= seenFrom(answer));
    const marked = !t.reactedAt && !anyRead && knownThrough >= i
      && (!t.known?.at || !answer || t.known.at >= seenFrom(answer)) && (!joined || (t.known?.at ?? '') > joined);
    // His Acknowledge covers every answer given before it, one Walnut attached from the chat later too
    // (2026-11-24, the threads inspection, item 10: such an answer reopened a card closed for his Acknowledge).
    const beforeAck = !!answer && !!t.ackedAt && t.ackedAt >= answer.at && t.ackedAt > joined;
    // Holding words, a hand-off row or an answer from before parts that the node's later result there
    // replaced (thread-answer-facts.ts holdReplaced), or the reply this
    // slot was filed as, which the node corrected since (a later reply's `replaces`, read only with
    // the reply as the card in force: thread-answer-replaced.ts): history, nothing for him to read or acknowledge.
    // The record's reading, never the told one: this marks words read, and the fact must change nothing unread.
    const replaced = !!answer && replyCardRead() && (holdReplaced(t, owner) || answerReplacedInRequests(t, owner));
    // Holding words (threads_holding_ack) filed before the switch came on: read (heldBeforeSwitch).
    // Every later one is read by exactly the rules above, as an answer is.
    const passed = !!answer && isInterim(owner) && holdingAckRead() && heldBeforeSwitch(answer);
    // Holding words with real words (heldForHisAct): read only by his own act on their box, its read
    // mark (written only for such an act), his Acknowledge or close of the card; never by a later message
    // of his elsewhere (`later`) nor the node's known mark (`marked`).
    const hisActOnly = !!answer && heldForHisAct(answer);
    const known = !!answer && (hisActOnly ? read || ackedByHim || beforeAck || replaced : later || read || ackedByHim || marked || beforeAck || replaced || passed);
    out.push({ n, messages, ...(answer ? { answer } : {}), known });
    n += messages.length;
    i = j;
  }
  return out;
}

function sameAnswer(a: ViewMessage['answer'], b: ViewMessage['answer']): boolean {
  if (!a || !b) return !a && !b;
  return a.at === b.at && a.text === b.text;
}

/** The node's words that wait on his reaction: answered (or posted), and he has not written since. */
export function unreactedAnswers(t: ViewThread): number {
  return exchangesOf(t).filter((x) => (x.answer || x.opener) && !x.known && !isInterim(x)).length;
}

/**
 * What a card shows: its summary line on top, the answers he has not reacted to, and his messages
 * after the node's newest reply still waiting for one (an older message no reply was ever found for
 * is history, not news; one the node's summary came after has that summary as its reply).
 */
export interface CardView<M extends ViewMessage = ViewMessage> {
  summary: SummaryLine<M>;
  unread: ThreadExchange<M>[];
  waiting: ThreadExchange<M>[];
  /**
   * With the `reply` option only: the card's body, every exchange and node word he has not reacted
   * to, oldest first, each answer whole, the description inside the entry it is
   * (thread-card-entries.ts). Beside the three above, which keep their meaning for the folded row,
   * the counts and every other reader.
   */
  entries?: CardEntry<M>[];
  /**
   * With the `reply` option only: the exchanges of `waiting` that still ask the node for an answer:
   * one on holding words, or his messages with none yet of which one asks an answer (asksAnswer: a
   * plain reaction, "ok, thanks", or a letter's message asks none). The boxed card draws only these
   * as "No answer yet" (threads_card_boxes, review round 2, R2-1); the rest of his messages is history.
   */
  asks?: ThreadExchange<M>[];
}

/**
 * The line on top of every card (2026-11-08, the user, on a card with only the node's answer and the
 * Conversation toggle: "no summary at all ... I should not need to open it"): the node's summary,
 * else Walnut's own stand-in until the node writes one: the first sentence of the node's latest
 * answer (or its first post), else what he asks (`ask`) in the node's words, else that there is no
 * answer yet. Never empty.
 */
export interface SummaryLine<M extends ViewMessage = ViewMessage> {
  text: string;
  by: 'node' | 'walnut';
  /** Where Walnut's stand-in came from. */
  from?: 'answer' | 'opener' | 'ask' | 'none';
  /** The node's summary predates his latest message (summaryBehindHim): the card says so until it is rewritten. */
  stale?: boolean;
  /** The exchange a stand-in from an answer or the opener was cut from: the writer of its words is the line's writer. */
  exchange?: ThreadExchange<M>;
  /** With cardView's `reply` option: the text is the node's reply whole, its description (thread-reply-view.ts), written at `at`. */
  whole?: true;
  at?: string;
  /**
   * The result the reply replaced while he had not seen it (reply-earlier.ts),
   * apart from `text`, which is the description alone: the client draws it as its own note under
   * the reply's box (EARLIER_LABEL, earlierHeadFor), never inside it (review round 1, S2).
   */
  earlier?: string;
}

/** How a card reads. `reply`: the reply is the card (thread-reply-view.ts). */
export interface CardViewOptions { reply?: boolean }

/** How much of an answer Walnut's stand-in line keeps: its first sentence of at least STAND_IN_MIN characters, at most STAND_IN_MAX. */
export const STAND_IN_MAX = 160;
const STAND_IN_MIN = 12;

let cardsWorked = 0;
/** How many cards cardView built (the work-per-press guard: tests/core/org/thread-ack-many.test.ts). */
export const cardsWorkedOut = (): number => cardsWorked;

export function cardView<M extends ViewMessage>(whole: ViewThread<M>, shared: ReadonlySet<string> = NONE, opts: CardViewOptions = {}): CardView<M> {
  cardsWorked++;
  // A message joined only for its timing is not on the card until the node checked it is this subject.
  const shown = cardMessages(whole);
  const t = shown === whole.messages ? whole : { ...whole, messages: shown };
  const exchanges = exchangesOf(t);
  // With the reply option a holding part is no reply yet, whatever the thread's state: his message
  // still waits (heldOpen), on a card the node calls answered or done too (review round 3, M3). The
  // record's reading, never the told one: which boxes the card draws and what reads as unread follow it;
  // only a box's time line tells the later result (thread-card-boxes-model.ts boxFootOf).
  const holds = (x: ThreadExchange<M>) => !!opts.reply && heldOpen(t, x);
  let lastSaid = -1;
  exchanges.forEach((x, i) => { if ((x.answer && !holds(x)) || x.opener) lastSaid = i; });
  // The newer of the stored description and the newest answer, whole; the answer it is never shows twice.
  const described = opts.reply ? replyDescription(t, exchanges, shared, summaryAt(t)) : undefined;
  // With the reply option a holding part is never an unread answer, open or not (isInterim).
  const unread = (described ? unreadOf(t, exchanges, shared, true).filter((x) => x !== described.exchange && !answerIsDescription(x.answer?.text, described.text, t.replyIs === 'reply')) : unreadOf(t, exchanges, shared)).filter((x) => !(opts.reply && isInterim(x)));
  // His words after the node's newest reply, a filed answer or its summary (thread-reply-standing.ts),
  // and with the reply option every message of his whose answer is only a holding part. With the
  // reply option filed answers answer his messages up to his newest answered one, by his messages'
  // own times (thread-answer-facts.ts answeredUpTo, the sweep's rule too), never by their place in the
  // store nor by when an answer was filed; only the summary is read by its time (review of 2026-12-06).
  const { repliedAt, summaryRepliedAt } = replyStanding(t);
  const since = opts.reply ? summaryRepliedAt : repliedAt;
  const upTo = opts.reply ? answeredUpTo(t) : '';
  const after = (opts.reply ? exchanges : exchanges.slice(lastSaid + 1)).filter((x) => !x.answer && !x.opener && x.messages.some((m) => m.at > upTo && reachedAt(m) > since));
  const waiting = opts.reply ? exchanges.filter((x) => holds(x) || after.includes(x)) : after;
  let summary: SummaryLine<M>;
  const at = described?.at ? { at: described.at } : {};
  if (described?.exchange && !described.stored) summary = { text: described.text, by: 'node', from: 'answer', exchange: described.exchange, whole: true, ...at };
  else if (described) {
    // The result this part replaced, while he has not seen it: one earlier note under the reply (reply-earlier.ts).
    const note = earlierNoteOf(t);
    const earlier = note && summaryUnread(t) ? note : undefined;
    // A stored description that is the node's words there (summaryHost: an answer, or the first post) names them: one thing, drawn once.
    summary = { text: described.text, by: 'node', whole: true, ...at, ...(described.exchange ? { exchange: described.exchange } : {}), ...(earlier ? { earlier } : {}), ...(summaryBehindHim(t) ? { stale: true } : {}) };
  }
  // Without the reply option the summary is drawn with its earlier note inside it, as stored (a client's read sends the note apart: drawnSummary).
  else if (cardSays(t)?.text.trim()) summary = { text: replyWithNote(t), by: 'node', ...(summaryBehindHim(t) ? { stale: true } : {}) };
  else {
    // The newest of the node's own words on the thread, never one reply shared with another thread.
    const said = exchanges.filter((x) => (x.answer || x.opener) && !x.messages.some((m) => shared.has(m.id)));
    const src = said[said.length - 1];
    const text = src ? plainLine(src.answer?.text ?? src.opener!.text) : '';
    // The answer itself stays on the card whole: the line is its headline, not a replacement.
    if (src && text) summary = { text, by: 'walnut', from: src.opener ? 'opener' : 'answer', exchange: src };
    else if (t.ask?.trim()) summary = { text: t.ask.trim(), by: 'walnut', from: 'ask' };
    // Nothing from the node yet: say so, never echo his own words back (2026-11-01, the user: "you
    // definitely haven't answered ... you don't need to put it in this thread").
    else summary = { text: NO_ANSWER_YET, by: 'walnut', from: 'none' };
  }
  if (!opts.reply) return { summary, unread, waiting };
  const unreadNow = summaryUnread(t);
  const note = unreadNow ? earlierNoteOf(t) : undefined;
  const describedAt = summaryAt(t);
  const host = summaryHost(t, exchanges, shared, true) ?? null;
  const joined = (host || t.state === 'needs') && joinedNoteUnread(t) ? carriedNoteText(t) : undefined;
  const entries = cardEntriesOf({
    exchanges, shared, description: descriptionOf(t)?.trim() ?? '', ...(describedAt ? { describedAt } : {}), host, ...(joined ? { joined } : {}),
    descriptionUnread: unreadNow, ...(note ? { earlier: note } : {}),
  });
  const asks = waiting.filter((x) => !!x.answer || x.messages.some(asksAnswer));
  return { summary, unread, waiting, entries, asks };
}

/** The node's words he has not reacted to that no summary superseded (the stand-in line not counted). */
function unreadOf<M extends ViewMessage>(t: ViewThread<M>, exchanges: ThreadExchange<M>[], shared: ReadonlySet<string>, reply = false): ThreadExchange<M>[] {
  // A later reply part never covers an answer he has not seen (reply-earlier.ts keeps no note of it: it is listed here).
  return exchanges.filter((x) => (x.answer || x.opener) && !x.known && !x.messages.some((m) => shared.has(m.id)) && (reply || !supersededBySummary(t, x)));
}

/** Markdown and markup to one plain paragraph of at most STAND_IN_MAX characters (by code point). */
export function plainLine(text: string): string {
  const flat = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .split('\n')
    .filter((l) => !/^\s*About\b/.test(l))
    .map((l) => l.replace(/^\s*(?:#+|>+|[-*+]|\d+[.)])\s+/, '').replace(/[*_`~]+/g, '').replace(/\[((?:\\.|[^\]\\])*)\]\([^)]*\)/g, (_, words: string) => words.replace(/\\([[\]\\])/g, '$1')).trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Its first sentence, when one ends early enough: a headline, the answer below has the rest.
  const end = flat.slice(STAND_IN_MIN).search(/[\u3002\uff01\uff1f]|[.!?](?=\s|$)/);
  const head = end >= 0 && STAND_IN_MIN + end < STAND_IN_MAX ? flat.slice(0, STAND_IN_MIN + end + 1) : flat;
  const points = Array.from(head);
  return points.length <= STAND_IN_MAX ? head : `${points.slice(0, STAND_IN_MAX - 1).join('').trimEnd()}\u2026`;
}

/**
 * What the thread asks, as the node wrote it: its ask; with none, its summary's first sentence.
 * Never its title: a topic ("Talos node image") names no decision. The store judges a change of the
 * owner's thread by the same words (threads-store.ts patchThread). The words as they are stored: what a
 * card asks him now is kept-served.ts's to say, since a card may keep a question under newer words. Pure.
 */
export function threadAskText(t: { ask?: string; reply?: string }): string | null {
  if (t.ask?.trim()) return t.ask;
  // A label in front of it ("Needs you:", "Decision:") is not what it asks.
  const head = (t.reply ? plainLine(t.reply) : '').replace(/^[^:.!?\n]{1,24}:\s+/u, '').trim();
  return head || null;
}

/**
 * The node owes this thread a summary: it has none while its own words are on the thread, or an
 * answer came after the summary that the summary does not cover (supersededBySummary). Pure; the
 * `threads-tidy` reminder asks for it.
 */
export function summaryOwed(t: ViewThread): boolean {
  if (summaryBehindHim(t)) return true;
  const xs = exchangesOf(t);
  const said = xs.filter((x) => x.answer || x.opener);
  if (!said.length) return false;
  const s = summaryAt(t);
  if (!cardSays(t)?.text.trim()) return true;
  if (!s) return false;
  return said.some((x) => !!x.answer && x.answer.at > s && !supersededBySummary(t, x));
}

const NONE: ReadonlySet<string> = new Set();

/**
 * An answer written in the same turn as a summary, or one the summary was rewritten after, is that
 * summary's background: within this of the summary it was covered by it.
 */
export const SUMMARY_COVERS_MS = 10 * 60_000;

/**
 * The card shows the newest of the node's words, never an older answer under a newer summary
 * (2026-11-07, the user, on a card that showed the new summary and the superseded answer under it).
 * A summary written after his message covers the answer to it when the answer came before the
 * summary or in the same turn (within SUMMARY_COVERS_MS); a thread the node opened, once it wrote a
 * summary after its first post. The answer still reads in the conversation.
 */
export function supersededBySummary(t: ViewThread, x: Pick<ThreadExchange, 'messages' | 'answer' | 'opener'>): boolean {
  const s = summaryAt(t);
  if (!s) return false;
  // Every summary was written after the thread's first post.
  if (x.opener) return s >= x.opener.at;
  if (!x.answer) return false;
  // An old summary cannot cover a late answer arriving after the user's reaction.
  const reaction = threadReactionAt(t);
  if (reaction && s <= reaction && seenFrom(x.answer) > reaction) return false;
  if (t.messages.some((m) => m.readAt) && s < x.answer.at) return false;
  // A thread no write has touched since replyAt existed: the node's last change stands in, newer
  // than the answer. Any write stamps replyAt first (stampLegacyReplyAt), so an answer that came
  // later is judged by the stamped time, never by a state or title write after it (review
  // 2026-11-07). Checked on the user's real threads: each answer this hides there is one the newer
  // summary covers (his third card).
  if (!t.replyAt) return s > x.answer.at;
  const asked = x.messages[x.messages.length - 1]?.at ?? '';
  return s > asked && Date.parse(x.answer.at) - Date.parse(s) <= SUMMARY_COVERS_MS;
}

/**
 * No answer: one reply under messages of two threads is his to read on each, until he acts on that one (2026-12-29). It was
 * counted on neither (2026-11-01, when a reply was filed whole under every message of its turn), so with threads_conversation_status off a result he never read asked him nowhere, and
 * the Undo of a merge of two such cards was refused as if it read it.
 */
export function sharedAnswers(_threads: ReadonlyArray<{ id: string; messages: readonly ViewMessage[] }>): Set<string> {
  return new Set();
}

/**
 * Is this thread put aside now? Until its date, unless real news came since he snoozed it: a
 * message of his, or an answer of the node's (2026-11-02, the user: "in thread has a snoozed
 * section, also a snoozed button"). A move to needs or answered takes the snooze off in the model.
 * A node's own wait (thread-wait-time.ts) puts nothing away that he has not read, and no question he has not
 * answered: until he does, the card stands where it would with no snooze. His own press puts it aside, read or not.
 */
export function snoozedNow(t: ViewThread, now: number = Date.now()): boolean {
  const s = t.snoozed;
  if (!s || t.closed || !(Date.parse(s.until) > now)) return false;
  if (newsSince(t, s)) return false;
  return !s.by || s.by === 'human' || !(staysToRead(t, now) || questionLeft(t));
}
/**
 * It keeps a question of the node he has not answered: the card's own while it is in needs, its task's, whose place it holds for as long as the report asks it
 * (thread-report-ask.ts), or one a write left open (undecided.ts). 2026-12-26: Walnut's own 4 h wait was put on the card
 * opened for a task's question, and the question went off his page a minute after it was asked, for he had snoozed nothing.
 */
export const questionLeft = (t: ViewThread): boolean => (t as { state?: string }).state === 'needs' || !!t.heldAsk || !!t.reportAsk || [t.opener, ...t.messages].some((h) => ((h as { replies?: Array<Parameters<typeof waitsByMark>[0]> } | undefined)?.replies ?? []).some(waitsByMark));
/** Holds something he has not read that keeps the card in his sight whatever its state, over a node's own wait too. */
export const staysToRead = (t: ViewThread, now: number = Date.now()): boolean => hasUnreadReply(t, {}, now) || choiceLeftUnread(t) || newsLeft(t);

/** A numbered reply says something for him (a result or news, however short) and he has not acted on it (thread-requests.ts). */
export const newsOpen = (replies: readonly unknown[] | undefined): boolean =>
  !!replies?.some((r) => { const { kind, acted } = r as { kind?: unknown; acted?: unknown }; return !acted && (kind === 'answer' || kind === 'update'); });
const newsLeft = (t: { opener?: unknown; messages: readonly unknown[] }): boolean =>
  [t.opener, ...t.messages].some((h) => newsOpen((h as { replies?: readonly unknown[] } | undefined)?.replies));

/** Open here and not waiting on him already: a thread the task's own ask can go on (thread-report-ask.ts), or the status question asks about (status-threads.ts). */
export function openNotWaiting(t: { closed?: unknown; movedTo?: unknown; state: string }): boolean {
  return !t.closed && !t.movedTo && t.state !== 'needs';
}

/**
 * In his Watching group now (2026-11-23, the user: a watch is "its own category ... at the same time
 * it is in Watching", the way a task's watch is): open, here (not moved to another node), watched.
 */
export function watchedNow(t: Pick<ViewThread, 'watched' | 'closed'> & { movedTo?: unknown }): boolean {
  return !!t.watched && !t.closed && !t.movedTo;
}

/**
 * His Watching group: every thread he (or the node) watches, whatever its state or group, oldest
 * watch first, so a new watch lands at the bottom and a drag places one (`watched.at`, the task
 * Watching's order). Each is still drawn in its own group as well. Pure.
 */
export function watchingOf<T extends Pick<ViewThread, 'watched' | 'closed'> & { id: string; movedTo?: unknown }>(threads: readonly T[]): T[] {
  return threads.filter(watchedNow).sort((a, b) => a.watched!.at.localeCompare(b.watched!.at) || a.id.localeCompare(b.id));
}

/**
 * A message of his or an answer of the node's came after the snooze `s` was set (a holding part is no answer: isInterim; nor are
 * words under his thanks that add nothing new: forAct). Words that only tell him (wip, snoozed) and a reply that
 * grew in place are no news to a snooze of his own (news-ends-snooze.ts, which takes it off when news is filed); they end a wait the node set.
 */
export function newsSince(t: ViewThread, s: { at: string; by?: string }): boolean {
  const his = !s.by || s.by === 'human';
  return t.messages.some((m) => m.at > s.at || (!!m.answer && !isInterim(m) && !m.answer.forAct && m.answer.at > s.at && !(his && noNewReply(m, s.at))));
}
/** The replies under his message `m` hold none filed since `at` that is more than told him: only told words, words the agent says are done and nothing for him, or a reply that grew in place. False with no replies kept there. */
function noNewReply(m: unknown, at: string): boolean {
  const all = (m as { replies?: ReadonlyArray<{ filedAt: string; told?: boolean; acted?: { how?: string } }> }).replies ?? [];
  return all.length > 0 && !all.some((r) => r.filedAt > at && r.told !== true && r.acted?.how !== 'done');
}

let hisByActs: (t: ViewThread & { state: string }, now: number) => boolean | undefined = () => undefined;
/** The status rule (thread-status5.ts, which reads this file) hands in whether an open thread has anything he has not acted on; undefined with its switch off. */
export function setHisByActs(fn: typeof hisByActs): void { hisByActs = fn; }

/**
 * Does his Threads view show this thread? With threads_conversation_status, whenever its status is Needs you: his acts
 * on its messages say so, never a read mark beside them (thread-status5.ts). Without: only when it has something for him: he must decide
 * (needs) or the result is in (answered). A new thread, one he just wrote in (working) and one in
 * progress are the node's move, out of his sight with the node's chat answer on it too (2026-11-01,
 * the user: "if i reply to a thread, it shoud go out of the thread immediately instead of just show
 * working"; 2026-11-07, of a working card showing only who took it: "before it replies, what is the
 * use?"), until it is overdue with something for him; pending stays out (the node judged it no news).
 */
export function shownToHim<M extends ViewMessage>(t: ViewThread<M> & { state: string }, shared: ReadonlySet<string> = NONE, now: number = Date.now()): boolean {
  if (t.closed) return false;
  if (snoozedNow(t, now)) return false;
  const byActs = hisByActs(t, now);
  if (byActs !== undefined) return byActs;
  if (t.state === 'needs') return true;
  // A reply to his own words he has not read keeps the card in his sight whatever its state, the
  // work going on beside it (hasUnreadReply).
  if (hasUnreadReply(t, {}, now)) return true;
  // So does a box his card drew when he chose that he has not read since (threads_choice_reads_box).
  if (choiceLeftUnread(t, shared)) return true;
  if (t.state === 'pending') return false;
  if (t.state === 'answered') return hasThreadNews(t, shared);
  // New or working: the node's move, out of sight even with its chat answer on it (2026-11-07, the
  // user: about 20 s later the real reply comes, "before it replies, what is the use?"), until the
  // node has let it sit past the reminder and there is something for him on it.
  return overdueShown(t, shared, now);
}

/**
 * A reply to words he typed that he has not read is on the thread
 * (thread-answer-facts.ts unreadReplyOf): the card stays in his sight and counts, whatever its state
 * (2026-12-03, the user: each follow-up he sends shows its own reply on the card, to be read or acted
 * on; a lead answered him with substance under a waiting line and its card stayed hidden). `onCard`:
 * only one he typed on the card (a Follow up), what lists a thread of a task below above it. Off,
 * never. Pure but for the switch.
 */
export function hasUnreadReply(t: ViewThread & { closed?: unknown }, opts: { onCard?: boolean } = {}, now: number = Date.now()): boolean {
  return unreadReplies(t, opts, now).length > 0;
}

/** Whether he has not acted on some of the replies stored under `messages`: his acts are the one record of it, a read mark beside them counts only where none is stored (undefined). */
function unreadByActs(messages: readonly ViewMessage[]): boolean | undefined {
  if (!statusReads()) return undefined;
  const said = messages.flatMap((m) => (m as { replies?: ReadonlyArray<{ kind: string; acted?: unknown }> }).replies ?? []).filter((r) => r.kind !== 'ask');
  return said.length ? said.some((r) => !r.acted && r.kind !== 'working') : undefined;
}

/**
 * The exchanges hasUnreadReply finds: each a reply for him under his words he has not read
 * (unreadReplyOf), oldest first; none with the switch off or the thread closed. Pure but for the switch.
 */
export function unreadReplies<M extends ViewMessage>(t: ViewThread<M> & { closed?: unknown }, opts: { onCard?: boolean } = {}, now: number = Date.now()): ThreadExchange<M>[] {
  if (!replyCardRead() || t.closed) return [];
  return exchangesOf(cardOnly(t, now)).filter((x) => (unreadByActs(x.messages) ?? unreadReplyOf(x)) && (!opts.onCard || x.messages.some((m) => m.via === 'follow-up' && personsReply(m))));
}

/**
 * His choice on a decision read the decision's own box alone (threads_choice_reads_box, choice-reads.ts),
 * and a box his card drew for him then is still unread: the card stays in his sight, whatever its
 * state, until he acknowledges that box (2026-12-09, the user's model, paraphrased: words for him he
 * has not acknowledged stay for his information until he acts on them). Known from what is stored
 * (choice-card-at.ts onCardAtChoice): an unread entry written before his newest choice, of the card he
 * chose on (a merge since brings nothing onto it). An entry written after it is not his choice's to
 * keep (an answer to his choice is hasUnreadReply's); a thread with no `chose` message, or the switch
 * or the reply as the card off, reads as before. `shared`: the answers shared with another thread, as
 * shownToHim reads them. The stored marks say no first when they can (olderUnreadPossible); else the
 * card is drawn once per thread object and shared set in a read (inViewMemo). Pure but for the switches.
 */
export function choiceLeftUnread<M extends ViewMessage>(t: ViewThread<M> & { closed?: unknown }, shared: ReadonlySet<string> = NONE): boolean {
  if (t.closed || !choiceReadsRead() || !replyCardRead()) return false;
  const c = newestChoice(t);
  if (!c || !olderUnreadPossible(t, c, summaryAt(t), seenFrom)) return false;
  const kept = memo?.chose.get(t)?.get(shared);
  if (kept !== undefined) return kept;
  const out = (cardView(t, shared, { reply: true }).entries ?? []).some((e) => onCardAtChoice(t, c, e, e.exchange?.answer ? seenFrom(e.exchange.answer) : e.at));
  if (memo) {
    let bySet = memo.chose.get(t);
    if (!bySet) memo.chose.set(t, (bySet = new Map()));
    bySet.set(shared, out);
  }
  return out;
}

/** The reaction receipt survives splitting out the follow-up; older files infer it from his messages. */
export function threadReactionAt(t: ViewThread): string {
  return t.messages.reduce((last, m) => readsWhatCameBefore(m) && m.at > last ? m.at : last, t.reactedAt ?? '');
}

/**
 * Its summary is a status line's, written after he acknowledged its result with no word of his since:
 * the node's routine words of each turn, never news for him, wherever it was placed (2026-11-23, the
 * user, of a card a line rewrote every turn after the node placed it Waiting: "I already ack, but how
 * it come back"). The line wrote it while `lineReplyAt` equals `replyAt` (a summary written before that
 * mark existed: a line moved its state after the ack, `lineState`). Pure.
 */
export function lineWordsSinceAck(t: ViewThread): boolean {
  if (!t.ackedAt || t.ackedResult === false || !t.replyAt || t.replyAt <= t.ackedAt) return false;
  // A merge brought them here since: a result of another card, no routine words about this one's.
  if (summaryJoinedAt(t) > t.ackedAt) return false;
  if (t.messages.some((m) => m.at > t.ackedAt! && readsAsReaction(m))) return false;
  return t.lineReplyAt !== undefined ? t.lineReplyAt === t.replyAt : !!t.lineState && t.lineState >= t.ackedAt;
}

/**
 * The words of the summary his reaction must have had time to read: the whole summary, its earlier
 * note included (a note most often keeps a result he has not seen), except where a merge marked the
 * note as holding only words he had read or progress (`seenNote`, the digest of the `reply` it wrote:
 * thread-merge-carry.ts): there its own words alone, so a note a merge adds under a summary he read
 * does not make it unread again (2026-12-06 review: his "thanks" 8 s after a 130-character result read
 * it; the same card with a 200-character progress note under it read as unread). No mark, or one a
 * later write left behind: the whole text, as before.
 *
 * One verdict on both shapes a thread comes in (2026-12-07): the stored one keeps its note inside
 * `reply`; the one a client is sent (thread-reply-view.ts drawnSummary) has `reply` the summary alone
 * and the note in `replyEarlier`, its mark (when it holds) rebased onto that `reply`. Both are read as
 * the one text the same join builds (joinedNote): the summary's own words, then its note, the one kept
 * beside it (earlierNoteOf: a client's copy, or a reply's part stored with its note whole, as the card
 * draws it) or else the one inside `reply`, so the text is identical for a thread and for
 * drawnSummary(thread) (review of 2026-12-07: the stored text kept its nested earlier labels and its
 * own label, the client's did not, 1 to 79 characters apart). A summary with no note, or a note alone,
 * is its `reply`. Every reader of "is the summary unread" asks this, never `reply` alone
 * (tests/core/org/summary-read-text-guard.test.ts). Pure.
 */
export function summaryReadText(t: Pick<ViewThread, 'reply' | 'replyEarlier' | 'replyKey' | 'seenNote'>): string {
  const { head, note } = carriedNote(t);
  if (noteSeen(t)) return head;
  const kept = earlierNoteOf(t) ?? note;
  return kept && head ? joinedNote(head, kept) : cardSays(t)?.text ?? '';
}

/**
 * The summary is unread and no unread reply on the card says it (none is there, or the summary is the
 * node's own update): only an answered card shows it, in working it would leave his sight. Pure.
 */
export function shownOnlyAnswered(t: ViewThread & { closed?: unknown }): boolean {
  return summaryUnread(t) && (!hasUnreadReply({ ...t, state: 'working' }) || joinedNoteUnread(t) || !summaryHost(t, exchangesOf(t), NONE, true));
}

/** The summary is newer than what he read of it: his reaction after he could read it, or his own Acknowledge. Pure. */
export function summaryUnread(t: ViewThread): boolean {
  const hit = memo?.unread.get(t);
  if (hit !== undefined) return hit;
  const out = summaryUnreadNow(t);
  memo?.unread.set(t, out);
  return out;
}

function summaryUnreadNow(t: ViewThread): boolean {
  // One reply is one thing: a summary that is an answer there (summaryHost) is read when that answer
  // is, and holding words are never news (2026-12-05: a summary that was his read answer kept a card
  // in Needs you for good).
  // His own reads only: an agent's known mark never reads a summary (thread-reaction-ratchet.test.ts).
  const his = mayHaveHost(t) ? exchangesOf(t.known && t.known.by !== 'human' ? { ...t, known: undefined } : t) : [];
  const host = his.length ? summaryHost(t, his, NONE, true) : undefined;
  // Unless a merge put another card's result under it: that is read by its own Acknowledge.
  if (host) return (!host.known && !isInterim(host)) || joinedNoteUnread(t);
  // His own words (what he answered a letter or a Board choice with) are never his to read: a node's note they carry still is.
  if (t.reply_by === 'human' && !carriedNoteText(t)) return false;
  // A summary no answer holds (the node's own update) is read only by him: its own Acknowledge, a
  // whole-card press or his reaction after it; reading a later answer never reads it (review round 1
  // of 2026-12-06, M1).
  // What he did here before a merge brought it never read it.
  const reaction = onSummarySince(t, threadReactionAt(t));
  const summary = summaryAt(t);
  // His reaction reads the summary only when it came after he could read it (readAfter); his own
  // Acknowledge (a human known mark) always does.
  const reacted = summary && cardSays(t)?.text.trim() && !readAfter({ at: summary, text: summaryReadText(t) }, reaction) ? '' : reaction;
  const summaryRead = t.known?.by === 'human' && onSummarySince(t, t.known.at) > reacted ? t.known.at! : reacted;
  // He acknowledged this description on its own (its box): read while it is still the one of that time.
  if (summary && t.entriesRead?.description === summary) return false;
  return !!(cardSays(t)?.text.trim() && summary && summary > summaryRead && (t.replyAt || !t.known && !t.reactedAt) && !lineWordsSinceAck(t));
}

/**
 * The earlier note a write carried with the summary (thread-reply-view.ts carriedNote: the result it
 * replaced while he had not seen it), kept beside the summary or in its end. It has no read state of
 * its own: it is read exactly when its summary is (summaryUnread), as every client draws it (review
 * round 2 of 2026-12-06). What an answer or the first post on the card says is that box, never the
 * note's too: two merges in a row join both cards' answers in one note, and each came back unread,
 * the one he had acknowledged with it (2026-12-24). Pure.
 */
export function carriedNoteText(t: ViewThread): string | undefined {
  const note = (earlierNoteOf(t) ?? carriedNote(t).note)?.trim();
  return note ? unsaidOf(note, [t.opener?.text, ...t.messages.map((m) => answerTo(m)?.text)]) || undefined : undefined;
}

/**
 * A merge put a result he has not read under this summary as its note, and he has not read it since: not
 * by the summary's own Acknowledge, his Acknowledge of the card or a word of his. Where the summary is an
 * answer of its own, or the decision he is asked, reading that reads no note (2026-12-24): the note is
 * then an entry of its own (cardView `joined`), and his choice leaves it unread (choice-reads-seen.ts decisionReads). Pure.
 */
export function joinedNoteUnread(t: ViewThread): boolean {
  const joined = summaryJoinedAt(t);
  const note = joined && !noteSeen(t) ? carriedNoteText(t) : undefined;
  if (!note || t.entriesRead?.description === summaryAt(t)) return false;
  const since = onSummarySince(t, threadReactionAt(t));
  return !readAfter({ at: joined, text: note }, since) && !(t.known?.by === 'human' && !!onSummarySince(t, t.known.at));
}

/** Real words after his reaction, not a state, title, task link or move, nor a line's words on what he acknowledged. */
export function hasThreadNews(t: ViewThread, shared: ReadonlySet<string> = NONE): boolean {
  if (summaryUnread(t)) return true;
  return exchangesOf(t).some((x) => (x.answer || x.opener) && !x.known && !isInterim(x)
    && !x.messages.some((m) => shared.has(m.id)));
}

/** A thread in the node's hands (new, working) with nothing new this long is overdue: Walnut wakes the node. */
export const REPLY_DUE_MS = 30 * 60_000;
/** An unchanged ask is checked at most once a day, never on the reply reminder's clock. */
export const NEEDS_QUIET_MS = 24 * 3600_000;
/** After the wake, this long more with nothing new and his view says so plainly. */
export const OVERDUE_SHOW_MS = 30 * 60_000;

export interface ThreadOverdue {
  /** `reply`: in the node's hands with no reply on the thread; `needs`: waiting on him with nothing new. */
  why: 'reply' | 'needs';
  /** The last thing that happened on it (his message, the node's write or answer, its first post). */
  since: string;
  /** When Walnut wakes the node; `showAt`: when his view says so. */
  dueAt: string;
  showAt: string;
  /** His last message has no reply: no answer filed after it and no summary of the node's since (thread-reply-standing.ts). */
  unanswered: boolean;
  /** With `unanswered`: when he wrote that message (the notice's age is his message's, never the node's last write). */
  hisAt?: string;
  /**
   * Not `unanswered`, but a message of his holds only a holding part (isInterim):
   * his question still waits for its answer, and the reminder says so.
   */
  holding?: true;
  /** A linked task is due within a day: one check before it, even after a prior quiet check. */
  deadline?: string;
}

/**
 * Has this thread waited too long for the node? (2026-11-07, the user: "one that has had no reply
 * for this long, something must be wrong: the AI should go and answer it, and if not, our system
 * reminds.") In the node's hands (new, working) REPLY_DUE_MS after the last thing on it, or waiting on
 * him (needs) NEEDS_QUIET_MS with nothing new: Walnut wakes the node once per stretch
 * (thread-recheck.ts), with at least a day between quiet checks. A linked task's deadline permits
 * one check in the day before it. OVERDUE_SHOW_MS later the card uses the same rule.
 * Answered waits on his reaction,
 * pending is the node's call and a snoozed thread is put aside: none is ever overdue, unless a question
 * of his there holds only holding words (heldOpen: owed whatever the state,
 * review round 3, M3) and the node has not answered the thread past them and past his last message
 * since (answered-since.ts: then it owes nothing, and nothing reminds it). Null when not due yet. This is the record's schedule (what lists a card for him,
 * overdueShown, and the status line's picks): what is TOLD, the card's top line and the node's
 * reminder, is toldOverdue.
 * `work` (the tasks as they stand, thread-at-work.ts handedWorkOf): a question handed on to a task
 * (ThreadAnswer.handedTo) keeps no clock while one of those tasks works, and its clock runs from
 * when the last of them changed once none does (review round 1, S5); with every question waiting
 * there so held, the thread is not overdue. Left out, it is the registered reader's (handedWorkNow:
 * every reader asks the same fact, review round 2, F1); with none, a handed question keeps his
 * message's clock.
 */
export function threadOverdue(t: ViewThread & { state: string }, now: number = Date.now(), deadline?: string, work: HandedWorkOf | undefined = handedWorkNow()): ThreadOverdue | null {
  return overdueBy(t, now, deadline, work, false);
}

/**
 * threadOverdue as he is told it: a message counts as waiting only while it still waits by the
 * server's mark (still-waits.ts toldWaits, `result_since`), so a card whose node has spoken a result
 * after every message of his carries no "still waits" line, and is due only by its state (2026-12-08).
 * Nor does one where the node wrote anything after each question that still waits (`node_wrote_since`,
 * 2026-12-24): the question says WIP on itself, and a line over newer words of the node contradicts them.
 * Read by the card's top line (overdueLine); the node's reminder keeps the record's (thread-recheck.ts). Pure.
 */
export function toldOverdue(t: ViewThread & { state: string }, now: number = Date.now(), deadline?: string, work: HandedWorkOf | undefined = handedWorkNow()): ThreadOverdue | null {
  return overdueBy(t, now, deadline, work, true);
}

/** threadOverdue by one reading of "his message still waits": the record's (waitsForAnswer), or with `told` the server's mark (toldWaits). */
function overdueBy(t: ViewThread & { state: string }, now: number, deadline: string | undefined, work: HandedWorkOf | undefined, told: boolean): ThreadOverdue | null {
  const waits = (m: ViewMessage) => (told ? toldWaits(t, m) : waitsForAnswer(t, m));
  // A question on holding words the node answered past on the thread is not owed (answered-since.ts).
  const held = (m: ViewMessage) => isInterim(m) && waits(m) && !answeredSince(t, m);
  // The task's own ask on it keeps the ask's own clock (needs-recheck.ts), never a second one.
  if (t.closed || snoozedNow(t, now) || t.heldAsk) return null;
  // His message joined only for its timing keeps the card's state, so its clock is the reply one (review 2026-11-23).
  const tail = t.messages[t.messages.length - 1];
  const joinedWaits = !!tail && uncheckedJoin(tail, now) && !tail.answer && (t.state === 'answered' || t.state === 'pending') && !answeredSince(t);
  // A question of his on holding words is owed whatever the card's state (heldOpen), so it keeps the reply clock,
  // until the node answered the thread past it and past his last message (answeredSince, in `held`).
  const heldWaits = t.state !== 'needs' && t.messages.some(held);
  // threads_box_input: a question he typed in one box waits on the node while the card stays answered for another box (reads-nothing.ts boxAskWaits).
  const why = t.state === 'new' || t.state === 'working' || joinedWaits || heldWaits || boxAskWaits(t) ? 'reply' : t.state === 'needs' ? 'needs' : null;
  // A thread waiting on him for a decision letter: the letter is the ask, and no clock runs on the card.
  if (!why || (why === 'needs' && t.letter && !t.letter.done && !t.letter.off)) return null;
  // A question handed on waits on the task while it works: no clock (handedClock null), so a thread whose every waiting question does is not due.
  const clockOf = (m: ViewMessage) => handedClock(m, work);
  const waiting = t.messages.filter((m) => waits(m) && !(isInterim(m) && answeredSince(t, m)));
  if (told && why === 'reply' && waiting.length && waiting.every((m) => m.node_wrote_since)) return null;
  if (why === 'reply' && heldWaits && waiting.every((m) => !!m.answer && clockOf(m) === null)) return null;
  // The node owes a held question from the time he asked it (the oldest held), whatever came since;
  // one handed on, from when its tasks last changed.
  const heldSince = heldWaits ? t.messages.filter(held).map(clockOf).filter((x): x is string => x !== null).sort()[0] : undefined;
  let last = heldSince ?? t.opener?.at ?? '';
  if (!heldSince) {
    for (const m of t.messages) {
      if (m.at > last) last = m.at;
      if (m.answer && m.answer.at > last) last = m.answer.at;
    }
    if (t.by && t.by !== 'human' && t.updatedAt && t.updatedAt > last) last = t.updatedAt;
  }
  if (!last) return null;
  // Its snooze ended and the session was woken then: that wake has the reply clock's time, never a second note on its heels.
  const ended = why === 'reply' ? t.snoozed?.ended : undefined;
  if (ended && !ended.pending && ended.at > last) last = ended.at;
  const at = Date.parse(last);
  const deadlineMs = Date.parse(deadline ?? '');
  const beforeDue = deadlineMs - NEEDS_QUIET_MS;
  // A node write inside the deadline window already checked it. Otherwise one
  // before-deadline check uses the existing reminder timestamp as its receipt.
  if (why === 'needs' && Number.isFinite(at) && at < beforeDue && deadlineMs > now && now >= beforeDue
    && !(t.recheck && Date.parse(t.recheck.at) >= deadlineMs - NEEDS_QUIET_MS && !t.recheck.pending)) {
    return { why, since: last, dueAt: new Date(beforeDue).toISOString(), showAt: new Date(beforeDue + OVERDUE_SHOW_MS).toISOString(), unanswered: false, deadline };
  }
  // A checked-only write must not rearm an ask on the reply clock. A successful needs
  // reminder also holds the daily gap across writes and restarts; failed sends keep their retry.
  const checked = why === 'needs' && t.recheck && t.recheck.since !== last && !t.recheck.pending ? Date.parse(t.recheck.at) : NaN;
  const due = Math.max(at, Number.isFinite(checked) ? checked : at) + (why === 'reply' ? REPLY_DUE_MS : NEEDS_QUIET_MS);
  if (!Number.isFinite(at) || now < due) return null;
  const standing = replyStanding(t);
  const holding = !standing.unanswered && t.messages.some(held);
  return { why, since: last, dueAt: new Date(due).toISOString(), showAt: new Date(due + OVERDUE_SHOW_MS).toISOString(), unanswered: standing.unanswered, ...(standing.unanswered ? { hisAt: standing.hisAt } : {}), ...(holding ? { holding: true as const } : {}) };
}

/**
 * The time a held question's reply clock runs from: his message's, or for one handed on to tasks
 * (handedTo) the latest of that and when those tasks last changed; null while one of them works.
 * Without `work`, his message's. Pure.
 */
export function handedClock(m: ViewMessage, work: HandedWorkOf | undefined): string | null {
  const to = m.answer?.handedTo;
  if (!work || !to?.length) return m.at;
  const known = to.map(work).filter((w) => !!w);
  if (known.some((w) => w!.working)) return null;
  return [m.at, ...known.map((w) => w!.at ?? '')].sort().pop()!;
}

/**
 * A new or working thread the node let sit past the reminder shows when there is something for him
 * on it: his message with no reply (the card says so), or an answer he has not seen. One whose
 * answers he already knew stays the node's to tidy. The record's schedule (threadOverdue), never the
 * told one: whether a card is listed moves it between groups, which the fact must not do.
 */
function overdueShown<M extends ViewMessage>(t: ViewThread<M> & { state: string }, shared: ReadonlySet<string>, now: number): boolean {
  const o = threadOverdue(t, now);
  if (!o || o.why !== 'reply' || now < Date.parse(o.showAt)) return false;
  return o.unanswered || !!o.holding || hasUnseenAnswer(t, shared);
}

/** An answer or first post of the node's on the thread he has not seen (one shared with another thread never counts). */
export function hasUnseenAnswer<M extends ViewMessage>(t: ViewThread<M>, shared: ReadonlySet<string> = NONE): boolean {
  return unreadOf(t, exchangesOf(t), shared).length > 0;
}

/** The plain line his card carries for an overdue thread once it is his to see; null otherwise. */
export const overdueLine = (...a: Parameters<typeof overdueParts>): string | null => overdueParts(...a)?.join('') ?? null;

/** That line in its parts: what is late, whose it is with the words before its time, its time, and that its agent was reminded. A narrow card draws the first and the third. */
export function overdueParts(t: ViewThread & { state: string }, name: string, now: number = Date.now(), fmt: (iso: string) => string = (iso) => iso, deadline?: string, work?: HandedWorkOf): [what: string, whose: string, since: string, woke: string] | null {
  // What he is told: a message counts only while it still waits by the server's mark (toldOverdue).
  const o = toldOverdue(t, now, deadline, work);
  if (!o || now < Date.parse(o.showAt)) return null;
  const woke = t.recheck && t.recheck.since === o.since && !t.recheck.pending ? ` \u00b7 Walnut reminded ${name} ${fmt(t.recheck.at)}` : '';
  const [what, whose] = o.deadline ? [`A linked task is due ${fmt(o.deadline)}`, ''] : o.why === 'needs' ? ['Nothing new', ` from ${name} on this`]
    : o.holding ? ['Your question still waits', ` for ${name}'s answer`] : [o.unanswered ? 'No reply' : 'Nothing new', ` from ${name}`];
  return [what!, `${whose} \u00b7 last activity `, fmt(o.since), woke];
}

/**
 * When the threads his view shows last had news: the newest change, answer or first post among
 * them (the Threads tab's dot is for news after he last looked); a thread back from a snooze has
 * news at its date. Null when none is shown.
 */
export function newsAt<M extends ViewMessage>(threads: ReadonlyArray<ViewThread<M> & { state: string; updatedAt: string }>, shared: ReadonlySet<string> = NONE, now: number = Date.now()): string | null {
  let last: string | null = null;
  for (const t of threads) {
    if (!shownToHim(t, shared, now)) continue;
    let at = t.updatedAt;
    // Only a snooze that ran its course: one news ended early was news then, not again at its date.
    const s = t.snoozed;
    if (s && !t.closed && Date.parse(s.until) <= now && s.until > at && !newsSince(t, s)) at = s.until;
    if (t.opener && t.opener.at > at) at = t.opener.at;
    for (const m of t.messages) if (m.answer && m.answer.at > at) at = m.answer.at;
    if (!last || at > last) last = at;
  }
  return last;
}

/** What a node's Threads hold for him, the one count every surface shows (2026-11-03, the user, on
 *  a VP's header that read "1 To read · 18 Working" while a thread waited on him: "this here should
 *  show need action ... also show thread and number"; on the Org list: "thread is better than need
 *  u ... thread should be the first one in the list"). Made by thread-groups.ts threadCounts, from
 *  the threads his Threads draw in Needs you or Done, a result waiting for him (threadsForHim). */
export interface ThreadCounts {
  /** Threads that wait on him (threadsForHim): the badge, the header's and the Threads tab's count, the top of the chat's N. */
  shown: number;
  /** Of those, the ones waiting on him (state needs). */
  needs: number;
  /** Of those, the ones he (or the node) watches. Absent when none. */
  watched?: number;
  /** The newest waiting on him, else the newest watched, else the newest shown: the first card of
   *  his Needs you (newest change first, orderedForHim) when one waits on him. */
  title?: string;
  id?: string;
  /** The decision that waits on that thread, in its own words (kept-served.ts, cut), only when it waits on him:
   *  what a task's Needs you that stands for its thread says (user-status.ts taskThreadNeeds). */
  ask?: string;
  /** The thread `title` names is watched (a surface marks it with the eye). */
  titleWatched?: boolean;
  /** Of `shown`, the threads of tasks below listed above them (thread-popup.ts): never in `needs`. Absent when none. */
  below?: number;
}

/** His reply on it has not reached the task that owns it yet, nor been read there whole (threads-model.ts replyUnread). */
export function replyOnItsWay(t: ViewThread): boolean {
  return t.messages.some((m) => (m.delivery?.state === 'pending' || m.delivery?.state === 'claimed') && !m.delivery?.seen);
}

/**
 * A thread of a task below is listed above it for one of two reasons, never mixed up (2026-11-21,
 * the user, after replying on such a card in the top of his VP's chat: "i send it, but the thread
 * don't go away"):
 *   his      it waits on him there (needs): counted, in Needs you, on the top of the chat;
 *   on its way  his reply on it has not reached the task yet: the task's move, drawn in Working with
 *            his words (so the reply he sent does not vanish), never counted, never on the top.
 * Counts and the top read only `his`, through thread-groups.ts threadsForHim.
 */
export function aboveForHim<M extends ViewMessage>(t: ViewThread<M> & { state: string }, shared: ReadonlySet<string> = NONE, now: number = Date.now()): boolean {
  // Its owner's own ask (thread-report-ask.ts) reaches the leaders through that task's status: never a second card above.
  return !t.closed && !t.heldAsk && t.state === 'needs' && shownToHim(t, shared, now);
}

/**
 * A result of a task below that answers the subject of the listing node's own thread (`carries`,
 * thread-task-ask.ts carriedResults), while it holds news for him: his to read here, as on its task.
 */
export function carriedAbove<M extends ViewMessage>(t: ViewThread<M> & { state: string }, shared: ReadonlySet<string> = NONE, now: number = Date.now()): boolean {
  return !!t.carries && !t.closed && t.state === 'answered' && shownToHim(t, shared, now);
}

/**
 * A thread of a task below holds a reply to a Follow up he typed on its card that he has not read
 * (hasUnreadReply `onCard`), and he did not put it aside: listed above it, his to read here, where
 * he wrote (2026-12-03: four follow-ups on cards of tasks below a lead, answered under working lines,
 * and three cards out of his sight), or a box his choice on its card left unread (choiceLeftUnread). Pure
 * but for the switches.
 */
export function unreadReplyAbove<M extends ViewMessage>(t: ViewThread<M>, now: number = Date.now(), shared: ReadonlySet<string> = NONE): boolean {
  return !snoozedNow(t, now) && (hasUnreadReply(t, { onCard: true }, now) || choiceLeftUnread(t, shared));
}

/** The node he typed a reply of his in on a card of a task below (thread-reply.ts writes `delivery.via`); none for one typed in the task's own list. */
const typedIn = (m: ViewMessage): string | undefined => m.delivery?.via || undefined;

/**
 * The lists unreadReplyAbove keeps a card of a task below in: the node where he typed each Follow up
 * or choice whose answer he has not read (delivery.via; one typed in the task's own list is read
 * there, shownToHim, and lists it above nowhere), so the card stays where he replied, in To
 * read, until he reacted to its answer, and on no other node up the chain (2026-12-12: after his
 * reply on a subtask's card in a lead's list and its answer, the card left that list at his next
 * press, its answer unread). Pure but for the switches.
 */
export function unreadReplyLists<M extends ViewMessage>(t: ViewThread<M>, now: number = Date.now(), shared: ReadonlySet<string> = NONE): string[] {
  if (snoozedNow(t, now)) return [];
  const out = new Set<string>();
  for (const x of unreadReplies(t, { onCard: true }, now)) for (const m of x.messages) if (m.via === 'follow-up' && personsReply(m) && typedIn(m)) out.add(typedIn(m)!);
  const c = newestChoice(t);
  const chose = c && typedIn(c);
  if (chose && choiceLeftUnread(t, shared)) out.add(chose);
  return [...out];
}

type AboveThread = ViewThread & { state: string };
/** `true`: listed on every node above; a list of nodes: listed there only; false: not for this reason. */
type AboveOn = boolean | readonly string[];
interface AboveReason { may: (t: AboveThread) => boolean; on: (t: AboveThread, shared: ReadonlySet<string>, now: number) => AboveOn }

/**
 * Each reason a thread of a task below is listed above it (listedAbove), the ONE list of them. `may`:
 * a test on the stored thread alone that holds whenever the reason can (thread-popup.ts poppedIndex
 * reads a task's threads further only when one passes, so a reason added here is never skipped
 * there; 2026-12-12, unreadReplyAbove was added without the prefilter learning it). `on`: where it
 * lists the thread. Guard: tests/core/org/listed-above-one-rule.test.ts.
 */
export const ABOVE_REASONS: Readonly<Record<'his' | 'carried' | 'on_its_way' | 'reply_unread', AboveReason>> = {
  /** It waits on him there (aboveForHim). */
  his: { may: (t: AboveThread) => t.state === 'needs', on: (t: AboveThread, shared: ReadonlySet<string>, now: number): AboveOn => aboveForHim(t, shared, now) },
  /** A result for the listing node's own thread (carriedAbove). */
  carried: { may: (t: AboveThread) => !!t.carries && t.state === 'answered', on: (t: AboveThread, shared: ReadonlySet<string>, now: number): AboveOn => carriedAbove(t, shared, now) },
  /** His reply on it is on its way (replyOnItsWay). */
  on_its_way: { may: (t: AboveThread) => replyOnItsWay(t), on: (t: AboveThread): AboveOn => replyOnItsWay(t) },
  /** An answer to his Follow up or choice he has not read, in the list he typed it in (unreadReplyLists). */
  reply_unread: {
    // A choice keeps a box unread; a Follow up needs an answer on the thread to be unread (unreadReplyOf).
    may: (t: AboveThread) => t.messages.some((m) => !!typedIn(m) && (m.chose === true || (m.via === 'follow-up' && personsReply(m) && t.messages.some((a) => !!a.answer)))),
    on: (t: AboveThread, shared: ReadonlySet<string>, now: number): AboveOn => unreadReplyLists(t, now, shared),
  },
};

export type AboveReasonName = keyof typeof ABOVE_REASONS;
const EVERY_REASON = Object.keys(ABOVE_REASONS) as AboveReasonName[];
/**
 * The reasons a thread of a task that COMPLETED is still listed above it for: only an answer to a
 * reply he made in that list that he has not read (2026-12-12); nothing else of a completed task comes back.
 */
export const DONE_TASK_REASONS: readonly AboveReasonName[] = ['reply_unread'];

/** The reasons a row may be listed above for: the ones it carries (`above`, a completed task's), else every reason. Pure. */
export function aboveReasonsOf(t: { above?: readonly AboveReasonName[] }): readonly AboveReasonName[] {
  return t.above ?? EVERY_REASON;
}

/**
 * The thread asks him a decision in this list: a node's own in needs, or a row of a task below in
 * needs that may be listed for that (`his`): a completed task's is drawn in To read with its answer,
 * never in Needs you, with no options (2026-12-12, review F2). Pure.
 */
export function decidesHere(t: { state?: string; above?: readonly AboveReasonName[] }): boolean {
  return t.state === 'needs' && aboveReasonsOf(t).includes('his');
}

/** Some reason may list this stored thread above its task (ABOVE_REASONS `may`): poppedIndex's prefilter. Pure. */
export function mayListAbove(t: AboveThread, reasons: readonly AboveReasonName[] = aboveReasonsOf(t)): boolean {
  return !t.closed && reasons.some((r) => ABOVE_REASONS[r].may(t));
}

/** Where a thread of a task below is listed above it: on `every` node above, else in `lists` (unreadReplyLists); null: nowhere. Pure but for the switches. */
export function aboveOn<M extends ViewMessage>(t: ViewThread<M> & { state: string }, shared: ReadonlySet<string> = NONE, now: number = Date.now(), reasons: readonly AboveReasonName[] = aboveReasonsOf(t)): { every: boolean; lists: string[] } | null {
  if (t.closed) return null;
  const lists = new Set<string>();
  for (const name of reasons) {
    const r = ABOVE_REASONS[name];
    if (!r.may(t)) continue;
    const on = r.on(t, shared, now);
    if (on === true) return { every: true, lists: [] };
    if (on) for (const l of on) lists.add(l);
  }
  return lists.size ? { every: false, lists: [...lists] } : null;
}

/**
 * A thread of a task below is listed above it (thread-popup.ts), for a reason of ABOVE_REASONS: his,
 * a result for his thread here, his reply on it on its way, or an answer to his Follow up he has not
 * read, on `viewer` only when he typed it there (none given: on any node).
 */
export function listedAbove<M extends ViewMessage>(t: ViewThread<M> & { state: string }, shared: ReadonlySet<string> = NONE, now: number = Date.now(), viewer?: string): boolean {
  const on = aboveOn(t, shared, now);
  return !!on && (on.every || (viewer === undefined ? on.lists.length > 0 : on.lists.includes(viewer)));
}

/**
 * Of `listed` (listedForHim), the cards a plain list draws among the ones for him: a card of a task
 * below listed only while his reply to it is on its way is that task's move, drawn with the ones in
 * progress, as the groups draw it in Working (2026-11-23, the user, of such a card at the top of a
 * task's Threads: "why this is working but still show in the up there"). Pure.
 */
export function forHimInList<T extends ViewThread & { state: string }>(listed: readonly T[], now: number = Date.now()): T[] {
  return listed.filter((t) => {
    if (!t.owner) return true;
    // Only for the reasons the row may be listed for (aboveReasonsOf): a completed task's decision is never his here.
    const may = aboveReasonsOf(t);
    return (may.includes('his') && aboveForHim(t, NONE, now)) || (may.includes('carried') && carriedAbove(t, NONE, now)) || (may.includes('reply_unread') && unreadReplyAbove(t, now, NONE));
  });
}

/** The answers shared among a node's own threads (sharedAnswers), the set its listing reads them by; the threads of tasks below read none (listedAbove). Pure. */
export function nodeShared(threads: ReadonlyArray<ViewThread & { id: string }>): Set<string> {
  return sharedAnswers(threads.filter((t) => !t.owner));
}

/**
 * The threads his Threads view lists, in the order given: his own that have something for him
 * (shownToHim, an answer shared with another of them judged over all of them, the closed ones
 * included), and the threads of tasks below that are listed above them (listedAbove). Every count
 * is the part of this list that waits on him (thread-groups.ts threadsForHim): an overdue
 * thread, or one below whose reply is on its way, is listed and never counted. Pure.
 */
export function listedForHim<T extends ViewThread & { id: string; state: string }>(threads: readonly T[], now: number = Date.now()): T[] {
  const shared = nodeShared(threads);
  return threads.filter((t) => listsForHim(t, shared, now));
}

/** listedForHim's rule for one thread, `shared` its node's (nodeShared): what a press on one card asks, without reading every other thread. Pure. */
export function listsForHim<T extends ViewThread & { id: string; state: string }>(t: T, shared: ReadonlySet<string>, now: number = Date.now()): boolean {
  return t.owner ? listedAbove(t, NONE, now) : shownToHim(t, shared, now);
}

/**
 * The one order of his Threads, in every list and above the chat (top_thread): newest change first,
 * a decision and words to read alike (2026-12-24, the user: which of the two it is does not matter, it
 * needs him). A watch changes no place here: Watching is its own list (watchingOf). Pure.
 */
export function orderedForHim<T extends { state: string; updatedAt: string }>(threads: readonly T[]): T[] {
  const at = new Map(threads.map((t) => [t, changedForHimAt(t)] as const));
  return [...threads].sort((a, b) => at.get(b)!.localeCompare(at.get(a)!));
}

/** What of a thread his card shows, with its time: what moves it in his lists. */
export interface ChangeFields {
  updatedAt: string;
  createdAt?: string;
  reply?: string;
  replyAt?: string;
  needsAt?: string;
  by?: string;
  opener?: { at: string };
  messages?: ReadonlyArray<{ at: string; answer?: { at: string }; joined?: string }>;
  closed?: { at?: string; by?: string };
}

/**
 * When something he reads on the thread last changed: its summary, its hand-over to him, a message
 * of his on its card, an answer, its first post, its close. His lists order by it, never by `updatedAt`, which
 * every write moves (2026-11-24, the threads inspection, item 11: a reworded title, a seen mark, a
 * task link or a message split out re-sorted the list under him; the order hold lasts only while the
 * pointer is over the list, so in the chat or on a phone it jumped). A row with none of these (an
 * older shape) reads its `updatedAt`. Pure.
 */
export function changedForHimAt(t: ChangeFields): string {
  let last = '';
  const see = (v: string | undefined) => { if (v && v > last) last = v; };
  see(t.createdAt);
  see(summaryAt(t));
  see(t.needsAt);
  see(t.opener?.at);
  see(t.closed?.at);
  // A message of his joined only for its timing is off the card until checked (uncheckedJoin): not yet.
  for (const m of t.messages ?? []) { if (!uncheckedJoin(m)) see(m.at); see(m.answer?.at); }
  return last || t.updatedAt;
}

/** "1 thread", "3 threads": the words every surface counts them in. */
export function threadCountLabel(n: number): string {
  return `${n} thread${n === 1 ? '' : 's'}`;
}

/** A row's line about its Threads: how many his view shows (the header's and the tab's number),
 *  then the newest waiting on him (else the newest shown). */
export function threadLine(c: ThreadCounts): string {
  return c.title ? `${threadCountLabel(c.shown)}: ${c.title}` : threadCountLabel(c.shown);
}
