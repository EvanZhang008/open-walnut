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
 * leader write row. `companion` says, for every `leader` and `held` row, what the cloud companion
 * does with the call when it leads (AwayCompanionDecision below; tests/replica/away-companion-class.test.ts
 * holds it to the companion's gateway, the daemon's hold and its bridge). `companionPart` says the same
 * for the calls of a `host` row this server still refuses finally for want of a leader (a `report`
 * line of task_update, a note's append): the guard finds those rows from the code (a route of the op
 * that needs the leader, one whose own handler refuses on every replica, one answered here only for a
 * session of this host, a `by` module that answers needs_leader, a write whose routes it cannot list).
 * One row per op in the registry (src/ops), checked by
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

/**
 * What the cloud companion does, when it leads this host, with a call this host's server answers
 * `leader` or `held` for (the daemon relays a final needs_leader to it, follower-gateway-core.ts
 * askElsewhere):
 *
 *   answers   its gateway takes the op (core/leader/backup-gateway.ts gatewayTakes) and answers it.
 *             `taskContent`: whether that answer carries a task's content back to the host; never
 *             for an op whose call about a task the Mac keeps local can reach the companion, unless
 *             the companion itself takes nothing for such a call (core/leader/companion-field-calls.ts)
 *   held      its gateway takes nothing; its "took nothing" ends in this host's hold for the Mac
 *             (offline-host-core.ts HELD_WHEN `nothing_took`), which the Mac replays (offline-handover.ts
 *             HELD_OPS). A call about a kept-local task is held without ever reaching the companion
 *   refused   its gateway takes nothing and the host's refusal stands, for the reason given.
 *             `onHost`: the host answers it at once and never relays the call (away-host-answers-core.ts
 *             HOST_ACTS_OPS: the companion never acts on a host). The other refusals are still
 *             relayed: a newer companion may take them, and the companion's own list decides
 *   daemon    never reaches the companion: while it leads, this host's process manager answers the
 *             call itself before this server sees it (away-host-answers-core.ts CARD_RECORD_OP)
 */
export type AwayCompanionAnswer = 'answers' | 'held' | 'refused' | 'daemon'
export interface AwayCompanionDecision { answer: AwayCompanionAnswer; why: string; taskContent?: boolean; onHost?: true }

export interface AwayOpDecision {
  answer: AwayOpAnswer; why: string; by?: string; cannotHold?: AwayCannotHold; companion?: AwayCompanionDecision
  /** A `host` row's calls this server refuses finally for want of a leader: what the companion does with them. */
  companionPart?: AwayCompanionDecision
}

const companionAnswers = (why: string, taskContent: boolean): AwayCompanionDecision => ({ answer: 'answers', why, taskContent })
const companionRefuses = (why: string): AwayCompanionDecision => ({ answer: 'refused', why })

/** Its own view of the fleet (core/hosts/companion-fleet.ts): each host's link to it, said as that view. */
const C_FLEET = companionAnswers('its own view of the fleet (core/hosts/companion-fleet.ts): whether each host is linked to it now, each card marked as that view, nothing it cannot read said as a fact, the Mac left out', false)
/** An approval's ask, wait, consume and cancel (LED_ASK below). */
const C_LED_ASK = companionAnswers('a companion that keeps led asks makes the ask in its own store and serves its wait, consume and cancel (core/leader/led-asks-gateway.ts); its answer is the ask\'s id and state, never a task\'s content; one that takes nothing leaves this host\'s answer', false)
/**
 * A task's watch or a node's Brief, written on the companion's exact copy of the tasks with the route's
 * own checks, while the Mac said it merges the field (core/leader/companion-field-calls.ts).
 */
const companionTaskField = (what: string): AwayCompanionDecision => companionAnswers(
  `a companion whose Mac said it merges the field (offline-merge/companion-task-fields.ts) writes ${what} on its exact copy of the tasks `
  + 'with the route\'s own checks, and the Mac merges it by field once it is back, a change it made meanwhile winning when newer. '
  + 'Its answer is the route\'s receipt for the tasks the call names (task content); a call naming a task kept off the hosts, or '
  + 'from a session whose own task it cannot tell, takes nothing (core/leader/companion-field-calls.ts), and so does every call '
  + 'with an older Mac: this host then holds it for the Mac as before', true)
const C_HOLDS: AwayCompanionDecision = { answer: 'held', why: 'the companion takes none of it (core/leader/backup-gateway.ts gatewayTakes): its "took nothing" ends in this host\'s hold for the Mac (offline-host-core.ts HELD_WHEN nothing_took), which the Mac replays once it is back; a call about a task the Mac keeps local is held without reaching the companion' }
const C_MAC_STORE = companionRefuses('the Mac\'s alone: the companion keeps no copy it answers or writes this from, so it takes nothing and this host\'s answer stands')
const C_TASK_SHAPE = companionRefuses('the companion writes only new tasks and task fields (task_create, task_update, task_complete): this changes the shape of the Mac\'s tasks, folders or projects, which only the Mac judges against what it holds')
const C_SESSIONS = companionRefuses('the companion runs no sessions: it cannot stop, restart or change one, nor run a subagent')
const C_MAC_ONLY = companionRefuses('only the Mac has what it needs (its vault, browser, health, time tracking, plugins or MCP servers): the companion has nothing to answer it from')
const C_HOST_LINKS = companionRefuses('it needs the Mac\'s own link to each host (placement and an update read each host\'s own Walnut server; a machine token is minted by the Mac): the companion holds none')
const C_HOST_ACTS: AwayCompanionDecision = {
  answer: 'refused', onHost: true,
  why: 'the companion never runs commands, copies files or reaches MCP servers or HTTP on a host: a host\'s bridge allowlist (BRIDGE_ALLOWED_COMMANDS) has no exec and no file write, on purpose. This host refuses it at once and never relays it: it runs once the Mac answers (away-host-answers-core.ts)',
}

/** A chat card's record (op_card_record): the process manager answers it while the companion leads. */
const C_CARD_RECORD: AwayCompanionDecision = {
  answer: 'daemon',
  why: 'while the cloud companion leads, this host\'s process manager answers it at once with success and `kept: false` (nothing recorded, the card shows no words for that call), never relayed to the companion nor asked of this server, so the CLI does not wait on it (away-host-answers-core.ts awayCardRecordAnswer)',
}

/**
 * What the companion does with the calls of a `host` row this server refuses finally for want of a
 * leader (`companionPart`). The whole call is relayed, never only its part.
 */
/** note_write and note_edit from a host that keeps no copy of the notes: the companion's copy takes them. */
const P_NOTE = companionAnswers('a note this host keeps no copy of (its notes are off, or that note is left out): its gateway takes the op (LEADER_OPS) and its notes route journals the change against its own copy, which the Mac merges once it is back (replica/companion-note-writes.ts). A note the companion does not keep either takes nothing, and this host\'s refusal stands', false)
/** task_update, task_complete and their bulk forms: its gateway takes them (LEADER_OPS). */
const P_TASK_FIELDS = companionAnswers('its gateway takes the op (LEADER_OPS) and runs the whole call on its own copy of the tasks with the route\'s own checks; what it cannot write there either it refuses, and that refusal is the caller\'s. Its answer is the route\'s receipt for the tasks the call names (task content); a call about a task the Mac keeps local is refused on this host and never reaches it, and a session\'s close of its own task is held on this host first', true)
const P_CREATE = companionAnswers('its gateway takes a create (LEADER_OPS) and runs the whole call on its own copy with the route\'s own checks, the host a `@tag` asks for included; its answer is the new task\'s receipt and where it was placed (task content), and a start it asks for is kept for the Mac (core/leader/start-kept.ts). A create under a task the Mac keeps local is refused on this host and never reaches it', true)
const P_START = companionAnswers('its gateway routes a start itself (ROUTED_OPS, backup-gateway.ts startWhileAway): it runs no sessions, so a start of a task it made meanwhile is kept for the Mac (core/leader/start-kept.ts) and any other is refused as waiting for the Mac, its words naming the task by its title (task content)', true)
const P_SEND = companionAnswers('its gateway delivers a plain note to a session on another host itself (ROUTED_OPS, backup-gateway.ts routeSend), its answer naming the target task by its title (task content); a message it cannot deliver (a field only the Mac\'s send route keeps, no session running) takes nothing, and this host holds it for the Mac (HELD_WHEN nothing_took). A message to a task the Mac keeps local is held on this host and never reaches it', true)
/** A part the companion takes nothing of and the daemon does not hold: this host's refusal stands. */
const partRefused = (what: string): AwayCompanionDecision => companionRefuses(`${what}: the companion takes none of it (core/leader/backup-gateway.ts gatewayTakes) and this host does not hold it (offline-host-core.ts HELD_WHEN), so this host's refusal stands`)
const P_BOARD = 'a Board write this host refuses for want of the Mac (one by a task kept local is held on this host and never reaches the companion)'
const P_TRIGGER = partRefused('a trigger call this host cannot answer (a task it does not hold, a check started through the Mac, a host whose Walnut server is older)')

const read = (why = 'a read on this replica\'s copies (the route table\'s read default)'): AwayOpDecision => ({ answer: 'host', why })
const host = (why: string, by?: string, companionPart?: AwayCompanionDecision): AwayOpDecision => ({ answer: 'host', why, ...(by ? { by } : {}), ...(companionPart ? { companionPart } : {}) })
const leader = (why: string, companion: AwayCompanionDecision, by?: string): AwayOpDecision => ({ answer: 'leader', why, companion, ...(by ? { by } : {}) })
const held = (why: string, by: string, companion: AwayCompanionDecision): AwayOpDecision => ({ answer: 'held', why, by, companion })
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
const macWrite = (what: string, companion: AwayCompanionDecision): AwayOpDecision => leader(`${what} is the leader's to write; its route has no away row (needs_leader)`, companion)
/** macWrite for an approval's wait, consume and cancel: the store that made the ask answers them (LED_ASK below). */
const ledAskWrite = (what: string, companion: AwayCompanionDecision): AwayOpDecision => { const d = macWrite(what, companion); return { ...d, why: `${d.why}${LED_ASK}` } }

/**
 * What an approvals asker row adds: this server's refusal is final and unchanged, and the daemon
 * relays it to a cloud companion that leads this host. A companion that keeps led asks
 * (core/approvals/led-asks.ts, core/leader/led-asks-gateway.ts) makes the ask in its own store and
 * serves its wait, consume and cancel; one that takes nothing leaves this row's answer standing.
 */
const LED_ASK = '; a cloud companion that leads this host and keeps led asks takes it instead (core/leader/led-asks-gateway.ts), and when it takes nothing this answer stands'

/** Threads are the leader's records; a host keeps a copy of those of the tasks that live on it (core/replication/kinds/threads.ts). */
const THREADS_COPY = 'the Threads of a task that runs on this host, or is under one that does, from this host\'s copy (web/routes/threads-copy-read.ts; the answer says it is a copy and as of when); any other task\'s need the leader (threads_need_leader)'
const THREADS_READ = 'src/web/routes/threads-copy-read.ts'
const P_THREADS = companionAnswers('only for a session on the companion\'s own machine, from its copy of the Threads of the tasks that run there (core/leader/backup-gateway.ts BOX_THREAD_READS): the copy holds none of a task kept off that machine. Any other host\'s call takes nothing there, and this host\'s refusal stands (threads_need_leader)', true)
/** A conversation is read on the host its session runs on. */
const P_SESSION_ELSEWHERE = partRefused('the conversation of a session that runs elsewhere (session_on_mac: it is on that host, and no copy of the leader\'s holds it)')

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
  task_create: { ...host('journaled as task-create (and started here when it asks to), `local` and `idempotency_key` with it (away-create-fields.ts says it field by field); a `need` placement asks the fleet, which needs the leader; one under a task kept local on the Mac is refused here and not held', WRITES, P_CREATE), cannotHold: 'answer_needed' },
  task_update: host(`queueable fields journaled as task-fields, checked by the leader's field rules; a \`report\` line or another field needs the leader${OWN_CLOSE_HELD} (phase COMPLETE)`, WRITES, P_TASK_FIELDS),
  task_update_bulk: host(`each row as task_update: journaled as task-fields${OWN_CLOSE_HELD}: its own row, the others as before`, WRITES, P_TASK_FIELDS),
  task_complete: host(`journaled as task-fields (phase COMPLETE)${OWN_CLOSE_HELD}`, WRITES, P_TASK_FIELDS),
  task_complete_bulk: host(`each row as task_complete: journaled as task-fields${OWN_CLOSE_HELD}: its own row, the others as before`, WRITES, P_TASK_FIELDS),
  task_note_write: host('a replace (the default) is the note field, journaled as task-fields; an append needs the leader (task_writes_need_mac): held whole on this host and run by the leader once it is back, as the session that made it (an added entry overwrites nothing; it says when the session wrote it, as the leader dates it at its replay)', WRITES, {
    answer: 'held',
    why: 'an append this host refuses goes to the companion, which takes none of it (core/leader/backup-gateway.ts gatewayTakes); its "took nothing", like nobody leading, ends in this host\'s hold for the Mac (offline-host-core.ts HELD_WHEN held-own-task), which replays it once as the session that made it. A replace this host refuses (its content carries the kept entries\' header) is not held: run later it would replace words the session could not read meanwhile',
  }),
  task_report_set: macWrite('The status line', C_MAC_STORE),
  task_not_done_settle: macWrite('A not-done settle', C_MAC_STORE),
  task_ask_answer_withdraw: macWrite('Withdrawing an answer', C_MAC_STORE),
  task_merge: leader('merging tasks rewrites both rows and their sessions: task_writes_need_mac', C_TASK_SHAPE),
  task_delete: leader('a delete is the leader\'s: task_writes_need_mac', C_TASK_SHAPE),
  task_pin_set: host('a pin or unpin is a Focus write journaled for the leader', WRITES, partRefused('a Focus write this host cannot journal')),
  task_focus_tier_set: host('a tier change journaled as task-move', WRITES, partRefused('a Focus change this host cannot journal (more than one task moved at once)')),
  task_move: macWrite('Moving a task to another project or folder', C_TASK_SHAPE),
  task_start: host('a task made on this host while away starts here from the leader\'s template; a task made on the leader, a resume or another host needs the leader', STARTS, P_START),
  task_start_check: host('the start-mode ceiling with this replica\'s own reading of the caller (awayStartCaller), and whether a task made here now would start here (start-core.ts noStartHere); writes nothing and says nothing of whether one given task can', 'src/replica/start-ceiling.ts'),
  task_stop: host('a session that runs on this host is ended by this host\'s own process manager, noted for the leader under the stop\'s own id; one that runs elsewhere, and a queued start, need the leader', 'src/replica/away-stops.ts', partRefused('a stop of a session on another machine, or of a start still queued at the leader')),
  task_restart: macWrite('Restarting a session', C_SESSIONS),
  task_switch_engine: macWrite('Switching a task\'s engine', C_SESSIONS),
  task_session_set: macWrite('Changing a running session\'s model or effort', C_SESSIONS),
  task_transfer: macWrite('A transfer to another Walnut', C_TASK_SHAPE),
  transfer_get: read('this server\'s own transfer jobs; a transfer starts only on the leader (task_transfer), so one it runs reads transfer_not_found here until it is back'),
  task_watch: held(`A watch on a task: ${OWN_HELD}`, HELD, companionTaskField('the watch (its clock runs on the Mac alone, so it acts once the Mac is back, as its answer says)')),
  task_make_local: macWrite('Making a synced task local', C_TASK_SHAPE),
  task_sync_to_project: macWrite('Syncing a task to its project\'s provider', C_TASK_SHAPE),
  task_history: host('the task\'s conversation: a session on this host is read here (self-host.ts, host-history.ts), one elsewhere needs the leader (session_on_mac)', undefined, P_SESSION_ELSEWHERE),
  task_sessions: read('the sessions copy; a task made here lists its sessions here (away-reads.ts)'),
  task_dir: read(),
  tag_display_list: read(),
  tag_display_set: macWrite('Tag display settings', C_MAC_STORE),
  team_stop: macWrite('Stopping a team', C_SESSIONS),
  team_resume: macWrite('Resuming a team', C_SESSIONS),

  // ── messages and requests ──
  task_send: host('a send to a session running here, a reply asked for or not, and an in_reply_to answer are delivered here (an answer also to a request the leader opened just before it left, or settled without one); a target not running here is held for the leader', SENDS, P_SEND),
  session_send: host('as task_send (deprecated name)', SENDS, P_SEND),
  session_start: host('as task_start (deprecated name)', STARTS, partRefused('a start under its old name: the companion\'s gateway routes a start only as task_start (ROUTED_OPS)')),
  request_get: read('the requests copy with the requests this host opened or settled alone folded over it (away-requests.ts)'),
  open_items: read('the caller\'s task, its subtasks, and its open requests both ways: the requests copy plus this host\'s own (away-requests.ts)'),
  message_send_now: macWrite('Sending a queued message now', C_MAC_STORE),
  op_result: read('this server\'s own record of an op call it ran (op-calls.ts)'),

  // ── sessions and status ──
  session_list: read('the sessions copy plus the sessions this host started alone, this host\'s with their state now (away-read-folds.ts)'),
  session_transcript: host('a session on this host is read here; one elsewhere needs the leader (session_on_mac)', undefined, P_SESSION_ELSEWHERE),
  walnut_status: host('this replica\'s status, saying the leader is away, what waits for it and what answers here', 'src/replica/away-read-folds.ts'),
  app_state: read(),
  status_check: read(),
  search: read('the search copy this host keeps, with the tasks made here that match first (away-read-folds.ts)'),

  // ── memory, notes, skills ──
  memory_read: read(),
  memory_write: macWrite('The user\'s memory', C_MAC_STORE),
  agent_memory_read: read(),
  agent_memory_write: host('an append to MEMORY.md is journaled as agent-memory, a named file is held for the leader; a replace needs the leader. For a task kept local on the Mac an append and a named file are held whole on this host, run by the leader once it is back; a replace is not (run hours later it would replace a file the session could not read meanwhile): refused here', CALLS, {
    answer: 'held',
    why: 'a MEMORY.md replace this host refuses goes to the companion, which takes no memory write (core/leader/backup-gateway.ts gatewayTakes); its "took nothing" ends in this host\'s hold for the Mac (offline-host-core.ts HELD_WHEN nothing_took, held-op), replayed once as the session that made it. With nobody leading, or for a task kept local, a replace is refused as before',
  }),
  agent_skill_read: read(),
  agent_skill_write: held(`A skill file: ${OWN_HELD}${NEWER_WINS}; a call that writes nothing (its name alone) is not held`, HELD, C_HOLDS),
  brief_read: read(),
  brief_write: held(`A Brief: ${OWN_HELD}${NEWER_WINS}`, HELD, companionTaskField('the Brief (the Mac\'s brief_off switch read from its copy of the Mac\'s settings; with no such copy it takes nothing)')),
  note_read: read('the notes this host keeps (notes-source.ts)'),
  note_write: host('journaled as a note record (note-write rows)', NOTES, P_NOTE),
  note_edit: host('journaled as a note record (note-write rows)', NOTES, P_NOTE),
  note_attach: leader('an attachment needs the leader: note_changes_need_mac', C_MAC_STORE),
  note_search: read('the notes this host keeps'),
  skill_read: read(),

  // ── projects and folders ──
  project_list: read(),
  project_create: macWrite('A new project', C_TASK_SHAPE),
  project_delete: macWrite('Deleting a project', C_TASK_SHAPE),
  project_metadata_get: read(),
  project_metadata_update: macWrite('Project settings', C_TASK_SHAPE),
  project_tracking_get: read(),
  project_tracking_ensure: host('a project whose tracking note is recorded: its note is read here, or written as a note record (note-write) when missing; one with no recorded note needs the leader to record it (project metadata: project_writes_need_mac)', undefined, partRefused('recording a project\'s tracking note writes the project\'s settings, which only the Mac judges')),
  project_make_local: macWrite('Making a project local', C_TASK_SHAPE),
  folder_list: read(),
  folder_create: { ...leader('a new folder needs the leader: task_writes_need_mac', C_TASK_SHAPE), cannotHold: 'answer_needed' },
  folder_move: leader('moving a folder needs the leader: task_writes_need_mac', C_TASK_SHAPE),
  folder_add_tasks: leader('filing tasks into a folder needs the leader: task_writes_need_mac', C_TASK_SHAPE),

  // ── boards ──
  board_get: read('the Board copy with this host\'s journaled Board writes applied (away-reads.ts overlayBoard)'),
  board_set: host(`journaled as a board record, checked against the Board shown here${KEPT_LOCAL_HELD}${NEWER_WINS}`, WRITES, partRefused(P_BOARD)),
  board_edit: host(`journaled as a board record, checked against the Board shown here${KEPT_LOCAL_HELD}`, WRITES, partRefused(P_BOARD)),
  board_post: host(`journaled as a board record under a post id minted here${KEPT_LOCAL_HELD}`, WRITES, partRefused(P_BOARD)),
  board_project_set: host(`journaled as a board record${KEPT_LOCAL_HELD}`, WRITES, partRefused(P_BOARD)),
  board_post_delete: held(`Deleting a Board post: ${OWN_HELD}`, HELD, C_HOLDS),
  board_remind: held(`A Board reminder: ${OWN_HELD}`, HELD, C_HOLDS),
  board_lanes_set: held(`A Board's lanes: ${OWN_HELD}`, HELD, C_HOLDS),
  board_card_set: held(`A Board card: ${OWN_HELD}`, HELD, C_HOLDS),

  // ── org and threads ──
  org_get: read(),
  org_send: leader('a letter to a node goes through the leader\'s org contact route (needs_leader)', C_MAC_STORE),
  org_vp_set: macWrite('An org VP', C_MAC_STORE),
  org_node_create: macWrite('A new org node', C_MAC_STORE),
  org_node_edit: macWrite('An org node', C_MAC_STORE),
  org_avatar_set: macWrite('An avatar', C_MAC_STORE),
  org_duty_set: macWrite('A node\'s duty', C_MAC_STORE),
  org_report: held(`An org report sent or scheduled: ${OWN_HELD}; a report built only to read, or scheduled at a clock time of the leader's ("08:00"), is not held and needs the leader; a relative time is made the call's`, HELD, C_HOLDS),
  org_pin: macWrite('An org pin', C_MAC_STORE),
  org_rules: leader('ORG rules live in the leader\'s artifacts folder, which no replica copies: an empty answer here would look real (org_rules_need_leader)', C_MAC_STORE),
  org_rule_write: { ...macWrite('An ORG rule or memory', C_MAC_STORE), cannotHold: 'leader_state' },
  thread_list: host(THREADS_COPY, THREADS_READ, P_THREADS),
  thread_get: host(THREADS_COPY, THREADS_READ, P_THREADS),
  thread_create: held(`A new thread: ${OWN_HELD}; this host gives it the id it keeps, and this host's reads show it meanwhile (threads-overlay.ts)`, HELD, C_HOLDS),
  thread_update: held(`A thread: ${OWN_HELD}; this host's reads show it meanwhile (threads-overlay.ts)`, HELD, C_HOLDS),
  thread_split: held(`Splitting a thread: ${OWN_HELD}; the new thread's id is the leader's to give`, HELD, C_HOLDS),
  thread_file: held(`Filing a thread: ${OWN_HELD}; the words keep the call's time (\`at\`)`, HELD, C_HOLDS),
  thread_move: held(`Moving a thread: ${OWN_HELD}`, HELD, C_HOLDS),
  thread_parent: held(`Naming a parent over threads: ${OWN_HELD}`, HELD, C_HOLDS),
  thread_compact: { ...leader('Compact writes the threads, kept on the leader only: its route answers needs_leader on a replica; with no answer the replies stay as they are', C_MAC_STORE), cannotHold: 'leader_state' },
  thread_benchmark: { ...leader('the Threads benchmark\'s rows are counted from the threads, on the leader only (needs_leader)', C_MAC_STORE), cannotHold: 'answer_needed' },
  topic_list: read(),
  topic_read: read(),
  topic_create: macWrite('A new topic', C_MAC_STORE),
  topic_post: macWrite('A topic post', C_MAC_STORE),
  topic_members: macWrite('Topic members', C_MAC_STORE),
  topic_close: macWrite('Closing a topic', C_MAC_STORE),
  topic_mail: macWrite('A topic mail', C_MAC_STORE),
  router_context: leader('routing is kept on the leader: its route answers not_supported_cloud on every follower', C_MAC_STORE, 'src/web/routes/router-v1.ts'),
  router_create: macWrite('A router', C_MAC_STORE),
  router_update: macWrite('A router', C_MAC_STORE),
  router_list_self: macWrite('A router\'s links', C_MAC_STORE),
  router_route: macWrite('Routing a message', C_MAC_STORE),
  feature_node_connections: read(),

  // ── inbox and triage ──
  human_inbox_send: host('a letter checked by the leader\'s letter rules, journaled as a letter record with its body as a blob', CALLS, partRefused('a letter this host does not keep (over its size, or an info letter the Mac files to a thread)')),
  human_inbox_reply: macWrite('A reply in a letter\'s thread', C_MAC_STORE),
  human_inbox_list: read('the inbox copy, as the leader last shipped it to this replica'),
  human_inbox_get: read('the inbox copy and its bodies'),
  human_inbox_mark: macWrite('A letter\'s state', C_MAC_STORE),
  human_inbox_answer: macWrite('An answer to a letter', C_MAC_STORE),
  triage_rule_list: read(),
  triage_rule_set: macWrite('A triage rule', C_MAC_STORE),
  triage_rule_delete: macWrite('Deleting a triage rule', C_MAC_STORE),
  triage_route: macWrite('Routing by a triage rule', C_MAC_STORE),

  // ── triggers ──
  trigger_list: host('the routines copy with this host\'s own triggers over it (follower.triggers)', TRIGGERS, P_TRIGGER),
  trigger_create: host('validated by the leader\'s rules, armed here at once and journaled as the op record the leader replays; one by a task kept local on the Mac is refused here and held whole on this host, armed by the leader once it is back', TRIGGERS, P_TRIGGER),
  trigger_test: host('the check run once on this host (follower.trigger.test)', TRIGGERS, P_TRIGGER),
  trigger_pause: host('a trigger this host runs: paused here and journaled', TRIGGERS, P_TRIGGER),
  trigger_resume: host('a trigger paused here: resumed and journaled', TRIGGERS, P_TRIGGER),
  trigger_delete: host('a trigger this host runs: removed here and journaled', TRIGGERS, P_TRIGGER),
  trigger_update: host('a trigger this host runs or holds in its copy: merged onto the copy\'s whole row with the leader\'s merge, armed here and journaled as the fields it changed; a host move, a template, the task it wakes or a prompt over 32 KB needs the leader for that field', 'src/replica/away-trigger-update.ts', partRefused('a field only the Mac changes (a host move, a template, the task it wakes, a prompt over 32 KB)')),
  trigger_templates: read(),
  trigger_template_check: macWrite('A template check', C_MAC_ONLY),

  // ── health, places, time ──
  health_status: host(LOCAL_ONLY),
  health_sleep: host(LOCAL_ONLY),
  health_daily: host(LOCAL_ONLY),
  health_series: host(LOCAL_ONLY),
  health_samples: host(LOCAL_ONLY),
  health_recordings: host(LOCAL_ONLY),
  day_review: host(LOCAL_ONLY),
  health_monitor: leader('the health monitor runs on the leader only: its route answers not_running on every follower', C_MAC_ONLY, 'src/web/routes/health-monitor-v1.ts'),
  health_alarm_set: macWrite('A health alarm', C_MAC_STORE),
  usage_watch: held('real use is counted by the leader\'s server only (its route has no away row): a write (set, exempt, drop, ship) is held whole on this host and run by the leader once it is back; a read (get, list, report, errors, help, probe) needs the leader', HELD, C_HOLDS),
  health_monitor_settings: macWrite('Health monitor settings', C_MAC_STORE),
  places_status: host(LOCAL_ONLY),
  places_visits: host(LOCAL_ONLY),
  places_label_set: macWrite('A place label', C_MAC_STORE),
  time_summary: leader('time tracking is the leader\'s: its route answers not_supported_cloud on every follower', C_MAC_ONLY, 'src/web/routes/time.ts'),
  time_report: leader('time tracking is the leader\'s: its route answers not_supported_cloud on every follower', C_MAC_ONLY, 'src/web/routes/time-report.ts'),
  time_timeline: host(LOCAL_ONLY),
  time_work_hours_set: macWrite('Work hours', C_MAC_STORE),
  time_meeting_attendance_set: macWrite('Meeting attendance', C_MAC_STORE),
  time_meetings_ignore_set: macWrite('Ignored meetings', C_MAC_STORE),

  // ── plugins, MCP, hints ──
  plugin_settings: read('the config copy (plugins themselves run on the leader)'),
  plugin_settings_set: macWrite('Plugin settings', C_MAC_STORE),
  // Asked for to be heard in the next sentence: applied hours later it would only surprise.
  voice_settings: { ...macWrite('How answers are read aloud', C_MAC_STORE), cannotHold: 'answer_needed' },
  mcp_servers: read('this replica\'s view of the MCP servers (the route default); not checked against the leader\'s'),
  mcp_tools: read('this replica\'s view of the MCP servers (the route default); not checked against the leader\'s'),
  mcp_read: macWrite('An MCP resource read (a POST)', C_MAC_ONLY),
  mcp_call: macWrite('An MCP tool call', C_MAC_ONLY),
  hint_list: read(),
  hint_set: macWrite('A hint', C_MAC_STORE),
  hint_reset: macWrite('A hint', C_MAC_STORE),
  workspace_providers: read(),
  link_check: host('runs in this server\'s own process: no route'),
  reply_language_check: read('the config copy: the reply-language setting and the experiment switch'),
  api: host(`any route: answered by that route's own row here (reads on the copies; a write without an away row, and a read whose row needs the leader, are refused: a plugin\'s own route, GET included, is one, since a plugin\'s backend and credentials run on the leader, plugins_need_mac)${OWN_CLOSE_HELD} (a complete route, a PATCH to COMPLETE)`, undefined, partRefused('a route call this host cannot answer (a write whose route has no away row, or a read only the leader answers: a plugin\'s own route, which a plugin\'s scheduled job calls, needs the plugin\'s backend and credentials, and the companion loads neither for a host): the companion takes no passthrough call')),

  // ── hosts, exec, copies ──
  host_list: leader('the fleet is the leader\'s: fleet_needs_mac', C_FLEET),
  host_get: leader('the fleet is the leader\'s: fleet_needs_mac', C_FLEET),
  host_load: leader('the fleet is the leader\'s: fleet_needs_mac', C_HOST_LINKS),
  pods_list: leader('the pods are the leader\'s: fleet_needs_mac', C_HOST_LINKS),
  test_pods: leader('the test pods are the leader\'s: fleet_needs_mac', C_HOST_LINKS),
  test_pod_get: { ...leader('the leader opens and lends a test pod through its cluster\'s controller: fleet_needs_mac', C_HOST_LINKS), cannotHold: 'acts_now' },
  test_pod_return: { ...leader('the leader keeps who has each test pod: fleet_needs_mac', C_HOST_LINKS), cannotHold: 'acts_now' },
  pod_wake: { ...leader('the leader wakes a pod through its cluster\'s controller: fleet_needs_mac', C_HOST_LINKS), cannotHold: 'acts_now' },
  pod_sleep: { ...leader('the leader puts a pod to sleep through its cluster\'s controller: fleet_needs_mac', C_HOST_LINKS), cannotHold: 'acts_now' },
  host_profile_get: read(),
  host_exec: leader('a command on a host goes through the leader: host_exec_needs_mac', C_HOST_ACTS),
  host_exec_read: leader('a command on a host goes through the leader: host_exec_needs_mac', C_HOST_ACTS),
  host_exec_list: leader('a command on a host goes through the leader: host_exec_needs_mac', C_HOST_ACTS),
  host_exec_stop: leader('a command on a host goes through the leader: host_exec_needs_mac', C_HOST_ACTS),
  host_exec_pinned: macWrite('A pinned host command', C_HOST_ACTS),
  host_mcp_list: leader('MCP on a host goes through the leader: its route answers leader_only on every follower', C_HOST_ACTS, 'src/web/routes/host-exec-v1.ts'),
  host_mcp_tools: leader('MCP on a host goes through the leader: its route answers leader_only on every follower', C_HOST_ACTS, 'src/web/routes/host-exec-v1.ts'),
  host_mcp_result: leader('MCP on a host goes through the leader: its route answers leader_only on every follower', C_HOST_ACTS, 'src/web/routes/host-exec-v1.ts'),
  host_mcp_call: macWrite('An MCP call on a host', C_HOST_ACTS),
  host_http: macWrite('An HTTP call through a host', C_HOST_ACTS),
  host_copy: leader('a copy between hosts goes through the leader: host_copy_needs_mac', C_HOST_ACTS),
  host_copy_result: leader('a copy between hosts goes through the leader: host_copy_needs_mac', C_HOST_ACTS),
  host_daemon_update: leader('a Walnut update of a host goes through the leader: host_exec_needs_mac', C_HOST_LINKS),
  host_bridge_token_rotate: leader('a machine token is minted by the leader: its route answers leader_only on every follower', C_HOST_LINKS, 'src/web/routes/host-exec-v1.ts'),

  // ── secrets, approvals, vault, browser ──
  secret_list: leader('secrets are the leader\'s: secrets_need_mac', C_MAC_STORE),
  approval_list: leader('approvals are kept on the leader: its route answers leader_only on every follower', C_MAC_STORE, 'src/web/routes/approvals-v1.ts'),
  approval_request: held(`An approval request: approvals are kept on the leader (needs_leader). One whose asking process this host\'s Walnut server saw inside its session is kept on this host as a note of the step, never as the ask (no detail, no proof); once the leader is back it tells that session to take the step again, and the approval is asked then (offline-handover.ts keepAwayAsk). Any other caller needs the leader. The note is written only when nobody took the ask${LED_ASK}`, HELD, C_LED_ASK),
  approval_wait: { ...ledAskWrite('Waiting on an approval', C_LED_ASK), cannotHold: 'answer_needed' },
  approval_consume: { ...ledAskWrite('Using an approval', C_LED_ASK), cannotHold: 'answer_needed' },
  approval_cancel: { ...ledAskWrite('Cancelling an approval', C_LED_ASK), cannotHold: 'acts_now' },
  password_list: leader('the vault is the leader\'s: its route answers vault_not_here on every follower', C_MAC_ONLY, 'src/web/routes/vault-agent-v1.ts'),
  password_use: macWrite('Using a password', C_MAC_ONLY),
  password_wait: macWrite('Waiting on a password', C_MAC_ONLY),
  password_cancel: macWrite('Cancelling a password use', C_MAC_ONLY),
  password_trash: macWrite('Moving a password to the trash', C_MAC_ONLY),
  password_save: macWrite('Saving a password', C_MAC_ONLY),
  password_bitwarden_ask: macWrite('Asking to turn on Bitwarden sign-in while locked', C_MAC_ONLY),
  password_sync_bitwarden: macWrite('A vault sync', C_MAC_ONLY),
  locked_note_ask: macWrite('A locked-note ask', C_MAC_ONLY),
  locked_note_wait: macWrite('Waiting on a locked note', C_MAC_ONLY),
  locked_note_save: macWrite('A locked-note save', C_MAC_ONLY),
  locked_note_cancel: macWrite('Cancelling a locked-note ask', C_MAC_ONLY),
  browser: macWrite('A browser action', C_MAC_ONLY),
  browser_status: read(),
  security_alert_check: leader('the browser runs on the leader: its route answers unavailable (503) on every follower', C_MAC_ONLY, 'src/web/routes/browser-v1.ts'),

  // ── subagents ──
  subagent_run: macWrite('A subagent run', C_SESSIONS),
  subagent_send: macWrite('A message to a subagent', C_SESSIONS),
  subagent_read: leader('subagents run through the leader: its route answers leader_only on every follower', C_SESSIONS, 'src/web/routes/subagents-v1.ts'),
  subagent_stop: macWrite('Stopping a subagent', C_SESSIONS),
  // Not `host`: this server answers it nowhere (its route has no away row), so tools.list and
  // walnut_status never list it as answered here; the process manager's answer while the companion
  // leads is its companion decision (C_CARD_RECORD, `daemon`), and in a Mac restart with no lead the call waits for the Mac.
  op_card_record: leader('display data for the session\'s chat card: its route has no away row (needs_leader), so while the Mac restarts the call waits for it as before', C_CARD_RECORD, 'src/providers/away-host-answers-core.ts'),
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
