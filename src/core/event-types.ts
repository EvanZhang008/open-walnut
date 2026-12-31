/**
 * Centralized event payload types for the Walnut event bus.
 *
 * Every bus event has a typed payload defined here. Consumers use
 * `eventData<'event:name'>(event)` instead of manual `as { ... }` casts.
 */

import type {
  Task,
  TaskPhase,
  SessionMode,
  ProcessStatus,
  SessionProvider,
  ConversationMeta,
  SessionStatusSnapshot,
  SessionThreadMeta,
  SessionTurnSpeed,
} from './types.js';

// ── Task events ──

export interface TaskCreatedEvent {
  task: Task;
  /** Echo of the `client_request_id` the creating client sent (POST /api/tasks),
   *  so an optimistic client can match this broadcast to its own in-flight
   *  create even when it arrives before the HTTP response. Never stored. */
  clientRequestId?: string;
  /** quickStartSession({deferStart}) filed the task without starting it: no SESSION_START follows yet. */
  deferredStart?: true;
}
export interface TaskUpdatedEvent {
  /** Null denotes a bulk mutation that requires consumers to refetch. */
  task: Task | null;
  /** Stable IDs affected by a bulk mutation, used by incremental indexers. */
  taskIds?: string[];
  oldProject?: string;
  newProject?: string;
  count?: number;
}
export interface TaskCompletedEvent { task: Task }
/** Emitted only on a REAL phase transition (oldPhase !== newPhase), from every
 *  mutation path. `source` tells hooks who drove the change. */
export interface TaskPhaseChangedEvent {
  task: Task;
  oldPhase: TaskPhase;
  newPhase: TaskPhase;
  /** 'api' | 'agent' | 'session' | 'sync' | 'bulk' | 'migration' | 'hook:<id>' */
  source: string;
  sessionId?: string;
  /** The session whose API call made the change (x-walnut-caller-sid), when one did. */
  actorSid?: string;
}
export interface TaskDeletedEvent {
  id?: string;
  task: Task;
  /** Set by a merge whose survivor still exists: where the task's work went, so
   *  a page open on the victim can say so and link to it (task-deleted-id.ts). */
  mergedInto?: TaskMergedInto;
}
/** The survivor a merged task went into, as a `task:deleted` names it. */
export interface TaskMergedInto { id: string; title: string }
/** `project` is the single grouping layer; '' = Inbox. */
export interface TaskReorderedEvent { project: string; taskIds: string[] }
export interface TaskUnblockedEvent { task: Task; unblockedBy: Task }
/** Virtual task-group membership or label changed (created / renamed / dissolved). */
export interface TaskGroupsChangedEvent { group_id?: string; label?: string; dissolved_group_ids?: string[] }
/** Carries nothing: a listener re-reads the rules (GET /api/v1/tasks/meta/tag-display). */
export type TaskTagDisplayChangedEvent = Record<string, never>;

// ── Project registry events ──

/** Emitted the first time a project registry row is created (ensureProject). */
export interface ProjectCreatedEvent { name: string; source: string }

/**
 * A project registry row was renamed. `to` is the CANONICAL spelling the row now
 * carries (a merge resolves to the target's existing spelling), so a consumer
 * holding the old name can follow it forward without a lookup.
 */
export interface ProjectRenamedEvent {
  from: string;
  to: string;
  /** True when the rename folded into an existing project (case-insensitive). */
  merged: boolean;
  /** Tasks that moved with it. */
  count: number;
  source: string;
}

/** A project registry row is gone; its tasks went to Inbox or a fallback project. */
export interface ProjectDeletedEvent {
  name: string;
  source: string;
  movedToInbox: number;
  /** 'grouping-removed' cascade: tasks kept their provider binding and moved here. */
  movedToProject?: string;
}

/** Registry-row metadata changed (default_cwd / default_host / summary / alias). */
export interface ProjectUpdatedEvent {
  name: string;
  /** The merged blob, so a consumer needs no follow-up GET for the common fields. */
  metadata: Record<string, unknown>;
}

// ── Session lifecycle events ──

/**
 * A transfer's fork spawn reached its CLI init AND its persist / rename / queue
 * move finished (claude-code-session.ts). `actualId` is the id the CLI announced;
 * it differs from `preassignedId` when the CLI did not take `--session-id`.
 */
export interface TransferForkInitEvent {
  attemptId: string;
  preassignedId: string | null;
  actualId: string;
  renamed: boolean;
  /** Set instead of an init when the runner refused the start (actualId is ''): the transfer stops waiting. */
  refused?: string;
}

export interface SessionStartEvent {
  taskId: string;
  message: string;
  host?: string;
  cwd?: string;
  mode?: string;
  model?: string;
  effort?: import('./types.js').SessionEffort;
  /** The default model of this session's Agent-tool subagents nothing names one for (the engine split's `subagent_model`). */
  subagentModel?: string;
  /** Coding-agent engine ('claude' default, 'codex' → ACP worker backend). */
  engine?: import('./types.js').SessionEngine;
  project?: string;
  title?: string;
  appendSystemPrompt?: string;
  /**
   * FORK ONLY (core/sessions/spawn-prefix.ts): the parent's exact
   * `--append-system-prompt`, or null when the parent runs without one. When
   * set, the runner passes it verbatim and skips its own context build so the
   * fork's first API call reuses the parent's prompt cache.
   */
  appendSystemPromptExact?: string | null;
  fromPlanSessionId?: string;
  forkedFromSessionId?: string;
  /**
   * REWIND (core/sessions/session-rewind.ts): resume the parent transcript only up
   * to this message uuid, via the CLI's `--resume-session-at`. Only honored
   * together with forkedFromSessionId — a rewind always lands in a fresh
   * transcript, never appended under the turns it discarded.
   */
  resumeSessionAtMessageUuid?: string;
  /** With it: the parent's history row the copy's inherited history ends at (SessionRecord.rewoundAtRowId). */
  rewoundAtRowId?: string;
  /**
   * TRANSFER (the native fork of the retired new-task transfer; no caller sets it now): resume from this absolute transcript file
   * (`--resume <file> --fork-session`) instead of the parent's id. Only honored
   * together with forkedFromSessionId.
   */
  resumeFile?: string;
  /** TRANSFER: the attempt whose fork this is; the init emits TRANSFER_FORK_INIT with it. */
  transferAttemptId?: string;
  /**
   * Caller-chosen session id (UUID), passed to the CLI as `--session-id`.
   *
   * Why: the CLI's own id normally only becomes known when it emits its first
   * init JSONL line — 3–11s after the click. Every UI surface is keyed by that
   * id, so the panel could not exist until then (the old "pending column"
   * spinner). Letting the caller mint the id up front makes the real session
   * panel mountable in the SAME frame as the click; the CLI adopts the id when
   * it eventually spawns. Must be a v4-shaped UUID (validated at the edge) —
   * it becomes a filename on the exec host.
   */
  preassignedSessionId?: string;
  /**
   * Launch-config bundle (full-replace system prompt / MCP mounts /
   * allowedTools) expanded into CLI args at spawn and persisted on the record so
   * a cold `--resume` re-applies it. See core/types.ts SessionProfile.
   */
  profile?: import('./types.js').SessionProfile;
  /**
   * Marks the session as bound to a UI conversation lane: exempt from host
   * capacity counting and hidden from the default session lists.
   */
  lane?: string;
  /**
   * When the original user message was spilled to a temp file (Quick Start long paste),
   * the pointer to that local file. For remote sessions, the file is uploaded to the
   * same path on the remote host before the session starts.
   */
  largePromptFile?: { localPath: string; originalLength: number };
  /**
   * Wall-clock timestamp (Date.now()) when the HTTP request that triggered this
   * session start was received. Used purely for latency instrumentation — lets the
   * init handler break down end-to-end time-to-init across each hop (route → send →
   * spawn → CLI init). Optional; absent for non-HTTP-triggered starts.
   */
  requestTs?: number;
  /**
   * The human's own words, when `message` carries a Walnut-built prefix in front
   * of them (an ACP ask's persona, the attached-image context block).
   *
   * Every NAME the runner derives (session title, task description) reads this
   * and never `message`: a title reading "[Walnut agent profile] You are the
   * agent described below…" shows the reader configuration where they expect
   * their own request. Absent means the message IS the words, which is every
   * caller that prepends nothing.
   */
  namingMessage?: string;
  /**
   * The first message is already attributed: a person typed it, or its sender framed it (the stored
   * text of a retry or a rewind, a lane turn framed by its source). Absent means the session runner
   * frames it as Walnut's when it would read as a person's (sessions/send-frame.ts `frameStartData`),
   * so a new emitter that forgets to say who wrote the text is framed, never trusted.
   */
  attributed?: true;
  /** Required with attributed: the path that typed, framed or replayed this first message. */
  attributionSource?: string;
  /**
   * This session runs a Walnut console agent ("Ask Walnut"), rather than a plain
   * coding session.
   *
   * On the native engine the profile already says so (it carries the persona). An
   * ACP engine has no profile channel, so the flag is how the runner knows to
   * mount Walnut's own tools for it — a persona written about `task_list` and
   * `note_edit` is unreachable prose without them.
   */
  walnutAgent?: boolean;
}

export interface SessionSendEvent {
  sessionId: string;
  taskId?: string;
  message: string;
  mode?: string;
  interrupt?: boolean;
  /** The message is what a waiting task waited for (a reply to its request, a
   *  subtask's completion or error): its turn ends the wait for good instead of
   *  giving it back (core/task-wait-resume.ts). */
  endsWait?: boolean;
  /** A person's word on the leader ended this stop of theirs (its id, sessions/person-stop.ts): the host that
   *  judges the session hears it with the next send there, whatever that send's own source is. */
  personSpoke?: string;
  /** Walnut's own release of a row held for the turn's end: whoever wrote it, it is no word after a Stop pressed since. */
  atTurnEnd?: true;
  /**
   * The leader handed this session over (a panel opened on it, or a delivery), words or none: in one a
   * person stopped, an ACP session's worker comes up for its controls and nothing in line goes to it.
   */
  attaches?: true;
  /** When it was sent (ms, this server's clock), for one that waited for this server (phase.ts sentAt). */
  sentAt?: number;
  /** The queue rows it stands for: what a person's message there answers (sessions/person-inputs.ts). On a host, the person's lines
   *  the leader sent with it (none: it carries no words of theirs), each `typed` into the session or, false, a letter's answer. */
  rows?: Array<{ id: string; typed?: boolean }>;
}

/** Bare turn-stop (composer stop button): interrupt the running turn WITHOUT
 *  sending a message. Distinct from SessionSendEvent{interrupt:true}, which
 *  interrupts AND delivers the queued message. */
export interface SessionInterruptEvent {
  sessionId: string;
  /** Who stops it (sessions/person-stop.ts): after a person's Stop only a person's words start work in
   *  the session again. Required, so every new way of stopping a turn says which it is. */
  stoppedBy: 'person' | 'stand-in' | 'agent' | 'walnut';
}

export interface SessionStartedEvent {
  sessionId?: string;
  taskId?: string;
  claudeSessionId?: string;
  project?: string;
  host?: string;
  title?: string;
  provider?: SessionProvider;
}

export interface SessionEndedEvent {
  sessionId?: string;
  taskId?: string;
  autoCompleted?: number;
}

export interface SessionDeletedEvent {
  sessionIds: string[];
}

/** A persisted session field included in the indexed document changed. */
export interface SessionContentUpdatedEvent {
  sessionId: string;
}

export interface SessionResultEvent {
  sessionId: string;
  taskId?: string;
  result: string;
  /** The replies this turn had ended on before a Stop hook's note sent it on: with `result` below them they are
   *  its answer (sessions/turn-answer.ts). Absent when no note did. */
  answerBefore?: string[];
  isError?: boolean;
  /** True only for a terminal upstream retry-exhaustion signature. */
  retryExhausted?: boolean;
  /** The subscription's usage limit stopped the turn (sessions/usage-limit-wait.ts continues it at the reset). */
  usageLimit?: import('./sessions/usage-limit-model.js').UsageLimitFacts;
  /** An ACP turn's own stop reason. */
  stopReason?: string;
  /** The queue rows an ACP turn took (a Claude Code one names its lines, session:user-line). */
  rowIds?: string[];
  /** The model's safeguards refused this turn (sessions/safeguard-stop.ts): the safeguard switch counts it. */
  safeguardStop?: import('./sessions/safeguard-stop.js').SafeguardStopFacts;
  interrupted?: boolean;
  /** The turn was a compaction stopped before its boundary (claude-code-session.ts): it ends as no work stopped. */
  compactionStopped?: boolean;
  /** The runner saw its process die and reports that as the turn's end (no result line came). */
  processDied?: boolean;
  /** A withheld turn drained with the very words its withheld result already said (withheld-result,
   *  before a restart too): its words are heard, never read again (session-hooks/derive/session.ts). */
  wordsSaid?: true;
  /** CLI's cumulative cost for the current process (running total, restarts at 0
   *  on each --resume). For DISPLAY only — do NOT bill this; it would re-charge the
   *  whole running total every turn (the 13× session-cost inflation bug). */
  totalCost?: number;
  /** The billable INCREMENT since the last result (totalCost minus the per-process
   *  watermark). This is what gets recorded to the usage ledger. 0 for replayed
   *  results. Absent on legacy daemon payloads — consumers must NOT fall back to
   *  billing totalCost when this is undefined. */
  costDelta?: number;
  duration?: number;
  /** The CLI's per-turn token counts (result.usage). Cache fields ride along so
   *  the usage ledger row for the turn carries the real numbers. */
  usage?: {
    input_tokens: number;
    output_tokens: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
  /** Model the turn ran on (the first message's model), for the ledger row. */
  model?: string;
  /** Final speed readout of the turn (Walnut-side timing, see SessionTurnSpeed). */
  speed?: SessionTurnSpeed;
  /** True when a Claude Code team (in_process_teammate) is still active — this is an
   *  intermediate result, not turn-over. Consumers skip NEED_ACTION/triage. */
  teamActive?: boolean;
  /** True when a dynamic-workflow / background subagent set is still in flight — this
   *  result is intermediate, not turn-over. Consumers skip NEED_ACTION/triage. */
  backgroundActive?: boolean;
  detachedBgActive?: boolean;
  wakeupPending?: boolean;
  /** Turn generation of the emitting session at emit time (ClaudeCodeSession._turnGen).
   *  A late consumer compares it against the live instance's CURRENT gen: if the live
   *  gen is higher, a NEWER turn already started and this result must not drive phase
   *  (incident ab0152cd, 2026-08-05 — the ~800ms-late NEED_ACTION flip repainted a
   *  visibly streaming session as completed). Absent on non-CLI emitters → gate fails
   *  open. */
  turnGen?: number;
}

export interface SessionErrorEvent {
  error: string;
  taskId?: string;
  sessionId?: string;
  /** The queue rows the ACP turn that ended on this error took. */
  rowIds?: string[];
  /** An ACP engine's turn the subscription's usage limit stopped (sessions/usage-limit-wait.ts). */
  usageLimit?: import('./sessions/usage-limit-model.js').UsageLimitFacts;
  /**
   * The engine's CLI on the session's host is not signed in (core/agents/engine-sign-in.ts): the
   * chat says "<Engine> is not signed in on <host>" and links to its sign-in in Settings.
   * `host` is the host key ('__local__' for this machine), `hostName` how a person knows it.
   */
  signIn?: { engine: string; host: string; hostName: string };
  fromPlanSessionId?: string;
  /**
   * Structured error kind — lets downstream consumers (agent tools, UI) react
   * without string-matching the error message.
   * - 'conversation_lost': Claude CLI could not find the session JSONL on disk
   *   (typically the remote host's conversation store was wiped). The session
   *   record has already been auto-archived; caller should start a fresh session.
   * - 'delivery_failed': the message batch could NOT be delivered to the CLI
   *   (SSH/daemon down, spawn failure). The batch was reverted to 'pending' in
   *   the disk queue — it is NOT lost. This is a connectivity status, not a turn
   *   outcome: handlers must NOT emit SESSION_BATCH_COMPLETED, must NOT call
   *   removeProcessed, and must NOT re-trigger processNext (that combination
   *   caused the 2-req/s infinite retry loop of 2026-06-10).
   */
  errorKind?: 'conversation_lost' | 'delivery_failed';
  /** The batch was parked (it waits for a Retry), not put back to be re-sent: a delivery_failed
   *  batch, or the first line of a start the host refused (Claude Code not installed). */
  parked?: boolean;
  /** The parked message's own row says this error, with its Retry: the panel adds no error row. */
  saidOnMessage?: boolean;
  /**
   * The exit of the process a person's Stop ended, or a stop Walnut or another task asked for (the row keeps that end:
   * providers/claude-code-session.ts personEndOutlives). Still the turn's end, for the runner and
   * the queue's hand-on; nothing else: no error card, push, phase move, turn-error hook or error row.
   */
  endedByPerson?: true;
  /**
   * The process was found dead with no exit code, and this object spawned it then (ms; 0: attached to it).
   * A restart of its host ends one so, and restart recovery may have told that death already
   * (sessions/restart-death.ts restartToldDeath): then this is no second error card.
   */
  lostProcessSpawnedAt?: number;
  /** delivery_failed only: the host did not answer in time and the batch is sent again then (ISO). */
  retryAt?: string;
  /**
   * The process ended before it read its first line (killed while it booted, or its
   * start never reached its host), and restart recovery sends that line again by
   * itself (sessions/start-recovery.ts). The machine's failure, not the user's:
   * no card, no push, no error notice to an asker, and the task keeps its session.
   */
  startRecovery?: boolean;
}

// ── Session streaming events ──
//
// ACP dialect: these events mirror the Agent Client Protocol's `session/update`
// vocabulary (agentclientprotocol/claude-agent-acp) so upstream fix patterns
// port 1:1. Mapping:
//   SESSION_TEXT_DELTA + msgId      ≈ agent_message_chunk { content, messageId }
//   SESSION_THINKING_DELTA + msgId  ≈ agent_thought_chunk { content, messageId }
//   SESSION_TOOL_USE                ≈ tool_call { toolCallId, status: pending }
//   SESSION_TOOL_RESULT             ≈ tool_call_update { toolCallId, status: completed/failed }
//   SESSION_RESULT                  ≈ turn end (prompt response { stopReason })
//   SESSION_USAGE_UPDATE            ≈ usage_update { used, size }
// The invariant that makes IDs useful: a CHANGE in msgId marks a new message —
// consumers group chunks by msgId instead of guessing by position/content.

export interface SessionTextDeltaEvent {
  sessionId: string;
  taskId?: string;
  delta: string;
  /** Anthropic API message id (`msg_…`) of the assistant message this delta
   *  belongs to, captured from SSE `message_start`. The SAME id appears on the
   *  persisted JSONL line (`message.id`), so live blocks and history messages
   *  share a natural key — no content matching needed. Optional: absent on
   *  legacy paths that predate id threading. */
  msgId?: string;
  /** Non-null when this text belongs to an inline subagent (Agent/Task).
   *  The CLI interleaves subagent lines into the main session's stream with
   *  parent_tool_use_id set — without threading it here, subagent text renders
   *  as main-conversation text and splits the live turn mid-token. */
  parentToolUseId?: string;
  /** Subagent identity (from the CLI's inline-subagent lines). Lets the UI
   *  label an ORPHAN task group when the parent Agent tool_call is no longer
   *  in the buffer (background subagent continuing after turn end / resume). */
  subagentType?: string;
  taskDescription?: string;
  /** Positional replay verdict at emit time (daemon `v` vs consumedOffset —
   *  same yardstick as the live result/idle replay guards). true = replayed
   *  history (must never raise phase/status), false = positionally NEW output
   *  (ground truth the CLI is working — may self-heal a wrongly-settled
   *  record), undefined = no positional info (legacy path, be conservative). */
  replayed?: boolean;
}

/**
 * The model began to write a tool call in main-lane message `msgId`. The whole call (`session:tool-use`)
 * follows 1 to 3 s later, once its input is written: the words before it are known here to be a progress
 * line, so a view that holds them (lib/reply-language-live.ts) lets them go now. Live only, never replayed.
 */
export interface SessionToolStartingEvent {
  sessionId: string;
  taskId?: string;
  msgId?: string;
}

export interface SessionToolUseEvent {
  sessionId: string;
  taskId?: string;
  toolName: string;
  toolUseId: string;
  input?: Record<string, unknown>;
  planContent?: string;
  /** Non-null when this tool call belongs to a subagent Task */
  parentToolUseId?: string;
  /** See SessionTextDeltaEvent.subagentType/taskDescription. */
  subagentType?: string;
  taskDescription?: string;
  /** The assistant message the call belongs to, the id its saved row carries: the live
   *  turn's fold keys on it, so a fold the reader opened stays open when history takes it. */
  msgId?: string;
  /** See SessionTextDeltaEvent.replayed. */
  replayed?: boolean;
}

export interface SessionToolResultEvent {
  sessionId: string;
  taskId?: string;
  toolUseId: string;
  result: string;
  /** Non-null when this result belongs to a subagent Task */
  parentToolUseId?: string;
}

export interface SessionThinkingDeltaEvent {
  sessionId: string;
  taskId?: string;
  delta: string;
  /** See SessionTextDeltaEvent.msgId — same semantics for thinking chunks. */
  msgId?: string;
  /** See SessionTextDeltaEvent.parentToolUseId — same semantics. */
  parentToolUseId?: string;
  /** See SessionTextDeltaEvent.replayed. */
  replayed?: boolean;
}

/** Catch-all for Claude CLI event types we don't know how to parse.
 *  Surfaced as a SystemBlock in the UI so new CLI fields never silently
 *  disappear. `scope` identifies which layer saw it (top-level JSONL,
 *  stream_event subtype, or content_block_delta delta type). */
export interface SessionUnknownEventPayload {
  sessionId: string;
  taskId?: string;
  scope: 'top_level' | 'stream_event' | 'delta';
  eventType: string;
  /** First 500 chars of the raw JSONL line, for diagnostics. */
  snippet: string;
}

/** A session's usage-limit wait moved (SessionRecord.usageLimit; null = closed). */
export interface SessionUsageLimitEvent {
  sessionId: string;
  taskId?: string;
  usageLimit: import('./types.js').SessionUsageLimit | null;
  /** Present when the continued note moved (null: cleared). */
  continued?: import('./types.js').SessionUsageLimitContinued | null;
}

/** One host's Claude subscription limit readings (GET /api/subscription-limits returns the same frames). */
export type HostSubscriptionLimitsEvent = import('./sessions/subscription-limits.js').HostLimitFrame;

export interface SessionStatusChangedEvent extends SessionStatusSnapshot {
  /** Canonical versioned wire contract. Top-level fields are compatibility mirrors. */
  status: SessionStatusSnapshot;
  phase?: TaskPhase;
  fromPlanSessionId?: string;
  forkedFromSessionId?: string;
  /** Present when an ACP provider replaces its externally visible session ID. */
  previousSessionId?: string;
  /** Present when the background AI wrote question meta (a title, a verdict, a
   *  takeaway): the whole stored list, so an open panel adopts it without a
   *  record refetch (it refetches only on result, error and reconnect). */
  threadMeta?: SessionThreadMeta[];
  /** The record's model (null: none yet): a panel that holds a model-less copy takes it from here.
   *  Absent only on an event from a host on an older version. */
  model?: string | null;
  /** The record's stop request state, when it has one. Changes with no status change when a stop
   *  is asked, withdrawn or fails; the recovery bar reads its state again on it. */
  stopRequestState?: 'pending' | 'confirmed' | 'failed';
}

export interface SessionMessagesDeliveredEvent {
  sessionId: string;
  count: number;
  /** The delivered batch's queue message ids (`qm-…`). Lets the frontend
   *  remove exactly these optimistic bubbles instead of "the first N".
   *  Optional during rollout; the failure path (SessionBatchFailedEvent)
   *  always carried ids — this closes the success/failure asymmetry. */
  messageIds?: string[];
  /** The delivering session's turn generation right after delivery
   *  (ClaudeCodeSession.turnGen): the generation of the turn that will answer
   *  this batch. An idle send opens a new turn (gen bump), a mid-turn send joins
   *  the running one. Lane turns match their result with it
   *  (core/sessions/lane-turn.ts). Absent on non-CLI emitters (ACP). */
  turnGen?: number;
}

/** Messages the CLI had queued behind a running turn and dropped when the user
 *  stopped it (like Esc in Claude Code, which puts them back in the input). */
export interface SessionQueuedCancelledEvent {
  sessionId: string;
  /** Queue ids (`qm-…`) of the dropped messages, oldest first. */
  messageIds: string[];
  /** Their text for the composer, one entry per id: as queued (send wrappers included), of his answer to a letter only what he typed ('': a press). */
  messages: string[];
  /** Each as the person sent it (QueuedMessage.asSent), null for a row that kept none: what goes back to his box. Absent when none did. */
  asSent?: Array<string | null>;
}

/** The queue row of an answer he took back, and what it answered: his chat box, which holds its words again, drops them once he
 *  answers that elsewhere (sessions/given-back.ts). `at`: when he took it back. */
export interface SessionAnswerGivenBackEvent {
  row: string;
  to: Array<import('./sessions/given-back.js').AnswerTo>;
  at: string;
}

/** Rows that left a session's queue by a way that is not their delivery (session-queue-exits.ts). */
export interface SessionQueueLeftEvent {
  sessionId: string;
  /** The rows (a host's fact keeps only its own session's: session-channel/fact-keys.ts). */
  messageIds: string[];
  /**
   * Each row's step, by id: `removed` (left unsent), `dropped` (retired), `read` (the CLI took it),
   * `written` (its words rode another line), `queued` (moved here from another session, or back in
   * line from a park), `parked` (set aside where it is, with why; `via: wait` for a hold on its own
   * clock). Read only for the ids in messageIds. An older leader skips a step it does not know.
   */
  exits: Record<string, { step: 'removed' | 'dropped' | 'read' | 'written' | 'queued' | 'parked'; why?: string; via?: string;
    /** removed, dropped: who sent the words that left unsent, and the words (sessions/lost-words.ts); an older host sends none. */
    lost?: Array<{ from?: string; fromTask?: string; title?: string; requestId?: string; note?: true; text: string }> }>;
}

export interface SessionBatchCompletedEvent {
  sessionId: string;
  count: number;
  /** See SessionMessagesDeliveredEvent.messageIds. */
  messageIds?: string[];
}

export interface SessionBatchFailedEvent {
  sessionId: string;
  messageIds: string[];
  error: string;
  /** The rows were parked: they wait for a Retry, or (`waitsFor`) for the agent to run. */
  parked?: boolean;
  /** The readiness kind the parked rows wait on (QueuedMessage.waitsFor). */
  waitsFor?: string;
}

/** Messages that wait, not yet written, behind one whose delivery is being confirmed. */
export interface SessionDeliveryHeldEvent {
  sessionId: string;
  messageIds: string[];
  /** One sentence for the user, shown on the waiting bubbles. */
  reason: string;
  /** When Walnut sends them again by itself (ISO): the bubble shows the time and a Send now. */
  retryAt?: string;
}

export interface SessionMessageQueuedEvent {
  sessionId: string;
  messageId: string;
  message?: string;
  source?: string;
  /** The queue that stored the row put it in the delivery ledger itself (sessions/delivery-ledger.ts recordQueuedRow). */
  ledgered?: true;
  /** Who sent it (QueuedMessage.sentBy): an agent's card folds on arrival. */
  sentBy?: 'person' | 'agent';
  /** An agent's row as stored, when it differs from `message` (a peer's note,
   *  enveloped only in the queue). The panel renders this, as on a reload. */
  queuedText?: string;
  /** A person's row as stored, when it differs from `message` (its image references, the hints
   *  it carried): what reached the session, read by the context recovery to resend it whole
   *  (sessions/context-full-recovery.ts). The panel ignores it. */
  rowText?: string;
  /** A person's own words where `message` is Walnut's text around them (QueuedMessage.asSent): what the panel's bubble shows. */
  asSent?: string;
  /** The user-line uuid the send named (QueuedMessage.userUuid): a client whose send answer
   *  was lost knows by it that the server kept the message (web api/session-send.ts). */
  userUuid?: string;
  /** Queue row's enqueue time (server clock): the bubble's time floor for
   *  history matching, see web optimistic-dedup.ts. */
  enqueuedAt?: string;
  /** Held for the session's next wake (sessions/cold-hold.ts): why, and when it goes at the latest. */
  heldReason?: string;
  heldRetryAt?: string;
  /** The person asked for it to wait until the running turn ends (sessions/queue-after-turn.ts). */
  afterTurn?: true;
  /** A person's send: the recordings dictated into it and the box's own text (stt/dictation-ids.ts), for Voice Accuracy's exact pairing. */
  dictationIds?: string[];
  dictationText?: string;
}

/** ACP dialect: ≈ session/request_permission (request side). Previously emitted
 *  as an anonymous cast — typed here so the vocabulary is complete. */
export interface SessionPermissionRequestEvent {
  sessionId: string;
  taskId?: string;
  requestId: string;
  toolName: string;
  input?: Record<string, unknown>;
  reason?: string;
  /** ACP adapters offer their own option list instead of a plain allow/deny. */
  acpOptions?: Array<{ optionId?: string; kind?: string; name?: string; detail?: string; takesNote?: boolean; savedTo?: string }>;
  /** The tool call it gates (claude-permission-options.ts permissionEventFields). */
  toolUseId?: string;
}

/** ACP dialect: ≈ session/request_permission outcome. */
export interface SessionPermissionResolvedEvent {
  sessionId: string;
  taskId?: string;
  requestId: string;
  toolName?: string;
  allowed: boolean;
  turnGen?: number;
  /** The CLI withdrew the request (control_cancel_request), or a daemon
   *  reconcile found it stale. Emitters have always sent this; the type didn't
   *  say so, which is how the server's stamp path came to ignore it. */
  cancelled?: boolean;
  /** Nobody answered and nobody can: the session died / the ask was superseded.
   *  `allowed:false` rides along for old consumers, but it is NOT a user deny. */
  expired?: boolean;
}

/**
 * Claude Code took one of the user's lines: the model has it from this point of
 * the stream on (`command_lifecycle` `started`, keyed by the uuid Walnut sent the
 * line under). The live stream keeps it as a marker block where it happened, and
 * every chat surface places that message there: a sent message sits where the
 * model got it, never above words the model wrote before seeing it.
 */
export interface SessionUserLinePayload {
  sessionId: string;
  taskId?: string;
  /** The line's uuid: the optimistic bubble's `userUuid`, the history row's
   *  `msgId` (a user line) or `sourceUuid` (a mid-turn `queue-…` row). */
  uuid: string;
  /** The queue rows the line carries (their ids are the bubbles' `queueId`): a
   *  send without a uuid of its own goes out under one derived from these. */
  rowIds?: string[];
  /** The line brought the report of a task whose work ended (core/sessions/line-taken.ts): the
   *  phone's voice mode reads the answer to it. */
  taskReport?: true;
}

export interface SessionSystemEventPayload {
  sessionId: string;
  taskId?: string;
  variant: 'compact' | 'error' | 'info';
  message: string;
  detail?: string;
  /** An error line that is Claude Code's own error reply ("Prompt is too long"), drawn as such. */
  cliError?: true;
  /** This notice is a PLACEHOLDER for work still running, not an outcome. The
   *  outcome that follows replaces it in place instead of stacking a second row
   *  (`src/core/stream/compaction-notice.ts`). Only compaction uses it today. */
  progress?: boolean;
  /** The CLI line's own uuid, when this notice announces a real JSONL event
   *  (compact_boundary). The history parser writes the same uuid as the row's
   *  msgId, so the browser can absorb the streamed notice against its persisted
   *  twin by exact id rather than guessing from content. */
  uuid?: string;
}

/**
 * The idle reaper is about to kill this session's CLI process.
 *
 * Emitted by SessionHealthMonitor.checkIdleTimeout — the authoritative idle
 * reaper — AFTER every exemption (team-active, background work, pending
 * permission, liveness) and after the `last_status_change` freshness
 * protection, so it only fires for a session the CURRENT tick would genuinely
 * reap. At most once per session per idle episode; real activity re-arms it.
 *
 * NOT `session:ended` (that fires after every turn — a UI refresh signal) and
 * NOT process death (only the daemon's reapSession knows that). See
 * docs/decision/no-session-end-gist.md.
 */
export interface SessionWillReapEvent {
  sessionId: string;
  taskId?: string;
  /** Remote host alias; absent for local sessions. */
  host?: string;
  /** ms left before the reap, clamped to ≥ 0. 0 = this tick is reaping it.
   *  Ranges 0…5 min in practice (30s tick precision on a 5-min warn window). */
  remainingMs: number;
  /** How long the session has been idle by its last-activity signal
   *  (SessionManager.lastEventAt, else the stream file's mtime). */
  idleDurationMs: number;
  /** The threshold this session is measured against (local/remote default,
   *  config override, or the extended cron-armed ceiling). */
  idleTimeoutMs: number;
  /** Why the reap is coming. Only one cause today — kept explicit so a future
   *  pre-death cause (e.g. host teardown) is additive, not ambiguous. */
  reason: 'idle_timeout';
  /** ISO timestamp of the warning itself. */
  warnedAt: string;
}

/** A CLI scheduled task (cron) fired inside a session (daemon-detected marker). */
export interface SessionCronFiredEvent {
  sessionId: string;
  taskId?: string;
  cronTaskId?: string;
  /** Session that created the cron — differs from sessionId on a foreign fire. */
  createdBySessionId?: string;
  /** True when the directory-scoped scheduler lock adopted another session's task. */
  foreign: boolean;
}

/** A single background task / dynamic-workflow subagent for the progress UI. */
export interface BackgroundTaskInfo {
  taskId: string;
  description?: string;
  subagentType?: string;
  /** CLI task kind from task_started.task_type (local_agent | local_shell |
   *  local_workflow | in_process_teammate | …) — display-only, lets the UI
   *  split agents from plain background tasks. Absent on recovered tasks. */
  taskType?: string;
  status: string; // running | completed | failed | stopped | paused
  tokens?: number;
  lastTool?: string;
  summary?: string;
  workflowName?: string;
  /** The Agent tool call that spawned this task (task_started/progress/notification
   *  `tool_use_id`) — lets the UI tie a ledger row to the chat's tool block. */
  toolUseId?: string;
  /** Tool calls this task has made (task_progress.usage.tool_uses). */
  toolUses?: number;
  /** CLI-reported wall time (task_progress.usage.duration_ms) — authoritative for a
   *  finished task; the UI ticks from startedAt while it runs. */
  durationMs?: number;
  /** Walnut's clock at the FIRST task_started for this id (a replay must not reset it). */
  startedAt?: number;
  /** Walnut's clock at the first terminal status. Never overwritten. */
  endedAt?: number;
  /** CLI detached this task from the turn (task_updated patch `is_backgrounded`). */
  isBackgrounded?: boolean;
  /** The command belongs to a subagent, not the main conversation. */
  ownedBySubagent?: boolean;
  /** Nesting level from task_started.spawn_depth (1 = spawned by the main agent). */
  spawnDepth?: number;
  /** A light subagent's prompt (taskType walnut_subagent, core/subagents): display only. */
  prompt?: string;
  /** A Walnut subagent's own (hidden) session: its conversation, which the panel shows and the user can write in (taskType walnut_subagent). */
  walnutSessionId?: string;
  /** The host a Walnut subagent runs on, when it is not the parent's. */
  host?: string;
  /** A Walnut subagent's engine (claude, codex, ...). */
  engine?: string;
  /** A Walnut subagent that was closed: its session is gone, only its last answer is kept. */
  closed?: boolean;
}

/** A phase in a dynamic workflow (from task_progress.workflow_progress[] entries of
 *  type 'workflow_phase'). Phases group the subagents into stages (e.g. "Fan out"). */
export interface WorkflowPhaseInfo {
  index: number;
  title: string;
}

/** One subagent inside a dynamic workflow (from workflow_progress[] entries of type
 *  'workflow_agent'). The CLI sends only the currently-active agents per snapshot, so
 *  the backend accumulates these by agentId (latest-wins) to reconstruct the full set. */
export interface WorkflowAgentInfo {
  agentId: string;
  index: number;
  label?: string;
  phaseIndex?: number;
  phaseTitle?: string;
  model?: string;
  status: string; // normalized: running | completed | failed | stopped | pending
  promptPreview?: string;
  resultPreview?: string;
  tokens?: number;
  toolCalls?: number;
  durationMs?: number;
  startedAt?: number;
  /** CLI clock when the agent was handed its work. With startedAt/durationMs it tells
   *  a stage that waited for the one before it from one that started as each finished. */
  queuedAt?: number;
  /** Why a failed agent failed (the CLI's `error` field). */
  error?: string;
}

/** Snapshot of a session's in-flight background tasks (dynamic workflows / subagents).
 *  Emitted whenever a task_started/progress/updated/notification event mutates the set,
 *  so the UI can render a live workflow-progress panel. For dynamic workflows, `phases`
 *  + `agents` carry the per-subagent breakdown and `scriptSource` the generated script. */
export interface SessionBackgroundTasksPayload {
  sessionId: string;
  taskId?: string;
  workflowName?: string;
  inFlight: number;
  foregroundActive?: boolean;
  tasks: BackgroundTaskInfo[];
  /** Workflow phases (dynamic workflows only). */
  phases?: WorkflowPhaseInfo[];
  /** Per-subagent breakdown, accumulated across snapshots (dynamic workflows only). */
  agents?: WorkflowAgentInfo[];
  /** The workflow script Claude generated (from task_started.prompt) — lets the UI
   *  show WHAT workflow was created. */
  scriptSource?: string;
  /** Human description of the workflow (from task_started.description). */
  workflowDescription?: string;
}

/** Native Claude Code side_question ("/btw") result, broadcast when the CLI's
 *  control_response arrives. Mirrors the persisted SideQuestion entry. */
export interface SessionSideQuestionDoneEvent {
  sessionId: string;
  id: string;
  question: string;
  answer: string;
  createdAt: string;
}

/** A side thread's auto-generated title landed (see sessions/side-thread-title.ts).
 *  The drawer only re-lists on open, so the chip needs to be told. */
export interface SessionSideThreadRenamedEvent {
  sessionId: string;
  threadId: string;
  title: string;
}

/** A session's controls (model, effort, mode choices) changed: the UI reads them again. */
export interface SessionControlsChangedEvent {
  sessionId: string;
  taskId?: string;
}

/** A daemon snapshot moved a session from `running` to `idle` while no live
 *  runner reported that turn's `session:result` (the server was restarting or
 *  detached when the CLI finished). Turn-end hooks derive from `session:result`,
 *  so without this the self-report, auto-title and cwd check for that turn
 *  never run: the recap tip and task note stay one turn behind until the next
 *  turn. Carries no result text: the snapshot has none, and the hooks that
 *  need one ask the session itself. */
export interface SessionTurnSettledEvent {
  sessionId: string;
  taskId?: string;
  /** Who announced the settle: a snapshot's source (daemon-push, pull-30s, ...), or another announcer (sessions/turn-end-announcers.ts). */
  source: string;
  /** Stream watermark the settle was observed at. */
  v?: number;
  /** The turn's own result text, when the announcer has it (a follow-up turn's result). */
  result?: string;
  /** A follow-up end while its runner still holds work open: its card lines are read, the turn's own end comes later. */
  withheld?: true;
  /** The runner's turn that ended (ClaudeCodeSession turnGen), when a live runner names it: one turn's words are read once (session-hooks/derive/session.ts heardBefore). */
  turnGen?: number;
}

/**
 * A host that runs and judges a session stopped continuing its turn (sessions/held-error.ts): the
 * error card its retrier held (`card`), and the phase edge the give-up moves (`phase`, the
 * applySessionPhase it made, which the host's task copy cannot take). The leader raises both.
 */
export interface SessionRetryOverEvent {
  sessionId: string;
  taskId?: string;
  card?: { words: string };
  phase?: { trigger: 'session:error' | 'session:result'; why: string };
  /**
   * The host's restart recovery did not resume the session: the leader hands its task back the way
   * its own recovery does (phase.ts handBackTaskOnSessionEnd, with its guards), never a bare edge.
   */
  handBack?: { source: string };
}

/**
 * The turn-end reply-language check sent the turn's final reply back to be written again in the
 * user's language (core/sessions/reply-sent-back.ts): every live chat stops showing that reply's
 * text now. `msgIds`: the reply's messages (the stream blocks' msgId), empty when they had none.
 */
export interface SessionReplySentBackEvent {
  sessionId: string;
  msgIds: string[];
}

/**
 * A Stop hook sent the turn on past the
 * reply it had ended on: its note came down the session's stream right after that reply. The reply stays in every chat; the server logs
 * the hold. `msgId`: the held reply's message.
 */
export interface SessionReplyHeldEvent {
  sessionId: string;
  msgId: string;
  /** The readback check's only: what the hold was for, as its note says it (lib/hidden-from-chat.ts readbackHoldKind): the log's label. */
  heldFor?: string;
  /** The whole reply is written again (a hook from before 2026-12-23, a Codex retry of a response cut off): the chat keeps both, the turn's cards take the rewrite alone. */
  wholeAgain?: true;
}

/** The turn-complete self-report wrote a new recap tip (overview and/or recap)
 *  onto the session record. Fires minutes after the turn, so an open panel
 *  needs it: nothing else refetches the record then. Only the fields that
 *  changed are present. */
export interface SessionRecapUpdatedEvent {
  sessionId: string;
  taskId?: string;
  recap?: string;
  recapAt?: string;
  overview?: string;
  overviewAt?: string;
}

export interface SessionSideQuestionErrorEvent {
  sessionId: string;
  question: string;
  error: string;
}

export interface SessionUsageUpdateEvent {
  sessionId: string;
  model?: string;
  /** Context window usage percentage (0–100+, may exceed 100 near compaction).
   *  ABSENT when no trustworthy denominator is known yet (custom proxy model
   *  before the CLI's own window reads land) — the UI then shows tokens only,
   *  never a guessed percentage. */
  contextPercent?: number;
  /** Total input tokens for the latest API call (incl. cache). */
  inputTokens?: number;
  /** The denominator behind `contextPercent`: the MODEL'S ABSOLUTE max window.
   *  Carried so the UI can show "99K / 1M" instead of a bare percentage whose
   *  basis is invisible. */
  contextWindow?: number;
  /** Where `contextWindow` came from (`ContextWindowSource` in src/providers/context-window.ts). */
  contextWindowSource?: string;
  /** `contextWindow` is an estimate (the model's name, a stored hint, a floor), not a number the CLI
   *  or the engine reported: the UI shows it as one. */
  contextWindowEstimate?: boolean;
  /** Where this session will auto-compact, when that is BELOW `contextWindow`
   *  (a session-level or env-level CLAUDE_CODE_AUTO_COMPACT_WINDOW). Reported
   *  alongside the percentage, never folded into it: the badge measures the
   *  model, and a compaction setting is not a property of the model. Absent when
   *  the session compacts only at the model's own limit. */
  autoCompactAt?: number;
  /** Where the session stops when Claude Code's auto-compact is off for it (the CLI refuses every
   *  request at this many tokens, sessions/context-full.ts). When present, `contextPercent` is
   *  measured against it, so 100% is the stop. */
  stopsAt?: number;
  /** The tokens come from a model reply streamed now, not a measurement (a seed, a settings read,
   *  the post-compaction pull) or a replayed history line: the session is working again. */
  liveReply?: true;
  /** The prompt cache facts of the last main-loop request (sessions/prompt-cache.ts). */
  promptCache?: import('./sessions/prompt-cache.js').PromptCacheFacts;
}

/** Live speed readout of the running turn (ttft, generation windows, CLI token
 *  counts), emitted at every message boundary and throttled between them; the
 *  `final: true` copy lands right before session:result. Broadcast to the
 *  browser only; never buffered into the replayable transcript. */
export interface SessionTurnSpeedEvent {
  sessionId: string;
  taskId?: string;
  speed: SessionTurnSpeed;
}

/** A running session's live action changed (core/live-activity.ts): throttled per session
 *  (sessions/live-activity-registry.ts), `activity: null` when no turn runs any more. */
export interface SessionLiveActivityEvent {
  sessionId: string;
  taskId: string | null;
  activity: import('./live-activity.js').LiveActivity | null;
  /** The task's own line (its newest running session's), so one session's end never clears another's. */
  taskActivity?: import('./live-activity.js').LiveActivity | null;
}

/** Applied-settings read-back push: emitted whenever refreshAppliedSettings()
 *  learns the CLI's TRUE runtime model/effort (session start, turn end, after an
 *  effort/model switch, picker pull). Exists because `effectiveEffort` is NOT part
 *  of SessionStatusSnapshot and no other event carries it — without this push the
 *  composer's effort badge kept rendering the DEFAULT_SESSION_EFFORT guess ('High')
 *  until something else refetched the record, while the picker (which live-pulls
 *  get_settings on open) showed the real value. That mismatch is the bug this
 *  event fixes: two surfaces, one truth.
 *
 *  `effectiveEffort: null` is MEANINGFUL — the CLI answered "no effort set", i.e.
 *  the API default applies. Absent/undefined is only used for an untrusted read,
 *  which never emits at all. */
export interface SessionSettingsAppliedEvent {
  sessionId: string;
  taskId?: string;
  /** TRUE runtime effort the CLI reports (null = none set ⇒ API default). */
  effectiveEffort: import('./types.js').SessionEffort | null;
  /** REQUESTED effort at read-back time (null = never requested ⇒ CLI default). */
  requestedEffort: import('./types.js').SessionEffort | null;
  /** TRUE runtime model (full provider ID) — undefined when the read carried none. */
  model?: string;
}

/** Eager model-catalog push: emitted after the CLI answers list_models (on init
 *  and on invalidation refetches) so pickers render CLI truth without a
 *  per-open round-trip. Rows are post-allowlist/post-overrides — `value` is
 *  the verbatim switch string. */
export interface SessionModelCatalogEvent {
  sessionId: string;
  taskId?: string;
  /** Host the catalog belongs to (undefined = local) — clients may cache per host. */
  host?: string;
  models: import('./types.js').SessionModelCatalogEntry[];
  fetchedAt: string;
  /** When the CLI process that answered started (absent: not known). A leader ranks a host's menu by it
   *  (host-model-catalog.ts). */
  sourceSpawnTs?: number;
}

// ── Subagent events ──

export interface SubagentStartEvent {
  agentId: string;
  task: string;
  taskId?: string;
  model?: string;
  region?: string;
  deniedTools?: string[];
  context?: string;
  context_override?: Record<string, unknown>;
}

export interface SubagentSendEvent {
  runId: string;
  message: string;
}

export interface SubagentStartedEvent {
  runId: string;
  agentId: string;
  agentName: string;
  task?: string;
  taskId?: string;
}

export interface SubagentResultEvent {
  runId: string;
  agentId: string;
  agentName: string;
  task?: string;
  taskId?: string;
  result: string;
  usage?: { input_tokens: number; output_tokens: number };
  /** Notification text for the user (turn-complete triage; historically the notify_main_agent tool) */
  notification?: string;
  /** Set by main-ai handler for sanitized forwarding to web-ui */
  isTriageResult?: boolean;
}

export interface SubagentErrorEvent {
  runId?: string;
  agentId?: string;
  task?: string;
  taskId?: string;
  error: string;
}

// ── Team events (Claude Code Teams — parallel agents) ──

export interface TeamMemberInfo {
  name: string;
  agentType: string;
  model: string;
  isLead: boolean;
  backendType?: string;
}

export interface SessionTeamInfoEvent {
  sessionId: string;
  teamName: string;
  members: TeamMemberInfo[];
}

export interface SessionTeamAgentDeltaEvent {
  sessionId: string;
  agentName: string;
  events: Array<{
    type: 'text' | 'tool_use' | 'tool_result' | 'system';
    text?: string;
    toolName?: string;
    toolUseId?: string;
    input?: Record<string, unknown>;
    result?: string;
    subtype?: string;
    model?: string;
  }>;
}

// ── Inline subagent streaming events ──

export interface AgentSubagentStreamEvent {
  toolUseId: string;
  block: {
    type: 'text' | 'tool_call' | 'system';
    [key: string]: unknown;
  };
}

/** Live progress of one ✦ AI task-search run, keyed by the client-chosen
 *  progress id (GET /api/search/agent?sid=…). Best-effort: a second browser
 *  sharing an in-flight run sees no lines, only the final payload. */
export interface SearchAgentProgressEvent {
  id: string;
  kind: 'seed' | 'search' | 'search_done' | 'answering';
  q?: string;
  count?: number;
}

// ── Agent events (chat streaming, sent via WebSocket RPC) ──

export interface AgentTextDeltaEvent { delta: string; source?: string }
export interface AgentToolActivityEvent { toolName: string; status: 'calling' | 'done' }
export interface AgentToolCallEvent { toolName: string; input: Record<string, unknown> }
export interface AgentToolResultEvent { toolName: string; result: string }
export interface AgentThinkingEvent { text: string }
export interface ChatStats {
  apiMessageCount: number;
  estimatedTokens: number;
  systemTokens: number;
  toolsTokens: number;
  estimatedTotalTokens: number;
  compacted: boolean;
  contextWindow: number;
}
export interface AgentResponseEvent { text: string; aborted?: boolean; source?: string; stats?: ChatStats }
export interface AgentErrorEvent { error: string }

// ── Chat events ──

/** `sendId`: the id the sender gave its message. */
export interface ChatAcceptedEvent { sendId: string; agentId: string; conversationId: string }

export interface ChatHistoryUpdatedEvent {
  entry: {
    role: string;
    content: string;
    source?: string;
    notification?: boolean;
    taskId?: string;
    sessionId?: string;
    timestamp?: string;
  };
  agentId?: string;
  conversationId?: string;
}

export interface ChatCompactingEvent { agentId?: string; conversationId?: string }
export interface ChatCompactedEvent { divider?: string; agentId?: string; conversationId?: string }

// ── Conversation events (multi-conversation per agent) ──

export interface ConversationCreatedEvent { agentId: string; conversation: ConversationMeta }
export interface ConversationDeletedEvent { agentId: string; conversationId: string; activeConversationId: string | null }
export interface ConversationUpdatedEvent { agentId: string; conversation?: ConversationMeta; activeConversationId?: string }

// ── Config events ──

export interface ConfigChangedEvent { key?: string; config?: Record<string, unknown> }

/**
 * The user just granted a macOS permission through Settings → Permissions.
 *
 * Raised by src/web/routes/permissions.ts after a successful grant so whoever owns that
 * capability can act on it without core holding a reference into them. `id` is the
 * permission id the route uses ('calendar', …); today's only consumer is the calendar
 * plugin, which re-reads the calendars the grant just made visible.
 */
export interface PermissionGrantedEvent { id: string }

// ── System health events ──

// ── Mobile client incidents ──

/**
 * A `freeze` / `crash` line arrived in an uploaded iOS client log. Raised by
 * core/notifications/client-incidents.ts once per device+class per 10-min
 * window (see that module for why this is a notification and not a task).
 */
export interface ClientIncidentEvent {
  /** Sanitized device label, as it appears in the ios-client log filename. */
  device: string;
  kind: 'crash' | 'freeze' | 'stall';
  /** The client's own message line ("main thread unresponsive", …). */
  message: string;
  dedupKey: string;
  /** Matching lines in the batch that raised this. */
  count: number;
  timestamp: number;
}

// ── Human Inbox (letters from agents to the human) ──

/**
 * A letter was sent, or the origin agent replied in its thread. Carries the
 * ENVELOPE only — the body is a document on disk behind
 * GET /api/v1/human-inbox/:id, so a push can never leak letter content.
 * Consumers: the notification bridge (envelope record), push, the WS feed.
 */
export interface HumanInboxLetterEvent {
  letterId: string;
  subject: string;
  type: 'completion' | 'action_required' | 'review' | 'info';
  /** <= 300 chars of plain text (the letter's, or the reply's for kind 'reply'). */
  textPreview: string;
  senderSessionId: string;
  senderTitle?: string;
  /** The sender's task, when it has one: a focus scope that holds it lets the push through. */
  senderTaskId?: string;
  /** Who the letter is from (human-inbox/letter-origin.ts): leads the notification and the push. */
  originKind?: string;
  originName?: string;
  /** Absent when the sender named a session whose record could not be read. */
  host?: string;
  kind: 'new' | 'reply';
  /** No phone push: the user's away thread already buzzed and is still unread (human-inbox/away-thread.ts). */
  quiet?: boolean;
}

/**
 * An `action_required` letter was answered. The RETURN PATH of every approval flow.
 *
 * A letter whose sender is a plugin has no origin session to deliver the choice to, so the
 * bus is how that plugin learns the answer at all: `walnut.letters.onAnswered` is this event,
 * filtered to the plugin that sent the letter. Both human answer paths converge on
 * `answerLetterAndDeliver`, so one emit covers the console, the phone and the replica relay.
 *
 * `source` says which edge recorded it, including `'plugin'` for a sender that withdrew its
 * own question. Carries no body and no free-text beyond the human's note, which is already
 * bounded by the store.
 */
/** A letter's reader flag moved (setLetterState): read, pinned or archived. */
export interface HumanInboxStateEvent {
  letterId: string;
  field: 'read' | 'pinned' | 'archived';
  value: boolean;
  /** The task of the session that sent the letter, when one did: its status is derived at once. */
  taskId?: string;
}

export interface HumanInboxAnsweredEvent {
  letterId: string;
  actionId: string;
  /** The button's label, or `'Withdrawn'` for a sender-side withdrawal. */
  label: string;
  freeText?: string;
  answeredAt: number;
  source: 'web' | 'phone' | 'relay' | 'plugin';
  /** The plugin that sent the letter, when one did. Absent for a session's letter. */
  pluginId?: string;
  /** The task of the session that sent the letter, when one did: its status is derived at once. */
  taskId?: string;
}

// ── Plugin lifecycle ──

/**
 * A plugin moved to a new lifecycle state. Raised by the plugin loader's `onStateChange`
 * hook for EVERY transition, including the ones nobody asked for (a failed activation, a
 * dependency cascade, a teardown).
 *
 * Who needs it: a capability plugin that hands out registrations to other plugins. The
 * service handle carries no caller identity in an async continuation, so a base that keyed
 * its rows by owner (`walnut.services.caller()`) needs a signal for "that owner just left a
 * live state" to drop them. `state` is the loader's `PluginLifecycleState` as a plain
 * string, deliberately not a union here: a new state must not have to be added in two files
 * before a subscriber can be told about it.
 */
export interface PluginLifecycleChangedEvent {
  pluginId: string;
  state: string;
}

/** Every live plugin status item, whole list (src/core/plugins/plugin-status-items.ts). */
export type PluginStatusItemsEvent = import('./plugins/plugin-status-items.js').StatusItemsSnapshot;

export interface SystemHealthEvent {
  embedding: {
    total: number;
    indexed: number;
    unindexed: number;
    ollamaAvailable: boolean;
    lastReconcileAt?: string;
    lastError?: string;
  };
}

/**
 * One remote host's connect state changed (a step, a success, a failure). The
 * payload IS the HostStatus record `GET /api/hosts/status` returns, so the
 * browser applies a push and a hydrate through the same code. Deliberately
 * carries no sessionId/taskId: it is about a host, so it must reach every
 * client (including lightweight ones that filtered to one session).
 */
export type HostStatusEvent = import('./hosts/host-status.js').HostStatus;

// ── Cloud-companion setup events ──

/**
 * Coarse "the setup job moved" ping for the console. Deliberately carries no
 * detail beyond status/step: the pairing code must never reach a bus event, and
 * the full (redacted) state is one GET /api/cloud-setup/job away. Fine-grained
 * progress rides the replayable 'cloud-setup' SSE channel instead.
 */
export interface CloudSetupUpdateEvent {
  jobId: string;
  status: import('./cloud-setup/job-types.js').CloudSetupJobStatus;
  currentStep: import('./cloud-setup/job-types.js').CloudSetupStepId;
}

// ── Cron events (emitted via broadcastEvent) ──

export interface CronJobEvent {
  action: string;
  jobId?: string;
  summary?: string;
  [key: string]: unknown;
}

// ── Git sync events ──

/**
 * Emitted when the git-sync LWW merge auto-resolves a same-hunk conflict
 * between the local box and the remote (both sides edit the same lines).
 * The losing version is NEVER lost: the merge commit keeps both parents,
 * so `git log --all -- <file>` / `git show <losingCommit>:<file>` recovers it.
 */
export interface SyncConflictResolvedEvent {
  /** Conflicted file paths (repo-relative) that were auto-resolved. */
  files: string[];
  /** Which side won, by newest commit time per file (LWW). When files split
   *  between winners this reports the majority side; per-file detail is in
   *  the merge commit message. */
  winner: 'local' | 'remote';
  /** Commit hash of the losing side's head — the losing content lives here. */
  losingCommit: string;
}

// ── Notes events ──

export interface NotesUpdatedEvent {
  /** Source URI, e.g. 'notes/global' or 'notes/recipes' */
  source: string;
  /** SHA256-based content hash after the write */
  contentHash: string;
}

/**
 * A drawing's scene changed on disk (src/core/drawings/store.ts). An open editor that is clean
 * takes the new revision at once instead of waiting for its poll.
 */
export interface DrawingUpdatedEvent {
  /** Vault-relative `.excalidraw` path. */
  path: string;
  /** The scene's revision after the write. */
  revision: string;
  /** Set when a rename moved the drawing: its path before (an editor on it adopts `path`). */
  from?: string;
}

/** The shared drawing library changed (src/core/drawings/library.ts): every open editor reloads it. */
export interface DrawingLibraryUpdatedEvent {
  /** The library's revision after the write. */
  revision: string;
}

/**
 * A file/folder appeared, moved, or was removed OUTSIDE the normal
 * PUT-content save path — e.g. a pasted image's `_attachment/` folder created
 * on first upload. The tree only refreshes on explicit user actions (create/
 * delete/move) or this event; a plain note body edit does NOT fire it (that
 * would refetch the whole tree on every keystroke's debounced save).
 */
export interface NotesTreeChangedEvent {
  /** Vault-relative path of the new/changed file (informational; FE just refetches). */
  path: string;
}

/**
 * The notes index holds every note and link again. What a page read from it before this may be of an
 * index with none of the notes, or some: an open page asks again (the list its links are resolved by).
 */
export type NotesIndexReadyEvent = Record<string, never>;

/**
 * A memory document's bytes on disk changed. Emitted by every writer of a file
 * under MEMORY_DIR — the /memory editor's own PUT, and `PUT /api/file-content`
 * when the path it saved happens to be a memory file — so the /memory page never
 * has to wait for its metadata poll to notice, and never saves stale bytes over
 * a change it never showed.
 */
export interface MemoryUpdatedEvent {
  /** MEMORY_DIR-relative path with forward slashes, e.g. 'MEMORY.md', 'daily/2026-09-03.md'. */
  path: string;
  /** SHA256-based content hash after the write. */
  contentHash: string;
}

// ── Audio capture events ──

export interface AudioStartedEvent {
  recordingId: string;
  source: 'system' | 'mic' | 'both';
  apps?: string[];
  startedAt: string;
}

export interface AudioStoppedEvent {
  recordingId: string;
  duration: number;
  chunks: number;
}

export interface AudioChunkSavedEvent {
  recordingId: string;
  chunkIndex: number;
  filePath: string;
  duration: number;
  size: number;
}

export interface AudioErrorEvent {
  recordingId?: string;
  error: string;
}

export interface AudioTranscriptionCompleteEvent {
  recordingId: string;
  chunkIndex: number;
  filePath: string;
  text: string;
  durationMs: number;
}

// ── Notification feed removal ──

/**
 * A feed record was removed server-side by its producer (a plugin retiring its own
 * reminder via `walnut.notifications.dismiss`). The web drops the feed entry and
 * any live toast for `dedupKey`, the cross-layer identity (a live WS entry carries
 * a frontend-local id, so `id` is informational).
 */
export interface NotificationRemovedEvent { id: string; dedupKey: string }

// ── Quiet mode (Walnut-level do not disturb) ──

/** One reason Walnut is quiet. Several sources may hold quiet at once. */
export interface QuietHold {
  /** `user` (the console toggle) or `plugin:<pluginId>`. */
  source: string;
  /** Epoch ms when the hold ends on its own; absent = until cleared. */
  until?: number;
  reason?: string;
  /** Epoch ms the hold began. */
  since: number;
  /**
   * Epoch ms when the outside state this hold follows began (a macOS Focus Rhythm mirrors). Such a
   * hold with no `until` holds the phone's pushes at most 12 hours from then (push/open-hold.ts).
   */
  outsideSince?: number;
  /** Present only when false: this hold silences permission asks too. */
  allowPermissions?: boolean;
  /**
   * Tasks this hold lets through (a focus block on one task, a focus space): an interruption
   * about a task inside it is not silenced by this hold (src/core/focus-spaces/scope.ts).
   */
  scope?: { projects?: string[]; tasks?: string[] };
}

/**
 * The computed quiet state, also the `quiet:changed` payload. `active` = any live
 * hold. `allowPermissions` = every live hold still lets permission prompts toast
 * (true when there are no holds).
 */
export interface QuietState {
  active: boolean;
  allowPermissions: boolean;
  holds: QuietHold[];
}

/** `stt:media-hold`: voice input on this machine holds the music off (active) or let it go. */
export interface SttMediaHoldEvent {
  active: boolean;
}

/**
 * `stt:dictation-mics`: the microphones open for dictation on this machine changed (a voice
 * conversation's own left out); `open` is how many there are now. Which ones is read by a window
 * of this machine (GET /api/stt/media-hold).
 */
export interface SttDictationMicsEvent {
  open: number;
}

// ── Presence (time tracking → in-process subscribers) ──

/**
 * Human attention records just banked (phone samples via bankHeartbeatSamples,
 * and the console browser's heartbeat POST). For in-process subscribers only:
 * a plugin measuring how long the human has been continuously at the keyboard.
 * Never sent to browsers. `ts` is the ISO START of each record's window.
 */
export interface TimeBankedEvent {
  records: Array<{
    ts: string;
    durationMs: number;
    kind: string;
    source?: string;
    taskId?: string;
    sessionId?: string;
  }>;
}

/**
 * Mac-wide attention from the outside-activity collector (frontmost app, not
 * idle, not locked), aggregated to at most one event per 30s. Same purpose and
 * audience as TimeBankedEvent. `ts` is the ISO START of the first window in the
 * batch, `durationMs` the batch sum, `bundleId`/`idleSecs` the latest sample's.
 */
export interface TimeOutsideEvent {
  ts: string;
  durationMs: number;
  bundleId?: string;
  idleSecs?: number;
}

/**
 * A health sync committed new or changed data. `types` are catalog or generic
 * (`q.` / `c.` / `x.`) names (src/core/health/catalog.ts), `dates` the local days
 * touched. No values ever.
 */
export interface HealthIngestedEvent {
  types: string[];
  dates: string[];
}

/**
 * Fired ONCE per wake date: `ready` when the night's last asleep sample ended at
 * least 30 min before an upload made at or after 05:00 local, `missing` at 10:30
 * local when no night arrived.
 */
export interface HealthSleepReadyEvent {
  date: string;
  status: 'ready' | 'missing';
}

/**
 * A task's Board changed (src/core/boards/board-store.ts). Carries no content:
 * a listener re-reads GET /api/v1/tasks/:id/board. `version` is the html
 * version after the change (thread and mark changes leave it as it was; 0 once
 * the board is deleted). `taskId` is top-level so lightweight WS clients filter on it.
 */
/**
 * Who holds a Passwords unlock changed (core/vault/sessions.ts onSessionsChanged: an unlock, a
 * share, a Lock, an expiry). Carries nothing of the vault: every Walnut window reads its own
 * GET /api/v1/vault/status again (web/src/api/vault-live.ts), which locks it or shares the unlock.
 */
export interface VaultChangedEvent {
  at: number;
}

/** An Org node's Threads changed (core/org/threads-store.ts): re-read them. */
export interface OrgThreadsChangedEvent {
  taskId: string;
  /**
   * `cards-read`: a turn end of the node's session wrote its card lines (org/turn-cards-read.ts), whatever they changed.
   * `marked`: only a turn's marks moved (lib/threads-change.ts THREADS_MARKED); a listener that reads no mark skips it.
   */
  kind: 'filed' | 'opened' | 'updated' | 'merged' | 'split' | 'answered' | 'swept' | 'moved' | 'below' | 'cards-read' | 'marked';
  threadId?: string;
  /** kind `below`: the task below whose thread changed, listed on this node (org/thread-reply.ts). */
  owner?: string;
  /** How many new threads this change opened (thread_create, his message filed as a new one, a status line's new subject). */
  opened?: number;
  /** reply_turn_threads: the session whose turn this change marked (org/turn-wrote.ts turnMarkedBy); its open chat reads its rows again. */
  wroteBy?: string;
}

/**
 * Which of his messages on an Org node's threads the running turn of a session does not answer
 * changed (core/org/turn-queued.ts): the node's whole list, as the threads read gives each
 * thread's `queued`, by thread then session (empty when none). For the web's live card only: no
 * thread changed, so no reader of org-threads:changed, the phone's feed or the board hears it.
 */
export interface OrgThreadsQueuedEvent {
  taskId: string;
  queued: Record<string, Record<string, string[]>>;
}

/** A topic changed (core/topics/topics-store.ts): re-read it. */
export interface TopicUpdatedEvent {
  topicId: string;
}

/** A task's agent tabs in the person's browser came or went (routes/browser-v1.ts): re-read the Browser view. */
export interface BrowserTabsChangedEvent {
  taskId: string;
}

export interface BoardChangedEvent {
  taskId: string;
  kind: 'html' | 'thread' | 'mark' | 'project' | 'check' | 'choice' | 'reminder' | 'seen' | 'deleted' | 'lanes' | 'card';
  /** Kanban card writes: the card's (sub)task id. */
  task?: string;
  /** True on a kanban-seen write (kind 'seen'), so a pane reloads only the kanban fields. */
  kanban?: boolean;
  thread?: string;
  mark?: string;
  /** A board project: one area of this board, not a Walnut project. */
  project?: string;
  check?: string;
  choice?: string;
  /** The reminder's target (a choice or thread id). */
  reminder?: string;
  /** The section the user marked seen. */
  section?: string;
  version: number;
}

// ── Master type map: EventName → Payload ──

export interface EventPayloadMap {
  'task:created': TaskCreatedEvent;
  'task:updated': TaskUpdatedEvent;
  'task:completed': TaskCompletedEvent;
  'task:phase-changed': TaskPhaseChangedEvent;
  'task:deleted': TaskDeletedEvent;
  'task:reordered': TaskReorderedEvent;
  'task:unblocked': TaskUnblockedEvent;
  'task:groups-changed': TaskGroupsChangedEvent;
  'task:tag-display-changed': TaskTagDisplayChangedEvent;

  'project:created': ProjectCreatedEvent;
  'project:renamed': ProjectRenamedEvent;
  'project:deleted': ProjectDeletedEvent;
  'project:updated': ProjectUpdatedEvent;

  'session:start': SessionStartEvent;
  'session:send': SessionSendEvent;
  'session:interrupt': SessionInterruptEvent;
  'session:started': SessionStartedEvent;
  'session:ended': SessionEndedEvent;
  'session:deleted': SessionDeletedEvent;
  'session:content-updated': SessionContentUpdatedEvent;
  'session:result': SessionResultEvent;
  'session:error': SessionErrorEvent;
  'transfer:fork-init': TransferForkInitEvent;

  'session:text-delta': SessionTextDeltaEvent;
  'session:thinking-delta': SessionThinkingDeltaEvent;
  'session:tool-use': SessionToolUseEvent;
  'session:tool-starting': SessionToolStartingEvent;
  'session:tool-result': SessionToolResultEvent;
  'session:unknown-event': SessionUnknownEventPayload;
  'host:subscription-limits': HostSubscriptionLimitsEvent;
  'session:usage-limit': SessionUsageLimitEvent;
  'session:status-changed': SessionStatusChangedEvent;
  'session:messages-delivered': SessionMessagesDeliveredEvent;
  'session:queued-cancelled': SessionQueuedCancelledEvent;
  'session:queue-left': SessionQueueLeftEvent;
  'session:answer-given-back': SessionAnswerGivenBackEvent;
  'session:batch-completed': SessionBatchCompletedEvent;
  'session:batch-failed': SessionBatchFailedEvent;
  'session:delivery-held': SessionDeliveryHeldEvent;
  'session:message-queued': SessionMessageQueuedEvent;
  'saved-messages:changed': { sessionId: string };
  'session:held-notes-changed': { sessionId: string };
  'session:system-event': SessionSystemEventPayload;
  'pictures:may-load': { sessionId: string; host: string };
  'session:user-line': SessionUserLinePayload;
  'session:background-tasks': SessionBackgroundTasksPayload;
  'session:usage-update': SessionUsageUpdateEvent;
  'session:turn-speed': SessionTurnSpeedEvent;
  'session:live-activity': SessionLiveActivityEvent;
  'session:settings-applied': SessionSettingsAppliedEvent;
  'session:model-catalog': SessionModelCatalogEvent;
  'session:side-question-done': SessionSideQuestionDoneEvent;
  'session:side-question-error': SessionSideQuestionErrorEvent;
  'session:side-thread-renamed': SessionSideThreadRenamedEvent;
  'session:controls-changed': SessionControlsChangedEvent;
  'session:permission-request': SessionPermissionRequestEvent;
  'session:permission-resolved': SessionPermissionResolvedEvent;
  'session:recap-updated': SessionRecapUpdatedEvent;
  'session:turn-settled': SessionTurnSettledEvent;
  'session:retry-over': SessionRetryOverEvent;
  'session:reply-sent-back': SessionReplySentBackEvent;
  /** The reply `msgId` (the turn's last main-lane text when the session knows it) was held by a hook on the session's host. */
  'session:reply-held': SessionReplyHeldEvent;
  'session:cron-fired': SessionCronFiredEvent;
  'session:will-reap': SessionWillReapEvent;

  'session:team-info': SessionTeamInfoEvent;
  'session:team-agent-delta': SessionTeamAgentDeltaEvent;

  'subagent:start': SubagentStartEvent;
  'subagent:send': SubagentSendEvent;
  'subagent:started': SubagentStartedEvent;
  'subagent:result': SubagentResultEvent;
  'subagent:error': SubagentErrorEvent;

  'agent:subagent-stream': AgentSubagentStreamEvent;
  'search-agent:progress': SearchAgentProgressEvent;
  'agent:text-delta': AgentTextDeltaEvent;
  'agent:tool-activity': AgentToolActivityEvent;
  'agent:tool-call': AgentToolCallEvent;
  'agent:tool-result': AgentToolResultEvent;
  'agent:thinking': AgentThinkingEvent;
  'agent:response': AgentResponseEvent;
  'agent:error': AgentErrorEvent;

  'chat:history-updated': ChatHistoryUpdatedEvent;
  'chat:accepted': ChatAcceptedEvent;
  'chat:compacting': ChatCompactingEvent;
  'chat:compacted': ChatCompactedEvent;

  'conversation:created': ConversationCreatedEvent;
  'conversation:deleted': ConversationDeletedEvent;
  'conversation:updated': ConversationUpdatedEvent;

  'notes:updated': NotesUpdatedEvent;
  'notes:tree-changed': NotesTreeChangedEvent;
  'notes:index-ready': NotesIndexReadyEvent;
  'drawings:updated': DrawingUpdatedEvent;
  'drawings:library-updated': DrawingLibraryUpdatedEvent;

  'memory:updated': MemoryUpdatedEvent;

  'sync:conflict-resolved': SyncConflictResolvedEvent;

  'config:changed': ConfigChangedEvent;

  'permission:granted': PermissionGrantedEvent;

  'system:health': SystemHealthEvent;
  'host:status': HostStatusEvent;
  'host:answers-reads': { host: string };

  'client:incident': ClientIncidentEvent;

  'human-inbox:letter': HumanInboxLetterEvent;
  'human-inbox:answered': HumanInboxAnsweredEvent;
  'human-inbox:state': HumanInboxStateEvent;

  'board:changed': BoardChangedEvent;
  'browser:tabs': BrowserTabsChangedEvent;
  'org-threads:changed': OrgThreadsChangedEvent;
  'org-threads:queued': OrgThreadsQueuedEvent;
  'topic:updated': TopicUpdatedEvent;
  'vault:changed': VaultChangedEvent;

  'plugin:lifecycle-changed': PluginLifecycleChangedEvent;
  'plugin:status-items': PluginStatusItemsEvent;

  'audio:started': AudioStartedEvent;
  'audio:stopped': AudioStoppedEvent;
  'audio:chunk-saved': AudioChunkSavedEvent;
  'audio:error': AudioErrorEvent;
  'audio:transcription-complete': AudioTranscriptionCompleteEvent;

  'cloud-setup:update': CloudSetupUpdateEvent;

  'cron:job-added': CronJobEvent;
  'cron:job-updated': CronJobEvent;
  'cron:job-removed': CronJobEvent;
  'cron:job-started': CronJobEvent;
  'cron:job-finished': CronJobEvent;
  'cron:notification': CronJobEvent;

  'notification:removed': NotificationRemovedEvent;
  'quiet:changed': QuietState;
  'focus-space:changed': { active: import('./focus-spaces/active.js').ActiveFocus | null };
  'stt:media-hold': SttMediaHoldEvent;
  'stt:dictation-mics': SttDictationMicsEvent;
  'time:banked': TimeBankedEvent;
  'time:outside': TimeOutsideEvent;
  'health:ingested': HealthIngestedEvent;
  'health:sleep-ready': HealthSleepReadyEvent;
}

// ── Type-safe helper ──

/** Extract typed payload from a BusEvent. Use instead of `event.data as { ... }`. */
export function eventData<E extends keyof EventPayloadMap>(event: { data: unknown }): EventPayloadMap[E] {
  return event.data as EventPayloadMap[E];
}
