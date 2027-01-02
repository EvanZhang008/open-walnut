/**
 * The ONE status the user sees for a task: whether it needs them and, when it is blocked, on
 * what. Five states, the same on the Board, the Org page, the task list and the phone:
 *
 *   needs    Needs you: the task's phase is NEED_ACTION (or a live prompt blocks on the user).
 *            Always says what to do: the prompt, the letter, the Board choice, the failure, or
 *            the session's own ask.
 *   read     To read: nothing is asked, only something to read (ToRead): it finished and its
 *            result is there, or its turn answered the user's message. These are not
 *            waiting, so they must not sit under Waiting or wear the needs ring.
 *   working  Working: a turn runs, or the task's own work goes on without one (its build, test
 *            run, CI run, deploy or land, which wakes it: ownWork), or its session's own work runs
 *            on after its turn (a background subagent or command, a team, a wakeup or a /loop:
 *            sessions/outliving-work.ts). Such a task is not finished and its work still runs,
 *            so it must not read Waiting.
 *   waiting  Waiting: really blocked outside its own work (a person's review or reply, another
 *            task, its lead, a set time, this machine, not started yet), or snoozed;
 *            `stuck` when it was in progress and nothing will wake it.
 *   done     Done: COMPLETE.
 *
 * The state is the task's own phase, never a guess that can contradict it: a surface that
 * reads letters, Board choices and reports on their own would count more "need you" than the
 * tasks' phases say. The task keeps its phase right itself: its turn's own report moves
 * it (session-hooks/builtins.ts), a standing routine goes back to WAITING at its turn's end
 * (phase.ts), its leader or the user may set it, and an answer is a message, which starts a turn.
 * The facts and the session's report (`task.status_report`) only give the words.
 *
 * Pure and browser-safe: the server (org counts, API payloads) and the web app import it.
 */

import type { WorkWords } from './sessions/task-record-types.js';
import { infraStopCause } from './session-error-kind.js';
import { thisMachine } from './own-machine.js';
import { CLOUD_BOX_HOST_ALIAS } from './hosts/cloud-box-host.js';
import type { BriefTask } from './brief-team.js';
import { endpointGaveUpWords, endpointWaitingWords } from './sessions/endpoint-unreachable.js';
import type { SessionEndpointWait, SessionUsageLimit } from './types.js';
import { limitAskWords, limitTimeWords, limitWaitingWords } from './sessions/usage-limit-model.js';
export { limitName, limitTimeWords } from './sessions/usage-limit-model.js';
export { claudeFamilyOf, fallbackBannerWords, fallbackEngineName, fallbackLimitReset, fallbackModelName } from './agents/fallback-engine-words.js';
import { snoozedUntil, startDateMs } from './snooze.js';
export { snoozedUntil, startDateMs };
import { cutEnd } from './text-cut.js';
import { cardAnswerReadings, type CardAnswer } from './card-answer.js';
export { cardAnswerReadings, type CardAnswer };
import { ASK_OPTIONS_MAX, ASK_OPTIONS_MIN, choiceCountHolds } from './ask-choice-count.js';
import type { ThreadCounts } from './org/thread-view.js';
import { outlivingLine, type OutlivingSource } from './sessions/outliving-work.js';
import type { SameAskFold } from './same-ask.js';
import type { JoinMark, MergeMark, StatusThreadLine, StatusThreadNew, StatusThreadSplit, ThreadMark } from './sessions/status-thread-types.js';
import { reportDecision, type AskMemory, type StatusDecision } from './ask-decision.js';
import { waitKindOf } from './wait-said.js';
import type { ActionItem } from './action-needed.js';
// The web reads Action needed through this module's alias (@open-walnut/user-status).
import { leftBelow, moreWords } from './action-needed.js';
export { ACTION_KINDS, ACTION_KIND_LABELS, leftTooLine, moreWords, openActions, ownLineIsItem, promptKind, wholeAskOf, withoutLeftToo, type ActionItem, type ActionKind } from './action-needed.js';
import { ERROR_OWNER_WORDS, USER_ERROR_WORDS, errorOwnerOf, usersErrorKind } from './sessions/session-error-owner.js';
import { clockTime } from './time-words.js';
import { lastSaidAt, newestSentenceAt, wordsWrittenAt, writtenAt, type ReportSentence } from './report-written.js';
import { waitsItsTurn } from '../lib/room-wait-words.js';

export type UserState = 'needs' | 'read' | 'working' | 'waiting' | 'done';

/**
 * On what a waiting task waits. `outside`: a review, a reply, a pipeline someone else runs, from
 * outside Walnut. `own` is a report's word only (FOR_USER_WAITING_ON own:): the task's own build,
 * test run, CI run, deploy or land runs and wakes it, which reads Working, never Waiting (ownWork).
 */
export type WaitKind = 'task' | 'time' | 'machine' | 'outside' | 'own' | 'you' | 'lead' | 'not-started' | 'stuck' | 'other';

/** What a task nobody started waits on, when nothing else is to say (deriveUserStatus writes it): its label says the same. */
export const NOT_STARTED_YET = 'Not started yet';

/** In the order every surface draws them: what needs the user first, finished work last. */
export const USER_STATES: readonly UserState[] = ['needs', 'read', 'working', 'waiting', 'done'];

/**
 * A state an older reader knows (an iOS build or a companion from before To read): To read was
 * Waiting with `toRead` set there. Pure; for a writer that must keep an older client's shape.
 */
export function legacyUserState(state: UserState): Exclude<UserState, 'read'> {
  return state === 'read' ? 'waiting' : state;
}

/** The state a stored status reads as: a To read an older server stored as Waiting with `toRead`
 *  (and no snooze) is To read. Every reader of a stored status reads it through this. Pure. */
export function storedUserState(s: Pick<UserStatus, 'state' | 'toRead' | 'snoozed'>): UserState {
  return s.state === 'waiting' && s.toRead && !s.snoozed ? 'read' : s.state;
}

/** The report kinds that name a wait outside the user by themselves (sessions/outside-wait.ts):
 *  `own` too, its own work that wakes it, which may park it on a trigger and reads Working. */
export const OUTSIDE_WAIT_KINDS: ReadonlySet<WaitKind> = new Set<WaitKind>(['task', 'lead', 'machine', 'outside', 'own']);

/** Someone other than the user is above it: its leader, or for Main and a lead their teams' side. */
export function hasAbove(input: Pick<UserStatusInput, 'hasLeader' | 'isMain' | 'isLead'>): boolean {
  return !!(input.hasLeader || input.isMain || input.isLead);
}

/**
 * On whom a waiting report waits. A task with no lead above it that says `lead` means another task (the
 * lead of the work it waits for, its VP), never the user: the status question keeps a wait on them for
 * needs-you. Read as theirs, a report that asks nothing of the user would stand in Needs you and be
 * re-checked and reminded again and again.
 */
export function reportWaitKind(report: Pick<StatusReport, 'waiting_kind'>, hasLeader: boolean): WaitKind | undefined {
  return report.waiting_kind === 'lead' && !hasLeader ? 'task' : report.waiting_kind;
}

/**
 * A waiting report that waits on the user in any phase: it names them as the kind ('you'; a status
 * answer's "you:" is read into it, session-hooks/builtins.ts). The phase rule of a report (sessions/report-phase.ts onUser) reads it the
 * same way. A wait on a clock, a check or anything else ("next check at 21:00") is no ask of theirs.
 */
export function reportWaitsOnUser(report: StatusReport): boolean {
  if (report.state !== 'waiting' || report.kindless_ask) return false;
  return waitKindOf(report) === 'you';
}

/** A waiting report whose wait is the user's to end: on them, or on nothing it names outside. */
export function waitIsUsers(report: StatusReport | null | undefined): boolean {
  if (report?.state !== 'waiting') return false;
  // An ask that named no kind of the user's own is no ask of theirs (readStatusReport).
  if (report.kindless_ask) return false;
  const kind = report.waiting_kind;
  return !(kind && OUTSIDE_WAIT_KINDS.has(kind));
}

/** The names a person reads, the same on every surface (since 2026-10-30; To read joined them
 *  2026-11-02). No other words for them: not "need you", "needs me", "handed back" or "stuck" as a state. */
export const USER_STATE_LABELS: Record<UserState, string> = {
  needs: 'Needs you', read: 'To read', working: 'Working', waiting: 'Waiting', done: 'Completed',
};

/**
 * The one word for a state in text an agent reads about one task (a status push, the subtask
 * count): "Snoozed" or "Waiting", never the people's tab name "Waiting / snoozed".
 */
export function stateWord(state: UserState, snoozed = false): string {
  if (state !== 'waiting') return USER_STATE_LABELS[state];
  return snoozed ? 'Snoozed' : 'Waiting';
}

/** What each name means, in one plain line (shown where a surface explains its tabs). */
export const USER_STATE_MEANINGS: Record<UserState, string> = {
  needs: 'The next move is yours (an answer, a review, a decision), and it is not snoozed.',
  read: 'Nothing is asked of you: it finished, or answered you, and there is something to read.',
  working: 'A turn is running, or its own work goes on (its build, test run, deploy) and wakes it.',
  waiting: 'It is blocked on something outside its own work (a person\'s review or reply, another task, a set time), or you snoozed it; until when is shown.',
  done: 'Finished.',
};

/** A count in those names: "3 Needs you", "2 To read", "8 Working", "2 Waiting / snoozed", "5 Completed". */
export function stateCountLabel(state: UserState, n: number): string {
  return `${n} ${USER_STATE_LABELS[state]}`;
}

/** The session's own report of its last turn, in the user's words (self-report FOR_USER_*). */
export interface StatusReport {
  state?: UserState;
  /** needs: the one thing the user must decide or do. */
  ask?: string;
  waiting_kind?: WaitKind;
  /** waiting: on what exactly. */
  waiting_on?: string;
  /** Where the work stands, one sentence. */
  now?: string;
  /** Who does what next, one sentence. */
  next?: string;
  /** When this report was stored (ISO): which report it is. Its sentences may be older (`written`). */
  at: string;
  /** When a sentence kept from the report before was written (ISO); one not named here is as new as the report. Set by the
   *  task writer alone (report-written.ts). */
  written?: Partial<Record<ReportSentence, string>>;
  /** When the turn it reports on ended (ISO); absent on a report an older Walnut stored. */
  turn_ended_at?: string;
  /** The phase move this report itself caused (reportWithOwnMove): the `phase_changed_at` that write gave
   *  the task (`moved`), and this report's own `at` then (`report`), so a report made from this one later
   *  does not take the move over. Written by the task writers only; absent on a report that moved nothing
   *  and on one an older Walnut stored. */
  own_move?: { moved: string; report: string };
  /** needs: when the task began asking the user, kept across its reports while each one asks
   *  (sessions/user-spoke.ts needsSinceOf); absent on a report an older Walnut stored. */
  needs_since?: string;
  /** needs: when this decision (its ask_id) began to be asked without a break, however reworded
   *  (sessions/user-spoke.ts askSinceStamp): the time the user's own words for it must follow. */
  ask_since?: string;
  /** needs: the task asks it knowing what he wrote to it: it was told his words, or said what changed since (ask-repeat.ts); kept while it goes on asking
   *  it (open-ask-kept.ts heardCarried). Words of his that wait for an answer on its card hold such a question back no more (org/card-decision.ts decisionOn). */
  ask_heard?: true;
  /** The turn it reports on answered a message a person sent (sessions/report-phase.ts
   *  answeredPerson): its words are for the user to read, so it never parks the task. */
  answered_person?: boolean;
  /** The turn left him an emoji on his message and nothing to read (sessions/report-phase.ts personsAnswer); `owed`: what he
   *  asked still waits, and the next turn that says something answers him. Absent on a report an older Walnut stored; an older
   *  one keeps it unread. */
  reacted?: 'settled' | 'owed';
  /** needs: how the user answers (AskForm.kind); left out = text. */
  ask_kind?: AskKind;
  /** needs, single or multi: the few options worth showing. */
  ask_options?: AskOption[];
  /** needs: the detail behind the ask, shown under More. */
  ask_more?: string;
  /** needs: which of the user's own kinds the ask is, and why (org/user-kind.ts). */
  ask_own?: { kind: string; why: string };
  /**
   * The report named an ask but no kind of the user's own: the ask is no ask of the
   * user, so it reads as a report to its lead (waiting_kind lead, its words in waiting_on), and a
   * task with no lead above it reads as finished, to read and close.
   */
  kindless_ask?: true;
  /** The ask is the session's own write (task_report_set), kept over its turn-end summaries while it
   *  asks the same decision (sessions/own-ask-write.ts). */
  ask_by_self?: true;
  /** When the task's own session wrote this report itself (task_report_set), any state: the status
   *  answer of that same turn keeps it as written (sessions/own-ask-write.ts ownWriteOfTurn). */
  own_write_at?: string;
  /** The status rules it was asked under (STATUS_RULE_VERSION); absent = before 2026-11-02, when a
   *  task's own build read as a wait (status-reconcile.ts asks such a wait again once). */
  rule?: number;
  /** Who wrote it when not the task's own session (sessions/report-set.ts): its lead, VP or Main
   *  (`task:<id>`), or a person. The task's next own report replaces it. */
  by?: StatusLineBy;
  /** The setter task's title, for display. */
  by_name?: string;
  /** Writer session, set only by trusted writer paths, never from a body; absent = unknown (older report). */
  session_id?: string;
  /** `local`: a person on the primary wrote it (sessions/report-set.ts, a request with no caller
   *  header only), never from a body. A `by: human` without it is an older record, which may be an
   *  unresolved session caller: its source reads unknown. */
  source_host?: 'local';
  /** needs: the session said its ask is the same decision as the open ask of this task in its tree
   *  (FOR_USER_ASK_SAME, same-ask.ts): the user sees it once, from the deeper of the two. */
  same_as?: string;
  /** needs, as said only: the session said its ask is the one it handed a node above it in this
   *  request (FOR_USER_ASK_SAME: rq-…, handed-asks.ts); never stored, the report becomes a wait on it. */
  same_as_request?: string;
  /** waiting: the ask it handed that node to put before the user (handed-asks.ts handedReport). */
  handed_ask?: { request: string; taskId: string; ask?: string };
  /** needs: the session said its ask is a different decision from the ones its tree asks
   *  (FOR_USER_ASK_SAME: different): Walnut's word test never folds it. */
  ask_distinct?: true;
  /** Explicit owner bound to the decision it held when referenced, not a free-form task link. */
  /** `thread`: the card it points at (org/card-pointer.ts), `at` when it was set,
   *  `told_at` when the task was told he replied there (sessions/card-answered.ts).
   *  `standing`: the mark it gives way by (sessions/standing-pointer.ts), another
   *  team's place; `quiet` when that place's title may not be told.
   *  `unanswered`, beside `told_at`: what it was told is that the place ended with no answer of his (sessions/letter-answered.ts),
   *  or, of a task, with a line in its chat that names no question (decision-owner.ts overByALine).
   *  `letter`: the open letter it points at (sessions/letter-pointer.ts), its id in `taskId` too, so an
   *  older Walnut finds no such task and shows the ask; `machine`: the one whose sign-in it waits for.
   *  `apart`, `answered_at`: written by an older Walnut. `apart`: the task it names asked him something else,
   *  so the pointer holds no more. `answered_at`: he wrote in that task's chat while it asked the named ask.
   *  `named`: the session itself named that card, which asks one question: his answer to this ask is one to
   *  that question too (sessions/decision-twins.ts). Never on a place Walnut found by the ask's words. */
  decision_owner?: { taskId: string; decisionId?: string; askKey: string; thread?: string; at?: string; told_at?: string; standing?: string; quiet?: true; letter?: string; machine?: string; apart?: 'other' | 'unread' | 'ended'; answered_at?: string; named?: true; unanswered?: true };
  /** needs: the place this ask named that was no pointer, once its session was told so (sessions/status-question.ts). */
  same_as_unbound?: string;
  /** needs: the decision this ask is (ask-decision.ts): the one its session named by its id or
   *  asked again in its very words, else a new one. Absent on a report an older Walnut stored. */
  ask_id?: string;
  /** needs: the other ids the task asked this same question under, before it said they are one (org/ask-named-again.ts): his words that name one of them are to this one. */
  ask_also?: string[];
  /** needs: the ids of earlier questions in these very words that it is not, as its session said ("new"): its words never join it to them (org/ask-apart.ts). */
  ask_apart?: string[];
  /** needs: how many times the session named something really new about the decision (FOR_USER_ASK_NEW). */
  ask_rev?: number;
  /** needs: the last thing it named as new. */
  ask_new?: string;
  /** needs: the key of its words when an older Walnut stored it with no id (a watch armed on it then). */
  ask_legacy_key?: string;
  /** needs: the session itself named this decision this turn (FOR_USER_ASK_ID: <its id>), not Walnut
   *  from the words. Only then does the id alone keep an answer given above (same-ask.ts answerHolds). */
  ask_said?: true;
  /** As said only, on a report that asks nothing: why its open question is over (open-ask-kept.ts); never stored. */
  close_why?: string;
  /** As said only: the id of the question `close_why` is about, where he is asked more than one; never stored. */
  close_ask?: string;
  /** needs, a question kept past a report that did not ask it (open-ask-kept.ts): what that report said of
   *  the work. Who asks where the work stands, or what the task just told its lead, reads it (turn-said.ts workReportOf). */
  turn_said?: TurnSaid;
  /** Any other report: the decision the task last asked, so asking it again soon keeps its id. */
  last_ask?: AskMemory;
  /** Its word on each of its threads (FOR_USER_THREAD, sessions/status-threads.ts): written to the threads, never stored here. */
  threads?: StatusThreadLine[];
  /** Subjects it follows that no thread covered (FOR_USER_THREAD_NEW): opened as threads, never stored here. */
  threads_new?: StatusThreadNew[];
  /** The thread its ask is about (FOR_USER_ASK_THREAD, a thread id): the ask is placed there, never stored here. */
  ask_thread?: string;
  /** Titles for its untitled threads (FOR_USER_THREAD_TITLE), each with its newest message when asked: written to them, never stored here. */
  thread_titles?: ThreadMark[];
  /** Its threads whose answer he reacted to (FOR_USER_THREAD_SEEN), likewise: marked known, never stored here. */
  threads_seen?: ThreadMark[];
  /** His messages it said are another subject than the thread they joined for coming right after (FOR_USER_THREAD_SPLIT): split out, never stored here. */
  threads_split?: StatusThreadSplit[];
  /** Every join the question asked about, whatever the answer said: its mark comes off, never stored here. */
  joins_checked?: JoinMark[];
  /** Its threads holding a title that it said repeat the thread they read like (FOR_USER_THREAD_MERGE): merged, never stored here. */
  threads_merge?: MergeMark[];
  /** Every thread holding a title the question asked about: merged or titled, never stored here. */
  merges_checked?: MergeMark[];
  /** Its state came from its thread lines, not FOR_USER_STATE (status-threads.ts settleStateFromThreads). */
  from_threads?: true;
}

/** The status rules a report is asked under: 2 = the task's own build, test run, deploy or land is
 *  working, not waiting (2026-11-02). */
export const STATUS_RULE_VERSION = 2;

/** How the user answers an ask: yes or no, one of a few options, several of them, or their own words. */
export type AskKind = 'yes_no' | 'single' | 'multi' | 'text';
/** One choice: its label, a line of why (`detail`), and whether the asker recommends it (ask-options.ts reads them). */
export interface AskOption { id: string; label: string; detail?: string; recommended?: boolean }
export const ASK_KINDS: readonly AskKind[] = ['yes_no', 'single', 'multi', 'text'];
export const ASK_SUMMARY_MAX = 120;
export const ASK_MORE_MAX = 2000;
// How many options a choice offers, one rule for every door (ask-choice-count.ts).
export { ASK_OPTIONS_MAX, ASK_OPTIONS_MIN, choiceCountHolds };

/**
 * A session's ask in a shape a person answers in one click: a clear short summary, only options
 * worth choosing between (filler just takes up space), an answer by yes / no, single or multiple
 * choice in preference to text, and an optional `more` section. `ask` stays its plain text for
 * older readers. Yes / No carry no options (ids `yes`, `no`); single and multi carry 1 to 5 (one
 * to pick several from is a single); text none.
 */
export interface AskForm {
  summary: string;
  /** The ask whole, when `summary` is only its head: a card that asks him shows every word of it. */
  full?: string;
  more?: string;
  kind: AskKind;
  options?: AskOption[];
}

/** Who wrote a task's own line; `unknown` = an unresolved session caller, never read as a person. */
export type StatusLineBy = 'self' | 'human' | 'unknown' | `task:${string}`;

/**
 * The task's own words for where it stands. Each task keeps its own line, and its VP can change
 * it: the concrete ask when it needs the user, on whom or what it waits when waiting, its next
 * step when working. From its current report
 * (its turn-end self-report, or a change its lead, VP, Main or a person made), only while that report
 * says the state the facts give.
 */
export interface StatusLine {
  text: string;
  by: StatusLineBy;
  byName?: string;
  at: string;
  /** Writer session of its report (StatusReport.session_id); absent = unknown. */
  sessionId?: string;
}

/** One thing a close left for him: `words` as an ask of its own, `plain` beside a question, `box` the id his words in its box name
 *  (sessions/hold-box.ts), `choice` the open Board choice it is, asked as that, `letter` the letter it is, which his Needs you lists itself,
 *  `decision` the id of a question a card may ask too, so the two are known as one. */
export interface HeldLine { words: string; plain: string; box?: string; form?: AskForm; id?: string; decision?: string; choice?: { id: string; board: string; title: string }; letter?: string }

/** The facts a status is derived from. Everything optional: a missing fact never invents a state. */
export interface UserStatusInput {
  phase?: string;
  /** Legacy `status: 'done'` rows. */
  status?: string;
  /** The task has (or had) a session. */
  hasSession?: boolean;
  /** Its start waits for a free slot on a host (Task.start_queue, sessions/start-queue.ts). */
  startQueue?: { host?: string; reason?: string; mac_why?: string; wait_for_pod?: true; wait_for_companion?: true; paced?: true } | null;
  /** Its last start was refused or failed and no session ran since: why ("Did not start: ..."). */
  startFailed?: string | null;
  /** Its start is on the way: the start made its session record and the CLI is not up yet
   *  (Task.last_start 'starting', or the record still `awaiting_spawn`). */
  startInFlight?: boolean;
  /** Its session's process status (running / idle / stopped / error). */
  processStatus?: string;
  /** Its session's own work that runs on after its turn (sessions/outliving-work.ts): a background
   *  command or subagent, its agent team, a wakeup or a /loop it armed. Read only with a live process. */
  outliving?: readonly OutlivingSource[];
  /** This server cannot see its session's outliving work yet (no live object of it: an ACP session
   *  after a restart until its first use); `outliving` is then no answer. */
  outlivingUnknown?: boolean;
  errorMessage?: string | null;
  /** Why its session stopped (SessionRecord.status_reason): a lost host is Walnut's to recover. */
  errorReason?: string | null;
  /** Its session's error class (SessionRecord.errorKind): 'infra' = the machine's, not the work's. */
  errorKind?: string | null;
  /** A restart killed its session (SessionRecord.restartLoss): only a loss of its current death
   *  that recovery still holds (queued, sent) or gave up on; the sync drops every other. */
  restartLoss?: { state: string; cause?: string } | null;
  /** Its last turn could not reach the model endpoint (SessionRecord.endpointWait): Walnut waits for
   *  it and continues the turn (sessions/endpoint-wait.ts), so it waits on its machine, not the user,
   *  until the wait gives up. The sync passes it only while no turn runs. */
  endpointWait?: Pick<SessionEndpointWait, 'state' | 'url' | 'where' | 'since' | 'resumes' | 'gaveUpWhy' | 'probeError' | 'cause' | 'needs' | 'ran' | 'installed' | 'updated' | 'respawnError'> | null;
  /** Its last turn hit the subscription's usage limit (SessionRecord.usageLimit): Walnut continues it
   *  at the reset (sessions/usage-limit-wait.ts), so it waits on the reset, not the user, unless the
   *  user turned that off or the wait gave up. The sync passes it only while no turn runs. */
  usageLimit?: Pick<SessionUsageLimit, 'state' | 'engine' | 'window' | 'resetsAt' | 'dueAt' | 'resetsFrom'> | null;
  /** Its session's host, when nothing reaches that host now (its link is down): a live session, or
   *  a task whose work is under way, reads Waiting on its machine at once, not after the five
   *  minutes the session record takes. */
  hostDown?: string | null;
  /** Why, where Walnut knows it: its pod's own words while that went down by itself (core/pods/types.ts `down`). */
  hostDownWhy?: string | null;
  /** Its session's own pod is being woken from its sleep now: how far that is, in a sentence. */
  podWaking?: string | null;
  /** Its project has an open lead (a VP), who restarts what Walnut could not. */
  projectLead?: boolean;
  /** Its leader is still open (false: it completed, and a failure goes past it to the VP or Main). */
  leaderOpen?: boolean;
  /** The org has an open Main, who takes the failures of a task with no lead and no VP. */
  hasMain?: boolean;
  /** Walnut retries its failed turn by itself at this time (session-auto-continue.ts, ISO). */
  autoRetryAt?: string | null;
  /** A message to its session was parked, never delivered, since the phase last moved: the reason. */
  undeliveredMessage?: string | null;
  /** When its session's status last moved (ISO). */
  statusSince?: string | null;
  /** A live permission prompt or question the session is blocked on. */
  pendingPermissionTool?: string | null;
  /** An unanswered action_required letter this task sent (its subject). */
  openLetter?: string | null;
  /** An open review letter this task sent (its subject): only names what the user does (category). */
  openReview?: string | null;
  /** Main or a lead: its Threads, the user's own requests to it (org/thread-view.ts threadCounts). */
  threads?: ThreadCounts | null;
  /** An unanswered Board choice about this task (its title). */
  openChoice?: string | null;
  /** When that choice was last written on its Board (ISO); null = no time recorded (older Board). */
  openChoiceAt?: string | null;
  /** The Board it is on (its owner task) and its id, for the re-check (sessions/needs-recheck.ts). */
  openChoiceRef?: { board: string; id: string } | null;
  /** A refused close left that choice for him: no later report takes it off his Needs you. */
  openChoiceLeft?: boolean;
  /** Titles of tasks this task's session waits on for a reply. */
  waitingOnTasks?: readonly string[];
  /** Armed triggers that will wake this task (their names), each watching something outside it. */
  triggers?: readonly string[];
  /** Armed triggers that watch its own work (watches:"own", CronJob.ownWork): its build, test run,
   *  CI run, deploy or land goes on, and the result wakes it. Working, never a wait (2026-11-18). */
  ownWorkTriggers?: readonly string[];
  /** Enabled scheduled routines that run in this task's session, with their next run (ISO). */
  schedules?: readonly { name: string; nextAt?: string | null }[];
  waitUntil?: string | null;
  /** When the soonest snooze it set on a thread ends (ISO): it is woken then (org/thread-snooze-times.ts snoozeWakesTask). */
  threadSnoozeUntil?: string | null;
  /** The task has a leader (a parent task). */
  hasLeader?: boolean;
  /** Its open subtasks: their news (a completion, an error) wakes it. */
  openWorkers?: number;
  /** Titles of its subtasks at work now (in progress or parked on their own wait): their news wakes it. */
  workersAtWork?: readonly string[];
  /** Main (org_role 'main'): the user's next message or a team's news wakes it, never a timer. */
  isMain?: boolean;
  /** Its last message since its latest hand-back (sessions/last-words.ts), for a turn that left no report. */
  lastWords?: string | null;
  /** A person set its current NEED_ACTION themself (sessions/person-needs.ts): their own ask. */
  markedByPerson?: boolean;
  /** A program's run nobody else has written to (types.ts isProgramRunTask: an imported one, or one
   *  a plugin's job runs in Walnut): nobody asked for its turns, so with no real ask it waits on that program. */
  programRun?: boolean;
  /** When a person last sent one of its sessions a message (ISO): an ask of its report older than that was answered. Never his answer to
   *  another question of the task, by the decision his message names (sessions/person-inputs.ts). */
  personSpokeAt?: string | null;
  /** When he last answered that question: his press, words from its own box, or words its task said answer it (sessions/person-inputs.ts answeredAt). */
  personAnsweredAt?: string | null;
  /** A lead (org_role 'lead'): like Main, never closed. */
  isLead?: boolean;
  /** A session's close left these for the user (result_report.owed, sessions/owed-to-user.ts):
   *  Needs you until they are settled, whatever its later turns report. `ask`: the first of them, in the words he reads
   *  ('' when each is a letter or a Board choice, asked as that). `items`: every one that is asked nowhere else (sessions/hold-items.ts). */
  owedHold?: { ask: string; at: string; items?: HeldLine[] } | null;
  /** Of those, the questions the task asked before: each in a box of its own also while its report asks another. */
  heldQuestions?: { at: string; items: HeldLine[] };
  /** The question of its current report waits at another place, or was answered there or above: it does
   *  not speak before the hold (user-status-sync.ts shownStatusOf). */
  reportAskElsewhere?: boolean;
  /** A person's start its isolated workspace holds for them (workspaces/decisions.ts workspaceHoldAsk): what to do. */
  workspaceHold?: string | null;
  /** When the phase last moved (a turn's end, a park). A report older than this was written
   *  before the latest turn and only lends its words, never the state. */
  phaseChangedAt?: string | null;
  report?: StatusReport | null;
  /** What it said while at work since (Task.work_words): the words shown while newer than the report's. */
  workWords?: WorkWords | null;
  /** Its session's turn-end report is still to come (sessions/report-pending.ts). */
  reportPending?: boolean;
  /** Task.due_date: a date (YYYY-MM-DD, the end of that day here) or a full ISO time. */
  dueDate?: string | null;
  /** When its team was stopped in one step, not resumed since (Task.team_stop on its team's root). */
  teamStoppedAt?: string | null;
  /** When an armed trigger of the task last ran its check (ISO): shown, never counted as a check. */
  checkRanAt?: string | null;
  /** When a trigger armed to watch this task's ask of the user (watches:"ask") last checked it
   *  without an error (ISO, to 10 minutes): that run confirms the ask, so it counts as a check. */
  askCheckedAt?: string | null;
  /** The start date it is snoozed until, while that is still to come (snooze.ts snoozedUntil). */
  snoozedUntil?: string | null;
}

/** A closed task counts as already verified, since it is mostly the user who closes it. This holds
 *  for every task: every agent-facing text that lists or reports tasks says it. */
/** The ask of a task handed back only because its turn ended, with nothing asked of its own
 *  (user-status-sync.ts holds it a moment: the next turn often starts within seconds). */
/** The ask an older build stored for a bare hand-back: read only to recognise a stored status. */
export const HANDED_BACK_ASK = 'Its turn ended and handed the task back to you: read it and reply.';

/**
 * Nothing is asked of the user, only something to read. Needs you holds real asks only, so a
 * finished run, a finished task or a Q&A answer never sits there on Walnut's own
 * sentences. `result`: its own report says it finished and no lead
 * checks it. `answer`: its turn answered the user's message. `turn`: its turn ended with no report
 * asking anything (its last words, sessions/last-words.ts, once read). Each reads To read with these
 * words in `waitingOn` (under Waiting it would look like the task waits on the user),
 * while its phase keeps it on the user's list; a routine run's `result` (and a triage run's `turn`)
 * closes itself (routines/run-close.ts).
 */
export type ToRead = 'result' | 'answer' | 'turn';
export const RESULT_TO_READ = 'The result is ready';
export const ANSWER_TO_READ = 'It answered your question';
export const TURN_TO_READ = 'Its turn ended without asking you anything';
const LAST_WORDS_LEAD = `${TURN_TO_READ}; its last words: "`;
/** A hand-back's line with the words its last turn ended with (sessions/last-words.ts). Pure. */
export function turnToReadLine(lastWords: string | null | undefined): string {
  return lastWords ? `${LAST_WORDS_LEAD}${lastWords}"` : TURN_TO_READ;
}
/** The last words a hand-back's line carries ({@link turnToReadLine}), or '' for a line without them. Pure. */
export function lastWordsOfStatus(s: Pick<UserStatus, 'toRead' | 'waitingOn'> | null | undefined): string {
  const w = s?.toRead === 'turn' ? s.waitingOn ?? '' : '';
  return w.startsWith(LAST_WORDS_LEAD) && w.endsWith('"') ? w.slice(LAST_WORDS_LEAD.length, -1).trim() : '';
}
/** The wait of a program's run whose turn ended with no real ask (UserStatusInput.programRun): an
 *  imported one or one a plugin's job runs in Walnut, so it names no place. */
export const PROGRAM_RUN_WAIT = 'The program that runs it: its turn ended without asking you anything';
/** A task with no session that a person or a lead set to NEED_ACTION by hand. */
export const MARKED_ASK = 'It was set to need you by hand: open it.';
/** A worker that reported its work finished, for its lead to check and close. */
export const LEAD_CLOSE_WAIT = 'Its lead, to check the result and close it';
export const COMPLETE_IS_VERIFIED = 'A COMPLETE task counts as verified by the user: write it as done, never as waiting on their check or test, and never remind them of it.';

export interface UserStatus {
  state: UserState;
  /** Where the work itself stands, on a task whose open question outlived its report (StatusReport.turn_said):
   *  the status it would show with no question. His Needs you never reads it; its lead's note, a wait and
   *  whoever asks what the task just told do (workStatusOf). Absent: the status says both. */
  work?: WorkStatus;
  /** waiting only. */
  kind?: WaitKind;
  /** needs: what the user must do. */
  ask?: string;
  /** needs from a Board choice: the Board it is on (its owner task) and the choice's id. */
  choice?: { board: string; id: string };
  /** needs: where the ask lives, so a surface can take the user there: a prompt in the
   *  session, a letter in the inbox, a choice on the Board, a failed session, or the
   *  session's own question at the end of its turn. */
  /** 'thread': a thread waiting on him, on a task with Threads on (taskThreadNeeds); Main's and a lead's never (they carry counts). */
  /** 'approval': an approval its session asked for (action-needed.ts). */
  source?: 'prompt' | 'letter' | 'choice' | 'error' | 'session' | 'thread' | 'approval';
  /** needs: `ask` is a close's hold read back (result_report.owed, sessions/owed-to-user.ts), the
   *  items the user still has of a task its session tried to close. A later close never counts it
   *  as a new item of his, however stale this status is against the hold (2026-11-20: the status
   *  still read the first hold's words when a second hold had added an item, and the close nested
   *  them: "Left for you: 1) ... 2) Left for you: 1) ..."). Also on a wait whose `snoozed.ask` is one. */
  heldAsk?: true;
  /** With `heldAsk`: where its report's own question waits, or was answered, meanwhile (sameAsk, but for its words). It keeps the
   *  evidence of an answer there for the next derive, and for telling the task. */
  heldFold?: Omit<SameAskFold, 'ask'>;
  /** Main or a lead: what its Threads hold for the user (shown, waiting on him, the newest's title).
   *  The Org page shows them as threads; the node itself is never Needs you (orgNodeNeverNeeds). */
  threads?: ThreadCounts;
  /** waiting: on whom or what, in words. read: what there is to read. */
  waitingOn?: string;
  now?: string;
  next?: string;
  /** waiting: when it next checks by itself (its wait_until, ISO), for the UI to format. */
  until?: string;
  /** When these words were written (ISO), however often Walnut stored them again. */
  at?: string;
  /** The time of the report this was read from, when it is another than `at`: which report, for code that ties the two
   *  (report-written.ts statusReportAt). No surface shows it. */
  reportAt?: string;
  /** Writer of the report's now/next only: paths in them open in that session. */
  reportBy?: StatusLineBy;
  reportSessionId?: string;
  /** Writer of `ask`, only when it is the current report's own ask or waiting_on; absent = unknown. */
  askBy?: StatusLineBy;
  askSessionId?: string;
  /** Writer of waitingOn, only when it is the report's own waiting_on (copied or quoted); absent on Walnut's words. */
  waitingBy?: StatusLineBy;
  waitingSessionId?: string;
  /** Nothing of its report was written for a day or more while the task is not running. */
  stale?: boolean;
  /** The machine stopped it (a lost host, a restart, a dead process), not its work: Walnut
   *  resumes it, its lead restarts it when Walnut cannot (machineStop). */
  stoppedBy?: 'machine';
  /** Its session's usage limit stopped it (SessionRecord.usageLimit): every surface reads "Limited"
   *  with the reset. `auto`: Walnut continues it by itself at `dueAt`. */
  limit?: { engine: string; window?: string; resetsAt?: string; dueAt?: string; auto: boolean;
    /** The reset was read from the limit's own words ("try again in 2 hours"): said as "about". */
    estimate?: boolean };
  /** Its due date has passed (`overdue`) or comes within a day (`soon`); absent otherwise
   *  (2026-10-28, the Grok Bot study: deadlines in the status). `at` is the due date as set. */
  due?: { at: string; state: 'overdue' | 'soon' };
  /** needs from its own session: when the ask was last confirmed (ISO): by the session at a turn
   *  end (`checkedBy` session), or by a trigger it armed to watch that ask (`check`, watches:"ask").
   *  Any state but needs: when a later turn end kept words written before it (`at`).
   *  Every other needs is Walnut's live record (a prompt, a letter, a choice, an error) and
   *  carries none. */
  checkedAt?: string;
  checkedBy?: 'session' | 'check';
  /** When an armed trigger of the task last ran (ISO, to 10 minutes): it watches the task, which
   *  is not proof this ask still holds, so it never counts as a check. */
  watchedAt?: string;
  /** needs from its session, confirmed by the session longer ago than UNVERIFIED_AFTER_MS:
   *  the user may have done it outside Walnut, so it reads "not verified", never as fact
   *  (2026-10-28: asks that were already resolved were still shown as open). */
  unverified?: boolean;
  /** Between a turn's end and its report (sessions/report-pending.ts): the report decides the
   *  status in a moment, so a change into this is no news (sessions/status-push.ts). */
  transient?: boolean;
  /** Snoozed by its start date (snooze.ts): `until` as set, and the ask it would make of the user
   *  now, which no surface raises until then. Absent on a task that is not snoozed. */
  snoozed?: { until: string; ask?: string };
  /** The task's own line (StatusLine); absent when no current report gives words for its state. */
  line?: StatusLine;
  /** needs from its own report: the ask in a one-click shape (AskForm). */
  askForm?: AskForm;
  /** read: nothing is asked of the user, only this to read (ToRead). */
  toRead?: ToRead;
  /** needs or read: what the user does with it, the head of its line under Needs you (NeedsCategory). */
  category?: NeedsCategory;
  /** working with no turn running: its own work goes on and wakes it (ownWork): a live process
   *  that carries on, an armed watch on it, or its wait clock. */
  carriesOn?: 'process' | 'watch' | 'clock';
  /** The questions its subtasks ask the user, rolled up through each leader (rollUpAsks): origin
   *  named, its options kept, never a snoozed or a finished subtask's. Its own ask is `ask`. Read
   *  by agents (task_get, task_list rows), so a VP or Main sees every ask below a direct report
   *  without walking its tree; the Org page groups by topLevelOf from the same statuses. */
  asks?: RolledAsk[];
  /** A task whose own ask a task below it already asks (same-ask.ts foldSameAsk): it reads Waiting
   *  on that task (kind task), so the user sees the decision once, from the deepest task. Kept while
   *  it holds the same report, so answering the deeper task settles both. */
  sameAsk?: SameAskFold;
  /** A task whose own question a lead, VP or Main answered for the user (same-ask.ts answeredAbove):
   *  it reads Waiting on itself to act on that answer, never Needs you, while it asks the same. */
  answeredFor?: { by: string; byTitle: string; at: string; ask: string; sessionId?: string };
  /** An org node's own question to the user, folded into its chat (asOrgNode: it reads Waiting on
   *  the user, never Needs you): what a lead or Main above it answers with task_send answers_ask. */
  chatAsk?: string;
  /** Where that folded question lives: its report (absent), a Board choice (with `choice`), a prompt
   *  open in its session, or a decision letter, so it is settled there (sessions/ask-settle.ts). */
  chatAskFrom?: 'choice' | 'prompt' | 'letter';
  /** needs from its own report: the decision it asks (ask-decision.ts). Every surface tells a change
   *  of the ask by its `key`, never by its words. */
  decision?: StatusDecision;
  /** Every open thing it asks of the user, each answered and snoozed on its own (action-needed.ts):
   *  an approval, a session's prompt, a decision letter, a Board choice, its own ask. Absent when none. */
  actions?: ActionItem[];
  /** needs: how many more questions wait on him for this task than the one `ask` says (action-needed.ts withMore). Absent: none. */
  more?: number;
  /** needs through an action while its turn still runs (action-needed.ts applyActions): its row says Working too. */
  working?: true;
  /** Its lines, each with its own state (task-lines.ts): what it asks, does and waits on at once. */
  lines?: import('./task-lines.js').TaskLine[];
}

/** The report source fields of a status, for a rebuilt status that keeps its `now`/`next`. Pure. */
export function reportSourceOf(s: Pick<UserStatus, 'reportBy' | 'reportSessionId'>): Pick<UserStatus, 'reportBy' | 'reportSessionId'> {
  return { ...(s.reportBy ? { reportBy: s.reportBy } : {}), ...(s.reportSessionId ? { reportSessionId: s.reportSessionId } : {}) };
}

/** One question a subtask asks the user, as its leader carries it up: asks roll up level by
 *  level, and answering one at the leader answers the task that asked. */
export interface RolledAsk {
  /** The task that asks (answering it answers this task). */
  id: string;
  title: string;
  ask: string;
  form?: AskForm;
  /** When the asking task last checked it. Its age (unverified) is read at the asking task: kept
   *  off the rolled copy, so a clock passing rewrites no leader's status. */
  checkedAt?: string;
  /** The direct subtask it came up through, when that is not the asking task itself. */
  via?: string;
  /** The decision it is (ask-decision.ts). */
  decision?: StatusDecision;
  /** What else that task asks him: the things its close left for him, each in its words, and how many more questions wait (action-needed.ts leftBelow). */
  also?: string[];
}

/** At most this many questions ride one task's status. */
export const ROLLED_ASKS_MAX = 12;

/**
 * Whether a subtask's own status is a question its leader carries up (rollUpAsks) and so makes the
 * leader read Needs you (worker-status.ts): a real ask of the user, not snoozed. An approval is the
 * person's own yes (action-needed.ts), never a decision a leader carries; a Needs you with no ask
 * names nothing to answer (2026-12-17: a worker's pending approval turned its leader into Needs you
 * with no ask, and the leader's own Working report could not change it). One rule for both.
 */
export function askRollsUp<S extends Pick<UserStatus, 'state' | 'ask' | 'source' | 'snoozed'>>(s: S | null | undefined): s is S & { ask: string } {
  return !!s && !s.snoozed && s.state === 'needs' && !!s.ask?.trim() && s.source !== 'approval';
}

/** An approval asked while its turn runs (action-needed.ts): the person's yes, shown with its
 *  buttons on his own screens; for its leader and the org above it the task still works. */
export function approvalAtWork(s: Pick<UserStatus, 'state' | 'source' | 'working'> | null | undefined): boolean {
  return s?.state === 'needs' && s.source === 'approval' && s.working === true;
}

/**
 * The questions under a task: each direct subtask's own ask (when it asks the user and is not
 * snoozed), then the ones it carries itself, never one twice and never a finished one. Pure.
 */
export function rollUpAsks(
  children: ReadonlyArray<{ id: string; title: string; phase?: string; status?: string; user_status?: UserStatus }>,
  selfId?: string,
): RolledAsk[] {
  const out: RolledAsk[] = [];
  // Its own ask is its own `ask`, never one it carries (a parent loop would bring it back up).
  const seen = new Set<string>(selfId ? [selfId] : []);
  const push = (a: RolledAsk) => { if (!seen.has(a.id) && out.length < ROLLED_ASKS_MAX) { seen.add(a.id); out.push(a); } };
  for (const c of children) {
    const s = c.user_status;
    if (c.phase === 'COMPLETE' || c.status === 'done' || !s || s.snoozed) continue;
    if (askRollsUp(s)) {
      const also = leftBelow(s);
      push({
        id: c.id, title: c.title, ask: s.ask.trim(), ...(s.askForm ? { form: s.askForm } : {}),
        ...(s.checkedAt ? { checkedAt: s.checkedAt } : {}), ...(s.decision ? { decision: s.decision } : {}), ...(also.length ? { also } : {}),
      });
    }
    for (const a of s.asks ?? []) push({ ...a, via: c.id });
  }
  return out;
}

/** "2 hours ago", "3 days ago". */
export function agoWords(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} hour${h === 1 ? '' : 's'} ago` : `${Math.round(h / 24)} days ago`;
}

/** The words every surface prints under a session's or a Board choice's "needs you": when it was
 *  last checked, or that it is not verified. Null for Walnut's own live records (a prompt, a letter). */
export function checkedLine(s: Pick<UserStatus, 'state' | 'source' | 'checkedAt' | 'watchedAt' | 'unverified'> | null | undefined, nowMs: number = Date.now()): { text: string; unverified: boolean } | null {
  if (s?.state !== 'needs' || (s.source !== 'session' && s.source !== 'choice')) return null;
  const at = Date.parse(s.checkedAt ?? '');
  // A Board choice with no recorded time was never checked (stampChoiceChecked).
  if (!Number.isFinite(at)) return s.source === 'choice' && s.unverified ? { text: 'Not verified: no check recorded, may be done already', unverified: true } : null;
  const ran = Date.parse(s.watchedAt ?? '');
  const watched = Number.isFinite(ran) ? `; its trigger ran ${agoWords(nowMs - ran)}` : '';
  if (s.unverified) return { text: `Not verified: last checked ${agoWords(nowMs - at)}, may be done already${watched}`, unverified: true };
  return { text: `Checked ${agoWords(nowMs - at)}${watched}`, unverified: false };
}

/** A session's "needs you" is asked again after this (sessions/needs-recheck.ts). A test server
 *  shortens it with WALNUT_NEEDS_RECHECK_MS (a minute at least); the browser reads none. */
const recheckEnv = typeof process !== 'undefined' ? Number(process.env?.WALNUT_NEEDS_RECHECK_MS) : NaN;
export const NEEDS_RECHECK_MS = Number.isFinite(recheckEnv) && recheckEnv >= 60_000 ? recheckEnv : 4 * 60 * 60_000;
/** ...and reads as not verified once it went this long unconfirmed (the re-check had its turn). */
export const UNVERIFIED_AFTER_MS = NEEDS_RECHECK_MS + Math.min(30 * 60_000, NEEDS_RECHECK_MS / 8);

/** A due date's deadline in ms: a bare date means the end of that day, in this process's zone. */
export function dueAtMs(due: string | null | undefined): number {
  const v = (due ?? '').trim();
  if (!v) return NaN;
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T23:59:59.999`) : Date.parse(v);
}

/** Within this much of its due date a task reads "due soon". */
export const DUE_SOON_MS = 24 * 60 * 60_000;

/** Overdue, due soon, or nothing to say. */
export function dueStatus(due: string | null | undefined, nowMs: number): UserStatus['due'] | undefined {
  const at = dueAtMs(due);
  if (!Number.isFinite(at)) return undefined;
  if (at < nowMs) return { at: due!.trim(), state: 'overdue' };
  if (at - nowMs <= DUE_SOON_MS) return { at: due!.trim(), state: 'soon' };
  return undefined;
}

/** What a restart that killed a session was, in words. */
const RESTART_WORDS: Record<string, string> = {
  machine_reboot: 'this computer restarted', server_restart: 'Walnut restarted', host_restart: 'its host restarted',
  start_died: 'its process stopped before it read its first message',
};

/**
 * A failure Walnut could not undo by itself. Retrying an agent's failure needs no decision from
 * the user: the node above the task retries it (its lead, else its project's VP, else Main) and
 * the task waits on that node, so it never reads Needs you.
 * Only a failure the user alone can fix (credentials, a sign-in, a permission, spending) is the
 * user's, named by its kind, and so is one with no node above it. `text` is the error, for its kind.
 */
function failureOf(input: UserStatusInput, w: ReturnType<typeof words>, ask: string, what: string, machine = false, text?: string | null): UserStatus {
  const by = machine ? { stoppedBy: 'machine' as const } : {};
  const theirs = usersErrorKind(text ?? ask);
  const owner = theirs ? null : errorOwnerOf(input);
  if (!owner) return strip<UserStatus>({ state: 'needs', source: 'error', ask: theirs ? `${ask} It needs ${USER_ERROR_WORDS[theirs]}.` : ask, ...w, ...by });
  return strip<UserStatus>({ state: 'waiting', kind: 'lead', waitingOn: clipped(`${ERROR_OWNER_WORDS[owner]}, to retry it: ${what}`, 300), ...w, ...by });
}

/**
 * Stopped by the machine, not by the work (2026-10-28: a full disk, a restart and an SSH drop put
 * tasks under "Needs the user now"). Walnut resumes such a task itself once the cause clears, and
 * its lead restarts it when Walnut cannot; only what neither can fix reaches the user. Read from
 * the session record's structured facts only (errorKind, status_reason, restartLoss), never text.
 */
/**
 * Every input that says the machine stopped the session (or it slept) and Walnut itself brings it
 * back, as machineStop, hostDownOver and derive read them. claimsWorkNothingWakes reads this list, so a session in
 * any of these waits is never told that nothing wakes it (tests/core/sessions/nothing-wakes.test.ts
 * fails when either function reads a field that is not listed here or named as no wait).
 */
export const MACHINE_WAIT_SOURCES = ['usageLimit', 'endpointWait', 'restartLoss', 'autoRetryAt', 'hostDown', 'podWaking'] as const satisfies readonly (keyof UserStatusInput)[];
export type MachineWaitSource = (typeof MACHINE_WAIT_SOURCES)[number];

function machineStop(input: UserStatusInput, w: ReturnType<typeof words>, nowMs: number): UserStatus | null {
  // The sync passes only a loss of the session's CURRENT death (user-status-sync.ts liveRestartLoss).
  // Its turn never reached the model endpoint: Walnut continues it once the endpoint answers, and
  // only a wait that gave up is the user's (2026-11-03: eight sessions read Needs you over a proxy
  // that went down with the Mac's login session).
  // Its subscription's usage limit stopped the turn: Walnut continues it at the reset, and only a
  // wait the user turned off, or one that gave up, is the user's (2026-11-04: every session of one
  // account stops at once, and each needed a nudge after the reset).
  const ul = input.usageLimit;
  if (ul && input.processStatus !== 'running') {
    const limit = strip({ engine: ul.engine, window: ul.window, resetsAt: ul.resetsAt, dueAt: ul.dueAt, auto: ul.state === 'waiting' || ul.state === 'resumed',
      ...(ul.resetsFrom === 'text' ? { estimate: true } : {}) });
    // Its continue went in and the new turn has not started yet: Walnut is at it, not the limit.
    if (ul.state === 'resumed') return strip<UserStatus>({ state: 'working', ...w, now: 'Continuing after the usage limit', limit });
    if (ul.state === 'off' || ul.state === 'gave_up') {
      return strip<UserStatus>({ state: 'needs', source: 'error', ask: limitAskWords(ul, nowMs), ...w, limit });
    }
    const until = ul.resetsAt && Date.parse(ul.resetsAt) > nowMs ? ul.resetsAt : ul.dueAt;
    return strip<UserStatus>({ state: 'waiting', kind: 'time', waitingOn: limitWaitingWords(ul, nowMs), ...(until ? { until } : {}), ...w, limit });
  }
  const ew = input.endpointWait;
  if (ew && input.processStatus !== 'running') {
    if (ew.state === 'gave_up') return failureOf(input, w, endpointGaveUpWords(ew), 'Walnut stopped waiting for its model endpoint', true);
    return strip<UserStatus>({ state: 'waiting', kind: 'machine', waitingOn: endpointWaitingWords(ew), ...w, stoppedBy: 'machine' });
  }
  const loss = input.restartLoss;
  const live = input.processStatus === 'running' || input.processStatus === 'idle';
  const owner = errorOwnerOf(input);
  const parked = input.phase === 'WAITING';
  if (loss && !live) {
    const after = RESTART_WORDS[loss.cause ?? ''] ?? 'a restart';
    if (loss.state === 'queued' || loss.state === 'sent') {
      return strip<UserStatus>({ state: 'waiting', kind: 'machine', waitingOn: `Walnut, resuming it after ${after}`, ...w, stoppedBy: 'machine' });
    }
    if (loss.state === 'gave_up') {
      return failureOf(input, w, `Walnut could not resume it after ${after}. Restart it or open it.`, `Walnut could not resume it after ${after}`, true);
    }
  }
  const cause = infraStopCause(input);
  // A parked task needs no process: only a lost host (whose daemon runs its watches) stops its wait.
  if (!cause || (parked && cause !== 'host')) return null;
  // A day gone is no longer a blip Walnut rides out: its lead, else the user, looks at it.
  const since = input.statusSince ? Date.parse(input.statusSince) : NaN;
  if (Number.isFinite(since) && nowMs - since >= MACHINE_STOP_ESCALATE_MS) {
    const what = cause === 'host' ? 'Its host has been unreachable' : 'It has been stopped by the machine';
    return failureOf(input, w, `${what} for a day. Check the host, or restart it elsewhere.`, `${what.toLowerCase()} for a day`, true);
  }
  const who = owner ? `, and ${ERROR_OWNER_WORDS[owner].replace(/^Its/, 'its')} restarts it if that fails` : '';
  const waitingOn = cause === 'host' ? `Its host to come back: Walnut reconnects and resumes it by itself${who}`
    : cause === 'restart' ? `Walnut, resuming it after Walnut restarted${who}`
      // No resume of it is on record here (one that is has its own words above), so none is promised.
      : `A message, which carries it on: its turn was cut off by the machine, not by its work${owner ? `. ${ERROR_OWNER_WORDS[owner]} restarts it if it stays stopped` : ''}`;
  return strip<UserStatus>({ state: 'waiting', kind: 'machine', waitingOn, ...w, stoppedBy: 'machine' });
}

/**
 * Nothing reaches its host now (2026-11-06: a host's sign-in expired, and its tasks read Working
 * while the person's messages to them went nowhere): a live session, or work under way, reads
 * Waiting on its machine, naming the host, on every surface that reads this status. Only over
 * what the host's outage makes untrue (working, a wait on something else, Walnut's short machine
 * wait): every ask of the user (a prompt, a letter, a choice, a person's mark, an error), a result
 * to read, and a machine stop that already went to its lead or the user stay as they are.
 */
function hostDownOver(status: UserStatus, input: UserStatusInput): UserStatus {
  if (!input.hostDown) return status;
  const live = input.processStatus === 'running' || input.processStatus === 'idle';
  if (!live && input.phase !== 'IN_PROGRESS') return status;
  if (status.state !== 'working' && status.state !== 'waiting') return status;
  if (status.state === 'waiting' && (status.kind === 'you' || (status.stoppedBy === 'machine' && status.kind !== 'machine'))) return status;
  const { kind: _k, waitingOn: _o, until: _u, ...rest } = status;
  return strip<UserStatus>({ ...rest, state: 'waiting', kind: 'machine', waitingOn: input.hostDownWhy ? `Its pod to be back: ${input.hostDownWhy}` : hostDownWords(input.hostDown), stoppedBy: 'machine' });
}

/** What a task whose host nothing reaches now waits on, in words. */
export function hostDownWords(host: string): string {
  return `Its host ${host}, which cannot be reached right now: Walnut reconnects by itself, and messages to it wait until then`;
}

/** A machine stop standing this long goes to its lead (or the user when it has none). */
export const MACHINE_STOP_ESCALATE_MS = 24 * 60 * 60_000;

/** A report older than this, on a task that is not running, is flagged as old. */
export const STALE_REPORT_MS = 24 * 60 * 60_000;

const clean = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
const none = (s: string | null | undefined): boolean => {
  const v = clean(s).toLowerCase();
  return !v || v === 'none' || v === 'n/a' || v === '-' || v === 'unchanged';
};

/** The report asks the user something concrete: a Needs you with its words, not a turn that only
 *  answered them (FOR_USER_STATE needs-you with no FOR_USER_ASK: their answer to read). */
export function reportAsksUser<R extends Pick<StatusReport, 'state' | 'ask'>>(report: R | null | undefined): report is R & { ask: string } {
  return report?.state === 'needs' && !none(report.ask);
}

function words(report: StatusReport | null | undefined, nowMs: number, running: boolean, work?: WorkWords | null): Pick<UserStatus, 'now' | 'next' | 'at' | 'stale' | 'reportBy' | 'reportSessionId'> {
  // Said while at work, after the report's own words: these are the words. A report stored since that only kept older
  // ones is no newer word. When its state and its ask were said is the report's time (UserStatus.reportAt).
  if (work?.now && !(Date.parse(report ? lastSaidAt(report) : '') >= Date.parse(work.at))) {
    const age = nowMs - Math.max(Date.parse(work.at), report ? Date.parse(newestSentenceAt(report)) : 0);
    return { now: clean(work.now), next: clean(work.next) || undefined, at: work.at, stale: !running && age >= STALE_REPORT_MS ? true : undefined, reportBy: 'self', reportSessionId: work.session_id };
  }
  if (!report) return {};
  const at = wordsWrittenAt(report);
  const age = nowMs - Date.parse(newestSentenceAt(report));
  const now = none(report.now) ? undefined : clean(report.now);
  const next = none(report.next) ? undefined : clean(report.next);
  return {
    now, next, at,
    stale: !running && Number.isFinite(age) && age >= STALE_REPORT_MS ? true : undefined,
    ...(now || next ? reportSourceFields(report) : {}),
  };
}

/** Who wrote a report and in which session, as a status carries them beside the report's words. */
function reportSourceFields(report: StatusReport): Pick<UserStatus, 'reportBy' | 'reportSessionId'> {
  const sid = typeof report.session_id === 'string' ? report.session_id.trim() : '';
  return { reportBy: sourceByOf(report), ...(sid ? { reportSessionId: sid } : {}) };
}

/** The writer a source field carries: `human` only when the person's write was recorded as made on
 *  the primary (`source_host`); an older `by: human` may be an unresolved session caller, so unknown.
 *  The report's own `by` (who set it, for display and status) is left as it is. */
function sourceByOf(report: Pick<StatusReport, 'by' | 'source_host'>): StatusLineBy {
  const by = report.by ?? 'self';
  return by === 'human' && report.source_host !== 'local' ? 'unknown' : by;
}

/** The same writer, for an ask that is the report's own ask or waiting_on. */
function askSourceFields(report: StatusReport): Pick<UserStatus, 'askBy' | 'askSessionId'> {
  const { reportBy, reportSessionId } = reportSourceFields(report);
  return { askBy: reportBy, ...(reportSessionId ? { askSessionId: reportSessionId } : {}) };
}

/** The same writer, for a waitingOn that carries the report's own waiting_on. */
function waitingSourceFields(report: StatusReport): Pick<UserStatus, 'waitingBy' | 'waitingSessionId'> {
  const { reportBy, reportSessionId } = reportSourceFields(report);
  return { waitingBy: reportBy, ...(reportSessionId ? { waitingSessionId: reportSessionId } : {}) };
}

/** Its own current report says done, whatever its phase: Main and a lead are never closed and wait
 *  on the user's next message; a worker waits on its lead to check and close it; a task with neither
 *  is the user's result to read and close (a wait on the user is Needs you, never Waiting), except
 *  a program's run, which waits on its program (resultOf). */
function doneStatus(input: Pick<UserStatusInput, 'hasLeader' | 'isMain' | 'isLead' | 'programRun'>, w: Partial<UserStatus>): UserStatus {
  if (input.isMain || input.isLead) return strip({ state: 'waiting', kind: 'you', waitingOn: 'Your next message, or news from its teams', ...w });
  if (input.hasLeader) return strip({ state: 'waiting', kind: 'lead', waitingOn: LEAD_CLOSE_WAIT, ...w });
  return resultOf(input, w);
}

/**
 * A finished turn's result with no lead above it: the user's to read and close, except a program's
 * run (UserStatusInput.programRun). Nobody asked for that run, so what its session reports is the
 * program's to take, whether the session wrote a report (a plugin's job runs it in Walnut, and
 * Walnut asks every turn for one) or none (an imported one). 2026-11-21: the first run a plugin's
 * job started read "The result is ready" where an imported run reads Waiting.
 */
function resultOf(input: Pick<UserStatusInput, 'programRun'>, w: Partial<UserStatus>): UserStatus {
  return input.programRun ? programRunWait(w) : toRead('result', RESULT_TO_READ, w);
}

/** A program's run with no real ask waits on the program that runs it (PROGRAM_RUN_WAIT). */
function programRunWait(w: Partial<UserStatus>): UserStatus {
  return strip({ state: 'waiting', kind: 'outside', waitingOn: PROGRAM_RUN_WAIT, ...w });
}

/**
 * The stored status is the program-run wait (programRunWait): a program's run whose turn ended with
 * nothing really asked, so the run is done until its program writes again. Never a real ask, a run
 * at work, one parked on a watch, a clock or another task. The importer's idle sweep closes a
 * plugin's run only on it (sessions/external-session-import.ts).
 */
export function isProgramRunWait(status: Pick<UserStatus, 'state' | 'kind' | 'waitingOn'> | null | undefined): boolean {
  return status?.state === 'waiting' && status.kind === 'outside' && status.waitingOn === PROGRAM_RUN_WAIT;
}

/** A status with nothing asked of the user, only something to read (ToRead). */
function toRead(what: ToRead, waitingOn: string, w: Partial<UserStatus>): UserStatus {
  return strip<UserStatus>({ state: 'read', waitingOn, toRead: what, ...w });
}

/**
 * The task's own work goes on with no turn running (a task parked on its own build is
 * working as it should, so it must not read as waiting): its current
 * report says so (FOR_USER_STATE working, or a wait of kind `own`: its build, test run, CI run,
 * deploy or land), and something brings it back when that work ends: its live process (a
 * background command), an armed watch, or its WAITING clock. Null otherwise: a claim of work with
 * nothing to wake it is a stop, which the caller reads as such.
 */
/** A reported wait on someone or something else, which a session's own watch does not turn into Working. */
const OTHERS_WAIT: ReadonlySet<WaitKind> = new Set<WaitKind>(['you', 'outside', 'task', 'lead', 'machine']);

function ownWork(input: UserStatusInput, report: StatusReport | null, w: ReturnType<typeof words>, nowMs: number): UserStatus | null {
  // Main and a lead wait on the user and their teams; a task the user snoozed sleeps under Waiting.
  if (input.isMain || input.isLead) return null;
  const snooze = startDateMs(clean(input.snoozedUntil));
  if (Number.isFinite(snooze) && snooze > nowMs) return null;
  // Its own work runs on after its turn (a long background subagent must not make the task read as
  // stopped, or its lead would nudge it for nothing): the process carries it and wakes the
  // session when it ends. Unless its current report asks the user or names a wait on someone else
  // (a /loop that re-checks a review is watching, not working).
  const outliving = input.outliving ?? [];
  const waitsOnOthers = report?.state === 'needs'
    || (report?.state === 'waiting' && !!report.waiting_kind && OTHERS_WAIT.has(report.waiting_kind));
  if (outliving.length && input.processStatus !== 'error' && !waitsOnOthers) {
    return strip<UserStatus>({ state: 'working', carriesOn: 'process', ...w, now: w.now ?? outlivingLine(outliving) });
  }
  // A watch of its own work is armed (watches:"own"): that work runs and its result wakes it, unless
  // its current report asks the user or names a wait on someone else.
  const ownWatch = (input.ownWorkTriggers ?? []).map(clean).filter(Boolean);
  if (ownWatch.length && input.processStatus !== 'error' && !waitsOnOthers) {
    return strip<UserStatus>({ state: 'working', carriesOn: 'watch', ...w, now: w.now ?? `Its own work runs; ${ownWatch.join(', ')} brings it back` });
  }
  if (!report || !claimsOwnWork(report) || input.processStatus === 'error') return null;
  // An idle CLI carries nothing on by itself: its own work that runs on after its turn is in
  // `outliving` (read above), and with none an idle CLI waits for a line nobody is due to write.
  // 2026-12-05: a session ended its turn saying its simulator test was queued, with no Monitor,
  // trigger or background command; its task read Working until the idle reap ended it. Only an armed
  // watch or its WAITING clock brings it back (sessions/nothing-wakes.ts tells the session so).
  // Its outliving work unknown here (outlivingUnknown): its live CLI is taken to carry it, as before,
  // unless its subtasks are at work: then what goes on is its team's work, not its own (2026-11-23:
  // Working did not tell whether the task itself ran or had stopped), read as waiting on them.
  const teamWorks = (input.workersAtWork ?? []).some((t) => clean(t));
  const carriesOn = input.outlivingUnknown && input.processStatus === 'idle' && !teamWorks ? 'process' : carrierOf(input, nowMs);
  if (!carriesOn) return null;
  const until = clockOf(input, nowMs);
  return strip<UserStatus>({ state: 'working', carriesOn, ...w, ...(until ? { until } : {}) });
}

/** The report says the task's own work goes on: FOR_USER_STATE working, or a wait of kind `own`. */
function claimsOwnWork(report: Pick<StatusReport, 'state' | 'waiting_kind'>): boolean {
  return report.state === 'working' || (report.state === 'waiting' && report.waiting_kind === 'own');
}

/** The time that brings the task back: its WAITING clock, or the end of a snooze it set on a thread, the sooner; none, undefined. */
function clockOf(input: Pick<UserStatusInput, 'phase' | 'waitUntil' | 'threadSnoozeUntil'>, nowMs: number): string | undefined {
  return [input.phase === 'WAITING' ? input.waitUntil : null, input.threadSnoozeUntil]
    .filter((t): t is string => !!t && Date.parse(t) > nowMs).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
}

/** What brings back a task whose own work has no process of its own left: an armed watch, or a clock (clockOf). */
function carrierOf(input: Pick<UserStatusInput, 'triggers' | 'phase' | 'waitUntil' | 'threadSnoozeUntil'>, nowMs: number): 'watch' | 'clock' | null {
  if ((input.triggers ?? []).some((t) => clean(t))) return 'watch';
  return clockOf(input, nowMs) ? 'clock' : null;
}

/**
 * A current report claims the task's own work goes on and nothing will bring its session back: no
 * work that outlives the turn, no armed watch, no WAITING clock, a live CLI between turns. The status
 * reads it as no Working (ownWork), and Walnut tells the session (sessions/nothing-wakes.ts). Not
 * while a task it asked or its workers are due to write to it, nor while its outliving work is unknown here.
 * Never for Main, a lead (their teams' news wakes them), a program's run or a snoozed task. One rule for both.
 */
export function claimsWorkNothingWakes(
  input: Pick<UserStatusInput, 'isMain' | 'isLead' | 'programRun' | 'snoozedUntil' | 'outliving' | 'outlivingUnknown' | 'ownWorkTriggers' | 'triggers' | 'phase' | 'waitUntil' | 'threadSnoozeUntil' | 'processStatus' | 'waitingOnTasks' | 'openWorkers' | 'workersAtWork' | 'reportPending' | MachineWaitSource>,
  report: Pick<StatusReport, 'state' | 'waiting_kind'> | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (input.isMain || input.isLead || input.programRun || !report || !claimsOwnWork(report) || input.processStatus !== 'idle') return false;
  // The turn that just ended has its own report on the way: the stored one is the turn before's, so
  // it says nothing of this end; the pass after that report comes judges it (2026-12-10: a note sent
  // on the earlier turn's "working" cancelled the status question of the turn that had just ended).
  if (input.reportPending) return false;
  const snooze = startDateMs(clean(input.snoozedUntil));
  if (Number.isFinite(snooze) && snooze > nowMs) return false;
  if ((input.outliving ?? []).length || (input.ownWorkTriggers ?? []).some((t) => clean(t))) return false;
  // Its outliving work is unknown here (its runner holds no live object of it yet: an ACP session
  // after a restart until its first use): unknown is not none.
  if (input.outlivingUnknown) return false;
  // The machine stopped it and Walnut brings it back (a usage limit's reset, the model endpoint, a
  // restart's recovery, its own retry, a host nothing reaches): a message now would cancel that wait
  // (usage-limit-wait.ts ends on any other send) or sit queued for hours.
  if (MACHINE_WAIT_SOURCES.some((k) => !!input[k])) return false;
  // Someone is due to write to it: a reply to a request it sent, or its workers and subtasks at work
  // (their news wakes it).
  // Every own task wait source counts (OWN_TASK_WAIT_SOURCES), so a new one joins this rule too.
  if (OWN_TASK_WAIT_SOURCES.some((k) => (input[k] ?? []).some((t) => clean(t))) || (input.openWorkers ?? 0) > 0) return false;
  return carrierOf(input, nowMs) === null;
}

function strip<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
}

/** Slack for clocks: the phase write and the report stamp come from different processes. */
const REPORT_CLOCK_SLACK_MS = 5_000;

/**
 * Whether the stored report is of the latest turn: written after the phase last moved, or the one that
 * made that move, however long its write took (2026-12-26: on a busy machine the move landed 9 s after
 * the report was stamped, so the report read as older than its own move and its ask was put on the user
 * a second time). One whose question he answered before the phase moved is of the turn before, however soon he did (2027-01-01:
 * an option he picked within 5 s of the question left it on him, answered, until the next report). A line that names no question
 * may have been begun before he saw this one: it leaves the slack. Every check of a report against the phase goes through here.
 */
export function reportIsCurrent(input: Pick<UserStatusInput, 'report' | 'phaseChangedAt' | 'personAnsweredAt'>): boolean {
  const r = input.report;
  if (!r) return false;
  const movedAt = input.phaseChangedAt ? Date.parse(input.phaseChangedAt) : NaN, at = Date.parse(r.at), answered = Date.parse(input.personAnsweredAt ?? '');
  // No slack once he answered it and the phase moved after that: the move is of the turn his answer started.
  const slack = answered >= at && movedAt >= answered ? 0 : REPORT_CLOCK_SLACK_MS;
  return !Number.isFinite(movedAt) || at >= movedAt - slack
    || (r.own_move?.moved === input.phaseChangedAt && r.own_move?.report === r.at);
}

/** The report a phase write is made for (the task writers' `byReport`): its time and its writer. */
export type MovingReport = Pick<StatusReport, 'at' | 'session_id'>;

/**
 * `stored` with the phase move of `movedAt` as its own, when it is still the report that asked for the
 * move (`by`); undefined to leave it as it is: another report came meanwhile. Called by the two task
 * writers inside the write that moves the phase, so the mark and the move are one. Pure.
 */
export function reportWithOwnMove(stored: StatusReport | null | undefined, by: MovingReport, movedAt: string): StatusReport | undefined {
  if (!stored || stored.at !== by.at || stored.session_id !== by.session_id) return undefined;
  return { ...stored, own_move: { moved: movedAt, report: stored.at } };
}

/** `text` cut to `max` characters at a word, with an ellipsis. */
function clipped(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, cutEnd(text, max - 1))}…` : text;
}

/** The machine a `@tag` wait waits for, in words ("a machine with ios and macos"): the status and task_get's execution. */
export function machineWanted(selector: string): string {
  return `a machine with ${selector.replace(/^@/, '').split('+').join(' and ')}`;
}

/**
 * The words of a start that waits for a free slot on a host; `here` names the server's own machine
 * (the console passes the words of its server's platform: web/src/utils/host-display-label.ts).
 */
export function queuedWaitingOn(q: { host?: string; reason?: string; mac_why?: string; wait_for_pod?: true; wait_for_companion?: true; paced?: true }, here: string = thisMachine()): string {
  // A start whose own pod is being opened (core/pods/start.ts): the pod's words, never its name.
  if (q.wait_for_pod) return `Opening a pod${q.reason ? `: ${q.reason.replace(/[.\s]+$/, '')}` : ''}. Walnut starts it there once the pod is ready`
  // The companion's machine may have started it already (offline-merge/companion-start-wait.ts).
  if (q.wait_for_companion) return `Not started yet: ${(q.reason ?? 'another machine may have started it').replace(/[.\s]+$/, '')}. Walnut starts it as soon as that is known${q.host && q.host !== CLOUD_BOX_HOST_ALIAS ? '' : ', in 30 minutes at the latest'}`;
  // A start that asked for what a machine has (`@ios`) waits for one that has it to come back;
  // a wait for a Mac says why it needs one (Task.start_queue `mac_why`).
  if (q.host?.startsWith('@')) return `Waiting for ${machineWanted(q.host)}${q.mac_why ? ` because ${q.mac_why}` : ''}${q.reason ? ` (${q.reason})` : ''}: Walnut starts it automatically when one is back`;
  const host = !q.host ? 'a host' : q.host === '__local__' ? here : q.host;
  // A message that would start its session on a machine with no room (sessions/resume-pace.ts).
  if (q.paced && waitsItsTurn(q.reason)) return `Its message waits its turn on ${host} (${q.reason}): it goes on by itself`;
  if (q.paced) return `Its message waits because ${host} is overloaded${q.reason ? ` (${q.reason})` : ''}: it goes on by itself as there is room`;
  return `Waiting for a free slot on ${host}${q.reason ? ` (${q.reason})` : ''}: Walnut starts it automatically when there is room`;
}

/**
 * A task with a session was started, whatever its phase says: Not started means no session ever
 * ran it. A TODO with one (a session
 * imported from outside Walnut, a completed task reopened, a side thread promoted) is read as a
 * turn that ended: Working while it runs, else what that turn left (a result to read, its lead to
 * look, the user's next message for Main or a lead). Not a start on the way (derive reads it as
 * Working) nor one that failed (its record never ran a turn; derive says why). Exported for the
 * guard test.
 */
export function startedPhaseOf(input: UserStatusInput): UserStatusInput {
  if (input.phase !== 'TODO' || !input.hasSession || input.startInFlight || input.startFailed) return input;
  return { ...input, phase: 'NEED_ACTION' };
}

/** What a turn said of the work, beside a question it did not ask again. */
export type TurnSaid = Pick<StatusReport, 'state' | 'waiting_kind' | 'waiting_on' | 'kindless_ask' | 'next'>;
export type WorkStatus = Pick<UserStatus, 'state' | 'kind' | 'waitingOn' | 'stoppedBy'>;

/** Where the task's work stands, whatever question to the user is still open beside it (UserStatus.work). Pure. */
export function workStatusOf<S extends Partial<WorkStatus>>(t: { user_status?: (S & { work?: WorkStatus }) | null }): S | WorkStatus | undefined {
  return t.user_status?.work ?? t.user_status ?? undefined;
}

export function deriveUserStatus(raw: UserStatusInput, nowMs: number = Date.now()): UserStatus {
  const input = startedPhaseOf(raw);
  const derived = taskThreadNeeds(orgNodeNeverNeeds(hostDownOver(derive(input, nowMs), input), input), input);
  // A thread's ask is the thread; the node's own report words are no line of it.
  const line = derived.source === 'thread' ? null : lineOf(input, derived);
  if (line) derived.line = line;
  const form = askFormOf(input, derived);
  if (form) {
    derived.askForm = form;
    // The latest turn's report gives the ask its decision (ask-decision.ts). One that stands from an older report has none: its item keeps the id of its words, which his snooze of it goes by (org/ask-threads.ts standingAskId).
    const decision = reportIsCurrent(input) ? reportDecision(input.report, input.dueDate) : undefined;
    if (decision) derived.decision = decision;
  }
  const out = snoozeOf(input, derived, nowMs) ?? derived;
  if (out.state !== 'done' && !out.snoozed) {
    const due = dueStatus(input.dueDate, nowMs);
    if (due) out.due = due;
  }
  // A waiting task names when it checks again by itself, whatever it waits on.
  if (out.state === 'waiting' && !out.until && input.waitUntil && Date.parse(input.waitUntil) > nowMs) out.until = input.waitUntil;
  // Only an ask the session itself wrote can be checked again; Walnut's own "its turn ended and
  // handed it back" is no claim about the world.
  if (out.state === 'needs' && out.source === 'session' && out.ask && out.ask === reportAsk(input.report)) stampChecked(out, input, nowMs);
  if (out.state === 'needs' && out.source === 'choice') stampChoiceChecked(out, input, nowMs);
  // Which report it was read from, where its words are of another time; kept words were looked at again when it was stored.
  const reportAt = input.report?.at;
  if (out.at && reportAt && reportAt !== out.at) {
    out.reportAt = reportAt;
    if (out.state !== 'needs' && Date.parse(reportAt) > Date.parse(out.at)) out.checkedAt = reportAt;
  }
  // A review letter names what to do with a result or the session's own ask, never with a prompt,
  // a choice or a decision letter (those are decisions).
  const review = !none(input.openReview) && (storedUserState(out) === 'read' || out.source === 'session');
  let category = needsCategoryOf(out, review);
  // An ask with no kind of the user's own reads as a result, but it asked something: never Can close.
  if (category === 'close' && input.report?.kindless_ask) category = 'look';
  // A usage-limit wait the user turned off, or one that gave up, waits on their choice: continue now
  // or at the reset. Not a failure to look at.
  if (category === 'look' && out.limit && !out.limit.auto) category = 'decide';
  if (category) out.category = category;
  return out;
}

/**
 * What the user does with a row under Needs you, from facts Walnut holds, never a model's guess.
 * These rows stay under Needs you, and the category says which action each one calls for:
 *   look    it answered the user's message, its turn ended, or it failed: take a look
 *   decide  a real ask: its own question, a Board choice, a decision letter, a permission prompt
 *   review  it sent a review letter that is still open
 *   close   it finished and asks nothing: read the result and close it
 */
export type NeedsCategory = 'look' | 'decide' | 'review' | 'close';
export const NEEDS_CATEGORY_LABELS: Record<NeedsCategory, string> = {
  look: 'Take a look', decide: 'Decide', review: 'Review', close: 'Can close',
};

/** A status's category (NeedsCategory), or undefined for one that is not under Needs you. Pure: the
 *  web reads it again for a status stored before the field. */
export function needsCategoryOf(s: Pick<UserStatus, 'state' | 'source' | 'toRead' | 'snoozed'>, openReview = false): NeedsCategory | undefined {
  const state = storedUserState(s);
  if (state !== 'needs' && state !== 'read') return undefined;
  if (openReview) return 'review';
  if (state === 'read') return s.toRead === 'result' ? 'close' : 'look';
  return s.source === 'error' ? 'look' : 'decide';
}

/** The group a state is drawn in for the user: To read sits under Needs you, its line saying what
 *  to do with it, rather than in a group of its own. The stored state keeps
 *  `read` apart, so nothing re-checks or wakes a task for it. Pure. */
export function shownState<S extends UserState>(state: S): Exclude<S, 'read'> | 'needs' {
  return (state === 'read' ? 'needs' : state) as Exclude<S, 'read'> | 'needs';
}

/** The one line under a Needs you row's title: its category, then what it asks or what there is to
 *  read, and how many more questions wait; null for a status with no category. */
export function needsLineOf(s: Pick<UserStatus, 'state' | 'source' | 'toRead' | 'snoozed' | 'ask' | 'waitingOn' | 'category' | 'more'>): { category: NeedsCategory; text: string } | null {
  const category = s.category ?? needsCategoryOf(s);
  if (!category) return null;
  const words = storedUserState(s) === 'read' ? s.waitingOn : `${s.ask ?? ''}${moreWords(s)}`;
  return { category, text: (words ?? '').replace(/\s+/g, ' ').trim() };
}

/** needsLineOf as one string: "Can close: The result is ready", or the category word alone. */
export function needsLineText(s: Parameters<typeof needsLineOf>[0]): string {
  const line = needsLineOf(s);
  return line ? [NEEDS_CATEGORY_LABELS[line.category], line.text].filter(Boolean).join(': ') : '';
}

/** The ask of a needs report in its one-click shape (AskForm), when the status is that ask, for as long as it stands (askingReportOf; 2026-12-28: one that stood from an older report was drawn as a field with no choices). */
function askFormOf(input: UserStatusInput, s: UserStatus): AskForm | undefined {
  const r = askingReportOf(input);
  if (!r || s.state !== 'needs' || s.source !== 'session' || r.state !== 'needs' || none(r.ask)) return undefined;
  // The status shows another question: what a close left him, or a decision under another id.
  if (s.heldAsk || (s.decision?.id && r.ask_id && s.decision.id !== r.ask_id)) return undefined;
  return askFormFrom(r.ask!, r.ask_kind, r.ask_options, r.ask_more);
}

/** An AskForm from loose parts, held to its limits: a choice with no options is text, a multi with one is a single. Pure. */
export function askFormFrom(ask: string, kind?: string, options?: ReadonlyArray<AskOption | string>, more?: string): AskForm {
  const full = clean(ask);
  const summary = headOf(full, ASK_SUMMARY_MAX);
  const k: AskKind = (ASK_KINDS as readonly string[]).includes(kind ?? '') ? kind as AskKind : 'text';
  let seenRecommended = false;
  const opts = (options ?? []).map((o, i) => {
    const raw = clean(typeof o === 'string' ? o : o.label);
    const label = raw.slice(0, cutEnd(raw, 80));
    const id = (typeof o === 'string' ? '' : clean(o.id)) || `o${i + 1}`;
    // A single choice recommends one option at most: the first one marked.
    let recommended = typeof o !== 'string' && !!o.recommended;
    if (recommended && k === 'single' && seenRecommended) recommended = false;
    if (recommended) seenRecommended = true;
    const why = typeof o === 'string' ? '' : clean(o.detail);
    return label ? strip<AskOption>({ id, label, detail: why ? why.slice(0, cutEnd(why, 200)) : undefined, recommended: recommended || undefined }) : null;
  }).filter((o): o is AskOption => !!o).slice(0, ASK_OPTIONS_MAX);
  const choice = k === 'single' || k === 'multi';
  const finalKind: AskKind = choice && !choiceCountHolds(opts.length) ? 'text' : k === 'multi' && opts.length === 1 ? 'single' : k;
  // A summary cut to its head keeps the whole ask under More when the writer gave no detail.
  const given = (more ?? '').trim() || (summary !== full ? full : '');
  const detail = given.slice(0, cutEnd(given, ASK_MORE_MAX));
  return strip<AskForm>({
    summary, full: summary !== full ? full : undefined, kind: finalKind,
    more: detail || undefined,
    options: finalKind === 'single' || finalKind === 'multi' ? opts : undefined,
  });
}

/** At most `max` characters, cut at a word with an ellipsis when it had to be cut. */
function headOf(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, cutEnd(text, max - 1));
  const space = head.lastIndexOf(' ');
  return `${(space > max / 2 ? head.slice(0, space) : head).replace(/[\s,;:.]+$/, '')}\u2026`;
}

/**
 * The one message an answer to an AskForm sends into the task's session (2026-10-31: answers go back
 * as one message, the way a Board choice does): the summary, then the option(s) picked and the
 * person's own words. Pure; the web and the phone build the same text.
 */
export function askAnswerText(form: Pick<AskForm, 'summary' | 'kind' | 'options'>, answer: { picked?: string[]; words?: string }): string {
  const ids = answer.picked ?? [];
  const labels = form.kind === 'yes_no'
    ? ids.map((id) => (id === 'yes' ? 'Yes' : id === 'no' ? 'No' : '')).filter(Boolean)
    : ids.map((id) => form.options?.find((o) => o.id === id)?.label).filter((l): l is string => !!l);
  const words = (answer.words ?? '').trim();
  const parts = [labels.join(', '), words].filter(Boolean);
  return `Answer to "${form.summary}": ${parts.join('. ') || '(no answer)'}`;
}

/**
 * The card answer a message is, or null: the reader of askAnswerText's frame, beside its writer. The
 * ask is the agent's words, the rest his, so nothing in the ask is ever read as said by him (a
 * question mark in it is no question of his: org/thread-question.ts). The ask ends at the first
 * `": `: where the ask itself may hold one, read cardAnswerReadings. Pure.
 */
export function parseCardAnswer(text: string): CardAnswer | null {
  return cardAnswerReadings(text)[0] ?? null;
}

/**
 * His words drawn on the card of the very ask he answered (2026-12-07: his bubble there began with
 * askAnswerText's frame, `Answer to "<the ask>": `, the ask written above it already): the words
 * alone when `text` is that frame around one of `asks` (the card's own asks, whitespace aside),
 * else `text` as it is. Only what a card draws: the stored text, and what the session reads, keep
 * the frame. Pure.
 */
export function cardAnswerWordsOn(text: string, asks: ReadonlyArray<string | undefined>): string {
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
  const mine = new Set(asks.filter((a): a is string => !!a?.trim()).map(flat));
  if (!mine.size) return text;
  const said = cardAnswerReadings(text).find((r) => mine.has(flat(r.ask)));
  return said?.words ? said.words : text;
}

/** The task's own line for the state it is in (StatusLine), from its current report, or what it said at work since. */
function lineOf(input: UserStatusInput, s: UserStatus): StatusLine | undefined {
  const work = input.workWords;
  if (s.state === 'working' && work && s.at === work.at) return { text: clean(work.next ?? work.now).slice(0, 300), by: 'self', at: work.at, sessionId: work.session_id };
  const r = reportIsCurrent(input) ? input.report : null;
  // Under a close's hold the report's own question waits somewhere else: no word of it here.
  if (!r || s.state === 'done' || s.heldAsk) return undefined;
  const field: ReportSentence | undefined = s.state === 'needs'
    ? (r.state === 'needs' ? 'ask' : waitIsUsers(r) ? 'waiting_on' : undefined)
    : s.state === 'waiting' ? (r.state === 'waiting' && !waitIsUsers(r) ? 'waiting_on' : undefined)
      : r.state !== 'working' ? undefined : r.next !== undefined ? 'next' : 'now';
  const text = field && r[field];
  if (!field || none(text)) return undefined;
  const sid = typeof r.session_id === 'string' ? r.session_id.trim() : '';
  return strip<StatusLine>({ text: clean(text).slice(0, 300), by: sourceByOf(r), byName: r.by_name, at: writtenAt(r, field), sessionId: sid || undefined });
}

/** Whether a snooze takes this status off the user until its date (snoozeOf): a Needs you or a wait
 *  on them, except a live prompt (it blocks a turn someone started now: the user answers it, snoozed
 *  or not) and Main (its Needs you is the user's turn to talk). The Org rail offers Snooze only here. */
export function snoozeTakesOff(s: Pick<UserStatus, 'state' | 'source' | 'kind'>, isMain = false): boolean {
  return !isMain && ((s.state === 'needs' && s.source !== 'prompt') || s.state === 'read' || (s.state === 'waiting' && s.kind === 'you'));
}

/** A stored status the task's own start date, still to come, already takes off the user: the next
 *  pass marks it snoozed (snoozeOf), and a page reads it so from the moment the date is written.
 *  A time only: a bare day starts at local midnight, and a page and the server may not share one. */
export function snoozedAhead(s: Pick<UserStatus, 'state' | 'source' | 'kind' | 'snoozed'>, startDate: string | null | undefined, isMain = false, nowMs = Date.now()): boolean {
  return !s.snoozed && !!startDate?.includes('T') && snoozeTakesOff(s, isMain) && startDateMs(startDate) > nowMs;
}

/**
 * A snoozed task asks nothing of the user until its start date (snooze.ts, 2026-10-30): a status that
 * would ask them (Needs you, To read, or a wait on them) reads Waiting until that date, keeping the ask for the
 * Brief's snoozed list; any other status only carries the mark. Working, Done and a live prompt are
 * as they are, and Main is never snoozed (its Needs you is the user's turn to talk). A session's own
 * report cannot undo it; only a letter with a stated reason raises the task (letter-ops.ts). Null
 * when not snoozed.
 */
function snoozeOf(input: UserStatusInput, s: UserStatus, nowMs: number): UserStatus | null {
  const until = clean(input.snoozedUntil);
  if (!until || s.state === 'done' || s.state === 'working' || input.isMain) return null;
  const startMs = startDateMs(until);
  if (!Number.isFinite(startMs) || startMs <= nowMs) return null;
  const onUser = snoozeTakesOff(s);
  if (!onUser) return { ...s, snoozed: { until } };
  const ask = s.state === 'needs' ? s.ask : s.state === 'read' ? undefined : s.waitingOn;
  return strip<UserStatus>({
    state: 'waiting', kind: 'time', waitingOn: `Snoozed until ${until}`, until: new Date(startMs).toISOString(),
    now: s.now, next: s.next, at: s.at, stale: s.stale, ...(s.now || s.next ? reportSourceOf(s) : {}),
    ...(s.state === 'needs' && ask && s.askBy ? { askBy: s.askBy, ...(s.askSessionId ? { askSessionId: s.askSessionId } : {}) } : {}),
    snoozed: { until, ...(ask && ask !== HANDED_BACK_ASK ? { ask } : {}) },
    heldAsk: s.heldAsk,
    // Its Threads still count on the Org page while it sleeps.
    ...(s.threads ? { threads: s.threads } : {}),
  });
}

/** The ask a report makes of the user, in the words derive() shows. */
function reportAsk(report: StatusReport | null | undefined): string | undefined {
  if (reportAsksUser(report)) return clean(report.ask);
  if (waitIsUsers(report) && !none(report!.waiting_on)) return clean(report!.waiting_on);
  return undefined;
}

/**
 * A Board choice asks the user from when it was written there (2026-10-31: a choice nobody
 * re-checked read as Needs you for a day after the task had moved on and the user had answered
 * in its chat). Its written time is its check, and it goes unverified like a session's ask; one
 * from an older Board has no time and is not verified. Its owner confirms it by writing it again.
 */
function stampChoiceChecked(out: UserStatus, input: UserStatusInput, nowMs: number): void {
  const at = Date.parse(input.openChoiceAt ?? '');
  if (!Number.isFinite(at)) { out.unverified = true; return; }
  out.checkedAt = new Date(at).toISOString();
  if (nowMs - at > UNVERIFIED_AFTER_MS) out.unverified = true;
}

/** The task spoke after the choice was written: its own newer words say what it needs, not an
 *  older choice its Board owner never confirmed since. A choice with no recorded time is kept, read
 *  as not verified, and its owner is asked to confirm it (sessions/needs-recheck.ts). */
function choiceOverruled(input: UserStatusInput, report: StatusReport | null): boolean {
  const said = Date.parse(report?.at ?? '');
  const written = Date.parse(input.openChoiceAt ?? '');
  return Number.isFinite(said) && Number.isFinite(written) && said > written;
}

/** When a session's ask was last confirmed, by whom, and whether that is too long ago to be fact. */
function stampChecked(out: UserStatus, input: UserStatusInput, nowMs: number): void {
  // Its last word on it: the newest of its report and its last phase move (a turn's end). An ask that
  // stands from before that move (askStands) was last said in its report: a wake that ran no turn
  // checked nothing. Nor is the move the report itself caused (own_move) a word of its own: a restart
  // may apply it hours after the session said it.
  const turnMove = reportIsCurrent(input) && input.report?.own_move?.moved !== input.phaseChangedAt ? input.phaseChangedAt : null;
  const at = Math.max(...[input.report?.at, turnMove].map((v) => Date.parse(v ?? '')).filter(Number.isFinite));
  if (!Number.isFinite(at)) return;
  // A trigger the session armed to watch this very ask (watches:"ask") checks it each run, so
  // its run counts as a check: with only the session's own word, an ask would read NOT VERIFIED
  // while its trigger keeps checking it.
  const watched = Date.parse(input.askCheckedAt ?? '');
  const last = Number.isFinite(watched) && watched > at ? watched : at;
  out.checkedAt = new Date(last).toISOString();
  out.checkedBy = last === at ? 'session' : 'check';
  // Any other trigger of the task watches the task, not necessarily this ask (an ask to pick a
  // shed color can sit beside a file trigger): shown beside it, never a check of its own.
  const ran = Date.parse(input.checkRanAt ?? '');
  if (Number.isFinite(ran)) out.watchedAt = new Date(ran).toISOString();
  if (nowMs - last > UNVERIFIED_AFTER_MS) out.unverified = true;
}

/**
 * What will wake a task whose turn is over: an armed trigger of its own (a fire resumes a stopped
 * session), else, with `schedules`, a scheduled routine that runs in its session, else the end of a
 * snooze it set on a thread. Null when nothing will. Without this, a task parked on armed triggers would read "stuck, nothing will wake
 * it" in the seconds between its turn's end and the phase write, and was pushed to Main so.
 */
function wakeSource(input: UserStatusInput, w: ReturnType<typeof words>, nowMs: number, schedules: boolean): UserStatus | null {
  const triggers = (input.triggers ?? []).map(clean).filter(Boolean);
  if (triggers.length) return strip<UserStatus>({ state: 'waiting', kind: 'other', waitingOn: `A watch: ${triggers.join(', ')}`, ...w });
  const runs = schedules ? (input.schedules ?? []).filter((r) => clean(r.name)) : [];
  const snoozed = input.threadSnoozeUntil && Date.parse(input.threadSnoozeUntil) > nowMs ? input.threadSnoozeUntil : null;
  if (!runs.length) return snoozed ? strip<UserStatus>({ state: 'waiting', kind: 'time', waitingOn: 'The time it put a thread aside until', until: snoozed, ...w }) : null;
  const next = runs.map((r) => r.nextAt).filter((t): t is string => !!t && Date.parse(t) > nowMs).sort()[0];
  return strip<UserStatus>({ state: 'waiting', kind: 'time', waitingOn: `Its next scheduled run (${runs.map((r) => clean(r.name)).join(', ')})`, ...(next ? { until: next } : {}), ...w });
}

/**
 * Something the task waits on will wake it: a trigger of its own watching outside it, a reply it asked
 * for, its wait clock, a routine's next run, a thread it put aside. Then its wait is a real one, whatever
 * became of its workers (worker-status.ts). Read from the facts, never from the words of a wait. Pure.
 */
export function wakesByItself(input: Pick<UserStatusInput, 'triggers' | 'waitingOnTasks' | 'schedules' | 'waitUntil' | 'threadSnoozeUntil'>, nowMs: number): boolean {
  const ahead = (at: string | null | undefined): boolean => !!at && Date.parse(at) > nowMs;
  return !!input.triggers?.length || !!input.waitingOnTasks?.length || ahead(input.waitUntil) || ahead(input.threadSnoozeUntil)
    || !!input.schedules?.some((r) => ahead(r.nextAt));
}

/**
 * Needs you is only ever an individual task (2026-10-31: a VP's copy of the ask of a task that was
 * already snoozed stood in Main's Needs you). Main or a lead whose status would ask the user waits
 * instead: on its teams, with its question in its chat, where he talks to it. A decision that belongs
 * to no task goes on a task of its own. Its prompt or failure is in its chat too. His own requests to
 * it are its Threads: the node carries their counts (`threads`), and every Org surface shows them as
 * threads ("3 threads" and the newest's title), never as a task's status (2026-11-03: a thread
 * waiting on him had made each VP read Needs you everywhere).
 */
function orgNodeNeverNeeds(s: UserStatus, input: UserStatusInput): UserStatus {
  if (!(input.isMain || input.isLead)) return s;
  const th = input.threads && input.threads.shown > 0 ? input.threads : undefined;
  const out = asOrgNode(s);
  return th && out.state !== 'done' ? { ...out, threads: th } : out;
}

/**
 * A task the user turned Threads on for (org/keeps-threads.ts; its facts carry `threads` only then)
 * reads Needs you while one of its threads waits on him, as a VP's thread would reach him
 * (decided 2026-11-18). A turn
 * running stays Working, a finished task Done, and its own ask (not Walnut's generic hand-back) speaks first. Main and the leads
 * carry their threads as counts instead (orgNodeNeverNeeds).
 */
export function taskThreadNeeds(s: UserStatus, input: UserStatusInput): UserStatus {
  const all = input.threads;
  // A card holding the task's own question that its status asks no more (a later turn said nothing of it) is a thread waiting on him.
  const th = all && (all.needs > 0 ? all : all.held ? { ...all, id: all.held.id, title: all.held.title, ask: all.held.ask } : undefined);
  if (input.isMain || input.isLead || !th) return s;
  // Its own ask speaks first; Walnut's generic "its turn ended" is no ask, the thread's is.
  if (s.state === 'done' || s.state === 'working' || (s.state === 'needs' && clean(s.ask) !== HANDED_BACK_ASK)) return s;
  // What the thread asks, in its own words (org/kept-served.ts), never a pointer to it
  // (2026-11-30: a list of what needed him read 'Answer the thread "<title>"' and nothing else);
  // its title when it says nothing more. `threads.id` names the thread (askThreadOf).
  const ask = clean(th.ask || th.title || 'Its thread waiting on you').slice(0, 300);
  return strip<UserStatus>({ state: 'needs', source: 'thread', ask, threads: th, ...(s.at ? { at: s.at } : {}), ...(s.reportAt ? { reportAt: s.reportAt } : {}) });
}

/** The thread a task's Needs you stands for (askThreadOf). */
export interface AskThread {
  /** The thread: the first card of the task's Needs you threads. */
  id: string;
  title: string;
  /** What it asks, in its own words (the status's ask). */
  ask: string;
  /** How many more of its threads wait on him. */
  more: number;
}

/**
 * The thread a task's Needs you is, when it is its own thread's (source thread, taskThreadNeeds):
 * every surface that draws the status draws that thread's card (web ThreadAskCard), or its words
 * where only a line fits. Null for any other status, and for a status that names no thread (it reads
 * as its line). Pure.
 */
export function askThreadOf(s: Pick<UserStatus, 'state' | 'source' | 'ask' | 'threads'> | null | undefined): AskThread | null {
  const th = s?.state === 'needs' && s.source === 'thread' ? s.threads : undefined;
  if (!th?.id) return null;
  return { id: th.id, title: th.title ?? '', ask: clean(s?.ask) || th.title || '', more: Math.max(0, th.needs - 1) };
}

/** The thread holding a task's own ask item (heldAskThreadOf): `item` is that item's id. */
export interface HeldAskThread extends AskThread { item: string }

/**
 * The thread that holds a task's own ask (experiment ask_threads: the status names it on the ask
 * item, user-status-sync.ts withAskThreads), when one does and the item is not snoozed: every surface
 * that draws the task's asks draws that thread's card for the item (its held AskCard answers through
 * the item itself), and the item's own card is not drawn again beside it. Null otherwise: the item
 * draws as before. Pure.
 */
export function heldAskThreadOf(s: Pick<UserStatus, 'state' | 'actions'> | null | undefined): HeldAskThread | null {
  // Working too: a question stays asked while a turn that is no answer of his runs (asks-through-turn.ts).
  const it = s?.state === 'needs' || s?.state === 'working' ? s.actions?.find((i) => i.kind === 'ask' && !!i.threadId && !i.snoozedUntil) : undefined;
  if (!it?.threadId) return null;
  return { id: it.threadId, title: it.summary, ask: it.summary, more: 0, item: it.id };
}

/** The thread a task's Needs you card draws: its own thread's ask, else the thread holding its ask item. Pure. */
export function askCardThreadOf(s: Pick<UserStatus, 'state' | 'source' | 'ask' | 'threads' | 'actions'> | null | undefined): AskThread | HeldAskThread | null {
  return askThreadOf(s) ?? heldAskThreadOf(s);
}

function asOrgNode(s: UserStatus): UserStatus {
  if (s.state !== 'needs') return s;
  const { ask, source, askForm: _form, checkedAt: _c, checkedBy: _b, unverified: _u, watchedAt: _wa, choice, askBy: _ab, askSessionId: _as, ...rest } = s;
  const said = clean(ask);
  const waitingOn = source === 'prompt' ? `You, in its chat: ${said}`
    : source === 'error' ? `You or Walnut, in its chat: ${said}`
      : said && said !== HANDED_BACK_ASK ? `Its teams; its question to you is in its chat: "${said.slice(0, 200)}"`
        : 'Your next message, or news from its teams';
  // On the user, in its chat (status-push says "on you"), never a Needs you of its own. Its own
  // question stays named, so a node above can answer it in the user's place (ask-answer.ts).
  const from = source === 'choice' || source === 'prompt' || source === 'letter' ? source : undefined;
  const chatAsk = (source === 'session' || from) && said && said !== HANDED_BACK_ASK ? said : undefined;
  return {
    ...rest, state: 'waiting', kind: 'you', waitingOn,
    ...(chatAsk ? { chatAsk, ...(from ? { chatAskFrom: from } : {}), ...(from === 'choice' && choice ? { choice } : {}) } : {}),
  };
}

/**
 * The task's open ask of the user, or null: read before every branch that can say Waiting, in every
 * phase (a task parked on its watches can still need the user's yes, and must say so). A task
 * that needs a person's answer never reads Waiting; that is only for one held up by something external
 * alone. A watch, a trigger, a wait clock, its own work or a park only say what else wakes it.
 *
 * In order: its report's ask, a wait its report names that is the user's (such as "other: the
 * seed list"), its unanswered decision letter, an unanswered Board choice about it (the task's own
 * words come first: a letter or a choice is a place to answer, never what overrides them).
 *
 * The latest report's ask stands after the phase moved (askStands): a trigger's wake can take the
 * task off NEED_ACTION and the CLI settle the line without a turn, so no report comes, and the ask
 * would read as an old turn's while the task shows "A watch". Only a newer report, the person's own message since,
 * or an answer for them (user-status-sync.ts) replaces it.
 */
function openAskOf(input: UserStatusInput, anyReport: StatusReport | null, w: ReturnType<typeof words>): UserStatus | null {
  const report = askingReportOf(input);
  const src = report ? askSourceFields(report) : {};
  if (reportAsksUser(report)) return strip<UserStatus>({ state: 'needs', source: 'session', ask: clean(report.ask), ...w, ...src });
  // On NEED_ACTION the phase already says it is the user's turn, so any wait its report names is
  // theirs (waitIsUsers); elsewhere only a wait that names the user is (reportWaitsOnUser). A
  // program's run is on NEED_ACTION after every turn, asked for by no one: there too only a wait
  // that names the user is theirs, and one on a clock or a check is its program's.
  const anyWaitIsUsers = input.phase === 'NEED_ACTION' && !input.programRun;
  if (report && !none(report.waiting_on) && (anyWaitIsUsers ? waitIsUsers(report) : reportWaitsOnUser(report))) {
    return strip<UserStatus>({ state: 'needs', source: 'session', ask: clean(report!.waiting_on), ...w, ...src });
  }
  if (!none(input.openLetter)) return strip<UserStatus>({ state: 'needs', source: 'letter', ask: clean(input.openLetter), ...w });
  if (!none(input.openChoice) && (input.openChoiceLeft || !choiceOverruled(input, anyReport))) {
    return strip<UserStatus>({ state: 'needs', source: 'choice', ask: clean(input.openChoice), ...(input.openChoiceRef ? { choice: { ...input.openChoiceRef } } : {}), ...w });
  }
  return null;
}

/** Whether an ask of the user in a report from before the phase's last move still stands: no person
 *  wrote to the task since (their message answers it, and its turn speaks next). Their answer to another question of the
 *  task, on its card, is no such message (personSpokeAt; 2026-12-28: it took this one out of their sight). */
export function askStands(input: UserStatusInput, r: StatusReport | null): r is StatusReport {
  if (!r || !(reportAsksUser(r) || reportWaitsOnUser(r))) return false;
  const spoke = Date.parse(input.personSpokeAt ?? '');
  return !(Number.isFinite(spoke) && spoke >= Date.parse(r.at));
}

/**
 * The report whose ask the status raises: the latest turn's, else an older one whose ask still stands.
 * What that report says of its ask (the place it left it to, that it is the same decision or another)
 * holds exactly as long as the ask does, so whoever reads those reads them here, never by reportIsCurrent alone
 * (of another task: user-status-sync.ts declaredOf), and of that ask only, never of what a close left for him (heldAsk)
 * (2026-12-27: told his answer on the card it had left its question to, a task had a turn that wrote no
 * report; the ask stood, its pointer did not, and he was asked again what he had answered).
 */
export function askingReportOf(input: UserStatusInput): StatusReport | null {
  const r = input.report ?? null;
  return reportIsCurrent(input) || askStands(input, r) ? r : null;
}

function derive(input: UserStatusInput, nowMs: number): UserStatus {
  const anyReport = input.report ?? null;
  if (input.phase === 'COMPLETE' || input.status === 'done') return { state: 'done' };

  const running = input.processStatus === 'running' && !input.pendingPermissionTool;
  const w = words(anyReport, nowMs, running, input.workWords);
  // Only a report of the latest turn says what it is waiting on or asking.
  const report = reportIsCurrent(input) ? anyReport : null;
  // Spread only where a return puts the report's own ask (src) or waiting_on (waitSrc) in its words.
  const src = report ? askSourceFields(report) : {};
  const waitSrc = report ? waitingSourceFields(report) : {};
  // The machine stopped it: unless its own latest report asks the user something, it is Walnut's
  // and its lead's to bring back, not the user's.
  const asksUser = report?.state === 'needs' || (report?.state === 'waiting' && report.waiting_kind === 'you');
  const machine = asksUser ? null : machineStop(input, w, nowMs);

  // A live prompt blocks on the user (the session machine moves the phase to NEED_ACTION with it).
  if (input.pendingPermissionTool) {
    return strip({ state: 'needs', source: 'prompt', ask: `Answer the ${input.pendingPermissionTool} prompt in its session.`, ...w, stale: undefined });
  }
  // Working is a turn running right now, whatever its phase says, or its own work going
  // on without one (ownWork), read below once nothing asks the user.
  if (running) return strip({ state: 'working', ...w });
  // Its session waits for the person's choice about its workspace (a failed setup, a file to allow).
  if (!none(input.workspaceHold)) return strip({ state: 'needs', source: 'error', ask: clean(input.workspaceHold!), ...w });
  // A close its session tried left something for the user: a task with a step of the user's still
  // open in its Progress must not read Done. Its own later ask, when it has one, speaks,
  // but only while it is before the user on this very task (reportAskElsewhere).
  if (input.owedHold && !input.isMain && !input.isLead && !none(input.owedHold.ask)) {
    const fromReport = report?.state === 'needs' && !none(report.ask) && !input.reportAskElsewhere;
    const heldAsk = fromReport ? clean(report!.ask) : clean(input.owedHold.ask);
    // A held ask from an earlier close has no recorded writer: unknown, never the current report's.
    // The hold's own words are marked as such (heldAsk): a later close reads them as the hold, never
    // as a new item of the user.
    return strip({ state: 'needs', source: 'session', ask: heldAsk, ...(fromReport ? {} : { heldAsk: true as const }), ...w, ...(fromReport ? src : {}) });
  }
  // Only letters and Board choices were left. Each speaks as itself below (openAskOf), but not past the report's question,
  // which waits at another place and would hide them there.
  const left = input.reportAskElsewhere && !input.isMain && !input.isLead ? input.owedHold?.items?.[0] : undefined;
  if (left?.choice) return strip({ state: 'needs', source: 'choice', ask: clean(left.choice.title), choice: { board: left.choice.board, id: left.choice.id }, heldAsk: true as const, ...w });
  if (left?.letter && !none(input.openLetter)) return strip({ state: 'needs', source: 'letter', ask: clean(input.openLetter), heldAsk: true as const, ...w });
  // An open ask of the user is Needs you in EVERY phase, before anything that says what else it waits
  // on: a watch, a trigger, a clock, its own work, a park, a start waiting for a host (openAskOf).
  const asked = openAskOf(input, anyReport, w);
  if (asked) return asked;
  // Its own current report says it needs the user but asks nothing (FOR_USER_STATE needs-you with no
  // FOR_USER_ASK): its words are theirs to read, in every phase, never a wait on a watch (2026-11-19:
  // the deploy task's trigger turn wrote exactly that and read "A watch" again). Main and a lead keep
  // their own wait on the user's next message below. A turn that answered a person in their chat
  // and then parked on its own trigger keeps the park: they read the answer as it came (the
  // answered_person rule below; tests/core/own-park-survives-turn-end.test.ts).
  // Not a task parked on its own wait, though (2026-11-20 and 11-22: a check its wait clock woke
  // that found nothing new read as Needs you while it was only waiting): its park says what it
  // waits on, read below.
  // Nor a program's run nobody asked for: it has no one's question to answer, so words with no ask
  // are its program's to take (a run that reports needs-you with nothing to decide must not read
  // "It answered your question"); its real ask was read above.
  if (report?.state === 'needs' && none(report.ask) && !report.kindless_ask && !report.answered_person && !report.reacted && !input.isMain && !input.isLead && input.phase !== 'WAITING') {
    return input.programRun ? programRunWait(w) : toRead('answer', ANSWER_TO_READ, w);
  }
  const own = ownWork(input, report, w, nowMs);
  // Its start waits for room on a host (sessions/start-queue.ts; a start clears it), whatever its
  // phase: a first start, a retry after a failed one, a parked task started again. A person's own
  // mark of Needs you still says so.
  if (input.startQueue && !input.markedByPerson) {
    return strip({ state: 'waiting', kind: 'machine', waitingOn: queuedWaitingOn(input.startQueue), ...w });
  }
  // Its start did not happen (no host had room, the spawn failed) and nothing ran since: the row
  // says why, so its lead and the user see it (a start that did not happen counts as
  // an error). A person's own mark of Needs you still says so.
  // A TODO's start that made a session record before it failed: that record never ran a turn.
  if (input.startFailed && (!input.hasSession || input.phase === 'TODO') && !input.markedByPerson) {
    return strip({ state: 'waiting', kind: 'not-started', waitingOn: clipped(input.startFailed.startsWith('Did not start') ? input.startFailed : `Did not start: ${input.startFailed}`, 240), ...w });
  }

  // The state is the task's own phase (2026-10-26): the task updates it itself, and its leader
  // can update it too. The task system already holds a status, so this uses that one.
  // The task sets it (its turn's own report moves it, session-hooks/builtins.ts), its leader or the
  // user may set it, and nothing here overrides it: what follows only says why, in words.
  if (input.phase === 'NEED_ACTION') {
    // Its own ask, a letter and a Board choice were read above (openAskOf), in every phase.
    // A message that never reached the session: the cause is what the user fixes,
    // not a session that "failed" or a turn that ended (2026-10-28).
    if (!none(input.undeliveredMessage)) {
      const raw = clean(input.undeliveredMessage);
      // The user's own terminal holds the session: say that, not "failed" (2026-10-28).
      const terminal = /has this session open in a terminal right now \(([^)]*)\)/.exec(raw);
      if (terminal) {
        return strip({ state: 'needs', source: 'error', ask: `The user (or someone) has its session open in a terminal right now (${terminal[1].slice(0, 80)}), so a message to it waits. The task is fine; Retry it once that terminal is closed.`, ...w });
      }
      const why = raw.replace(/^Not delivered( yet)?:\s*/i, '');
      return failureOf(input, w, `A message to it was not delivered: ${why.slice(0, 220)}`, `a message to it was not delivered (${why.slice(0, 200)})`, false, why);
    }
    if (machine) return machine;
    // A machine stop under a turn that asked the user something: the ask is what they answer.
    if (input.processStatus === 'error' && !infraStopCause(input)) {
      const why = clean(input.errorMessage);
      // Walnut retries a transient turn error by itself first (session-auto-continue.ts).
      const retryAt = Date.parse(input.autoRetryAt ?? '');
      if (Number.isFinite(retryAt)) {
        const at = clockTime(retryAt);
        return strip({ state: 'waiting', kind: 'machine', waitingOn: clipped(`Walnut, retrying its failed turn by itself at ${at}${why ? ` (${clipped(why, 140)})` : ''}`, 240), ...w, stoppedBy: 'machine' });
      }
      // Cut at a word (2026-11-24: "…so Walnut stopped the tur). Retry it").
      return failureOf(input, w, why ? `Its session failed (${clipped(why, 140)}). Retry it or open it.` : 'Its session failed. Retry it or open it.',
        why ? `its session failed again after Walnut's own retry (${clipped(why, 160)})` : 'its session failed', false, why);
    }
    // Its team was stopped in one step (sessions/team-stop.ts) and it ran no turn since: it waits
    // for the resume or a message, and says so, rather than reading as a session that stopped for
    // no reason. A report written after the stop is a turn of its own and speaks for itself.
    const stoppedAt = Date.parse(input.teamStoppedAt ?? '');
    if (Number.isFinite(stoppedAt) && !running && !asksUser && !(anyReport && Date.parse(anyReport.at) > stoppedAt)) {
      return strip({ state: 'waiting', kind: input.hasLeader ? 'lead' : 'you', waitingOn: 'Its team was stopped: Resume the team, or a message to it, starts it again', ...w });
    }
    // A person set it to need them: their own ask, whatever its turn said.
    if (input.markedByPerson) return strip({ state: 'needs', ask: MARKED_ASK, ...w });
    // It answered the user's message (until 2026-10-31 such a task went to Waiting before the answer
    // was read): the answer is the user's to read first, so its phase keeps it on their list until
    // they write again or a turn of its own (a trigger it armed) parks it; it asks nothing, so it is
    // no Needs you (2026-11-02) and no 4-hour re-check (needs-recheck.ts reads only Needs you).
    if (report && report.answered_person && report.state !== 'done' && !input.isMain && !input.isLead) {
      const on = report.state === 'waiting' && !report.kindless_ask ? clean(report.waiting_on) : '';
      return toRead('answer', on ? `${ANSWER_TO_READ}; then it waits on: ${on.slice(0, 160)}` : ANSWER_TO_READ, on ? { ...w, ...waitSrc } : w);
    }
    // An ask with no kind of the user's own and no lead above it: its result is there to read
    // (a program's run: its program's to take, resultOf).
    if (report?.kindless_ask && !hasAbove(input)) return resultOf(input, w);
    // Its own report says done (doneStatus): a task with a leader waits on its lead to check it, never
    // parked for it (report-phase.ts). One with none is the user's to read and close, and a wait on
    // the user is Needs you, never Waiting: parked under Waiting, a result to read and close
    // would go unseen.
    if (report?.state === 'done') return doneStatus(input, w);
    // It said its own work goes on (a build it started, a test run) and something wakes it: Working.
    if (own) return own;
    // Its own armed trigger wakes it (a fire resumes a stopped session): with no ask of its own and no
    // turn running (a NEED_ACTION set inside a turn waits for that turn's report), it waits on the watch.
    // Not Main or a lead: they are never closed, and their NEED_ACTION is the user's turn to talk.
    const watch = running || input.isMain || input.isLead ? null : wakeSource(input, w, nowMs, false);
    // It waits on another task of its own: a reply it asked for, or its own subtask at work (its
    // reviewer). That task's answer or news wakes it, so it is no one's to look at now (2026-11-07:
    // workers whose review subtask ran read "Waiting on its lead" and filled their lead's list).
    const awaited = !running && !input.reportPending ? awaitedTask(input, w) : null;
    if (awaited) return awaited;
    // A worker whose session stopped (Walnut's idle reap, a stop) with no report of its own saying it
    // needs the user: its lead is the one to look (2026-10-27: a worker reaped while its tests ran read
    // Needs you everywhere). The reap still hands it back, so a reply its lead waits for is settled.
    if (!watch && input.hasLeader && !input.isLead && !input.isMain && input.processStatus === 'stopped') {
      return strip({ state: 'waiting', kind: 'lead', waitingOn: 'Its lead, to look at it: its session stopped before it said it needs anything', ...w });
    }
    // Its turn just ended and its report is on the way: only that report can say it asks anything.
    if (input.reportPending) {
      return strip({ state: 'waiting', kind: 'other', waitingOn: 'Its report on the turn that just ended', ...w, transient: true });
    }
    if (watch) return watch;
    // No ask of its own (decided 2026-10-31): a Needs you list must show what is actually being
    // waited on, not just the lead's name, so Needs you always carries a concrete ask. A worker whose
    // turn ended without one waits on its lead, idle or stopped; Main and a lead wait on the user's
    // next message (or their teams' news), and their node lists its tasks' asks, not itself.
    if (input.isMain || input.isLead) return strip({ state: 'waiting', kind: 'you', waitingOn: 'Your next message, or news from its teams', ...w });
    if (input.hasLeader) return strip({ state: 'waiting', kind: 'lead', waitingOn: 'Its lead, to look at it: its turn ended without asking you anything', ...w });
    // A program's run a plugin put on the board (types.ts isProgramRunTask: imported, or run in
    // Walnut by its job): nobody asked for it, so what its turn left is no one's to read; it waits
    // on the program that runs it (2026-11-19: 89 such runs sat in one user's Needs you). Every
    // real ask above still wins.
    if (input.programRun) return programRunWait(w);
    // No session ever ran a turn here: a person or a lead set it to need the user by hand, which is
    // their word, not a turn's end.
    if (!input.hasSession) return strip({ state: 'needs', ask: MARKED_ASK, ...w });
    // Its turn put an emoji on his message and said nothing: there is nothing to read, and it goes on when he writes.
    if (report?.reacted) return strip({ state: 'waiting', kind: 'you', waitingOn: 'Your next message', ...w });
    // Nothing asked: the words its turn ended with, once Walnut has read them, are there to read.
    return toRead('turn', turnToReadLine(input.lastWords), w);
  }

  if (input.phase === 'IN_PROGRESS') {
    // In progress with no turn running is Waiting, with its reason (Working is a running turn only).
    if (!input.hasSession) return strip({ state: 'waiting', kind: 'not-started', waitingOn: 'Marked in progress; no session runs it', ...w });
    if (machine) return machine;
    // It said its own work carries on (a background job, a build it watches) and something wakes it.
    if (own) return own;
    // It said it is done and its turn left the phase as it was (report-phase.ts: a done report never
    // moves it): finished, never "stuck" (2026-11-19, a worker done read "It stopped, and nothing
    // will wake it" instead of its lead's check).
    if (report?.state === 'done') return doneStatus(input, w);
    // In progress with nothing running: on whom it waits, so no one reads "working" on an idle session.
    if (input.isMain) return strip({ state: 'waiting', kind: 'you', waitingOn: 'Your next message, or news from its teams', ...w });
    if ((input.openWorkers ?? 0) > 0) {
      const n = input.openWorkers!;
      return strip({ state: 'waiting', kind: 'task', waitingOn: n === 1 ? 'Its worker (1 open)' : `Its workers (${n} open)`, ...w });
    }
    // A reply it asked for, or its subtasks at work: their answer or news wakes it, as in the other
    // phases (2026-12-05: with an idle CLI no longer read as carrying its work, such a task read
    // "It stopped" while the reply it asked for was due).
    const team = awaitedTask(input, w);
    if (team) return team;
    // Not stuck while its own armed trigger or scheduled routine will wake it; a failed session
    // is still read as stuck, a watch never hides it.
    const wake = input.processStatus === 'error' ? null : wakeSource(input, w, nowMs, true);
    if (wake) return wake;
    // Asleep with its pod, which is being woken for what waits for it.
    if (input.podWaking) return strip({ state: 'waiting', kind: 'machine', waitingOn: `Its pod to wake: ${input.podWaking}`, ...w });
    return strip({ state: 'waiting', kind: 'stuck', waitingOn: 'It stopped, and nothing will wake it', ...w });
  }

  // Its start is on the way (the CLI comes up next): Working, never Not started.
  if (input.phase === 'TODO' && input.hasSession && input.startInFlight) return strip({ state: 'working', ...w });
  // Only a TODO no session ever ran reaches here (startedPhaseOf).
  if (input.phase === 'TODO') return strip({ state: 'waiting', kind: 'not-started', waitingOn: NOT_STARTED_YET, ...w });

  // WAITING (and any phase an older writer left): on what, from the facts first, then its words.
  const tasks = (input.waitingOnTasks ?? []).map(clean).filter(Boolean);
  const until = input.waitUntil && Date.parse(input.waitUntil) > nowMs ? input.waitUntil : null;
  const reported = report?.state === 'waiting' && !none(report.waiting_on) ? clean(report.waiting_on) : '';
  const reportedKind = report?.state === 'waiting' ? reportWaitKind(report, hasAbove(input)) : undefined;
  if (machine) return machine;
  // Parked on its own work (its build, its test run, a deploy of its change): that is Working, not a
  // wait (2026-11-02): Waiting is only for a task held up by something other than its own work.
  if (own && !tasks.length) return own;
  if (tasks.length) return strip({ state: 'waiting', kind: 'task', waitingOn: reported || `A reply from ${tasks.join(', ')}`, ...w, ...(reported ? waitSrc : {}) });
  // Parked on the user (an older writer, a person's park): the user's ask, never a Waiting on them.
  // An ask with no kind of the user's own is no ask of theirs: with no lead above it, the task is a
  // result to read and close (a program's run: its program's to take, resultOf).
  if (report?.kindless_ask && !hasAbove(input)) return resultOf(input, w);
  if (reported && reportedKind && reportedKind !== 'stuck') return strip({ state: 'waiting', kind: reportedKind, waitingOn: reported, ...(until ? { until } : {}), ...w, ...waitSrc });
  // A standing routine: between fires it waits on the next one.
  const wake = wakeSource(input, w, nowMs, true);
  if (wake) return wake;
  if (report?.state === 'done') return doneStatus(input, w);
  if (until) return strip({ state: 'waiting', kind: 'time', waitingOn: 'Its next check', until, ...w });
  // Parked while its subtasks are at work: on them, never "a message" (replies were read above).
  const team = awaitedTask(input, w);
  if (team) return team;
  if (input.phase === 'WAITING') return strip({ state: 'waiting', kind: 'other', waitingOn: 'A message (parked with no clock or watch)', ...w });
  return strip({ state: fallbackUserState(input.phase), ...w });
}

/**
 * The other task a task waits on by the facts, or null: a reply it asked for (waitingOnTasks), then
 * its own subtasks at work (workersAtWork). Every wait source a hand-back must name before it
 * reads as its lead's (tests/core/user-status-own-waits.test.ts lists them).
 */
export const OWN_TASK_WAIT_SOURCES = ['waitingOnTasks', 'workersAtWork'] as const satisfies readonly (keyof UserStatusInput)[];

function awaitedTask(input: UserStatusInput, w: ReturnType<typeof words>): UserStatus | null {
  const replies = (input.waitingOnTasks ?? []).map(clean).filter(Boolean);
  if (replies.length) return strip<UserStatus>({ state: 'waiting', kind: 'task', waitingOn: `A reply from ${replies.slice(0, 3).join(', ')}`, ...w });
  const workers = (input.workersAtWork ?? []).map(clean).filter(Boolean);
  if (workers.length) {
    const named = workers.slice(0, 3).join(', ') + (workers.length > 3 ? ` and ${workers.length - 3} more` : '');
    return strip<UserStatus>({ state: 'waiting', kind: 'task', waitingOn: `Its ${workers.length === 1 ? 'subtask' : 'subtasks'} at work: ${named}`, ...w });
  }
  return null;
}

/** The state of a task the server has not derived yet (an older server, a row before the
 *  first pass): the phase alone, as an older Walnut meant it (NEED_ACTION was "handed back
 *  to you"), the same on every surface: the web task rows (taskNeedsAction), the Board's
 *  chips, the Org counts and iOS (TeamStatusModel.state, BoardModel.needsHuman). The
 *  server derives every open task within seconds of boot, so this rarely shows. */
export function fallbackUserState(phase: string | undefined, status?: string): UserState {
  if (phase === 'COMPLETE' || status === 'done') return 'done';
  if (phase === 'NEED_ACTION') return 'needs';
  return phase === 'IN_PROGRESS' ? 'working' : 'waiting';
}

/** The keys of the status every agent task read carries (agentStatusView). */
export const AGENT_STATUS_KEYS = ['state', 'ask', 'source', 'threads', 'kind', 'waitingOn', 'toRead', 'category', 'carriesOn', 'now', 'at', 'checkedAt', 'unverified', 'until', 'snoozed', 'sameAsk', 'answeredFor'] as const;

/**
 * The live status an agent reads beside a task in every list, bulk and single read. The task's
 * `summary` can be old and about an earlier ask, so an agent that relies on it would report an
 * ask the user has already answered in the task chat. This is the stored user_status cut to what says whether it asks the user anything now, and since when: a completed
 * task is Done; one not derived yet reads its phase as an older Walnut meant it. Pure.
 */
export function agentStatusView(task: { phase?: unknown; status?: unknown; user_status?: unknown }): Partial<UserStatus> & { state: UserState } {
  const phase = typeof task.phase === 'string' ? task.phase : undefined;
  const status = typeof task.status === 'string' ? task.status : undefined;
  if (phase === 'COMPLETE' || status === 'done') return { state: 'done' };
  const us = task.user_status as Partial<UserStatus> | null | undefined;
  if (!us?.state) return { state: fallbackUserState(phase, status) };
  const out: Record<string, unknown> = {};
  for (const k of AGENT_STATUS_KEYS) if (us[k] !== undefined && us[k] !== null && us[k] !== '') out[k] = us[k];
  return out as Partial<UserStatus> & { state: UserState };
}

/** The words that say a task's summary is history, not its ask (every read that gives a summary). */
export const SUMMARY_IS_HISTORY = 'summary is the note\'s Executive Summary as of summary_at (absent: written before Walnut kept the time, so older still), often about an earlier turn: what the task asks the user now is user_status (state, ask, at, checkedAt), never the summary.';

/** When the task's summary was last written (its per-field change time), when known. Pure. */
export function summaryAt(task: { field_at?: unknown }): string | undefined {
  const at = (task.field_at as Record<string, unknown> | undefined)?.summary;
  return typeof at === 'string' && at ? at : undefined;
}

/** `read` is optional for a count an older server sent (it counted those under waiting). */
export interface UserStatusCounts { needs: number; read?: number; working: number; waiting: number; done: number }

export function countUserStates(statuses: Iterable<Pick<UserStatus, 'state'>>): Required<UserStatusCounts> {
  const c: Required<UserStatusCounts> = { needs: 0, read: 0, working: 0, waiting: 0, done: 0 };
  for (const s of statuses) c[s.state] = (c[s.state] ?? 0) + 1;
  return c;
}

/** "2 Needs you · 1 To read · 10 Working · 16 Waiting / snoozed · 12 Completed", the one line every
 *  surface prints; To read only when there is one. */
export function userStatusLine(c: UserStatusCounts, opts: { withDone?: boolean } = {}): string {
  // To read is counted under Needs you, where it is drawn (shownState).
  const parts = [stateCountLabel('needs', c.needs + (c.read ?? 0)), stateCountLabel('working', c.working), stateCountLabel('waiting', c.waiting)];
  if (opts.withDone !== false) parts.push(stateCountLabel('done', c.done));
  return parts.join(' · ');
}

// ── The Brief: Main's or a lead's short letter to the user (sessions/brief-write.ts) ──

/** What the session wrote, and when (Task.brief). */
export interface TaskBrief {
  text: string;
  at: string;
  /** The lines that break the Brief's rules (sessions/brief-rules.ts), as Walnut found them. */
  issues?: Array<{ kind: 'no_task' | 'no_vp'; line: string; vp?: { id: string; title: string } }>;
  /** Each named task's status mark when it was written (sessions/brief-fresh.ts briefSnapshot):
   *  a line whose task's mark differs now moved since. Absent on a letter stored before. */
  marks?: Record<string, string>;
  /** The tasks that asked the user when it was written (a lead's team, Main's org). */
  asks?: string[];
  /** The lines of `text` Walnut wrote (sessions/brief-structure.ts briefWalnutLines), word for
   *  word: not its writer's, so BRIEF_MAX_CHARS leaves them out. Absent on a letter stored before. */
  added?: string[];
  /** The language Walnut wrote its own lines in (sessions/brief-structure.ts BriefLang): the page
   *  writes them again in it. Absent on a letter stored before: read from the letter. */
  lang?: 'en' | 'zh';
  /** Who wrote each part of `text` (sessions/brief-source.ts): a path opens on its writer's
   *  machine. Absent on a letter stored before: every part reads as an unknown writer. */
  text_sources?: import('./boards/board-html-source.js').BoardHtmlSource[];
}

/** The longest Brief kept: a dozen lines, not a document (Main's lines carry two task refs). */
export const BRIEF_MAX_CHARS = 4000;

export { briefTeam, type BriefTask } from './brief-team.js';

// ── The Brief's three sections: what needs the user, what works, what waits ──

/**
 * Every Brief has these sections, in this order, under these headings (decided 2026-10-30), so it
 * shows apart what needs the user, what is in progress and what waits. The sections follow the
 * status each task already has: a task's line goes in the section of its own
 * live status (Task.user_status), whose Waiting covers a snoozed or parked task, and To read (2026-11-02)
 * a finished result or an answer with nothing asked. Done work has no section: it leaves the Brief. sessions/brief-structure.ts keeps every stored Brief in this shape.
 */
export const BRIEF_SECTIONS: ReadonlyArray<{ state: Exclude<UserState, 'done' | 'read'>; heading: string; optional?: true }> = [
  // A task with only something to read is under Needs you too (shownState, 2026-11-03).
  { state: 'needs', heading: 'Needs you' },
  { state: 'working', heading: 'Working' },
  { state: 'waiting', heading: 'Waiting' },
];

/** A team task as the Brief's section lists read it. */
export interface BriefSectionTask extends BriefTask {
  status?: string;
  user_status?: UserStatus;
  /** Its latest result (peers/structured-reply.ts): Partial while not_done is set and unsettled. */
  result_report?: { not_done?: readonly string[]; settled?: unknown; at?: string };
}

export function resultIsPartial(r: BriefSectionTask['result_report']): boolean {
  return !!r?.not_done?.length && !r.settled;
}

/** "Limited · resets 3:00 PM" for a task whose usage-limit wait Walnut ends by itself (status.limit),
 *  else null. Every row and status word of the web reads this one line. */
export function limitedLine(status: Pick<UserStatus, 'state' | 'limit'> | null | undefined, nowMs: number = Date.now()): string | null {
  const l = status?.limit;
  if (!l || status?.state !== 'waiting') return null;
  // The banner's own clock words (limitTimeWords), so the row and the banner name one time one way.
  if (l.resetsAt && Date.parse(l.resetsAt) > nowMs) return `Limited · resets ${l.estimate ? 'about ' : ''}${limitTimeWords(l.resetsAt, nowMs)}`;
  // The reset has passed (or was never named): what comes next is Walnut's continue.
  const due = l.dueAt ? Date.parse(l.dueAt) : NaN;
  // Past the reset the limit no longer holds it: "Continuing", the banner's own word.
  if (l.resetsAt) return Number.isFinite(due) && due > nowMs ? `Continuing · at ${limitTimeWords(l.dueAt, nowMs)}` : 'Continuing · shortly';
  return Number.isFinite(due) && due > nowMs ? `Limited · tries again ${limitTimeWords(l.dueAt, nowMs)}` : 'Limited · trying again shortly';
}
