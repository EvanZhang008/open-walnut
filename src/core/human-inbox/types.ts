/**
 * Human Inbox — the record shapes for letters from agents to the human.
 *
 * A letter is a notification whose body is a DOCUMENT: the agent writes subject
 * + body once, well, for a human reader, and the human reads/replies/pins/
 * archives it. The envelope (who sent it, from which task/host) is stamped
 * server-side from the caller's session id, never written by the agent.
 *
 * Frozen contract: docs/plan/human-inbox-todo.md → "Letter record (store)".
 */

// @ts-ignore Shared type-only package contract is outside the server emit root.
import type { InboxLetterItem } from '../../../packages/plugin-api/src/inbox-items.js';
import type { LetterOrigin } from './letter-origin.js';
import type { CredentialAsk } from './credential-ask.js';
import type { AskReadMark } from '../org/ask-read-mark.js';
export type { LetterOrigin, LetterOriginKind } from './letter-origin.js';
export type * from '../../../packages/plugin-api/src/inbox-items.js';

/** WHY the letter exists. Drives how the UI treats it (badges, the Action needed chip). */
export type LetterType = 'completion' | 'action_required' | 'review' | 'info';

/**
 * Why a letter left the inbox without a person archiving it: `task_completed` = its task was
 * completed (a review or completion letter); `settled` = a decision letter nobody needs to answer
 * any more (its task completed, or its sender said the ask is moot), see `LetterRecord.settled`.
 */
export type LetterArchiveReason = 'task_completed' | 'settled';

/**
 * A decision letter closed without an answer, and why (2026-10-29: a "TestFlight upload blocked,
 * accept the agreement" letter still asked the user hours after its task had shipped three builds).
 */
export interface LetterSettled {
  /** One line the user reads: why nobody needs to answer it. */
  reason: string;
  at: number;
  /** The task that settled it; absent when Walnut did (its task completed). */
  by?: LetterAnsweredBy;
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
   * A decision letter's card read (org/ask-read-mark.ts): set by its door (user-kind-letter.ts) or a
   * later read (org/card-owed.ts), never by a sender. None: owed a read.
   */
  askRead?: AskReadMark;
}

export interface AwayThreadMark {
  taskId: string;
  since: number | null;
}

/** What a caller supplies to sendLetter. id/createdAt/state are stamped here. */
export interface NewLetter {
  /** Explicit credential location. The store canonicalizes host aliases before deduplication. */
  credentialAsk?: CredentialAsk;
  credential_ask?: CredentialAsk;
  subject: string;
  type: LetterType;
  /** Exactly one of html | markdown | htmlRef — see letterFieldMaxBytes. */
  html?: string;
  markdown?: string;
  /**
   * A staged body already on the hub's disk, from `POST /api/v1/human-inbox/body`
   * or from the gateway's chunked `argsFile` pull. Stands in for `html` so a
   * 100MB document never has to be a string in a JSON request. Accepts either
   * spelling — the op/route body uses `html_ref`, same as `task_refs`.
   */
  htmlRef?: string;
  html_ref?: string;
  /** Short plain-text preview; derived from the body when absent. */
  text?: string;
  /** action_required only. */
  actions?: LetterAction[];
  items?: InboxLetterItem[];
  /** Accepts either spelling — the op/route body uses `task_refs`. */
  taskRefs?: string[];
  task_refs?: string[];
  pin?: boolean;
  /**
   * The user themself asked this task for a letter or a report: send it even though the task
   * answers another task's request (human-inbox/reply-instead.ts). Either spelling; never stored.
   */
  userAsked?: boolean;
  user_asked?: boolean;
  /**
   * An update from a task that keeps Threads: the thread (th-...) it belongs to
   * (human-inbox/letter-to-thread.ts). Never stored on a letter.
   */
  thread?: string;
  /**
   * Why this letter about a snoozed task cannot wait for the snooze's date (human-inbox/
   * snooze-letter.ts): required then, and it leads the body. Either spelling; never stored apart.
   */
  snoozeReason?: string;
  snooze_reason?: string;
  /**
   * Which of the user's own kinds an action_required letter from Main or a lead is, and why
   * (org/user-kind.ts): required then, and it leads the body. Either spelling; never stored apart.
   */
  userKind?: string;
  user_kind?: string;
  userKindWhy?: string;
  user_kind_why?: string;
  /** The user's earlier words the reason rests on, and what they were about (org/user-kind.ts). Never stored. */
  user_kind_words?: string;
  user_kind_about?: string;
  /** With a design or picture in it: who reviewed it and what they checked (org/ask-clarity.ts). Never stored. */
  design_review?: string;
  /**
   * Why this letter goes again though the sender sent one with the same subject minutes ago
   * (human-inbox/duplicate-letter.ts). Either spelling; never stored.
   */
  resendReason?: string;
  resend_reason?: string;
  /** Why this decision letter asks what a task in its tree already asks the user (same-ask.ts). Never stored. */
  sameAskReason?: string;
  same_ask_reason?: string;
  /** Stamped by the route from the caller's sid, not by the agent. */
  sender: LetterSender;
  /** The door's read of its card (user-kind-letter.ts), stored as LetterRecord.askRead; a sender's own is dropped (withoutUserKind). */
  askRead?: AskReadMark;
}

/** A rich thread reply from the origin agent. */
export interface AgentReplyInput {
  items?: InboxLetterItem[];
  html?: string;
  markdown?: string;
  /** Staged body ref — same lane as NewLetter.htmlRef, either spelling. */
  htmlRef?: string;
  html_ref?: string;
  text: string;
}

/** A letter plus the body content read off disk (what the reader needs). */
export interface LetterThreadEntry extends ThreadEntry {
  /** Body content for a rich turn; absent when plain text OR when deferred. */
  body?: string;
  /** True when `bodyFile` was recorded but is gone from disk. */
  bodyMissing?: boolean;
  /** Size of this turn's body document on disk. */
  bodyBytes?: number;
  /** Too big to inline — stream it from `bodyUrl` instead. */
  bodyDeferred?: boolean;
  bodyUrl?: string;
}

export interface LetterDetail extends LetterRecord {
  /**
   * The document, inline — present whenever it fits under
   * LETTER_INLINE_BODY_MAX_BYTES (so: essentially every prose letter). ABSENT
   * for a big media body; `bodyUrl` then says where to stream it from.
   */
  body?: string;
  /** True when the body file is gone — `body` then holds an inline note. */
  bodyMissing?: boolean;
  /** Size of the body document on disk, always present. */
  bodyBytes?: number;
  /**
   * Set (with `body` omitted) when the document was too big to inline. Fetch it
   * from `bodyUrl`, which streams and honours Range.
   */
  bodyDeferred?: boolean;
  /** Streaming route for the document — relative, same origin as this reply. */
  bodyUrl?: string;
  thread: LetterThreadEntry[];
}

/** Envelope list + the unread count the bell/rail badge shows. */
export interface LetterList {
  letters: LetterRecord[];
  unreadCount: number;
}

export const LETTER_TYPES: readonly LetterType[] = [
  'completion',
  'action_required',
  'review',
  'info',
];

/**
 * Cap for the PLAIN fields — a markdown body, a thread turn's text, an answer's
 * note. Prose written for one phone screen; anything this big is already a
 * file's job.
 */
export const LETTER_BODY_MAX_BYTES = 200 * 1024;

/**
 * Cap for an HTML body, which is the one field that legitimately carries inline
 * MEDIA: a daily digest embeds its podcast as a base64
 * `<audio src="data:audio/mpeg;base64,…">`, and a short clip the same way with
 * `<video>`. Splitting it out (rather than raising the plain cap too) keeps the
 * fields that live in index.json, and the preview work every letter pays, as
 * small as they were.
 *
 * 100MB, and the number is a DISK sanity bound, not a transport ceiling. An
 * earlier version of this comment claimed the ceiling belonged to the transport
 * (one 32MB WebSocket frame on the phone's bridge hop). That was true only
 * because the body used to ride INLINE inside the letter JSON, which is a
 * design choice, not a law: a body over LETTER_INLINE_BODY_MAX_BYTES now leaves
 * the envelope entirely and moves in bounded batches at both edges.
 *
 *   in   — a big payload rides a FILE on the sender's host, and the hub pulls it
 *          back in HUMAN_INBOX_CHUNK_BYTES slices (gateway `argsFile`, or the
 *          two-step `POST /api/v1/human-inbox/body` ref for HTTP senders)
 *   out  — GET /api/v1/human-inbox/:id/body streams the file with Range; on a
 *          cloud replica each Range is served by looping the same bounded
 *          `server.human-inbox.body` pull, so no single frame ever holds it all
 *
 * So neither direction has a whole-body frame to blow up any more, and 100MB is
 * just "one letter must not quietly eat the disk". 100MB of base64 audio is
 * roughly two and a half hours of speech.
 *
 * Ordering invariant, pinned by tests/core/human-inbox-caps.test.ts: the only
 * layers that must still exceed a size are the ones a body can cross WHOLE —
 * the inline lane. HUMAN_INBOX_CHUNK_BYTES < WS frame maxPayload keeps the
 * batched lane safe at any total size.
 */
export const LETTER_HTML_MAX_BYTES = 100 * 1024 * 1024;

/**
 * How much body the letter-detail JSON still carries inline. Under this, `body`
 * is embedded exactly as before (one round trip for the overwhelming majority
 * of letters, which are prose). Over it, the detail answers with `bodyBytes` +
 * `bodyUrl` and no `body`, and the reader fetches the document from the
 * streaming route.
 *
 * 1MB is chosen to be far under every frame and parser limit on the path, so
 * the envelope response size stops being a function of the media a letter
 * happens to embed.
 */
export const LETTER_INLINE_BODY_MAX_BYTES = 1024 * 1024;

/**
 * One batch, for every hop that moves a body without holding it whole: the
 * hub's chunked pull of a sender-side `argsFile`, and the replica's chunked
 * relay of a body Range over the bridge.
 *
 * 2MB matches MAX_BRIDGE_FILE_BYTES (routes/file-content-bridge.ts) and the
 * daemon twins' fs.readRange budget — deliberately the same number, because
 * this is the same lesson: a frame that big survives the corporate SSH proxies
 * that kill larger ones, and sits far under the 32MB maxPayload that `ws`
 * enforces by closing the socket with 1009 before any handler runs.
 */
export const HUMAN_INBOX_CHUNK_BYTES = 2 * 1024 * 1024;

/** Which cap one field is held to. Unknown names get the plain cap. */
export function letterFieldMaxBytes(field: string): number {
  return field === 'html' ? LETTER_HTML_MAX_BYTES : LETTER_BODY_MAX_BYTES;
}

/** Envelope preview / push body budget. */
export const LETTER_PREVIEW_MAX_CHARS = 300;
