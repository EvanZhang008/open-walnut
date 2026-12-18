/**
 * What a host's follower does with each op a session or a plugin job on that host calls while
 * the leader is away (the `host-local-calls` capability: local-calls.ts runs the call through
 * the op's own routes, dispatch.ts decides each route by its row in route-table.ts):
 *
 *   host    answered here: a read from this replica's copies (with this host's journal folded
 *           over them), or a write journaled for the leader with its answer given now
 *   held    kept whole and run by the leader on its return (the caller hears it was held): this
 *           server refuses it finally for want of a leader, as a `leader` row, and the daemon holds
 *           it (follower-gateway-core.ts settle, offline-host-core.ts holdWrite)
 *   leader  `needs_leader` with a reason, the caller's final answer (local-calls.ts awayReply marks
 *           it `detail.final`): the daemon never answers it with its own offline code, which did
 *           no more for any of these ops. It goes on only while the Mac answers again or the
 *           companion leads (follower-gateway-core.ts), and tests/replica/away-final.test.ts
 *           holds every `leader` row to it
 *
 * `by` names the module that answers a write here (or refuses it with its own reason) when the
 * route's row alone does not say it. `cannotHold` says why a `leader` write cannot be held for the
 * leader instead (AWAY_CANNOT_HOLD): tests/replica/away-hold-ratchet.test.ts asks it of every new
 * leader write row. One row per op in the registry (src/ops), checked by
 * tests/replica/away-op-decisions.test.ts: an op with no row, a stale row, or a row the route
 * table contradicts fails it. tools.list and walnut_status read it (capability-router.ts,
 * away-reads.ts) to tell a caller what answers here.
 */

export type AwayOpAnswer = 'host' | 'held' | 'leader'

/** Why a write the leader answers while away cannot be held for it and run when it is back. */
export const AWAY_CANNOT_HOLD = {
  /** The caller needs what it answers now (an id, a result, a yes or no) to go on. */
  answer_needed: 'the caller needs its answer now to go on',
  /** It acts on the world now (a command, a stop, a send through a host); run later it would act at the wrong time. */
  acts_now: 'it acts now, and run later it would act at the wrong time',
  /** It changes state only the leader holds whole, judged against what the leader has then. */
  leader_state: 'it changes state only the leader holds, judged against what it has then',
} as const
export type AwayCannotHold = keyof typeof AWAY_CANNOT_HOLD

export interface AwayOpDecision { answer: AwayOpAnswer; why: string; by?: string; cannotHold?: AwayCannotHold }

const read = (why = 'a read on this replica\'s copies (the route table\'s read default)'): AwayOpDecision => ({ answer: 'host', why })
const host = (why: string, by?: string): AwayOpDecision => ({ answer: 'host', why, ...(by ? { by } : {}) })
const leader = (why: string, by?: string): AwayOpDecision => ({ answer: 'leader', why, ...(by ? { by } : {}) })
const held = (why: string, by: string): AwayOpDecision => ({ answer: 'held', why, by })
/** The why of a session's write of its own work a route has no away row for (offline-host-core.ts HELD_WHEN, held-own-task). */
const OWN_HELD = 'its route has no away row for any task (needs_leader): held whole on this host and run by the leader once it is back, as the session that made it; its reads still need the leader'
/** What a `host` row adds when its kept-local refusal is held (HELD_WHEN `kept_local`). */
const KEPT_LOCAL_HELD = '; one by a task kept local on the Mac is refused here and held whole on this host, run by the leader once it is back'
/**
 * What a close op's row adds: a session's close of its OWN task is held whole by the daemon before
 * anything here or on the companion could take it (offline-host-core.ts holdOwnClose, Mac drains
 * `held-close`), and the leader runs it as that session with every check of the online close.
 */
const OWN_CLOSE_HELD = '; a session\'s close of its own task is held whole on this host and run by the leader once it is back, as that session, with every check of the online close (offline-host-core.ts holdOwnClose; which calls close a task: ops/close-call.ts)'
/** What a held whole-text replace adds (offline-merge/held-replace.ts). */
const NEWER_WINS = '; a whole-text replace whose target changed on the leader after the call is not applied: the newer change wins and the session is told'
/** A write route with no away row: route-table.ts answers needs_leader. */
const macWrite = (what: string): AwayOpDecision => leader(`${what} is the leader's to write; its route has no away row (needs_leader)`)
/** macWrite for an approval's wait, consume and cancel: the store that made the ask answers them (LED_ASK below). */
const ledAskWrite = (what: string): AwayOpDecision => { const d = macWrite(what); return { ...d, why: `${d.why}${LED_ASK}` } }

/**
 * What an approvals asker row adds: this server's refusal is final and unchanged, and the daemon
 * relays it to a cloud companion that leads this host. A companion that keeps led asks
 * (core/approvals/led-asks.ts, core/leader/led-asks-gateway.ts) makes the ask in its own store and
 * serves its wait, consume and cancel; one that takes nothing leaves this row's answer standing.
 */
const LED_ASK = '; a cloud companion that leads this host and keeps led asks takes it instead (core/leader/led-asks-gateway.ts), and when it takes nothing this answer stands'

/** An op only a session on the Mac may run: the follower answers it as the leader does, with the refusal. */
const LOCAL_ONLY = 'refused for a session off the Mac, here as on the leader (the op is localHostGateway: ops/executor.ts originRefusal)'

const CALLS = 'src/replica/away-calls.ts'
const TRIGGERS = 'src/replica/away-triggers.ts'
const SENDS = 'src/replica/away-sends.ts'
const STARTS = 'src/replica/away-starts.ts'
const WRITES = 'src/replica/away-writes.ts'
const NOTES = 'src/replica/away-notes.ts'
const HELD = 'src/providers/offline-host-core.ts'

export const AWAY_OP_DECISIONS: Readonly<Record<string, AwayOpDecision>> = {
  // ── tasks ──
  task_list: read('the task copy with this host\'s journal folded over it, tasks made here included (away-reads.ts)'),
  task_get: read('the task copy folded with this host\'s journal; a task made here answers from the overlay with its session (away-reads.ts)'),
  task_get_bulk: read('each projected row folded with this host\'s journal; a task made here is projected, not "not found" (away-reads.ts)'),
  task_create: { ...host('journaled as task-create (and started here when it asks to); a `need` placement asks the fleet, which needs the leader; one under a task kept local on the Mac is refused here and not held', WRITES), cannotHold: 'answer_needed' },
  task_update: host(`queueable fields journaled as task-fields, checked by the leader's field rules; a \`report\` line or another field needs the leader${OWN_CLOSE_HELD} (phase COMPLETE)`, WRITES),
  task_update_bulk: host(`each row as task_update: journaled as task-fields${OWN_CLOSE_HELD}: its own row, the others as before`, WRITES),
  task_complete: host(`journaled as task-fields (phase COMPLETE)${OWN_CLOSE_HELD}`, WRITES),
  task_complete_bulk: host(`each row as task_complete: journaled as task-fields${OWN_CLOSE_HELD}: its own row, the others as before`, WRITES),
  task_note_write: host('a replace (the default) is the note field, journaled as task-fields; an append needs the leader (task_writes_need_mac)', WRITES),
  task_report_set: macWrite('The status line'),
  task_not_done_settle: macWrite('A not-done settle'),
  task_ask_answer_withdraw: macWrite('Withdrawing an answer'),
  task_merge: leader('merging tasks rewrites both rows and their sessions: task_writes_need_mac'),
  task_delete: leader('a delete is the leader\'s: task_writes_need_mac'),
  task_pin_set: host('a pin or unpin is a Focus write journaled for the leader', WRITES),
  task_focus_tier_set: host('a tier change journaled as task-move', WRITES),
  task_move: macWrite('Moving a task to another project or folder'),
  task_start: host('a task made on this host while away starts here from the leader\'s template; a task made on the leader, a resume or another host needs the leader', STARTS),
  task_start_check: host('the start-mode ceiling with this replica\'s own reading of the caller (awayStartCaller); writes nothing and says nothing of whether one task can start here', 'src/replica/start-ceiling.ts'),
  task_stop: macWrite('Stopping a task\'s session or start queue'),
  task_restart: macWrite('Restarting a session'),
  task_switch_engine: macWrite('Switching a task\'s engine'),
  task_session_set: macWrite('Changing a running session\'s model or effort'),
  task_transfer: macWrite('A transfer to another Walnut'),
  transfer_get: read('this server\'s own transfer jobs; a transfer starts only on the leader (task_transfer), so one it runs reads transfer_not_found here until it is back'),
  task_watch: held(`A watch on a task: ${OWN_HELD}`, HELD),
  task_make_local: macWrite('Making a synced task local'),
  task_sync_to_project: macWrite('Syncing a task to its project\'s provider'),
  task_history: read('the task\'s conversation: a session on this host is read here (self-host.ts, host-history.ts), one elsewhere needs the leader'),
  task_sessions: read('the sessions copy; a task made here lists its sessions here (away-reads.ts)'),
  task_dir: read(),
  tag_display_list: read(),
  tag_display_set: macWrite('Tag display settings'),
  team_stop: macWrite('Stopping a team'),
  team_resume: macWrite('Resuming a team'),

  // ── messages and requests ──
  task_send: host('a send to a session running here, a reply asked for or not, and an in_reply_to answer are delivered here; a target not running here is held for the leader', SENDS),
  session_send: host('as task_send (deprecated name)', SENDS),
  session_start: host('as task_start (deprecated name)', STARTS),
  request_get: read('the requests copy with the requests this host opened or settled alone folded over it (away-requests.ts)'),
  open_items: read('the caller\'s task, its subtasks, and its open requests both ways: the requests copy plus this host\'s own (away-requests.ts)'),
  message_send_now: macWrite('Sending a queued message now'),
  op_result: read('this server\'s own record of an op call it ran (op-calls.ts)'),

  // ── sessions and status ──
  session_list: read('the sessions copy plus the sessions this host started alone, this host\'s with their state now (away-read-folds.ts)'),
  session_transcript: read('a session on this host is read here; one elsewhere needs the leader (session_on_mac)'),
  walnut_status: host('this replica\'s status, saying the leader is away, what waits for it and what answers here', 'src/replica/away-read-folds.ts'),
  app_state: read(),
  status_check: read(),
  search: read('the search copy this host keeps, with the tasks made here that match first (away-read-folds.ts)'),

  // ── memory, notes, skills ──
  memory_read: read(),
  memory_write: macWrite('The user\'s memory'),
  agent_memory_read: read(),
  agent_memory_write: host('an append to MEMORY.md is journaled as agent-memory, a named file is held for the leader; a replace needs the leader. For a task kept local on the Mac an append and a named file are held whole on this host, run by the leader once it is back; a replace is not (run hours later it would replace a file the session could not read meanwhile): refused here', CALLS),
  agent_skill_read: read(),
  agent_skill_write: held(`A skill file: ${OWN_HELD}${NEWER_WINS}; a call that writes nothing (its name alone) is not held`, HELD),
  brief_read: read(),
  brief_write: held(`A Brief: ${OWN_HELD}${NEWER_WINS}`, HELD),
  note_read: read('the notes this host keeps (notes-source.ts)'),
  note_write: host('journaled as a note record (note-write rows)', NOTES),
  note_edit: host('journaled as a note record (note-write rows)', NOTES),
  note_attach: leader('an attachment needs the leader: note_changes_need_mac'),
  note_search: read('the notes this host keeps'),
  skill_read: read(),

  // ── projects and folders ──
  project_list: read(),
  project_create: macWrite('A new project'),
  project_delete: macWrite('Deleting a project'),
  project_metadata_get: read(),
  project_metadata_update: macWrite('Project settings'),
  project_tracking_get: read(),
  project_tracking_ensure: host('a project whose tracking note is recorded: its note is read here, or written as a note record (note-write) when missing; one with no recorded note needs the leader to record it (project metadata: project_writes_need_mac)'),
  project_make_local: macWrite('Making a project local'),
  folder_list: read(),
  folder_create: { ...leader('a new folder needs the leader: task_writes_need_mac'), cannotHold: 'answer_needed' },
  folder_move: leader('moving a folder needs the leader: task_writes_need_mac'),
  folder_add_tasks: leader('filing tasks into a folder needs the leader: task_writes_need_mac'),

  // ── boards ──
  board_get: read('the Board copy with this host\'s journaled Board writes applied (away-reads.ts overlayBoard)'),
  board_set: host(`journaled as a board record, checked against the Board shown here${KEPT_LOCAL_HELD}${NEWER_WINS}`, WRITES),
  board_edit: host(`journaled as a board record, checked against the Board shown here${KEPT_LOCAL_HELD}`, WRITES),
  board_post: host(`journaled as a board record under a post id minted here${KEPT_LOCAL_HELD}`, WRITES),
  board_project_set: host(`journaled as a board record${KEPT_LOCAL_HELD}`, WRITES),
  board_post_delete: held(`Deleting a Board post: ${OWN_HELD}`, HELD),
  board_remind: held(`A Board reminder: ${OWN_HELD}`, HELD),
  board_lanes_set: held(`A Board's lanes: ${OWN_HELD}`, HELD),
  board_card_set: held(`A Board card: ${OWN_HELD}`, HELD),

  // ── org and threads ──
  org_get: read(),
  org_send: leader('a letter to a node goes through the leader\'s org contact route (needs_leader)'),
  org_vp_set: macWrite('An org VP'),
  org_node_create: macWrite('A new org node'),
  org_node_edit: macWrite('An org node'),
  org_avatar_set: macWrite('An avatar'),
  org_duty_set: macWrite('A node\'s duty'),
  org_report: held(`An org report sent or scheduled: ${OWN_HELD}; a report built only to read, or scheduled at a clock time of the leader's ("08:00"), is not held and needs the leader; a relative time is made the call's`, HELD),
  org_pin: macWrite('An org pin'),
  org_rules: leader('ORG rules live in the leader\'s artifacts folder, which no replica copies: an empty answer here would look real (org_rules_need_leader)'),
  org_rule_write: { ...macWrite('An ORG rule or memory'), cannotHold: 'leader_state' },
  thread_list: read(),
  thread_get: read(),
  thread_create: held(`A new thread: ${OWN_HELD}; its id is the leader's to give`, HELD),
  thread_update: held(`A thread: ${OWN_HELD}`, HELD),
  thread_split: held(`Splitting a thread: ${OWN_HELD}; the new thread's id is the leader's to give`, HELD),
  thread_file: held(`Filing a thread: ${OWN_HELD}; the words keep the call's time (\`at\`)`, HELD),
  thread_move: held(`Moving a thread: ${OWN_HELD}`, HELD),
  thread_parent: held(`Naming a parent over threads: ${OWN_HELD}`, HELD),
  thread_compact: { ...leader('Compact writes the threads, kept on the leader only: its route answers needs_leader on a replica; with no answer Walnut combines them itself once it is back'), cannotHold: 'leader_state' },
  thread_audit: leader('the thread check\'s counts and runs live with the threads, on the leader only (needs_leader)'),
  thread_benchmark: { ...leader('the Threads benchmark\'s rows are counted from the threads, on the leader only (needs_leader)'), cannotHold: 'answer_needed' },
  topic_list: read(),
  topic_read: read(),
  topic_create: macWrite('A new topic'),
  topic_post: macWrite('A topic post'),
  topic_members: macWrite('Topic members'),
  topic_close: macWrite('Closing a topic'),
  topic_mail: macWrite('A topic mail'),
  router_context: leader('routing is kept on the leader: its route answers not_supported_cloud on every follower', 'src/web/routes/router-v1.ts'),
  router_create: macWrite('A router'),
  router_update: macWrite('A router'),
  router_list_self: macWrite('A router\'s links'),
  router_route: macWrite('Routing a message'),
  feature_node_connections: read(),

  // ── inbox and triage ──
  human_inbox_send: host('a letter checked by the leader\'s letter rules, journaled as a letter record with its body as a blob', CALLS),
  human_inbox_reply: macWrite('A reply in a letter\'s thread'),
  human_inbox_list: read('the inbox copy, as the leader last shipped it to this replica'),
  human_inbox_get: read('the inbox copy and its bodies'),
  human_inbox_mark: macWrite('A letter\'s state'),
  human_inbox_answer: macWrite('An answer to a letter'),
  triage_rule_list: read(),
  triage_rule_set: macWrite('A triage rule'),
  triage_rule_delete: macWrite('Deleting a triage rule'),
  triage_route: macWrite('Routing by a triage rule'),

  // ── triggers ──
  trigger_list: host('the routines copy with this host\'s own triggers over it (follower.triggers)', TRIGGERS),
  trigger_create: host('validated by the leader\'s rules, armed here at once and journaled as the op record the leader replays; one by a task kept local on the Mac is refused here and held whole on this host, armed by the leader once it is back', TRIGGERS),
  trigger_test: host('the check run once on this host (follower.trigger.test)', TRIGGERS),
  trigger_pause: host('a trigger this host runs: paused here and journaled', TRIGGERS),
  trigger_resume: host('a trigger paused here: resumed and journaled', TRIGGERS),
  trigger_delete: host('a trigger this host runs: removed here and journaled', TRIGGERS),
  trigger_update: host('a trigger this host runs or holds in its copy: merged onto the copy\'s whole row with the leader\'s merge, armed here and journaled as the fields it changed; a host move, a template, the task it wakes or a prompt over 32 KB needs the leader for that field', 'src/replica/away-trigger-update.ts'),
  trigger_templates: read(),
  trigger_template_check: macWrite('A template check'),

  // ── health, places, time ──
  health_status: host(LOCAL_ONLY),
  health_sleep: host(LOCAL_ONLY),
  health_daily: host(LOCAL_ONLY),
  health_series: host(LOCAL_ONLY),
  health_samples: host(LOCAL_ONLY),
  health_recordings: host(LOCAL_ONLY),
  day_review: host(LOCAL_ONLY),
  health_monitor: leader('the health monitor runs on the leader only: its route answers not_running on every follower', 'src/web/routes/health-monitor-v1.ts'),
  health_alarm_set: macWrite('A health alarm'),
  usage_watch: held('real use is counted by the leader\'s server only (its route has no away row): a write (set, exempt, drop, ship) is held whole on this host and run by the leader once it is back; a read (get, list, report, errors, help, probe) needs the leader', HELD),
  health_monitor_settings: macWrite('Health monitor settings'),
  places_status: host(LOCAL_ONLY),
  places_visits: host(LOCAL_ONLY),
  places_label_set: macWrite('A place label'),
  time_summary: leader('time tracking is the leader\'s: its route answers not_supported_cloud on every follower', 'src/web/routes/time.ts'),
  time_report: leader('time tracking is the leader\'s: its route answers not_supported_cloud on every follower', 'src/web/routes/time-report.ts'),
  time_timeline: host(LOCAL_ONLY),
  time_work_hours_set: macWrite('Work hours'),
  time_meeting_attendance_set: macWrite('Meeting attendance'),
  time_meetings_ignore_set: macWrite('Ignored meetings'),

  // ── plugins, MCP, hints ──
  plugin_settings: read('the config copy (plugins themselves run on the leader)'),
  plugin_settings_set: macWrite('Plugin settings'),
  mcp_servers: read('this replica\'s view of the MCP servers (the route default); not checked against the leader\'s'),
  mcp_tools: read('this replica\'s view of the MCP servers (the route default); not checked against the leader\'s'),
  mcp_read: macWrite('An MCP resource read (a POST)'),
  mcp_call: macWrite('An MCP tool call'),
  hint_list: read(),
  hint_set: macWrite('A hint'),
  hint_reset: macWrite('A hint'),
  workspace_providers: read(),
  link_check: host('runs in this server\'s own process: no route'),
  reply_language_check: read('the config copy: the reply-language setting and the experiment switch'),
  api: host(`any route: answered by that route's own row here (reads on the copies; a write without an away row needs the leader)${OWN_CLOSE_HELD} (a complete route, a PATCH to COMPLETE)`),

  // ── hosts, exec, copies ──
  host_list: leader('the fleet is the leader\'s: fleet_needs_mac'),
  host_get: leader('the fleet is the leader\'s: fleet_needs_mac'),
  host_load: leader('the fleet is the leader\'s: fleet_needs_mac'),
  host_profile_get: read(),
  host_exec: leader('a command on a host goes through the leader: host_exec_needs_mac'),
  host_exec_read: leader('a command on a host goes through the leader: host_exec_needs_mac'),
  host_exec_list: leader('a command on a host goes through the leader: host_exec_needs_mac'),
  host_exec_stop: leader('a command on a host goes through the leader: host_exec_needs_mac'),
  host_exec_pinned: macWrite('A pinned host command'),
  host_mcp_list: leader('MCP on a host goes through the leader: its route answers leader_only on every follower', 'src/web/routes/host-exec-v1.ts'),
  host_mcp_tools: leader('MCP on a host goes through the leader: its route answers leader_only on every follower', 'src/web/routes/host-exec-v1.ts'),
  host_mcp_result: leader('MCP on a host goes through the leader: its route answers leader_only on every follower', 'src/web/routes/host-exec-v1.ts'),
  host_mcp_call: macWrite('An MCP call on a host'),
  host_http: macWrite('An HTTP call through a host'),
  host_copy: leader('a copy between hosts goes through the leader: host_copy_needs_mac'),
  host_copy_result: leader('a copy between hosts goes through the leader: host_copy_needs_mac'),
  host_daemon_update: leader('a Walnut update of a host goes through the leader: host_exec_needs_mac'),
  host_bridge_token_rotate: leader('a machine token is minted by the leader: its route answers leader_only on every follower', 'src/web/routes/host-exec-v1.ts'),

  // ── secrets, approvals, vault, browser ──
  secret_list: leader('secrets are the leader\'s: secrets_need_mac'),
  approval_list: leader('approvals are kept on the leader: its route answers leader_only on every follower', 'src/web/routes/approvals-v1.ts'),
  approval_request: held(`An approval request: approvals are kept on the leader (needs_leader). One whose asking process this host\'s Walnut server saw inside its session is kept on this host as a note of the step, never as the ask (no detail, no proof); once the leader is back it tells that session to take the step again, and the approval is asked then (offline-handover.ts keepAwayAsk). Any other caller needs the leader. The note is written only when nobody took the ask${LED_ASK}`, HELD),
  approval_wait: { ...ledAskWrite('Waiting on an approval'), cannotHold: 'answer_needed' },
  approval_consume: { ...ledAskWrite('Using an approval'), cannotHold: 'answer_needed' },
  approval_cancel: { ...ledAskWrite('Cancelling an approval'), cannotHold: 'acts_now' },
  password_list: leader('the vault is the leader\'s: its route answers vault_not_here on every follower', 'src/web/routes/vault-agent-v1.ts'),
  password_use: macWrite('Using a password'),
  password_wait: macWrite('Waiting on a password'),
  password_cancel: macWrite('Cancelling a password use'),
  password_trash: macWrite('Moving a password to the trash'),
  password_save: macWrite('Saving a password'),
  password_bitwarden_ask: macWrite('Asking to turn on Bitwarden sign-in while locked'),
  password_sync_bitwarden: macWrite('A vault sync'),
  locked_note_ask: macWrite('A locked-note ask'),
  locked_note_wait: macWrite('Waiting on a locked note'),
  locked_note_save: macWrite('A locked-note save'),
  locked_note_cancel: macWrite('Cancelling a locked-note ask'),
  browser: macWrite('A browser action'),
  browser_status: read(),
  security_alert_check: leader('the browser runs on the leader: its route answers unavailable (503) on every follower', 'src/web/routes/browser-v1.ts'),

  // ── subagents ──
  subagent_run: macWrite('A subagent run'),
  subagent_send: macWrite('A message to a subagent'),
  subagent_read: leader('subagents run through the leader: its route answers leader_only on every follower', 'src/web/routes/subagents-v1.ts'),
  subagent_stop: macWrite('Stopping a subagent'),
  op_card_record: macWrite('An op card record (deprecated)'),
}

/** The ops a host's follower answers itself while the leader is away (`host` rows). */
export function opsAnsweredHere(): string[] {
  return Object.entries(AWAY_OP_DECISIONS).filter(([, d]) => d.answer === 'host').map(([name]) => name)
}

/**
 * The ops held whole for the leader while it is away (`held` rows): their writes are kept and run
 * once it is back, their reads still need it, so none is answered here (2026-12-08: walnut_status
 * listed usage_watch as answered here, though its reads answered needs_leader).
 */
export function opsHeldForLeader(): string[] {
  return Object.entries(AWAY_OP_DECISIONS).filter(([, d]) => d.answer === 'held').map(([name]) => name)
}
