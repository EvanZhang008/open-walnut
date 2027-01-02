import { ApiError } from './api-error';
import { apiGet } from './client';
import { errorBodyCode } from './coming-back-codes';
import { keepWrite, type KeptOpts } from './kept-writes';
import { draftKey } from '@/utils/drafts';
import { ownerField } from './thread-owner';
import type { ThreadWhere } from '../../../src/core/org/thread-types';
import { asStored, onThreads } from '../../../src/core/org/kept-served';
import type { ImageAttachment } from './chat';
import type { AckPlaced, AckWaits, BranchVia, LayerParent, ThreadBranchOf, ThreadGroup } from '@open-walnut/thread-groups';
import type { ThreadCompact } from '../../../src/core/org/thread-compact';
import { boxWire, THREAD_BOX_BELOW_CAP, type BoxRef, type PressRef } from '../../../src/core/org/box-ref';
import { ackAnswersPatch } from '@/components/org/thread-card-ack';
import { cardsReadWith, noteCardsRead, takeCardsRead } from '@/components/org/cards-read';
import { replyOfBox } from '../../../src/core/org/thread-requests';
import type { ThreadOutdated } from '../../../src/core/org/organize/outdated';
import type { UndoableChange } from '../../../src/core/org/thread-undoable';
import type { OnQuestion } from '../../../src/core/org/thread-message-types';
import type { WhichMessage } from '../../../src/core/org/which-message';
import type { WentWords } from '../../../src/core/org/thread-went-words';

/** An Org node's Threads: the user's own requests to it (src/core/org/threads-model.ts, the shape the route returns). */
export type OrgThreadState = 'new' | 'working' | 'needs' | 'answered' | 'pending';

export interface OrgThreadMessage {
  id: string;
  /** The names of the replies his words are about, as his send gave them (src/core/org/box-ref.ts `replies`). */
  reReplies?: string[];
  /** The time of the chat card he pressed Reply on, where its words are no reply of the thread (src/core/org/thread-message-types.ts). */
  fromCard?: string;
  at: string;
  text: string;
  images?: string[];
  via: 'chat' | 'follow-up' | 'letter' | 'import' | 'split';
  about?: string;
  /**
   * The node's answer, read by Walnut from its chat (src/core/org/thread-answers.ts). `sid`/`host`:
   * the session it was read from (absent on an answer kept before they were recorded: unknown).
   */
  answer?: {
    text: string; at: string; about?: string[]; clipped?: boolean; from?: 'letter'; sid?: string; host?: string; judged?: true
    /** A reply's part, this thread's own words; `interim`: holding words of a line still at work (src/core/org/thread-view.ts isInterim). */
    part?: boolean; interim?: boolean
    /** Beside `interim`: the reply handed his request on, to these tasks (src/core/org/thread-handed-on.ts); empty when none is known. */
    handedTo?: string[]
    /** When the leader filed it (src/core/org/thread-answer-write.ts ThreadAnswer.filedAt): the later of it and `at` counts (thread-view.ts seenFrom). */
    filedAt?: string
    /** Which message of the node these words are (src/core/org/which-message.ts). */
    whichMessage?: WhichMessage
  };
  readAt?: string;
  /** Filed as reading nothing before it: a follow-up is no receipt for the answers above it (src/core/org/thread-view.ts readsWhatCameBefore). */
  readsNothing?: true;
  /** The thread a merge brought it from: typed on that card, so no receipt here (src/core/org/reads-nothing.ts typedOnItsCard). */
  mergedFrom?: string;
  /** Not sent live from a card showing the thread now: no receipt here (src/core/org/reads-nothing.ts sentLive). */
  notLive?: true;
  /** The server's mark: the node answered past it on the whole thread, so it no longer waits as he is told (src/core/org/still-waits.ts toldWaits). */
  result_since?: true;
  /** The server's mark: the node wrote on the card after it, so the card's top line says nothing of it (src/core/org/still-waits.ts nodeWroteSince). */
  node_wrote_since?: true;
  /** Typed in one box of the card (threads_box_input): that box's ack id; it read that box alone (src/core/org/thread-box-follow-up.ts). */
  re?: string;
  /** The one reply he wrote it on (src/core/org/threads-model.ts fileMessage). */
  replyTo?: { thread: string; id: string };
  /** His send named that reply itself (src/core/org/thread-message-types.ts). */
  pressedReply?: true;
  /** How far the card before him went (src/core/org/thread-message-types.ts). */
  drewTo?: string;
  /** Typed in one box, kept when that box is gone and `re` with it (src/core/org/reads-nothing.ts typedInBox). */
  inBox?: true;
  /** His choice on the decision (threads_choice_reads_box): it read the decision's box alone (src/core/org/choice-reads.ts). */
  chose?: true;
  /** The decision these words ended, put back when he takes them back unread (src/core/org/thread-take-back.ts). */
  took?: { ask?: string; askId?: string; needsAt?: string; state?: string };
  /** The question he had before him where he wrote it (src/core/org/same-question.ts placeOf, answeredAsk). */
  onQuestion?: OnQuestion;
  /** His act on an answered card (a thanks or a receipt), read only by actMarked (src/core/org/thread-answer-facts.ts). */
  act?: true;
  /** The send's own id it was filed under (src/core/org/threads-model.ts ThreadMessage.key): a card's Branch out finds its words by it. */
  key?: string;
  /** His reply from a card above the task that owns the thread, on its way there (src/core/org/thread-reply.ts). */
  delivery?: {
    state: 'pending' | 'claimed' | 'delivered' | 'dropped' | 'sent'; at: string; via?: string
    /** An agent wrote it for him (the writer), not his own words. */
    by?: string
    /** Dropped because he took it back before the task read it. */
    withdrawn?: true
    /** With it: the task had read the words by then, and was told. */
    wasRead?: true
  };
  /** The ask it answers; `stale`: the thread asked something else by then. */
  answers?: { ask_id: string; stale?: boolean };
  /** threads_request_response: the title of its Request in the agent's words (none on any message of it: it is no Request), and the messages it asks again (`sameAs`) or builds on (`followsTo`). */
  asks?: string;
  /** An agent marked it as asking nothing (its react, or a thanks it read as one): a line of the Request before it (request-groups.ts). */
  asksNothing?: true | { by: string; at: string };
  /** The emoji the agent put on it in place of words (src/lib/card-react.ts). */
  reactions?: Array<{ emoji: string; at: string }>;
  /** With `asks`: one line of what is wanted and why. */
  asksAbout?: string;
  sameAs?: string;
  /** He took it out of the question it was joined to (this one): a Request of its own, which he can put back. */
  apartFrom?: string;
  followsTo?: string;
}

export interface OrgThreadMove {
  task: string; title: string; at: string; by: string; why?: string; kind?: 'work' | 'hand'
  /** Merged there into the thread of this id (core/org/thread-tree-merge.ts). */
  merged?: string
}

export interface OrgThread {
  /** How far this card goes, as the server serves it: sent back with his words or his press (src/core/org/request-replied.ts drawnTo). */
  drawn_to?: string;
  id: string;
  /** His presses on it still in reach of their Undo, oldest first (core/org/thread-ack-undo.ts): each its time and the boxes it named. */
  ackUndo?: Array<{ at: string; boxes: string[] }>;
  title: string;
  titled?: boolean;
  /** What the request is and why, in its own words (core/org/thread-latest-write.ts applyDescription). */
  description?: string;
  ask?: string;
  state: OrgThreadState;
  reply?: string;
  /** When the node last wrote the summary (an older answer leaves the card: core/org/thread-view.ts supersededBySummary). */
  replyAt?: string;
  /** The node's status line said done on it: finished, nothing for him to review (core/org/thread-done-kind.ts). */
  doneAt?: string;
  /** Who wrote `reply` and from which session; none of them on an older summary (unknown). */
  reply_by?: string;
  reply_sid?: string;
  reply_host?: string;
  /** The id of the message `reply` is the words of (core/org/thread-types.ts). */
  last?: string;
  /** Which messages of the node the summary is (core/org/which-message.ts). */
  whichMessage?: WhichMessage;
  /** `reply` is the node's chat reply itself, not a summary written apart (experiment threads_reply_is_card). */
  replyIs?: 'reply';
  /** One line under the subject of what is newest, and when it was written (threads_reply_is_card; components/org/thread-reply-card-model.ts). */
  latest?: string;
  latest_at?: string;
  /** When it was written, once new words took `latest_at` off (src/core/org/thread-reply-fields.ts). */
  latestSaid?: string;
  /** With replyIs: the part whole when `reply` holds only its head, the result it replaced while he had
   *  not seen it, and the digest of the `reply` both were written beside (read through the shared view's cardView). */
  replyWhole?: string;
  /** What its task's report last put under its question, and when (report-said.ts): the card shows that time. */
  reportSaid?: { text: string; at: string; own: string; key: string };
  replyEarlier?: string;
  replyKey?: string;
  tasks?: string[];
  /** Links kept on the thread itself (src/core/org/thread-message-fields.ts ThreadArtifact). */
  artifacts?: Array<{ kind: 'link' | 'file' | 'cr'; ref: string; title?: string }>;
  messages: OrgThreadMessage[];
  /** The ids of the threads merged into this one, newest first (core/org/threads-model.ts): a line that still names one means this thread. */
  was?: string[];
  /** Each of them by id: who merged it here, when, and its title then (core/org/thread-types.ts OrgThread.wasBy). */
  wasBy?: Record<string, { by: string; at: string; title?: string }>;
  /** threads_card_stream: his messages still waiting in each session's queue, by session (core/org/turn-queued.ts): the live words answer none of them. On the rows as read alone: the node's store takes it off them (web queued-now.ts). */
  queued?: Record<string, string[]>;
  follows?: string;
  createdAt: string;
  updatedAt: string;
  by?: string;
  /** `settled`: Walnut closed it, nothing being left on it for him (src/core/org/thread-settle.ts), or its task completed (`complete`, thread-complete-close.ts). */
  closed?: { how: 'acked' | 'dropped'; at: string; by: string; /** Walnut closed it from his reaction (a follow-up that left, a split), not a press of his (core/org/threads-model.ts ThreadClosed). */ reacted?: boolean; settled?: 'chat' | 'day' | 'complete' | 'organize'; /** Why the node, or Walnut, closed it as finished, one line (core/org/thread-node-close.ts). */ why?: string };
  /** Closed here because it moved to another node with its work (core/org/thread-follow.ts): the node it lives at now. */
  movedTo?: OrgThreadMove;
  /** It came from this node with its work. */
  movedFrom?: OrgThreadMove;
  /** What an agent or Walnut did to it that he can take back, newest first (core/org/thread-undoable.ts); absent when nothing. */
  undoable?: UndoableChange[];
  /** Closed here as merged (core/org/thread-merged-record.ts): the thread it went into, its title then, who merged it and when; `task` when that thread is on another node. */
  mergedInto?: { id: string; title: string; at: string; by: string; task?: string; taskTitle?: string };
  /** His chat message opened it for now (experiment threads_one_matter, core/org/thread-for-now.ts): the turn that answers it has not placed it yet. */
  forNow?: string;
  /** Walnut holds it as chat while its turn runs (core/org/thread-chat-first.ts): no thread took his words yet. */
  chatOnly?: string;
  /** He reacted to the answers through this message, as the node judged it. */
  known?: { through: string; by: string; at: string };
  reactedAt?: string;
  /** A node entry he acknowledged on its own (a boxed card's box): the opener's or the description's time (core threads-model.ts). */
  entriesRead?: { opener?: string; description?: string };
  /** The node opened the thread itself: its first post and where it came from. */
  opener?: { text: string; at: string; from: string; ref?: string; by: string; sid?: string; host?: string; whichMessage?: WhichMessage };
  /** Put aside until `until` (core/org/thread-view.ts snoozedNow says whether it still is). */
  snoozed?: { until: string; at: string; by: string };
  /** On his Watching list, whatever its state, and in its own group too (core/org/thread-view.ts watchingOf). */
  watched?: { at: string; by: string; newsAt?: string; newsFrom?: string; seenAt?: string };
  /** When it entered its group, stamped by the server (core/org/thread-entered.ts): the order of a group with threads_feed_stable on. */
  entered?: { group: ThreadGroup; at: string };
  /** Walnut woke the node about this thread's overdue stretch (core/org/thread-recheck.ts). */
  recheck?: { since: string; at: string; why?: string; pending?: boolean };
  /** The node named the task that already asks him this decision (core/org/threads-model.ts ThreadAskOwner). */
  askOwner?: { task: string; decision?: string; ask?: string; at: string; by: string };
  /** Projected by the server on every read, never stored: a task asks him this decision now, so the
   *  thread points there instead of asking twice (core/org/thread-task-ask.ts). */
  askedIn?: { task: string; title: string; ask: string; via: 'owner' | 'thread'; thread?: string; decision?: string; answered?: true; result?: true };
  /** A thread of a task below this node, listed here while it waits on him (experiment threads_pop_up, src/core/org/thread-popup.ts). */
  owner?: { task_id: string; title: string };
  /** Projected on a list read: the VP, the project and the leader of its work (core/org/thread-where.ts). A write's answer has none. */
  where?: ThreadWhere;
  /** With `owner`: the only reasons it may be listed here for (a completed task's: core/org/thread-view.ts aboveReasonsOf); absent: every reason. Additive. */
  above?: Array<'his' | 'carried' | 'on_its_way' | 'reply_unread'>;
  /** With `owner`: its result answers the subject of this node's own thread of this id (core/org/thread-subject-pairs.ts). */
  carries?: string;
  /** Its owner takes a reply now; false: the reply is kept and goes when the task is back. */
  can_answer_now?: boolean;
  /** The decision it asks: a reply names it. */
  ask_id?: string;
  /** The decision letter it holds (experiment letters_as_threads, core/org/letter-thread-model.ts): its card answers the letter. */
  letter?: { id: string; task: string; options: Array<{ id: string; label: string; description?: string; recommended?: true }>; off?: true; done?: true; again?: string };
  /** The Board choice it holds (experiment brief_off, core/org/choice-thread-model.ts): its card answers the choice. */
  choice?: { board: string; id: string; task?: string; options: Array<{ value: string; label: string }>; recommended?: string; off?: true; done?: true; again?: string };
  /** He acknowledged it, so it went to Acknowledged instead of closing (experiment ack_means_known, core/org/thread-known.ts). */
  ackedAt?: string;
  /** News for him opened it again after an agent or Walnut closed it: when, and the close it had (core/org/news-opens-card.ts). */
  openedAgain?: { at: string; was: NonNullable<OrgThread['closed']> };
  /** When nothing held that thread any more: it settles a few minutes later. */
  ackDone?: string;
  /** Where it went from Acknowledged, who placed it (the node's AI, or Walnut's rule after 10 minutes) and why (core/org/thread-known.ts). */
  ackPlaced?: AckPlaced;
  /** Projected on its read: what holds it; empty lists once nothing does. */
  awaits?: AckWaits;
  /** Walnut put the task's own ask on this thread (core/org/thread-report-ask.ts): stored as the place only. */
  reportAsk?: { id: string; at: string; ask?: string };
  /** When it last turned into a decision of the node's own (core/org/threads-model.ts `needsAt`). */
  needsAt?: string;
  /** Walnut opened it for the task's question (experiment ask_threads, core/org/ask-threads.ts): the decision it was opened for. */
  askThread?: { id: string; at: string };
  /** Projected on read: it reads needs because it holds the task's own ask now; `id` is that ask's
   *  Action needed item, `reply` the thread's own summary under the question, `was` its stored state. */
  heldAsk?: { id: string; ask: string; more?: string; reply?: string; was: string; at?: string };
  /** Projected with heldAsk: the decision id of the task's own ask it holds (the Action needed item's id). */
  askId?: string;
  /** The askId Walnut gave it because its words look like another question's (core/org/ask-id-words.ts):
   *  in its `apart:` form (`apart:<askId>`) that id holds no Action needed item; the bare form (equal to
   *  askId, written before the screen read the mark) still holds it (thread-holds.ts). */
  askIdByWords?: string;
  /** While it waits on him (needs): the choices he clicks, one shape wherever a choice shows
   *  (core/ask-options.ts); a click is his answer in words, the label. */
  options?: Array<{ id: string; label: string; detail?: string; recommended?: boolean }>;
  /** Its answer lets something leave this machine, spend, open an access or do what cannot be taken back (core/org/leaves-here-served.ts): two presses in the Card view. */
  leavesHere?: true;
  /** The thread or named parent it branched from (experiment threads_layers, core/org/thread-layers.ts). */
  branchOf?: ThreadBranchOf;
  /** Projected with threads_layers on: the parent it hangs under now (its root). */
  parent?: LayerParent;
  /** Several replies he has not read, combined into one (experiment threads_compact, core/org/thread-compact.ts): drawn only through compactDrawn. */
  compact?: ThreadCompact;
  /** Its agent flagged its words as no longer holding, with one line of why (experiment threads_organize, core/org/organize/outdated.ts): drawn only through outdatedOf. */
  outdated?: ThreadOutdated;
  /** A merge's record or a move's pointer that keeps no words: the words of the thread it went into, read only by its head line (core/org/thread-went-words.ts, thread-tldr.ts headTldrOf). */
  went?: WentWords;
  /** Drawn by this page only, never read from the server: he just took it out of his sight himself
   *  (web/src/components/org/thread-left.ts), so it leaves no "Moved to" line. */
  left?: { how: string; at: string };
}

const base = (taskId: string) => `/api/v1/tasks/${encodeURIComponent(taskId)}/threads`;

/**
 * The last whole answer read for each node, by the digest the server gave it (`?known=`,
 * src/web/routes/threads-known-digest.ts): a poll whose answer has the same bytes comes back as
 * `{ unchanged: true }` and this list is used again, never sent or parsed again (2026-12-15: a
 * busy node's 3.8 MB list read 70 times in ten minutes after a wake, each time for nothing new).
 * The same array each time, so a reader that compares by identity sees nothing changed.
 */
const held = new Map<string, { digest: string; threads: OrgThread[] }>();
/** Nodes kept at most: a node read again after this many others is read whole once. */
const HELD_MAX = 40;

type ThreadsAnswer = { threads?: OrgThread[]; digest?: string; unchanged?: boolean; base?: string; order?: string[]; each?: Partial<OrgThread> };

/**
 * The whole list from an answer that brings only what changed (`order`, src/web/routes/threads-delta-answer.ts):
 * the threads it brings, and the held ones for the rest, the same objects unless a fact of the node that
 * each thread carries moved (`each`: the threads that have the field get it). Null when it is built on another list.
 */
function wholeFrom(res: ThreadsAnswer, kept: { digest: string; threads: OrgThread[] } | undefined): OrgThread[] | null {
  if (!kept || res.base !== kept.digest) return null;
  const by = new Map([...kept.threads, ...(res.threads ?? [])].map((t) => [t.id, t] as const));
  const each = Object.entries(res.each ?? {}).map(([key, value]) => [key, value, JSON.stringify(value)] as const);
  const now = (t: OrgThread | undefined): OrgThread | undefined => {
    const moved = t && each.filter(([key, , text]) => key in t && JSON.stringify(t[key as keyof OrgThread]) !== text);
    return moved?.length ? { ...t!, ...Object.fromEntries(moved.map(([key, value]) => [key, value])) } : t;
  };
  const whole = res.order!.map((id) => now(by.get(id)));
  return whole.every((t) => t !== undefined) ? whole as OrgThread[] : null;
}

/**
 * What the list alone says of a row for readers with no rules of their own (the phone, the CLI): its group, whether a task of it works, why and the ids unread, whether
 * it is shown and counted, the time it sorts by, the one-card switch. The page judges all of it itself, so it takes the row
 * in without them (OrgThread names none): a write's answer has none either, and the read after each press of his
 * drew the whole list again for these alone (2026-12-29). The list's `group` is a name; `group: true` is the stored mark of a
 * named parent thread (core thread-types.ts) and stays on the row.
 */
const LIST_SAYS = ['shown', 'counted', 'group', 'stands', 'atWork', 'why', 'unread', 'unreadTotal', 'changedAt', 'one_card'] as const;
type ListSaid = Partial<Record<(typeof LIST_SAYS)[number], unknown>>;
const listSays = (row: ListSaid, k: (typeof LIST_SAYS)[number]): boolean => k in row && (k !== 'group' || typeof row.group === 'string');
function listedRow(t: object): OrgThread {
  const row = asStored(t as OrgThread);
  if (!LIST_SAYS.some((k) => listSays(row as ListSaid, k))) return row;
  const own: ListSaid & OrgThread = { ...row };
  for (const k of LIST_SAYS) if (listSays(row as ListSaid, k)) delete own[k];
  return own;
}

/** Every read of a node's Threads list on this page (guard: tests/web/org-threads-known-digest.test.ts). */
export async function fetchOrgThreads(taskId: string): Promise<OrgThread[]> {
  const kept = held.get(taskId);
  const ask = async (known: string) => onThreads(await apiGet<ThreadsAnswer>(base(taskId), { known, delta: '1', each: '1' }, { quietStatuses: [404, 409, 501] }), listedRow);
  let res = await ask(kept?.digest ?? '');
  if (res.unchanged) {
    if (kept && res.digest === kept.digest) {
      // Used again: the newest in the order the oldest leave by.
      held.delete(taskId); held.set(taskId, kept);
      return kept.threads;
    }
    // Unchanged against nothing this page holds (it never should be): read it whole.
    res = await ask('');
  }
  // The node's count of written turn ends is no fact of a thread: off the rows, noted beside the list (cards-read.ts).
  let took = takeCardsRead(res, cardsReadWith(kept?.threads));
  const whole = res.order ? wholeFrom(took.res, kept) : null;
  if (res.order && !whole) { res = await ask(''); took = takeCardsRead(res); }
  const threads = whole ?? took.res.threads ?? [];
  noteCardsRead(threads, took.counts);
  held.delete(taskId);
  // An older server sends no digest: nothing is held, and every read is whole, as before.
  if (typeof res.digest === 'string' && !res.unchanged) {
    held.set(taskId, { digest: res.digest, threads });
    if (held.size > HELD_MAX) held.delete(held.keys().next().value as string);
  }
  return threads;
}

/** A thread of a task below that he watches, as the bar over a node's Threads names it (core/org/thread-popup.ts watchedBelow). */
export type WatchedBelow = Pick<OrgThread, 'id' | 'title' | 'state' | 'watched'> & { owner: { task_id: string; title: string } };
export async function fetchWatchedBelow(taskId: string): Promise<WatchedBelow[]> {
  // A server from before the route (404) has none.
  return (await apiGet<{ threads?: WatchedBelow[] }>(`/api/v1/tasks/${encodeURIComponent(taskId)}/threads-watched`, undefined, { quietStatuses: [404, 409, 501] })).threads ?? [];
}

/** Forget the answers held for `fetchOrgThreads` (one node, or all): its next read is whole. */
export function forgetHeldThreads(taskId?: string): void {
  if (taskId === undefined) held.clear();
  else held.delete(taskId);
}

/**
 * One thread as the node `taskId` lists it (a thread of a task below included, read where it lives); null when the
 * server says the node holds it no more (`no_thread`). Undefined with no such answer: the network gone, a timeout,
 * a server starting or away, half a body, the node itself not found. That says nothing of the thread.
 */
export async function fetchOrgThread(taskId: string, threadId: string): Promise<OrgThread | null | undefined> {
  try {
    const res = await apiGet<{ thread?: OrgThread }>(`${base(taskId)}/${encodeURIComponent(threadId)}`, undefined, { quietStatuses: [404, 409, 501], timeoutMs: 15_000 });
    // In as the list's own rows are (listedRow): what only the list says of it is no change of the card.
    return res.thread?.id ?  listedRow(res.thread) as OrgThread : undefined;
  } catch (err) { return err instanceof ApiError && err.status === 404 && errorBodyCode(err.body) === 'no_thread' ? null : undefined; }
}

/** How long the Snooze of one message lasts: 10 minutes. */
export const REPLY_SNOOZE = '10m';

export interface OrgThreadPatch {
  /** The task whose record the card is (thread-owner.ts ownerField): set only on the request, never kept with the card. */
  owner?: string;
  title?: string;
  description?: string;
  state?: OrgThreadState;
  close?: 'acked' | 'dropped';
  /** He read the answer to this message of his (tm-...): only that answer leaves the card (core/org/thread-answer-ack.ts). */
  ack_answer?: string;
  /** With ack_answer: the answer's time as the card drew it, so an answer filed in its place since is refused (409 thread_changed), never read unseen. */
  ack_answer_at?: string;
  /** "Acknowledge all": exactly the entries drawn, each his message (tm-...) or "opener"/"description" with its time as drawn. */
  ack_answers?: Array<{ id: string; at: string; words?: string }>;
  /** With ack_answers naming his one box: an entry filed anew since is taken, reads nothing and is named in the answer's `skipped`. */
  ack_skip_stale?: boolean;
  /** His Undo of one press of his: its time and the boxes it named (left out: the card's own); no time: these replies unread again, by name, however old. Goes alone. */
  unack?: { at?: string; boxes?: string[] };
  /** Replies acknowledged by name: only these are read (core/org/thread-requests-write.ts actOnNamed). */
  ack_replies?: Array<{ req: number; node?: string; name: string; words?: string }>;
  /** The tasks attached to it, all of them (replaces the list); `add_tasks`: these beside the ones it has. */
  tasks?: string[];
  add_tasks?: string[];
  reopen?: boolean;
  /** An ISO time it comes back at, or '' to take the snooze off. */
  snooze?: string;
  /** With `snooze`, his Undo of a Snooze: the time that Snooze put it aside to. The server cannot tell an Undo from his Unsnooze, which makes the newest reply unread again, and the same Undo sent twice must change nothing. */
  snooze_undo?: string;
  /** Messages of the node put aside by id (rp-...) for REPLY_SNOOZE or until an ISO time, or taken back (`for: null`): threads_conversation_status. `words`: as his card drew it; other words since, and the server refuses (thread_changed). */
  snooze_replies?: Array<{ id: string; for: string | null; words?: string }>;
  /** Put it on his Watching list, or take it off. */
  watch?: boolean;
  /** Its place on the Watching list (an ISO time; oldest first): a drag. */
  watch_at?: string;
  /** He opened it from the bar: its red dot goes (core/org/thread-watch-news.ts). */
  watch_seen?: boolean;
}

/** An entry his press named that the server did not read, and why (`thread_changed`: filed anew since he saw it). */
export interface OrgThreadSkip { id: string; code: string }



/** The thread as saved, and what his press named that was not read (absent: everything was). */
/** What his press names, as the server takes it: one reply by its own name (thread-requests.ts replyBox) goes in `ack_replies`, the rest stay. */
export function namingReplies(patch: OrgThreadPatch): OrgThreadPatch {
  const named = (patch.ack_answers ?? []).flatMap((a) => { const r = replyOfBox(a.id); return r ? [{ ...r, ...(a.words !== undefined ? { words: a.words } : {}) }] : []; });
  if (!named.length) return patch;
  const marks = (patch.ack_answers ?? []).filter((a) => !replyOfBox(a.id));
  const out: OrgThreadPatch = { ...patch, ...ackAnswersPatch(marks), ack_replies: named };
  if (!marks.length) { delete out.ack_answers; delete out.ack_skip_stale; }
  return out;
}

/** `how`: the control it came from (thread-write-failure.tsx WriteHow), for a press kept past its page. `kept`: told while it waits for the server (kept-writes.ts). */
export async function patchOrgThread(taskId: string, threadId: string, patch: OrgThreadPatch, how?: string, kept?: KeptOpts): Promise<{ thread: OrgThread; skipped?: OrgThreadSkip[] }> {
  const res = await keepWrite<{ thread: OrgThread; skipped?: OrgThreadSkip[] }>({
    method: 'PATCH', path: `${base(taskId)}/${encodeURIComponent(threadId)}`, body: { ...namingReplies(patch) }, judged: true, node: taskId, thread: threadId, ...(how ? { how } : {}),
    // A Snooze to a time that passed meanwhile has nothing left to put aside.
    ...(patch.snooze && !Number.isNaN(Date.parse(patch.snooze)) ? { over: patch.snooze } : {}),
  }, kept);
  return { thread: asStored(res.thread), ...(res.skipped?.length ? { skipped: res.skipped } : {}) };
}

/** His reply on a thread of a task below this node: filed on that task's thread and sent to it.
 *  Answers the thread and his message as filed (its id and its delivery so far). */
export async function replyOnOrgThread(taskId: string, threadId: string, text: string, press?: PressRef, key?: string, pictures?: ImageAttachment[], seen?: ReadonlyArray<{ id: string; at: string }>, owner?: string, box?: BoxRef): Promise<{ thread: OrgThread; message?: OrgThreadMessage }> {
  // Pictures ride the same request (uploaded first, kept-writes.ts): the task gets them with his words.
  // `seen`: his choice or reply on a card waiting on his decision names every entry the card drew at his
  // press (`card_seen`, as ack_answers names them): read with it (src/core/org/choice-reads-seen.ts).
  // `press`: the decision his card showed and the option he pressed on it (src/core/org/pressed-question.ts).
  // `box`: the box of the card he typed in, in a send's own two fields (src/core/org/box-ref.ts).
  const body = { text, thread: threadId, ...(press ? { ask_id: press.ask, ...(press.pick !== undefined ? { threadPick: press.pick } : {}), ...(press.drewTo ? { threadDrewTo: press.drewTo } : {}), ...(press.saw ? { threadSaw: press.saw } : {}) } : {}), ...(key ? { key } : {}), ...(seen?.length ? { card_seen: seen } : {}), ...boxWire(box), ...ownerField(owner, taskId) };
  const res = await keepWrite<{ thread: OrgThread; message?: OrgThreadMessage }>({ method: 'POST', path: base(taskId), body, judged: true, node: taskId, thread: threadId, how: press?.pick !== undefined ? 'choice' : 'reply', drafts: [draftKey('thread-follow', threadId)], ...(box ? { needs: THREAD_BOX_BELOW_CAP } : {}), ...(pictures?.length ? { pictures } : {}) });
  return { thread: asStored(res.thread), ...(res.message ? { message: res.message } : {}) };
}

/** One change an agent or Walnut made to a thread taken back (`change` as the list's `undoable` names it): the only write of a merge, a move or a split a person has. */
export async function undoOrgThreadChange(taskId: string, threadId: string, change: Pick<UndoableChange, 'kind' | 'at' | 'thread'>, owner?: string): Promise<void> {
  const { kind, at, thread } = change;
  await keepWrite({ method: 'POST', path: `${base(taskId)}/${encodeURIComponent(threadId)}/undo`, body: { kind, at, ...(thread ? { thread } : {}), ...ownerField(owner, taskId) }, node: taskId, thread: threadId, how: 'take-back' });
}

/** What he sent with a pick he took back: its option, his message, and the pictures with it. */
export interface SentWithPick { pick: string; text: string; images?: string[] }
/** His pick on the decision `askId` taken back (src/core/org/thread-pick-back.ts): what he sent with it. Null: it stands, for the agent wrote since. */
export async function undoOrgThreadPick(taskId: string, threadId: string, askId: string, owner?: string): Promise<SentWithPick[] | null> {
  const res = await keepWrite<{ undone: boolean; sent: SentWithPick[] }>({ method: 'POST', path: `${base(taskId)}/${encodeURIComponent(threadId)}/undo`, body: { kind: 'pick', ask_id: askId, ...ownerField(owner, taskId) }, node: taskId, thread: threadId, how: 'take-back' });
  return res.undone ? res.sent : null;
}
