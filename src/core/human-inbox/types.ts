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
import type { LetterRecord, LetterType, LetterSender, LetterAction, ThreadEntry } from './letter-types.js';
export type {
  LetterRecord, LetterType, LetterBodyFormat, LetterSender, LetterArchiveReason, LetterSettled, LetterAnsweredBy,
  LetterAction, LetterAnswer, ThreadEntry, ThreadEntryDelivery, AwayThreadMark,
} from './letter-types.js';
export type { LetterOrigin, LetterOriginKind } from './letter-origin.js';
export type * from '../../../packages/plugin-api/src/inbox-items.js';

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
