/**
 * Usage tracking types.
 */

export type UsageSource =
  | 'agent'        // main agent (web chat)
  | 'agent-cli'    // main agent (CLI)
  | 'subagent'     // embedded subagent
  | 'compaction'   // chat compaction summarizer
  | 'image-tool'   // direct sendMessage for image analysis
  | 'session'      // Claude Code CLI session (external process)
  | 'chat'         // Personal AI turn answered by a lane-bound CLI session (agent.provider='claude-code')
  | 'perplexity'   // web search via Perplexity (removed; older records only)
  | 'glm'          // Zhipu GLM-4 API calls
  | 'jev'          // TypeSafe Jev decision calls (System One)
  | 'heartbeat'    // periodic health checks
  | 'cron'         // cron-triggered agent turns
  | 'triage'       // session/subagent triage
  | 'background-review' // every-N-turn Personal AI self-review fork
  | 'task-hook'    // task lifecycle → overview maintainer agent
  | 'task-search-agent' // AI task search (claude -p one-shot behind /api/search/agent)
  | 'plugin'       // a plugin's ai.run or model.fastText call; agentId = plugin:<id>
  // Walnut's own one-shot model calls (model.ts sendMessage `usage`); agentId names the helper.
  | 'title'        // conversation, session, fork and group titles
  | 'quick-parse'  // quick-add text parsed into a task
  | 'summary'      // project summaries and task one-line labels
  | 'organize'     // where a new session's task belongs
  | 'commit-message' // suggested git commit message for a session's diff
  | 'memory'       // working-memory file upkeep
  | 'transfer'     // handoff brief when a session moves engine or host
  | 'routine-draft' // routine drafted from a plain-text request
  | 'host-learning' // what a host is used for, learned from its sessions
  | 'privacy-check' // whether a new task is private before its first push to an outside service
  | 'outbound-check' // whether a post or mail about to leave reads as a personal matter (core/outbound)
  | 'ask-check' // whether a task's ask reads on its own before the user sees it (core/sessions/unclear-ask.ts)
  | 'thread-join-check' // whether a message joined to a thread by timing is that thread's subject (core/org/thread-join-check.ts)
  | 'same-ask-meaning' // whether a new ask of the user is a decision his team already asks him, in other words (core/same-ask-meaning.ts)
  | 'thread-answered-check' // past kind: whether a node's reply answered a question of his (the answered check, removed 2026-12-19 with threads_each_question); old usage records carry it
  | 'thread-seen-check' // retired: older rows only (whether his words since an answer were about it)
  | 'thread-readable' // a readable title and summary of a long or other-language request of his (core/org/thread-readable-write.ts, experiment threads_request_readable)
  | 'thread-audit' // Walnut's small-model reads of thread cards (core/org/thread-audit-call.ts auditRead: card reads, one-matter checks, Organize)
  | 'thread-benchmark' // retired: older rows only (the Threads benchmark's model read of a day, removed 2026-12-18)
  | 'thread-done-check' // whether an answered or done card line holds something for him (core/org/done-has-result.ts, experiment threads_done_has_result)
  | 'reply-language' // retired: older rows only (a progress line rewritten in the user's language)
  | 'voice-ack' // voice mode's one-sentence acknowledgement while the session starts on the message (core/sessions/voice-ack.ts)
  | 'progress-translate' // progress lines in another language than the user's, translated for him to read (core/sessions/step-translate.ts)
  | 'drawing'      // a drawing turned into a clean diagram, or a description drawn as one
  | 'reflection'   // an org node's reflection judging one moment of a session it manages (core/org/reflection)
  | 'avatar'       // an Org avatar drawn from a description (core/org/avatars)
  | 'voice-accuracy'; // Voice Accuracy's judge and text clean-up (core/stt/compare)

export interface UsageRecord {
  id: string;
  timestamp: string;           // ISO 8601
  date: string;                // YYYY-MM-DD (indexed)
  source: UsageSource;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  cost_usd: number;
  taskId?: string;
  sessionId?: string;
  runId?: string;
  agentId?: string;            // which agent spent this (e.g. 'turn-complete-triage', 'note-agent', 'general')
  external_cost_usd?: number;  // Claude Code CLI's self-reported cost
  duration_ms?: number;
  /** Walnut-side time to first content delta for a CLI session turn (ms). */
  ttft_ms?: number;
  /** Walnut-side summed generation windows of the turn's messages (ms); output
   *  tokens / this = the turn's decode speed. */
  generation_ms?: number;
  parent_source?: UsageSource;  // which source invoked this (e.g. subagent via 'agent')
}

export interface UsageSummary {
  total_cost: number;
  session_cost: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  api_calls: number;
}

export interface DailyCost {
  date: string;
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  api_calls: number;
}

export interface UsageByGroup {
  name: string;
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  api_calls: number;
  percentage: number;
}

export type UsagePeriod = 'today' | '7d' | '30d' | 'all';

/**
 * Unified cross-filter for the usage dashboard. Every field is optional and
 * ANDed together, so the UI can drill in on any combination (e.g. "subagent
 * spend, on the opus model, between two dates"). Dates are inclusive YYYY-MM-DD.
 */
export interface UsageFilter {
  startDate?: string;   // YYYY-MM-DD inclusive
  endDate?: string;     // YYYY-MM-DD inclusive
  source?: string;      // exact source column match
  model?: string;       // exact model column match
  agentId?: string;     // matched against the canonical agent-name expression
}

/**
 * One-shot payload for the dashboard: every aggregate computed under the same
 * filter, plus the DB's overall date bounds for the date-range picker.
 */
export interface UsageOverview {
  summary: UsageSummary;
  daily: DailyCost[];
  bySource: UsageByGroup[];
  byModel: UsageByGroup[];
  byAgent: UsageByGroup[];
  recent: UsageRecord[];
  dateBounds: { min: string | null; max: string | null };
}

export interface RecordParams {
  source: UsageSource;
  model: string;
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  taskId?: string;
  sessionId?: string;
  runId?: string;
  agentId?: string;            // which agent spent this (e.g. 'turn-complete-triage', 'note-agent', 'general')
  external_cost_usd?: number;
  duration_ms?: number;
  ttft_ms?: number;
  generation_ms?: number;
  parent_source?: UsageSource;  // which source invoked this (e.g. subagent via 'agent')
}
