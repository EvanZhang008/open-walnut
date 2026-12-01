/**
 * Unified notification model — the single shape every toast/feed source maps to.
 *
 * Replaces 6 bespoke toast implementations (cron, permission, operation-error,
 * sort hint, audio error) + the ambient NotificationPanel. Sources push a
 * Notification; the provider owns dedup, lifecycle (auto-dismiss), the toast
 * stack, and the persistent feed.
 */

import { audienceOf } from '@open-walnut/notice-audience';

/** Persistent kinds land in the feed + unread count; ephemeral kinds only toast. */
export type NotificationKind =
  | 'permission' | 'cron' | 'operation-error' | 'sort' | 'audio-error' | 'skill' | 'hook'
  /** A letter an agent wrote to the human — envelope only; the body lives in the
   *  letter store and is read in the Inbox reader (docs/plan/human-inbox.md). */
  | 'letter'
  /** A plugin's timed prompt (stand-up, focus block over): long toast, chime,
   *  up to three `actions`. Silenced by quiet mode like everything but asks. */
  | 'reminder'
  /** The UI explaining something it just did on its own (the session strip grew a
   *  column because every panel was pinned) and pointing at the setting behind it.
   *  Answers the human's own click, so ephemeral like `sort`, but long enough to
   *  read a sentence and press the button; never in the feed. */
  | 'hint'
  /** A remote host Walnut cannot use, the moment it first appears (HostProblemNotices). The
   *  notification panel lists the live problem itself (NotificationProblems), so the toast is
   *  its only copy outside that list: ephemeral, never in the feed, and silenced by quiet mode. */
  | 'host';
export type NotificationSeverity = 'info' | 'success' | 'warning' | 'error';

/**
 * Why a notice may pop up at all (`toastReason` on every toast): the only three reasons (the UI standard, "Toasts",
 * .claude/skills/walnut-ui-requirements/standard.md). A change the person just made and can see
 * (a create, move, resize, pin, reorder, sort, copy) has none, so it gets no toast: mod+z takes it
 * back. tests/web/toast-reason-ratchet.test.ts lists every call and the allowed ones by name.
 * - failure: something the person asked for did not happen, or happened only in part.
 * - out-of-sight: news from somewhere the person is not looking: background work that finished or
 *   waits on them, a change the app made on its own, their result landing out of view.
 * - undo-of-hidden: the Undo of a change that takes its object out of sight (delete, complete,
 *   archive, snooze, unschedule).
 */
export type ToastReason = 'failure' | 'out-of-sight' | 'undo-of-hidden';

/** One option an ACP provider offered for a permission request. */
export interface NotificationAcpOption {
  optionId?: string;
  kind?: string;
  name?: string;
}

/** A deep-link, callback, plugin op, plugin dialog or a call of Walnut's own API the toast/feed entry can offer. */
export interface NotificationAction {
  label: string;
  /** `navigate` uses react-router; `callback` invokes `run` (else the record's onAction); `op` POSTs args;
   *  `dialog` opens only the owning plugin's named slot in this window; `call` POSTs `args` to Walnut's own `path`
   *  (run by the server from its own record: the person's click, e.g. "I checked, start again" on a Health item). */
  kind: 'navigate' | 'callback' | 'op' | 'dialog' | 'call';
  to?: string;
  /** kind 'op' or 'dialog': the owning plugin (stamped server-side). */
  pluginId?: string;
  /** kind 'call' only: the API path (one of src/lib/notification-call-paths.ts). */
  path?: string;
  /** kind 'call' only: this button's place in the record's `actions`; the server runs the button it holds there. */
  at?: number;
  /** kind 'op' only: the FULL registered op name. */
  op?: string;
  /** kind 'dialog' only: the owner's local dialog slot id. */
  slot?: string;
  args?: Record<string, unknown>;
  /** kind 'callback', a toast born in this window only: this button's own handler. */
  run?: () => void;
  /** Epoch ms: the button means something only until then (a break's "End break" at the break's
   *  end). Past it the notice offers no such button and reads as history (displayActionsOf). */
  expiresAt?: number;
}

export interface Notification {
  id: string;
  kind: NotificationKind;
  severity: NotificationSeverity;
  title: string;
  body?: string;
  timestamp: number;
  /** true → feed + unread; false → toast-only (sort, audio-error). */
  persistent: boolean;
  /** feed-only; whether the user has seen it. */
  read?: boolean;
  /** The server's store holds it (a feed load or its broadcast): a later load without it means the server let it go. */
  fromServer?: true;
  /** stable identity for de-dup (perm:<requestId>, cron:<job>:<ts>, …). */
  dedupKey: string;
  sessionId?: string;
  /** deep-link target for task-producing notifications (e.g. cron). */
  taskId?: string;
  /** outcome once the notification settles — settled history, not an action item.
   *  permission: 'allowed'/'denied' (a human answered) or 'expired' = nobody
   *  answered and nobody can (session died, CLI withdrew the ask, superseded).
   *  operation-error: 'recovered' = the failing operation succeeded again, so the
   *  condition the error described is gone. 'stale' (this browser only, settled-asks.ts):
   *  the request was already settled elsewhere and this browser never learned which way. */
  resolved?: 'allowed' | 'denied' | 'expired' | 'recovered' | 'stale';
  /** operation-error only — which recoverable condition the error belongs to
   *  (`plugin:<id>`, 'git', 'backup', 'disk'). Server-owned; the UI renders the
   *  `resolved` stamp, this is carried through for debugging + parity — AND as
   *  the client-side fallback for `category` on records written before the
   *  humanizer shipped (see categoryOf in notification-model.ts). */
  recoveryKey?: string;
  /** operation-error only — the ROOT CAUSE shared across conditions, shape
   *  `host:<alias>`; the Errors pane folds cards sharing an open causeKey into
   *  one group (server-owned, src/core/notifications/error-cause.ts). */
  causeKey?: string;
  /** operation-error only — the Walnut that observed the failure when it was not
   *  the primary ('replica' = the cloud companion, whose feed syncs into this
   *  one). Its body already says so; absent = written by the primary. */
  origin?: 'replica';
  /** operation-error only — the FAMILY the Errors rail groups by ('Sessions',
   *  'API', a plugin's display name, …). Server-derived
   *  (src/core/notifications/humanize.ts); absent on pre-humanizer records. */
  category?: string;
  /** operation-error only — the RAW technical line (`[subsystem] {json}`, a
   *  stack) shown behind the card's Details toggle. `body` is the human
   *  sentence; this is the developer detail that used to BE the body. */
  detail?: string;
  action?: NotificationAction;
  /** The record's buttons, primary first, at most three. Authoritative over
   *  `action` when present (displayActionsOf in notification-actions.ts). */
  actions?: NotificationAction[];
  onAction?: () => void;
  /** Toast lifetime override (ms) for a toast whose action has its own clock: an
   *  Undo lives exactly as long as its undo can still run (undo/undo-stack.ts). */
  durationMs?: number;
  /** The toast's lifetime is its owner's (an Undo's stack): no timer of the provider's ends
   *  it, the owner dismisses it. */
  ownClock?: boolean;
  /** The time it has left now (an Undo whose clock stood still while it was out of sight):
   *  its timer bar starts from there. */
  timeLeftMs?: () => number;
  /** Called when the toast goes out of sight (behind newer ones) and comes back. */
  onShownChange?: (shown: boolean) => void;
  /** The key that runs `action` too (⌘Z for an Undo), drawn beside its label. */
  actionKeyHint?: string;
  /** emit a browser Notification when the tab is hidden (permission + reminder). */
  browserNotify?: boolean;

  // ── Permission detail (server-enriched: enough to render + answer inline) ──
  /** the provider's request id — first-class instead of parsed out of dedupKey. */
  requestId?: string;
  /** the tool asking for approval (Bash / ExitPlanMode / AskUserQuestion / …). */
  toolName?: string;
  /** COMPACTED tool input (src/core/notifications/permission-detail.ts). */
  input?: Record<string, unknown>;
  /** the provider's decision reason, when it supplied one. */
  reason?: string;
  /** ACP providers only — the option list the adapter offered. */
  acpOptions?: NotificationAcpOption[];

  // ── Letter envelope (kind 'letter') ──
  /** Which letter this envelope points at. The record carries NO body: read
   *  state, pin, type and the thread all live in the letter store, so the row
   *  and the reader fetch by this id (fallback: the `letter:<id>` dedupKey). */
  letterId?: string;

  // ── Shared enrichment: context to act without opening the session ──
  host?: string;
  sessionTitle?: string;
  project?: string;

  // ── Repair ──
  /** the coding session Ask AI to fix started for this error; server-owned. */
  fix?: { taskId: string; sessionId?: string; startedAt: number };

  // ── Occurrence folding (server-side upsert) ──
  /** occurrences folded into this record. Absent = 1. */
  count?: number;
  /** latest occurrence (epoch ms). `timestamp` stays first-seen. */
  lastTimestamp?: number;
  /** operation-error only: every occurrence reported (Walnut Health's count). */
  occurrences?: number;

  // ── Audience (src/core/notifications/audience.ts, the one rule) ──
  /** operation-error only: why the person must see it. Absent on an error = Walnut Health only.
   *  An error raised in this window for the person's own action gets 'own-action' in notify(). */
  needsYou?: string;
  /** Why it may toast at all (ToastReason). Absent on a record loaded from the feed. */
  toastReason?: ToastReason;
}

/**
 * What a source passes to notify(); id/timestamp/persistent default in-provider.
 * Toast-vs-feed-only is decided by the SHOULD_TOAST policy below, not per call:
 * a per-call override existed with zero callers and only invited one source to
 * quietly disagree with the policy.
 */
export type NotificationInput = Omit<Notification, 'id' | 'timestamp' | 'read' | 'toastReason'> &
  Partial<Pick<Notification, 'id' | 'timestamp'>> & { toastReason: ToastReason };

/** Per-kind toast auto-dismiss duration (ms). Mirrors the legacy per-toast values. */
export const TOAST_DURATION_MS: Record<NotificationKind, number> = {
  // An ask holds an agent until it is answered: its toast stays until then (or its ×).
  // The toaster shows two and folds the rest, so they never pile up.
  permission: Number.POSITIVE_INFINITY,
  cron: 8000,
  'operation-error': 6000,
  sort: 3000,
  'audio-error': 8000,
  skill: 10000,
  hook: 8000,
  // Never toasted (see SHOULD_TOAST) — the value only satisfies the Record.
  letter: 10000,
  // A reminder waits for the human: two minutes, and one of its buttons (or the
  // ×) takes it down earlier. A 10s toast would vanish before they looked up.
  reminder: 120_000,
  // A sentence plus a button: the 3s of a sort hint is too short to act on.
  hint: 8000,
  // Long enough to read the host's sentence and press Retry or Show details.
  host: 10000,
};

/** An error never leaves before this (2026-11-20: an error toast must not slip away before it is
 *  read). Opening its Details or pressing one of its buttons keeps it up until closed (pinToast). */
export const ERROR_TOAST_MIN_MS = 15_000;

/** How long a toast stays: its own clock, else its kind's, and an error at least ERROR_TOAST_MIN_MS. */
export function toastLifetimeMs(n: { kind: NotificationKind; severity: NotificationSeverity; durationMs?: number }): number {
  const base = n.durationMs ?? TOAST_DURATION_MS[n.kind];
  return n.severity === 'error' ? Math.max(base, ERROR_TOAST_MIN_MS) : base;
}

/**
 * Feed body cap for entries appended live over WS. Matches MAX_BODY_CHARS in
 * src/web/routes/notifications.ts (applied server-side on GET) so an entry
 * doesn't change length after a refresh.
 */
export const MAX_FEED_BODY_CHARS = 600;

/** Whether a kind persists to the durable feed (vs toast-only). */
export const IS_PERSISTENT: Record<NotificationKind, boolean> = {
  permission: true,
  cron: true,
  'operation-error': true,
  sort: false,
  'audio-error': false,
  skill: true,
  hook: true,
  letter: true,
  reminder: true,
  hint: false,
  host: false,
};

/**
 * Whether a notification should pop a toast, or land silently in the feed.
 *
 * Before this, EVERY notify() toasted — so a cron finishing and a skill landing
 * both interrupted the user with the same weight as a session blocked on a
 * permission. The policy keeps toasts for what needs a human NOW (permissions,
 * hard errors, hooks) and demotes routine automation to the feed + bell badge.
 * Ephemeral kinds (sort/audio-error) aren't in the feed at all, so a toast is
 * their only surface — always toast them.
 */
export function SHOULD_TOAST(n: { kind: NotificationKind; severity: NotificationSeverity; needsYou?: string; dedupKey?: string }): boolean {
  switch (n.kind) {
    case 'permission': return true;
    // Only an error that needs the person: the rest is Walnut Health's (audience.ts).
    case 'operation-error': return n.severity === 'error' && audienceOf(n) === 'user';
    case 'hook': return true;
    case 'sort': return true;
    case 'audio-error': return true;
    case 'cron': return false;
    case 'skill': return false;
    // A letter is deliberately asynchronous — it may be read on a phone days
    // later. Interrupting with a toast (which auto-dismisses) would be the
    // wrong weight AND would risk the human "seeing" it without reading it.
    // The bell badge + Inbox rail count are its surfaces.
    case 'letter': return false;
    // The point of a reminder is to interrupt (quiet mode aside, which the
    // provider applies on top of this policy).
    case 'reminder': return true;
    // Ephemeral with no feed copy: the toast is its only surface.
    case 'hint': return true;
    // A host problem the person must clear (a login) or that answers their Retry; Walnut
    // reconnects the rest itself and lists them in Walnut Health (audience.ts).
    case 'host': return audienceOf(n) === 'user';
  }
}
