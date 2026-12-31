/**
 * Unified hook types — session lifecycle + task lifecycle + cron.
 *
 * Defines hook points, payloads, and registration interfaces.
 * (Not to be confused with src/hooks/ — Walnut acting as a Claude Code CLI
 * process-hook client — or tests/hooks/ — React hook tests.)
 */

import type { Task, SessionRecord, SessionMode, TaskPhase } from '../types.js';

/** All available session hook points.
 *
 * NOTE: there is deliberately NO 'onSessionEnd' / 'onSessionIdle'. The CLI is a
 * long-running process — the bus event `session:ended` fires after EVERY turn
 * (it's a UI-refresh signal from server.ts), so an "end" hook point built on it
 * would fire per-turn (that bug shipped once, as session-summary-gist).
 *
 * 'onSessionWillReap' is the properly-sourced end-of-life point that decision
 * asked for: it rides `session:will-reap`, emitted by the idle reaper itself
 * (SessionHealthMonitor.checkIdleTimeout) for a session it is ABOUT to kill —
 * once per idle episode, never per turn. It is still not process death; that
 * remains the daemon's reapSession. See docs/decision/no-session-end-gist.md. */
export type SessionHookPoint =
  | 'onSessionStart'
  | 'onMessageSend'
  | 'onTurnStart'
  | 'onToolUse'
  | 'onToolResult'
  | 'onPlanComplete'
  | 'onModeChange'
  | 'onTurnComplete'
  | 'onTurnError'
  | 'onSessionWillReap';

/** Task lifecycle hook points (fired from task: bus events). */
export type TaskHookPoint =
  | 'onTaskCreated'
  | 'onTaskUpdated'
  | 'onTaskPhaseChanged'
  | 'onTaskCompleted';

/** Cron hook points (session-scoped: fired from session:cron-fired). */
export type CronHookPoint = 'onCronFired';

/** All hook points across domains — one flat union so a single hook
 *  definition can listen across domains. */
export type HookPoint = SessionHookPoint | TaskHookPoint | CronHookPoint;

export type HookDomain = 'session' | 'task' | 'cron';

/** Which domain each hook point belongs to — drives the dispatcher's O(1)
 *  "any hooks in this domain?" gate before any payload work happens. */
export const HOOK_POINT_DOMAIN: Record<HookPoint, HookDomain> = {
  onSessionStart: 'session',
  onMessageSend: 'session',
  onTurnStart: 'session',
  onToolUse: 'session',
  onToolResult: 'session',
  onPlanComplete: 'session',
  onModeChange: 'session',
  onTurnComplete: 'session',
  onTurnError: 'session',
  onSessionWillReap: 'session',
  onTaskCreated: 'task',
  onTaskUpdated: 'task',
  onTaskPhaseChanged: 'task',
  onTaskCompleted: 'task',
  onCronFired: 'cron',
};

/** Base context shared by all hook payloads.
 *  Field shape is load-bearing: builtins cast payloads to the On*Payload
 *  interfaces below, all of which extend this. The generic fields (domain,
 *  event) are optional so pre-existing session payloads stay assignable. */
export interface SessionHookContext {
  sessionId: string;
  taskId?: string;
  task?: Task;
  session?: SessionRecord;
  timestamp: string;
  traceId: string;
  /** A host's fact read back long after it happened (firesLate): `timestamp` is when it happened. */
  late?: true;
  /** Discriminator for cross-domain handlers. Absent = session (legacy). */
  domain?: 'session' | 'cron';
  /** Bus event name that fired this hook. */
  event?: string;
}

/** Context for task-domain hook points. No sessionId requirement — a task
 *  event fires whether or not a session is attached. */
export interface TaskHookContext {
  domain: 'task';
  taskId: string;
  task: Task;
  /** The task's attached session, when it has one. */
  sessionId?: string;
  oldPhase?: TaskPhase;
  newPhase?: TaskPhase;
  /** Bus event source ('api' | 'agent' | 'sync' | 'hook:<id>' | …). */
  eventSource?: string;
  /** The session whose API call made this change, when one did (phase edges). */
  actorSid?: string;
  timestamp: string;
  traceId: string;
  event?: string;
}

export type HookContext = SessionHookContext | TaskHookContext;

/** onSessionStart payload */
export interface OnSessionStartPayload extends SessionHookContext {
  mode?: string;
  host?: string;
  project?: string;
}

/** onMessageSend payload */
export interface OnMessageSendPayload extends SessionHookContext {
  message: string;
  isResume: boolean;
  /** Bus source of the send ('ui' | 'mobile' | 'web-api' | 'cli' | 'phase-hook' | …).
   *  The dispatcher already drops 'agent'/'subagent-runner'; hooks that must act
   *  only on a HUMAN's message (e.g. auto-title) filter further on this. */
  source?: string;
}

/** onTurnStart payload — derived: first text-delta/tool-use after send */
export interface OnTurnStartPayload extends SessionHookContext {
  turnIndex: number;
}

/** onToolUse payload */
export interface OnToolUsePayload extends SessionHookContext {
  toolName: string;
  toolUseId: string;
  input?: Record<string, unknown>;
  /** When the CLI wrote the line (epoch ms, its `timestamp`), when it says: a row about the call takes this time, not the time this server read it. */
  lineAt?: number;
}

/** onToolResult payload */
export interface OnToolResultPayload extends SessionHookContext {
  toolUseId: string;
  result: string;
  /** The tool call failed (the CLI's is_error). */
  isError?: boolean;
  /** A line the runner had read before (a restart's re-read), not a new result. */
  replayed?: boolean;
  /** When the CLI wrote the line (epoch ms, its `timestamp`), when it says (OnToolUsePayload.lineAt). */
  lineAt?: number;
}

/** onPlanComplete payload */
export interface OnPlanCompletePayload extends SessionHookContext {
  planFile?: string;
  previousMode?: SessionMode;
  newMode?: SessionMode;
}

/** onModeChange payload */
export interface OnModeChangePayload extends SessionHookContext {
  previousMode: SessionMode;
  newMode: SessionMode;
}

/** A line the CLI took during the turn (derive/turn-marks.ts): the queue rows it carried, its place in the turn's order, and when (ms). */
export interface TurnTake { rowIds: readonly string[]; seq: number; at: number }

/** The running turn's messages so far, against the lines the CLI took (turn-window.ts). */
export interface TurnWindow {
  /** The turn's messages so far, oldest first, each with its place in the turn's order (0: unknown, read as before every take) and when it began (ms), where known. */
  messages: ReadonlyArray<{ text: string; seq: number; at?: number }>;
  /** The lines the CLI took since the window opened, oldest first. */
  takes: readonly TurnTake[];
  /** The queue rows of the line that began the turn (written before anything of it was seen); none when unknown. */
  opening: readonly string[];
}

/** onTurnComplete payload */
export interface OnTurnCompletePayload extends SessionHookContext {
  result: string;
  /** The replies the turn had ended on before a Stop hook's note sent it on (sessions/turn-answer.ts). */
  answerBefore?: string[];
  /**
   * Every message of the turn the user saw in the chat (the main lane's text, by message id,
   * capped), the progress lines between tool calls included; `result` is only the last one.
   */
  replies?: string[];
  /** The ids of the turn's own chat messages (derive/session.ts replyIds), sent-back ones included. */
  replyIds?: string[];
  /** The order of `replies` against the lines the CLI took during the turn (turn-window.ts), read as the turn ended. */
  window?: TurnWindow;
  totalCost?: number;
  duration?: number;
  turnIndex: number;
  isPlanSession: boolean;
  /** The turn ended on the engine's own error reply or a safeguards refusal (derive/session.ts): its result is no words of the node. */
  endedOnError?: true;
  /** A settle announced this end (session:turn-settled): its `source` (sessions/turn-end-announcers.ts). */
  settledBy?: string;
  /** An end of this turn was read with these very words already: this is that end heard again (derive/session.ts heardBefore). */
  wordsHeard?: true;
  /** An end of this turn was read with other words: these are read in the place of those (derive/session.ts heardBefore). */
  reread?: true;
  /** A follow-up end while its runner still holds work open: only hooks that read its card lines run (firesWithheld). */
  withheld?: true;
  /** The runner's turn that ended, when its event names one (derive/session.ts endGen): part of the end's identity (org/turn-end-late.ts). */
  turnGen?: number;
}

/** onTurnError payload */
export interface OnTurnErrorPayload extends SessionHookContext {
  error: string;
  isSessionError: boolean;
}

/** onSessionWillReap payload — the idle reaper is about to kill this session's
 *  CLI process. Fires ONCE per idle episode, from the reaper's own decision
 *  point, after every exemption; `remainingMs` is 0…5 min (0 = being reaped on
 *  this tick). NOT process death, NOT per-turn — see the SessionHookPoint note. */
export interface OnSessionWillReapPayload extends SessionHookContext {
  /** Remote host alias; absent for local sessions. */
  host?: string;
  remainingMs: number;
  idleDurationMs: number;
  idleTimeoutMs: number;
  reason: 'idle_timeout';
  warnedAt: string;
}

/** onCronFired payload — a CLI scheduled task fired inside this session. */
export interface OnCronFiredPayload extends SessionHookContext {
  cronTaskId?: string;
  /** Session that created the cron (differs from sessionId on a foreign fire). */
  createdBySessionId?: string;
  /** True when the fire was adopted from another session (directory-lock adoption). */
  foreign: boolean;
}

/** Filter criteria for hook matching.
 *  Strict-deny semantics for every dimension: a specified dimension whose
 *  corresponding context data is missing DENIES rather than passing through. */
export interface SessionHookFilter {
  modes?: SessionMode[];
  /** Project names (`Inbox` for the Inbox's tasks). */
  projects?: string[];
  /** Task domain: fire only when the task lands in one of these phases. */
  phases?: TaskPhase[];
  /** Task domain: fire only when transitioning FROM one of these phases. */
  fromPhases?: TaskPhase[];
  /** Allowlist of bus event sources ('api', 'user', 'agent', 'sync', …). */
  sources?: string[];
  /** Fire only when the task has an attached session. */
  requiresSession?: boolean;
  /** Code-only escape hatch (builtin/.mjs hooks; config defs cannot supply this). */
  predicate?: (ctx: HookContext) => boolean;
}

/** Alias — the filter shape is domain-agnostic now. */
export type HookFilter = SessionHookFilter;

/** Declarative action a config-defined hook can perform (see hooks/actions.ts). */
export interface HookActionRef {
  type: string;
  [key: string]: unknown;
}

/** A registered hook definition. */
export interface SessionHookDefinition {
  id: string;
  name: string;
  description?: string;
  /** Which hook points this handler listens to. */
  hooks: HookPoint[];
  /** Inline handler function. Mutually exclusive with agentId. */
  handler?: (payload: SessionHookContext) => void | Promise<void>;
  /** Declarative action (config-defined hooks) — executed by hooks/actions.ts. */
  action?: HookActionRef;
  /** Dispatch to a subagent instead of inline handler. */
  agentId?: string;
  agentModel?: string;
  /** Lower = first. Default: 100. */
  priority?: number;
  /** Timeout in ms. Default: 30_000 for handlers, 120_000 for agents. */
  timeoutMs?: number;
  /** Optional filter — only fire for matching sessions/tasks. */
  filter?: SessionHookFilter;
  source?: 'builtin' | 'config' | 'file' | 'plugin';
  /** Where enforcement runs. Default 'walnut'. Daemon policies are inventory
   *  entries only — the dispatcher never executes them. */
  runtime?: 'walnut' | 'daemon';
  enabled?: boolean;
  /** Set when enforcement lives outside the dispatcher (inline session reader,
   *  daemon policy) — the entry exists for registry/UI visibility only. */
  enforcedElsewhere?: { where: string; note: string };
  /** Also fires for a host's late session fact (BusEvent.late: a leader that was away read it back),
   *  its payload marked `late` with the time it happened. Only a hook that tells someone a turn
   *  ended (the turn-end kind: an asker or a parent hears its child stopped) and the hook that files
   *  a turn's reply on its threads (turn-complete-triage, which for a late end does only that:
   *  org/reply-card.ts turnEndedWith) set it; every other session hook (one that adds text to a
   *  session, asks it, titles or summarizes it) is for what happens now and never fires for a late
   *  fact. Task-domain hooks fire on task events, never late. */
  firesLate?: true;
  /** Also fires for a follow-up end while its runner still holds work open (OnTurnCompletePayload.withheld):
   *  only the hook that reads a turn's card lines sets it, and for such an end reads them and nothing else;
   *  the turn's own end, with every other hook, comes when that work is over. */
  firesWithheld?: true;
}

/** Alias for the unified system — same shape, domain-agnostic naming. */
export type HookDefinition = SessionHookDefinition;

/** Config section for session hooks in config.yaml. */
export interface SessionHooksConfig {
  /** Registered hooks from config. */
  hooks?: Omit<SessionHookDefinition, 'source' | 'handler'>[];
  /** Override builtin hook settings (keyed by hook id). */
  overrides?: Record<string, { enabled?: boolean; priority?: number; timeoutMs?: number }>;
  /** @deprecated no-op — the onSessionIdle hook point was removed (never had a consumer). */
  idleTimeoutMs?: number;
}
