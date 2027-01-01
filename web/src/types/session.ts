export type ProcessStatus = 'running' | 'idle' | 'stopped' | 'error';
/** Canonical 7-state task phase — re-exported from core so the union can never
 *  drift from the server's (this file used to keep a hand-copied duplicate). */
export type { TaskPhase } from '@open-walnut/core';
/** Mirrors SessionMode in src/core/types.ts — all six Claude permission modes. */
export type SessionMode = 'bypass' | 'accept' | 'default' | 'plan' | 'auto' | 'dontAsk';
export type SessionProvider = 'cli' | 'sdk' | 'embedded';
/** Every registered coding-agent engine — re-exported from core for the same
 *  reason as TaskPhase above: the hand-copied union here drifted from the
 *  server's the moment a third engine landed. SESSION_ENGINE_IDS is the runtime
 *  membership list (validators, catalog defaults). Imported rather than
 *  `export ... from` because SessionRecord below refers to it. */
import type { SentBackKind } from '../../../src/lib/hidden-from-chat';
import type { SessionEngine, SessionSpeedTotal, SessionTurnSpeed, SessionUsageLimit, SessionUsageLimitContinued } from '@open-walnut/core';
export type { SessionEngine, SessionTurnSpeed };
export { SESSION_ENGINE_IDS, DEFAULT_PICKER_ENGINES } from '@open-walnut/core';

/** A pinned passage inside a message (W3C TextQuoteSelector over the message's
 *  rendered plain text). Mirrors SessionPinnedQuote in src/core/types.ts. */
export interface SessionPinnedQuote {
  exact: string;
  prefix?: string;
  suffix?: string;
}

/**
 * One conversation thread anchor: "this user message is a question about THAT
 * reply (or that passage of it)". Mirrors SessionThreadAnchor in
 * src/core/types.ts.
 *
 * The transcript stays ONE linear session — an anchor is pure navigation data
 * Walnut owns, keyed by the harness's own uuids: `msgId` is the uuid the client
 * pre-assigns for the send (the CLI persists the user line under exactly that
 * uuid), so an anchor can be recorded before the line exists, with zero text
 * matching.
 */
export interface SessionThreadAnchor {
  /** The USER message's transcript uuid (pre-assigned at send time). */
  msgId: string;
  /** msgId of the reply this question hangs off; or `file:<absolute path>` for a
   *  question about a passage of a file open in the Files tab (no reply row). */
  parent: string;
  /** The passage inside that reply. Absent = the whole reply. */
  quote?: SessionPinnedQuote;
  /** File anchors: the 1-based line the passage starts on, when the view knew it. */
  line?: number;
  /** How the anchor was made: a text selection, a carried-over follow-up, or a
   *  thread picked by hand from the outline. */
  source: 'selection' | 'sticky' | 'manual';
  /** ISO timestamp. */
  at: string;
}

/** Persisted question status. Mirrors SessionThreadStatus in src/core/types.ts
 *  (`suggested` is retired: a stored one reads as `open`, utils/thread-meta.ts statusOf). */
export type SessionThreadStatus = 'open' | 'suggested' | 'resolved' | 'older';

/** Per-question metadata keyed by the head user row msgId. Mirrors
 *  SessionThreadMeta in src/core/types.ts (see there for field limits). */
export interface SessionThreadMeta {
  headId: string;
  status: SessionThreadStatus;
  title?: string;
  titleSource?: 'ai' | 'user';
  titleState?: 'pending' | 'done' | 'failed' | 'unavailable';
  question?: string;
  takeaway?: string;
  takeawaySource?: 'fallback' | 'user' | 'ai';
  hidden?: boolean;
  refinedAt?: string;
  /** The question's number (1..), fixed when it is asked; the reply tag `[Q<seq>]` names it. */
  seq?: number;
  /** The question's thread id (6, 6.1, 6.1.2), fixed when it is asked: what its
   *  `question` hint and its `<walnut-ask-answer>` tag name (utils/ask-answer.ts).
   *  A question from before ids reads as its `seq`. */
  thread?: string;
  updatedAt: string;
}

type NullableFields<T> = { [K in keyof T]?: T[K] | null };

/** One upsert entry: listed fields overwrite, `null` clears, unlisted stay. */
export type SessionThreadMetaPatch = { headId: string } & NullableFields<Omit<SessionThreadMeta, 'headId'>>;

/** A quote or comment on a passage. Mirrors SessionPassageComment in src/core/types.ts. */
export interface SessionPassageComment {
  id: string;
  msgId: string;
  role: 'user' | 'assistant' | 'system';
  /** The anchor (plain text, no block breaks). */
  quote: SessionPinnedQuote;
  /** The passage as selected, line breaks kept: what the model reads. */
  text: string;
  /** '' for a plain Quote. */
  comment: string;
  createdAt: string;
  updatedAt?: string;
  /** Set once the message carrying it was accepted; it then stays as a mark. */
  sentAt?: string;
  /** Taken out; kept a day as a tombstone so a stale copy cannot bring it back. */
  removedAt?: string;
  /** About a passage of a document: the comment lives in its sidecar file. */
  doc?: SessionPassageCommentDoc;
  /** Made on a question in Tree Mode: that question's head id (absent = the main
   *  conversation). It waits for, and is sent with, that question's next message. */
  thread?: string;
}

/** Mirrors SessionPassageCommentDoc in src/core/types.ts. */
export interface SessionPassageCommentDoc {
  path: string;
  host?: string;
  commentId: string;
  reply?: boolean;
}

/** One pin. Mirrors SessionPinnedMessage in src/core/types.ts. */
export interface SessionPinnedMessage {
  /** Stable message id (SessionHistoryMessage.msgId) — identity, not position. */
  msgId: string;
  label: string;
  role: 'user' | 'assistant' | 'system';
  timestamp?: string;
  pinnedAt: string;
  /** Stable pin identity (uuid). Absent on legacy whole-message pins. */
  id?: string;
  /** Present = a quote pin; absent = the whole message is pinned. */
  quote?: SessionPinnedQuote;
}

export interface SessionRecord {
  /** A mode was named at the start or picked since (session-lifecycle.ts); absent = the engine's own default. */
  modeChosen?: boolean;
  autoPermissionDenial?: { tools: string[]; at: string; unchecked?: { tools: string[]; reason: string; version?: string } } | null;
  claudeSessionId: string;
  taskId: string;
  project: string;
  process_status: ProcessStatus;
  mode: SessionMode;
  activity?: string;
  last_status_change?: string;
  startedAt: string;
  lastActiveAt: string;
  messageCount: number;
  cwd?: string;
  host?: string;
  /** Set on a session bound to a UI lane: `chat:<agentId>:<conversationId>` for a
   *  chat's session (the server's session record field, passed through). */
  lane?: string;
  /** Full hostname resolved from config.hosts (for display tooltips). */
  hostname?: string;
  title?: string;
  description?: string;
  slug?: string;
  planFile?: string;
  planCompleted?: boolean;
  fromPlanSessionId?: string;
  provider?: SessionProvider;
  /** Coding-agent CLI backing this session. Undefined = 'claude'. */
  engine?: SessionEngine;
  /** Current ACP base model, for sessions on an ACP engine. */
  acpModel?: string;
  /** Provider-advertised display name for `acpModel`. Absent when the record
   *  predates the field or the adapter advertised no real name — then the id is
   *  prettified client-side (shortAcpModelName). */
  acpModelName?: string;
  human_note?: string;
  /** Reply-style preference: 'markdown' (default) or 'rich' HTML. Mirrors
   *  SessionOutputMode in src/core/types.ts. */
  output_mode?: import('@open-walnut/core').SessionOutputMode;
  /** Last mode the server actually told the CLI about (edge state). Read-only
   *  for the client — never PATCHed. */
  output_mode_injected?: import('@open-walnut/core').SessionOutputMode;
  /** Messages the human pinned — the timeline's table of contents. */
  pinnedMessages?: SessionPinnedMessage[];
  /** Question→reply anchors — the navigation tree over this linear transcript. */
  threadAnchors?: SessionThreadAnchor[];
  /** Quotes and comments on passages: pending ones go with the next message. */
  passageComments?: SessionPassageComment[];
  /** Per-question metadata keyed by head msgId (merged by headId on write). */
  threadMeta?: SessionThreadMeta[];
  /** The session this one was forked from. */
  forkedFromSessionId?: string;
  /** Set on a session born from a rewind: the parent message uuid its spawn
   *  resumed at. Labels the boundary divider as a rewind, not a plain fork. */
  rewoundAtMessageUuid?: string;
  /** Claude model used by this session (e.g. "claude-opus-4-6"). */
  model?: string;
  /** The `--model` value the CLI runs on (e.g. "opus[1m]"); absent = its own default. The
   *  model picker's "where it comes from" compares it with the task's start (launch-source.ts). */
  cliModel?: string;
  /** REQUESTED reasoning-effort level (low/medium/high/xhigh/max). User intent — the
   *  CLI may override it. Undefined = API default ('high'). */
  effort?: import('@open-walnut/core').SessionEffort;
  /** TRUE runtime effort the CLI actually uses (read back via get_settings). Reflects
   *  env override + model downgrade. Undefined until first read-back. Badge prefers this. */
  effectiveEffort?: import('@open-walnut/core').SessionEffort;
  /** The model's absolute max context window, persisted by the server. Lets a
   *  freshly-loaded page compute the context badge from history tokens without
   *  guessing from the model string. */
  modelMaxWindow?: number;
  /** Where modelMaxWindow came from (`ContextWindowSource` in src/providers/context-window.ts):
   *  only the CLI's or the engine's own reading is exact, anything else an estimate. */
  modelMaxWindowSource?: string;
  /** Where this session auto-compacts, when below modelMaxWindow. */
  autoCompactAt?: number;
  /** Where this session stops when Claude Code's auto-compact is off for it (the CLI refuses
   *  every request at this many tokens); the context percentage is measured against it. */
  contextStopsAt?: number;
  /** Walnut's recovery of a conversation that no longer fit ("Prompt is too long"). */
  contextRecovery?: {
    state: 'compacting' | 'done' | 'failed';
    at: string;
    failedSince?: string;
    attempts: string[];
    resent?: number;
    reason?: string;
  };
  /** Tokens in context at the last model call (ACP engines' usage_update). */
  contextTokens?: number;
  /** The prompt cache facts of the last main-loop request, stored at each turn end. */
  promptCache?: import('../../../src/core/sessions/prompt-cache').PromptCacheFacts;
  /** Why each recent idle compaction ran, by its command line's uuid (IdleCompactLine.tsx). */
  idleCompactionLog?: Array<{ lineUuid: string; sentAt: string } & import('../../../src/core/sessions/prompt-cache').IdleCompactReason>;
  /** Archived — hidden from UI but data preserved. */
  archived?: boolean;
  /** Why this session was archived (e.g. "plan_executed", user-provided reason). */
  archive_reason?: string;
  /** Started by an engine switch inside its task: the session it took over from. */
  engineSwitch?: {
    fromSessionId: string; fromEngine?: string; fromModel?: string; at: string;
    carriedTurns: number; trimmedTurns: number; compacted?: boolean; transcriptPath?: string;
  };
  /** Replaced by an engine switch: the task's session that took over. */
  supersededBy?: string;
  /** The messages a switch took on from this session unanswered: shown where they went (src/lib/went-on-rows.ts). */
  wentOn?: string[];
  /** A switch back to this session's engine resumed it (the latest such resume). */
  resumedBySwitch?: { fromSessionId: string; fromEngine?: string; at: string; carriedTurns: number };
  /** Error message when process_status is 'error' — for clear error display. */
  errorMessage?: string;
  /** What the error is and why, by the server's own fields (src/core/session-error-kind.ts), never read from the message. */
  errorKind?: import('../../../src/core/types').SessionErrorKind;
  status_reason?: import('../../../src/core/types').StatusReason;
  /** Its working folder was gone at its last start or resume (server sessions/folder-gone.ts).
   *  `history` 'found' = it can continue in `newCwd` with its conversation; 'missing' = only a
   *  new conversation can carry the work on. */
  cwdGone?: { cwd: string; at: string; history: 'found' | 'missing' | 'unknown'; newCwd?: string };
  /** Its last turn hit the subscription's usage limit: Walnut continues it at the reset
   *  (server sessions/usage-limit-wait.ts; UsageLimitBanner shows it). */
  usageLimit?: SessionUsageLimit;
  /** Walnut continued it by itself after the reset and that turn ran (cleared by the next send). */
  usageLimitContinued?: SessionUsageLimitContinued;
  /** Walnut moved it to another folder: out of one that was gone, or (why: own-folder) a VP's or lead's into its own task directory. */
  folderMoved?: { from: string; to: string; at: string; by: string; told?: boolean; why?: 'gone' | 'own-folder' | 'leader-switch' | 'task-dir' | 'workspace'; detail?: string; fromMachine?: string; toMachine?: string };
  /** Pending permission prompt (control_request) the CLI is PAUSED on. The CLI's
   *  session state is 'requires_action' — process_status stays 'running', so the
   *  badge derives an amber "Waiting" from this field (incident ab0045cd: a plan
   *  session sat on an unapproved ExitPlanMode for 15h showing a green Running). */
  pendingPermission?: {
    requestId: string;
    toolName?: string;
    reason?: string;
    receivedAt: string;
  };
  /** Monotonic revision for the centralized frontend status store. */
  statusRevision?: number;
  /** ISO timestamp attached to statusRevision. */
  statusUpdatedAt?: string;
  /** ONE-LINE recap of the session's latest turn(s) — rendered as a small tip under
   *  the session so the user can re-orient without re-reading the transcript. */
  recap?: string;
  /** ISO timestamp of the last recap update. */
  recapAt?: string;
  /** 1-2 sentences on the WHOLE session — the "Overall" row of the same tip. */
  overview?: string;
  /** ISO timestamp of the last overview update. */
  overviewAt?: string;
  /** Final speed readout of the most recent turn; the cold-load source for the
   *  readout row above the composer (live frames come over the WS). */
  lastTurnSpeed?: SessionTurnSpeed;
  /** Per-model running speed totals of the session's counted turns; the picker's average tok/s. */
  speedTotals?: Record<string, SessionSpeedTotal>;
}

export interface SessionSummaryInfo {
  slug: string;
  project: string;
  summary: string;
  status: string;
  date: string;
  task_ids: string[];
}

export interface SessionHistoryTool {
  name: string;
  input: Record<string, unknown>;
  toolUseId?: string;
  result?: string;
  /** True when the tool_result carried is_error — render ✗, not ✓. */
  isError?: boolean;
  planContent?: string;
  /** agentId linking to subagent JSONL */
  agentId?: string;
  /** True when a <task-notification> proved this background Agent/Task run
   *  stopped — promote-blocks clears its subagent-lane streaming blocks on
   *  this flag (their transcript lives in a separate subagents/ JSONL, so
   *  twin-matching is structurally impossible). */
  bgTaskFinished?: boolean;
  /** Team name (for Claude Code Teams Agent tools) */
  teamName?: string;
  /** Team agent name (for Claude Code Teams Agent tools) */
  teamAgentName?: string;
  /** Child messages from subagent JSONL (populated for Task tools) */
  childMessages?: SessionHistoryMessage[];
  /** Client only: a call drawn from the live stream (a subagent lane), with its
   *  state. A saved tool has none. */
  liveStatus?: 'calling' | 'done' | 'error';
}

/** A line of the transcript no chat draws (src/lib/raw-reply.ts HistoryAside). */
export interface HistoryAside {
  who: 'walnut' | 'engine';
  kind: string;
  text: string;
  /** Its whole length when `text` was cut. */
  cut?: number;
  /** How many such lines in a row it stands for. */
  count?: number;
  after?: true;
  /** `lines` only: what each of the engine's state lines there holds (the first few different ones). */
  lines?: AsideLineDetail[];
}

/** One of the engine's state lines: its name and the start of its own fields as JSON (`more`: there is more; '' with `size`: only its size is kept). */
export interface AsideLineDetail {
  name: string;
  text: string;
  more?: true;
  size?: number;
  count?: number;
}

export interface SessionHistoryMessage {
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: string;
  /** For role='system': display variant (compact boundary / API error / info). */
  systemVariant?: 'compact' | 'error' | 'info';
  /** For role='system': the row's muted second half (a compaction's numbers).
   *  Present so a reloaded row renders identically to the live one. */
  systemDetail?: string;
  /** For role='system': Claude Code's own error reply ("Prompt is too long", an API error), not an answer. */
  cliError?: true;
  tools?: SessionHistoryTool[];
  thinking?: string;
  /** For role='assistant': the lines Walnut left out of `text` (its status lines), shown folded
   *  under the reply only where `ui.show_hidden_lines` is on (useShowHiddenLines). */
  hidden?: string;
  /** Where in the reply as written the card lines begin that later messages of its turn wrote alone (src/lib/card-chat-pieces.ts writtenForCards). */
  laterLinesAt?: number;
  /** Beside it, where an earlier reply of the turn opened a card: those left open. */
  laterOpened?: string[];
  /** For role='assistant': the words of the reply before this one, which the turn-end reply-language
   *  check sent back; this row is its rewrite. Only the raw view draws them (src/core/history-parse.ts). */
  sentBack?: string;
  /** Why `sentBack` was sent back (src/lib/hidden-from-chat.ts SENT_BACK_WORDS). */
  sentBackFor?: SentBackKind;
  /** The transcript's lines no chat draws that stand before this row (after it: `after`): a note
   *  Walnut wrote for the model alone, the engine's own bookkeeping. Only the raw read carries
   *  them (src/lib/raw-reply.ts HistoryAside), for a chat that draws hidden parts. */
  asides?: HistoryAside[];
  model?: string;
  /** Reasoning effort recorded by the CLI on this assistant message. */
  effort?: string;
  usage?: { input_tokens: number; output_tokens: number };
  /** Stable message id: API `message.id` (`msg_…`) for assistant messages, else
   *  JSONL line uuid. Same id rides live-stream deltas (StreamingTextBlock.msgId),
   *  so streaming blocks and history messages match by id, not content. */
  msgId?: string;
  /** Walnut-generated message ID for deterministic dedup of optimistic user messages. */
  walnutMessageId?: string;
  /** A `queue-…` user row (sent while a turn ran): the uuid it was sent under,
   *  which question anchors and meta are keyed by. Never a rewind target. */
  sourceUuid?: string;
  /** A user line Claude Code merged from several queued sends: the other sends'
   *  uuids (`mergedSendUuids`). Read through utils/send-uuids.ts. */
  mergedUuids?: string[];
  /** A send Claude Code drained into one line with later sends, as its own row: that
   *  line's uuid (`msgId` is the send's own, no transcript line). The rewind target. */
  lineUuid?: string;
  /** Server-stamped: this row's content can still change (an Agent row awaiting its
   *  late `bgTaskFinished`, a tool row awaiting its result). We re-ask for these ids
   *  on the next delta — otherwise a prefix synced mid-flight stays frozen and that
   *  agent's lane blocks never get absorption proof (inc-1785965937858). */
  unsettled?: boolean;
  /** Client only, set by the split (utils/tagged-reply-split.ts fileStrictAnswers):
   *  the thread id of the user row this assistant row is filed under, '' for the
   *  main conversation, when its place in the transcript does not say it. */
  ownerId?: string;
  /** A user row still in Claude Code's queue (sent, not handed to the model yet).
   *  The server puts it after everything written since its enqueue; the chat draws
   *  it after the live output too, where an untaken bubble sits. */
  queued?: boolean;
  /** True for CLI-injected user lines the human did NOT type (skill content
   *  dumps, compaction continuation summaries, image-read metadata). Rendered
   *  as a collapsed context row, never a "You" bubble. */
  injected?: boolean;
  /** User rows: the message hints Walnut sent with it (src/core/hints/hint-format.ts). */
  hints?: import('@open-walnut/hint-format').CarriedHint[];
  /** User rows whose display differs from what the model received: the text as
   *  received, every hint included (the raw view). Assistant rows: the reply as written, on the
   *  raw read (src/web/routes/raw-text-json.ts) and on a reply still streaming in (useStreamReplyRows). */
  rawText?: string;
  /** Assistant rows: the tasks this message is about (src/core/org/message-about.ts), drawn under it
   *  in an Org node's chat. */
  about?: string[];
  /** `about` came from the message's own `<walnut-about>` line. */
  aboutTagged?: boolean;
  /** User rows: the emoji the agent put on it in place of words (src/core/history-reactions.ts). */
  reactions?: { emoji: string; at: string }[];
  /** His message: the thread Walnut filed it under; an answer: the thread of the message it
   *  answers (src/core/org/reply-thread.ts, experiment reply_thread_line). Drawn as "↳ <title>". */
  thread?: import('@open-walnut/reply-thread').ReplyThread;
  /** An answer: the threads its turn wrote besides `thread`, one line each (src/core/org/turn-wrote.ts,
   *  experiment reply_turn_threads). */
  wrote?: import('@open-walnut/reply-thread').ReplyThread[];
  /** A reply with card lines, said before its turn's last words: what the turn filed on each thread, for its cards (reply-thread-index.ts). */
  within?: import('@open-walnut/reply-thread').ReplyThread[];
  /** The CLI began a turn on this row from a line the chat does not show (a background
   *  agent's notification): a turn starts here (turnStartsOf, src/lib/turn-end-marker.ts). */
  opensTurn?: true;
  /** A Stop hook's note sent the turn on past the reply above: drawn as a turn of its own below it
   *  (shownTurnStartsOf, src/lib/turn-end-marker.ts). */
  afterStop?: true;
}
