/**
 * What of a task's row a sync plugin is handed.
 *
 * A row holds more than the task: the status the user reads, its report, its asks, its last words.
 * Those quote chats, cards and letters, another task's among them, one kept local too, and no check
 * before a push reads them (sync-guard.ts checks the task's own text). A service has no use for them,
 * so the row goes to a plugin without them.
 *
 * The type lists every key of a task: a new one does not compile until it is placed. Place it under
 * `here` when it can hold words from anywhere but the task itself.
 */
import type { Task } from '../types.js';

export const SYNC_TASK_FIELDS: Readonly<Record<keyof Task, 'goes' | 'here'>> = {
  // The task itself, and where it stands.
  id: 'goes', title: 'goes', status: 'goes', priority: 'goes', project: 'goes', session_ids: 'goes',
  session_id: 'goes', legacy_session_ids: 'goes', transferred_from: 'goes', transferred_to: 'goes',
  transfer_state: 'goes', engine_pick: 'goes', first_completed_at: 'goes', completions: 'goes',
  session_history_count: 'goes', session_status_unavailable: 'goes', plan_session_id: 'goes',
  exec_session_id: 'goes', parent_task_id: 'goes', group_id: 'goes', family_group_id: 'goes',
  depends_on: 'goes', description: 'goes', summary: 'goes', summary_session_id: 'goes', note: 'goes',
  conversation_log: 'goes', phase: 'goes', phase_changed_at: 'goes', sprint: 'goes', tags: 'goes',
  auto_links: 'goes', link_record: 'goes', pr_status: 'goes', change_status: 'goes', pr_auto_complete: 'goes',
  pr_wake: 'goes', threads_on: 'goes', threads_only: 'goes', pure_leader: 'goes', director: 'goes',
  source: 'goes', external_url: 'goes', created_at: 'goes', updated_at: 'goes', field_at: 'goes',
  created_by_op: 'goes', applied_ops: 'goes', completed_at: 'goes', completed_by_person: 'goes',
  person_closed_at: 'goes', person_parked_at: 'goes', due_date: 'goes', start_date: 'goes', end_date: 'goes',
  pinned: 'goes', pin_order: 'goes', focus_tier: 'goes', unread: 'goes', sync_error: 'goes',
  last_session_update: 'goes', ledger_desc: 'goes', walnut_agent: 'goes', agent_id: 'goes', role: 'goes',
  org_role: 'goes', router_area_id: 'goes', router_links: 'goes', router_paused: 'goes', org_leads: 'goes',
  org_vp_only: 'goes', org_name: 'goes', org_avatar: 'goes', plugin_only: 'goes', program_owner: 'goes',
  sync_hold: 'goes', wait_until: 'goes', watched_at: 'goes', background_at: 'goes', cwd: 'goes',
  cwd_place: 'goes', node_place: 'goes', cwd_missing: 'goes', workspace: 'goes', pod: 'goes',
  _syncedAt: 'goes', ext: 'goes',
  // What Walnut keeps about the work around it, and words typed elsewhere.
  engine_picks: 'here', start_host: 'here', launch_source: 'here', link_names: 'here', status_report: 'here',
  ask_answered: 'here', asks_answered: 'here', asks_withdrawn: 'here', user_status: 'here',
  action_snoozes: 'here', brief: 'here', brief_refresh: 'here', result_report: 'here', review_score: 'here',
  standing_asks: 'here', matter_news: 'here', last_words: 'here', work_words: 'here', owed_files: 'here',
  needs_recheck: 'here', card_follows: 'here', pick_follows: 'here', letter_follows: 'here',
  recheck_watch: 'here', watch: 'here', needs_marked_at: 'here', answers_listed_at: 'here',
  person_wrote: 'here', org_instructions: 'here', org_duties: 'here', org_start: 'here', org_pins: 'here',
  start_queue: 'here', routine_start: 'here', team_stop: 'here', team_move: 'here', session_status: 'here',
  plan_session_status: 'here', exec_session_status: 'here', reopens: 'here', start_failures: 'here',
  start_choices: 'here', start_move: 'here', last_start: 'here', transfer: 'here', engine_switch: 'here',
  engine_fallback: 'here', self_router: 'here',
};

/** The keys that stay in Walnut. */
export const HERE_ONLY_FIELDS: readonly string[] = Object.entries(SYNC_TASK_FIELDS).filter(([, v]) => v === 'here').map(([k]) => k);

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
