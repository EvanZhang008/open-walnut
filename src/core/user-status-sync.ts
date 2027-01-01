/**
 * Keeps `task.user_status` (src/core/user-status.ts) current on the leader, so every surface
 * (web REST and WS, the iOS v1 projection, the Org page, the Board) reads ONE stored value
 * instead of each deriving its own from the phase, which lets the same team read a different
 * count on a Board tile, on a section and on the Org page.
 *
 * The facts live in several stores, none keyed by task: the session records (running, a
 * prompt, an error), the inbox (an unanswered action_required letter), the Boards (an
 * unanswered choice), the reply requests and the triggers. A pass reads each store ONCE and
 * derives every open task it was asked about; a write happens only when the derived value
 * changed, through updateTaskRaw (one row, no sync push), so it never loops: its own
 * task:updated carries source 'user-status' and is ignored here.
 *
 * Passes run on the events that move a status (a task write, a session status or prompt,
 * a letter, a Board, a trigger), debounced, and on a minute sweep that catches what has no
 * event (a reply request opening or settling, a clock passing, words turning a day old).
 *
 * The Mac derives (boot-policy row 'user-status'); a replica reads the rows it copies, so
 * while the Mac is away the stored statuses stay as it left them until it is back.
 */
import { aheadOfNow } from './cron/future-marks.js';
import { eventLoopP99Ms } from './event-loop-monitor.js';
import { switchesReadFrom } from './switch-epoch.js';
import { experimentalEnabled } from './experimental.js';
import { workerStatus } from './worker-status.js';
import { currentLastWords } from './sessions/last-words.js';
import { personMarkedNeeds } from './sessions/person-needs.js';
import { bus, EventNames } from './event-bus.js';
import { log } from '../logging/index.js';
import { FileLockTimeoutError } from '../utils/file-lock.js';
import { rethrowFrozenWrite } from './org/frozen-read.js';
import { bootPolicy } from './boot-policy.js';
import { routineRunToClose } from './routines/run-close.js';
import { createLateGather } from './session-channel/late-gather.js';
import { workReportOf } from './turn-said.js';
import { phaseForReport } from './sessions/report-phase.js';
import { askFormFrom, askingReportOf, claimsWorkNothingWakes, deriveUserStatus, dueStatus, fallbackUserState, needsCategoryOf, reportAsksUser, reportIsCurrent, reportWaitsOnUser, rollUpAsks, taskThreadNeeds, TURN_TO_READ, wakesByItself, type HeldLine, type UserStatus, type UserStatusInput, type WorkStatus } from './user-status.js';
import { answerContextOf, reportDecision } from './ask-decision.js';
import { statusReportAt } from './report-written.js';
import { answeredAbove, answerFor, answersOf, foldOf, foldSameAsk, askedInWords, withdrawnAtOf, type RelativeAsk, exactWords } from './same-ask.js';
import { groupByParent, relativeAsksOver, tasksByIdOf, tasksByParentOf, treeAround } from './same-ask-tree.js';
import { boardFactsOf, boardIdsOf, childrenInPass, layeredTasksById, seenInPass, waitsBehind, type ChildrenOf, type PassOverlay } from './board-status-facts.js';
import { projectKey } from './inbox-project.js';
import { openOwed, owedToHim } from './peers/structured-reply.js';
import { isTaskPointer, ownerChain, pointedLettersOf, foldKept, resolveDecisionOwner, toldAnswered } from './decision-owner.js';
import { readPointedLetters, type LettersOf } from './sessions/letter-pointer.js';
import { readToldPlaces } from './sessions/standing-pointer.js';
import { isReportPending, onReportPendingChange } from './sessions/report-pending.js';
import { noteNothingWakes } from './sessions/nothing-wakes.js';
import { wakesTask, wakeWordsOf } from './routines/routine-wake-target.js';
import { isExternalImportTask, isProgramRunTask, type Task } from './types.js';
import type { ThreadCounts } from './org/thread-view.js';
import { holderThreadsOf, holdsOnThread, repliedOnThread, threadRelatives, type HolderThreads } from './org/thread-held-decision.js';
import type { OutlivingSource } from './sessions/outliving-work.js';
import { snoozedUntil, startDateMs } from './snooze.js';
import { isQuietTurn } from './sessions/quiet-turn.js';
import { answeredAt, asksByName, namesRows, reportQuestionIds, spokeAt } from './sessions/person-inputs.js';
import { decisionSinceOf } from './sessions/user-spoke.js';
import type { InputRecord } from './sessions/person-input-stamp.js';
import { workspaceHoldAsk } from './workspaces/decisions.js';
import { orgEnabledCached } from './org/org-enabled.js';
import { decisionAnswered } from './human-inbox/open-decision.js';
import { allEndedAtMs, ownWorkInFlight, sessionWorkEndedAtMs, triggerWatchesOwnWork } from './task-wait-wake.js';
import { askThreadsNow, keepsThreads, threadsForEveryTask, threadsOnNow } from './org/keeps-threads.js';
import { stillAsks } from './org/ask-alike.js';
import { askAsideOf, askPlacesOf, holdsAskThreadsOnly, setAskThreadsSwitch, standingAskId } from './org/ask-threads.js';
import { heldLetterIds, holdsLettersNow, isLetterThread, lettersAsThreadsNow } from './human-inbox/letter-threads.js';
import { briefOffNow, setBriefOff } from './org/brief-off.js';
import { threadsPopUpNow as popUpNow } from './org/thread-popup-rules.js';
import { isChoiceThread } from './boards/choice-threads.js';
import { mayHideAsks, withAsksThroughTurn } from './asks-through-turn.js';
import { applyActions, detailOf, ownItemOf, withMore, withLeftToo, wordsItemId, type ActionItem, type ActionSnooze } from './action-needed.js';
import { leftQuestion } from './sessions/hold-box.js';
import { askedBeside, cut, heldPlain, heldWords, isHeldItem, asksBeside, reportBeside } from './sessions/hold-items.js';
import { placeOf, quietLetters } from './sessions/hold-places.js';
import { takenAsksOf } from './org/ask-taken-report.js';
import { taskLines, withLineSince } from './task-lines.js';
import { feedStableNow } from './org/thread-feed-switch.js';
import { approvalItemsByTask, letterItem, promptItem } from './action-needed-facts.js';
import { marksOnly } from '../lib/threads-change.js';
import { withReadScope } from './read-scope.js';
import { meteredWork } from './observability/work-memory.js';
import { isFrozenList } from '../lib/frozen-list.js';
import { snoozeWakesTask } from './org/thread-snooze-times.js';

const SUBSCRIBER = 'user-status-sync';
const OWN_SOURCE = 'user-status';
const DEBOUNCE_MS = 1_500;
/**
 * The wait of the fast lane: a change someone made by hand (a task written through the API, a
 * thread acted on) is derived after this, not after DEBOUNCE_MS, and never queued behind a pass
 * of every task. The debounce exists for the events sessions emit on every turn; a click has no
 * burst to fold, and the dot or pill it moves is read on every surface (2026-11-19: a thread
 * acted on in the Org page kept its node's red dot for 20 to 35 s, 1.5 s of debounce queued
 * behind passes of every task that took 2 to 11 s).
 */
const FAST_MS = 25;
/** A pass slower than this is logged with where its time went (walnut-logs.sh, `user-status: slow pass`). */
const SLOW_PASS_MS = 1_000;
/**
 * The most statuses one write of a pass stores (task-manager.ts updateTasksRaw: one write lock, one
 * transaction). One write per changed task, each waiting on the lock and the files the cross-process
 * lock makes, was most of a slow pass's write time on a busy machine. A chunk's transaction, and then
 * its announcements, each hold the loop for all its rows. 10 rows measured a median of 4 to 7 ms of CPU
 * in the transaction on a board of a real user's size on a loaded host (2026-12-19), the heaviest 10 to
 * 16 ms, no heavier than the heaviest one-row write (updateTaskRaw) there; 25 rows measured nearly twice the
 * median. tests/core/loop-sqlite-budget.test.ts fails a chunk past the whole loop budget
 * (src/core/sqlite-loop-budget.ts), not past half of it.
 */
export const STATUS_WRITE_CHUNK = 10;
/** Event sources whose task writes are a hand's, not a session's turn (the fast lane). */
const FAST_SOURCES: ReadonlySet<string> = new Set(['api', 'org-threads']);
const SWEEP_MS = 60_000;
/** After start, when the lost turn-end reports are asked for again (sessions attach first). */
const MISSED_REPORTS_DELAY_MS = 45_000;
let missedReportsTimer: ReturnType<typeof setTimeout> | null = null;
/** Emitted by human-inbox/letter-ops.ts when a letter is answered (or withdrawn). */
const LETTER_ANSWERED = 'human-inbox:answered';
/** Emitted by human-inbox/store.ts setLetterState: a letter read, archived or pinned. */
const LETTER_STATE = 'human-inbox:state';
/** An approval asked, answered, expired or withdrawn (approvals/store.ts APPROVAL_CHANGED). */
const APPROVAL_CHANGED = 'approval:changed';

let dirty = new Set<string>();
let all = false;
let fast = new Set<string>();
let fastTimer: ReturnType<typeof setTimeout> | null = null;
let fastRunning: Promise<void> | null = null;
/**
 * Marks are numbered, and a pass remembers the number it began at: a task marked again while a
 * pass was reading is not written by that pass (its facts may predate the change) and is derived
 * by the pass its mark queued. That is what lets the fast lane run beside a pass of every task
 * without the slower one writing an older answer over the newer.
 */
let passSeq = 0;
const derivedBy = new Map<string, number>();
/**
 * The passes that are running, by number. A pass that leaves a task to a later pass (derivedBy)
 * waits for that pass before it returns, so whoever awaited it reads the task derived (2026-11-20:
 * a pass of every task returned while the fast pass that had claimed one row was still writing it,
 * and its caller read the row with no status at all).
 */
const passes = new Map<number, Promise<void>>();
let timer: ReturnType<typeof setTimeout> | null = null;
let sweep: ReturnType<typeof setInterval> | null = null;
let running: Promise<void> | null = null;
let live = false;

/** The facts every task in one pass is derived from, each store read once. */
/** A session's facts in one pass (StatusFacts.sessions). */
export type SessionStatusFacts = StatusFacts['sessions'] extends Map<string, infer V> ? V : never;

export interface StatusFacts {
  followWorkers?: boolean;
  /** How long each fact source took to read in this pass (ms; the slow-pass line names the heavy ones). */
  readMs?: Record<string, number>;
  /** Per session id: what its record says. */
  sessions: Map<string, {
    processStatus?: string; errorMessage?: string; errorReason?: string; statusSince?: string;
    errorKind?: string; restartLoss?: { state: string; cause?: string };
    endpointWait?: UserStatusInput['endpointWait'];
    usageLimit?: UserStatusInput['usageLimit'];
    /** Its process runs (or ran) on this host, and nothing reaches the host now. */
    hostDown?: string;
    /** The host it runs on, by its alias. */
    host?: string;
    /** Walnut is not linked to that host now, a dial still under way included. */
    hostUnlinked?: true;
    pendingTool?: string; taskId?: string; archived?: boolean; startedAt?: string;
    /** Its live prompt as an Action needed item (action-needed-facts.ts promptItem). */
    prompt?: ActionItem;
    /** When a person last sent it a message (SessionRecord.humanInputAt). */
    humanInputAt?: string;
    /** That time and the rows of his last messages to it (sessions/person-inputs.ts), for which question they spoke to. */
    inputs?: InputRecord;
    /** Its own work that runs on after its turn (sessions/outliving-work.ts), from the live runner. */
    outliving?: OutlivingSource[];
    /** Live, but no runner object of it is here to say what outlives its turn (seesOutlivingWorkOf). */
    outlivingUnknown?: boolean;
    /** Walnut retries its failed turn by itself at this time (session-auto-continue.ts, ISO). */
    autoRetryAt?: string;
    /** When it last did work (task-wait-wake.ts sessionWorkEndedAtMs, ms; Infinity while a turn
     *  runs), for an own-work watch's idle mark. Absent when its record says nothing. */
    workEndedAt?: number;
  }>;
  /** Task id -> subject of its newest unanswered action_required letter. */
  letters: Map<string, string>;
  /** Task id -> every open decision letter it sent, as Action needed items (read with `letters`).
   *  Optional: an older caller's facts carry none. */
  letterItems?: Map<string, ActionItem[]>;
  /** The letters an open hold keeps that ask him still and that nothing shows him now (sessions/hold-places.ts). */
  quietLetters?: ReadonlySet<string>;
  /** Task id -> the approvals its sessions asked for that wait on the user (action-needed-facts.ts). */
  approvals?: Map<string, ActionItem[]>;
  /** Task id -> subject of its newest open review letter (read with `letters`). Optional: an older
   *  caller's facts carry none. */
  reviews?: Map<string, string>;
  /** Task id -> the unanswered Board choices about it, in Board order: its title, the Board it is
   *  on and its id, and when it was last written there (board-store.ts choice_at; absent: never). */
  choices: Map<string, ChoiceFact[]>;
  /** Session id -> target task ids it waits on for a reply. */
  requestsFrom: Map<string, string[]>;
  /** Task id -> armed triggers that deliver into it; `fires` and `firedAtMs` (its newest fire) where read;
   *  `lastCheck.idle` when a watch of its own work last said nothing is in flight (ownWorkInFlight). */
  triggers: Map<string, { id: string; name: string; fires?: number; firedAtMs?: number; ownWork?: true; lastCheck?: { idle: true; atMs: number } }[]>;
  /** Task id -> enabled scheduled routines that run in its session, with their next run. */
  schedules: Map<string, { name: string; nextAt?: string }[]>;
  /** Task id -> when an armed trigger of it last ran its check (ISO, to CHECK_STAMP_MS), absent
   *  while none has. Optional: an older caller's facts carry none. */
  checks?: Map<string, string>;
  /** Task id -> title, for naming the tasks a reply is awaited from (the pass's own tasks; boardTitles has the rest). */
  titles: Map<string, string>;
  /** Every task's title (completeStatusFacts), for a task named that is not in this pass. */
  boardTitles?: Pick<ReadonlyMap<string, string>, 'get'>;
  /** Task id -> the ids of the sessions linked to it (its slot, its history, records naming it). */
  sessionsOf: Map<string, string[]>;
  /** Task id -> how many of its direct subtasks are open (filled by syncUserStatuses). */
  openWorkers?: ReadonlyMap<string, number>;
  /** Task id -> the titles of its direct subtasks at work (in progress or parked on a wait of their own). */
  workersAtWork?: ReadonlyMap<string, readonly string[]>;
  /** Task id -> when the team stop that holds it was made (Task.team_stop members, filled by syncUserStatuses). */
  teamStopped?: ReadonlyMap<string, string>;
  /** Project keys (trimmed, lower case) that have an open lead (filled by syncUserStatuses). */
  projectLeads?: ReadonlySet<string>;
  /** The org is on and has an open Main, who takes a failure with no lead and no VP above it. */
  hasMain?: boolean;
  /** Every task by id, for what a task takes from its ancestors (a snooze, snooze.ts). */
  tasksById?: ReadonlyMap<string, Task>;
  /** The list tasksById was made from, for the tree reads that keep an index per list (completeStatusFacts). */
  board?: readonly Task[];
  /** A task's teammates' open asks beside it (same-ask-tree.ts relativeAsksIndex), for a same-ask fold. */
  relativeAsks?: (task: Task) => RelativeAsk[];
  /** Task id -> when a person last wrote to its sessions (ISO), for the tasks a same-ask fold names (readFoldEvidence). */
  personInputAt?: Map<string, string>;
  /** The same tasks -> when he last wrote there in words that speak to that decision (sessions/person-inputs.ts), by its id; none known: the time above. */
  spokeThere?: (taskId: string, decision?: string) => string | undefined;
  /** Task id -> when he last wrote to it in words that speak to its report's question; undefined in it: he only spoke to other ones. Only the tasks whose inputs name rows, and those a close left that question for him. */
  spokeToReport?: Map<string, string | undefined>;
  /** When he last answered that question (UserStatusInput.personAnsweredAt), by task id. */
  answeredReportAsk?: Map<string, string>;
  /** Task id -> the tasks that waited behind it as the pass began (board-status-facts.ts sameAskFollowers). */
  sameAskFollowers?: ReadonlyMap<string, readonly string[]>;
  /** Session id -> its newest parked message (never delivered): why, and when it was parked. */
  undelivered?: Map<string, { reason: string; at: string }>;
  /** Main, a lead or a task with Threads on -> what its Threads hold for the user (org/thread-groups.ts threadCounts). */
  threads?: Map<string, ThreadCounts>;
  /** What a fold's holder's threads carry (org/thread-held-decision.ts; readFoldEvidence). */
  holderThreads?: Map<string, HolderThreads>;
  /** The letters pointers name (sessions/letter-pointer.ts; readFoldEvidence). */
  pointedLetters?: LettersOf;
  /** The tasks that may be told the title of the other team's place they point at (sessions/standing-pointer.ts readToldPlaces; readFoldEvidence). */
  toldPlaces?: ReadonlySet<string>;
  /** ask_threads: task id -> the thread holding each of its asks now, by decision id (org/ask-threads.ts askPlacesOf). */
  askPlaces?: Map<string, Map<string, string>>;
  /** ask_threads: task id -> its asks whose card is put aside until a time (org/ask-threads.ts askAsideOf). */
  askAside?: Map<string, ActionSnooze[]>;
  /** Of those a refused close holds: task id -> the ids its cards ask by a message of their own, so ThreadCounts counts them. */
  cardAsks?: Map<string, ReadonlySet<string>>;
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Run and await `work`, adding its wall time to `took[what]` (ms), its synchronous start included. */
async function timedRead<T>(took: Record<string, number>, what: string, work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try { return await work(); } finally { took[what] = (took[what] ?? 0) + (performance.now() - start); }
}

async function safely<T>(what: string, fn: () => Promise<T>, fallback: T): Promise<T> {
  try { return await fn(); } catch (err) {
    rethrowFrozenWrite(err);
    log.task.debug('user-status: a fact source was unreadable, deriving without it', { source: what, error: errText(err) });
    return fallback;
  }
}

const SLOW_SOURCES = ['letters', 'choices', 'triggers', 'schedules', 'checks', 'approvals'] as const;
type SlowSource = typeof SLOW_SOURCES[number];

/**
 * The sources that cost a lock or a parse of every Board (the inbox index, the Boards, the
 * cron store), kept between passes and dropped on their own events and on every sweep. The
 * session records and the reply requests are read on every pass: they move with each turn.
 */
const slow: Partial<Record<SlowSource, Map<string, any>>> = {};

function dropSlow(...kinds: SlowSource[]): void {
  for (const k of kinds.length ? kinds : SLOW_SOURCES) { delete slow[k]; delete slowReading[k]; slowGen[k] += 1; }
  // A snooze of a thread runs out on its own clock: every pass counts the kept rows again with the
  // time now (readNodeThreads), so the sweep re-reads the files themselves only every
  // THREADS_REREAD_MS, a safety net for a change no event named.
  if (!kinds.length) {
    boardChoices.clear();
    if (Date.now() - threadsReadAllAt >= THREADS_REREAD_MS) { threadsChanged(); threadsReadAllAt = Date.now(); }
  }
}

/** Every node's Threads file is read again at most this often. Reading all of them each minute
 *  (about 240 nodes) was the heaviest fact source of a pass: up to 3.7 s, 12.5 s in 14 slow passes
 *  (2026-11-20), and a brief_write waits for a pass of its own. */
const THREADS_REREAD_MS = 10 * 60_000;
let threadsReadAllAt = Date.now();

let threadFileReads = 0;
/** Tests: what the minute sweep drops; every node's Threads dropped (a change no event named); the files read so far. */
export function _sweepFactSourcesForTesting(): void { dropSlow(); }
export function _dropNodeThreadsForTesting(): void { threadsChanged(); }
export function _threadFileReadsForTesting(): number { return threadFileReads; }
/** Tests: every switch read as on a config change. */
export function _readSwitchesForTesting(): Promise<boolean> { return experimentSwitched(); }

/** Per org node: its Threads file as read, kept until its Threads change; each pass joins them
 *  with the task asks they point at (withTaskAsks: the tasks as they are now, and his word to them)
 *  and counts them with the time now. A change bumps the node's generation, so a read begun before
 *  it is never cached over it. */
type NodeThreadRows = Awaited<ReturnType<typeof import('./org/threads-store.js').readThreads>>['threads'];
const nodeThreads = new Map<string, NodeThreadRows>();
const threadsGen = new Map<string, number>();
const threadOwners = new Map<string, Set<string>>();
let threadsGenAll = 0;

/** A derived owner status changes its linked nodes too, including this sync's own accepted writes. */
function ownerThreadsChanged(taskId: string, lane: (id: string) => void = mark): void {
  for (const [node, owners] of threadOwners) if (owners.has(taskId)) { threadsChanged(node); lane(node); }
}

function threadsChanged(taskId?: string): void {
  // Its join is the node's shared view (org/node-view.ts), which checks what it read itself.
  if (taskId) { nodeThreads.delete(taskId); threadsGen.set(taskId, (threadsGen.get(taskId) ?? 0) + 1); }
  else { nodeThreads.clear(); threadsGenAll++; }
}

/**
 * Per org node: its Threads joined with the task asks they point at, his word to those tasks and the
 * results below: the node's shared view (org/node-view.ts), kept while every input it read holds,
 * the same view the Threads route reads. (Before 2026-12-14 a copy of its own here, checked by a
 * signature that walked the whole board for every node of every pass, and kept a minute.)
 */
type NodeView = import('./org/node-view.js').NodeThreadsView;
async function joinedAsks(nodeId: string, all: readonly Task[]): Promise<NodeView> {
  const { nodeThreadsView } = await import('./org/node-view.js');
  return nodeThreadsView(nodeId, { tasks: all, reader: 'status-pass' });
}

/** A node's Threads as kept (nodeThreads), read when none is kept; null when unreadable. */
async function nodeThreadRows(t: Task): Promise<NodeThreadRows | null> {
  const kept = nodeThreads.get(t.id);
  if (kept) return kept;
  const gen = `${threadsGenAll}:${threadsGen.get(t.id) ?? 0}`;
  const read = await safely('threads', async () => {
    const { readThreads } = await import('./org/threads-store.js');
    threadFileReads += 1;
    const threads = (await readThreads(t.id)).threads;
    const owners = new Set(threads.flatMap((row) => [...(row.tasks ?? []), ...(row.askOwner ? [row.askOwner.task] : [])]));
    // A thread holding the task's own ask reads by that task's status: its own change recounts it.
    if (threads.some((row) => row.reportAsk)) owners.add(t.id);
    threadOwners.set(t.id, owners);
    // An ask an older build left beside the threads goes on its thread once (org/thread-report-ask.ts).
    void import('./org/thread-report-ask.js').then((m) => m.keepAskOnThread(t, threads)).catch(() => {});
    return threads;
  }, null);
  // An unreadable file is not cached (the next pass tries again), nor a read a change overtook.
  if (read && gen === `${threadsGenAll}:${threadsGen.get(t.id) ?? 0}`) nodeThreads.set(t.id, read);
  return read;
}

async function readNodeThreads(tasks: readonly Task[], everything?: readonly Task[], places?: Map<string, Map<string, string>>, aside?: Map<string, ActionSnooze[]>, cardAsks?: Map<string, ReadonlySet<string>>): Promise<Map<string, ThreadCounts>> {
  const out = new Map<string, ThreadCounts>();
  const nodes = tasks.filter((t) => keepsThreads(t) && t.phase !== 'COMPLETE');
  // ask_threads (org/ask-threads.ts): a task that keeps no Threads but asks him now has its file read
  // only to keep its ask on its thread (nodeThreadRows) and name that thread on its item; its
  // threads never count here (no Needs you of `source: 'thread'` for it).
  const asks = askThreadsNow();
  const place = (t: Task, rows: Parameters<typeof askPlacesOf>[1]): ReturnType<typeof askPlacesOf> => {
    const held = askPlacesOf(t, rows), slept = askAsideOf(t, rows);
    if (held.size) places?.set(t.id, held);
    if (slept.length) aside?.set(t.id, slept);
    return held;
  };
  for (const t of asks ? tasks.filter((x) => x.phase !== 'COMPLETE' && x.status !== 'done' && holdsAskThreadsOnly(x) && asksNow(x)) : []) {
    const rows = await nodeThreadRows(t);
    if (rows) place(t, rows);
  }
  if (!nodes.length) return out;
  const { threadCounts } = await import('./org/thread-groups.js');
  const { carriedRows, poppedIndex } = await import('./org/thread-popup.js');
  // threads_pop_up: one read of every owner for the whole pass, never one per node (org/thread-popup.ts).
  let below: ReturnType<typeof poppedIndex> | undefined;
  // A targeted status pass may contain only the lead. Its linked owners still belong in the read:
  // the pass's own list of every task when it has one (a copy of the board each pass otherwise,
  // about one a second, 2026-11-24 taskCopiesBy).
  let all: readonly Task[] | undefined = everything;
  const now = Date.now();
  for (const t of nodes) {
    const rows = await nodeThreadRows(t);
    if (!rows) continue;
    if (asks && !t.org_role) {
      const held = place(t, rows);
      if (held.size && openOwed(t.result_report)) cardAsks?.set(t.id, new Set([...held].filter(([id, on]) => rows.some((x) => x.id === on && stillAsks(x, id))).map(([id]) => id)));
    }
    const counts = await safely('threads', async () => {
      // The tasks as they are now: one read a pass, shared by every node.
      all ??= await (await import('./task-manager.js')).taskStoreSnapshot();
      const popUp = popUpNow();
      const view = await joinedAsks(t.id, all);
      if (!popUp) return threadCounts(view.threads, now);
      // What waits on him below counts here too, never as this task's Needs you (thread-groups.ts
      // threadCounts), and a result below on the subject of one of its own threads (carriedRows).
      const popped = (await (below ??= poppedIndex({ all, reader: 'above-status' }))).byViewer.get(t.id) ?? [];
      const listed = view.carried.length ? [...popped, ...await carriedRows(view.carried, popped)] : popped;
      const owners = threadOwners.get(t.id) ?? new Set<string>();
      for (const p of listed) owners.add(p.owner.task_id);
      threadOwners.set(t.id, owners);
      return threadCounts([...view.threads, ...listed], now);
    }, null);
    if (counts && counts.shown > 0) out.set(t.id, counts);
  }
  return out;
}

/** It asks him now, by its status or its report (a status a step behind its report too), or a card took its ask
 *  (org/ask-taken.ts: its file is read so the ask is asked again once that card stops asking without his answer). */
function asksNow(t: Task): boolean {
  return (t.user_status?.state === 'needs' && t.user_status.source === 'session') || !!t.user_status?.snoozed?.ask || (t.status_report?.state === 'needs' && !!t.status_report.ask?.trim())
    || !!(t.status_report as { ask_taken?: unknown } | undefined)?.ask_taken;
}

export interface ChoiceFact { title: string; board: string; id: string; at?: string }

/** Per Board owner: its unanswered choices, so one Board's write re-reads that Board alone. */
const boardChoices = new Map<string, { ref?: string; title: string; id: string; at?: string }[]>();

/** One read of a slow source at a time, and a read that a drop overtook is not kept. */
const slowReading: Partial<Record<SlowSource, Promise<Map<string, any>>>> = {};
const slowGen = Object.fromEntries(SLOW_SOURCES.map((k) => [k, 0])) as Record<SlowSource, number>;

async function cachedSlow<K extends SlowSource>(kind: K, allIds: readonly string[]): Promise<NonNullable<StatusFacts[K]>> {
  const hit = slow[kind];
  if (hit) return hit as NonNullable<StatusFacts[K]>;
  // The ordinary and the fast lane can both miss: they share the one read.
  const reading = slowReading[kind];
  if (reading) return reading as Promise<NonNullable<StatusFacts[K]>>;
  const gen = slowGen[kind];
  const read = (async () => {
    const built = kind === 'letters' ? await readLetters()
      : kind === 'approvals' ? await readApprovalItems()
      : kind === 'choices' ? await readChoices(allIds)
      : await readRoutines(kind as 'triggers' | 'schedules' | 'checks');
    if (slowGen[kind] === gen) slow[kind] = built;
    return built as Map<string, any>;
  })().finally(() => { if (slowReading[kind] === read) delete slowReading[kind]; });
  slowReading[kind] = read;
  return read as Promise<NonNullable<StatusFacts[K]>>;
}

/** The open review letters, read in the same pass as the decision letters (readLetters). */
let reviewLetters: Map<string, string> = new Map();
/** Every open decision letter per task as Action needed items, read in the same pass (readLetters). */
let letterItemsNow: Map<string, ActionItem[]> = new Map();

/** The approvals waiting on the user, per asking task (Action needed). Leader only: a replica keeps none. */
async function readApprovalItems(): Promise<Map<string, ActionItem[]>> {
  return safely('approvals', async () => {
    // With the mirrors of the asks the cloud companion keeps (approvals/approval-lists.ts): they wait on the user too.
    const { listApprovalsWithMirrors } = await import('./approvals/approval-lists.js');
    return approvalItemsByTask(await listApprovalsWithMirrors({ status: 'pending' }));
  }, new Map<string, ActionItem[]>());
}

async function readLetters(): Promise<StatusFacts['letters']> {
  const out: StatusFacts['letters'] = new Map();
  const reviews = new Map<string, string>();
  const items = new Map<string, ActionItem[]>();
  await safely('inbox', async () => {
    const { openLettersShared } = await import('./human-inbox/store.js');
    const list = await openLettersShared();
    const now = Date.now();
    const open = [...list].sort((a, b) => a.createdAt - b.createdAt).filter((l) => {
      // A decision is answered by a pick or by words written back (open-decision.ts); a review by its pick.
      const done = l.type === 'review' ? !!l.answered : decisionAnswered(l);
      // A letter the user read a while ago is no news, as for a decision.
      return !done && !l.archived && !!l.sender?.taskId && !(l.read && !(typeof l.readAt === 'number' && now < l.readAt + DECISION_SEEN_GRACE_MS));
    });
    // letters_as_threads: a decision its thread holds is counted and answered there, once (letter-threads.ts).
    const held = await heldLetterIds(open.filter((l) => l.type === 'action_required'));
    // Oldest first, so the newest letter of a task is the one kept.
    for (const l of open) {
      const tid = l.sender.taskId!;
      if (l.type === 'review') reviews.set(tid, l.subject);
      if (l.type !== 'action_required' || held.has(l.id)) continue;
      out.set(tid, l.subject);
      items.set(tid, [...(items.get(tid) ?? []), letterItem(l)]);
    }
  }, undefined);
  // Swapped in whole once read (an unreadable inbox leaves none): a pass beside this read never
  // sees a half-filled list.
  reviewLetters = reviews;
  letterItemsNow = items;
  return out;
}

/** Every open choice of the Boards by the task it is of, one its card holds too: what a task still waits on him for, wherever he is asked it. */
export async function openChoices(allIds: readonly string[]): Promise<StatusFacts['choices']> {
  const out: StatusFacts['choices'] = new Map();
  await safely('boards', async () => {
    const { listBoardTaskIds, getBoardView } = await import('./boards/board-store.js');
    const { choiceSpecs } = await import('./boards/board-html.js');
    const { resolveChoiceRef } = await import('./boards/open-choice.js');
    for (const owner of await listBoardTaskIds()) {
      let open = boardChoices.get(owner);
      if (!open) {
        open = [];
        const board = await getBoardView(owner).catch(() => null);
        for (const [id, spec] of Object.entries(board?.html ? choiceSpecs(board.html) : {})) {
          if (board?.choices?.[id]) continue; // answered
          const at = board?.choice_at?.[id]?.at;
          open.push({ ref: spec.task?.trim() || undefined, title: spec.title?.trim() || 'Answer the choice on its Board.', id, ...(at ? { at } : {}) });
        }
        boardChoices.set(owner, open);
      }
      for (const c of open) {
        // A choice names its task by id or an unambiguous id prefix (4+ characters, as
        // board-v1 resolves refs); one that names none is the owner's. The Org page's Answer
        // finds it by the same rule (boards/open-choice.ts).
        const tid = c.ref ? resolveChoiceRef(c.ref, allIds) : owner;
        if (!tid) continue;
        const list = out.get(tid) ?? [];
        list.push({ title: c.title, board: owner, id: c.id, ...(c.at ? { at: c.at } : {}) });
        out.set(tid, list);
      }
    }
  }, undefined);
  return out;
}

async function readChoices(allIds: readonly string[]): Promise<StatusFacts['choices']> {
  const out = await openChoices(allIds);
  await safely('boards', async () => {
    // brief_off: a choice its leader's thread holds is counted and answered there, once (boards/choice-threads.ts).
    if (briefOffNow() && out.size) {
      const { heldChoiceKeys } = await import('./boards/choice-threads.js');
      const held = await heldChoiceKeys([...out.values()].flat());
      if (held.size) for (const [tid, list] of out) {
        const left = list.filter((c) => !held.has(`${c.board}/${c.id}`));
        if (left.length) out.set(tid, left); else out.delete(tid);
      }
    }
  }, undefined);
  return out;
}

/** A check's time is kept to this step, so a trigger checking every minute rewrites no status
 *  every minute: "checked 10 minutes ago" is all a reader needs. */
const CHECK_STAMP_MS = 10 * 60_000;

/** When a trigger last fired (ms): its newest fire in the audit trail, else its last check's. */
function lastFireAtMs(job: import('./cron/types.js').CronJob): number | undefined {
  // The history's newest row can be lost (it is written later than the state: cron/store.ts), so
  // the fire's time is state too: the later of the two. A row dated ahead of now is no such time.
  const nowMs = Date.now();
  const times = [job.state?.fireLog?.find((e) => e.outcome === 'fired' && !aheadOfNow(e.atMs, nowMs))?.atMs, job.state?.lastFiredAtMs]
    .filter((t): t is number => typeof t === 'number');
  if (times.length > 0) return Math.max(...times);
  const check = job.state?.lastCheck;
  return check?.outcome === 'fired' && typeof check.atMs === 'number' ? check.atMs : undefined;
}

/** Slack between a fire's time (the daemon's clock) and the phase move its delivery makes (this server's). */
const FIRE_CLOCK_SLACK_MS = 5_000;

/**
 * A trigger that already did its one job: it fired once, a turn of the task took that fire and
 * ended (the phase moved after it), and no report of the task's has spoken since. A wait the
 * task's status still claims on it is a claim from before the fire, and nothing new is coming
 * from it, so it no longer keeps the task from reading stopped or stuck (2026-11-13, the org
 * reflection: a worker whose watch fired acknowledged and stopped; its status kept saying its
 * tests ran and its lead heard nothing all night). A trigger that fired twice or more is a
 * standing watch (task-wait-resume.ts triggersStanding) and always counts; so does any trigger
 * once a report after its fire names the wait again.
 */
export function triggerSpent(
  t: { fires?: number; firedAtMs?: number },
  task: Pick<Task, 'phase_changed_at' | 'status_report'>,
): boolean {
  if (t.fires !== 1 || typeof t.firedAtMs !== 'number') return false;
  const moved = Date.parse(task.phase_changed_at ?? '');
  if (!Number.isFinite(moved) || moved < t.firedAtMs + FIRE_CLOCK_SLACK_MS) return false;
  const reported = Date.parse(task.status_report?.at ?? '');
  return !(Number.isFinite(reported) && reported >= t.firedAtMs);
}

/**
 * The task an enabled trigger delivers into: a routine with a check whose executor wakes the task its
 * config names (routine-wake-target.ts), on whatever host it checks, whatever it watches, however new.
 * The one admission of a trigger, both into the status facts (readRoutines) and into the note's read
 * of the triggers now (triggerFactsNow); the status's own filters come after it (triggerInputOf). Pure.
 */
export function triggerTaskOf(job: Pick<import('./cron/types.js').CronJob, 'enabled' | 'check' | 'executor'>): string | null {
  const target = (job.executor?.config as { target?: unknown } | undefined)?.target;
  return job.enabled && !!job.check && wakesTask(job) && typeof target === 'string' ? target : null;
}

/** An admitted trigger as the status facts hold it (TriggerFact), from the same reader for both. Pure. */
function triggerFactOf(job: import('./cron/types.js').CronJob): TriggerFact {
  const firedAtMs = lastFireAtMs(job);
  return {
    id: job.id, name: wakeWordsOf(job), fires: job.state?.fireCount ?? 0,
    ...(firedAtMs !== undefined ? { firedAtMs } : {}),
    ...(job.ownWork ? { ownWork: true as const } : {}), ...(job.ownWork && job.state?.lastCheck?.idle === true ? { lastCheck: { idle: true as const, atMs: job.state.lastCheck.atMs } } : {}),
  };
}

/**
 * The task's triggers read now from the cron store, never the pass's kept facts (which a trigger
 * armed since may postdate), in the facts' own shape: what the note judges by right before it
 * goes (nothingWakesNow). 2026-12-06: a session armed its deploy watch seconds before its turn ended
 * and was told three times that nothing would wake it. Null when the store cannot be read: unknown
 * is not none.
 */
export async function triggerFactsNow(taskId: string): Promise<TriggerFact[] | null> {
  try {
    const { listRoutines } = await import('./routines/routines-core.js');
    const { jobs } = await listRoutines(true, { kept: true });
    return (jobs as import('./cron/types.js').CronJob[]).filter((job) => triggerTaskOf(job) === taskId).map(triggerFactOf);
  } catch (err) {
    rethrowFrozenWrite(err);
    log.task.debug('user-status: the triggers could not be read now', { taskId, error: errText(err) });
    return null;
  }
}

/**
 * A task's trigger fields of its status input, from its armed trigger facts: the outside watches
 * that still stand, and the watches of its own work while that work is in flight. The one rule for
 * the status (statusInputOf) and for the note's read now (nothingWakesNow). Pure.
 */
export function triggerInputOf(
  task: Pick<Task, 'recheck_watch' | 'phase_changed_at' | 'status_report'>, list: readonly TriggerFact[],
  s: { anyRunning: boolean; workEndedMs: number | undefined },
): Pick<UserStatusInput, 'triggers' | 'ownWorkTriggers'> {
  const liveTriggers = standingTriggers(task, list, s.anyRunning);
  return {
    // A trigger on the user's own ask or letter (trigger_create `watches`) is no outside watch:
    // the task still needs the user (sessions/outside-wait.ts, 2026-10-30).
    // Nor a trigger that already did its one job (triggerSpent) while no turn runs: the wait it
    // carried is over, and the task reads stopped or stuck, so its lead hears (org/lead-waits.ts).
    triggers: outsideTriggers(liveTriggers).map((t) => t.name),
    // A watch of its own work (watches:"own") is that work going on: Working, never "A watch" to wait on.
    // Only while the work is in flight: one whose latest check said nothing is (`"idle": true`) is
    // in neither list, no work of its own and no wait outside (ownWorkInFlight).
    // The idle mark counts only from a check after its sessions last worked (ownWorkInFlight).
    ownWorkTriggers: liveTriggers.filter((t) => ownWorkInFlight(t, s.workEndedMs)).map((t) => t.name),
  };
}

/**
 * The rule the pass found (claimsWorkNothingWakes) still holds on the task's triggers read now,
 * through the same filters as its status (triggerInputOf): a trigger armed in the turn that just
 * ended, on any host, counts (it has not fired, and no check after the work ended said idle); a watch
 * of its own work that said idle after it, a spent trigger or a watch of its own ask does not, as the
 * status reads them. False when the store cannot be read, and while a snooze it set on a thread has yet to
 * end: that wakes it (org/thread-snooze-wake.ts). sessions/nothing-wakes.ts asks this right before the note goes.
 */
export async function nothingWakesNow(
  task: Pick<Task, 'id' | 'recheck_watch' | 'phase_changed_at' | 'status_report'>, input: UserStatusInput,
  workEndedMs: number | undefined, nowMs: number, sessions: readonly string[],
): Promise<NothingWakesRead> {
  const list = await triggerFactsNow(task.id);
  if (!list) return { holds: false, unwaking: [] };
  const s = { anyRunning: input.processStatus === 'running', workEndedMs };
  // Read after the wait, as the triggers are: a turn end heard since the pass read its facts has its
  // own report on the way, so the stored one is not that turn's (claimsWorkNothingWakes). The note
  // asks it once more right before it goes (sessions/nothing-wakes.ts).
  const pendingNow = (): boolean => sessions.some((sid) => isReportPending(sid));
  const now = { ...input, ...triggerInputOf(task, list, s), threadSnoozeUntil: snoozeWakesTask(task.id), reportPending: input.reportPending === true || pendingNow() };
  if (!claimsWorkNothingWakes(now, workReportOf(now.report), nowMs)) return { holds: false, unwaking: [] };
  // The armed triggers it saw and did not count, each with why: the session must not read one as gone.
  // Which ones is wakingTriggers' word, so a new filter there is named here too; unwakingWhy only says why.
  const waking = new Set(wakingTriggers(task, list, s).map((t) => t.id));
  const unwaking = list.filter((t) => !waking.has(t.id))
    .map((t) => ({ id: t.id, name: t.name, ...(unwakingWhy(task, t, s) ?? { why: 'it is not counted as a wake', advice: false }) }));
  return { holds: true, unwaking, pendingNow };
}

/**
 * The sessions whose report on the way holds the note (nothingWakesNow): the task's own, as its
 * status reads them (turnSessionsOf), and the one the stored report came from, which may be an
 * older session than the task's current one. Pure.
 */
export function noteSessionsOf(task: Pick<Task, 'session_id'>, ownSids: readonly string[], reportSid: string): string[] {
  return [...new Set([reportSid, ...turnSessionsOf(task, ownSids)])];
}

/** The sessions whose turn the task's status speaks of: its slot when it has one, else every live one linked to it. Pure. */
function turnSessionsOf(task: Pick<Task, 'session_id'>, ownSids: readonly string[]): readonly string[] {
  return task.session_id ? [task.session_id] : ownSids;
}

/** What the note's read now found (nothingWakesNow): whether the rule holds, and the armed triggers it did not count. */
export interface NothingWakesRead {
  holds: boolean;
  /** Whether a report is on its way now, asked again right before the send (absent: none to ask). */
  pendingNow?: () => boolean;
  /** `advice`: the note says to fix that trigger's check rather than arm a copy (an own-work watch that says idle). */
  unwaking: Array<{ id: string; name: string; why: string; advice: boolean }>;
}

/**
 * A routine's definition, or whether it is armed, changed (an add, an edit, a pause, a resume, a
 * delete, a stop after its errors, a one-shot's run; never a plain run or check, about one a second
 * on a busy server): the kept routine facts go and every task is derived again. Called by the cron
 * engine's one event hook (web/server.ts onEvent): its events reach the WebSocket clients, never the
 * bus, so a bus subscription never heard them, and a trigger made in a turn counted only after the
 * minute's sweep.
 */
export function routinesChanged(evt: Pick<import('./cron/types.js').CronEvent, 'action' | 'edit'>): void {
  if (!movesRoutineFacts(evt)) return;
  dropSlow('triggers', 'schedules', 'checks');
  if (live) markAll();
}

/** Whether a cron event changed a routine's definition or whether it is armed (routinesChanged). Pure. */
export function movesRoutineFacts(evt: Pick<import('./cron/types.js').CronEvent, 'action' | 'edit'>): boolean {
  return evt.action === 'added' || evt.action === 'removed' || evt.edit === true;
}

/** The routines that run in a task's session: armed triggers (a check), or plain scheduled runs;
 *  `checks`: when an armed trigger of the task last ran its check. */
async function readRoutines(kind: 'triggers' | 'schedules' | 'checks'): Promise<Map<string, any>> {
  const schedules = kind === 'schedules';
  const out = new Map<string, any>();
  await safely('triggers', async () => {
    const { listRoutines } = await import('./routines/routines-core.js');
    const { triggerRunState } = await import('./cron/trigger-run-state.js');
    // Never behind the store's lock: every recorded trigger check holds it (ops.listKept).
    const { jobs } = await listRoutines(true, { kept: true });
    const listed = jobs as import('./cron/types.js').CronJob[];
    // The list comes with the next to run first, so two triggers of a task changed places each time one
    // ran its check, and a status whose lines only moved was written and sent again. Oldest first instead;
    // schedules keep the soonest first (that time is in their line).
    if (!schedules) listed.sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0) || (a.id < b.id ? -1 : 1));
    for (const job of listed) {
      const target = (job.executor?.config as { target?: unknown } | undefined)?.target;
      // Every executor kind that wakes the task its config names (routine-wake-target.ts).
      if (!wakesTask(job) || typeof target !== 'string' || !job.enabled) continue;
      if (kind === 'checks') {
        const ran = job.state?.lastCheck?.atMs;
        if (!job.check || triggerRunState(job) !== 'armed' || typeof ran !== 'number') continue;
        const at = new Date(Math.floor(ran / CHECK_STAMP_MS) * CHECK_STAMP_MS).toISOString();
        if (!out.has(target) || out.get(target) < at) out.set(target, at);
        // Per trigger too (`trigger:<id>`), a check that ran without an error: a trigger the session
        // armed to watch its ask (Task.recheck_watch) checks that ask each time it runs.
        if (job.id && job.state?.lastCheck?.outcome !== 'error') out.set(`trigger:${job.id}`, at);
        continue;
      }
      const list = out.get(target) ?? [];
      if (schedules && !job.check) {
        const next = job.state?.nextRunAtMs;
        list.push({ name: job.name, ...(typeof next === 'number' ? { nextAt: new Date(next).toISOString() } : {}) });
      } else if (!schedules && triggerTaskOf(job) === target) {
        list.push(triggerFactOf(job));
      } else continue;
      out.set(target, list);
    }
  }, undefined);
  return out;
}

/** An inbox decision still asks the user: the inbox's own rule (web/src/api/human-inbox.ts
 *  isOpenDecision), so a letter read and left for five minutes stops saying "Needs you" there and here. */
const DECISION_SEEN_GRACE_MS = 5 * 60 * 1000;

/**
 * The status facts of a session's turn (sessions/turn-run.ts): what Walnut continues it for, or what it
 * stopped continuing it for, each in the field its words come from (user-status.ts machineStop). A
 * restart loss speaks only for the CURRENT death: one recovery still holds (queued, sent), or one it
 * gave up on with no status change since. Total over the reasons: a new one needs its words here.
 */
export function turnWaitFacts(run: import('./sessions/turn-run.js').TurnRun, rec: Pick<import('./types.js').SessionRecord, 'process_status'>): Pick<SessionStatusFacts, 'endpointWait' | 'usageLimit' | 'restartLoss' | 'autoRetryAt'> {
  const out: ReturnType<typeof turnWaitFacts> = {};
  // A running turn speaks for itself; a restart loss is judged against liveness by machineStop.
  const idle = rec.process_status !== 'running';
  for (const w of [...run.waits, ...run.stops]) {
    switch (w.reason) {
      case 'usage_limit': if (idle) out.usageLimit ??= w.usageLimit; break;
      case 'endpoint_wait': if (idle) out.endpointWait ??= w.endpointWait; break;
      case 'restart_recovery': if (w.loss) out.restartLoss ??= w.loss; break;
      case 'auto_continue': if (idle) out.autoRetryAt ??= w.retryAt; break;
      // The phase holds while these work on the session: the task reads its phase.
      case 'safeguard_switch': case 'context_recovery': break;
      default: { const never: never = w; void never; }
    }
  }
  return out;
}

/** Task id -> the armed triggers that deliver into it (the status pass's cached read; org/thread-recheck.ts). */
export function armedTriggersByTask(): Promise<StatusFacts['triggers']> {
  return cachedSlow('triggers', []);
}

/** One armed trigger of a task, as the status facts hold it. */
export type TriggerFact = NonNullable<ReturnType<StatusFacts['triggers']['get']>>[number];

/**
 * A task's armed triggers that still stand: not a watch of its own ask (Task.recheck_watch, a wait
 * on the user), and not one that already did its one job while no turn runs (triggerSpent). Pure.
 */
export function standingTriggers(
  task: Pick<Task, 'recheck_watch' | 'phase_changed_at' | 'status_report'>, list: readonly TriggerFact[], anyRunning: boolean,
): TriggerFact[] {
  return list
    .filter((t) => !(task.recheck_watch ?? []).some((w) => w.trigger === t.id))
    .filter((t) => anyRunning || !triggerSpent(t, task));
}

/** The standing triggers that watch something outside the task: every one but a watch of its own work. Pure. */
export function outsideTriggers(live: readonly TriggerFact[]): TriggerFact[] {
  return live.filter((t) => !triggerWatchesOwnWork(t));
}

/**
 * The triggers that will really wake the task: its standing outside watches, and a watch of its own
 * work only while that work is in flight (ownWorkInFlight: the Mac queue's watch stays armed until
 * the task completes). `workEndedMs`: when its sessions last worked (allEndedAtMs). Pure.
 */
export function wakingTriggers(
  task: Pick<Task, 'recheck_watch' | 'phase_changed_at' | 'status_report'>, list: readonly TriggerFact[],
  s: { anyRunning: boolean; workEndedMs: number | undefined },
): TriggerFact[] {
  const live = standingTriggers(task, list, s.anyRunning);
  return [...outsideTriggers(live), ...live.filter((t) => ownWorkInFlight(t, s.workEndedMs))];
}

/** The ids of `tasks` that an armed trigger will really wake (wakingTriggers), read with their sessions as they are now. */
export async function tasksTriggersWake(tasks: readonly Pick<Task, 'id' | 'recheck_watch' | 'phase_changed_at' | 'status_report'>[]): Promise<Set<string>> {
  const armed = await armedTriggersByTask();
  const held = tasks.filter((t) => armed.get(t.id)?.length);
  if (!held.length) return new Set();
  const { listSessionsForTasks } = await import('./session-tracker.js');
  const rows = (await listSessionsForTasks(new Set(held.map((t) => t.id)))).filter((r) => !r.archived && r.provider !== 'embedded');
  return new Set(held.filter((t) => {
    const mine = rows.filter((r) => r.taskId === t.id);
    return wakingTriggers(t, armed.get(t.id)!, {
      anyRunning: mine.some((r) => r.process_status === 'running' && !isQuietTurn(r.claudeSessionId)),
      workEndedMs: allEndedAtMs(mine.map(sessionWorkEndedAtMs)),
    }).length > 0;
  }).map((t) => t.id));
}

/**
 * Why an armed trigger of the task is not one that wakes it, by the filters above in their order
 * (standingTriggers, then ownWorkInFlight); null when it wakes it (wakingTriggers holds it). The
 * nothing-wakes note names each such trigger with its reason (2026-12-07, the org reflection: a
 * session told nothing would wake it read its armed watch as gone, since its last check said
 * `"idle": true`, and armed a second one with the same script). Pure.
 */
export function unwakingWhy(
  task: Pick<Task, 'recheck_watch' | 'phase_changed_at' | 'status_report'>, t: TriggerFact,
  s: { anyRunning: boolean; workEndedMs: number | undefined },
): { why: string; advice: boolean } | null {
  if ((task.recheck_watch ?? []).some((w) => w.trigger === t.id)) return { why: 'it waits on the user\'s answer', advice: false };
  if (!s.anyRunning && triggerSpent(t, task)) return { why: 'it fired once and your turn already took that fire', advice: false };
  if (triggerWatchesOwnWork(t) && !ownWorkInFlight(t, s.workEndedMs)) {
    // The one a session may take for gone: its check says no work is in flight. Fix that check, do not copy it.
    return { why: 'it watches your own work, and its last check after your work ended said nothing is in flight ("idle": true)', advice: true };
  }
  return null;
}

/** Read every fact source (the slow ones from the cache). Never throws: a store that cannot be
 *  read contributes nothing. `allIds` resolves a Board choice's task prefix; `everything`, the
 *  pass's list of every task, read as it is. */
export async function readStatusFacts(tasks: readonly Task[], allIds: readonly string[] = tasks.map((t) => t.id), followWorkersChoice?: boolean, everything?: readonly Task[]): Promise<StatusFacts> {
  const took: Record<string, number> = {};
  const taskIds = new Set(tasks.map((t) => t.id));
  const sessionIds = new Set<string>();
  for (const t of tasks) {
    if (t.session_id) sessionIds.add(t.session_id);
    for (const sid of t.session_ids ?? []) sessionIds.add(sid);
  }

  const sessions: StatusFacts['sessions'] = new Map();
  await timedRead(took, 'sessions', () => safely('sessions', async () => {
    const { listSessionsForTasks } = await import('./session-tracker.js');
    const runner = await import('../providers/claude-code-session.js').then((m) => m.sessionRunner).catch(() => null);
    const turns = await import('./sessions/turn-run.js');
    await turns.loadTurnRetriers();
    const links = await import('../providers/daemon-connection.js').catch(() => null);
    // A link state that cannot be read is not "down".
    const linkDown = (host: string): boolean => { try { return links?.hostLinkDown(host) === true } catch { return false } };
    const unlinked = (host: string): boolean => { try { return links?.isDaemonConnected(host) === false } catch { return false } };
    // A host's name in a sentence (its label), read once per pass.
    const names = new Map<string, Promise<string>>();
    const downHostName = (host: string): Promise<string> => {
      if (!names.has(host)) names.set(host, import('./hosts/host-display-name.js').then((m) => m.hostDisplayNameFor(host)).catch(() => host));
      return names.get(host)!;
    };
    for (const rec of await listSessionsForTasks(taskIds, sessionIds)) {
      if (rec.provider === 'embedded') continue;
      // Only a live process carries work on: a stopped one's runner state is its last word.
      const live = rec.process_status === 'running' || rec.process_status === 'idle';
      const outliving = live && runner ? runner.outlivingWorkOf(rec.claudeSessionId) : [];
      // A live session whose outliving work this server cannot see (no runner object of it: an ACP
      // session after a restart until its first use; an attach the daemon has not answered; an older
      // daemon that names no detached work): unknown, never none.
      const outlivingUnknown = live && !!runner && !runner.seesOutlivingWorkOf(rec.claudeSessionId);
      const hostDown = rec.host && !rec.archived && linkDown(rec.host) ? await downHostName(rec.host) : undefined;
      // What Walnut continues its turn for, or stopped continuing it for (sessions/turn-run.ts).
      const turn = turnWaitFacts(turns.turnRunNow(rec, { failed: true }), rec);
      sessions.set(rec.claudeSessionId, {
        ...(outliving.length ? { outliving } : {}),
        ...(outlivingUnknown ? { outlivingUnknown: true } : {}),
        ...(hostDown ? { hostDown } : {}),
        ...(rec.host ? { host: rec.host } : {}),
        ...(rec.host && unlinked(rec.host) ? { hostUnlinked: true as const } : {}),
        // A quiet turn (Walnut's idle compaction, sessions/quiet-turn.ts) is no running work.
        processStatus: rec.process_status === 'running' && isQuietTurn(rec.claudeSessionId) ? 'idle' : rec.process_status,
        errorMessage: rec.errorMessage,
        errorReason: rec.status_reason, statusSince: rec.statusUpdatedAt || rec.last_status_change || rec.lastActiveAt,
        errorKind: rec.errorKind,
        ...turn,
        pendingTool: rec.pendingPermission ? (rec.pendingPermission.toolName ?? 'permission') : undefined,
        ...(rec.pendingPermission?.requestId ? { prompt: promptItem(rec.claudeSessionId, rec.pendingPermission) } : {}),
        taskId: rec.taskId, archived: rec.archived, startedAt: rec.startedAt,
        ...(rec.humanInputAt ? { humanInputAt: rec.humanInputAt, inputs: rec } : {}),
        ...(sessionWorkEndedAtMs(rec) !== undefined ? { workEndedAt: sessionWorkEndedAtMs(rec) } : {}),
      });
    }
  }, undefined));

  const undelivered: NonNullable<StatusFacts['undelivered']> = new Map();
  await timedRead(took, 'undelivered', () => safely('undelivered', async () => {
    const { getQueue } = await import('./session-message-queue.js');
    const { parkMeansNeverRan } = await import('./sessions/undelivered-requests.js');
    const { waitsForFolderNow, noteToldUndelivered } = await import('./sessions/folder-wait.js');
    const { FOLDER_COMING_REASON } = await import('./sessions/folder-gone-words.js');
    for (const sid of new Set([...sessionIds, ...sessions.keys()])) {
      for (const m of await getQueue(sid)) {
        // Only a park that proves the message never ran: a Stop's park is the user's choice. One that
        // waits on its gone folder goes by itself once the folder is back (folder-wait.ts): no failure.
        if (m.status !== 'parked' || !m.parkedAt || !parkMeansNeverRan(m.parkedReason)) continue;
        // The remake's end or the clock ends that wait, never this read.
        if (m.parkedReason === FOLDER_COMING_REASON || await waitsForFolderNow(m)) continue;
        // Shown to the user as not delivered: it never goes by itself after (he may type it again).
        await noteToldUndelivered(m);
        const prev = undelivered.get(sid);
        if (!prev || prev.at < m.parkedAt) undelivered.set(sid, { reason: m.parkedReason || 'it could not be delivered', at: m.parkedAt });
      }
    }
  }, undefined));

  const letters = await timedRead(took, 'letters', () => cachedSlow('letters', allIds));
  const reviews = reviewLetters;
  const letterItems = letterItemsNow;
  const quiet = await timedRead(took, 'quiet-letters', () => safely('quiet-letters', () => quietLetters(tasks, letterItems), new Set<string>()));
  const approvals = await timedRead(took, 'approvals', () => cachedSlow('approvals', allIds));
  const choices = await timedRead(took, 'choices', () => cachedSlow('choices', allIds));

  const requestsFrom: StatusFacts['requestsFrom'] = new Map();
  await timedRead(took, 'requests', () => safely('requests', async () => {
    const { listPendingRequests } = await import('./session-requests.js');
    for (const r of await listPendingRequests()) {
      if (!r.toTaskId) continue;
      const list = requestsFrom.get(r.fromSessionId) ?? [];
      list.push(r.toTaskId);
      requestsFrom.set(r.fromSessionId, list);
    }
  }, undefined));

  const triggers = await timedRead(took, 'triggers', () => cachedSlow('triggers', allIds));
  const schedules = await timedRead(took, 'schedules', () => cachedSlow('schedules', allIds));
  const checks = await timedRead(took, 'checks', () => cachedSlow('checks', allIds));

  const titles = new Map(tasks.map((t) => [t.id, t.title] as const));
  const sessionsOf: StatusFacts['sessionsOf'] = new Map();
  const link = (tid: string, sid: string) => {
    const list = sessionsOf.get(tid) ?? [];
    if (!list.includes(sid)) list.push(sid);
    sessionsOf.set(tid, list);
  };
  for (const t of tasks) {
    if (t.session_id) link(t.id, t.session_id);
    for (const sid of t.session_ids ?? []) link(t.id, sid);
  }
  for (const [sid, s] of sessions) if (s.taskId && taskIds.has(s.taskId)) link(s.taskId, sid);
  const askPlaces: NonNullable<StatusFacts['askPlaces']> = new Map();
  const askAside: NonNullable<StatusFacts['askAside']> = new Map();
  const cardAsks: NonNullable<StatusFacts['cardAsks']> = new Map();
  const threads = await timedRead(took, 'threads', () => readNodeThreads(tasks, everything, askPlaces, askAside, cardAsks));
  const answeredReportAsk = new Map<string, string>();
  const spokeToReport = await timedRead(took, 'spoke-to-report', () => safely('spoke-to-report', () => readSpokeToReport(tasks, sessionsOf, sessions, answeredReportAsk), new Map<string, string | undefined>()));
  const { getConfig } = await import('./config-manager.js');
  const followWorkers = followWorkersChoice ?? experimentalEnabled((await getConfig({ view: true })).experimental, 'leader_status_follows_workers');
  return { readMs: took, followWorkers, sessions, letters, letterItems, quietLetters: quiet, approvals, reviews, choices, requestsFrom, triggers, schedules, checks, titles, sessionsOf, undelivered, threads, askPlaces, askAside, cardAsks, spokeToReport, answeredReportAsk };
}

/**
 * When he last spoke to the question each task's report asks him, for the tasks he wrote to since: his answer to another
 * question of the task, on its card, is no word on this one (sessions/person-inputs.ts). A question a close left for him is
 * answered only by words that name it: a line in the chat about anything leaves it asked as it is. `answers`: filled with when he
 * last answered the report's question.
 */
async function readSpokeToReport(tasks: readonly Task[], sessionsOf: StatusFacts['sessionsOf'], sessions: StatusFacts['sessions'], answers: Map<string, string>): Promise<Map<string, string | undefined>> {
  const out = new Map<string, string | undefined>();
  for (const t of tasks) {
    const r = t.status_report;
    if (!r || t.phase === 'COMPLETE' || t.status === 'done') continue;
    const beside = noCardAsks(t);
    if (!beside.length && !(reportAsksUser(r) || reportWaitsOnUser(r))) continue;
    const recs = (sessionsOf.get(t.id) ?? []).flatMap((sid) => { const s = sessions.get(sid); return s?.inputs && !s.archived ? [s.inputs] : []; });
    // One asked beside it on no card, as the report's own: a line in the chat speaks to it too, but where a lead's own hold keeps it.
    for (const q of beside) {
      const at = spokeAt(recs, (await nodeThreadRows(t)) ?? [], reportQuestionIds(q), leftQuestion(t, q));
      if (at && at > q.at) out.set(q.ask_id!, at);
    }
    const held = leftQuestion(t);
    if (!held && !namesRows(recs, r.at)) continue;
    // Unreadable threads: the time alone, as for an input that names nothing.
    const rows = await nodeThreadRows(t);
    if (rows || held) out.set(t.id, spokeAt(recs, rows ?? [], reportQuestionIds(r), held));
    const answered = answeredAt(recs, rows ?? [], reportQuestionIds(r));
    if (answered) answers.set(t.id, answered);
  }
  return out;
}

/**
 * The Board choice that asks the user about a task: the first unanswered one on a Board whose
 * owner is still open. A completed task's Board asks nothing more (2026-10-31: a COMPLETE leader's
 * old choice kept a Needs you card on its worker), as its letters leave the inbox at completion. One a refused close
 * left for him (`hold`) comes first, and asks him whatever its Board or his task said since.
 */
function choiceInput(task: Task, facts: StatusFacts, hold: UserStatusInput['owedHold']): Pick<UserStatusInput, 'openChoice' | 'openChoiceAt' | 'openChoiceRef' | 'openChoiceLeft'> {
  const all = facts.choices.get(task.id) ?? [];
  const left = all.find((c) => hold?.items?.some((i) => i.choice?.id === c.id && i.choice.board === c.board));
  const open = left ?? all.find((c) => {
    const owner = c.board === task.id ? task : facts.tasksById?.get(c.board);
    return !(owner && (owner.phase === 'COMPLETE' || owner.status === 'done'));
  });
  if (!open) return { openChoice: null };
  return { openChoice: open.title, openChoiceAt: open.at ?? null, openChoiceRef: { board: open.board, id: open.id }, ...(left ? { openChoiceLeft: true } : {}) };
}

/** A park lands just before the hand-back it causes; the two clocks are the same process's. */
const UNDELIVERED_SLACK_MS = 60_000;

const openLeader = (t: Task): boolean => t.phase !== 'COMPLETE' && t.status !== 'done';

/** The input deriveUserStatus takes for one task, from the facts. Exported for tests. */
/** What the task's workspace asks the person about its waiting start, unless a session of it started since. */
function heldStart(task: Task, sessionStarts: ReadonlyArray<string | undefined>): string | null {
  const ask = workspaceHoldAsk(task.workspace)
  const at = Date.parse(task.workspace?.pending_start?.at ?? '')
  if (!ask) return null
  return Number.isFinite(at) && sessionStarts.some((s) => Date.parse(s ?? '') >= at) ? null : ask
}

/** A task's sessions in the facts that are not archived, with their facts. */
function ownSessionsOf(task: Pick<Task, 'id'>, facts: StatusFacts) {
  return (facts.sessionsOf.get(task.id) ?? [])
    .map((sid) => [sid, facts.sessions.get(sid)] as const)
    .filter((e): e is readonly [string, NonNullable<ReturnType<typeof facts.sessions.get>>] => !!e[1] && !e[1].archived);
}

/** When the task's sessions last did work, for an own-work watch's idle mark (ownWorkInFlight). */
function workEndedOf(own: ReturnType<typeof ownSessionsOf>): number | undefined {
  return allEndedAtMs(own.map(([, s]) => s.workEndedAt));
}

/**
 * What a close left for him that is asked nowhere else on this task, and THE one reader of how each thing shows: the status
 * and the hold both go by it, so nothing is asked twice or by neither. Not the question its report asks, or a card took off
 * that report, which is his there while it waits and is over once he answered it, unless it was left to a task where he only wrote
 * a line that names no question (`unanswered`). A letter is left to its own item
 * (letterItems) only while that is listed or a card holds it: one that asks him still with neither (quietLetters) is asked
 * here, in the hold's words. A Board choice is asked as the choice it is while it waits (choiceInput, askedToo), unless a
 * card holds it. Each is over with that letter or choice. Null: nothing.
 */
function leftForHim(task: Task, facts: StatusFacts): UserStatusInput['owedHold'] {
  const owed = owedToHim(task.result_report);
  if (!owed) return null;
  const r = task.status_report, left = r?.decision_owner;
  const beside = askedBeside(isTaskPointer(left) && left.unanswered ? undefined : r, takenAsksOf(r).filter((e) => !!e.thread)), choices = facts.choices.get(task.id) ?? [];
  const letters = (facts.letterItems?.get(task.id) ?? []).map((l) => ({ id: l.id, subject: l.summary }));
  const items = owed.items.filter((i) => !beside.some((q) => isHeldItem(owed, i, q))).flatMap((item): HeldLine[] => {
    const place = placeOf(owed, item), box = owed.item_ids?.[item], line = { words: heldWords(item), plain: cut(heldPlain(item)) };
    if (place && 'letter' in place && !facts.quietLetters?.has(place.letter)) return letters.some((l) => l.id === place.letter) ? [{ ...line, letter: place.letter }] : [];
    const choice = place && 'choice' in place ? choices.find((c) => c.id === place.choice && c.board === place.board) : undefined;
    return place && 'choice' in place && !choice ? [] : [{ ...line, ...(box ? { box } : {}), ...(box && owed.forms?.[item] ? { form: owed.forms[item], ...(owed.ids?.[item] ? { id: owed.ids[item] } : {}) } : !choice && owed.ids?.[item] ? { decision: owed.ids[item] } : {}), ...(choice ? { choice: { id: choice.id, board: choice.board, title: choice.title } } : {}) }];
  });
  return items.length ? { ask: items.find((i) => !i.choice && !i.letter)?.words ?? '', at: owed.at, items } : null;
}

export function statusInputOf(task: Task, facts: StatusFacts, nowMs = Date.now()): UserStatusInput {
  const own = ownSessionsOf(task, facts);
  // The task's session: its slot first, else the newest live one linked to it.
  const slot = task.session_id ? facts.sessions.get(task.session_id) : undefined;
  const main = slot && !slot.archived ? slot
    : own.map(([, s]) => s).sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))[0];
  const prompt = own.map(([, s]) => s.pendingTool).find(Boolean) ?? null;
  const anyRunning = own.some(([, s]) => s.processStatus === 'running');
  // A message parked since the phase last moved: the hand-back is about it.
  const movedAt = task.phase_changed_at ? Date.parse(task.phase_changed_at) : NaN;
  // Not while a CLI is up (idle or running): that process just ran a real turn.
  const undelivered = Number.isFinite(movedAt) && !anyRunning && main?.processStatus !== 'idle'
    ? own.map(([sid]) => facts.undelivered?.get(sid))
      .filter((u): u is { reason: string; at: string } => !!u && Date.parse(u.at) >= movedAt - UNDELIVERED_SLACK_MS)
      .sort((a, b) => b.at.localeCompare(a.at))[0]
    : undefined;
  // Its session's own pod is on its way (never one that ended: nothing waits for that): back, after it went
  // down by itself, or up from its sleep.
  const pod = task.pod && main?.host === task.pod.name && !['closed', 'failed'].includes(task.pod.state) ? task.pod : null;
  const comingBack = pod?.down ? pod : null;
  const waking = pod && !pod.down && (pod.wants || pod.state === 'waking') ? pod : null;
  // What a session's close left for the user, still open (sessions/owed-to-user.ts).
  const owedHold = leftForHim(task, facts);
  const waitingOnTasks = own.flatMap(([sid]) => facts.requestsFrom.get(sid) ?? [])
    .filter((id) => id !== task.id)
    .map((id) => facts.titles.get(id) ?? facts.boardTitles?.get(id) ?? 'another task');
  return {
    phase: task.phase,
    status: task.status,
    hasSession: own.length > 0 || !!task.session_id,
    ...(task.last_start?.state === 'starting' || main?.errorReason === 'awaiting_spawn' ? { startInFlight: true } : {}),
    ...(task.start_queue ? { startQueue: { host: task.start_queue.host, reason: (task.start_queue.wait_for_pod ? task.pod?.message : undefined) ?? task.start_queue.reason, ...(task.start_queue.wait_for_pod ? { wait_for_pod: true as const } : {}), ...(task.start_queue.wait_for_companion ? { wait_for_companion: true as const } : {}), ...(task.start_queue.mac_why ? { mac_why: task.start_queue.mac_why } : {}), ...(task.start_queue.paced ? { paced: true as const } : {}) } } : {}),
    ...(task.last_start?.state === 'failed' && task.last_start.error ? { startFailed: task.last_start.error } : {}),
    processStatus: anyRunning ? 'running' : main?.processStatus,
    outliving: [...new Set(own.flatMap(([, s]) => s.outliving ?? []))],
    ...(own.some(([, s]) => s.outlivingUnknown) ? { outlivingUnknown: true } : {}),
    errorMessage: main?.errorMessage ?? null,
    errorReason: main?.errorReason ?? null,
    errorKind: main?.errorKind ?? null,
    restartLoss: main?.restartLoss ?? null,
    endpointWait: main?.endpointWait ?? null,
    usageLimit: main?.usageLimit ?? null,
    // A pod that went down by itself is down until it is linked and nothing is left to do on it, a dial under way included.
    hostDown: main?.hostDown ?? (comingBack && (comingBack.wants || main?.hostUnlinked) ? comingBack.name : null),
    hostDownWhy: comingBack?.message ?? null,
    podWaking: waking ? waking.message ?? 'It is starting.' : null,
    projectLead: !!facts.projectLeads?.has(projectKey(task.project)) && task.org_role !== 'lead',
    hasMain: !!facts.hasMain,
    autoRetryAt: main?.autoRetryAt ?? null,
    undeliveredMessage: undelivered?.reason ?? null,
    statusSince: main?.statusSince ?? null,
    pendingPermissionTool: prompt,
    openLetter: facts.letters.get(task.id) ?? null,
    openReview: facts.reviews?.get(task.id) ?? null,
    threads: facts.threads?.get(task.id) ?? null,
    ...choiceInput(task, facts, owedHold),
    waitingOnTasks: [...new Set(waitingOnTasks)],
    // Its trigger fields, by the one rule the note's read now goes through too (triggerInputOf).
    ...triggerInputOf(task, facts.triggers.get(task.id) ?? [], { anyRunning, workEndedMs: workEndedOf(own) }),
    schedules: facts.schedules.get(task.id) ?? [],
    waitUntil: task.wait_until ?? null,
    threadSnoozeUntil: snoozeWakesTask(task.id),
    hasLeader: !!task.parent_task_id,
    // A leader that completed hears nothing more from its subtasks: a failure goes past it.
    ...(task.parent_task_id && facts.tasksById?.has(task.parent_task_id) ? { leaderOpen: openLeader(facts.tasksById.get(task.parent_task_id)!) } : {}),
    openWorkers: facts.openWorkers?.get(task.id) ?? 0,
    workersAtWork: facts.workersAtWork?.get(task.id) ?? [],
    isMain: task.org_role === 'main',
    phaseChangedAt: task.phase_changed_at ?? null,
    owedHold,
    workspaceHold: heldStart(task, own.map(([, s]) => s.startedAt)),
    report: task.status_report ?? null,
    workWords: task.work_words ?? null,
    lastWords: currentLastWords(task),
    markedByPerson: personMarkedNeeds(task),
    ...(isProgramRunTask(task) ? { programRun: true } : {}),
    personSpokeAt: (facts.spokeToReport?.has(task.id) ? facts.spokeToReport.get(task.id) : own.map(([, s]) => s.humanInputAt).filter((at): at is string => !!at).sort().pop()) ?? null,
    personAnsweredAt: facts.answeredReportAsk?.get(task.id) ?? null,
    // The task's own session when it has one: an older session's pending report says nothing of this turn.
    reportPending: turnSessionsOf(task, own.map(([sid]) => sid)).some((sid) => isReportPending(sid)),
    // The Router is an org node beside the VPs: its questions stay in its chat, as a lead's do.
    isLead: task.org_role === 'lead' || task.org_role === 'router',
    dueDate: task.due_date ?? null,
    checkRanAt: facts.checks?.get(task.id) ?? null,
    askCheckedAt: askCheckedAtOf(task, facts.checks, task.status_report?.state === 'needs' ? task.status_report.ask : null, task.status_report?.state === 'needs' ? task.status_report.ask_id : undefined, task.status_report?.state === 'needs' ? task.status_report.ask_legacy_key : undefined),
    teamStoppedAt: facts.teamStopped?.get(task.id) ?? null,
    snoozedUntil: snoozedUntil(task, facts.tasksById, nowMs),
  };
}

const sameStatus = (a: UserStatus | undefined, b: UserStatus): boolean => JSON.stringify(a ?? null) === JSON.stringify(b);

/**
 * How long a hand-back with nothing asked waits before it is stored (ToRead `turn`). The phase moves at
 * once; the stored status the surfaces read keeps its last value meanwhile. Many moves into
 * NEED_ACTION are undone by a new turn within seconds: a turn end right before the CLI's
 * follow-up turn, or a message that wakes the task at once. Without the wait, each one turns the
 * task red for a few seconds on the Org page, the Board and the phone, and moves the counts, so
 * the surfaces flicker.
 */
export const HANDBACK_SETTLE_MS = 20_000;

/**
 * When a derived hand-back may be written (ms), or null when it may be written now. Only a task
 * with a session that read Working or Waiting is held: that is a turn end. A person or a lead
 * setting NEED_ACTION on a task that has not started, or has no session, reads Needs you at once.
 * One that read "stopped, and nothing will wake it" had no turn running: that word was wrong, and goes at once.
 */
export function handBackSettlesAt(
  task: Pick<Task, 'phase_changed_at' | 'user_status'>, next: UserStatus, nowMs: number, hasSession: boolean,
): number | null {
  if (next.toRead !== 'turn' || next.waitingOn !== TURN_TO_READ) return null;
  const was = task.user_status;
  if (!hasSession || !was || (was.state !== 'working' && was.state !== 'waiting') || was.kind === 'not-started' || was.kind === 'stuck') return null;
  // It read "Limited" (or Walnut's continue after it): the turn that ended was the end of that wait,
  // so the row moves on at once rather than reading Limited for the hold.
  if (was.limit) return null;
  const movedAt = Date.parse(task.phase_changed_at ?? '');
  if (!Number.isFinite(movedAt)) return null;
  const at = movedAt + HANDBACK_SETTLE_MS;
  return at > nowMs ? at : null;
}

/** The timers that derive a task again at a known time, by task id: the soonest time asked for. */
type Rechecks = Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>;
/** Once its hand-back has settled. */
const settleTimers: Rechecks = new Map();
/** Once a snooze on it ends (snoozeEndsSoon). */
const snoozeTimers: Rechecks = new Map();
function recheckAt(timers: Rechecks, taskId: string, at: number, lane: (taskId: string) => void): void {
  const has = timers.get(taskId);
  if (!live || (has && has.at <= at)) return;
  if (has) clearTimeout(has.timer);
  const timer = setTimeout(() => { timers.delete(taskId); lane(taskId); }, Math.max(0, at - Date.now()) + 50);
  timer.unref?.();
  timers.set(taskId, { at, timer });
}

/**
 * When the soonest snooze `s` shows ends (ms), of the task or of one thing it asks, or null when none ends before the
 * minute sweep has derived the task again, which asks this anew: so a time weeks away needs no timer, and a restart
 * forgets none. Without it a question put aside came back up to a sweep late (2027-01-01).
 */
export function snoozeEndsSoon(s: Pick<UserStatus, 'snoozed' | 'actions'>, nowMs: number): number | null {
  const ends = [s.snoozed?.until, ...(s.actions ?? []).map((a) => a.snoozedUntil)].map(startDateMs).filter((at) => at > nowMs && at <= nowMs + 2 * SWEEP_MS);
  return ends.length ? Math.min(...ends) : null;
}

/** The facts a pass derives from the whole task list, beside the ones readStatusFacts reads:
 *  the tasks by id, their open workers, team stops and project leads. Exported for the standing
 *  check (status-consistency.ts), which derives exactly as a pass does. `everything` is the store's
 *  snapshot (task-manager.ts taskStoreSnapshot) when `snapshot` says so: the facts that depend on
 *  its rows alone are then worked out once per snapshot, for every pass (board-status-facts.ts). */
export function completeStatusFacts(facts: StatusFacts, everything: readonly Task[], opts: { snapshot?: boolean; overlay?: PassOverlay } = {}): void {
  // Asked once per list (lib/frozen-list.ts): Bun's Object.isFrozen walks every row of a frozen array.
  const snapshot = !!opts.snapshot && isFrozenList(everything);
  const overlay = snapshot ? opts.overlay ?? NO_COPIES : NO_COPIES;
  const board = boardFactsOf(everything, orgEnabledCached(), snapshot);
  const seen = seenInPass(overlay);
  // Name the task a reply is awaited from even when it is not in this pass.
  facts.boardTitles = board.titles;
  facts.board = snapshot ? everything : undefined;
  facts.tasksById = !snapshot ? new Map(everything.map((t) => [t.id, t] as const))
    : overlay.size ? layeredTasksById(tasksByIdOf(everything), overlay) : tasksByIdOf(everything);
  // A decision a needs thread of a teammate carries is a fold target too (org/thread-held-decision.ts).
  const mates = board.teammates(threadsOnNow());
  facts.relativeAsks = relativeAsksOver(overlay.size ? (t) => mates(t).map(seen) : mates, (t) => threadRelatives(t, facts.holderThreads?.get(t.id)));
  facts.sameAskFollowers = board.sameAskFollowers;
  facts.openWorkers = board.openWorkers;
  facts.workersAtWork = board.workersAtWork;
  facts.teamStopped = board.teamStopped;
  facts.projectLeads = board.projectLeads;
  facts.hasMain = board.hasMain;
}
const NO_COPIES: PassOverlay = new Map();

/**
 * When a person last wrote to each task a stored same-ask fold names (same-ask.ts): the evidence
 * that the user answered the deeper task, so its ancestor's fold may stay once that task asks no more.
 * And to each task holding an ask the user withdrew: writing there after it lifts the withdrawal.
 */
export async function readFoldEvidence(facts: StatusFacts, targets: readonly Task[]): Promise<void> {
  const took = (facts.readMs ??= {});
  const ids = new Set(targets.map((t) => foldOf(t.user_status)?.id).filter((id): id is string => !!id));
  // A task holding a withdrawal too: a person writing in it after it lifts it (same-ask.ts answerHolds).
  for (const t of targets) if (answersOf(t).some((a) => a.withdrawn)) ids.add(t.id);
  facts.personInputAt = new Map();
  const wrote = new Map<string, InputRecord[]>();
  facts.spokeThere = (id, decision) => (decision && facts.holderThreads?.has(id) ? spokeAt(wrote.get(id) ?? [], facts.holderThreads.get(id)!.threads, [decision]) : facts.personInputAt?.get(id));
  // A decision on a needs thread of a task is still that task's, and a teammate's
  // same ask folds under it (org/thread-held-decision.ts): the holders folds and pointers name, at
  // every hop, and every task waiting on him that may carry one. Empty with the experiment off.
  // A task a pointer to a card names is read whatever the experiment (org/card-pointer.ts), at every hop:
  // a pass over the last task of a chain alone has none of those in between among its targets.
  const holders = foldHolders(facts, targets, ids);
  const carded = new Set([...targets, ...holders].flatMap((t) => (t.status_report?.decision_owner?.thread ? [t.status_report.decision_owner.taskId] : [])));
  facts.holderThreads = await timedRead(took, 'holder-threads', () => holderThreadsOf(holders, nodeThreadRows, carded));
  facts.pointedLetters = await timedRead(took, 'pointed-letters', () => safely('pointed-letters', () => readPointedLetters(pointedLettersOf([...targets, ...holders])), undefined));
  facts.toldPlaces = await timedRead(took, 'told-places', () => safely('told-places', () => readToldPlaces(targets, boardOf(facts), (id) => facts.holderThreads?.get(id)?.threads), undefined));
  if (!ids.size) return;
  await timedRead(took, 'fold-evidence', () => safely('fold-evidence', async () => {
    const { listSessionsForTasks } = await import('./session-tracker.js');
    const sids = new Set<string>();
    for (const id of ids) {
      const t = facts.tasksById?.get(id);
      if (t?.session_id) sids.add(t.session_id);
      for (const sid of t?.session_ids ?? []) sids.add(sid);
    }
    for (const rec of await listSessionsForTasks(ids, sids)) {
      const tid = rec.taskId && ids.has(rec.taskId) ? rec.taskId : [...ids].find((id) => facts.tasksById?.get(id)?.session_ids?.includes(rec.claudeSessionId));
      if (!tid || !rec.humanInputAt) continue;
      wrote.set(tid, [...(wrote.get(tid) ?? []), rec]);
      const cur = facts.personInputAt!.get(tid);
      if (!cur || rec.humanInputAt > cur) facts.personInputAt!.set(tid, rec.humanInputAt);
    }
  }, undefined));
}

/**
 * Per holder, the tasks that wait behind it (board-status-facts.ts waitsBehind): a change of its Threads, or of
 * whether it keeps them, is theirs to read again, though its own status may not move (onEvent below).
 */
const foldedUnder = new Map<string, Set<string>>();

/** The tasks whose threads a fold reads (readFoldEvidence), and the index above rebuilt. */
function foldHolders(facts: StatusFacts, targets: readonly Task[], ids: ReadonlySet<string>): Task[] {
  const byId = facts.tasksById ?? new Map<string, Task>();
  const named = new Set([...ids, ...targets.flatMap((t) => (t.status_report?.decision_owner ? [t.status_report.decision_owner.taskId] : []))]);
  foldedUnder.clear();
  for (const t of byId.values()) {
    if (t.phase === 'COMPLETE' || t.status === 'done') continue;
    if (t.user_status?.state === 'needs' && keepsThreads(t) && !t.org_role) named.add(t.id);
    const holder = waitsBehind(t);
    if (holder) (foldedUnder.get(holder) ?? foldedUnder.set(holder, new Set()).get(holder)!).add(t.id);
  }
  const out = new Map<string, Task>();
  for (const id of named) for (const t of ownerChain(id, byId)) out.set(t.id, t);
  return [...out.values()];
}

/** A task's own word on sameness (FOR_USER_ASK_SAME), only while its shown ask is that report's, of its latest turn or not
 *  (a status keeps the time of the report it shows): never on what it left for him at its close (heldAsk). */
function declaredOf(t: Task | undefined): Pick<NonNullable<Task['status_report']>, 'same_as' | 'ask_distinct' | 'decision_owner'> | null {
  const r = t?.status_report;
  if (!t || !r || t.user_status?.source !== 'session' || t.user_status.heldAsk) return null;
  return statusReportAt(t.user_status) === r.at || reportIsCurrent({ report: r, phaseChangedAt: t.phase_changed_at }) ? r : null;
}

/**
 * Whether a task still holds `ask` while it is not shown as Needs you: its current report still
 * asks it (a turn runs on it), its report is on the way, or it is snoozed with it (same-ask.ts).
 */
function stillAsksOf(t: Task | undefined, ask: string, nowMs = Date.now(), held?: HolderThreads, decision?: string): boolean {
  if (!t || t.phase === 'COMPLETE' || t.status === 'done') return false;
  /** That very question: by the ids where both are known, else word for word. */
  const its = (words: string | undefined, id: string | undefined): boolean => (decision && id ? id.toLowerCase() === decision.toLowerCase() : askedInWords(words, ask));
  // Answered there for the user (a lead, VP or Main, or the answer reached its own holder): it no
  // longer holds it, and the fold reads answered.
  if (answeredAtOf(t, ask, nowMs, decision) || answeredThereOf(t)) return false;
  // On a needs thread of its own, where he answers it (org/thread-held-decision.ts).
  if (holdsOnThread(t, held, ask, decision)) return true;
  const r = t.status_report;
  // It waits there beside the question the report asks by now.
  if (!t.org_role && asksBeside(r, t.result_report).some((q) => its(q.ask, q.ask_id))) return true;
  if (r?.state === 'needs' && its(r.ask, r.ask_id)) {
    if (reportIsCurrent({ report: r, phaseChangedAt: t.phase_changed_at })) return true;
    // A turn runs on it: its report is still the newest word, and the turn's end says the next.
    if (t.user_status?.state === 'working') return true;
  }
  const us = t.user_status;
  return !!us?.transient || its(us?.snoozed?.ask, undefined);
}

/** Its own status reads its ask answered: a fold of its own that was answered, or an answer above it. `forOthers`: as an answer to a task waiting on it too, so not where he only wrote (SameAskFold.spoke). */
function answeredThereOf(t: Task | undefined, forOthers = false): boolean {
  const fold = t?.user_status?.sameAsk;
  return (!!fold?.answered && !(forOthers && fold.spoke)) || !!t?.user_status?.answeredFor;
}

/** When a trigger the session armed to watch its ask (trigger_create watches:"ask") last checked it
 *  without an error, while it is armed (needs-recheck.ts): a check of the ask, not only of the task. */
export function askCheckedAtOf(task: Pick<Task, 'recheck_watch'>, checks: ReadonlyMap<string, string> | undefined, ask: string | null | undefined, decisionId?: string, legacyKey?: string): string | null {
  const key = exactWords(ask);
  if (!key) return null;
  let best: string | null = null;
  for (const w of task.recheck_watch ?? []) {
    // Only a watch armed for this very ask (2026-11-04 review: one armed for an old ask stamped every
    // later one): its decision (ask-decision.ts), so the same ask reworded keeps its watch, else its words,
    // or the words it had when an older Walnut armed the watch before the decision had an id.
    if (w.watches !== 'ask' || (w.key !== key && !(decisionId && w.key === decisionId) && !(legacyKey && w.key === legacyKey))) continue;
    const at = checks?.get(`trigger:${w.trigger}`);
    if (at && (!best || at > best)) best = at;
  }
  return best;
}

/** When a lead, VP or Main answered `ask` of that task for the user (Task.ask_answered), or null: by the decision id a fold keeps (`decision`), whatever words it is asked in by now, else word for word. */
function answeredAtOf(t: Task | undefined, ask: string, nowMs = Date.now(), decision?: string): string | null {
  return (t && answerFor(answersOf(t), ask, nowMs, answerContextOf(t.status_report, t.due_date, ask, decision))?.at) ?? null;
}

/** Its subtasks by parent id, for statusOf (task-tree-index.ts groupByParent). */
export const childrenByParent = groupByParent;

/** One list per facts' task map, so the tree of every org node in a pass is read off one index
 *  (task-tree-index.ts treeIndexOf) instead of a fresh copy of the board per node. */
const tasksLists = new WeakMap<ReadonlyMap<string, Task>, Task[]>();
function tasksListOf(byId: ReadonlyMap<string, Task>): Task[] {
  let list = tasksLists.get(byId);
  if (!list || list.length !== byId.size) tasksLists.set(byId, list = [...byId.values()]);
  return list;
}
/** The list for the tree reads: the snapshot a pass shares (its index is kept for every pass of the generation), else the facts' tasks. */
const boardOf = (facts: StatusFacts): readonly Task[] => facts.board ?? tasksListOf(facts.tasksById ?? new Map());

/**
 * The status one task shows: derived from its facts, with the questions its subtasks ask carried
 * up (rollUpAsks; Main and a VP show them on their top-level tasks, never as their own: Needs you is
 * only ever an individual task), and its own ask folded when a task below it, or a teammate beside it
 * that asked first, already asks the same (same-ask.ts: the user sees one decision once), or taken off
 * Needs you when a lead, VP or Main answered it for the user (answeredAbove). The one way a stored
 * status is made: the sync writes it, the consistency check compares against it.
 */
export function statusOf(
  task: Task, facts: StatusFacts, childrenOf: ChildrenOf, nowMs = Date.now(),
): { input: UserStatusInput; status: UserStatus; own?: UserStatus } {
  const now = shownStatusOf(task, facts, childrenOf, nowMs), before = task.user_status;
  const at = mayHideAsks(before, now.status, now.input) ? { ...now, status: withAsksThroughTurn(now.status, before, shownStatusOf(task, facts, childrenOf, nowMs, true).status, snoozesOf(task, facts, now.status), nowMs) } : now;
  // The card its Needs you stands for while none counts in `needs` (ThreadCounts.held) is one of them too.
  const on = at.input.threads, cards = (on?.needs ?? 0) + (on?.beside ?? 0) + (at.status.source === 'thread' && !on?.needs && on?.held ? 1 : 0);
  const out = task.org_role ? at : { ...at, status: withMore(at.status, cards, facts.cardAsks?.get(task.id)) };
  const work = workBesideAsk(task, out, facts, childrenOf, nowMs);
  return work ? { ...out, status: { ...out.status, work } } : out;
}

/**
 * Where the work stands on a task whose question outlived its report (turn-said.ts), for its lead: the status of what that
 * report said, in the phase the task would be in with no question (the question put it on Needs you, where every wait reads
 * as his): the one that report moves it to, else the one its turn's end left. That is handed back, but In Progress while
 * work of its own runs on (phase.ts session:result, turn-end-edge.ts turnEndWorkContinues). Without his threads: the
 * question's own card is one. Null when the status itself says it.
 * Known gap: a worker parked on its watch or schedule loses that park to the question, so once it says done its lead is
 * asked to look at it, where its twin with no question waits for the next run.
 */
function workBesideAsk(task: Task, { input, status }: { input: UserStatusInput; status: UserStatus }, facts: StatusFacts, childrenOf: ChildrenOf, nowMs: number): WorkStatus | null {
  const report = workReportOf(input.report);
  if (!report || report === input.report || status.state === 'done') return null;
  const moved = input.markedByPerson ? input.phase : phaseForReport(report, task, input.processStatus === 'idle', !!input.triggers?.length);
  const phase = moved ?? (input.outliving?.length ? 'IN_PROGRESS' : input.phase);
  const said: UserStatusInput = { ...input, report, phase, threads: null };
  const { state, kind, waitingOn, stoppedBy } = withWorkers(task, deriveUserStatus(said, nowMs), said, facts, childrenOf, nowMs);
  if (state === 'needs' || (state === status.state && kind === status.kind)) return null;
  return { state, ...(kind ? { kind } : {}), ...(waitingOn ? { waitingOn } : {}), ...(stoppedBy ? { stoppedBy } : {}) };
}

/** A leader's own status as its workers move it (worker-status.ts), under that experiment; else its own. */
function withWorkers(task: Task, own: UserStatus, input: UserStatusInput, facts: StatusFacts, childrenOf: ChildrenOf, nowMs: number): UserStatus {
  const children = sameAreaChildren(task, childrenOf);
  if (!followsWorkers(task, facts, children)) return own;
  // A worker not derived yet reads its phase; one that handed back (NEED_ACTION) has a result to read: a bare Needs you
  // names no ask, and only an ask that rolls up makes its leader Needs you.
  const workers = children.map((c): UserStatus => {
    if (c.phase === 'COMPLETE' || c.status === 'done') return { state: 'done' };
    if (c.user_status) return c.user_status;
    const state = fallbackUserState(c.phase, c.status);
    return state === 'needs' ? { state: 'read', toRead: 'result' } : { state };
  });
  return workerStatus(own, workers, { hasLeader: !!task.parent_task_id, wakes: !saysDone(input.report) && wakesByItself(input, nowMs) });
}
/** Main and a VP keep their own rule (orgNodeNeverNeeds, their Threads). */
const followsWorkers = (task: Task, facts: StatusFacts, children: readonly Task[]): boolean => !!facts.followWorkers && !task.org_role && children.length > 0;
const sameAreaChildren = (task: Task, childrenOf: ChildrenOf) => (childrenOf.get(task.id) ?? []).filter((child) => child.router_area_id === task.router_area_id);

/**
 * The status its report as stored gives (statusOf).
 *
 * The one rule of what a task left for him when its close was refused (the hold, UserStatus.heldAsk): it is his to see as
 * long as it is open. No pointer, fold or answer given elsewhere of any report's question hides it, on this task or on one
 * that points at it, and it is never the decision another task pointed at: what he says of it answers it alone. So once the
 * report's own question is taken off this task the hold speaks (here), it neither folds nor is folded under (same-ask.ts
 * foldSameAsk), only an answer to itself answers it (answeredAbove), and no pointer finds its decision in it
 * (decision-owner.ts holds; ownerAsksOther).
 * `atRest`: as if no turn ran, for what the task asks him through one (asks-through-turn.ts).
 */
function shownStatusOf(
  task: Task, facts: StatusFacts, childrenOf: ChildrenOf, nowMs: number, atRest = false,
): { input: UserStatusInput; status: UserStatus; own?: UserStatus } {
  const facted = statusInputOf(task, facts, nowMs), input: UserStatusInput = atRest ? { ...facted, processStatus: 'idle', pendingPermissionTool: null } : facted;
  if (!input.owedHold || task.org_role) return shownOf(input, task, facts, childrenOf, nowMs);
  // Where the report's own question stands is read as if nothing else were left: that alone says whether it speaks here.
  // A question it asked before is a question still, with its own choices and box: it is asked beside that one.
  const { at, items = [] } = input.owedHold, before = items.filter((i) => i.form);
  const asked = shownOf({ ...input, owedHold: null, ...(before.length ? { heldQuestions: { at, items: before } } : {}) }, task, facts, childrenOf, nowMs), { sameAsk, answeredFor } = asked.own ?? asked.status;
  const elsewhere = !!(sameAsk || answeredFor);
  // While it waits on this task, put aside or not, no step of a note has a box: those are read beside it (withLeftToo).
  if (!elsewhere && reportAsksUser(askingReportOf(input))) return { ...asked, input, status: withLeftToo(markLeft(asked.status, input), items.flatMap((i) => (i.letter || i.form ? [] : [i.plain]))) };
  const held = shownOf({ ...input, reportAskElsewhere: elsewhere }, task, facts, childrenOf, nowMs);
  if (!sameAsk || !held.status.heldAsk) return held;
  const { ask: _words, ...heldFold } = sameAsk;
  return { ...held, status: { ...held.status, heldFold } };
}

/** The fold the task's status holds, but one the Walnut before 2026-12-28 made under what the other task left for him at its close. */
function foldedBefore(task: Task, facts: StatusFacts): UserStatus | null {
  // A pointer an older Walnut found apart: the fold it made is no evidence of anything.
  if (!task.user_status || task.status_report?.decision_owner?.apart) return null;
  const fold = foldKept(task.user_status, task.status_report?.ask), owed = fold && facts.tasksById?.get(fold.id)?.result_report?.owed;
  // An item in its own words is a question that task asked him, so a fold under it is one like any other.
  return owed && askedInWords(fold.ask, owed.ask) && !owed.items.some((i) => askedInWords(i, fold.ask)) ? null : { ...task.user_status, ...(fold ? { sameAsk: fold } : {}) };
}

function shownOf(
  input: UserStatusInput, task: Task, facts: StatusFacts, childrenOf: ChildrenOf, nowMs: number,
): { input: UserStatusInput; status: UserStatus; own?: UserStatus } {
  const derived = deriveUserStatus(input, nowMs);
  const children = sameAreaChildren(task, childrenOf);
  const asks = task.org_role ? [] : rollUpAsks(children, task.id);
  const withAsks = asks.length ? { ...derived, asks } : derived;
  // Org nodes keep their question in chat, not Needs you. It is still the same decision when
  // an owning worker already asks it, so turn that chat question into a pointer too.
  const forFold: UserStatus = task.org_role && derived.chatAsk && !derived.chatAskFrom
    ? { ...withAsks, state: 'needs', source: 'session', ask: derived.chatAsk } : withAsks;
  const nodeAsks = task.org_role && facts.tasksById
    ? treeAround(task.id, boardOf(facts)).map(({ task: t }) => facts.tasksById!.get(t.id) ?? t).flatMap((t) => t.user_status?.state === 'needs' && t.user_status.ask && (t.user_status.source === 'session' || t.user_status.source === 'choice')
      ? [{ id: t.id, title: t.title, ask: t.user_status.ask, ...(t.user_status.decision ? { decision: t.user_status.decision } : {}) }] : []) : asks;
  const report = askingReportOf(input);
  const card = report?.decision_owner?.thread ? report.decision_owner : undefined;
  const owned = explicitDecisionOwner(task, report, facts);
  const foldedChat = foldSameAsk(task.id, forFold, nodeAsks, {
    cardPointer: !!card && !!facts.holderThreads?.has(card.taskId),
    report,
    prev: foldedBefore(task, facts),
    decisionOwner: owned,
    ownerAsksOther: ownerAsksOther(report, facts),
    toldAnswered: toldAnswered(report, facts.tasksById),
    declared: (id) => declaredOf(facts.tasksById?.get(id)),
    personInputAt: (id, decision) => facts.spokeThere?.(id, decision),
    stillAsks: (id, ask, decision) => stillAsksOf(facts.tasksById?.get(id), ask, nowMs, facts.holderThreads?.get(id), decision),
    repliedThere: (id, ask, decision) => repliedOnThread(facts.tasksById?.get(id), facts.holderThreads?.get(id), ask, decision),
    foldsDecision: threadsOnNow(),
    nowIso: new Date(nowMs).toISOString(),
    relatives: facts.relativeAsks?.(task) ?? [],
    selfCreatedAt: task.created_at,
    answeredAt: (id, ask, decision) => answeredAtOf(facts.tasksById?.get(id), ask, nowMs, decision),
    answeredThere: (id) => answeredThereOf(facts.tasksById?.get(id), true),
    withdrawnAt: (id, asks, decision) => withdrawnAtOf(facts.tasksById?.get(id)?.asks_withdrawn, asks, decision),
    isHold: (id, ask) => { const s = facts.tasksById?.get(id)?.user_status; return !!s?.heldAsk && s.ask === ask; },
  });
  const folded = task.org_role && foldedChat.sameAsk
    ? (() => { const { chatAsk: _ask, chatAskFrom: _from, ...rest } = derived; return { ...rest, sameAsk: foldedChat.sameAsk, kind: 'task' as const, waitingOn: foldedChat.waitingOn }; })()
    : task.org_role ? withAsks : foldedChat;
  const canonical = owned && folded.sameAsk?.id === owned.id
    ? { ...folded, asks: (folded.asks ?? []).filter((a) => a.id !== task.id && (!derived.decision?.id || a.decision?.id !== derived.decision.id)) } : folded;
  const own = ownThreadStillNeeds(answeredAbove(canonical, answersOf(task), nowMs, facts.personInputAt?.get(task.id)), derived, input, nowMs);
  // Its own ask item snoozed (withActions) is one more step that takes the ask off: the same rule after it.
  const shown = (s: UserStatus): UserStatus => ownThreadStillNeeds(s, derived, input, nowMs);
  // The experiment: a leader's status follows its workers.
  if (!followsWorkers(task, facts, children)) return { input, status: shown(withActions(task, facts, own, nowMs, input)) };
  return { input, status: shown(withActions(task, facts, withWorkers(task, own, input, facts, childrenOf, nowMs), nowMs, input)), own };
}

/** Its own last report says it is finished, however old: a trigger still armed, or a fire that brought nothing, does not make it wait on that. */
const saysDone = (report: UserStatusInput['report']): boolean => workReportOf(report)?.state === 'done';

/** The live Action needed items of a task (action-needed.ts): its pending approvals, its sessions'
 *  live prompts and its open decision letters. Its own ask and Board choice come from its status. */
export function actionItemsOf(task: Task, facts: StatusFacts): ActionItem[] {
  const prompts = (facts.sessionsOf.get(task.id) ?? [])
    .map((sid) => facts.sessions.get(sid))
    .flatMap((s) => (s && !s.archived && s.prompt ? [s.prompt] : []));
  return [...prompts, ...(facts.approvals?.get(task.id) ?? []), ...(facts.letterItems?.get(task.id) ?? [])];
}

/** Beside the one thing the status shows, the others a close left for him: each once, with a box of its own, a Board choice as that choice. */
function askedToo(input: UserStatusInput, status: UserStatus): ActionItem[] {
  const hold = input.owedHold ?? input.heldQuestions;
  if (!hold || status.state !== 'needs' || !['session', 'choice', 'letter'].includes(status.source ?? '')) return [];
  const at = [status.checkedAt ?? '', hold.at].sort().pop();
  return (hold.items ?? []).flatMap(({ words, choice: c, letter, form, id }): ActionItem[] => (letter ? [] : c
    ? status.choice?.id === c.id && status.choice.board === c.board ? [] : [{ kind: 'choice', id: c.id, summary: c.title, board: c.board, at }]
    : words === status.ask ? [] : [{ kind: 'ask', id: id ?? wordsItemId(words), summary: words, ...detailOf(form?.more, words, Number.POSITIVE_INFINITY), at }]));
}

const noCardAsks = (t: Task) => (t.org_role ? [] : reportBeside(t.status_report, t.result_report));

/** The questions its report asks beside its own that no card of the task holds (org/ask-beside-ask.ts), nor its hold (askedToo): each with a box that names it. */
function noCardItems(task: Task, facts: StatusFacts): ActionItem[] {
  return noCardAsks(task).flatMap((r): ActionItem[] => {
    const item = !facts.spokeToReport?.has(r.ask_id!) ? ownItemOf({ ...task.user_status, state: 'needs', source: 'session', ask: r.ask, askSessionId: r.session_id, decision: { id: r.ask_id }, askForm: askFormFrom(r.ask!, r.ask_kind, r.ask_options, r.ask_more) } as UserStatus, task.session_id) : null;
    return item ? [{ ...item, at: r.at, hold: r.ask_id! }] : [];
  });
}

/** The items a close left for him, marked so, and an ask with the id its box sends with his words (sessions/hold-box.ts). */
function markLeft(s: UserStatus, input: UserStatusInput): UserStatus {
  const lines = input.owedHold?.items ?? [];
  const lineOf = (i: ActionItem): HeldLine | undefined => lines.find((l) => (l.letter ? i.id === l.letter : l.choice ? i.kind === 'choice' && i.id === l.choice.id && i.board === l.choice.board : i.kind === 'ask' && !i.form && i.summary === l.words));
  if (!lines.length || !s.actions?.length) return s;
  return { ...s, actions: s.actions.map((i) => { const l = lineOf(i); return l ? { ...i, left: true as const, ...(l.box && i.kind === 'ask' ? { hold: l.id ?? l.box, ...(l.form ? { form: l.form, ...(l.form.options ? { options: l.form.options } : {}) } : {}) } : {}), ...(l.decision && l.decision !== i.id ? { decision: l.decision } : {}) } : i; }) };
}

/** The question of its report: since when it is asked, and, where a close left it for him, the id its box sends with his words where no card holds it: a line that names nothing does not answer it. */
function nameReportQuestion(s: UserStatus, task: Task): UserStatus {
  const r = task.status_report, since = decisionSinceOf(r), left = leftQuestion(task);
  if (!s.actions?.some((i) => i.kind === 'ask' && asksByName(r, i.id))) return s;
  return { ...s, actions: s.actions.map((i) => (i.kind === 'ask' && asksByName(r, i.id) ? { ...i, ...(r?.ask_id && r.ask_id !== i.id ? { decision: r.ask_id } : {}), ...(since ? { since } : {}), ...(left && !i.hold ? { hold: i.id } : {}) } : i)) };
}

/** The snoozes of its items: those of the items themselves, and of the card a question is asked on. The status's own item may go by its words (standingAskId). */
function snoozesOf(task: Task, facts: StatusFacts, status: UserStatus): readonly ActionSnooze[] | undefined {
  const aside = facts.askAside?.get(task.id);
  if (!aside?.length) return task.action_snoozes;
  const standing = standingAskId(status, task.status_report), own = standing ? aside.find((x) => x.id === standing) : undefined, item = own && ownItemOf(status);
  return [...(item ? [{ ...own, id: item.id }] : []), ...aside, ...(task.action_snoozes ?? [])];
}

function withActions(task: Task, facts: StatusFacts, status: UserStatus, nowMs: number, input: UserStatusInput): UserStatus {
  // A team the user stopped, or a task he snoozed by its start date (a working one carries no
  // `snoozed` mark): its items ride along and raise nothing until it is resumed or wakes.
  const held = facts.teamStopped?.has(task.id) || !!snoozedUntil(task, facts.tasksById, nowMs);
  // ask_threads: the status as it reads off, its ask item naming the thread that holds it (withAskThreads).
  const places = facts.askPlaces?.get(task.id);
  const out = withAskThreads(nameReportQuestion(markLeft(applyActions(status, [...actionItemsOf(task, facts), ...askedToo(input, status), ...noCardItems(task, facts)], snoozesOf(task, facts, status), { orgNode: !!task.org_role, held, heldId: input.owedHold?.items?.find((l) => l.form && l.words === status.ask)?.id, sessionId: task.session_id, nowMs, decisionOf: (id) => reportDecision(asksBeside(task.status_report, task.result_report).find((q) => q.ask_id === id), task.due_date) }), input), task), places, places?.size ? standingAskId(status, task.status_report) : undefined);
  // Its lines (task-lines.ts), only with two or more: one line is what its row already says. Under
  // the experiment task_threads every line is a thread of the task's own (org/line-threads.ts), so
  // one is kept too.
  if (task.org_role) return out;
  // threads_feed_stable: each line keeps the time it came in its state, stored with the status (task-lines.ts withLineSince).
  const derived = taskLines(input, out, nowMs);
  const lines = feedStableNow() ? withLineSince(derived, task.user_status?.lines, (item) => out.actions?.find((a) => a.id === item)?.at, nowMs) : derived;
  return lines.length > (threadsForEveryTask() && keepsThreads(task) ? 0 : 1) ? { ...out, lines } : out;
}

/**
 * ask_threads: each `ask` item names the thread holding its place (org/ask-threads.ts), so a row
 * draws that thread's card; nothing else of the status changes (2026-12-01 review: the same status
 * on and off but for `threadId`). `standing`: the decision the status's own standing ask is placed
 * under (org/ask-threads.ts standingAskId), for its item, whose id is its words' hash. Otherwise
 * the same status.
 */
export function withAskThreads(s: UserStatus, places: ReadonlyMap<string, string> | undefined, standing?: string): UserStatus {
  if (!places?.size || !s.actions?.length) return s;
  const own = standing && places.has(standing) && s.ask ? ownItemOf(s)?.id : undefined;
  const threadOf = (i: ActionItem) => (i.kind !== 'ask' ? undefined : places.get(i.id) ?? (i.decision ? places.get(i.decision) : undefined) ?? (own && i.id === own ? places.get(standing!) : undefined));
  if (!s.actions.some((i) => threadOf(i))) return s;
  return { ...s, actions: s.actions.map((i) => { const threadId = threadOf(i); return threadId ? { ...i, threadId } : i; }) };
}

/** The ask `report` (the one whose ask he sees, askingReportOf) points at, while its place asks it or he answered it there (decision-owner.ts). */
function explicitDecisionOwner(task: Task, report: Task['status_report'] | null, facts: StatusFacts): RelativeAsk | undefined {
  const ref = report?.decision_owner;
  if (!ref || !facts.tasksById) return undefined;
  return resolveDecisionOwner(task, ref.taskId, boardOf(facts), ref, (id) => facts.holderThreads?.get(id), facts.tasksById, facts.pointedLetters, facts.toldPlaces);
}

/** The task `report` left the decision to asks him something now; read where explicitDecisionOwner found it is not the pointed ask. Never what that task left for him at its close (heldAsk): words of no decision. */
function ownerAsksOther(report: Task['status_report'] | null, facts: StatusFacts): boolean {
  const ref = report?.decision_owner;
  const pointed = isTaskPointer(ref) ? facts.tasksById?.get(ref.taskId) : undefined;
  const s = pointed?.user_status;
  // A prompt, a failure or an approval only covers the ask its report still holds.
  return s?.state === 'needs' && !!s.ask && !s.heldAsk && !!s.source && !['prompt', 'error', 'approval'].includes(s.source);
}

/**
 * A step after the derive that took the task's own ask off Needs you (a sign-in held, a fold under
 * another task's same ask, an answer from above, the user's snooze of its ask item) never hides a
 * thread card of the task that still waits on the user: that card is its Needs you then, as the
 * derive makes it for any other non-ask status (user-status.ts taskThreadNeeds). Example: a stale
 * sign-in ask is held as a wait once sign-in works, but a card asking another decision (which color
 * to repaint the shed) must stay in Needs you. Kept from the steps: the subtasks' asks
 * carried up, the fold (sameAsk) and the answer above (answeredFor), which the next derive and the
 * teammates read, and the items and lines. A card asking the very ask the steps took off is that
 * ask, not raised again. The steps never touch a status taken from a card (FOLDABLE_SOURCES).
 */
export function ownThreadStillNeeds(own: UserStatus, derived: UserStatus, input: UserStatusInput, nowMs = Date.now()): UserStatus {
  if (own.state === 'needs' || derived.state !== 'needs' || derived.source === 'thread') return own;
  const card = taskThreadNeeds(own, input);
  if (card === own || askedInWords(card.ask, derived.ask)) return own;
  const due = dueStatus(input.dueDate, nowMs);
  const category = needsCategoryOf(card);
  return {
    ...card,
    ...(own.asks ? { asks: own.asks } : {}),
    ...(own.sameAsk ? { sameAsk: own.sameAsk } : {}),
    ...(own.answeredFor ? { answeredFor: own.answeredFor } : {}),
    ...(own.actions ? { actions: own.actions } : {}),
    ...(own.lines ? { lines: own.lines } : {}),
    ...(due ? { due } : {}),
    ...(category ? { category } : {}),
  };
}

/** `ids` and every ancestor of each, stopping at a cycle. */
function withAncestors(ids: ReadonlySet<string>, tasks: readonly Task[]): Set<string> {
  const byId = tasksByIdOf(tasks);
  const out = new Set(ids);
  for (const id of ids) {
    let parent = byId.get(id)?.parent_task_id;
    while (parent && !out.has(parent)) { out.add(parent); parent = byId.get(parent)?.parent_task_id; }
  }
  return out;
}

/**
 * Children before parents, once each, even when imported data contains a cycle: the tasks with no child
 * here first, then those whose children all came, level by level. A leader waits for its workers'
 * writes (derivePass), so with a level together the pass stops for them once a level, not once a leader.
 */
function childrenFirst(tasks: readonly Task[], children: ChildrenOf): Task[] {
  const wanted = new Set(tasks.map((t) => t.id));
  const level = new Map<string, number>();
  const visit = (t: Task): number => {
    const known = level.get(t.id);
    if (known !== undefined) return known;
    level.set(t.id, 0); // Met again below itself: a cycle ends here.
    let at = 0;
    for (const c of children.get(t.id) ?? []) if (wanted.has(c.id)) at = Math.max(at, visit(c) + 1);
    level.set(t.id, at);
    return at;
  };
  for (const t of tasks) visit(t);
  const placed = new Set<string>();
  return tasks.filter((t) => !placed.has(t.id) && placed.add(t.id)).sort((a, b) => level.get(a.id)! - level.get(b.id)!);
}

/**
 * Derive and store the status of the given open tasks (all of them when `ids` is null).
 * Returns how many changed. A finished task is never written: every reader reads COMPLETE
 * as Done first, and a write to a COMPLETE row would announce it as completed again
 * (updateTaskRaw names the event by the phase), waking every completion listener.
 */
/** How long a write that answers a caller (brief_write, an action snooze) waits for the status pass
 *  it starts; the pass runs on past it. A pass on a busy Mac took 2 to 18 s (2026-11-20). */
export const STATUS_ANSWER_WAIT_MS = 2_000;

export async function syncUserStatuses(
  ids: ReadonlySet<string> | null, nowMs = Date.now(),
  /** How the tasks a change reaches next (its leader, a node linked to it, a same ask) are queued:
   *  the lane this pass ran in, so a hand's change stays fast for every hop. */
  follow: (id: string) => void = mark,
): Promise<number> {
  // The one writer of a task's user status, where the boot policy says statuses are written (the
  // leader): a replica stores none of its own (a host's copy reads only; the companion's would be a
  // second copy that disagrees), it derives for its readers instead (deriveUserStatuses).
  if (!bootPolicy('user-status')) return 0;
  const pass = ++passSeq;
  const leftTo = new Set<number>();
  let ended!: () => void;
  passes.set(pass, new Promise<void>((r) => { ended = r; }));
  try {
    // One read (read-scope.ts): each threads file and config.yaml the pass reads is asked about once in it.
    return await meteredWork('status pass', () => withReadScope(() => derivePass(pass, ids, nowMs, follow, leftTo)));
  } finally {
    // A task this pass left to a later one is written by that one: this pass returns only once it
    // has (a later pass never waits on an earlier one, so the waits never form a cycle). It counts as
    // ended only then, so a pass that left a task to this one waits for whoever this one left it to.
    try {
      await Promise.all([...leftTo].map((p) => passes.get(p)).filter((p) => p !== undefined));
    } finally {
      passes.delete(pass);
      ended();
    }
  }
}

/** What one pass derives from: every task, the ones it derives, and their facts read once. */
interface PassInputs {
  /** Every task as the pass sees it (its copies in place of their rows). */
  everything: ReadonlyMap<string, Task>; targets: Task[]; facts: StatusFacts; childrenOf: ChildrenOf;
  ms: { t0: number; t1: number; t2: number; t2b: number; t3: number };
}

/** Read what a pass derives `ids` (null: every open task) from; null when none is open. */
async function readPass(ids: ReadonlySet<string> | null): Promise<PassInputs | null> {
  const { taskStoreSnapshot } = await import('./task-manager.js');
  const t0 = Date.now();
  // The store's own rows (a write replaces a row, never edits it), as the one frozen list every pass of
  // this generation of the store shares: what is worked out from the whole board is then worked out
  // once, not per pass (board-status-facts.ts, task-tree-index.ts treeIndexOf). A copy of the whole board
  // per pass was about 480 copies of 8k tasks in ten minutes after a restart (2026-11-24, the
  // taskCopiesBy note), and its indexes rebuilt per pass were most of the rest (2026-12-05).
  const board = await taskStoreSnapshot();
  const { getConfig } = await import('./config-manager.js');
  const followWorkers = experimentalEnabled((await getConfig({ view: true })).experimental, 'leader_status_follows_workers');
  // While the experiment is on, a changed task's open ancestors are derived in the same pass,
  // children first (childrenFirst below), so a nested change reaches the top in one pass.
  const wanted = ids && followWorkers ? withAncestors(ids, board) : ids;
  const rows = board.filter((t) => (wanted ? wanted.has(t.id) : true) && openLeader(t));
  if (!rows.length) return null;
  // Only that experiment writes onto a task during the pass (a parent reads the status its worker was
  // just given): its pass copies the tasks it derives, and every read of the pass sees the copies
  // (PassOverlay). With it off the pass derives the rows themselves.
  const overlay: PassOverlay = followWorkers ? new Map(rows.map((t) => [t.id, { ...t }] as const)) : new Map();
  const targets = followWorkers ? rows.map((t) => overlay.get(t.id)!) : rows;
  const t1 = Date.now();
  const facts = await readStatusFacts(targets, boardIdsOf(board), followWorkers, board);
  const t2 = Date.now();
  completeStatusFacts(facts, board, { snapshot: true, overlay });
  const t2b = Date.now();
  await readFoldEvidence(facts, targets);
  const t3 = Date.now();
  return { everything: facts.tasksById!, targets, facts, childrenOf: childrenInPass(tasksByParentOf(board), overlay), ms: { t0, t1, t2, t2b, t3 } };
}

/**
 * The status each of these open tasks has now, derived exactly as a pass derives it and written
 * nowhere: what a replica shows its readers for the tasks whose facts it holds newer than the
 * leader's stored copy (replica/away-status.ts; the plan's one source of the user status). A
 * finished task is not in the answer (it reads Done).
 */
export async function deriveUserStatuses(ids: ReadonlySet<string>, nowMs = Date.now()): Promise<Map<string, UserStatus>> {
  const out = new Map<string, UserStatus>();
  if (!ids.size) return out;
  const inputs = await readPass(ids);
  if (!inputs) return out;
  for (const task of inputs.targets) {
    if (ids.has(task.id)) out.set(task.id, statusOf(task, inputs.facts, inputs.childrenOf, nowMs).status);
  }
  return out;
}

/** One open task's status input as a pass builds it, with what the status reads beside it. */
export interface TaskStatusInputs {
  task: Task;
  input: UserStatusInput;
  /** Its sessions (the slot, its history, and any linked to it). */
  sessions: readonly string[];
  /** Its live action items: prompts, approvals, open decision letters (actionItemsOf). */
  actions: number;
  /** Its subtasks that are not COMPLETE. */
  openChildren: number;
}

/**
 * The status input of each of these open tasks, read exactly as a pass reads it and written nowhere:
 * what the importer's idle sweep reads to tell what still holds a finished-looking program run open
 * (sessions/program-run-holds.ts). A task that is not open is not in the answer.
 */
export async function statusInputsOf(ids: ReadonlySet<string>, nowMs = Date.now()): Promise<Map<string, TaskStatusInputs>> {
  const out = new Map<string, TaskStatusInputs>();
  if (!ids.size) return out;
  const inputs = await readPass(ids);
  if (!inputs) return out;
  for (const task of inputs.targets) {
    if (!ids.has(task.id)) continue;
    let openChildren = 0;
    for (const t of inputs.everything.values()) if (t.parent_task_id === task.id && t.phase !== 'COMPLETE') openChildren++;
    out.set(task.id, {
      task, input: statusInputOf(task, inputs.facts, nowMs), sessions: inputs.facts.sessionsOf.get(task.id) ?? [],
      actions: actionItemsOf(task, inputs.facts).length, openChildren,
    });
  }
  return out;
}

/**
 * A fresh claim of its own work that nothing wakes (user-status.ts claimsWorkNothingWakes, on this
 * pass's own facts): Walnut tells the session (sessions/nothing-wakes.ts), once the rule still holds
 * on the task's triggers read again now (nothingWakesNow), since a pass's routine facts are kept
 * between passes. Only where the status is derived (`live`: the leader, boot-policy.ts 'user-status'), so a
 * host-run session is told once.
 */
function noteIfNothingWakes(task: Task, input: UserStatusInput, facts: StatusFacts, nowMs: number): void {
  const report = workReportOf(input.report);
  // Not an imported task the importer still owns: a send to its session adopts it or takes it over (adoptOnInput).
  if (!live || !report || isExternalImportTask(task) || !reportIsCurrent(input) || !claimsWorkNothingWakes(input, report, nowMs)) return;
  const sid = (typeof report.session_id === 'string' && report.session_id.trim()) || task.session_id;
  if (!sid) return;
  const own = ownSessionsOf(task, facts);
  const workEndedMs = workEndedOf(own);
  const sessions = noteSessionsOf(task, own.map(([id]) => id), sid);
  void noteNothingWakes(task.id, sid, report, () => nothingWakesNow(task, input, workEndedMs, Date.now(), sessions));
}

/**
 * Who waits behind a task (board-status-facts.ts waitsBehind) as the pass sees it at each write: the board's index as the pass
 * began (board-status-facts.ts sameAskFollowers), with each status this pass wrote onto its copy (the
 * experiment on) moved to where it now points. The same tasks a walk of every task in the pass would
 * find at that write, without the walk per written status. Exported for tests.
 */
export function sameAskFollowersOf(facts: Pick<StatusFacts, 'sameAskFollowers'>): { of: (holder: string) => string[]; moved: (written: Task) => void } {
  const base = facts.sameAskFollowers ?? new Map<string, readonly string[]>();
  const moved = new Map<string, string | undefined>();
  return {
    of: (holder) => {
      const listed = base.get(holder) ?? [];
      if (!moved.size) return [...listed];
      return [...listed.filter((id) => !moved.has(id)), ...[...moved].flatMap(([id, to]) => (to === holder ? [id] : []))];
    },
    moved: (written) => { moved.set(written.id, waitsBehind(written)); },
  };
}

/**
 * The longest a pass derives on the loop before it lets the loop go for a turn. Before chunked writes a
 * pass let it go at each changed task's write and never between unchanged ones (a pass with no change
 * derived every target in one stretch); now the derivation, which reads only the pass's snapshot and
 * its own copies, lets it go by time.
 */
const DERIVE_TURN_MS = 8;
let deriveNow = (): number => performance.now();
let deriveYield = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));

/** Its ask is on it, or folded under another's: what the other tasks' folds read of a status (same-ask.ts). */
const carriesAsk = (s: UserStatus | undefined): boolean => !!s && (s.state === 'needs' || !!s.ask || !!s.sameAsk);

async function derivePass(
  pass: number, ids: ReadonlySet<string> | null, nowMs: number, follow: (id: string) => void,
  /** The later passes this one left a task to. */
  leftTo: Set<number>,
): Promise<number> {
  const { updateTaskRaw, updateTasksRaw } = await import('./task-manager.js');
  const inputs = await readPass(ids);
  if (!inputs) return 0;
  const { targets, facts, childrenOf, ms: { t0, t1, t2, t2b, t3 } } = inputs;
  let changed = 0;
  /** Written rows whose follow-ups a newer write of the same row took over (updateTasksRaw). */
  let followUpsLeft = 0;
  const toClose: { task: Task; status: UserStatus }[] = [];
  const ordered = facts.followWorkers ? childrenFirst(targets, childrenOf) : targets;
  // Completed while its facts were read: it reads Done, and the write would announce it again. A later
  // pass that claimed it while this write waited for the lock has derived it from newer facts.
  const shouldUpdate = (taskId: string) => (cur: Readonly<Task>) => cur.phase !== 'COMPLETE' && cur.status !== 'done' && (derivedBy.get(taskId) ?? 0) <= pass;
  // A later pass claimed it while this write waited (shouldUpdate refused it): that pass writes it, and
  // this one returns only once it has, like a task it skipped.
  const leftIfClaimed = (taskId: string) => { const claimed = derivedBy.get(taskId) ?? 0; if (claimed > pass) leftTo.add(claimed); };
  const skipped = (taskId: string, err: unknown) => log.task.debug('user-status: write skipped', { taskId, error: errText(err) });
  const followers = sameAskFollowersOf(facts);
  /** A written status's follow-ups, in the pass's order, each after its own write's events. */
  const followUp = (task: Task, prior: UserStatus | undefined, next: UserStatus) => {
    ownerThreadsChanged(task.id, follow);
    // Its ask, newly shown, goes on its thread when no thread holds it yet (org/thread-report-ask.ts).
    // ask_threads: one that stopped asking too, so the thread opened for it closes (org/ask-threads.ts).
    // A reopened task's first status too: what its report asked before the close is gone (ask-taken-report.ts reportAfterReopen), so its places go.
    // And one whose question he ended, on its report or in what a refused close holds: it was over before the task had read his answer, and the
    // card opened for it closes once it has.
    if (next.state === 'needs' || next.actions?.length || (askThreadsNow() && (prior?.state === 'needs' || (!prior && !!task.reopens) || !!task.status_report?.last_ask?.over?.asked || !!task.result_report?.owed?.ended?.length) && !task.org_role)) {
      void import('./org/thread-report-ask.js').then((m) => m.keepAskOnThread({ ...task, user_status: next })).catch(() => {});
    }
    // One that keeps no cards (keepAskOnThread leaves it at once) asks again what waited beside its last question.
    if (noCardAsks(task).length) void import('./org/ask-taken.js').then((m) => m.askAgainIfCardLeft(task)).catch(() => {});
    // A letter or a Board choice its close left him, once over, leaves the hold (sessions/hold-places.ts).
    if (openOwed(task.result_report)) void import('./sessions/hold-places.js').then((m) => m.endHeldPlaces(task.id)).catch(() => {});
    // Its leader carries its questions (rollUpAsks): re-derived in the next pass, one level each.
    if (task.parent_task_id) follow(task.parent_task_id);
    // The tasks whose same ask waits on it (same-ask.ts) read its new status in the next pass.
    for (const id of followers.of(task.id)) follow(id);
    // A task that pointed at a card is told what he wrote there, stopped or not, once (sessions/card-answered.ts).
    const pointed = task.status_report?.decision_owner, fold = foldKept(next, task.status_report?.ask);
    // Its own fold: one behind another team's card keeps no word of it (decision-owner.ts otherTeamCard), so foldKept has none.
    const there = foldOf(next);
    if (there?.answered && pointed?.thread && pointed.taskId === there.id) {
      if (!pointed.told_at) void import('./sessions/card-answered.js').then((m) => m.tellCardAnswered(task.id)).catch(() => {});
    } else if (pointed?.letter) {
      // One that left it to a letter, how that letter ended (sessions/letter-answered.ts).
      if (!pointed.told_at && (next.state === 'needs' || next.sameAsk?.answered)) void import('./sessions/letter-answered.js').then((m) => m.tellLetterEnded(task.id)).catch(() => {});
    } else if (fold?.answered && fold.team && !foldOf(prior)?.answered) {
      // A teammate folded under another whose ask was just answered there is told once.
      void import('./sessions/ask-answer.js').then((m) => m.tellFoldAnswered(task, fold)).catch(() => {});
    }
    // One whose card was the sign-in card is told as if it had named the letter, once that card is over.
    if (pointed?.thread && !pointed.told_at && next.state === 'needs') void import('./sessions/letter-answered.js').then((m) => m.tellLetterEnded(task.id)).catch(() => {});
    // Into Needs you: the line `walnut-logs.sh flips` pairs with the phase moves.
    if (next.state === 'needs' && prior?.state !== 'needs') {
      log.task.info('user-status: now needs you', { taskId: task.id, source: next.source });
    }
  };
  /** A status was stored: with the experiment on, the tasks above it read it from the pass's own copy. Returns the one before. */
  const landed = (task: Task, next: UserStatus): UserStatus | undefined => {
    const prior = task.user_status;
    if (facts.followWorkers) { task.user_status = next; followers.moved(task); }
    return prior;
  };
  /** One status written alone (updateTaskRaw), as a chunk that failed writes them. */
  const writeOne = async (task: Task, next: UserStatus): Promise<'written' | 'refused' | 'failed'> => {
    let result: 'written' | 'refused' | 'failed';
    try {
      const res = await updateTaskRaw(task.id, { user_status: next }, { emitEvent: true, source: OWN_SOURCE, shouldUpdate: shouldUpdate(task.id) });
      result = res.changed ? 'written' : 'refused';
    } catch (err) {
      skipped(task.id, err);
      result = 'failed';
    }
    leftIfClaimed(task.id);
    return result;
  };
  /**
   * What a task's derivation decides: the status it stores now, or null (unchanged, held, left to a
   * later pass), and the routine run close it found, taken only once the whole derivation succeeded.
   */
  const decide = (task: Task): { next: UserStatus | null; asks: boolean; close?: { task: Task; status: UserStatus } } => {
    const { input, status: next, own } = statusOf(task, facts, childrenOf, nowMs);
    const asks = carriesAsk(next);
    const settlesAt = handBackSettlesAt(task, next, nowMs, !!input.hasSession);
    // A routine run that ended with nothing for the user closes itself (routines/run-close.ts).
    // A candidate here (a triage run's `turn` too); closeRoutineRun decides with the triage check.
    // Judged on the task's own status: the worker rule only changes what is shown.
    const close = settlesAt === null && routineRunToClose(task, own ?? next, true) ? { task, status: own ?? next } : undefined;
    // A pass that began later has derived it from newer facts (the fast lane beside a whole
    // pass): this one's answer is the older, and writing it would put a stale status back.
    const later = derivedBy.get(task.id) ?? 0;
    if (later > pass) { leftTo.add(later); return { next: null, asks, close }; }
    derivedBy.set(task.id, pass);
    noteIfNothingWakes(task, input, facts, nowMs);
    const snoozeEnds = snoozeEndsSoon(next, nowMs);
    if (snoozeEnds !== null) recheckAt(snoozeTimers, task.id, snoozeEnds, markNow);
    if (sameStatus(task.user_status, next)) return { next: null, asks, close };
    if (settlesAt !== null) {
      if (!settleTimers.has(task.id)) log.task.info('user-status: hand-back held', { taskId: task.id, untilMs: settlesAt });
      recheckAt(settleTimers, task.id, settlesAt, mark);
      return { next: null, asks, close };
    }
    return { next, asks, close };
  };
  /** Tasks whose derivation threw: each skipped alone, the rest of the pass derived and written. */
  const notDerived: { taskId: string; error: unknown }[] = [];
  /** Null: its derivation threw, noted. */
  const tryDecide = (task: Task): ReturnType<typeof decide> | null => {
    try { return decide(task); } catch (error) { notDerived.push({ taskId: task.id, error }); return null; }
  };
  /** The derived statuses still to write, in the pass's order. */
  let toWrite: { task: Task; next: UserStatus }[] = [];
  /** With the experiment on, every task above one of `toWrite`: derived only once those rows are written or refused. */
  const above = new Set<string>();
  /** The store's lock did not come in time: this pass writes nothing more. */
  let lockLost = false;
  /**
   * Write what waits in `toWrite`, in chunks of one write lock and one transaction each (task-manager.ts
   * updateTasksRaw), in the pass's order, each written row's follow-ups after the chunk's events.
   */
  const writeWaiting = async (): Promise<void> => {
    const rows = toWrite;
    toWrite = [];
    above.clear();
    if (lockLost) { for (const { task } of rows) { leftIfClaimed(task.id); follow(task.id); } return; }
    for (let i = 0; i < rows.length; i += STATUS_WRITE_CHUNK) {
      const chunk = rows.slice(i, i + STATUS_WRITE_CHUNK);
      if (holdWrite) for (const { task } of chunk) await holdWrite(task.id, pass);
      let outcomes: Awaited<ReturnType<typeof updateTasksRaw>>;
      try {
        outcomes = await updateTasksRaw(
          chunk.map(({ task, next }) => ({ id: task.id, patch: { user_status: next }, shouldUpdate: shouldUpdate(task.id) })),
          { emitEvent: true, source: OWN_SOURCE },
          (_row, at) => { const { task, next } = chunk[at]!; followUp(task, landed(task, next), next); },
        );
      } catch (err) {
        // Another process held the cross-process lock past its wait (file-lock.ts): nothing of the chunk
        // ran, and each chunk after it, or a row at a time, would wait that long again. This chunk's
        // rows and every row still to write go to the next pass.
        if (err instanceof FileLockTimeoutError) {
          lockLost = true;
          const left = rows.slice(i);
          for (const { task } of left) { skipped(task.id, err); leftIfClaimed(task.id); follow(task.id); }
          log.task.warn('user-status: a chunk could not take the task store\'s lock in time, the pass\'s rows left to the next pass', { rows: left.length, error: errText(err) });
          return;
        }
        // Rolled back whole (a statement, the store): its rows written one at a time, as before chunks,
        // so a row that cannot be written loses only its own status.
        let failed = 0;
        for (const { task, next } of chunk) {
          const result = await writeOne(task, next);
          if (result === 'written') { changed += 1; followUp(task, landed(task, next), next); } else if (result === 'failed') failed += 1;
        }
        log.task.warn('user-status: a chunk write failed, its rows written one at a time', { rows: chunk.length, failed, error: errText(err) });
        continue;
      }
      for (const [at, { task, next }] of chunk.entries()) {
        const outcome = outcomes[at]!;
        if (outcome.changed) { changed += 1; if (!outcome.followedUp) { landed(task, next); followUpsLeft += 1; } }
        else if (outcome.error !== undefined) skipped(task.id, outcome.error);
        leftIfClaimed(task.id);
      }
    }
  };
  let turnBegan = deriveNow();
  // The wait for the lock and the write are not derivation: the next task's turn starts after them.
  const writeNow = async (): Promise<void> => { await writeWaiting(); turnBegan = deriveNow(); };
  for (const [n, task] of ordered.entries()) {
    // With the experiment on, a task reads the statuses its workers were given: each of those writes is
    // accepted or refused before it is derived. Off, no task of the pass reads another's write.
    // A task that asks him also reads which teammates ask (same-ask.ts: one question, one asker), so when one
    // of the rows still to write held an ask, they are written first and it is derived once more: else it
    // would stay folded under a question its teammate no longer asks.
    if (above.has(task.id)) await writeNow();
    else if (n > 0 && deriveNow() - turnBegan >= DERIVE_TURN_MS) { await deriveYield(); turnBegan = deriveNow(); }
    let decided = tryDecide(task);
    if (decided?.asks && facts.followWorkers && toWrite.some((w) => carriesAsk(w.task.user_status))) {
      await writeNow();
      decided = tryDecide(task);
    }
    if (!decided) continue;
    if (decided.close) toClose.push(decided.close);
    if (!decided.next) continue;
    toWrite.push({ task, next: decided.next });
    if (!facts.followWorkers) continue;
    for (let up = task.parent_task_id; up && !above.has(up); up = facts.tasksById?.get(up)?.parent_task_id) above.add(up);
    if (toWrite.length >= STATUS_WRITE_CHUNK) await writeNow();
  }
  if (notDerived.length) {
    log.task.warn('user-status: tasks whose status could not be derived were skipped', {
      count: notDerived.length, firstTaskId: notDerived[0]!.taskId, error: errText(notDerived[0]!.error),
    });
  }
  await writeWaiting();
  if (followUpsLeft) log.task.debug('user-status: follow-ups left to a newer write of the row', { count: followUpsLeft });
  // After the pass, never inside it: a close is a phase write that marks the task again.
  if (toClose.length) {
    const { closeRoutineRun } = await import('./routines/run-close.js');
    for (const c of toClose) await closeRoutineRun(c.task, c.status);
  }
  const totalMs = Date.now() - t0;
  if (totalMs >= SLOW_PASS_MS) {
    log.task.info('user-status: slow pass', {
      scope: ids ? ids.size : 'all', targets: targets.length, changed, ...(followUpsLeft ? { followUpsLeft } : {}), ...(notDerived.length ? { notDerived: notDerived.length } : {}),
      listMs: t1 - t0, factsMs: t2 - t1, completeMs: t2b - t2, evidenceMs: t3 - t2b, deriveWriteMs: Date.now() - t3, totalMs,
      // The sources that took 50 ms or more, heaviest first.
      readMs: Object.fromEntries(Object.entries(facts.readMs ?? {}).filter(([, ms]) => ms >= 50).sort((a, b) => b[1] - a[1]).map(([k, ms]) => [k, Math.round(ms)])),
    });
  }
  return changed;
}

/**
 * While the loop is full (the event-loop monitor's p99 over its last 5 s window at least
 * LOOP_FULL_P99_MS), the ordinary lane rests after a pass as long as that pass ran, at most
 * ORDINARY_REST_MAX_MS, before the next: its passes ran back to back on a loaded Mac, each one's
 * own writes marking the next (2026-12-14, 57 passes over 1 s in four minutes). The fast lane (a
 * hand's change) keeps its own rest; the minute sweep still runs every SWEEP_MS.
 */
const LOOP_FULL_P99_MS = 250;
const ORDINARY_REST_MAX_MS = 10_000;
let ordinaryRestUntil = 0;
const loopFull = (): boolean => (eventLoopP99Ms() ?? 0) >= LOOP_FULL_P99_MS;

function schedule(): void {
  if (!live || timer) return;
  timer = setTimeout(() => {
    timer = null;
    void runPass();
  }, Math.max(DEBOUNCE_MS, ordinaryRestUntil - Date.now()));
  timer.unref?.();
}

async function runPass(): Promise<void> {
  if (running) { schedule(); return; }
  const ids = all ? null : dirty;
  all = false;
  dirty = new Set();
  if (ids && !ids.size) return;
  const began = Date.now();
  running = syncUserStatuses(ids)
    .then((n) => { if (n) log.task.debug('user-status: statuses updated', { changed: n, scope: ids ? ids.size : 'all' }); })
    .catch((err) => log.task.warn('user-status: pass failed', { error: errText(err) }))
    .finally(() => {
      running = null;
      const now = Date.now();
      ordinaryRestUntil = loopFull() ? now + Math.min(now - began, ORDINARY_REST_MAX_MS) : 0;
    });
  await running;
}

function mark(taskId: unknown): void {
  if (typeof taskId !== 'string' || !taskId) return;
  dirty.add(taskId);
  schedule();
}

let fastRestUntil = 0;
/** The longest the fast lane rests after a pass, however long that pass ran. */
const FAST_REST_MAX_MS = 1_000;

/** The fast lane (FAST_MS): a hand's change, derived at once and beside any pass that is running. */
function markNow(taskId: unknown): void {
  if (typeof taskId !== 'string' || !taskId) return;
  fast.add(taskId);
  scheduleFast();
}

function scheduleFast(): void {
  if (!live || fastTimer) return;
  // It rests as long as its last pass ran, so a stream of API writes (agents' ops are the API
  // too) never keeps it running back to back beside the ordinary lane.
  fastTimer = setTimeout(() => {
    fastTimer = null;
    void runFastPass();
  }, Math.max(FAST_MS, fastRestUntil - Date.now()));
  fastTimer.unref?.();
}

async function runFastPass(): Promise<void> {
  // One fast pass at a time: marks made meanwhile wait for it and run right after.
  if (fastRunning) { await fastRunning; if (fast.size) scheduleFast(); return; }
  const ids = fast;
  fast = new Set();
  if (!ids.size) return;
  const began = Date.now();
  fastRunning = syncUserStatuses(ids, began, markNow)
    .then((n) => { if (n) log.task.debug('user-status: statuses updated', { changed: n, scope: ids.size, lane: 'fast' }); })
    .catch((err) => {
      // Never lost: the ordinary lane derives them at its next pass.
      for (const id of ids) mark(id);
      log.task.warn('user-status: fast pass failed', { error: errText(err) });
    })
    .finally(() => {
      fastRunning = null;
      const now = Date.now();
      fastRestUntil = now + Math.min(now - began, FAST_REST_MAX_MS);
      if (fast.size) scheduleFast();
    });
  await fastRunning;
}

/** A session event names its session, not its task (the status snapshot has no taskId): look it up. */
function markSession(sessionId: unknown, lane: (taskId: unknown) => void = mark): void {
  if (typeof sessionId !== 'string' || !sessionId) { markAll(); return; }
  import('./session-tracker.js')
    .then(({ getSessionByClaudeId }) => getSessionByClaudeId(sessionId))
    .then((rec) => { if (rec?.taskId) lane(rec.taskId); else markAll(); })
    .catch(() => markAll());
}

/** A session event whose status no later write of the turn corrects: a turn that runs now, a
 *  prompt opened or answered, a session started (onEvent's fast lane). */
export function sessionMovesNow(name: string, d: Record<string, any>): boolean {
  if (name === EventNames.SESSION_PERMISSION_REQUEST || name === EventNames.SESSION_PERMISSION_RESOLVED || name === EventNames.SESSION_STARTED) return true;
  return name === EventNames.SESSION_STATUS_CHANGED && (d.process_status ?? d.status?.process_status) === 'running';
}

/** Each host's link as the last host:status frame said it (up or not), so only a change re-derives. */
const hostUp = new Map<string, boolean>();

function markAll(): void {
  all = true;
  schedule();
}

/** The experiment's value as of the last config change seen (undefined: none seen yet). */
let followWorkersSeen: boolean | undefined;
let popUpSeen: boolean | undefined;
let threadsSeen: boolean | undefined;
/** The experiment threads (Threads as a whole) as this sync last read it. */
let threadsOnSeen: boolean | undefined;
let lettersAsThreadsSeen: boolean | undefined;
let oneCardSeen: boolean | undefined;
let briefOffSeen: boolean | undefined;
let askThreadsSeen: boolean | undefined;
let choiceReadsSeen: boolean | undefined;

/**
 * threads_holding_ack as this config read says (org/holding-ack-switch.ts), after the reply-is-card
 * switches it needs are set: the moment it came on is kept, recorded when it is in force with none, and
 * taken off when it is not (never from a fallback config, which is no reading, nor on a replica). A move of what is in
 * force, or of the moment, changes what every card counts.
 */
export async function syncHoldingAck(m: typeof import('./org/holding-ack-switch.js'), config: { experimental_on?: Record<string, unknown> }, flags: Parameters<typeof experimentalEnabled>[0], was: string | undefined, fallback: boolean): Promise<void> {
  // A fallback config (config.yaml unreadable) is no reading: what was in force and its moment stay.
  if (fallback) return;
  const on = experimentalEnabled(flags, m.HOLDING_ACK_ID);
  const boxed = experimentalEnabled(flags, 'threads_card_boxes');
  // Set once, with its moment: set without it first, the switch epoch moved twice on every config change.
  const moment = m.holdingAckMoment(on && boxed, config.experimental_on?.[m.HOLDING_ACK_ID], new Date().toISOString());
  m.setHoldingAck(on, boxed, moment.since);
  // The moment holding words with real words are read only by his act from: recorded once, never taken off.
  const heldRecorded = config.experimental_on?.[m.HELD_READ_BY_HIM_KEY];
  const held = m.heldReadWrite(m.holdingAckSince(), heldRecorded);
  m.setHeldReadFrom(held ?? heldRecorded);
  // A replica's copy brings the leader's moment (replication/config-allowlist.ts): only the leader records it.
  if ((moment.write !== undefined || held !== undefined) && !(await import('./server-role.js')).isFollower()) {
    const { updateConfig } = await import('./config-manager.js');
    const { emitConfigChanged } = await import('./config-broadcast.js');
    const experimental_on = { ...(moment.write !== undefined ? { [m.HOLDING_ACK_ID]: moment.write } : {}), ...(held !== undefined ? { [m.HELD_READ_BY_HIM_KEY]: held } : {}) } as Record<string, string>;
    await updateConfig({ experimental_on });
    // The page reads the moment with the switch (useExperimental.ts): it follows the server's word.
    emitConfigChanged({ experimental_on }, ['web-ui'], { source: 'holding-ack' });
  }
  if (was !== m.holdingAckSince()) threadsChanged();
}

async function experimentSwitched(): Promise<boolean> {
  const { getConfig, isFallbackConfig } = await import('./config-manager.js');
  const config = await getConfig();
  const flags = config.experimental;
  const now = experimentalEnabled(flags, 'leader_status_follows_workers');
  const moved = followWorkersSeen !== undefined && followWorkersSeen !== now;
  followWorkersSeen = now;
  // Threads for every task (keeps-threads.ts): a switch moves which tasks read their threads here.
  const { setThreadsForEveryTask, setThreadsModes, setThreadsOn } = await import('./org/keeps-threads.js');
  setThreadsModes(experimentalEnabled(flags, 'threads_modes'));
  // Threads as a whole (keeps-threads.ts): off, nobody's threads are read here. Never from a config
  // made up over an unreadable file: read as off, every session would be told its Threads are gone, then back.
  const { readsSwitches } = await import('./config-manager.js');
  let threadsOnMoved = false;
  if (readsSwitches(config)) {
    const threadsOn = experimentalEnabled(flags, 'threads');
    // From on at boot (keeps-threads.ts reads on until told): a first reading of off moves what was derived before it.
    threadsOnMoved = (threadsOnSeen ?? true) !== threadsOn;
    threadsOnSeen = threadsOn;
    setThreadsOn(threadsOn);
    if (threadsOnMoved) threadsChanged();
  }
  // A task's Pure leader switch (org/pure-leader.ts): which tasks read its block and its hint. Never
  // from a fallback config: read as off, every Pure leader would be told its block is gone, then back.
  if (!isFallbackConfig(config)) {
    const { setPureLeaderSwitch } = await import('./org/pure-leader-switch.js');
    setPureLeaderSwitch(experimentalEnabled(flags, 'pure_leader'));
  }
  // The settings a hook is built from (the Codex provider guard among them): read at boot, so a session
  // resumed before any prompt is built gets them too.
  await (await import('./sessions/reply-language-context.js')).refreshReplyLanguage();
  const every = experimentalEnabled(flags, 'task_threads');
  // Its own record of the value (from off at boot): a prompt build may have read the switch first (prompt-inputs.ts).
  const threadsMoved = (threadsSeen ?? false) !== every;
  threadsSeen = every;
  setThreadsForEveryTask(every);
  // Threads pop up (org/thread-popup.ts): a switch moves every node's counts. Its own record of
  // the value, since a route's read of the config sets the shared one too.
  const { setThreadsPopUp } = await import('./org/thread-popup.js');
  const popUp = experimentalEnabled(flags, 'threads_pop_up');
  const popMoved = popUpSeen !== undefined && popUpSeen !== popUp;
  popUpSeen = popUp;
  setThreadsPopUp(popUp);
  if (popMoved) threadsChanged();
  // One card (org/one-card.ts): a task's own ask on its thread moves what its threads count.
  const { setOneCard } = await import('./org/one-card.js');
  const oneCard = experimentalEnabled(flags, 'threads_one_card');
  const oneCardMoved = oneCardSeen !== undefined && oneCardSeen !== oneCard;
  oneCardSeen = oneCard;
  setOneCard(oneCard);
  if (oneCardMoved) threadsChanged();
  // A task's question is a thread (org/ask-threads.ts): a switch moves which tasks' files are read, and every waiting ask is placed in one pass.
  const askThreads = experimentalEnabled(flags, 'ask_threads');
  const askThreadsMoved = askThreadsSeen !== undefined && askThreadsSeen !== askThreads;
  askThreadsSeen = askThreads;
  setAskThreadsSwitch(askThreads);
  if (askThreadsMoved) threadsChanged();
  // Holding words he can read (org/holding-ack-switch.ts): what was in force, read before its switches move.
  const holdingAck = await import('./org/holding-ack-switch.js');
  const holdWas = holdingAck.holdingAckSince();
  // His choice reads the decision's box alone (org/choice-reads-switch.ts): a box it left unread keeps its card listed and counted.
  const choiceReads = experimentalEnabled(flags, 'threads_choice_reads_box');
  const choiceReadsMoved = choiceReadsSeen !== undefined && choiceReadsSeen !== choiceReads;
  choiceReadsSeen = choiceReads;
  (await import('./org/choice-reads-switch.js')).setChoiceReads(choiceReads);
  if (choiceReadsMoved) threadsChanged();
  // Each thread's words open with a line naming it, so its card shows them as written (org/card-stream-switch.ts): read by the prompt.
  (await import('./org/card-stream-switch.js')).setCardStream(experimentalEnabled(flags, 'threads_card_stream'));
  // Holding words he can read get their own Acknowledge, from the moment the switch came on for this
  // install (recorded beside it in config.yaml, experimental_on): a move changes what every card counts.
  await syncHoldingAck(holdingAck, config, flags, holdWas, isFallbackConfig(config));
  // His reply on a decision card ends the decision and is answered before another is asked (org/thread-return.ts): read by every threads write.
  // Only from a real config: one that could not be read is no reading, and would let the old push through.
  if (!isFallbackConfig(config)) (await import('./org/answer-before-ask-switch.js')).setAnswerBeforeAsk(experimentalEnabled(flags, 'threads_answer_before_ask'));
  // A status line's words over a result he has not read (sessions/status-thread-line.ts): read by every line's plan, only from a real config.
  if (!isFallbackConfig(config)) (await import('./sessions/status-thread-line.js')).setLineWordsCurrent(experimentalEnabled(flags, 'threads_line_words_current'));
  // A thread with nothing left for him closes (org/thread-settle.ts): Threads turned on, the standing cards are swept.
  (await import('./org/thread-settle-run.js')).noteThreadsForSettle(experimentalEnabled(flags, 'threads'));
  // A thread whose task is working is drawn in Working (org/thread-at-work.ts): read by the thread-states route.
  (await import('./org/thread-at-work-switch.js')).setAtWorkSwitch(experimentalEnabled(flags, 'threads_working_by_task'));
  // Threads lists that keep still: each line of a task says since when it stands (task-lines.ts withLineSince).
  (await import('./org/thread-feed-switch.js')).setFeedStableSwitch(experimentalEnabled(flags, 'threads_feed_stable'));
  // Each thread's five-status on every threads answer (org/thread-status5-served.ts): read by the threads routes' answer shaper.
  (await import('./org/conversation-status-switch.js')).setConversationStatus(experimentalEnabled(flags, 'threads_conversation_status'));
  // His messages the agent says are one question (org/same-question.ts): read by the line reader and every reading of a thread's requests.
  (await import('./org/request-response-switch.js')).setRequestResponse(experimentalEnabled(flags, 'threads_request_response'));
  (await import('./org/message-reactions-switch.js')).setMessageReactions(experimentalEnabled(flags, 'message_reactions'));
  // The chat's held-notes line (sessions/held-notices-store.ts heldChanged): off, no change is scanned or sent.
  (await import('./sessions/held-notes-switch.js')).setHeldNotesVisible(experimentalEnabled(flags, 'held_notes_visible'));
  // A node closes its own finished thread with its reason (org/thread-node-close.ts): read by every close and its rules.
  (await import('./org/thread-node-close.js')).setNodeCloses(experimentalEnabled(flags, 'threads_node_closes_finished'));
  // A completed task's answered threads close into Done (org/thread-complete-close-run.ts): turned on, the standing cards close.
  (await import('./org/thread-complete-close-run.js')).noteCompleteClosesSwitch(experimentalEnabled(flags, 'threads_complete_task_closes'));
  (await import('./org/thread-one-object-switch.js')).setOneMatterOpen(experimentalEnabled(flags, 'threads_one_matter_open'));
  // Decision letters as threads (human-inbox/letter-threads.ts): a switch moves which letters count.
  const asThreads = experimentalEnabled(flags, 'letters_as_threads');
  const lettersMoved = lettersAsThreadsSeen !== undefined && lettersAsThreadsSeen !== asThreads;
  lettersAsThreadsSeen = asThreads;
  // Which tasks keep Threads moved too: a letter their thread held counts again, or no more.
  if (lettersMoved || (threadsMoved && asThreads)) dropSlow('letters');
  // The Brief off (org/brief-off.ts): a Board choice its thread holds counts there, or on its task again.
  const briefOff = experimentalEnabled(flags, 'brief_off');
  const briefOffMoved = briefOffSeen !== undefined && briefOffSeen !== briefOff;
  briefOffSeen = briefOff;
  setBriefOff(briefOff);
  // Threads under a parent (org/thread-layers.ts): read by the split and the prompt.
  const layers = await import('./org/thread-layers-switch.js');
  layers.setThreadsLayers(experimentalEnabled(flags, 'threads_layers'));
  // His follow-ups join the card they are about (org/thread-followup-joins.ts): the prompt's under= clause and the Stop hold.
  layers.setFollowUpJoins(experimentalEnabled(flags, 'threads_followup_joins'));
  // A tangent a line marks apart leaves for its own card (org/reply-card-apart.ts): the way back out of the matter's thread.
  // Never from a fallback config (its card-line paths read the config themselves; review step 2a r2, R6).
  if (!isFallbackConfig(config)) (await import('./org/reply-card-apart-switch.js')).setApartOwnCard(experimentalEnabled(flags, 'threads_apart_own_card'));
  // A card with an open sub-card under it stays open (org/thread-layers-switch.ts): the settle rules and the branch write.
  layers.setBranchKeepsParent(experimentalEnabled(flags, 'threads_branch_keeps_parent'));
  if (briefOffMoved || (threadsMoved && briefOff)) dropSlow('choices');
  // Every switch above is read now: a view kept over other values (org/node-view.ts) is made again. All of
  // them come from these fields alone (tests/core/experimental-sync.test.ts holds it), so the same fields move none.
  switchesReadFrom(JSON.stringify([flags ?? null, config.experimental_on ?? null, isFallbackConfig(config), readsSwitches(config)]));
  return moved || threadsMoved || threadsOnMoved || popMoved || lettersMoved || oneCardMoved || briefOffMoved || askThreadsMoved;
}

/**
 * A host's facts read back long after they happened (a leader that was away, BusEvent.late): the
 * whole backlog's tasks are derived once, after it has gone quiet, in the ordinary lane; never the
 * fast lane, and never once per fact (session-channel/late-gather.ts).
 */
const lateTasks = createLateGather((ids) => { for (const id of ids) mark(id); });
const markLate = (taskId: unknown): void => { if (typeof taskId === 'string') lateTasks.add(taskId); };

function onEvent(event: { name: string; data: unknown; source?: string; late?: true }): void {
  // Its own writes, and the activity stamp a session writes on every event, move nothing here.
  if (event.source === OWN_SOURCE || event.source === 'session-touch') return;
  const d = (event.data ?? {}) as Record<string, any>;
  switch (event.name) {
    case EventNames.TASK_CREATED:
    case EventNames.TASK_UPDATED:
    case EventNames.TASK_COMPLETED: {
      // A write through the API is a hand's (a person's click, an agent's op): the fast lane.
      const lane = event.source && FAST_SOURCES.has(event.source) ? markNow : mark;
      lane(d.task?.id);
      // A finished or moved subtask's question leaves its leader's list (rollUpAsks); the event
      // names only the new parent, so a former one drops it at the minute sweep.
      lane(d.task?.parent_task_id);
      // Thread ask pointers depend on linked task decisions, not only thread-file writes.
      if (typeof d.task?.id === 'string') ownerThreadsChanged(d.task.id, lane);
      // Its cards go out of his sight or come back with its Threads, and its own status may not move: who waits behind one reads it again.
      if (typeof d.task?.id === 'string') for (const id of foldedUnder.get(d.task.id) ?? []) lane(id);
      // letters_as_threads: a task whose thread holds a letter stopped keeping Threads or finished: the letter counts again.
      if (typeof d.task?.id === 'string' && lettersAsThreadsNow() && holdsLettersNow(d.task.id)) dropSlow('letters');
      return;
    }
    case EventNames.CONFIG_CHANGED:
      // Every status is derived again only when the experiment was switched (worker-status.ts).
      void experimentSwitched().then((moved) => { if (moved) markAll(); }).catch(() => {});
      return;
    case EventNames.HOST_STATUS: {
      // A host's link went down or came back: its tasks read Waiting on it, or no longer.
      const host = typeof d.host === 'string' ? d.host : '';
      const up = d.connected === true;
      if (!host || hostUp.get(host) === up) return;
      hostUp.set(host, up);
      markAll();
      return;
    }
    case EventNames.SESSION_STATUS_CHANGED:
    case EventNames.SESSION_PERMISSION_REQUEST:
    case EventNames.SESSION_PERMISSION_RESOLVED:
    case EventNames.SESSION_ENDED:
    case EventNames.SESSION_STARTED:
    case EventNames.SESSION_USAGE_LIMIT:
    {
      // A turn that starts (an answer the user gave reaching its session) or a prompt that opens or
      // is answered: the fast lane, for its task alone. A page predicts Working for an answer on its
      // way and holds that until this lands (OrgPage answers.start); behind the debounce and a pass
      // of every task it lapsed first (2026-11-19: the row went back to Needs you, then to Working).
      // A running turn reads Working whatever the phase, so nothing later corrects it. A turn that
      // ends keeps the debounce: its report and phase write follow it and fold into one pass.
      // Status events come only on a change, and the lane rests as long as its last pass ran.
      const lane = event.late ? markLate : sessionMovesNow(event.name, d) ? markNow : mark;
      if (d.taskId) lane(d.taskId); else markSession(d.sessionId, lane);
      return;
    }
    case APPROVAL_CHANGED: {
      // Its asking task gains or loses an Action needed item.
      dropSlow('approvals');
      const tid = d.approval?.requester?.taskId;
      if (typeof tid === 'string') mark(tid); else markAll();
      return;
    }
    case EventNames.HUMAN_INBOX_LETTER:
    case LETTER_ANSWERED:
    case LETTER_STATE:
      // A pin moves no status.
      if (event.name === LETTER_STATE && d.field === 'pinned') return;
      dropSlow('letters');
      // Answered, read or archived by hand: its sender's task alone, now. An event that names
      // no task (an older emitter, a plugin's letter) is a whole pass.
      if (typeof d.taskId === 'string' && d.taskId) markNow(d.taskId); else markAll();
      // The tasks that left their decision to it (sessions/letter-pointer.ts).
      if (typeof d.letterId === 'string') {
        for (const id of foldedUnder.get(d.letterId) ?? []) markNow(id);
        const { letterId } = d;
        void import('./sessions/letter-answered.js').then((m) => m.tellHisAnswers(letterId)).catch(() => {});
      }
      return;
    // A Board or a trigger can name any task of a team: a whole pass, still one read per store.
    case EventNames.BOARD_CHANGED:
      // Only a page write, an answer or a delete moves a choice; threads, marks and cards never do.
      if (d.kind && !['html', 'choice', 'deleted'].includes(d.kind)) return;
      if (typeof d.taskId === 'string') boardChoices.delete(d.taskId); else boardChoices.clear();
      dropSlow('choices');
      markAll();
      return;
    // A node's Threads moved: its own status (a thread waiting on the user is its Needs you).
    case EventNames.ORG_THREADS_CHANGED:
      // A turn's marks only (lib/threads-change.ts) move no status.
      if (marksOnly(d)) return;
      // Acted on by hand (the Org page, the phone, a node's own op): the fast lane, its dot moves now.
      // (threads_pop_up: the nodes above a task hear its change as their own: org/thread-reply.ts.)
      if (typeof d.taskId === 'string') { threadsChanged(d.taskId); markNow(d.taskId); } else { threadsChanged(); markAll(); }
      // A completed task has no pass: a card opened for its question closes once what he has not read is gone.
      if (typeof d.taskId === 'string') void import('./org/thread-report-ask.js').then((m) => m.endAskCardsOfCompleted(d.taskId as string)).catch(() => {});
      // A node whose thread names that task may list its result (org/thread-subject-pairs.ts carried).
      if (typeof d.taskId === 'string' && popUpNow()) ownerThreadsChanged(d.taskId, mark);
      // A fold under a decision its thread carries reads that thread (org/thread-held-decision.ts).
      // A pointer to a card reads that card whatever the experiment.
      if (typeof d.taskId === 'string') for (const id of foldedUnder.get(d.taskId) ?? []) mark(id);
      // His later words there reach the tasks that follow that card (sessions/card-answered.ts). A merge names the card that stays.
      if (typeof d.taskId === 'string') void import('./sessions/card-answered.js').then((m) => m.tellCardFollowers(d.taskId, typeof d.threadId === 'string' && d.kind !== 'merged' ? d.threadId : undefined)).catch(() => {});
      // letters_as_threads: whether a thread still holds a letter decides whether the letter counts.
      if (lettersAsThreadsNow() && (typeof d.threadId !== 'string' || isLetterThread(d.threadId))) dropSlow('letters');
      // brief_off: whether a thread still holds a Board choice decides whether the choice counts.
      if (briefOffNow() && (typeof d.threadId !== 'string' || isChoiceThread(d.threadId))) dropSlow('choices');
      return;
  }
}

let stopRetryFollow: (() => void) | null = null;

export function startUserStatusSync(): void {
  if (!bootPolicy('user-status') || live) return;
  live = true;
  void experimentSwitched().catch(() => {});
  bus.subscribe(SUBSCRIBER, onEvent as never, {
    global: true,
    interest: [
      EventNames.TASK_CREATED, EventNames.TASK_UPDATED, EventNames.TASK_COMPLETED,
      EventNames.SESSION_STATUS_CHANGED, EventNames.SESSION_PERMISSION_REQUEST, EventNames.SESSION_PERMISSION_RESOLVED,
      EventNames.SESSION_ENDED, EventNames.SESSION_STARTED, EventNames.SESSION_USAGE_LIMIT,
      EventNames.HUMAN_INBOX_LETTER, LETTER_ANSWERED, LETTER_STATE, APPROVAL_CHANGED, EventNames.BOARD_CHANGED,
      // A routine's change arrives by routinesChanged: the cron engine's events never reach the bus.
      EventNames.ORG_THREADS_CHANGED, EventNames.HOST_STATUS, EventNames.CONFIG_CHANGED,
    ],
  });
  // A turn-end report armed, asked or settled changes what the task waits on (user-status.ts).
  onReportPendingChange((sid) => markSession(sid));
  // Walnut's own retry of a failed turn armed, fired or cancelled: the task waits on it, or no more.
  void import('./session-auto-continue.js').then(({ onAutoRetryChange }) => {
    if (live) stopRetryFollow = onAutoRetryChange((sid) => markSession(sid));
  })
    .catch((err) => log.task.warn('user-status: auto-retry changes not followed', { error: errText(err) }));
  markAll();
  void import('./sessions/report-phase.js').then(({ applyStoredReports }) => applyStoredReports())
    .catch((err) => log.task.warn('user-status: stored reports not applied', { error: errText(err) }));
  void import('./sessions/hold-places.js').then(({ placeOldItems }) => placeOldItems())
    .then((n) => { if (n) log.task.info('user-status: old holds given the place of their letter or choice', { tasks: n }); })
    .catch((err) => log.task.warn('user-status: old holds not given their places', { error: errText(err) }));
  // Once the sessions are attached again: the reports a restart lost are asked for again.
  missedReportsTimer = setTimeout(() => {
    missedReportsTimer = null;
    void import('./sessions/report-phase.js').then(({ askMissedReports }) => askMissedReports())
      .catch((err) => log.task.warn('user-status: lost reports not asked again', { error: errText(err) }));
  }, MISSED_REPORTS_DELAY_MS);
  missedReportsTimer.unref?.();
  sweep = setInterval(() => { dropSlow(); markAll(); }, SWEEP_MS);
  sweep.unref?.();
  log.task.info('user-status: started');
}

/** Tests only: awaited before each status write, to hold one pass's write while another runs. */
let holdWrite: ((taskId: string, pass: number) => Promise<void>) | null = null;
export function holdStatusWritesForTest(fn: typeof holdWrite): void { holdWrite = fn; }
/** Tests: the clock a pass's derivation reads to let the loop go (DERIVE_TURN_MS), and how it lets it go; null restores both. */
export function deriveTurnsForTest(turns: { now?: () => number; yieldTurn?: () => Promise<void> } | null): void {
  deriveNow = turns?.now ?? ((): number => performance.now());
  deriveYield = turns?.yieldTurn ?? ((): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve)));
}

/**
 * Run what is pending now and wait until no pass is queued or running, so a test that watches
 * events from a point on starts after the statuses its setup moved were written, not inside
 * the debounce window (2026-10-26: an SSE "no replay" check read a late status write as one).
 */
export async function settleUserStatusSync(): Promise<void> {
  lateTasks.flush();
  for (let i = 0; i < 8; i++) {
    if (fastTimer) { clearTimeout(fastTimer); fastTimer = null; void runFastPass(); }
    if (fastRunning) { await fastRunning; continue; }
    if (timer) { clearTimeout(timer); timer = null; void runPass(); }
    if (running) { await running; continue; }
    if (!timer && !fastTimer) return;
  }
}

export function stopUserStatusSync(): void {
  bus.unsubscribe(SUBSCRIBER);
  lateTasks.stop();
  onReportPendingChange(null);
  stopRetryFollow?.();
  stopRetryFollow = null;
  if (missedReportsTimer) clearTimeout(missedReportsTimer);
  missedReportsTimer = null;
  live = false;
  if (timer) clearTimeout(timer);
  if (fastTimer) clearTimeout(fastTimer);
  if (sweep) clearInterval(sweep);
  timer = null;
  fastTimer = null;
  sweep = null;
  dirty = new Set();
  fast = new Set();
  derivedBy.clear();
  all = false;
  for (const timers of [settleTimers, snoozeTimers]) { for (const t of timers.values()) clearTimeout(t.timer); timers.clear(); }
  threadOwners.clear();
  dropSlow();
  threadsChanged();
  threadsReadAllAt = Date.now();
}
