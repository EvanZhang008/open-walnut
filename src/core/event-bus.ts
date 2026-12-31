/**
 * Event Bus — reactive backbone for the Walnut web application.
 *
 * Events are routed to named subscribers based on explicit `destinations`.
 */

import { randomBytes } from 'node:crypto';
import { BootWindow, type EventAddress } from './event-bus-boot-window.js';
import { log } from '../logging/index.js';
import type { EventPayloadMap } from './event-types.js';
import { endHandlerMark, runMeasured, startHandlerMark, type HandlerMark } from './observability/bus-handler-memory.js';
export type { EventPayloadMap } from './event-types.js';
export { eventData } from './event-types.js';

// ── Event name constants ──

export const EventNames = {
  // Task events
  TASK_CREATED: 'task:created',
  TASK_UPDATED: 'task:updated',
  TASK_COMPLETED: 'task:completed',
  TASK_DELETED: 'task:deleted',
  TASK_REORDERED: 'task:reordered',
  TASK_UNBLOCKED: 'task:unblocked',
  TASK_GROUPS_CHANGED: 'task:groups-changed',
  /** The tag display rules changed (a user rule, or a plugin default came or went). */
  TASK_TAG_DISPLAY_CHANGED: 'task:tag-display-changed',
  /** Emitted (beside TASK_UPDATED) only when a task's phase actually changed.
   *  Fires from ALL mutation paths — REST PATCH, agent task_update, session
   *  state machine, complete/toggle, bulk, sync pull — so hook consumers
   *  don't have to diff TASK_UPDATED payloads. */
  TASK_PHASE_CHANGED: 'task:phase-changed',

  // Calendar (external calendar events cache refreshed / event written)
  CALENDAR_UPDATED: 'calendar:updated',

  // Inline subagent streaming
  AGENT_SUBAGENT_STREAM: 'agent:subagent-stream',

  // ✦ AI task-search live progress (mini-session lines in the search panel)
  SEARCH_AGENT_PROGRESS: 'search-agent:progress',

  // Agent events (chat streaming)
  AGENT_TEXT_DELTA: 'agent:text-delta',
  AGENT_TOOL_ACTIVITY: 'agent:tool-activity',
  AGENT_TOOL_CALL: 'agent:tool-call',
  AGENT_TOOL_RESULT: 'agent:tool-result',
  AGENT_THINKING: 'agent:thinking',
  AGENT_RESPONSE: 'agent:response',
  AGENT_ERROR: 'agent:error',

  // Session events
  SESSION_START: 'session:start',
  SESSION_SEND: 'session:send',
  SESSION_INTERRUPT: 'session:interrupt',
  SESSION_STARTED: 'session:started',
  SESSION_ENDED: 'session:ended',
  SESSION_DELETED: 'session:deleted',
  SESSION_CONTENT_UPDATED: 'session:content-updated',
  SESSION_RESULT: 'session:result',
  SESSION_ERROR: 'session:error',
  /** A transfer's fork: the CLI announced itself and Walnut finished its record (rename included). */
  TRANSFER_FORK_INIT: 'transfer:fork-init',
  /** The idle reaper is about to kill this session's CLI (≤5 min out).
   *  This is the ONE honest pre-death warning Walnut can make: it comes from
   *  SessionHealthMonitor.checkIdleTimeout, the code that actually decides an
   *  idle reap, after every exemption. It is NOT `session:ended` (a per-turn UI
   *  refresh signal) and NOT process death (the daemon's reapSession) — see
   *  docs/decision/no-session-end-gist.md before building on either. */
  SESSION_WILL_REAP: 'session:will-reap',

  // Session streaming events (from --output-format stream-json)
  SESSION_TEXT_DELTA: 'session:text-delta',
  SESSION_THINKING_DELTA: 'session:thinking-delta',
  SESSION_TOOL_USE: 'session:tool-use',
  // The model began to write a tool call; `session:tool-use` comes once the call is whole.
  SESSION_TOOL_STARTING: 'session:tool-starting',
  SESSION_TOOL_RESULT: 'session:tool-result',
  SESSION_UNKNOWN_EVENT: 'session:unknown-event',
  // A host's Claude subscription limit reading moved (one frame per host,
  // src/core/sessions/subscription-limits.ts). About a host, never a session.
  HOST_SUBSCRIPTION_LIMITS: 'host:subscription-limits',
  // A session's usage-limit wait moved (src/core/sessions/usage-limit-wait.ts).
  SESSION_USAGE_LIMIT: 'session:usage-limit',
  SESSION_STATUS_CHANGED: 'session:status-changed',
  SESSION_MESSAGES_DELIVERED: 'session:messages-delivered',
  SESSION_QUEUED_CANCELLED: 'session:queued-cancelled',
  // Rows that left a session's queue unsent, or moved to another session's (session-queue-exits.ts): the delivery ledger's step.
  SESSION_QUEUE_LEFT: 'session:queue-left',
  /** What an answer he took back was to (sessions/given-back.ts). */
  SESSION_ANSWER_GIVEN_BACK: 'session:answer-given-back',
  SESSION_BATCH_COMPLETED: 'session:batch-completed',
  SESSION_BATCH_FAILED: 'session:batch-failed',
  SESSION_DELIVERY_HELD: 'session:delivery-held',
  SESSION_MESSAGE_QUEUED: 'session:message-queued',
  // What waits for a session's next message changed (held-notices-store.ts heldChanged): the chat reads its list again.
  SESSION_HELD_NOTES_CHANGED: 'session:held-notes-changed',
  // A session's saved messages (Save for later) changed: browsers re-read them (sessions/saved-messages.ts).
  SAVED_MESSAGES_CHANGED: 'saved-messages:changed',
  SESSION_SYSTEM_EVENT: 'session:system-event',
  /** Pictures of a session on another host that did not load in a browser may load now (one came, the host is asked again, its link is back). planned-pictures.ts. Not in the 'session:' family: hook dispatch and the host channel listen there. */
  PICTURES_MAY_LOAD: 'pictures:may-load',
  SESSION_USER_LINE: 'session:user-line',
  SESSION_BACKGROUND_TASKS: 'session:background-tasks',
  SESSION_USAGE_UPDATE: 'session:usage-update',
  SESSION_TURN_SPEED: 'session:turn-speed',
  SESSION_LIVE_ACTIVITY: 'session:live-activity',
  SESSION_SETTINGS_APPLIED: 'session:settings-applied',
  /** A session's provider controls changed on the provider's side (Codex leaving plan mode): read them again. */
  SESSION_CONTROLS_CHANGED: 'session:controls-changed',
  SESSION_RECAP_UPDATED: 'session:recap-updated',
  SESSION_TURN_SETTLED: 'session:turn-settled',
  /** A host stopped continuing a turn of a session it runs: the error card and phase edge it held,
   *  for the leader to raise (session-channel/leader-retry-over.ts). Never emitted for the leader's own sessions. */
  SESSION_RETRY_OVER: 'session:retry-over',
  /** The turn-end reply-language check sent the live turn's reply back (sessions/reply-sent-back.ts): chats drop its text. */
  SESSION_REPLY_SENT_BACK: 'session:reply-sent-back',
  /** A hook on the session's own host held the reply the turn ended on (the readback check): its note came down the stream. */
  SESSION_REPLY_HELD: 'session:reply-held',
  SESSION_MODEL_CATALOG: 'session:model-catalog',
  SESSION_PERMISSION_REQUEST: 'session:permission-request',
  SESSION_PERMISSION_RESOLVED: 'session:permission-resolved',
  /** A CLI scheduled task (cron) fired inside a session. Deliberately in the
   *  session: family (it is always session-scoped) so the hook dispatcher's
   *  existing 'session:' bus interest covers it — no new global wake-ups. */
  SESSION_CRON_FIRED: 'session:cron-fired',

  // Side question ("/btw") — native Claude Code side_question round-trip results.
  // The drawer subscribes to these to update without polling.
  SESSION_SIDE_QUESTION_DONE: 'session:side-question-done',
  SESSION_SIDE_THREAD_RENAMED: 'session:side-thread-renamed',
  SESSION_SIDE_QUESTION_ERROR: 'session:side-question-error',

  // Team events (Claude Code Teams — parallel agents)
  SESSION_TEAM_INFO: 'session:team-info',
  SESSION_TEAM_AGENT_DELTA: 'session:team-agent-delta',

  // Chat history events
  CHAT_HISTORY_UPDATED: 'chat:history-updated',
  /** A `chat` message is written down, its turn about to run: the sender's box may let go of it. */
  CHAT_ACCEPTED: 'chat:accepted',
  CHAT_COMPACTING: 'chat:compacting',
  CHAT_COMPACTED: 'chat:compacted',

  // Conversation events (multi-conversation per agent)
  CONVERSATION_CREATED: 'conversation:created',
  CONVERSATION_DELETED: 'conversation:deleted',
  CONVERSATION_UPDATED: 'conversation:updated',   // rename / pin / active-change

  // Cron events
  CRON_JOB_ADDED: 'cron:job-added',
  CRON_JOB_UPDATED: 'cron:job-updated',
  CRON_JOB_REMOVED: 'cron:job-removed',
  CRON_JOB_STARTED: 'cron:job-started',
  CRON_JOB_FINISHED: 'cron:job-finished',
  CRON_NOTIFICATION: 'cron:notification',

  // Subagent events
  SUBAGENT_START: 'subagent:start',
  SUBAGENT_SEND: 'subagent:send',
  SUBAGENT_STARTED: 'subagent:started',
  SUBAGENT_RESULT: 'subagent:result',
  SUBAGENT_ERROR: 'subagent:error',

  // Sync events
  SYNC_PULLED: 'sync:pulled',
  SYNC_CONFLICT_RESOLVED: 'sync:conflict-resolved',

  // Project registry events
  PROJECT_CREATED: 'project:created',
  PROJECT_RENAMED: 'project:renamed',
  PROJECT_DELETED: 'project:deleted',
  /** Registry-row metadata changed (default_cwd / default_host / summary / alias). */
  PROJECT_UPDATED: 'project:updated',

  // Notes events
  NOTES_UPDATED: 'notes:updated',
  NOTES_TREE_CHANGED: 'notes:tree-changed',
  /** The notes index holds every note and link again: a build of it ended, it opens again, or a merge of ids. */
  NOTES_INDEX_READY: 'notes:index-ready',
  /** A drawing scene's bytes changed (any writer: the editor, an agent's edit). */
  DRAWING_UPDATED: 'drawings:updated',
  /** The shared drawing library changed (PUT /api/drawings/library). */
  DRAWING_LIBRARY_UPDATED: 'drawings:library-updated',

  // Config events
  CONFIG_CHANGED: 'config:changed',

  // Audio capture events
  AUDIO_STARTED: 'audio:started',
  AUDIO_STOPPED: 'audio:stopped',
  AUDIO_CHUNK_SAVED: 'audio:chunk-saved',
  AUDIO_ERROR: 'audio:error',
  AUDIO_TRANSCRIPTION_COMPLETE: 'audio:transcription-complete',

  // System health events
  SYSTEM_HEALTH: 'system:health',

  // One remote host's daemon connect moved (a step, a success, a failure)
  HOST_STATUS: 'host:status',
  // A remote host's server began to answer reads of its sessions (it reports a moment after its link is up)
  HOST_ANSWERS_READS: 'host:answers-reads',

  // Mobile client incidents (a freeze/crash line arrived in an uploaded iOS log)
  CLIENT_INCIDENT: 'client:incident',

  // Cloud-companion setup job progress (never carries the pairing code)
  CLOUD_SETUP_UPDATE: 'cloud-setup:update',

  // Human Inbox: an agent sent the human a letter, or replied in its thread.
  // Envelope only — the body stays on disk (see HumanInboxLetterEvent).
  HUMAN_INBOX_LETTER: 'human-inbox:letter',

  // A task's Board (html, a thread, a mark) changed or was deleted.
  // Envelope only: clients re-read GET /api/v1/tasks/:id/board.
  BOARD_CHANGED: 'board:changed',

  // A task's tabs in the person's browser changed (core/browser-control/hub.ts): the task's
  // Browser view re-reads GET /api/v1/browser/view. Envelope only, never a frame.
  BROWSER_TABS_CHANGED: 'browser:tabs',

  // An Org node's Threads (the user's own requests to it) changed (core/org/threads-store.ts).
  // Envelope only: clients re-read GET /api/v1/tasks/:id/threads.
  ORG_THREADS_CHANGED: 'org-threads:changed',
  // The messages of his a session's running turn does not answer, per thread, changed
  // (core/org/turn-queued.ts): carries the node's new list; for the web's live card only.
  ORG_THREADS_QUEUED: 'org-threads:queued',

  // A topic (core/topics/: a group chat of tasks, org nodes and people) changed: a message, a
  // member, its close. Envelope only: clients re-read GET /api/topics/:id.
  TOPIC_UPDATED: 'topic:updated',

  // Who holds a Passwords unlock changed (core/vault/sessions.ts). Envelope only: each
  // window re-reads GET /api/v1/vault/status (web/src/api/vault-live.ts).
  VAULT_CHANGED: 'vault:changed',

  // A producer removed its own feed record (plugin notifications.dismiss).
  NOTIFICATION_REMOVED: 'notification:removed',

  // Quiet mode changed (src/core/quiet/quiet-state.ts). Web + plugins.
  QUIET_CHANGED: 'quiet:changed',

  // The focus space the person is in changed (src/core/focus-spaces/active.ts). Web.
  FOCUS_SPACE_CHANGED: 'focus-space:changed',

  // Voice input holds the music off (src/core/stt/media-hold.ts): a page playing
  // Walnut's own music (Rhythm) pauses it, and plays it again on active: false.
  STT_MEDIA_HOLD: 'stt:media-hold',

  // The microphones open for dictation on this machine changed (src/core/stt/open-mics.ts): a
  // voice conversation in a window of this machine stands aside while there is one.
  STT_DICTATION_MICS: 'stt:dictation-mics',

  // Presence for in-process subscribers (plugins), never broadcast to browsers:
  // human attention records banked, and throttled Mac-wide attention.
  TIME_BANKED: 'time:banked',
  TIME_OUTSIDE: 'time:outside',

  // Apple Health (src/core/health/): a sync stored new samples, and the once-per-
  // wake-date "last night is in" signal a morning routine wakes on. Same audience
  // as time:banked (global subscribers only); payloads carry dates, never values.
  HEALTH_INGESTED: 'health:ingested',
  HEALTH_SLEEP_READY: 'health:sleep-ready',
} as const;

export type EventName = (typeof EventNames)[keyof typeof EventNames];

// ── Types ──

export interface BusEvent {
  name: string;
  data: unknown;
  destinations: string[];
  urgency: 'normal' | 'urgent';
  /** When it happened (EmitOptions.timestamp: a host fact's original time), else when emitted. */
  timestamp: number;
  source: string;
  traceId: string;
  /** Set to `true` when this event is a re-emit (e.g. enriched data forwarded to web-ui).
   *  Global subscribers automatically skip re-emitted events to prevent double-processing.
   *  Typed as `true` (not `boolean`) — `false` is meaningless; absence means "not a re-emit". */
  reemit?: true;
  /** A host's fact the leader applies long after it happened (a leader that was away read it
   *  back; session-channel/channel.ts): a subscriber that acts only on what happens now skips it. */
  late?: true;
  /**
   * A line of a session this server runs, read again after a restart of this server (the attach read
   * on from its last judged turn end: claude-code-session.ts, experiment sessions_attach_read_on).
   * What it rebuilds is state and the turn's words; nothing draws it again in a chat. Set with `late`
   * on every event but a turn end's (emitStamp).
   */
  caughtUp?: true;
}

/**
 * What an emit is marked with by where it is emitted from (BusEvent.late, BusEvent.caughtUp): set by
 * the session runner, asked on each emit only while one is installed. Null: nothing. `outside` runs a
 * subscriber of a marked event out of the emitter's own context, so what the subscriber starts is not
 * read as the marked line's own handling (the runner's line scope).
 */
export type EmitStamp = (name: string, data: unknown) => { late?: true; caughtUp?: true } | null;
let emitStamp: EmitStamp | null = null;
let stampOutside: (<T>(run: () => T) => T) | null = null;
export function setEmitStamp(fn: EmitStamp | null, outside?: <T>(run: () => T) => T): void {
  emitStamp = fn;
  stampOutside = outside ?? null;
}

export interface EmitOptions {
  urgency?: 'normal' | 'urgent';
  source?: string;
  /** Mark this emit as a re-emit. Global subscribers will automatically skip it.
   *  Only set this when forwarding an already-processed event (e.g. enrichment pass).
   *  Typed as `true` — `false` is a no-op and should never be passed. */
  reemit?: true;
  /** See BusEvent.late. */
  late?: true;
  /** When the event happened, on this server's clock (BusEvent.timestamp); default now. A host's
   *  fact the leader applies carries its original time (session-channel/leader-boot.ts), so a
   *  subscriber that records a time (agent time, a journal line, a card's output) counts it there. */
  timestamp?: number;
}

export type SubscriberHandler = (event: BusEvent) => void | Promise<void>;
export type SubscriberFilter = (event: BusEvent) => boolean;

interface Subscriber {
  name: string;
  /** See SubscribeOptions.recoverAs. */
  recoverAs?: string;
  handler: SubscriberHandler;
  filter?: SubscriberFilter;
  /** When true, this subscriber receives ALL events regardless of destinations. */
  global?: boolean;
  /**
   * Optional event-name prefixes this (global) subscriber actually cares about.
   * When set, the bus skips this subscriber BEFORE invoking its handler for any
   * event whose name doesn't start with one of these prefixes. This keeps a
   * global subscriber from being woken on every high-frequency streaming event
   * (session:text-delta / tool-use / …) it would only early-return on anyway.
   * Only meaningful together with `global: true`. Match is `name.startsWith(prefix)`,
   * so a full event name acts as an exact match and `'task:'` matches all task events.
   */
  interest?: string[];
  /** SubscribeOptions.keepsWrites. */
  keepsWrites?: boolean;
}

/** Options object form for {@link EventBus.subscribe}. */
export interface SubscribeOptions {
  filter?: SubscriberFilter;
  global?: boolean;
  interest?: string[];
  /**
   * A boot subscriber (startServer's own, the runners, what the boot starts and waits for): one that
   * subscribes while the boot window is open is first handed what the boot sent it before it came
   * (event-bus-boot-window.ts). Everyone else gets live events only: a subscriber a request opens
   * (a stream that sent its snapshot first) would see what the snapshot holds again.
   */
  bootReplay?: boolean;
  /**
   * The event is the write's only way on (into a queue for another server, out of a second store),
   * and nothing at the next boot finds one that was missed. The server's stop keeps such a subscriber
   * until its HTTP server has closed (dropWriteKeepers; guard: tests/web/stop-write-keepers.test.ts).
   */
  keepsWrites?: boolean;
  /**
   * The name its failures are filed under (busRecoveryKey), for a subscriber whose `name` changes from
   * one run to the next (a plugin's handlers are numbered across the process): the next run's clean
   * dispatch then still retires the card the last one left.
   */
  recoverAs?: string;
}

// ── Event history ring buffer (for live debugging) ──

const EVENT_HISTORY_SIZE = 200;
const eventHistory: BusEvent[] = [];

/**
 * Return a read-only snapshot of the most recent events (up to 200).
 * Useful for live debugging and diagnostics.
 */
export function getEventHistory(): readonly BusEvent[] {
  return eventHistory;
}

// ── Key events that get info-level logging for end-to-end traceability ──

const KEY_BUS_EVENTS = new Set([
  'session:start', 'session:send', 'session:started', 'session:ended',
  'session:deleted', 'session:content-updated', 'session:result', 'session:error',
  'session:status-changed',
  'subagent:start', 'subagent:result', 'subagent:error',
  'task:created', 'task:updated', 'task:completed', 'task:deleted', 'task:unblocked',
  'task:phase-changed', 'session:cron-fired',
  // Rare by construction (once per session per idle episode) and the last thing
  // logged before a reap — worth an info line for post-mortems.
  'session:will-reap',
]);

// ── Subscriber-failure recovery ────────────────────────────────────────────────
//
// A throwing subscriber logs at error level, which lands a card in the
// notification center — and that card described a CONDITION ("main-ai chokes on
// session:result") that goes away the moment the same pair dispatches cleanly.
// Without a lifecycle it stayed red forever; the live feed had a bus
// `subscriber "main-ai" threw` card long after the bug behind it was gone.
//
// The bus is core and must never import server code, so the signal is injected.

type BusRecoveryPublisher = (keys: string[]) => void;
let publishBusRecovery: BusRecoveryPublisher | null = null;

/**
 * (subscriber, event) pairs that have thrown. ONLY failed pairs are inserted —
 * emit() is the hottest path in the app (tens of thousands of streaming deltas
 * per session), so the healthy branch must be a single Map.size check plus, in
 * the rare non-empty case, one Map.has. Recording every healthy dispatch would
 * mean a Map entry per (subscriber × event name) the box has ever seen.
 */
const failedBusPairs = new Set<string>();

/** `bus:<subscriber>:<eventName>` — the condition id for one failing pair. */
export function busRecoveryKey(subscriber: string, eventName: string): string {
  return `bus:${subscriber}:${eventName}`;
}

/** Wire the recovery signal (server.ts, at startup). Null clears it + the memory. */
export function setBusRecoveryPublisher(publish: BusRecoveryPublisher | null): void {
  publishBusRecovery = publish;
  failedBusPairs.clear();
}

/**
 * Take over the pairs the previous server left failing (the recovery keys of its open cards), so
 * this one's next clean dispatch of the pair retires the card. Without it a restart forgets them,
 * and one failure just before a deploy stays open and reads as an error that keeps happening.
 */
export function restoreFailedBusPairs(recoveryKeys: Iterable<string | undefined>): void {
  for (const key of recoveryKeys) if (key?.startsWith('bus:')) failedBusPairs.add(key);
}

/** Tests: clear the failed-pair memory without a server. */
export function _resetBusRecoveryForTest(): void {
  failedBusPairs.clear();
}

/** Tests: which pairs the bus currently considers failing. */
export function _failedBusPairsForTest(): string[] {
  return [...failedBusPairs];
}

function noteBusSubscriberFailure(subscriber: string, eventName: string): void {
  failedBusPairs.add(busRecoveryKey(subscriber, eventName));
}

/**
 * A dispatch of `(subscriber, eventName)` completed without throwing. Retires the
 * pair's error card if it had one, on the failing→healthy EDGE (the pair leaves
 * the set, so a steady stream of healthy dispatches signals exactly once).
 *
 * Zero cost when nothing has ever failed: `.size === 0` short-circuits before any
 * string is built.
 */
function noteBusSubscriberSuccess(subscriber: string, eventName: string): void {
  if (failedBusPairs.size === 0) return;
  const key = busRecoveryKey(subscriber, eventName);
  if (!failedBusPairs.delete(key)) return;
  // Never let the recovery signal become the reason a dispatch "failed": this is
  // called from inside emit()'s try and from a promise continuation, where a
  // throw would either be attributed to the subscriber or surface as an
  // unhandled rejection.
  try {
    publishBusRecovery?.([key]);
  } catch { /* notification bookkeeping must not break the bus */ }
}

// ── EventBus ──

export class EventBus {
  private subscribers = new Map<string, Subscriber>();
  /** Async handler runs not finished yet (handlersSettled waits for them). */
  private runs = new Set<Promise<void>>();
  /** What the boot sent before its subscribers came (event-bus-boot-window.ts). */
  private boot = new BootWindow();

  /**
   * From the boot's start until it is done (startServer), every event is kept, and a subscriber that
   * comes in that time gets, first and in order, what it would have got had it been there (2026-12-12:
   * the server answers before its session runner subscribes, and a session started in that moment was
   * lost: its record made, its CLI never started). Only subscribers that ask for it (`bootReplay`).
   */
  beginBootWindow(): void { this.boot.begin(); }

  /** The boot is done (or stopped): nothing more is kept; replays still under way finish. */
  endBootWindow(): void { this.boot.end([...this.subscribers.keys()]); }

  /** An event sent to `name` now reaches it: it is subscribed, or the boot window keeps it for it. */
  willReach(name: string): boolean { return this.subscribers.has(name) || this.boot.isOpen(); }

  /**
   * Register a named subscriber.
   * Events are delivered only when the subscriber's name is in the event's destinations
   * (or destinations includes "*"), unless `global: true` is set — then the subscriber
   * receives ALL events regardless of destinations.
   */
  subscribe(name: string, handler: SubscriberHandler, filter?: SubscriberFilter | SubscribeOptions): void {
    const had = this.subscribers.has(name);
    let bootReplay = false;
    if (filter && typeof filter === 'object' && ('global' in filter || 'interest' in filter || 'filter' in filter || 'bootReplay' in filter || 'keepsWrites' in filter || 'recoverAs' in filter)) {
      this.subscribers.set(name, { name, handler, filter: filter.filter, global: filter.global, interest: filter.interest, keepsWrites: filter.keepsWrites, recoverAs: filter.recoverAs });
      bootReplay = filter.bootReplay === true;
    } else {
      this.subscribers.set(name, { name, handler, filter: filter as SubscriberFilter | undefined });
    }
    if (!bootReplay || had) return;
    // A boot subscriber that came during the boot: what it missed first, in order (event-bus-boot-window.ts).
    if (this.boot.isOpen()) {
      this.boot.joined(name, {
        hand: (event) => {
          const subscriber = this.subscribers.get(name);
          if (!subscriber || !this.routes(subscriber, event)) return false;
          this.invoke(subscriber, event, null);
          return true;
        },
        addressed: (event) => {
          const subscriber = this.subscribers.get(name);
          return !!subscriber && this.addressed(subscriber, event);
        },
      });
    } else if (this.boot.cameAfterClose(name)) {
      // The boot should wait for it before it says it is done (tests/web/runners-held-at-boot-guard.test.ts).
      log.bus.warn('a boot subscriber came after the boot window closed: what the boot sent it before is lost', { subscriber: name });
    }
  }

  /**
   * Remove a subscriber by name.
   */
  unsubscribe(name: string): void {
    this.subscribers.delete(name);
    this.boot.left(name);
  }

  /** The server stopped and its HTTP server has closed: the subscribers kept for its last writes go. */
  dropWriteKeepers(): void {
    for (const s of [...this.subscribers.values()]) if (s.keepsWrites) this.unsubscribe(s.name);
  }

  /** Whether `subscriber` gets `event` (the one routing rule, for an emit and a boot replay alike). */
  private routes(subscriber: Subscriber, event: BusEvent): boolean {
    // Apply subscriber filter if present
    return this.addressed(subscriber, event) && (!subscriber.filter || subscriber.filter(event));
  }

  /** The part of the rule that reads only the event's address (all that is left of one the boot window dropped). */
  private addressed(subscriber: Subscriber, event: EventAddress): boolean {
    // Global subscribers skip re-emitted events (they already saw the original)
    if (subscriber.global && event.reemit) return false;
    // Global subscribers receive all events regardless of destinations
    // Normal subscribers must be in the event's destinations (or destinations includes "*")
    if (!subscriber.global && !event.destinations.includes('*') && !event.destinations.includes(subscriber.name)) return false;
    // Interest filter (global subscribers only): skip BEFORE invoking the handler
    // when the event name doesn't match any declared prefix. This is the hot-path
    // optimization — a high-frequency streaming event (session:text-delta, …) no
    // longer wakes every global subscriber that would just early-return on it.
    // Guard on `global`: a non-global subscriber is already gated by destinations
    // above, and interest is only ever set via the options-object path, but the
    // explicit check keeps the intent clear and prevents future misuse.
    return !(subscriber.global && subscriber.interest && !subscriber.interest.some(p => event.name.startsWith(p)));
  }

  /**
   * Emit a typed event to matching subscribers.
   * Overload 1: known event name from EventPayloadMap → data type is enforced.
   * Overload 2: arbitrary string → data is unknown (backward compat for dynamic forwarding).
   */
  emit<E extends keyof EventPayloadMap>(name: E, data: EventPayloadMap[E], destinations: string[], options?: EmitOptions): void;
  emit(name: string, data: unknown, destinations: string[], options?: EmitOptions): void;
  emit(name: string, data: unknown, destinations: string[], options?: EmitOptions): void {
    const event: BusEvent = {
      name,
      data,
      destinations,
      urgency: options?.urgency ?? 'normal',
      timestamp: options?.timestamp ?? Date.now(),
      source: options?.source ?? 'unknown',
      traceId: randomBytes(4).toString('hex'),
      ...(options?.reemit ? { reemit: true } : {}),
      ...(options?.late ? { late: true } : {}),
    };
    let outside: (<T>(run: () => T) => T) | null = null;
    if (emitStamp) {
      const stamp = emitStamp(name, data);
      if (stamp?.late) event.late = true;
      if (stamp?.caughtUp) event.caughtUp = true;
      if (stamp) outside = stampOutside;
    }

    // Ring buffer for live debugging
    eventHistory.push(event);
    if (eventHistory.length > EVENT_HISTORY_SIZE) {
      eventHistory.shift();
    }

    // debug (not trace) — emit() is on the hot path; trace would log on every single event
    log.bus.debug(`emit ${name}`, { traceId: event.traceId, destinations, source: options?.source });

    // Upgrade key events to info for end-to-end traceability
    if (KEY_BUS_EVENTS.has(name)) {
      log.bus.info(`emit ${name}`, { traceId: event.traceId, destinations, source: options?.source });
    }

    this.boot.record(event);

    for (const [, subscriber] of this.subscribers) {
      // One still catching up on the boot gets this after what it missed, from its replay.
      if (this.boot.replaying(subscriber.name) || !this.routes(subscriber, event)) continue;
      this.invoke(subscriber, event, outside);
    }
  }

  /** Run one subscriber's handler on one event, its failures logged and counted. */
  private invoke(subscriber: Subscriber, event: BusEvent, outside: (<T>(run: () => T) => T) | null): void {
    const name = event.name;
    const condition = subscriber.recoverAs ?? subscriber.name;
    let mark: HandlerMark | null = null;
    try {
      log.bus.debug('event delivered', { name, subscriber: subscriber.name, traceId: event.traceId });
      // What the process grew while this handler's work ran (turn and task events only), less what
      // grew while it only waited on another host (its waits report into its mark: runMeasured).
      mark = startHandlerMark(subscriber.name, name, event);
      const call = () => runMeasured(mark, () => subscriber.handler(event));
      const result = outside ? outside(call) : call();
      // If handler returns a promise, catch async errors too
      if (result && typeof result.then === 'function') {
        const run: Promise<void> = result.then(
          () => { this.runs.delete(run); endHandlerMark(mark); noteBusSubscriberSuccess(condition, name); },
          (err: unknown) => {
            this.runs.delete(run);
            endHandlerMark(mark);
            noteBusSubscriberFailure(condition, name);
            log.bus.error(`subscriber "${condition}" threw on event "${name}" (async)`, {
              eventName: name,
              traceId: event.traceId,
              error: err instanceof Error ? err.message : String(err),
              stack: err instanceof Error ? err.stack : undefined,
              // The condition, so the next clean dispatch of this exact pair
              // retires the card instead of it staying red forever.
              recoveryKey: busRecoveryKey(condition, name),
            });
          },
        );
        this.runs.add(run);
      } else {
        endHandlerMark(mark);
        // Sync handler that returned: the dispatch is already complete here.
        // (An async one is NOT — its success is the .then above; calling this
        // now would retire the card while the promise is still in flight.)
        noteBusSubscriberSuccess(condition, name);
      }
    } catch (err) {
      // A sync throw ends its measurement too (endHandlerMark ends a mark once).
      endHandlerMark(mark);
      noteBusSubscriberFailure(condition, name);
      log.bus.error(`subscriber "${condition}" threw on event "${name}"`, {
        eventName: name,
        traceId: event.traceId,
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
        recoveryKey: busRecoveryKey(condition, name),
      });
    }
  }

  /**
   * Hand one event to the named subscribers only, global or not (a replay to a known set: a host's
   * resend family after it stood down, session-channel/stand-down-held.ts). Each one's interest and
   * filter still apply; it is not recorded in the history and no other subscriber sees it.
   */
  deliverTo(names: readonly string[], name: string, data: unknown, options?: Pick<EmitOptions, 'source' | 'timestamp'>): void {
    const event: BusEvent = {
      name, data, destinations: [...names], urgency: 'normal',
      timestamp: options?.timestamp ?? Date.now(), source: options?.source ?? 'unknown', traceId: randomBytes(4).toString('hex'),
    };
    for (const n of names) {
      const subscriber = this.subscribers.get(n);
      if (!subscriber) continue;
      if (subscriber.interest && !subscriber.interest.some(p => name.startsWith(p))) continue;
      if (subscriber.filter && !subscriber.filter(event)) continue;
      try {
        const result = subscriber.handler(event);
        if (result && typeof result.then === 'function') {
          result.then(undefined, (err: unknown) => {
            log.bus.error(`subscriber "${subscriber.name}" threw on a replayed "${name}" (async)`, { eventName: name, traceId: event.traceId, error: err instanceof Error ? err.message : String(err) });
          });
        }
      } catch (err) {
        log.bus.error(`subscriber "${subscriber.name}" threw on a replayed "${name}"`, { eventName: name, traceId: event.traceId, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  /** The names of the subscribers registered now (a host's `'*'` is expanded against them: session-channel/event-classes.ts). */
  subscriberNames(): string[] {
    return [...this.subscribers.keys()];
  }

  /**
   * Check if a subscriber is registered.
   */
  has(name: string): boolean {
    return this.subscribers.has(name);
  }

  /**
   * Resolves once every async handler run started so far has finished (a test waits on the work
   * an emit set off, not on a clock). Runs started after the call are not waited for.
   */
  handlersSettled(): Promise<void> {
    return Promise.all([...this.runs]).then(() => undefined);
  }

  /**
   * Remove all subscribers.
   */
  clear(): void {
    this.subscribers.clear();
    this.boot.end();
  }
}


// ── Singleton ──

export const bus = new EventBus();
