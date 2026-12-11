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
}

/** Why a session's first request size is not shown (src/core/sessions/session-context-layers.ts FirstRequestUnread). */
export type FirstRequestUnread = 'remote' | 'no-path' | 'missing' | 'archived' | 'not-yet' | 'bounded' | 'timeout';

/** GET /api/context/layers (src/core/sessions/session-context-layers.ts). */
export interface SessionContextLayers {
  sessionId: string;
  taskId?: string;
  engine: string;
  /** At its start: a record, with which start stored it and when (absent when not recorded). */
  start: {
    stored: boolean; promptChars: number; split: 'recorded' | 'matched' | 'whole'; layers: SessionPromptLayer[];
    by?: 'launch' | 'restart'; at?: string;
    /** The engine took Walnut's start text another way, kept nowhere. */
    notRecorded?: string;
    /** What the startup hook would read back if it started now (no copy of a past start is kept). */
    startup?: SessionContextPart;
  };
  /** With its messages: a preview of the next message, when each hint was last told, and what only a message calls for. */
  messages: { parts: SessionContextPart[]; told: Array<{ kind: string; name: string; at: string }>; conditional: string[] };
  /** After a compaction: a preview of now; `hooked` false when the engine gets no note after one. */
  compaction: { lastAt?: string; hooked: boolean; parts: SessionContextPart[] };
  /** Its first request's input tokens, measured. */
  firstRequest?: { tokens: number };
  firstRequestUnread?: FirstRequestUnread;
}

/** What a task session reads, part by part. */
export async function fetchSessionContextLayers(sessionId: string): Promise<SessionContextLayers> {
  return apiGet<SessionContextLayers>('/api/context/layers', { sessionId });
}
