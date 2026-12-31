/**
 * The marks and records other thread modules write on a stored thread (thread-types.ts OrgThread),
 * apart from their rules: each is re-exported by the module that owns it.
 */
import type { ThreadWriter } from './thread-message-types.js';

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
  /** It ended with nobody needing to answer it: Walnut's own line on that is no news (held-marks.ts endedMoot). */
  moot?: true;
  /** When it asked again because the user took the answer back (held-thread-model.ts askedAgain). */
  again?: string;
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
  /** It ended with nobody needing to answer it: Walnut's own line on that is no news (held-marks.ts endedMoot). */
  moot?: true;
  /** When it asked again because the user took the answer back (held-thread-model.ts askedAgain). */
  again?: string;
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

/**
 * What an Undo names: the press's time, and the boxes it named (left out: whichever press has that time). With no
 * time, `boxes` are replies by id (`rp-...`) or name (thread-requests.ts replyBox) to mark unread, whatever read them, and whenever;
 * with `undo` that mark is taken back: each is again what it was.
 */
export interface AckUndoTarget { at?: string; boxes?: readonly string[]; undo?: true }

// thread-complete-close.ts

/** What a thread records of such a close (OrgThread). It outlives a reopen: the close is never made again for the same completion. */
export interface CompleteCloseFields {
  /** The `completed_at` of its task when Walnut closed it by this rule. */
  completeClosed?: string;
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
   * lines name threads with the reply as the card: turn-unpaired.ts unpairedOf): its last message's text
   * outside every part (lib/card-turn.ts turnTextOutsidePairs), handed in memory from its end to the write of
   * its answers (reply-part-answers.ts outsideAnswer). Never stored.
   */
  unpaired?: string;
  queued?: readonly string[];
  /**
   * The messages of his this turn read, by id, where its span of time holds more than this turn (several ended while the
   * leader's link was down) or its start is not known: these and no others (turn-read-his.ts). Absent: every one in the span.
   */
  read?: readonly string[];
  queuedAll?: true;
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
