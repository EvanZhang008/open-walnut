/**
 * What of a task's row a sync plugin is handed.
 *
 * A row holds more than the task: the status the user reads, its report, its asks, its last words.
 * Those quote chats, cards and letters, another task's among them, one kept local too, and no check
 * before a push reads them (sync-guard.ts checks the task's own text). A service has no use for them,
 * so the row goes to a plugin without them.
 *
 * Every key of a task is in one of the two lists: a new one does not compile until it is placed. Place
 * it under HERE_ONLY_FIELDS when it can hold words from anywhere but the task itself.
 */
import type { Task } from '../types.js';

/** The task itself, and where it stands: a plugin gets these. */
const GOES_FIELDS = [
  'id', 'title', 'status', 'priority', 'project', 'session_ids', 'session_id', 'legacy_session_ids',
  'transferred_from', 'transferred_to', 'transfer_state', 'engine_pick', 'first_completed_at', 'completions',
  'session_history_count', 'session_status_unavailable', 'plan_session_id', 'exec_session_id',
  'parent_task_id', 'group_id', 'family_group_id', 'depends_on', 'description', 'summary',
  'summary_session_id', 'note', 'conversation_log', 'phase', 'phase_changed_at', 'sprint', 'tags',
  'auto_links', 'link_record', 'pr_status', 'change_status', 'pr_auto_complete', 'pr_wake', 'threads_on',
  'threads_only', 'pure_leader', 'director', 'source', 'external_url', 'created_at', 'updated_at', 'field_at',
  'created_by_op', 'applied_ops', 'completed_at', 'completed_by_person', 'person_closed_at',
  'person_parked_at', 'due_date', 'start_date', 'end_date', 'pinned', 'pin_order', 'focus_tier', 'unread',
  'sync_error', 'last_session_update', 'ledger_desc', 'walnut_agent', 'agent_id', 'role', 'org_role',
  'router_area_id', 'router_links', 'router_paused', 'org_leads', 'org_vp_only', 'org_name', 'org_avatar',
  'plugin_only', 'program_owner', 'sync_hold', 'wait_until', 'watched_at', 'background_at', 'cwd', 'cwd_place',
  'node_place', 'cwd_missing', 'workspace', 'pod', '_syncedAt', 'ext',
] as const satisfies ReadonlyArray<keyof Task>;

/** What Walnut keeps about the work around it, and words typed elsewhere: these stay. */
export const HERE_ONLY_FIELDS = [
  'engine_picks', 'start_host', 'launch_source', 'link_names', 'status_report', 'ask_answered',
  'asks_answered', 'asks_withdrawn', 'user_status', 'action_snoozes', 'brief', 'brief_refresh',
  'result_report', 'review_score', 'standing_asks', 'matter_news', 'last_words', 'work_words', 'owed_files',
  'needs_recheck', 'card_follows', 'answers_told', 'pick_follows', 'letter_follows', 'recheck_watch', 'watch',
  'needs_marked_at', 'answers_listed_at', 'person_wrote', 'turn_end', 'org_instructions', 'org_duties', 'org_start',
  'org_pins', 'start_queue', 'relief', 'routine_start', 'team_stop', 'team_move', 'session_status',
  'plan_session_status', 'exec_session_status', 'reopens', 'start_failures', 'start_choices', 'start_move',
  'last_start', 'transfer', 'engine_switch', 'engine_fallback', 'self_router',
] as const satisfies ReadonlyArray<keyof Task>;

/** A key of a task in neither list: its name is in the error the next line gives. */
type Unplaced = Exclude<keyof Task, typeof GOES_FIELDS[number] | typeof HERE_ONLY_FIELDS[number]>;
export const everyFieldPlaced: [Unplaced] extends [never] ? true : Unplaced = true;

/** The task without what stays in Walnut: a copy, or the task itself when it holds none of it. */
export function syncTaskView<T extends object>(task: T): T {
  const all = task as Record<string, unknown>;
  let out = all;
  for (const key of HERE_ONLY_FIELDS) {
    if (!(key in out)) continue;
    if (out === all) out = { ...all };
    delete out[key];
  }
  return out as T;
}

/**
 * What a task event carries, as a plugin that syncs gets it: its task without what stays in Walnut,
 * every other task it names (what unblocked it, what it was merged into) as its id alone, and a
 * folder without its name, for either can be a task kept local. What it may read of them it reads
 * through its task API, which leaves those out (visibility.ts).
 */
export function syncEventData(data: unknown): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (key === 'label') continue;
    const id = value !== null && typeof value === 'object' ? (value as { id?: unknown }).id : undefined;
    out[key] = typeof id !== 'string' ? value : key === 'task' ? syncTaskView(value as object) : { id };
  }
  return out;
}
