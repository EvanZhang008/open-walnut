/**
 * Task Phase — Unconditional State Machine + applySessionPhase()
 * ==============================================================
 *
 * Two-layer phase management (K8s-style push + reconcile):
 *
 * Layer 1: Push (ms-level, reliable with retry)
 *   session:result     → NEED_ACTION      unconditional, EXCEPT when the event's
 *                        turnGen is older than the live session's current turnGen
 *                        (a newer turn already started — the late flip would
 *                        repaint a streaming session as completed)
 *   session:input      → IN_PROGRESS         unconditional (fires at SEND time).
 *                        The ONE trigger that also reopens COMPLETE, and only
 *                        when the send came from a human or a peer task
 *                        (REOPENING_SEND_SOURCES): someone deliberately gave the
 *                        task more work and the agent is working again, so
 *                        "completed" would be a lie on the board.
 *                        Automated sends (auto-continue
 *                        nudges, routines, hook actions, side threads) never
 *                        reopen — a routine bound to a finished task would
 *                        otherwise reopen it on every tick and it could never
 *                        be closed.
 *   session:turn-start → IN_PROGRESS         unconditional (fires when the CLI
 *                        actually STARTS the turn — session_state_changed{running},
 *                        or an `init` arriving after this turn's result when the CLI
 *                        never went idle; covers queued/mid-turn sends whose input
 *                        transition was a no-op and whose phase was then flipped by
 *                        the previous turn's result)
 *   session:error      → NEED_ACTION      unconditional (the turn is over —
 *                        possibly badly — and the ball is back with the human;
 *                        the session's own Error badge carries the "it failed"
 *                        signal, the phase only says "handed back, look at it")
 *   session:awaiting-human → NEED_ACTION  unconditional (permission request /
 *                        AskUserQuestion / plan approval: the agent is BLOCKED
 *                        on a human decision — same handed-back semantics as a
 *                        finished turn, decided 2026-08-18: whenever the agent
 *                        stops and needs the human, the phase says so. The red row is the
 *                        attention signal; the session's red Waiting badge says
 *                        WHY. Auto-approved prompts never emit the event.)
 *   session:human-answered → IN_PROGRESS     unconditional (the human decided —
 *                        allow/deny/answer — and the agent resumes the turn;
 *                        skipped for 'expired' resolutions, where nobody decided
 *                        and the session is dead)
 *   session:streaming  → (retired 2026-08-18 with the WAIT phase) it existed
 *                        only to undo a stale error→WAIT repaint; error now
 *                        lands on NEED_ACTION and session:turn-start already
 *                        pulls any new turn back to IN_PROGRESS.
 *   triage-sync        → (retired 2026-08-17) was NEED_ACTION → WAIT on a
 *                        debounce after every normal turn — pure noise.
 *
 *   All go through applySessionPhase() — unified retry + logging + error handling.
 *
 * Layer 2: Reconciler (30s, catches rare failures)
 *   Health monitor derives expected phase from session facts.
 *   Only Rule A: all primary sessions dead + task IN_PROGRESS → NEED_ACTION.
 *   No Rule B: never infer phase from session status (could propagate stale data).
 *
 * Terminal phase: COMPLETE — the session machine never overwrites it, with the
 * single exception of session:input above (a NEW MESSAGE from a human or a peer
 * reopens; a late result, a turn start, an error, a permission prompt or an
 * automated send never does).
 *
 * Held phase: WAITING — set on purpose (the status control, task_update, the
 * /walnut-trigger snooze), it means "nothing to do until something happens".
 * Nothing of the turn that SET it moves it, whoever set it: not that turn's
 * further output, a background agent coming back inside it, its end
 * (session:result), its error, or any reconcile (the snapshot pull, the
 * reconciler). The NEXT turn does: any message (session:input: a human, a peer,
 * a trigger fire, a Walnut notice) or a turn the CLI starts on its own
 * (session:turn-start) takes it to IN_PROGRESS. The one exit inside the turn is
 * a prompt that blocks on the human (session:awaiting-human → NEED_ACTION): a
 * hidden task could never show it. Its optional `wait_until` is a server
 * clock (task-wait-until.ts) that wakes the session the way a trigger would.
 * A turn that only interrupted the wait (a peer's message, a Walnut status
 * notice, the CLI's own follow-up for background work) ends back in WAITING with
 * the same clock while the task still has an armed trigger (task-wait-resume.ts);
 * the fire, the clock, a reply, a subtask's result and a person's message end it
 * for good.
 * Background writes (a sync pull echoing the TODO it was shown) may move it
 * only to COMPLETE; see the held-phase guard in task-manager.ts.
 *
 * Task Phases (5). WAIT (a parked state with no exit) was removed 2026-08-18;
 * WAITING came back 2026-09-30 as a status with exits, and it is a different
 * axis from the board's 'wait' PIN TIER (labelled Parked), which a Waiting task
 * never moves to:
 *   TODO → IN_PROGRESS → NEED_ACTION → COMPLETE, with WAITING beside TODO
 *
 * Read/unread lifecycle (task.unread — see readMarkerForPhase):
 *   NEED_ACTION                      → unread   (agent handed work back)
 *   IN_PROGRESS                         → read     (new turn supersedes it)
 *   WAITING                             → read     (set aside on purpose)
 *   COMPLETE                            → read     (applyPhase clears it)
 *   opening the task in the UI          → read     (the actual "read" event)
 * The marker is written in the SAME row update as the phase, so no surface can
 * see a handed-back task without its unread dot.
 */

import { log } from '../logging/index.js'
import { HELD_PHASES, PHASE_TO_STATUS, STATUS_TO_DEFAULT_PHASE, PHASE_ORDER, VALID_PHASES } from './phase-order.js'
import { isExternalImportTask, isPluginRunTask, isProgramRunTask, type TaskPhase, type TaskStatus, type Task, type TurnRetryReason } from './types.js';
import { inLastQuietTurn, isQuietTurn, lastQuietWindow } from './sessions/quiet-turn.js'
import { taskSideOnLeader } from './sessions/judge-of.js'
import { queueSentBy } from './sessions/send-sent-by.js'
import { isMainAgentTask } from './org/main-stays-active.js'
import { askedFieldTimes, phaseTimeOf } from './task-field-times.js'
import { hisChoiceStands, wroteLate } from './sessions/person-delivery.js'
import { reportAfterReopen } from './org/ask-taken-report.js'
import { noteTurnInput, noteTurnStart } from './org/own-turns.js'
import {
  consumeInterruptedWait, dropInterruptedWait, hasInterruptedWait, interruptedWaitLeftAt, markInterruptedByMessage,
  dropFireTurn, leftRecently, noteInterruptedWait, noteLeftPhase, noteRestoredPark, noteTurnSend, resumableWait, takeFireTurn, triggersStanding, waitExitCause,
  type InjectedLineClass,
} from './task-wait-resume.js'

// The phase tables live in phase-order.ts (no runtime imports), re-exported here.
export { HELD_PHASES, PHASE_TO_STATUS, STATUS_TO_DEFAULT_PHASE, PHASE_ORDER, VALID_PHASES };

/** Phases the BACKGROUND session machine must never overwrite.
 *  COMPLETE is terminal because it is a deliberate statement that the work is
 *  done — whoever made it, human or agent. If a background event could
 *  overwrite it (a late session:result → handback, a replayed turn-start →
 *  IN_PROGRESS), a finished task would silently reopen itself the next time
 *  anything touched its session.
 *  A NEW MESSAGE from a human or a peer is not background: session:input is
 *  the one session trigger that reopens COMPLETE (see sessionInputPhase and
 *  sendSourceReopensTerminal) — someone deliberately sent the task more work,
 *  and the agent is now running it.
 *  This gates ONLY applySessionPhase (the event-driven machine) and the sync-pull
 *  path in updateTaskRaw. A deliberate write through updateTask — from a human in
 *  the UI or from an agent tool call — may both set COMPLETE and move a task back
 *  out of it. */
export const TERMINAL_PHASES = new Set<TaskPhase>(['COMPLETE']);

/** A phase for a reader that predates the current set (plugins without a
 *  `phases` manifest declaration, old sync bodies): WAITING reads as TODO,
 *  which is also its `status`. */
export function legacyPhase(phase: TaskPhase): Exclude<TaskPhase, 'WAITING'> {
  return phase === 'WAITING' ? 'TODO' : phase;
}

// ── Core functions ──

/** Derive the 3-state status from a phase. */
export function deriveStatusFromPhase(phase: TaskPhase): TaskStatus {
  return PHASE_TO_STATUS[phase] ?? 'todo';
}

/**
 * The task fields a phase write sets, named on its task event (`fields`): the cloud companion's
 * outbox sends exactly these to the Mac, merged by field. An event with none goes as a whole-row
 * snapshot, which the Mac drops once its row moved on (a drained create of the same task does).
 */
export function phaseWriteFields(phase: TaskPhase): string[] {
  return phase === 'COMPLETE' ? ['status', 'phase', 'completed_at'] : ['status', 'phase'];
}

/** Get the default phase for a legacy status (migration). */
export function phaseFromStatus(status: TaskStatus): TaskPhase {
  return STATUS_TO_DEFAULT_PHASE[status] ?? 'TODO';
}

/**
 * The read-marker patch a phase implies, or `{}` when the phase says nothing
 * about read state. THE single definition of "what does this phase mean for the
 * unread dot" — both write paths (applyPhase for updateTask, applySessionPhase
 * for the session machine) derive from this one function.
 *
 * UNREAD (the agent handed work back and the human hasn't looked):
 *   - NEED_ACTION — the turn finished (successfully OR with an error) and
 *     the ball is back with the human. Errors ride the same phase since the
 *     WAIT removal (2026-08-18); the session's own Error badge distinguishes.
 *
 * READ (nothing new to look at):
 *   - IN_PROGRESS — a fresh turn started; whatever was pending is superseded.
 *   - WAITING     — set aside on purpose; the red dot would ask for attention
 *                   the human just said is not needed yet.
 *   - COMPLETE    — finishing a task is itself an act of reading it.
 *
 * TODO leaves the marker untouched: it says nothing about whether the last
 * output was seen, so neither setting nor clearing is implied.
 *
 * `task`, given only for a turn END (applySessionPhase's session:result and a reconciler turn end, the importer's
 * filing): a program's run (types.ts isProgramRunTask) hands back READ, because nobody asked for it;
 * its status reads Waiting on the program unless it really asks (user-status.ts). A prompt for the
 * human, an error, a report's ask or a person's own NEED_ACTION still mark it unread.
 */
export function readMarkerForPhase(phase: TaskPhase, task?: { tags?: string[] | undefined }): Partial<Task> {
  // A program's run (types.ts isProgramRunTask): nobody asked for it, so its hand-back is filed read.
  if (phase === 'NEED_ACTION') return task && isProgramRunTask(task) ? { unread: false } : { unread: true }
  if (phase === 'IN_PROGRESS' || phase === 'WAITING' || phase === 'COMPLETE') return { unread: false }
  return {}
}

/**
 * Apply a phase to a task, updating phase + derived status + metadata.
 * Mutates the task in place.
 *
 * This is the base every NON-session phase write goes through (updateTask — the
 * REST phase picker, the agent's task_update, plugin sync). The session machine
 * has its own O(1) row-patch path (applySessionPhase) that derives the marker
 * from the same readMarkerForPhase, so both agree by construction. Setting the
 * marker in only one of the two is what let a task hand-dragged to
 * NEED_ACTION stay dot-less while a session-driven one lit up.
 */
export function applyPhase(task: Task, phase: TaskPhase, closer?: { person?: boolean }): void {
  const closing = phase === 'COMPLETE' && task.phase !== 'COMPLETE'
  // wait_until belongs to WAITING alone: any move out of it ends the clock.
  if (phase !== 'WAITING') task.wait_until = undefined;
  if (task.phase !== phase) {
    task.phase_changed_at = new Date(Math.max(Date.now(), (Date.parse(task.phase_changed_at ?? '') || 0) + 1)).toISOString();
  }
  task.phase = phase;
  task.status = deriveStatusFromPhase(phase);
  const derived = phaseDerivedFields(task, phase, new Date().toISOString());
  Object.assign(task, derived.set);
  for (const f of derived.clear) task[f] = undefined;
  // Who closed it, for the close only: a person's own (`closer.person`), or anyone else's.
  if (closing) {
    if (closer?.person) { task.completed_by_person = true; task.person_closed_at = task.phase_changed_at }
    else { delete task.completed_by_person; delete task.person_closed_at }
  }
  if (HELD_PHASES.has(phase) && closer?.person) task.person_parked_at = new Date().toISOString()
}

/** The fields a phase clears (completed_at and a Done user_status off COMPLETE; the session slots on it). */
export type PhaseClearedField = 'completed_at' | 'completed_by_person' | 'person_closed_at' | 'person_parked_at' | 'session_id' | 'plan_session_id' | 'exec_session_id' | 'user_status';

/**
 * What a phase write derives besides phase and status, THE one rule both write paths
 * use: applyPhase (updateTask) and the offline drain's raw row write
 * (offline-merge/apply-fields.ts), so an away task_update / task_complete ends as the
 * online call does. `set`: the read marker the phase implies (readMarkerForPhase), and
 * on COMPLETE a completed_at (`nowIso`) when the task has none and a Done user_status. `clear`: on COMPLETE the
 * session slots (new 1-slot, legacy 2-slot), off it completed_at and a Done user_status.
 */
/** How many completion times a task keeps: its earliest ones (engine-compare.ts reads them). */
export const COMPLETIONS_KEPT = 8;

/**
 * The task's completion times with one more, earliest first. A task from before the list existed
 * starts it from its first completion. The earliest are kept: the comparison wants the first real
 * finish, which a close of a start that never ran may precede.
 */
export function withCompletion(task: Readonly<Partial<Task>>, at: string): string[] {
  const prior = task.completions?.length ? task.completions : task.first_completed_at ? [task.first_completed_at] : [];
  return prior.length >= COMPLETIONS_KEPT ? [...prior] : [...prior, at];
}

export function phaseDerivedFields(
  task: Readonly<Partial<Task>>, phase: TaskPhase, nowIso: string,
): { set: Partial<Task>; clear: PhaseClearedField[] } {
  // Object.assign of the marker (not a ternary per key) so phases that imply
  // nothing leave whatever the caller set untouched.
  const set: Partial<Task> = { ...readMarkerForPhase(phase) };
  if (phase === 'COMPLETE') {
    if (!task.completed_at) {
      set.completed_at = nowIso;
      set.completions = withCompletion(task, nowIso);
    }
    // The first completion stays when a reopen clears completed_at (engine-compare.ts times work by it).
    if (!task.first_completed_at) set.first_completed_at = task.completed_at || nowIso;
    // A completed task is verified (the user mostly closes it after checking): its stored
    // status reads Done in the same write, so no reader meets its last open words
    // ("waits on the user to install the build"). A reopen derives it again (user-status-sync).
    set.user_status = { state: 'done' };
    // A new close is nobody's until its writer says (applyPhase's closer): a mark of an earlier close never carries over.
    return { set, clear: [...(task.completed_at ? [] : ['completed_by_person' as const, 'person_closed_at' as const]), 'person_parked_at', 'session_id', 'plan_session_id', 'exec_session_id'] };
  }
  // Reopened: the first completion is kept before completed_at goes (a task completed before
  // first_completed_at existed has only completed_at; without this a reopen would lose it).
  if (task.completed_at && !task.first_completed_at) set.first_completed_at = task.completed_at;
  // Reopened after a close that stood: what its report asked before the close is over (reportAfterReopen).
  const report = reportAfterReopen(task.status_report, task.completed_at, nowIso);
  if (report) set.status_report = report;
  // Reopened: Done is no longer true; readers fall back to the phase until the sync derives it.
  return { set, clear: ['completed_at', 'completed_by_person', 'person_closed_at', ...(HELD_PHASES.has(phase) ? [] : ['person_parked_at' as const]), ...(task.user_status?.state === 'done' ? ['user_status' as const] : [])] };
}

// ── Phase migration (legacy data) ──

/**
 * Migrate legacy phase values to current ones.
 *
 * WAIT no longer exists ("blocked/parked" is just TODO: the row stays
 * visible and actionable, and the 'wait' PIN TIER covers deliberate parking).
 * Its ancestors (AWAIT_HUMAN_ACTION, HUMAN_VERIFICATION) follow it to TODO.
 * It does NOT map to today's WAITING: a WAIT row meant "errored / needs a
 * decision", while WAITING is set on purpose and holds through turn ends.
 * PEER_CODE_REVIEW / RELEASE_IN_PIPELINE pointed at the deleted
 * HUMAN_VERIFIED / POST_WORK_COMPLETED, so they land on NEED_ACTION.
 *
 * AGENT_COMPLETE is the old name of NEED_ACTION. The name has to say what the
 * human must DO, not what the agent finished: "agent complete" reads as "done"
 * to both humans and agents and hides that the next step is the human's.
 * Pure rename, same semantics, same red+unread treatment. This line is
 * the read-side compat for any payload still carrying the old string: rows in
 * the local DB are rewritten by the v11 migration, but plugin sync, replayed
 * session events, and remote daemons on an older build all still send it.
 */
export function migratePhase(phase: string): TaskPhase | undefined {
  if (phase === 'AGENT_COMPLETE') return 'NEED_ACTION';
  if (phase === 'INVESTIGATION') return 'TODO';
  if (phase === 'WAIT') return 'TODO';
  if (phase === 'AWAIT_HUMAN_ACTION') return 'TODO';
  if (phase === 'HUMAN_VERIFICATION') return 'TODO';
  if (phase === 'PEER_CODE_REVIEW') return 'NEED_ACTION';
  if (phase === 'RELEASE_IN_PIPELINE') return 'NEED_ACTION';
  if (phase === 'HUMAN_VERIFIED') return 'NEED_ACTION';
  if (phase === 'POST_WORK_COMPLETED') return 'NEED_ACTION';
  if (VALID_PHASES.has(phase)) return phase as TaskPhase;
  // Unknown may mean newer data; guessing TODO corrupts it on the next whole-store write.
  return undefined;
}

// WHY unconditional: The old computeSessionCompletionPhase only advanced forward
// (phase < NEED_ACTION), which blocked self-healing — if a task drifted to
// WAIT, the next session:result couldn't correct it back to NEED_ACTION.
// Unconditional transitions ensure any event always sets the correct phase
// regardless of current state.

// ── Unconditional Session → Phase State Machine ──

/** Session produced result → NEED_ACTION. Unconditional, except on a held
 *  phase: the turn that set WAITING ends without handing the task back. */
export function sessionResultPhase(current: TaskPhase): TaskPhase | null {
  if (TERMINAL_PHASES.has(current) || HELD_PHASES.has(current) || current === 'NEED_ACTION') return null
  return 'NEED_ACTION'
}

/** Session received input → IN_PROGRESS. Unconditional, INCLUDING from COMPLETE.
 *
 *  This is the only session trigger allowed past the terminal guard, and
 *  applySessionPhase lets it through only for a send whose provenance says a
 *  human or a peer task wrote it (sendSourceReopensTerminal). Marking a task done
 *  kills its CLI and clears its slot (applyPhase / completeTaskSessions), so such
 *  a message reaching the session afterwards is someone deliberately resuming
 *  the work: a human typing in the still-visible session column, or a peer
 *  task's send. From then on the agent IS working, its result will hand the task
 *  back the normal way, and the human decides again whether it is done.
 *  Before 2026-09-23 the task stayed COMPLETE through all of that, so a reopened
 *  task never went red again and its new output was never announced. */
export function sessionInputPhase(current: TaskPhase): TaskPhase | null {
  if (current === 'IN_PROGRESS') return null
  return 'IN_PROGRESS'
}

/** The phase a session's start puts its task in, or null when it changes nothing. A start with no message
 *  (`idle`: a move or an engine switch with nothing to say) works on nothing, and no turn of it ends to hand the
 *  task back: a task that is finished, waits, or is the person's turn stays so. Until 2026-12-30 moving a completed
 *  task to another host put it back to work, and until 2027-01-01 a switch left the others "in progress" for as long
 *  as nobody wrote to the new session. */
export function sessionStartPhase(current: TaskPhase | undefined, idle: boolean): TaskPhase | null {
  return idle && (current === 'COMPLETE' || current === 'NEED_ACTION' || current === 'WAITING') ? null : 'IN_PROGRESS'
}

/** Send provenance (the SESSION_SEND bus `source`) that means a human or a peer
 *  task deliberately addressed this task, so the send may reopen a COMPLETE one.
 *  An allowlist on purpose: a new deliberate path that is missing here merely
 *  keeps the old behavior (the task stays done), while a missed AUTOMATED path
 *  on a denylist would reopen finished tasks forever (auto-continue's "continue"
 *  nudge fires ~3 min after the human clicked done; a routine bound to a finished
 *  task would reopen it on every trigger). Not listed, deliberately: the retry /
 *  restart drain kicks (they re-deliver a message whose own send already ran
 *  this check), 'session-start' (sessionStartPhase above decides),
 *  'auto-continue', 'auto-recover', 'routine-*', 'hook:*', 'side-thread*'. */
export const REOPENING_SEND_SOURCES: ReadonlySet<string> = new Set([
  'ui',          // console composer (web/routes/session-chat.ts)
  'mobile',      // iOS app (web/routes/session-stream-v1.ts)
  'cli',         // a human at the `walnut` CLI (session-send-core.ts)
  'peer',        // another task's send / task_start resume (session-send-core.ts)
  'api-agent',   // a task calling a person's route (send-sent-by.ts routeSource): the same as its peer send
  'web-api',     // Execute-continue button (session-lifecycle.ts)
  'human-inbox', // a letter delivered to the session (human-inbox/letter-ops.ts)
  // A person's chat turn into a chat that is an ask (sessions/lane-ask-link.ts):
  // the phone (routes/api-v1.ts) and the console's chat surfaces (routes/chat.ts).
  // The background turns into the same lanes ('cron', 'triage', 'heartbeat')
  // stay out, so they never reopen a finished ask.
  'api-v1',
  'chat',
  // The program's own send into its run (PROGRAM_RUN_SEND_SOURCE): deliberate, as the outside
  // caller's plain send ('peer') is, so a forced one reopens a finished run. It never adopts.
  'program-run',
])

/**
 * The send source of a program's own message into its run: an outside caller's task_send or
 * task_start (a plugin's job) into a task that is a program run (sessions/plugin-run.ts
 * programSendSource), live or replayed after the Mac was away. It never adopts the task
 * (inputAdoptsPluginRun), and into an imported program run it keeps it a program's run.
 */
export const PROGRAM_RUN_SEND_SOURCE = 'program-run'

/**
 * The source of a host's delivery replayed after the leading server was away (offline-handover.ts)
 * whose recorded sender is a session that does not work a program's run: another task's message. It
 * never adopts a program run, and into an imported one it keeps it a program's run (adoptOnInput).
 * One that carries the person's mark goes with a person's source (sessions/person-delivery.ts) and
 * adopts either kind of run. One with no recorded sender and no mark keeps the source
 * 'offline-handover': it adopts an imported program run (inputAdoptsImportedProgramRun), and into a
 * plugin's run it is the program's (sessions/plugin-run.ts programRunDelivery).
 */
export const OFFLINE_PEER_DELIVERY_SOURCE = 'offline-handover-peer'

/**
 * Whether a message into a program run makes it a regular task: a person's own message only
 * (isPersonSendSource, the allowlist of a person's sources, so a new source stays on the program's
 * side). 2026-12-17: a lead's note and the reply to a request a ticket run had asked made 11 finished
 * runs regular tasks, whose results read To read under the user's Needs you for weeks though he never
 * wrote to them. Never another task's message ('peer', a task calling a person's route 'api-agent',
 * a host's replayed delivery from a session), the program's own send, or anything Walnut sends by
 * itself: notices ('walnut-notify'), the restart, retry and recovery kicks, a compaction, a trigger's
 * or a routine's delivery, the router's reopen.
 * tests/core/program-run-adoption-sources.test.ts pins the side of each.
 */
export function inputAdoptsPluginRun(source: string | undefined): boolean {
  return isPersonSendSource(source)
}

/**
 * Whether a message into an imported program run (types.ts PROGRAM_RUN_TAG) makes it a regular task:
 * a person's (inputAdoptsPluginRun), or a host's replayed delivery with no recorded sender, which may be
 * a person's from the phone ('offline-handover', as before). Any other message Walnut puts into its
 * session takes the run over and keeps it the program's (adoptImportedTask asProgramRun).
 */
function inputAdoptsImportedProgramRun(source: string | undefined): boolean {
  return inputAdoptsPluginRun(source) || source === 'offline-handover'
}

export function sendSourceReopensTerminal(source: string | undefined): boolean {
  return source !== undefined && REOPENING_SEND_SOURCES.has(source)
}

/**
 * A message a person typed into the session's chat (the console, the phone, the CLI, a chat surface):
 * the user is IN that chat (org/user-away.ts). An answer from the inbox or a Board thread is a person
 * too, but read elsewhere: answering there does not show that the user is present in the chat.
 */
export function isChatSendSource(source: string | undefined): boolean {
  return source === 'ui' || source === 'mobile' || source === 'cli' || source === 'api-v1' || source === 'chat'
}

/**
 * A send a person made: a reopening source that send-sent-by.ts counts as a person's. It ends a wait
 * for good and stamps the session's `humanInputAt` (the "a person wrote in it" fact task_complete
 * reads). Never a peer's, a task calling a person's route (`api-agent`), or a browser under
 * automation (counting `api-agent` would let an agent's call stamp a person's presence).
 */
export function isPersonSendSource(source: string | undefined): boolean {
  return sendSourceReopensTerminal(source) && queueSentBy(source) === 'person'
}

/**
 * CLI actually started executing a turn → IN_PROGRESS. Unconditional.
 *
 * Two triggers feed this: session_state_changed{running} (the CLI's explicit
 * turn-start signal) and an `init` that arrives after this turn's result was
 * already emitted. The second exists because the CLI can start a queued
 * mid-turn send WITHOUT ever going idle — no running state event is emitted at
 * all, and the init is the only evidence (incident ab0152cd, 2026-08-05).
 *
 * The missing half of the result↔turn symmetry: turn-END has an authoritative
 * phase driver (session:result → NEED_ACTION) but turn-START only had
 * session:input, which fires at SEND time. Interactive chat sends the next
 * message while the previous turn is still running (queued / mid-turn inject),
 * so that input transition is a no-op (phase already IN_PROGRESS) — then the
 * PREVIOUS turn's result flips the phase to NEED_ACTION (triage may push it
 * on to WAIT), and when the queued message finally starts
 * running NOTHING pulls the phase back: the task shows completed/red while
 * the CLI is visibly streaming (incidents ab0033cd + ab0134cd, 2026-08-03).
 * Trigger: session_state_changed{running} — the CLI's own turn-start signal —
 * with the replay guard applied at the call site (a replayed running event
 * describes the past and must not flip the present phase).
 */
export function sessionTurnStartPhase(current: TaskPhase): TaskPhase | null {
  if (TERMINAL_PHASES.has(current) || current === 'IN_PROGRESS') return null
  return 'IN_PROGRESS'
}

/** Session errored → NEED_ACTION. Unconditional. The turn is over (badly)
 *  and the ball is back with the human — same handed-back semantics as a
 *  normal result. The "it failed" signal lives on the SESSION (error badge /
 *  red pill), not the task phase; a dedicated WAIT phase for this was removed
 *  2026-08-18. */
export function sessionErrorPhase(current: TaskPhase): TaskPhase | null {
  if (TERMINAL_PHASES.has(current) || HELD_PHASES.has(current) || current === 'NEED_ACTION') return null
  return 'NEED_ACTION'
}

/**
 * session:streaming — RETIRED with the WAIT phase (2026-08-18). It existed
 * only to undo a stale error→WAIT repaint; error now lands on NEED_ACTION
 * and session:turn-start already pulls any newly-running turn back to
 * IN_PROGRESS. Kept as an explicit no-op so replayed events from old servers
 * parse cleanly.
 */
export function sessionStreamingPhase(_current: TaskPhase): TaskPhase | null {
  return null
}

/** Agent blocked on a human decision (permission / AskUserQuestion / plan
 *  approval) → NEED_ACTION. Unconditional. Same handed-back semantics as a
 *  finished turn: the agent cannot make progress until the human acts, so the
 *  row must go red NOW, not when the turn eventually ends.
 *  The session's red "Waiting" badge (pendingPermission-derived)
 *  carries the WHY; the phase only says "look at it". */
export function sessionAwaitingHumanPhase(current: TaskPhase): TaskPhase | null {
  if (TERMINAL_PHASES.has(current) || current === 'NEED_ACTION') return null
  return 'NEED_ACTION'
}

/** Human answered the prompt (allow / deny / AskUserQuestion answer) →
 *  IN_PROGRESS. Unconditional. The agent resumes the turn immediately; leaving
 *  the row red after the human already acted would be a stale attention signal.
 *  Callers must NOT fire this for 'expired' resolutions (session died with the
 *  prompt open — nobody decided, nothing resumes). */
export function sessionHumanAnsweredPhase(current: TaskPhase): TaskPhase | null {
  if (TERMINAL_PHASES.has(current) || current === 'IN_PROGRESS') return null
  return 'IN_PROGRESS'
}

// ── applySessionPhase() — single entry point for all session → phase updates ──

export type PhaseTransitionTrigger =
  | 'session:result'
  | 'session:input'
  | 'session:error'
  | 'session:streaming'
  | 'session:turn-start'
  | 'session:awaiting-human'
  | 'session:human-answered'
  | 'triage-sync'
  | 'reconciler'

interface ApplySessionPhaseOpts {
  sessionId?: string
  processAlive?: boolean
  /** For 'reconciler' trigger: caller computes the expected phase. */
  newPhase?: TaskPhase
  turnGen?: number
  shouldApply?: (current: Readonly<Task>) => boolean
  /** For 'session:input': the send came from a human or a peer
   *  (sendSourceReopensTerminal), so it may pull a COMPLETE task back to
   *  IN_PROGRESS. Every other trigger ignores it. */
  reopenTerminal?: boolean
  /** For 'session:input': the send's provenance (the SESSION_SEND bus source).
   *  A peer's or a notice's turn only interrupts a WAITING task, a person's ends
   *  the wait for good (task-wait-resume.ts). */
  sendSource?: string
  /** For 'session:input': the send is what a waiting task waited for (a reply,
   *  a finished subtask), so it ends the wait whatever its source. */
  sendEndsWait?: boolean
  /** For 'session:turn-start': what the stream's copy of the line that opened the turn is
   *  (task-wait-resume.ts classifyInjectedLine), for a turn the server did not send itself:
   *  a host's own delivery of a peer's note is an interruption, not the CLI's own turn. */
  lineSource?: InjectedLineClass
  /** For 'session:turn-start': the runner's count of the session's turns, the one this edge opens
   *  (a line that ended the wait inside it may have come in before the wait is noted). */
  waitTurn?: number
  /** For 'reconciler': this hand-back is a clean turn end (a settled snapshot,
   *  an ACP turn that ended), so an interrupted wait may come back instead, as
   *  on 'session:result'. Never for a process that died mid-turn. */
  turnEnd?: boolean
  /** A retrier's own verdict that its retry is over (it gave up, a person stopped it, the user turned
   *  it off): its hand-back is not held by the retry it ends (sessions/turn-run.ts). true: by none;
   *  a reason: by that one only (a held hand-back replayed when that retrier let go). */
  retryOver?: boolean | TurnRetryReason
  /** Internal: the options a held hand-back was first asked with (its replays wrap their own). */
  heldFrom?: ApplySessionPhaseOpts
  /** Internal: the second pass after the task moved under a planned return. */
  noResume?: boolean
  /** For 'session:result': a death whose result may have been lost (the health monitor's remote dead
   *  recovery), no clean turn end: a program's run is not filed read for it (readMarkerForPhase). */
  resultLost?: boolean
  /** For 'session:result': the turn left him an emoji on his message and no words (org/message-reactions.ts turnLeft), so its
   *  hand-back marks nothing unread. */
  nothingToRead?: boolean
  /** For a replay: when the edge happened (ms, this server's clock). The phase is stamped with it
   *  (task-field-times.ts), so what a person did after it and drains later still wins. */
  at?: number
  /** For 'session:input': when a person sent a message that waited for this server (a letter answered or a
   *  line sent on the companion while it was away). It counts from then: a close or a park they made after it
   *  stands, nobody else's does (sessions/person-delivery.ts wroteLate). The words are delivered either way. */
  sentAt?: number
}

/** The edges of a turn a quiet turn never moves a phase on. */
const QUIET_TURN_TRIGGERS: ReadonlySet<PhaseTransitionTrigger> = new Set([
  'session:input', 'session:turn-start', 'session:streaming', 'session:result', 'session:error',
])

/**
 * Apply a session-driven phase transition with full logging.
 * Single entry point for ALL session → phase updates.
 * Built-in retry (2 attempts) so Layer 1 is reliable on its own.
 */
/** The source restart recovery's own hand-back carries (sessions/auto-recover-env.ts). */
const AUTO_RECOVER_HANDBACK_SOURCE = 'auto-recover'

/**
 * Is this session's death or failed turn end held because Walnut continues its turn (sessions/turn-run.ts:
 * restart recovery, the endpoint and usage-limit waits, the safeguard switch, the context recovery)? A
 * record that reads stopped or errored is asked as it is. A record that reads live is asked only for
 * an edge that reports the death itself (`processAlive: false`): a runner the server had attached
 * reports its dead process as a turn end and rewrites the record to a live status. A real turn of a
 * live session is never held, whatever a retrier's state says.
 */
async function turnRetryHoldsHandBack(sessionId: string, processDied: boolean, over?: TurnRetryReason, look = false): Promise<TurnRetryReason | null> {
  try {
    const { getSessionByClaudeIdSync } = await import('./session-tracker.js')
    const rec = getSessionByClaudeIdSync(sessionId)
    if (!rec) return null
    const dead = rec.process_status === 'stopped' || rec.process_status === 'error'
    if (!dead && !processDied) return null
    const { turnRunOf, TURN_RETRY_TRAITS } = await import('./sessions/turn-run.js')
    // Its own turn end: a resume restart recovery already sent is the resumed session's own. A look at
    // the dead record (`look`: a reconcile) is none: that session is on its way back, not failed. A
    // retrier whose retry is over (`over`) holds it no more, even in its own opening window.
    const wait = (await turnRunOf(rec, { failed: true, ownEnd: !look })).waits
      .find((w) => w.reason !== over && TURN_RETRY_TRAITS[w.reason].keepsPhase)
    if (wait) return wait.reason
    if (over === 'restart_recovery') return null
    // A death no one asked for may be its host's own shutdown: held until that
    // shows or the check says it died on its own (sessions/shutdown-death.ts).
    const loss = rec.restartLoss
    if (loss?.state === 'sent' && loss.cause !== 'start_died') return null
    const { getSessionAutoRecover } = await import('./session-auto-recover.js')
    const recovery = getSessionAutoRecover()
    if (!recovery) return null
    const { shutdownCheckApplies, shutdownWitness, shutdownCheckMs } = await import('./sessions/shutdown-death.js')
    if (!shutdownCheckApplies(rec, processDied) || await endedByIdleReap(sessionId)) return null
    return recovery.holdForShutdownCheck(rec, shutdownWitness, shutdownCheckMs()) ? 'restart_recovery' : null
  } catch {
    return null
  }
}

export async function applySessionPhase(
  taskId: string,
  trigger: PhaseTransitionTrigger,
  source: string,
  opts?: ApplySessionPhaseOpts,
): Promise<{ changed: boolean; oldPhase?: TaskPhase; newPhase?: TaskPhase; failed?: true }> {
  let seen = undefined as Task | undefined
  if (trigger === 'session:input' && opts?.sentAt !== undefined) {
    const at = Math.min(opts.sentAt, Date.now())
    const { updateTaskRaw } = await import('./task-manager.js')
    await updateTaskRaw(taskId, (cur) => ({ person_wrote: wroteLate(cur, at) }), { source })
      .catch((err: unknown) => log.session.warn('a message that waited for this server: its time was not kept', { taskId, source, error: err instanceof Error ? err.message : String(err) }))
    // Nor does it reopen a lead that handed its project over since (org/retired-lead.ts).
    const retired = !!(await (await import('./org/retired-lead.js')).retiredLead(taskId))
    opts = { ...opts, at, shouldApply: (cur) => !hisChoiceStands(cur, at) && !(retired && cur.phase === 'COMPLETE') }
  }
  const result = await movePhase(taskId, trigger, source, opts, (task) => { seen = task })
  // A message that would reopen a complete task, into one at work: no phase moves, so its time is kept
  // apart (task-field-times.ts phaseAskedAt), or a close made before it that drains later would stand.
  if (trigger === 'session:input' && opts?.reopenTerminal && !result.changed && seen) {
    const { updateTaskRaw } = await import('./task-manager.js')
    await updateTaskRaw(taskId, (cur) => {
      const field_at = cur.phase === 'IN_PROGRESS' ? askedFieldTimes(cur, opts?.at ?? Date.now()) : null
      return field_at && { field_at }
    }, { source }).catch((err: unknown) => log.session.warn('a message into a task at work: its time was not kept', { taskId, source, error: err instanceof Error ? err.message : String(err) }))
  }
  // A message into a session decides whose task it is (adoptOnInput), whatever the phase did. A quiet
  // turn's edge (movePhase read nothing) is no message of anyone's.
  if (trigger === 'session:input' && seen) await adoptOnInput(taskId, opts?.sendSource ?? source, source, seen)
  // A turn that moved the phase with no send before it: the CLI's own, a line its host wrote, or a send read late.
  if (trigger === 'session:turn-start' && result.changed && seen) noteTurnStart(seen)
  return result
}

/**
 * What a message into a task's session does to whose task it is, in ONE place (2026-11-19: three
 * of five send paths missed the importer's adoption). A person's own imported session is adopted,
 * whoever sent it (a person, a peer, a trigger, the router, a drained message): the importer's tags
 * come off and it is a regular task (sessions/external-session-import.ts adoptImportedTask). An
 * imported program run becomes a regular task only on a person's message (inputAdoptsImportedProgramRun);
 * any other message (the program's own, another task's, Walnut's) takes it over instead: Walnut runs
 * that session from now on, and it stays the program's run (PLUGIN_RUN_TAG). A plugin's program run
 * is adopted by a person's own message only (inputAdoptsPluginRun; sessions/plugin-run.ts adoptPluginRun).
 *
 * Called by applySessionPhase for every session:input, after its phase write and outside its task
 * lock, and by the replay of a host's delivery into a task that is not complete (offline-handover.ts),
 * which moves no phase. `input`: the message's send source; `via`: the edge's own source, for the log.
 * `seen`: the task as the caller read it (else read here). A failure never fails the send. Only a task
 * the importer or a plugin's job owns pays for it: every other send goes on at once.
 */
export async function adoptOnInput(taskId: string, input: string | undefined, via: string, seen?: Task): Promise<void> {
  let task = seen
  if (!task) {
    const { getTask } = await import('./task-manager.js')
    task = await getTask(taskId).catch(() => undefined)
    if (!task) return
  }
  // Every message into a session passes here: whether its turn is the task's own watch (org/own-turns.ts).
  noteTurnInput(task, input)
  let adoptsPluginRun: boolean = isPluginRunTask(task) && inputAdoptsPluginRun(input)
  if (isExternalImportTask(task)) {
    try {
      const { adoptImportedTask } = await import('./sessions/external-session-import.js')
      const adopted = await adoptImportedTask(taskId, via, { asProgramRun: isProgramRunTask(task) && !inputAdoptsImportedProgramRun(input) })
      // The program took the run over between this read and the adoption (it is a plugin's run now):
      // a person's message still makes it theirs.
      if (!adopted && inputAdoptsPluginRun(input)) adoptsPluginRun = true
    } catch (err) {
      log.session.warn('adoptImportedTask failed', { taskId, source: via, error: err instanceof Error ? err.message : String(err) })
    }
  }
  if (adoptsPluginRun) {
    // A plugin's program run a person wrote to is theirs from now on.
    try {
      const { adoptPluginRun } = await import('./sessions/plugin-run.js')
      await adoptPluginRun(taskId, input ?? via)
    } catch (err) {
      log.session.warn('adoptPluginRun failed', { taskId, source: input, error: err instanceof Error ? err.message : String(err) })
    }
  }
}

async function movePhase(
  taskId: string,
  trigger: PhaseTransitionTrigger,
  source: string,
  opts: ApplySessionPhaseOpts | undefined,
  /** The task as read, before any write. */
  onRead: (task: Task) => void,
): Promise<{ changed: boolean; oldPhase?: TaskPhase; newPhase?: TaskPhase; failed?: true }> {
  // A quiet turn (sessions/quiet-turn.ts: Walnut's idle compaction) is no work of the task's: its
  // edges move no phase. A prompt for the human still does, and so does an edge from before it (`at`).
  if (QUIET_TURN_TRIGGERS.has(trigger) && opts?.at === undefined && isQuietTurn(opts?.sessionId, trigger === 'session:result' ? opts?.turnGen : undefined)) {
    log.session.debug('applySessionPhase: skip (quiet turn)', { taskId, trigger, source, sessionId: opts?.sessionId })
    return { changed: false }
  }
  // A session this host runs for its leader: the leader moves its task from the facts it applies
  // (judge-of.ts taskSideOnLeader). Every edge of it, from any caller, stops here.
  if (taskSideOnLeader(opts?.sessionId)) {
    // A retrier that gave up (retryOver: it ran here, with the session) moves an edge no fact the
    // leader applies carries: it goes to the leader as one (sessions/held-error.ts).
    if (opts?.retryOver && (trigger === 'session:error' || trigger === 'session:result')) {
      const { sendRetryOver } = await import('./sessions/held-error.js')
      sendRetryOver(opts.sessionId!, taskId, { phase: { trigger, why: source } })
    }
    // A death edge that may be this host's own shutdown: its restart recovery checks it here and
    // stamps the loss on the row, which the leader's copy reads (its own hold waits for that word:
    // session-auto-recover.ts awaitHostWord). The leader moves the task; this only takes the death on.
    if (opts?.retryOver !== true && source !== AUTO_RECOVER_HANDBACK_SOURCE
      && (trigger === 'session:error' || trigger === 'session:result' || trigger === 'reconciler')) {
      const held = await turnRetryHoldsHandBack(opts!.sessionId!, opts?.processAlive === false, undefined, trigger === 'reconciler')
      if (held) log.session.info('applySessionPhase: an own session\'s death is checked here for a restart (the leader moves its task)', { taskId, trigger, sessionId: opts?.sessionId, reason: held })
    }
    log.session.debug('applySessionPhase: skip (the leader moves this session\'s task)', { taskId, trigger, source, sessionId: opts?.sessionId })
    return { changed: false }
  }
  // Dynamic imports to avoid circular dependencies (phase.ts ← task-manager.ts)
  const { getTask, updateTaskRaw } = await import('./task-manager.js')
  let task: Task
  try {
    task = await getTask(taskId)
  } catch (err) {
    log.session.warn('applySessionPhase: task not found', { taskId, trigger, source })
    return { changed: false, ...(err instanceof Error && err.message.includes('No task found') ? {} : { failed: true as const }) }
  }
  onRead(task)

  // Compute new phase based on trigger
  let newPhase: TaskPhase | null = null
  switch (trigger) {
    case 'session:result':  newPhase = sessionResultPhase(task.phase); break
    case 'session:input':   newPhase = sessionInputPhase(task.phase); break
    case 'session:error':   newPhase = sessionErrorPhase(task.phase); break
    case 'session:streaming': newPhase = sessionStreamingPhase(task.phase); break
    case 'session:turn-start': newPhase = sessionTurnStartPhase(task.phase); break
    case 'session:awaiting-human': newPhase = sessionAwaitingHumanPhase(task.phase); break
    case 'session:human-answered': newPhase = sessionHumanAnsweredPhase(task.phase); break
    // triage-sync: RETIRED 2026-08-17 (incident inc-1786983019552). It auto-
    // upgraded NEED_ACTION → WAIT a few minutes after every normal turn,
    // which added zero information (both render red+unread) and diluted WAIT —
    // the state is reserved for genuine blockage (session:error, idle-timeout
    // kill, reconciler all-dead). The trigger value stays parseable so a replayed
    // event from an old server is a no-op instead of a crash.
    case 'triage-sync':     newPhase = null; break
    case 'reconciler':      newPhase = opts?.newPhase ?? null; break
  }

  // The main agent's turn end is not a hand-back (org/main-stays-active.ts): it
  // stays In Progress, and needs the user only when it asks them (a prompt for
  // the human) or fails (an error, or a reconcile of a session that ended in one).
  if (newPhase === 'NEED_ACTION' && (trigger === 'session:result' || trigger === 'reconciler') && isMainAgentTask(task)
    && !(trigger === 'reconciler' && await sessionEndedInError(opts?.sessionId))) {
    log.session.debug('applySessionPhase: skip (the main agent stays active)', {
      taskId, currentPhase: task.phase, trigger, source, sessionId: opts?.sessionId,
    })
    return { changed: false, oldPhase: task.phase }
  }

  // (The old "triage gate" — skip triage-sync while the session runs the next
  // turn — was deleted with the trigger's retirement above: triage-sync now
  // never produces a phase, so the gate had nothing left to guard.)

  // A wait a turn only interrupted (task-wait-resume.ts). Any send that is not
  // an interruption (a person's, a fire, the clock, a reply), a prompt for the
  // human or an error ends it for good, whatever the phase is by then: the send's
  // own edge may land after the turn it started already began. The clean end of
  // that turn brings it back while the task still has an armed trigger.
  if (trigger === 'session:input') {
    noteTurnSend(taskId, opts?.sendSource === 'routine-trigger' || source === 'trigger-host-delivery', isPersonSendSource(opts?.sendSource), task.wait_until ?? null, task.phase === 'WAITING' || (task.phase === 'IN_PROGRESS' && leftRecently(taskId, 'WAITING')))
    const cause = waitExitCause(trigger, opts?.sendSource, opts?.sendEndsWait === true)
    if (!cause) dropInterruptedWait(taskId, isPersonSendSource(opts?.sendSource) ? 'person-input' : `send:${opts?.sendSource ?? 'unknown'}`)
    else markInterruptedByMessage(taskId, opts?.sendSource ?? source)
  } else if (trigger === 'session:awaiting-human' || trigger === 'session:error') {
    dropInterruptedWait(taskId, trigger)
    dropFireTurn(taskId)
  }
  // A hand-back from a session Walnut continues by itself (sessions/turn-run.ts): a restart killed its
  // process and recovery's verdict is not in yet or it will be resumed (sessions/restart-death.ts), a
  // wait continues it at its endpoint or usage reset, a switch or a compaction resends it. Every death
  // and failure edge goes through here (a session error, a process-death result, a reconcile), so none
  // can beat the retrier, which hands the task back itself when it gives up (2026-11-04: eight
  // sessions on a rebooted host were handed back first and never resumed).
  if (newPhase === 'NEED_ACTION' && opts?.sessionId && source !== AUTO_RECOVER_HANDBACK_SOURCE && opts.retryOver !== true
    && (trigger === 'session:error' || trigger === 'session:result' || trigger === 'reconciler')) {
    const sid = opts.sessionId
    // Read before anything awaits: a message that comes in while this looks starts a new turn.
    const { turnSendGeneration, noteHeldHandBack } = await import('./sessions/turn-run.js')
    const gen = turnSendGeneration(sid)
    const held = await turnRetryHoldsHandBack(sid, opts.processAlive === false, opts.retryOver || undefined, trigger === 'reconciler')
    if (held) {
      log.session.info('applySessionPhase: skip (Walnut continues this turn: it holds the hand-back)', {
        taskId, currentPhase: task.phase, trigger, source, sessionId: sid, reason: held,
      })
      // Kept until the retrier lets go: then it goes ahead, unless the session moved on (turn-run.ts).
      // A replay held again keeps the caller's own options, not the previous replay's.
      const asked = opts.heldFrom ?? opts
      noteHeldHandBack(sid, held, (over, stillSame) => applySessionPhase(taskId, trigger, source, {
        ...asked, heldFrom: asked, ...(over ? { retryOver: over } : {}),
        // Inside the task write: the session still reads the status it was held at (no new turn since).
        shouldApply: (current) => stillSame() && (!asked.shouldApply || asked.shouldApply(current)),
      }), gen)
      return { changed: false, oldPhase: task.phase }
    }
  }

  let resume: { waitUntil: string | null } | null = null
  if (newPhase === 'NEED_ACTION' && !opts?.noResume && hasInterruptedWait(taskId)
    && (trigger === 'session:result' || (trigger === 'reconciler' && opts?.turnEnd))) {
    if (await sessionEndedInError(opts?.sessionId)) dropInterruptedWait(taskId, 'session-error')
    else resume = await resumableWait(task, opts?.sessionId)
    if (resume) newPhase = 'WAITING'
  }
  // A standing routine between fires: a turn its trigger's fire started while the task stood
  // parked by its own choice ends cleanly, and that trigger keeps firing (armed, none stopped,
  // fired before, watching something outside the task: task-wait-wake.ts triggerHoldsPark), so the
  // task goes back to the park it had, never on the user (otherwise a standing watch would
  // read "needs you" after every fire while still working). It goes back to the clock it had when
  // the fire came (the default one when that has passed). Walnut only restores the task's own park,
  // never makes one, so its turn's report still decides: a concrete ask of the user
  // or its own work going on takes it out again (sessions/report-phase.ts), and a person's message
  // in the turn makes it theirs.
  let routine: { waitUntil: string | null } | null = null
  const fireTurn = (trigger === 'session:result' || (trigger === 'reconciler' && opts?.turnEnd)) ? takeFireTurn(taskId) : null
  if (newPhase === 'NEED_ACTION' && fireTurn && !resume && !opts?.noResume && !(await sessionEndedInError(opts?.sessionId))) {
    const { triggersWatching } = await import('./task-wait-until.js')
    if (triggersStanding(await triggersWatching(task.id))) { newPhase = 'WAITING'; routine = fireTurn }
  }

  const requiresRunning = trigger === 'session:turn-start' || trigger === 'session:human-answered'
  let phaseRunner: typeof import('../providers/claude-code-session.js')['sessionRunner'] | undefined
  if (newPhase && opts?.sessionId
    && (trigger === 'session:human-answered'
      || ((trigger === 'session:turn-start' || trigger === 'session:result') && opts.turnGen !== undefined))) {
    phaseRunner = (await import('../providers/claude-code-session.js')).sessionRunner
  }
  if (!newPhase) {
    log.session.debug('applySessionPhase: skip (no transition needed)', {
      taskId, currentPhase: task.phase, trigger, source, sessionId: opts?.sessionId,
    })
    return { changed: false, oldPhase: task.phase }
  }

  // A turn's end heard while the companion's journal of an absence is unread is dated no later than the phase it ends.
  const endsTurn = trigger === 'session:result' || trigger === 'session:error' || trigger === 'reconciler'
  const handBack = opts?.at === undefined && endsTurn && (newPhase === 'NEED_ACTION' || newPhase === 'WAITING')
    ? await import('./offline-merge/hand-back-date.js') : undefined
  const endDate = await handBack?.handBackDate(task)
  const at = opts?.at ?? endDate

  let oldPhase = task.phase
  let leftWait: { waitUntil: string | null } | undefined
  const reopensTerminal = trigger === 'session:input' && opts?.reopenTerminal === true
  // applyPhase(COMPLETE) cleared the task's session slot; a reopen re-points it
  // at the session that just received the message, so slot-driven paths (hook
  // actions, start/send-by-task) reuse the running session instead of reporting
  // "no session attached" or opening a second one.
  const restoreSlot = reopensTerminal && TERMINAL_PHASES.has(task.phase) && opts?.sessionId
    ? { session_id: opts.sessionId }
    : {}

  // Push with retry (Layer 1 must be reliable on its own)
  const MAX_RETRIES = 2
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      // O(1) single-row write (updateTaskRaw) instead of updateTask's O(N)
      // full-store rewrite — phase transitions are on the hot send path and
      // must not hold the global task write-lock for O(taskCount) time.
      // emitEvent/push keep UI + external-sync parity with updateTask.
      let skipReason: string | undefined
      // A function of the row as it is inside the write: whether it is a program's run is read there.
      const updated = await updateTaskRaw(taskId, (current) => ({
        phase: newPhase!,
        // A program's run's turn end is filed read (readMarkerForPhase); a prompt, an error or a
        // death whose result may be lost (opts.resultLost) is not.
        ...(newPhase === 'NEED_ACTION' && opts?.nothingToRead ? {} : readMarkerForPhase(newPhase!, (trigger === 'session:result' && !opts?.resultLost) || (trigger === 'reconciler' && opts?.turnEnd) ? current : undefined)),
        ...restoreSlot,
        // null keeps a wait that had no clock clock-free (prepareRawUpdate).
        ...(resume ? { wait_until: (resume.waitUntil ?? null) as never } : {}),
        // undefined = the default clock (prepareRawUpdate), never none: a routine whose trigger
        // went quiet still comes back to someone.
        ...(routine?.waitUntil ? { wait_until: routine.waitUntil } : {}),
      }), {
        emitEvent: true, push: true, source,
        // A reopen must also get past updateTaskRaw's own terminal guard (the
        // sync-pull one) and drop completed_at, which only that layer can do
        // consistently for both the phase and the timestamp.
        reopenTerminal: reopensTerminal,
        ...(at !== undefined ? { fieldTimes: { at: new Date(at).toISOString() } } : {}),
        // The session machine is the one background writer allowed to end a
        // WAITING: a new turn or a prompt for the human is exactly its exit.
        leaveHeld: true,
        shouldUpdate: (current) => {
          oldPhase = current.phase
          leftWait = HELD_PHASES.has(current.phase) ? { waitUntil: current.wait_until ?? null } : undefined
          if (current.phase === newPhase) return false
          if (TERMINAL_PHASES.has(current.phase) && !reopensTerminal) return false
          // The return was planned on the row read above; anything that moved the
          // phase since (the session parking again, a person's pick) wins.
          if (resume && (current.phase !== 'IN_PROGRESS' || current.phase_changed_at !== task.phase_changed_at
            || interruptedWaitLeftAt(taskId) !== current.phase_changed_at)) {
            skipReason = 'wait-moved'
            return false
          }
          // A phase drained since that read is newer than this end's date: it stands.
          if (endDate !== undefined && phaseTimeOf(current) > endDate) {
            skipReason = 'phase-drained-since'
            return false
          }
          if (opts?.shouldApply && !opts.shouldApply(current)) {
            skipReason = 'superseded-snapshot'
            return false
          }
          // WAITING ends on the NEXT turn, never inside the one that set it,
          // whoever set it. A turn-start with no
          // generation is a reconcile (the 30s snapshot pull saw the CLI
          // running), never a new turn; an edge is a new turn only when its turn
          // began after the WAITING was stamped. Otherwise a snapshot pull right
          // after a session arms its trigger and parks the task would move it
          // to In Progress, and the turn's end would hand it back.
          if (trigger === 'session:turn-start' && HELD_PHASES.has(current.phase)) {
            if (opts?.turnGen === undefined) skipReason = 'held-reconcile'
            else {
              const turnStartedAt = phaseRunner?.findSessionByClaudeId(opts.sessionId ?? '')?.turnStartedAt
              const heldAt = Date.parse(current.phase_changed_at ?? '')
              if (turnStartedAt !== undefined && Number.isFinite(heldAt) && heldAt >= turnStartedAt) skipReason = 'held-this-turn'
            }
            if (skipReason) return false
          }
          const live = opts?.sessionId ? phaseRunner?.findSessionByClaudeId(opts.sessionId) : undefined
          if (live) {
            if (opts?.turnGen !== undefined && live.turnGen > opts.turnGen) skipReason = 'superseded-turn'
            else if (requiresRunning && (live.processStatus !== 'running' || live.hasPendingPermission)) {
              skipReason = 'turn-not-running'
            }
          }
          return !skipReason
        },
      })
      if (!updated.changed) {
        if (skipReason) log.session.info('phase transition skipped', {
          taskId, trigger, source, sessionId: opts?.sessionId, reason: skipReason, turnGen: opts?.turnGen,
        })
        if (skipReason === 'wait-moved') {
          dropInterruptedWait(taskId, 'phase-moved', task.phase_changed_at)
          return applySessionPhase(taskId, trigger, source, { ...opts, noResume: true })
        }
        return { changed: false, oldPhase }
      }

      if (endDate !== undefined && opts?.sessionId) handBack!.noteEarlyHandBack(taskId, opts.sessionId, trigger === 'session:result' || opts.turnEnd === true)
      // A turn that took the task off the user or out of its park (-> IN_PROGRESS): a fire whose send
      // edge lands after this one still reads where the task stood (noteTurnSend's `parked`).
      if ((oldPhase === 'NEED_ACTION' || oldPhase === 'WAITING') && newPhase === 'IN_PROGRESS') noteLeftPhase(taskId, oldPhase)
      if (resume) consumeInterruptedWait(taskId, updated.task?.phase_changed_at)
      // A park Walnut brought back rather than the turn's own: that turn's report may lift it.
      if ((resume || routine) && newPhase === 'WAITING') noteRestoredPark(taskId, updated.task?.phase_changed_at)
      else if (leftWait && newPhase === 'IN_PROGRESS') {
        const cause = waitExitCause(trigger, opts?.sendSource, opts?.sendEndsWait === true, opts?.lineSource)
        const leftAt = updated.task?.phase_changed_at
        if (cause && leftAt) {
          const byLine = trigger === 'session:turn-start' && cause === 'message'
          noteInterruptedWait(taskId, {
            waitUntil: leftWait.waitUntil, leftAt, sessionId: opts?.sessionId, cause,
            source: opts?.sendSource ?? (byLine ? `stream:${opts?.lineSource}` : source),
            ...(byLine ? { byLine } : {}),
          }, trigger === 'session:turn-start' ? opts?.waitTurn : undefined)
        }
      }
      log.session.info('phase transition', {
        taskId, oldPhase, newPhase, trigger, source,
        sessionId: opts?.sessionId,
        ...(resume ? { waitResumed: true, waitUntil: resume.waitUntil } : {}),
        ...(attempt > 0 ? { retryAttempt: attempt } : {}),
      })
      return { changed: true, oldPhase, newPhase }
    } catch (err) {
      if (attempt < MAX_RETRIES) {
        log.session.warn('phase update failed, retrying', {
          taskId, oldPhase, newPhase, trigger, source,
          attempt: attempt + 1, maxRetries: MAX_RETRIES,
          error: err instanceof Error ? err.message : String(err),
        })
        await new Promise(r => setTimeout(r, 100 * (attempt + 1)))
        continue
      }
      log.session.error('phase update FAILED after retries (reconciler may fix if not ENOSPC)', {
        taskId, oldPhase, newPhase, trigger, source,
        sessionId: opts?.sessionId,
        error: err instanceof Error ? err.message : String(err),
      })
      return { changed: false, oldPhase, failed: true }
    }
  }
  return { changed: false, oldPhase } // unreachable but TS needs it
}

/**
 * A standing routine (an armed trigger on something outside that keeps firing, task-wait-resume.ts)
 * waits on its next fire, so Walnut's idle reap of its quiet session parks it instead of handing it
 * to the user (2026-10-26: a watch reaped after hours of quiet read "needs you" until its lead
 * parked it). Only when the task itself said so: its last report waits on something outside it
 * (since 2026-11-18 a task is parked in Waiting only on its own report). Any other stop (the
 * user's, a crash, an error) still hands it back, and Main never parks.
 */
export async function standingRoutineWaits(taskId: string): Promise<boolean> {
  try {
    const { getTask } = await import('./task-manager.js')
    const task = await getTask(taskId).catch(() => null)
    if (!task?.status_report) return false
    const { triggersWatching } = await import('./task-wait-until.js')
    if (!triggersStanding(await triggersWatching(taskId))) return false
    // The park its own last report would make with that trigger armed (report-phase.ts), no other.
    const { phaseForReport } = await import('./sessions/report-phase.js')
    return phaseForReport(task.status_report, task, false, true) === 'WAITING'
  } catch {
    return false
  }
}

/** An armed trigger of the task watches its own work (watches:"own") while that work is in flight:
 *  it wakes the task when the work's result comes, so an idle reap of its session leaves it In
 *  Progress. A watch whose latest check, run after `workEndedMs` (when the task's sessions last did
 *  work: sessionWorkEndedAtMs; undefined when unknown), said nothing is in flight wakes nothing
 *  (ownWorkInFlight). Never throws. */
export async function ownWorkWakes(taskId: string, workEndedMs: number | undefined, opts: { kept?: boolean } = {}): Promise<boolean> {
  try {
    const { triggersWatching } = await import('./task-wait-until.js')
    const { ownWorkInFlight } = await import('./task-wait-wake.js')
    return (await triggersWatching(taskId, opts)).some((t) => t.state === 'armed' && ownWorkInFlight(t, workEndedMs))
  } catch {
    return false
  }
}

/** Walnut's idle reap ended this session: the live process says so, else its record. */
async function endedByIdleReap(sessionId: string): Promise<boolean> {
  const { sessionRunner } = await import('../providers/claude-code-session.js')
  const live = sessionRunner.findSessionByClaudeId(sessionId)
  if (live) return live.teardownReason === 'idle_timeout'
  const { getSessionByClaudeId } = await import('./session-tracker.js')
  return (await getSessionByClaudeId(sessionId).catch(() => null))?.status_reason === 'idle_timeout'
}

/** When this session last did work (task-wait-wake.ts sessionWorkEndedAtMs), undefined when unknown. */
async function sessionWorkEndedAt(sessionId: string): Promise<number | undefined> {
  const { getSessionByClaudeId } = await import('./session-tracker.js')
  const { sessionWorkEndedAtMs } = await import('./task-wait-wake.js')
  return sessionWorkEndedAtMs(await getSessionByClaudeId(sessionId).catch(() => null))
}

async function sessionEndedInError(sessionId: string | undefined): Promise<boolean> {
  if (!sessionId) return false
  const { getSessionByClaudeId } = await import('./session-tracker.js')
  return (await getSessionByClaudeId(sessionId).catch(() => null))?.process_status === 'error'
}

/** The CLI's move to running may be recorded this long before its quiet line reads as delivered. */
const QUIET_START_SLACK_MS = 5_000

/**
 * The session's last status change is only its last quiet turn's end, and no work turn before that one
 * still owes the task's hand-back: the session was idle when the quiet turn began, and the task moved to
 * its phase after that idle began (it says it works on, or a person set it). Anything unclear is false,
 * and the task is handed back.
 */
async function onlyQuietTurnEnded(sessionId: string, task: Readonly<Task>): Promise<boolean> {
  const { getSessionByClaudeId } = await import('./session-tracker.js')
  const rec = await getSessionByClaudeId(sessionId).catch(() => null)
  const ended = Date.parse(rec?.last_status_change ?? '')
  if (!rec || !Number.isFinite(ended)) return false
  // An idle compaction's window is on the session record.
  const { lastWorkTurnEnd } = await import('./sessions/status-reconcile.js')
  const begun = inLastQuietTurn(sessionId, ended) ? lastQuietWindow(sessionId)!.begunAt
    : lastWorkTurnEnd(rec) !== ended ? Date.parse(rec.idleCompaction?.sentAt ?? '') : NaN
  if (!Number.isFinite(begun)) return false
  // Newest first. The quiet turn's own move to running is no state before it.
  const before = (rec.status_history ?? []).find((h) => {
    const at = Date.parse(h.timestamp)
    return at < begun && !(h.process_status === 'running' && at >= begun - QUIET_START_SLACK_MS)
  })
  return !!before && before.process_status !== 'running' && Date.parse(task.phase_changed_at ?? '') > Date.parse(before.timestamp)
}

export async function handBackTaskOnSessionEnd(
  taskId: string | null | undefined,
  sessionId: string,
  source: string,
  /** `turnEnd`: the session's turn ended cleanly (not a process that died in it). */
  opts?: { shouldApply?: (current: Readonly<Task>) => boolean; turnEnd?: boolean },
): Promise<boolean> {
  if (!taskId) return false
  // The clean end of a quiet turn (Walnut's idle compaction) hands nothing back: it was no work of
  // the task's (2026-11-13: a daemon snapshot of a compaction's end moved a task to Needs you, and the
  // restart after it asked that "turn" for a status).
  if (opts?.turnEnd && isQuietTurn(sessionId)) return false
  // A session this host runs for its leader: the leader hands its task back (applySessionPhase's gate).
  if (taskSideOnLeader(sessionId)) return false
  try {
    const { getTask } = await import('./task-manager.js')
    const task = await getTask(taskId)
    if (!task) return false
    const handback = sessionResultPhase(task.phase)
    if (task.status === 'done' || !handback) return false
    // Nor when that end is read late: the 30 s snapshot pull comes back to it after the quiet mark is gone
    // (2026-12-23: a held note's quiet turn moved an idle task to Needs you, with an unread mark, 75 s after it).
    if (opts?.turnEnd && await onlyQuietTurnEnded(sessionId, task)) return false

    const { getSessionsForTask, getSessionsForTaskSync } = await import('./session-tracker.js')
    const { sessionRunner } = await import('../providers/claude-code-session.js')
    await getSessionsForTask(taskId)
    const reaped = !isMainAgentTask(task) && await endedByIdleReap(sessionId) && !(await sessionEndedInError(sessionId))
    // Its own work runs outside and its watch wakes it (watches:"own"): a reap of its quiet session
    // hands nothing back, it is still at work (2026-11-18 review: a 45-minute CI run read Needs you).
    if (reaped && task.phase === 'IN_PROGRESS' && await ownWorkWakes(taskId, await sessionWorkEndedAt(sessionId))) return false
    const parks = reaped && await standingRoutineWaits(taskId)
    const res = await applySessionPhase(taskId, 'reconciler', source, {
      sessionId,
      newPhase: parks ? 'WAITING' : handback,
      turnEnd: opts?.turnEnd === true,
      shouldApply: (current) => {
        if (opts?.shouldApply && !opts.shouldApply(current)) return false
        const sessions = getSessionsForTaskSync(taskId)
        const ending = sessions.find((s) => s.claudeSessionId === sessionId)
        if (!ending || ending.archived) return false
        if (sessions.some((s) => !s.archived && (s.process_status === 'running'
          || sessionRunner.findSessionByClaudeId(s.claudeSessionId)?.processStatus === 'running'))) return false
        // A session Walnut continues by itself (sessions/turn-run.ts) was held by applySessionPhase's
        // gate before this write, which keeps the hand-back until the retrier lets go.
        return true
      },
    })
    if (res.changed) {
      const fields = { taskId, sessionId, source, oldPhase: res.oldPhase }
      if (opts?.turnEnd === true && !parks) {
        // A clean turn end is routine: a daemon's snapshot of the settled turn usually lands before
        // the server's own result handler writes the same phase (2026-11-16: 85% of 280 "out-of-band"
        // warns were that race, and the count grew with the day's turns until the spike alarm fired).
        log.session.info(res.newPhase === 'WAITING'
          ? 'interrupted wait restored at its turn end'
          : 'task handed back at its turn end', fields)
      } else {
        log.session.warn(parks ? 'standing routine parked after Walnut stopped its session'
          : res.newPhase === 'WAITING'
          ? 'interrupted wait restored after out-of-band session end'
          : 'task handed back after out-of-band session end', fields)
      }
    }
    return res.changed
  } catch (err) {
    log.session.warn('hand-back after session end failed', {
      taskId, sessionId, source,
      error: err instanceof Error ? err.message : String(err),
    })
    return false
  }
}
