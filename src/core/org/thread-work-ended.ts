/**
 * The work a thread is with ended (experiment `threads_work_ended_tell`): the rule. The node whose
 * Threads hold the thread is told once per end, at once in a notice of its own (thread-recheck.ts
 * NOTE_REASONS `ended`, thread-work-ended-notice.ts), never inside the note of overdue threads, to
 * close the thread or bring it up to date in one line. Before this, a thread that
 * named a finished task stayed as it was written until the six-hourly thread check found it
 * (thread-audit-rules.ts staleFinding), and nothing read a merged or deployed change at all.
 *
 *   the thread   open, the node's own (not one of a task below), not waiting on his decision, not
 *                put aside, and worded by the node (not a letter, a Board choice or a task's ask).
 *                With a word of his left open on it (thread-ended.ts hisWordOpen) the end is still
 *                told, as `owed`: the line asks for his answer first and never says "close" (a
 *                thread set aside as handed on is on no reply clock, so nothing else would name it).
 *   its work     the tasks it lists and the tasks its answers handed his request to (threadWorkTaskIds),
 *                never the node itself. A thread with no task, on a node that does its own work
 *                (thread-at-work.ts backingNode), is with that node's own changes only while it is
 *                the node's one open thread: with several, which thread a change belongs to is
 *                not recorded, and naming them all would be wrong for most.
 *   an end       a task entering an ended phase (PHASE_ENDS_WORK); a change of one of those tasks
 *                read merged or closed (REVIEW_STATE_ENDS_WORK), or deployed to the end
 *                (changes/ends.ts stamps both on the snapshot).
 *   told         the latest end after the node last wrote the thread (nodeWroteMs: an act of his
 *                on the card moves `updatedAt` and writes nothing), at least WORK_END_GRACE_MS old
 *                (the turn the event itself starts usually writes the thread first) and at most
 *                WORK_END_MAX_AGE_MS, once
 *                (`endedTold` on the thread, its own mark: the overdue clock's `recheck` is another reason).
 *
 * WORK_END_EVENTS places every send that can start a turn in a session: which ones are such an end.
 * Pure.
 */
import type { Task, TaskPhase } from '../types.js';
import { deployDone, reviewEnded, type ChangeReviewEndState, type ChangeReviewState } from '../changes/model.js';
import type { OrgThread, ThreadEndedTold } from './threads-model.js';
import { backingNode } from './thread-at-work.js';
import { snoozedNow } from './thread-view.js';
import { hisWordOpen } from './thread-ended.js';

/**
 * Every task phase: whether a task in it has ended its work for a thread that is with it. A phase
 * added to TaskPhase fails the type check here until it is placed.
 */
export const PHASE_ENDS_WORK: Readonly<Record<TaskPhase, boolean>> = {
  TODO: false,
  WAITING: false,
  IN_PROGRESS: false,
  // Every turn end of its session lands here, and it may be a question: the subtask notice carries it.
  NEED_ACTION: false,
  COMPLETE: true,
};

/** Every review state of a change: whether it ends the change's review (model.ts CHANGE_REVIEW_END_STATES). */
export const REVIEW_STATE_ENDS_WORK: Readonly<Record<ChangeReviewState, boolean>> = {
  draft: false,
  open: false,
  approved: false,
  changes_requested: false,
  merged: true,
  closed: true,
};

/**
 * The task phases that end its work for a thread that names it: the ones PHASE_ENDS_WORK says, and
 * the name NEED_ACTION had before 2026-09-01 as the thread check has always read it (a payload of
 * an older build; stored rows were renamed).
 */
export const ENDED_PHASES: ReadonlySet<string> = new Set([
  ...(Object.keys(PHASE_ENDS_WORK) as TaskPhase[]).filter((p) => PHASE_ENDS_WORK[p]), 'AGENT_COMPLETE',
]);

/** A thread as a node's view lists it: one of a task below carries that task as its `owner` (thread-view.ts). */
export type OwnedThread = OrgThread & { owner?: { task_id: string; title: string } };

/** What the rule reads of a task. */
export type EndTask = Pick<Task, 'id' | 'title' | 'phase'> & Partial<Pick<Task, 'phase_changed_at' | 'completed_at' | 'change_status' | 'org_role'>>;

/** A thread that is neither closed nor moved away. */
export const isOpen = (t: Pick<OrgThread, 'closed' | 'movedTo'>): boolean => !t.closed && !t.movedTo;
/** A card the node does not word itself: the task's own ask, another task's ask, a letter, a Board choice. */
export const notItsWords = (t: OrgThread): boolean => !!(t.reportAsk || t.askOwner || t.letter || t.choice);

/**
 * When a task's work ended by its phase (ms): the time it entered an ended phase, NaN when its phase
 * is not an ended one or no time was recorded. The one reader of that: the thread check
 * (thread-audit-rules.ts endedPastCard) and workEndOf. Pure.
 */
export function taskEndedAt(task: Pick<Task, 'phase'> & Partial<Pick<Task, 'phase_changed_at' | 'completed_at'>>): number {
  return ENDED_PHASES.has(task.phase) ? Date.parse(task.phase_changed_at ?? task.completed_at ?? '') : NaN;
}

/**
 * The tasks a thread is with: the ones it lists and the ones an answer on it handed his request to,
 * once each, never the node itself. (thread-at-work.ts threadTaskIds reads the owner and the list
 * for another question: whose status draws the card.) Pure.
 */
export function threadWorkTaskIds(t: Pick<OrgThread, 'tasks' | 'messages'>, nodeId: string): string[] {
  const ids = new Set<string>(t.tasks ?? []);
  for (const m of t.messages) for (const id of m.answer?.handedTo ?? []) ids.add(id);
  ids.delete(nodeId);
  return [...ids];
}

export type WorkEndKind = 'task' | 'review' | 'deploy';
export interface WorkEnd {
  kind: WorkEndKind;
  /** ISO, when it ended. */
  at: string;
  taskId: string;
  taskTitle: string;
  /** The change's label, for a review or a deploy. */
  label?: string;
  reviewState?: ChangeReviewEndState;
  /** Every task the thread is with has ended (by its phase). */
  allEnded: boolean;
  /** How many tasks the thread is with, and how many of them have not ended. */
  tasks: number;
  open: number;
  /** A word of his on the thread has no answer yet (thread-ended.ts hisWordOpen): it comes first, and nothing closes. */
  owed: boolean;
}

/** An end counts this long after it happened: the turn the event itself starts usually writes the thread first. */
export const WORK_END_GRACE_MS = 5 * 60_000;
/**
 * An end older than this is told no more: the thread check and the closes that follow a finished
 * task have it (thread-audit-rules.ts, thread-ended.ts). It also bounds what the first pass after
 * the switch is turned on names: the ends of the last day, never every old one a node holds.
 */
export const WORK_END_MAX_AGE_MS = 24 * 3600_000;

type Found = Pick<WorkEnd, 'kind' | 'taskId' | 'taskTitle' | 'label' | 'reviewState'> & { ms: number };

/**
 * When the node last wrote the thread (ms): its summary, its answers, the thread's own start, and
 * the last write of all when the node made it. An act of his on the card (a box reply, an
 * Acknowledge) moves `updatedAt` too, but writes nothing of the node's: an end before it is still
 * one the thread does not know. Pure.
 */
export function nodeWroteMs(t: Pick<OrgThread, 'updatedAt' | 'createdAt' | 'replyAt' | 'by' | 'messages'>): number {
  const times = [t.createdAt, t.replyAt, ...t.messages.map((m) => m.answer?.at)];
  if (t.by !== 'human') times.push(t.updatedAt);
  return Math.max(...times.map((x) => Date.parse(x ?? '')).filter((x) => Number.isFinite(x)), -Infinity);
}

/** The ends of a task's changes the watcher stamped, each still standing in the snapshot as read. */
function changeEnds(task: EndTask): Found[] {
  const out: Found[] = [];
  for (const snap of Object.values(task.change_status ?? {})) {
    const state = snap.review?.state;
    // The stamp is of one end state (ends.reviewIs): a review closed, reopened and merged reads by its merge.
    if (snap.ends?.review && reviewEnded(state) && (!snap.ends.reviewIs || snap.ends.reviewIs === state)) out.push({ kind: 'review', ms: Date.parse(snap.ends.review), taskId: task.id, taskTitle: task.title, label: snap.label, reviewState: state });
    if (snap.ends?.deploy && deployDone(snap.deploy)) out.push({ kind: 'deploy', ms: Date.parse(snap.ends.deploy), taskId: task.id, taskTitle: task.title, label: snap.label });
  }
  return out;
}

/**
 * The latest end of the work `t` is with, after the node last wrote `t` and at least
 * WORK_END_GRACE_MS ago, or null. `node`: the task whose Threads hold `t`; `tasks`: the store's
 * tasks by id (a task the store does not know has neither ended nor is open); `sole`: `t` is the
 * node's one open thread, so a change of the node's own is this thread's. Pure.
 */
export function workEndOf(t: OwnedThread, node: { id: string; org_role?: string }, tasks: ReadonlyMap<string, EndTask>, now: number, opts: { sole?: boolean } = {}): WorkEnd | null {
  // A decision waiting on him stays his to answer, and a thread of a task below is that task's.
  if (!isOpen(t) || t.owner || t.state === 'needs' || snoozedNow(t, now) || notItsWords(t)) return null;
  const written = nodeWroteMs(t);
  const ids = threadWorkTaskIds(t, node.id);
  const known = ids.map((id) => tasks.get(id)).filter((x): x is EndTask => !!x);
  const found: Found[] = [];
  for (const task of known) {
    found.push({ kind: 'task', ms: taskEndedAt(task), taskId: task.id, taskTitle: task.title }, ...changeEnds(task));
  }
  // With no task, a node that works itself backs its one open thread: its own changes, never its own
  // phase (its phase moves at every turn end, and its completion closes its threads another way).
  const own = !ids.length && opts.sole && backingNode(node) ? tasks.get(node.id) : undefined;
  if (own) found.push(...changeEnds(own));
  let best: Found | null = null;
  for (const f of found) {
    const age = now - f.ms;
    if (!(f.ms > written) || age < WORK_END_GRACE_MS || age > WORK_END_MAX_AGE_MS) continue;
    if (!best || f.ms > best.ms) best = f;
  }
  if (!best) return null;
  const open = known.filter((task) => !ENDED_PHASES.has(task.phase)).length;
  const { ms, ...rest } = best;
  // "All ended" is said of tasks: a thread with none (the node's own change) never reads as over by it.
  return { ...rest, at: new Date(ms).toISOString(), allEnded: known.length > 0 && open === 0, tasks: known.length, open, owed: hisWordOpen(t) };
}

/**
 * The end the node is told about now, or null: workEndOf, unless that end (or a later one) was told
 * already. A mark still pending (written before a send that did not confirm) is tried again once it
 * is `retryMs` old. Pure.
 */
export function workEndDue(t: OwnedThread, node: { id: string; org_role?: string }, tasks: ReadonlyMap<string, EndTask>, now: number, retryMs: number, opts: { sole?: boolean } = {}): WorkEnd | null {
  const end = workEndOf(t, node, tasks, now, opts);
  if (!end) return null;
  const mark = t.endedTold;
  if (!mark || !(Date.parse(mark.end) >= Date.parse(end.at))) return end;
  return mark.pending && now - Date.parse(mark.at) >= retryMs ? end : null;
}

/** The mark of an end told at `at` (ISO): pending before the send, confirmed after it. */
export function endedToldMark(end: WorkEnd, at: string, pending: boolean): ThreadEndedTold {
  return { end: end.at, at, ...(pending ? { pending: true } : {}) };
}

/**
 * What a send that can start a turn in a session is, for the work a thread is with:
 *   task     a task's end the note names the thread for (its phase, read from the store);
 *   change   a change's end the note names the thread for (the snapshot's `ends`);
 *   request  the answer to a request the node handed on: the held-question clock asks for the
 *            result (answered-since.ts), not this rule;
 *   turn     the node's own work ended inside its own turn (a trigger's fire, the wait clock, its
 *            background work): the status question at that turn's end asks its threads;
 *   none     not a work end.
 */
export type WorkEndEvent = 'task' | 'change' | 'request' | 'turn' | 'none';

/**
 * Every source name the code knows, placed: the sources the queue composes hints for
 * (hints/hint-send.ts QUEUE_HINT_SOURCES), the ones task-wait-resume.ts lists, and every exported
 * `..._SOURCE` string constant under src/ (a send into a session is named that way; the ones that
 * name something else are `none`, saying what). tests/core/org/thread-work-ended.test.ts reads all
 * three from the source and fails on one missing here, and on an entry no code has. Nothing reads
 * this table at run time: it is the record of which sends are a work end and what covers each.
 */
export const WORK_END_EVENTS: Readonly<Record<string, { is: WorkEndEvent; why: string }>> = {
  'walnut-notify': { is: 'task', why: 'a subtask\'s status notice: its completion is the end the note reads from the task\'s phase' },
  'change-watch': { is: 'change', why: 'news on a change of the task: merged, closed and deployed are stamped on its snapshot' },
  'pr-watch': { is: 'change', why: 'news on a pull request: its merge or close is read from the change snapshot of the same link' },
  peer: { is: 'request', why: 'another task\'s message, a reply to a request among them: the held question owes its result' },
  'routine-trigger': { is: 'turn', why: 'a trigger the node armed fired: what it waited for came inside its own turn' },
  'routine-watcher': { is: 'turn', why: 'a watch the node armed fired, as a trigger does' },
  'wait-until': { is: 'turn', why: 'the node\'s own wait clock ran out' },
  'app-state': { is: 'turn', why: 'a plugin App\'s state the node works with changed' },
  'program-run': { is: 'none', why: 'a plugin job\'s send into its own run starts work; it ends none' },
  'offline-handover-peer': { is: 'none', why: 'the replay of another task\'s message a host delivered while the leader was away: it only decides whose the task is' },
  'human-inbox': { is: 'none', why: 'a letter\'s reply is the person\'s word, filed on its own thread' },
  cli: { is: 'none', why: 'a person\'s message from the command line' },
  topic: { is: 'none', why: 'a group chat woke the task: a message, not an end' },
  'auto-continue': { is: 'none', why: 'Walnut tells an interrupted turn to go on: nothing ended' },
  'auto-recover': { is: 'none', why: 'Walnut resumes work a restart interrupted: nothing ended' },
  'context-recovery': { is: 'none', why: 'Walnut resends what a full context left unanswered' },
  'idle-compact': { is: 'none', why: 'a quiet compaction turn' },
  'context-compact': { is: 'none', why: 'a quiet compaction turn for a full context' },
  'safeguard-switch': { is: 'none', why: 'a notice that a safeguard switched the session\'s model' },
  'brief-refresh': { is: 'none', why: 'Walnut asks a node for its Brief' },
  'choice-recheck': { is: 'none', why: 'Walnut asks a Board owner to confirm a choice' },
  'thread-recheck': { is: 'none', why: 'the thread reminder\'s own notes: the overdue note, and the notice that carries this rule\'s line' },
  'thread-audit': { is: 'none', why: 'the thread check\'s findings' },
  'card-check': { is: 'none', why: 'a card\'s writer told what its card leaves out' },
  'held-notes': { is: 'none', why: 'notes that asked for no reply, handed over late: each was placed when it was sent' },
  'org-reflection': { is: 'none', why: 'a correction or a tidy note of the org\'s reflection' },
  'direction-notice': { is: 'none', why: 'another leader directed a worker of this one: it asks nothing' },
  'organize-stale': { is: 'none', why: 'his Organize asks an agent to bring its stale cards up to date: no work ended' },
  'background-work-ended': { is: 'turn', why: 'a background command of the session ended, on an engine that does not wake itself' },
  'health-alarm': { is: 'turn', why: 'a real-use watch or a health alarm on what the task shipped, sent into its own session' },
  'machine-recovered': { is: 'none', why: 'the session is told its machine came back: nothing ended' },
  'nothing-wakes': { is: 'none', why: 'Walnut tells a session that nothing will wake it: nothing ended' },
  'router-delivery': { is: 'none', why: 'the router starts a task with an item: work begins' },
  'router-runtime': { is: 'none', why: 'the router\'s own wake with items to route' },
  'org-autostart': { is: 'none', why: 'an org node starts by itself: work begins' },
  'start-queue': { is: 'none', why: 'a start that waited for a free slot goes ahead' },
  'title-topic': { is: 'none', why: 'a notice that the task\'s title gained a topic' },
  'follow-up-answer': { is: 'none', why: 'a quiet note held for the session\'s next message' },
  'browser-automation': { is: 'none', why: 'a person\'s send that a browser under automation made' },
  restart: { is: 'none', why: 'a person\'s Restart of a session' },
  'mac-hold-move': { is: 'none', why: 'Walnut moves a held task to another machine: no send of a work end' },
  'focus-space': { is: 'none', why: 'a focus space\'s own source name: no work of a thread ends by it' },
  'external-session-import': { is: 'none', why: 'the source of a task event after a session import, not a send' },
  merge: { is: 'none', why: 'the source of a task merge\'s events, not a send into a session' },
  'task-replica': { is: 'none', why: 'a replica\'s task write, not a send into a session' },
  'thread-done-check': { is: 'none', why: 'the source name of the thread Done check, not a work end' },
  mail: { is: 'none', why: 'the display source of a mail\'s items in a letter, not a send' },
  manual: { is: 'none', why: 'a data source name of health records, not a send' },
  walnut: { is: 'none', why: 'the source field of a drawing\'s scene, not a send' },
  'web page': { is: 'none', why: 'the label of the frame a browser answer puts a page\'s content in, not a send' },
};
