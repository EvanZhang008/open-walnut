/**
 * The change one write asks of a thread (threads-model.ts updateThread applies it and re-exports it).
 */
import type { AckSeen } from './thread-answer-ack.js';
import type { BranchVia } from './thread-layers-view.js';
import type { AckUndoTarget } from './thread-mark-types.js';
import type { ThreadWriter } from './thread-message-types.js';
import type { ThreadCloseHow } from './thread-types.js';
import type { ThreadState } from './threads-model-facts.js';

export interface ThreadPatch {
  title?: string;
  ask?: string;
  state?: ThreadState;
  reply?: string;
  /** Back to needs after his message: what the node did about it, first on the card (thread-return.ts). */
  since_you_wrote?: string;
  /**
   * With `reply`: the writer says it holds everything the unread replies here say, up to this time
   * (thread-keep-one.ts coversRefusal). Then no earlier words are kept under it, and those replies
   * are no longer his to read (thread-covered.ts). Alone: the reply that stands holds them.
   */
  covers?: string;
  /** Back to needs, or new choices while in needs, on a thread that asked before: the same decision or a new one; an id: that question of the card (threads-model.ts askedById). */
  decision?: 'same' | 'new' | `ask-${string}`;
  /** Asks of the writer's task this one replaces (th-..., lt-...): they leave his Needs you (thread-supersede.ts). */
  supersedes?: string[];
  /** With branch_of: why it is a separate piece of work (thread-followup-joins.ts). */
  separate_reason?: string;
  /** The tasks it went to, all of them (replaces the list). */
  tasks?: string[];
  /** Add these tasks to the list. */
  add_tasks?: string[];
  /** Take these tasks off the list; the others stay, also one put on since the writer read it. */
  drop_tasks?: string[];
  close?: ThreadCloseHow;
  /** With close from a node: one line why it is over (thread-node-close.ts). Stored as `closed.why`. */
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
  ack_replies?: Array<{ req: number; node?: string; name: string; /** The reply as his card drew it: one that says others now is skipped (`thread_changed`). None (an older page): not asked. */ words?: string }>;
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
  /**
   * With `snooze`, from his page: his Undo of his Snooze, not an Unsnooze, by the time (`until`) of the snooze it takes
   * back. The card is as it was before it (threads-model.ts undoneSnooze), read where he had read it. Another snooze
   * stands there, or none (it was taken back already): nothing changes.
   */
  snooze_undo?: string;
  /** true lists it in his Watching group (it stays in its own group too), false ends the watch (a node never ends one of his). */
  watch?: boolean;
  /** Its place in Watching (an ISO time; Watching lists the oldest first): where he dragged it. Only on a watched thread. */
  watch_at?: string;
  /** He opened it from the bar: its red dot goes (thread-watch-news.ts). Only on a watched thread. */
  watch_seen?: boolean;
  /** With state needs from an agent: which of the user's kinds this is (stored: OrgThread.userKind), and why (user-kind.ts; never stored). */
  user_kind?: string;
  user_kind_why?: string;
  /** With user_kind: the user's earlier words the reason rests on, and what they were about (user-kind.ts). Never stored. */
  user_kind_words?: string;
  user_kind_about?: string;
  /** From a node: with close, his own words asking for it (closeAskOf); with known, those that go on from the answer (hisQuoted). Never stored. */
  user_words?: string;
  /** The task that already asks the user this thread's decision ("" clears it): stored as `askOwner` by threads-store.ts, never by updateThread. */
  ask_owner?: string;
  /** From the node, on a thread he acknowledged: where it goes (working, waiting or closed) and why, one line his card shows (thread-ack.ts ackPlace). Stored as `ackPlaced` by threads-store.ts, never by updateThread. */
  place?: string;
  place_why?: string;
  /** With state needs: the choices he picks from (thread-options.ts); [] clears them. */
  options?: unknown;
  /**
   * `reply` is the node's chat reply itself (its part above a card line, reply-part.ts): kept whole up to THREAD_ANSWER_MAX (`replyWhole` when longer than `reply`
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
  /** From the node, with state answered: finished with nothing new for him (thread_update state done). Stores `doneAt`, its words acknowledged (reply-said.ts saidOfPatch); ignored from him. */
  done?: true;
  /** From the node, with state working or pending: its words are his to read (reply-said.ts saidOfPatch), as a card line's are; ignored from him. */
  news?: true;
  /** A status line's words go over a result of the node's, a reply of its own on the thread: marked as `wordsOver` (thread-words-over.ts); only with `line` (never an op's). */
  words_over?: true;
  /** The thread (th-...) or named parent (tp-...) it branched from, "" takes it out: stored as `branchOf` by threads-store.ts (thread-layers.ts), never by updateThread. */
  branch_of?: string;
  /** With branch_of a named parent no thread carries any more (an Undo of the last one taken out): its name. */
  branch_name?: string;
  /** With branch_of, an Undo of a move: who hung it there and how, so the record goes back as it was, never as his move. */
  branch_was?: { by: ThreadWriter; at: string; via?: BranchVia };
  /** Its words no longer hold: one line of why, stored as `outdated` (organize/outdated.ts); null or "" takes the flag off. Never closes the card, marks nothing read; the agent's ends the question the card asks (undecided.ts). */
  outdated?: string | null;
}
