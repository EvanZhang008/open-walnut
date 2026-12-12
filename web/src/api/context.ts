import { apiGet } from './client';

export interface ContextSection<T = string> {
  content: T;
  tokens: number;
  count?: number;
}

export interface ModelConfig {
  model: string;
  /** Host + cwd of the session, one line ("local · cwd /Users/…"). */
  region: string;
}

export interface ContextInspectorResponse {
  /**
   * Which engine this context belongs to.
   *
   * Open-ended string, not a two-value union: a named session reports the engine
   * off its OWN record, so any registered coding-agent engine ('codex', …) can
   * appear here. Only 'claude-code' unlocks the Claude Code readings.
   */
  engine?: string;
  /**
   * Only what the session was really given. Tools, the message transcript and
   * compaction all live inside the session CLI, so they have no section here — a
   * zeroed one would read as "the model got none of that".
   */
  sections: {
    modelConfig: ContextSection<ModelConfig>;
    roleAndRules: ContextSection;
    skills: ContextSection;
    globalMemory: ContextSection;
  };
  totalTokens: number;
}

/**
 * Read the launch context of one conversation.
 *
 * `sessionId` names a session directly — what an Ask Walnut conversation IS.
 * `agentId`/`conversationId` is the console-agent lane form; with neither, the
 * server answers for the agent's active conversation.
 */
export async function fetchAgentContext(
  agentId?: string, conversationId?: string, sessionId?: string,
): Promise<ContextInspectorResponse> {
  const params: Record<string, string> = {};
  if (agentId) params.agentId = agentId;
  if (conversationId) params.conversationId = conversationId;
  if (sessionId) params.sessionId = sessionId;
  return apiGet<ContextInspectorResponse>('/api/context', params);
}

/** One layer of a task session's stored start prompt (src/core/sessions/prompt-layers.ts names them). */
export interface SessionPromptLayer {
  /** The layer's id; a run that matches no part of today's is `unmatched-<n>`, one row each. */
  id: string;
  name: string;
  /** Who writes it and where it is changed. */
  source: string;
  chars: number;
  text: string;
}

/** A part beside the prompt (the tool instructions, a hint, a compaction hook's text), as Walnut would send it now. */
export interface SessionContextPart {
  id: string;
  name: string;
  source: string;
  chars: number;
  text: string;
  /** Some of what makes it up could not be read: which, and why. */
  partial?: string;
}

/** A read a preview needed that did not finish (session-context-layers.ts ReadGap). */
export interface SessionReadGap { what: string; why: 'timed out' | 'failed' }

/** Why a session's first request size is not shown (src/core/sessions/session-context-layers.ts FirstRequestUnread). */
export type FirstRequestUnread = 'engine' | 'remote' | 'no-path' | 'missing' | 'archived' | 'no-usage' | 'bounded' | 'timeout' | 'failed';

/** GET /api/context/layers (src/core/sessions/session-context-layers.ts). */
export interface SessionContextLayers {
  sessionId: string;
  taskId?: string;
  /** Its task's title, for the pinned subtitle. */
  taskTitle?: string;
  engine: string;
  engineName: string;
  /** At its start: a record, with which start stored it and when (absent when not recorded). */
  start: {
    stored: boolean; promptChars: number; split: 'recorded' | 'matched' | 'whole'; layers: SessionPromptLayer[];
    by?: 'launch' | 'restart'; at?: string;
    /** The engine took Walnut's start text another way, kept nowhere. */
    notRecorded?: string;
    /** What the startup hook would read back if it started now (no copy of a past start is kept). */
    startup?: SessionContextPart;
    startupHooked: boolean;
    gaps: SessionReadGap[];
  };
  /** With its messages: a preview of the next message, when each hint was last told, and what only a message calls for. */
  messages: {
    parts: SessionContextPart[]; told: Array<{ kind: string; name: string; at: string }>; conditional: string[];
    /** The changed-instructions notice: due (its row is in parts, id `notice`), none due, or not read. */
    notice: 'due' | 'none' | 'unread';
    gaps: SessionReadGap[];
  };
  /** After a compaction: a preview of now; `hooked` false when it gets no note after one (`off`: hooks switched off). */
  compaction: { lastAt?: string; hooked: boolean; off: string[]; parts: SessionContextPart[]; gaps: SessionReadGap[] };
  /** Its first request's input tokens, measured. */
  firstRequest?: { tokens: number };
  firstRequestUnread?: FirstRequestUnread;
}

/** What a task session reads, part by part. */
export async function fetchSessionContextLayers(sessionId: string): Promise<SessionContextLayers> {
  return apiGet<SessionContextLayers>('/api/context/layers', { sessionId });
}
