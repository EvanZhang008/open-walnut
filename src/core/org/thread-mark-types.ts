/**
 * The marks and records other thread modules write on a stored thread (thread-types.ts OrgThread),
 * apart from their rules: each is re-exported by the module that owns it.
 */
import type { ThreadTextSource, ThreadWriter } from './thread-message-types.js';
import type { ThreadPatch } from './thread-patch-types.js';

// card-full-told.ts

/**
 * How many tellings, the card signatures told (newest last), the gaps told in the model's words
 * (`gaps`, newest last; a record an older version wrote has none), and when the last one was.
 */
export interface ThreadFullTold {
  count: number;
  sigs: string[];
  gaps?: string[];
  at: string;
}

// choice-thread-model.ts

/** The Board choice a thread holds (OrgThread.choice). An older build keeps it unread (normalizeThread spreads unknown fields). */
export interface ThreadChoice {
  /** The Board's task (its owner): the answer is written there. */
  board: string;
  /** The choice's id on that Board. */
  id: string;
  /** The task the choice is about, when it names one other than the Board's own. */
  task?: string;
  /** The choice's options, as the Board had them when the thread opened. */
  options: Array<{ value: string; label: string }>;
  recommended?: string;
  /** Closed by Walnut because the experiment went off: opened again when it comes back on. */
  off?: true;
  /** The choice ended (answered, removed from the Board): the thread no longer holds it. */
  done?: true;
}

// letter-thread-model.ts

/** The letter a thread holds (OrgThread.letter). An older build keeps it unread (normalizeThread spreads unknown fields). */
export interface ThreadLetter {
  /** The letter's id (lt-...). */
  id: string;
  /** The task that sent it: its letter answer is found by it (web: openLetterFor). */
  task: string;
  /** The letter's buttons, as it had them when the thread opened. */
  options: Array<{ id: string; label: string; description?: string; recommended?: true }>;
  /** Closed by Walnut because the experiment went off: opened again when it comes back on. */
  off?: true;
  /** The letter ended (answered, settled, archived): the thread no longer holds it, whatever it asks later. */
  done?: true;
}

// thread-ack-undo.ts

/** One field a press changed: its value before (`was`) and after (`now`); a key that is absent was absent. */
export interface AckUndoField { was?: unknown; now?: unknown }

/** One press of his, as recorded: its time, the boxes it named (none: the card's own), and what it changed. */
export interface AckUndo {
  at: string;
  boxes: string[];
  fields: Record<string, AckUndoField>;
  /** Per message id: the message fields it changed (its read mark). */
  messages?: Record<string, Record<string, AckUndoField>>;
}

/** What an Undo names: the press's time, and the boxes it named (left out: whichever press has that time). */
export interface AckUndoTarget { at: string; boxes?: readonly string[] }

// thread-complete-close.ts

/** What a thread records of such a close (OrgThread). It outlives a reopen: the close is never made again for the same completion. */
export interface CompleteCloseFields {
  /** The `completed_at` of its task when Walnut closed it by this rule. */
  completeClosed?: string;
}

// thread-held-ask.ts

/** A decision set aside for his question: the card's own (`own`), or the one a node's write asked again meanwhile. */
export interface HeldAsk {
  /** The decision: the card's own fields (setAside), or the decision part of the node's write as it sent it (DECISION_KEYS). */
  patch: ThreadPatch;
  by: ThreadWriter;
  at: string;
  /** His question it was set aside for. */
  for: string;
  /** The writing session as Walnut verified it, and the door's options, for the write Walnut makes for it. */
  source?: ThreadTextSource;
  line?: true;
  author?: true;
  /** Taken off the card by his question (setAside), not a node's write: put back field by field. */
  own?: true;
  /** Its write was refused at a release (thread-held-ask-release.ts): logged once, tried again on later writes. */
  failedAt?: string;
}

// thread-question.ts

/**
 * The reply ending a turn of session `sid` (reply-card.ts at the turn's end, reply-card-stop.ts at
 * its Stop hook): the messages of his it answers are the ones that session got after the last turn
 * that ended read its messages (`after`, reply-card.ts readBefore) and up to this turn's end
 * (`upTo`). With nothing known of an earlier turn, only the last REPLY_TURN_MS before `upTo` count.
 * `queued`: his messages in that window the turn never read, their lines still in the session's
 * queue when it ended (reply-queued.ts fenceTurn): never answered by this reply. `queuedAll`: more
 * of them than QUEUED_IDS_MAX, so none of his messages is answered by it (fenced whole, never a
 * list cut short: review 2026-12-05 round 2, R2-S1).
 */
export interface ReplyTurn {
  sid: string;
  after?: string;
  upTo: string;
  /**
   * A turn whose lines are its threads' words (one that opened them, threads_card_stream, or whose
   * lines name threads with the reply as the card: turn-unpaired.ts unpairedOf): its text outside every
   * part (lib/card-turn.ts turnTextOutsidePairs), handed in memory from its end to its answered check
   * (reply-card.ts turnEndedWith). Never stored.
   */
  unpaired?: string;
  queued?: readonly string[];
  queuedAll?: true;
}

// thread-join-later.ts

/** On the moving thread: the join refused because `into` waited on his decision, made once it does not. */
export interface ThreadJoinAfter {
  /** The target, as the refused join named it (followed through later merges: threadIdNow). */
  into: string;
  /** When the join was first refused. */
  at: string;
  /** Who asked the join: the deferred merge is made as theirs, by the same rules. */
  by: ThreadWriter;
  /** The reply's turn that asked it, so his words of that turn read answered as in the reply's own join (thread-question.ts mergedState). */
  turn?: ReplyTurn;
  /**
   * The node itself asked it (a refused join it made, thread-join-due.ts markJoinLater, or its decision's
   * fold, thread-decision-fold.ts), with or without a reply turn: with threads_agent_files on, a mark with
   * neither is given up (joinsDue `no_turn`; marks from before this field). An older release drops it on read.
   */
  asked?: true;
}

// thread-layers.ts

/** His no to a thread's parent (rule 10), as stored on the thread: when, and the threads it is kept apart from. */
export interface ThreadBranchRefused { at: string; apart: string[] }

// thread-merged-record.ts

/** Who opened a merged thread: the node with its first post, or a message of his (`via`: chat, follow-up, letter). */
export interface ThreadOpened { by: 'node' | 'him'; at: string; via?: string }

/** Where a merged thread went: the thread (and its title then), who merged it, when; `task` when it is on another node. */
export interface ThreadMerged {
  id: string;
  title: string;
  at: string;
  by: ThreadWriter;
  /** Merged on another task of the tree (thread-tree-merge.ts): that task, and its name then. */
  task?: string;
  taskTitle?: string;
}
