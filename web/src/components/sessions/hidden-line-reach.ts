/**
 * Whether the model sees a hidden line (experiment chat_hidden_parts). 2026-12-18, the user, on a
 * fold of three bookkeeping lines (attachment:output_style, api-request-blob, api-request),
 * translated: "categorize them: which ones the model sees and which it does not".
 *
 * "Sees" means the line's own text goes to the model as part of the conversation. A line the
 * engine keeps for itself is not seen even when it copies something that was sent (a request
 * copy), and a kind Walnut has not read says so ("not known") instead of guessing.
 *
 * Read from the engine's own code (Claude Code 2.1.322), not from its behaviour:
 * - the conversation is its `user`, `assistant`, `attachment` and `system` lines; every other
 *   line type is loaded into a table of the session's own (its title, mode, costs, queue) and
 *   never into a request;
 * - `normalizeAttachmentForAPI` turns each attachment type into messages or into none: the two
 *   lists below are that function's branches, and `hook_success` is sent only for the hook
 *   events named here, and only when the hook printed something;
 * - a `system` line is dropped before a request unless it is a `local_command` that is not
 *   marked for display alone.
 * "Seen" is the kind's rule, not a promise for each line: a few seen kinds send nothing when they
 * hold nothing (an empty list of skills, a reminder switched off).
 * A later version may move a kind: tests/web/hidden-line-reach.test.ts holds every kind Walnut
 * has words for to one of the two lists, so a new kind cannot ship without being read.
 */
import type { HistoryAside } from '@/types/session';

export type ModelReach = 'seen' | 'unseen' | 'unknown';

/** The order the groups stand in: what the model sees first, as that is what a reader looks for. */
export const REACH_ORDER: readonly ModelReach[] = ['seen', 'unseen', 'unknown'];

/** A line's reach in a few words after its name, before its group's names on a closed fold, and as the heading of its group in an open one. */
export const REACH_WORDS: Record<ModelReach, { tag: string; short: string; heading: string }> = {
  // The two that matter differ at their first word, so a glance down a column of lines tells them apart.
  seen: { tag: 'seen by the model', short: 'seen', heading: 'Seen by the model' },
  unseen: { tag: 'not seen by the model', short: 'not seen', heading: 'Not seen by the model' },
  unknown: { tag: 'not known if the model sees it', short: 'not known', heading: 'Not known whether the model sees these' },
};

/** Line types that are never part of the conversation: the engine's own tables, and its process's output. */
export const STATE_LINES_UNSEEN: ReadonlySet<string> = new Set([
  'api-request', 'api-request-blob', 'api-request-shape', 'last-prompt', 'mode', 'permission-mode', 'atis-latch', 'cost-state', 'tools-used',
  'file-history-snapshot', 'file-history-delta', 'queue-operation', 'summary', 'progress', 'ai-title', 'custom-title', 'agent-name', 'pr-link',
  // What the engine's process prints while it runs: its output, never the model's input.
  'result', 'stream_event', 'tool_progress', 'command_lifecycle', 'control_request', 'control_response', 'control_cancel_request', 'rate_limit_event', 'keep_alive',
  // A system line with no id of its own (the process's first line, a note of Walnut's session runner).
  'system',
]);

/** Attachment types the engine turns into text for the model. */
export const ATTACHMENTS_SEEN: ReadonlySet<string> = new Set([
  'poll_events', 'directory', 'edited_text_file', 'at_mention_reference', 'compact_file_reference', 'pdf_reference', 'selected_lines_in_ide', 'selected_lines_in_diff',
  'opened_file_in_ide', 'plan_file_reference', 'nested_memory', 'read_truncation_notice', 'dir_sync_notice', 'bash_output_audience_note', 'unknown_command_fallback',
  'agent_mention', 'peer_mention', 'skill_mention', 'skill_listing', 'dynamic_skill', 'output_style', 'critical_system_reminder', 'plan_mode_exit', 'auto_mode_exit',
  'token_usage', 'total_tokens_reminder', 'output_limit_note', 'silent_turn_reminder', 'elapsed_time_reminder', 'batching_reminder', 'secondary_reminder', 'budget_usd',
  'output_token_usage', 'hook_blocking_error', 'hook_additional_context', 'inlined_image_paths', 'widget_context_hint', 'hook_stopped_continuation', 'prefix_delta',
  'thread_state', 'date_change', 'sandbox_instructions', 'artifact_opening_prefetch', 'environment', 'model', 'output_style_instructions', 'session_context',
  'coordinator_context', 'context_sections', 'instructions', 'date', 'fork_briefing', 'language', 'ultrathink_effort', 'workflow_keyword_request', 'ultra_effort_exit',
  'tool_hosts_correction', 'tool_hosts_notice', 'claude_app_notice', 'remote_session_change', 'advisor_tool',
  'file', 'invoked_skills', 'todo_reminder', 'task_reminder', 'tool_search_usage_reminder', 'relevant_memories', 'queued_command', 'diagnostics', 'plan_mode',
  'plan_mode_reentry', 'auto_mode', 'mcp_resource', 'task_status', 'async_hook_response', 'deferred_tools_delta', 'agent_listing_delta', 'mcp_instructions_delta',
  'mcp_dropped_tools_delta', 'memory_update',
]);

/** Attachment types the engine keeps for itself: it makes no message of them. */
export const ATTACHMENTS_UNSEEN: ReadonlySet<string> = new Set([
  'withheld_memory', 'goals', 'project_doc_reads', 'message_pdf_reads', 'prompt_snapshot', 'prompt_render_point', 'thinking_stripped', 'advisor_stripped', 'thinking_drop',
  'credential_org', 'deferred_tools_record', 'tool_host_result_lines', 'already_read_file', 'async_hook_response_batch', 'batching_reminder_sent', 'secondary_reminder_sent',
  'command_permissions', 'edited_image_file', 'hook_cancelled', 'hook_error_during_execution', 'hook_non_blocking_error', 'hook_system_message', 'hook_permission_decision',
  'hook_deferred_tool', 'goal_status', 'session_cron_carry', 'projects_thread_ask', 'structured_output', 'max_turns_reached', 'teammate_shutdown_batch',
  'attention_budget', 'context_efficiency',
  'autocheckpointing', 'background_task_status', 'todo', 'task_progress', 'ultramemory', 'compaction_reminder', 'current_session_memory', 'thinking_reminder',
  'companion_intro', 'pen_mode_enter', 'pen_mode_exit', 'ultrawork_request', 'echo_activities', 'verify_plan_reminder', 'fold_nudge', 'context_tip', 'audio_transcript',
]);

/** The output of a hook that passed goes to the model only when the hook ran at one of these moments. */
export const HOOK_SUCCESS_EVENTS_SEEN: ReadonlySet<string> = new Set(['SessionStart', 'UserPromptSubmit', 'UserPromptExpansion']);

/** A string field of a line's own JSON (the text may be cut, so it is read by its key). */
const fieldIn = (text: string, key: string): string | undefined => new RegExp(`"${key}":"([^"\\\\]*)"`).exec(text)?.[1];

/**
 * A hook that passed, by its own fields: its output goes to the model only when the hook ran at
 * one of the moments above and printed something. Fields the parse did not keep (or cut before
 * the output) leave it not known.
 */
function hookSuccessReach(text: string): ModelReach {
  const event = fieldIn(text, 'hookEvent');
  if (event === undefined) return 'unknown';
  if (!HOOK_SUCCESS_EVENTS_SEEN.has(event)) return 'unseen';
  if (text.includes('"content":""')) return 'unseen';
  return text.includes('"content":') ? 'seen' : 'unknown';
}

/**
 * One bookkeeping line, by the name the parse gave it (`last-prompt`, `attachment:output_style`,
 * `queue-operation:remove`) and its own fields when the parse kept them.
 */
export function stateLineReach(name: string, text = ''): ModelReach {
  if (name.startsWith('attachment:')) {
    const type = name.slice('attachment:'.length);
    if (type === 'hook_success') return hookSuccessReach(text);
    return ATTACHMENTS_SEEN.has(type) ? 'seen' : ATTACHMENTS_UNSEEN.has(type) ? 'unseen' : 'unknown';
  }
  return STATE_LINES_UNSEEN.has(name) || STATE_LINES_UNSEEN.has(name.split(':')[0]!) ? 'unseen' : 'unknown';
}

/** Walnut's own hidden lines that it wrote into the conversation: each is a message the model reads. */
const WALNUT_ASIDES_SEEN: ReadonlySet<string> = new Set(['note', 'digest-request', 'cache-warm-up', 'cache-warm-up-reply']);

/**
 * One aside that is a line of its own (not a count of bookkeeping lines, which is grouped by
 * `stateLineReach`). None for a count of lines that were not kept: nothing is known of them.
 */
export function asideReach(a: Pick<HistoryAside, 'who' | 'kind'> & { text?: string }): ModelReach | undefined {
  if (a.kind === 'lines' || a.kind === 'more') return undefined;
  if (a.who === 'walnut') return WALNUT_ASIDES_SEEN.has(a.kind) ? 'seen' : 'unknown';
  // A line the engine wrote into a message of the conversation (a task notice, a command's output).
  if (a.kind === 'cli-line') return 'seen';
  // A branch the conversation left: the model read it once and no longer does.
  if (a.kind === 'rewound') return 'unseen';
  if (a.kind.startsWith('system:')) {
    const sub = a.kind.slice('system:'.length);
    // The output of a slash command is the one system line the engine sends on (a note of Walnut's session runner is in no request either).
    return sub === 'local_command' && !a.text?.includes('"isDisplayOnly":true') ? 'seen' : 'unseen';
  }
  return 'unknown';
}
