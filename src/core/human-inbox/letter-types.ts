/**
 * The stored shape of a letter and its parts. types.ts, credential-ask.ts and letter-origin.ts hold
 * the rules over them and re-export them; this file imports types only, so the web console can read it.
 */
// @ts-ignore Shared type-only package contract is outside the server emit root.
import type { InboxLetterItem } from '../../../packages/plugin-api/src/inbox-items.js';
import type { BoxRef } from '../org/box-ref.js';

/** WHY the letter exists. Drives how the UI treats it (badges, the Action needed chip). */
export type LetterType = 'completion' | 'action_required' | 'review' | 'info';

/**
 * Why a letter left the inbox without a person archiving it: `task_completed` = its task was
 * completed (a review or completion letter); `settled` = a decision letter nobody needs to answer
 * any more (its task completed, or its sender said the ask is moot), see `LetterRecord.settled`.
 */
export type LetterArchiveReason = 'task_completed' | 'settled';

/**
 * A decision letter closed without an answer, and why. Without this record a letter would keep asking
 * the user for a decision after its task has completed and the answer no longer matters.
 */
export interface LetterSettled {
  /** One line the user reads: why nobody needs to answer it. */
  reason: string;
  at: number;
  /** The task that settled it; absent when Walnut did (its task completed). */
  by?: LetterAnsweredBy;
  /** Another question took its place on its card (org/held-over.ts): no press of it is taken any more. */
  replaced?: true;
}

/** Body is either ready-made HTML or markdown the reader renders. */
export type LetterBodyFormat = 'html' | 'markdown';

/** A one-click decision the reader renders as a button (action_required only). */
export interface LetterAction {
  id: string;
  label: string;
  description?: string;
  /** The one option the sender recommends: shown first and marked, and his bare yes in words picks it (answer-approval.ts). Additive. */
  recommended?: boolean;
}

/** Stamped server-side from the caller's session id — agents cannot set this. */
export interface LetterSender {
  sessionId: string;
  sessionTitle?: string;
  taskId?: string;
  taskTitle?: string;
  project?: string;
  /** Absent when the writing session's host could not be read. */
  host?: string;
  /**
   * The plugin that sent this letter, when a plugin did (`walnut.letters.send`).
   * Stamped host-side alongside `sessionId: 'external'`, never written by the
   * caller. It exists so a plugin's own `onAnswered` filter is EXACT rather than
   * "every external letter", and so a reader can say who the letter came from.
   */
  pluginId?: string;
  /** The plugin's own name, stamped beside `pluginId` so a reader can say who sent it. */
  pluginName?: string;
  /** The sending task's console agent (`task.agent_id`), e.g. `triage` for an Inbox Triage run. */
  agentId?: string;
  /**
   * `api`: a caller of the letter route Walnut could not tie to a session (a script, a tool, a
   * hand-started agent). Absent on a letter Walnut wrote itself, which also reads `external`.
   */
  via?: 'api';
}

/** The human's answer to an `action_required` letter. */
export interface LetterAnswer {
  actionId: string;
  label: string;
  freeText?: string;
  at: number;
  /** A task's session answered in the user's place; absent when the user answered. */
  by?: LetterAnsweredBy;
  /** Pressed on its thread's card, which went that far (org/request-replied.ts drawnTo): his answer reads the rest of its Request there (org/held-thread-model.ts). Absent for one given in the inbox. */
  drewTo?: string;
  /** What a task had answered in his place before he answered himself: it stands again once he takes his own back. */
  was?: LetterAnswer;
}

/**
 * Which task answered a letter or wrote a reply turn in the user's place (2026-10-27: whatever a
 * person does in the inbox an agent may do too, recorded as theirs). The origin session is told the
 * answer came from that task, not from its user.
 */
export interface LetterAnsweredBy {
  sessionId: string;
  taskId?: string;
  /** The task's title when the answer was recorded. */
  name?: string;
  /**
   * The user's own words the task answered on, as it quoted them (answer-approval.ts). Required of
   * a task's answer since 2026-10-29; absent on older records.
   */
  userWords?: string;
}

/**
 * One turn in the letter's conversation. `text` is always present (the plain
 * fallback shown in the thread); `bodyFile` + `bodyFormat` exist only when the
 * turn carried a rich body, stored beside the letter as `<id>.r<n>.<ext>`.
 */
export interface ThreadEntry {
  from: 'agent' | 'human';
  text: string;
  items?: InboxLetterItem[];
  bodyFormat?: LetterBodyFormat;
  bodyFile?: string;
  /**
   * Size the SENDER recorded for `bodyFile`, stamped at write time. Same job as
   * LetterRecord.bodyBytes: it is what a replica compares its own copy against.
   */
  bodyBytes?: number;
  at: number;
  /**
   * HUMAN turns only: the client's id for this reply (`POST .../human-reply`
   * `clientId`). A repeat of the same id is the same reply, never a second turn:
   * that is what makes a retry after a lost response, or a double tap, safe.
   */
  clientId?: string;
  /** HUMAN turns only: a task's session wrote this turn in the user's place (see LetterAnsweredBy). */
  by?: LetterAnsweredBy;
  /**
   * AGENT turns only: who wrote this turn, stamped by the server from the caller's session
   * (never from the body). The writer may not be the letter's sender, so its source links
   * resolve against this, not the letter's envelope. Absent on turns written before the
   * field existed: their writer is unknown, and a reader must not borrow the letter's sender.
   */
  sender?: LetterSender;
  /**
   * HUMAN turns only: the pictures sent with the words, as file names in the images folder
   * (GET /api/images/<name>; core/answer-pictures.ts). The delivery names them for the session to see.
   * Absent on a turn with none, and on every turn written before the field existed.
   */
  images?: string[];
  /** HUMAN turns only: the box of the thread's card he typed the words in, so there they reply to that whole Request (org/request-replied.ts). Absent for words written in the inbox. */
  box?: BoxRef;
  /** HUMAN turns only: typed in the letter's own field on its thread's card. */
  drewTo?: string;
  /**
   * HUMAN turns only: how far this turn got toward the origin session. Written
   * as `pending` in the same write that records the turn, then replaced by the
   * attempt's outcome. Absent on turns recorded before the field existed. A
   * reader shows it under the turn, so the status is still right after the
   * letter is closed and reopened, and a reader that sees `pending` knows the
   * outcome is still to come.
   */
  delivery?: ThreadEntryDelivery;
}

/** The persisted outcome of delivering one human turn (see ThreadEntry.delivery). */
export interface ThreadEntryDelivery {
  /**
   * pending  = recorded, the delivery attempt has not finished yet. A pending
   *            turn with no attempt running (the process died mid-delivery) is
   *            delivered again by a repeat of the reply's clientId.
   * queued   = handed to the session's message queue (a dead CLI is resumed).
   * deferred = queued but held: the session waits on a permission prompt.
   * skipped  = saved only: there is no origin session, or it has ended.
   * failed   = the attempt failed; a repeat of the reply's clientId retries it.
   */
  status: 'pending' | 'queued' | 'deferred' | 'skipped' | 'failed';
  /** Machine-readable why, for 'deferred' | 'skipped' | 'failed'. Bounded. */
  reason?: string;
  sessionId?: string;
  /** The queue row it went as (`queued`, `deferred`): he takes his answer back by that row (sessions/item-taken-back.ts). None from an older Walnut. */
  row?: string;
  /** When the attempt finished, epoch ms (for `pending`, when the turn was recorded). */
  at: number;
  /**
   * Only with `pending`, only on a replica: this box took the turn while the Mac was away and
   * keeps it for the Mac (its journal), which has not got it yet. The Mac delivers it when it
   * is back, in order and once; a reader says "received, goes out when the Mac is back"
   * instead of "sending". Absent everywhere else (an older reader shows `pending` as before).
   */
  held?: true;
}

/** The index record. Bodies live in their own files, never in here. */
export interface LetterRecord {
  /** `lt-<timestamp36>-<rand>` */
  id: string;
  subject: string;
  type: LetterType;
  bodyFormat: LetterBodyFormat;
  /** <= 300 chars of plain text, for the envelope row and the phone push. */
  textPreview: string;
  sender: LetterSender;
  createdAt: number;
  read: boolean;
  /**
   * When `read` last CHANGED. Conflict resolution between two copies of the
   * index is decided by the file's top-level `lastUpdated` (see LetterStoreFile),
   * not by this. It is here because `read` is a bare boolean and a boolean
   * carries no order at all. Its one consumer so far is the web console's Needs
   * Action grace window: a read but unanswered `action_required` letter stays
   * listed there for five minutes measured from this stamp (web/src/api/
   * human-inbox.ts isOpenDecision). Absent on a letter whose read flag has never
   * moved, which that consumer reads as "seen long ago".
   */
  readAt?: number;
  pinned: boolean;
  archived: boolean;
  /**
   * When `pinned` / `archived` last CHANGED, the same idea as `readAt`. Their
   * consumer is the late replay a cloud replica sends for a change the human
   * made while this box was out of reach: a flag that changed here after that
   * moment is newer, and the replay must not undo it (setLetterState `since`).
   * Absent until the flag first moves.
   */
  pinnedAt?: number;
  archivedAt?: number;
  /**
   * Why Walnut archived it, when Walnut did rather than a person. Only on an
   * archived letter; any later move of the flag drops it.
   */
  archivedReason?: LetterArchiveReason;
  /** Set when a decision letter was settled without an answer (see LetterSettled). */
  settled?: LetterSettled;
  /**
   * Size of the body document as the SENDER wrote it. Stamped at send time, so
   * it travels with the index — which is what lets a box holding only a COPY of
   * the body (a cloud replica, whose blob arrives over git-sync) tell a complete
   * copy from a half-synced one without asking the primary.
   */
  bodyBytes?: number;
  actions?: LetterAction[];
  items?: InboxLetterItem[];
  answered?: LetterAnswer;
  thread: ThreadEntry[];
  /** Task ids the letter cites; the reader renders them as task pills. */
  taskRefs?: string[];
  /**
   * The journal op that sent it: a letter a session wrote on a host while the
   * server was away, sent when the Mac drained that host (offline-merge/apply-letter.ts).
   * A redrain finds it here and sends nothing again. Absent on every other letter.
   */
  createdByOp?: string;
  /**
   * The op keys of Walnut's own sends this letter took as turns instead of a letter of their own
   * (letter-fold.ts: one open letter per matter, the sign-in fold too). A retry of one of them finds
   * it here and adds nothing again. At most JOINED_OPS_MAX, the newest kept.
   */
  joinedOps?: string[];
  /**
   * Sent by Main or a lead while the user was away from its chat (human-inbox/away-thread.ts): the
   * node's task and when the user was last in that chat (epoch ms, null = never). The node's later
   * updates of the same absence join this letter's thread instead of becoming letters.
   */
  awayThread?: AwayThreadMark;
  /**
   * Who the letter is from, as every inbox surface leads it (letter-origin.ts). Derived from
   * `sender` on every read of the store, never written by a sender.
   */
  origin?: LetterOrigin;
  /** Credential owner and kind, independent of its login targets or the sending task. */
  credentialAsk?: CredentialAsk;
  /**
   * What it asked before a renewal took a part out of `credentialAsk` (noteSignInsAsked): that field
   * says what is still to do, never what the user was told. Read both through signInsEverAsked.
   */
  credentialAsked?: CredentialAsk;
  /** Its writer named the sign-in in `credential_ask` (absent on a letter of before 2026-12-23, whose ask may be a guess from its words). */
  credentialNamed?: true;
  /**
   * Every sign-in it asks for was seen renewed, and it stays open for what else it says (narrowSignIn
   * `kept`): it owes no sign-in now (sign-in-card.ts). A new sign-in that joins clears it.
   */
  signInDoneAt?: number;
}

export interface AwayThreadMark {
  taskId: string;
  since: number | null;
}

/** One credential of a machine. `stops`: what stops once it runs out, in its sender's words; the letter and the card say it with the time. `run`: the command to renew it on that machine. */
export interface CredentialPart {
  kind: CredentialKind
  expiresAt?: number
  stops?: string
  run?: string
}

/** One machine's part of a sign-in ask: the machine holding the credential, not the remote machine it signs in to. */
export interface CredentialScope extends CredentialPart {
  host: string
  /** Other parts of this machine's sign-in later asks folded into this letter as turns (credentialFoldAddsTurn). */
  folded?: CredentialPart[]
}

/**
 * A sign-in ask: its own machine (the scope itself) and the other machines the same letter asks
 * the user to renew in one sign-in round (`also`). Without `also`, a letter that names a second
 * machine in its text would not stop a separate letter for that machine, and one sign-in round
 * would produce two letters. An open letter takes every later ask about any machine it names
 * (findCredentialLetter).
 */
export interface CredentialAsk extends CredentialScope {
  also?: CredentialScope[]
}

export const CREDENTIAL_KINDS = ['ssh-certificate', 'login-cookie', 'login'] as const
export type CredentialKind = typeof CREDENTIAL_KINDS[number]

export const LETTER_ORIGIN_KINDS = ['task', 'triage', 'session', 'walnut', 'plugin', 'script'] as const;
export type LetterOriginKind = (typeof LETTER_ORIGIN_KINDS)[number];

export interface LetterOrigin {
  kind: LetterOriginKind;
  /** What the user reads first: the task's or the run's name, "Walnut", the plugin's name. */
  name: string;
  /** The sending task, when one sent it (the surfaces link to it and show its live name). */
  taskId?: string;
  /** Walnut carries a press out itself, at once (its kind is `personOnly`): the buttons are no request to an AI. */
  pressActs?: true;
}
