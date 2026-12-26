/**
 * A thread that sat too long with nothing from the node wakes the node (2026-11-07, the user, on a
 * thread with no reply for hours: "something must be wrong: the AI should go and answer it, and if
 * not, our system reminds"). One thing wakes the node (2026-12-23, the user: one reminder for "he
 * wrote and got no answer"): a message of his the status rule calls unanswered, newer than every real
 * answer on the thread (thread-reminded.ts waitsOnNode), REPLY_DUE_MS after it (one handed to a task: after
 * that task stopped, never while it works). A working thread with nothing of his on it, or one that waits
 * on him, is on his card and its node's own to keep.
 * Each pass sends every node with such a thread ONE note naming them, once (`recheck` on the thread,
 * recorded as pending before the send and as sent after it, so a failed wake is tried again every
 * RETRY_MS, never every pass). Each message of his is named once, by any reason, and again only when a task
 * it was handed to since stopped or came back, never for what the node itself wrote (thread-reminded.ts untold).
 * The same pass finds the lines that are not overdue ones (NOTE_REASONS, one entry per reason, each
 * behind its own switch): a thread or request whose node last said wip while nobody works on it any
 * more (thread-wip-left.ts). Replies he has not read are never a reason (they were until 2026-12-26:
 * each message is his to read on its own, and each such reminder cost a whole turn). What the next pass would
 * send is counted, never sent, by thread-note-count.ts.
 *
 * A listed task's own progress (a turn end, a merged or deployed change, its completion) is never a
 * reason to wake the node about a thread (2026-12-21): the node hears that task's news through its
 * own channels (the subtask notice, the status line, the reply to its request), and Walnut's closes
 * take a thread whose tasks completed (thread-ended.ts, thread-follow.ts). Only a word of his names it here. tests/e2e/thread-listed-task-quiet.test.ts holds that.
 *
 * The threads whose snooze ended wake their session on the same timer, at that time (thread-snooze-wake.ts).
 *
 * Primary only, never on an ephemeral server (a copied thread would wake a copied node), and not
 * while the org is off; a node whose team or session the user stopped is not woken. `WALNUT_THREAD_RECHECK=0`
 * turns it off.
 */
import { AsyncResource } from 'node:async_hooks';
import { doorTimerFloorMs } from '../leader/switch/doors.js';
import { loopFailed, watchLoop } from '../watch-guard/loops.js';
import { IS_EPHEMERAL } from '../../constants.js';
import { log } from '../../logging/index.js';
import { bus, EventNames } from '../event-bus.js';
import type { SessionRecord, Task } from '../types.js';
import { agoWords } from '../user-status.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { handedClock, OVERDUE_SHOW_MS, REPLY_DUE_MS, sharedAnswers, snoozedNow, type ThreadOverdue } from './thread-view.js';
import { cutEnd } from '../text-cut.js';
import { hasWords, untold, waitsOnNode } from './thread-reminded.js';
import type { OrgThread, ThreadRecheck } from './threads-model.js';
import { defaultNodes, nextSnoozeEnd, onSnoozeSet, putOffSnoozes, unsettle, untimedNodes } from './thread-snooze-times.js';
import { parkClock } from './thread-wait-settle.js';
import { readAllSnoozes, runSnoozeWakes } from './thread-snooze-wake.js';
import { experimentalEnabled, type ExperimentalFeatureId } from '../experimental.js';
import { keepsThreads } from './keeps-threads.js';
import { handedWorkOf, threadTaskIds, type WorkingTasks } from './thread-at-work.js';
import { threadsKeptNow } from './threads-kept.js';
import { STATUS_QUESTION } from '../../lib/internal-lines.js';
import { THREADS_WRITE_END, THREADS_WRITE_END_SHORT } from '../../lib/turn-end-marker.js';
import { standingLine } from '../hints/standing-lines.js';
import { tasksAtWork, WIP_HEAD, WIP_HEAD_SHORT, wipLeftDue, wipLeftLine, wipToldMark, type WipLeft } from './thread-wip-left.js';

/** The send source of the threads reminder's notes (org-enabled.ts ORG_OFF_BLOCKED_SOURCES, task-wait-resume.ts). */
export const THREAD_RECHECK_SOURCE = 'thread-recheck';
/** How often the threads are looked at. */
export const THREAD_RECHECK_SCAN_MS = 5 * 60_000;
/** At most this many threads are named in one note (the rest come in the next pass). */
const MAX_PER_NOTE = 8;
/** A note that did not go in (a failed send, a restart before it) is tried again after this. */
export const RETRY_MS = 10 * 60_000;

/** The user stopped the node's session himself: it is not woken (his view still says the thread is overdue). */
export function personStopped(s: { process_status?: string; status_reason?: string; status_changed_by?: string }): boolean {
  if (s.process_status === 'running') return false;
  return s.status_changed_by === 'user' || s.status_reason === 'user_stopped' || s.status_reason === 'user_terminated';
}

/** `named`: his messages the line is about; `told`: those with the ones told before, for the mark. */
export interface DueThread { thread: OrgThread; overdue: ThreadOverdue; named?: string[]; told?: string[] }

/**
 * The open threads of one node due a wake now: a message of his the node owes a word (thread-reminded.ts waitsOnNode),
 * REPLY_DUE_MS old, that no reminder named since what it waits for changed (untold). `working` (tasksAtWork): a message that has the
 * node's words under it waits while the node, or a task of the thread, works on it: he was told so, and it is so. Pure.
 */
export function threadsDueRecheck(
  threads: readonly OrgThread[], nowMs: number, tasks: readonly (Pick<Task, 'id' | 'due_date' | 'phase'> & Partial<Pick<Task, 'user_status' | 'updated_at' | 'completed_at'>>)[] = [],
  work: { node: string; working: WorkingTasks } | undefined = undefined,
): DueThread[] {
  const out: DueThread[] = [];
  // A question handed on to a task that works keeps no clock (thread-view.ts handedClock).
  const handed = handedWorkOf(tasks);
  for (const t of threads) {
    if (t.closed || t.movedTo || (t as { heldAsk?: unknown }).heldAsk || snoozedNow(t, nowMs)) continue;
    if (t.recheck?.pending && nowMs - Date.parse(t.recheck.at) < RETRY_MS) continue;
    // One with a task that works waits there: not told, and not named as told.
    const all = waitsOnNode(t, handed), fresh = untold(t, all), waiting = fresh.filter((m) => handedClock(m, handed) !== null);
    const bare = waiting.filter((m) => !hasWords(t, m));
    if (!bare.length && work && (work.working.has(work.node) || threadTaskIds(t).some((id) => work.working.has(id)))) continue;
    // A snooze that ended woke the session at its time: the clock runs from then.
    const ended = t.snoozed?.ended && !t.snoozed.ended.pending ? [t.snoozed.ended.at] : [];
    const since = [...waiting.flatMap((m) => handedClock(m, handed) ?? []), ...(waiting.length ? ended : [])].sort().pop();
    if (!since || nowMs - Date.parse(since) < REPLY_DUE_MS) continue;
    const dueAt = new Date(Date.parse(since) + REPLY_DUE_MS).toISOString(), hisAt = bare.at(-1)?.at;
    out.push({ thread: t, named: waiting.map((m) => m.id), told: all.filter((m) => !fresh.includes(m) || waiting.includes(m)).map((m) => m.id), overdue: { why: 'reply', since, dueAt, showAt: new Date(Date.parse(dueAt) + OVERDUE_SHOW_MS).toISOString(), unanswered: !!hisAt, ...(hisAt ? { hisAt } : { holding: true as const }) } });
    if (out.length >= MAX_PER_NOTE) break;
  }
  return out;
}

function q(s: string): string { return JSON.stringify(s); }

/** How much of a held question the reminder quotes, and how many of them. */
const HELD_WORDS_MAX = 160;
const HELD_LISTED = 3;
/** How a held question gets its answer: the same words for every state. */
const HELD_ANSWER_HOW = 'the reply with its line, done with the result (snoozed if a team has it).';
const cutWords = (s: string, max: number): string => (s.length > max ? `${s.slice(0, cutEnd(s, max - 1))}\u2026` : s);
/**
 * Where a thread's line is written: in the status question when Walnut keeps the threads from its
 * answer (threads-kept.ts), else by the node's own thread_update. One wording for every line of the note.
 */
const lineWhere = (kept: boolean = threadsKeptNow()): string => (kept ? `in ${STATUS_QUESTION}` : 'with thread_update');

/** What a reason reads beside the thread: the node whose Threads these are and the clock. */
export interface NoteReasonContext {
  node: { id: string }; nowMs: number;
  /** The answers shared between the node's threads (thread-view.ts sharedAnswers; noteLinesDue reads them once). */
  shared?: ReadonlySet<string>;
  /** The tasks at work now, with every task above one (thread-wip-left.ts atWorkOrAbove). */
  working?: WorkingTasks;
}

/**
 * A line of the note that is not an overdue one: why a thread is named, what its line says, and how
 * it is recorded as told (pending before the send, confirmed after it, as `recheck` is). Each reason
 * keeps a mark of its own on the thread: two reasons writing one mark would re-arm each other every pass.
 */
export interface NoteReason<F> {
  /** The experiment that turns it on (off: the note is what it was, byte for byte). */
  switch: ExperimentalFeatureId;
  /** What else it needs to be in force, read once per pass with the switches (absent: nothing). */
  ready?: () => Promise<boolean>;
  /** What makes the line due for this thread now, or null. Pure. */
  due(t: OrgThread, ctx: NoteReasonContext): F | null;
  /** The line. */
  line(t: OrgThread, fact: F, nowMs: number): string;
  /** Its marks, written for the threads named: `at` when the note goes. */
  mark(taskId: string, facts: ReadonlyMap<string, F>, at: string, pending: boolean): Promise<void>;
  /** How long after the session's turn its line waits: Walnut's own question at the turn's end may still write the thread. */
  afterTurnMs?: number;
  /** What the note's head line says when it carries one of its lines, and the envelope's `note`. */
  head: string;
  about: string;
}

/** The reasons, in the order their lines stand in the note. The next reason is one entry here. */
export const NOTE_REASONS = {
  wip: {
    // His page says WIP by this one rule only with it on.
    switch: 'threads_conversation_status',
    head: WIP_HEAD,
    about: 'threads that say wip and nobody works on',
    afterTurnMs: 60_000,
    due: (t, ctx) => wipLeftDue(t, ctx.node.id, ctx.working, ctx.nowMs, RETRY_MS),
    line: (t, f, nowMs) => wipLeftLine(t, f, agoWords(nowMs - Date.parse(f.since))),
    mark: async (taskId, facts, at, pending) => {
      const { noteThreadsWipTold } = await import('./threads-store.js');
      await noteThreadsWipTold(taskId, new Map([...facts].map(([id, f]) => [id, wipToldMark(f, at, pending)])));
    },
  } satisfies NoteReason<WipLeft>,
} as const;
export type NoteReasonName = keyof typeof NOTE_REASONS;
const reasonOf = (name: NoteReasonName): NoteReason<unknown> => NOTE_REASONS[name] as unknown as NoteReason<unknown>;

/** One such line: the thread, the reason that named it, what the reason found, and the line itself. */
export interface NoteLine { thread: OrgThread; reason: NoteReasonName; fact: unknown; text: string }

/** The lines due for these threads, one per thread (the first reason of `on` that names it), in thread order. Pure. */
export function noteLinesDue(threads: readonly OrgThread[], ctx: NoteReasonContext, on: readonly NoteReasonName[]): NoteLine[] {
  const out: NoteLine[] = [];
  const full: NoteReasonContext = { ...ctx, shared: ctx.shared ?? sharedAnswers(threads) };
  for (const t of threads) {
    for (const name of on) {
      const fact = reasonOf(name).due(t, full);
      if (fact === null) continue;
      out.push({ thread: t, reason: name, fact, text: reasonOf(name).line(t, fact, ctx.nowMs) });
      break;
    }
  }
  return out;
}

/**
 * What one note names, MAX_PER_NOTE threads in all, one line per thread: the lines of the other reasons
 * first (`lines`), then the overdue threads (`shown`), whose stretch this note records as woken. An overdue
 * thread owes him an answer, so no other reason's line stands in for its own: that line stays unmarked for
 * a later pass (it asks for something else); a thread past the cap waits for the next pass, unmarked. Pure.
 */
export function noteNames(due: readonly DueThread[], extra: readonly NoteLine[]): { lines: NoteLine[]; shown: DueThread[] } {
  const owed = new Set(due.map((d) => d.thread.id));
  const lines = extra.filter((l) => !owed.has(l.thread.id)).slice(0, MAX_PER_NOTE);
  return { lines, shown: due.slice(0, MAX_PER_NOTE - lines.length) };
}

/** The marks of these lines, each reason's in one write. */
async function markNoteLines(taskId: string, lines: readonly NoteLine[], at: string, pending: boolean): Promise<void> {
  for (const name of new Set(lines.map((l) => l.reason))) {
    const facts = new Map(lines.filter((l) => l.reason === name).map((l) => [l.thread.id, l.fact] as const));
    await reasonOf(name).mark(taskId, facts, at, pending).catch(() => {});
  }
}

/** The reasons whose switch is on now, in the table's order: read once per pass. */
export async function noteReasonsOn(): Promise<NoteReasonName[]> {
  try {
    const { getConfig } = await import('../config-manager.js');
    const flags = (await getConfig()).experimental;
    const on = (Object.keys(NOTE_REASONS) as NoteReasonName[]).filter((name) => experimentalEnabled(flags, NOTE_REASONS[name].switch));
    const ready = await Promise.all(on.map((name) => (reasonOf(name).ready?.() ?? Promise.resolve(true)).catch(() => false)));
    return on.filter((_name, i) => ready[i]);
  } catch {
    return [];
  }
}

// The note's own standing sentences: whole once in a conversation, then short (hints/standing-lines.ts).
standingLine('threads-wip-left', WIP_HEAD, WIP_HEAD_SHORT);
standingLine('threads-write-end', THREADS_WRITE_END, THREADS_WRITE_END_SHORT);

/** What the envelope says of the overdue lines, and the rest of their head line. */
const OVERDUE_ABOUT = 'threads with no reply for too long';
const OVERDUE_HEAD = 'hold a message of his with no reply.';

/**
 * The note: each thread, what is wrong with it, and what the node does about it. His message with no
 * reply is aged from when he wrote it (`hisAt`), never from the node's last write on the thread.
 * `extra`: the lines that are not overdue ones (NOTE_REASONS), which come first. Pure.
 */
export function threadRecheckBody(due: readonly DueThread[], nowMs: number, extra: readonly NoteLine[] = []): string {
  // One he was answered on since it was picked is no line.
  const lines = due.map((d) => ({ ...d, his: d.named ? d.thread.messages.filter((m) => d.named!.includes(m.id)) : waitsOnNode(d.thread) })).filter((d) => d.his.length).map(({ thread: t, overdue: o, his }) => {
    const ago = agoWords(nowMs - Date.parse(o.since));
    const hisAgo = agoWords(nowMs - Date.parse(o.hisAt ?? o.since));
    // Walnut keeps the threads from the status answer (threads-kept.ts): the line is the write.
    // threads_reply_is_card: his question holds only the node's holding words ("on it"): it still waits for its answer.
    // By its own words (review round 3, M3): on a card already answered it is not the result he read.
    if (o.holding) {
      const held = his.map((m) => q(cutWords(m.text, HELD_WORDS_MAX)));
      const asked = held.length > 1 ? `his questions ${held.slice(-HELD_LISTED).join(', ')} have` : `his question ${held[0] ?? q(t.title)} has`;
      return `- ${t.id} ${q(t.title)}: ${asked} only your holding words so far (state ${t.state}, nothing new since ${ago}). Give him the answer to it now: ${HELD_ANSWER_HOW}`;
    }
    return threadsKeptNow()
      ? `- ${t.id} ${q(t.title)}: his last message (${hisAgo}) has no reply on this thread (state ${t.state}). Answer it now; its line (${lineWhere(true)}) sets its summary and state (snoozed if a team has it); a decision for him is thread_update with needs you.`
      : `- ${t.id} ${q(t.title)}: his last message (${hisAgo}) has no reply on this thread (state ${t.state}). Answer it now: thread_update with the summary and done, needs you for a decision, or snoozed if it only went to a team.`;
  });
  // Each reason's head once, then the overdue lines' own; with no line of another reason, the head it always was.
  const heads = [...new Set(extra.map((l) => l.reason))].map((name) => reasonOf(name).head);
  if (lines.length || !extra.length) heads.push(`${extra.length ? 'The other threads' : 'These threads'} ${OVERDUE_HEAD}`);
  // How the turn ends: its result is on the threads, so his chat gets no line (2026-12-13).
  // Each head on a line of its own: a standing line is swapped only as a whole line.
  return `${heads.join('\n')}\n${[...extra.map((l) => l.text), ...lines].join('\n')}\n${THREADS_WRITE_END}`;
}

/**
 * The note as it goes in. A notification, not a trigger: the node only gives words, so a wait it is
 * parked on stays (task-wait-resume.ts reads a trigger envelope as what the wait waited for). Its
 * source and outcome are the same with lines of another reason (`extra`): the queue, the wait and the
 * wake policy read it as the one note of the threads' own.
 */
export function threadRecheckMessage(due: readonly DueThread[], nowMs: number, extra: readonly NoteLine[] = []): string {
  const about = [...new Set(extra.map((l) => reasonOf(l.reason).about)), ...(due.length || !extra.length ? [OVERDUE_ABOUT] : [])];
  return buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut: threads', outcome: 'threads-overdue', note: about.join(', and ') },
    body: threadRecheckBody(due, nowMs, extra),
  });
}

/**
 * One note of the threads' own into a node's session, under the re-check's source (the org's off
 * switch blocks it, a wait it interrupts comes back): this pass's, and a decision line the turn's end
 * refused after its status question (reply-card-told.ts). `afterTurn`: a turn that runs keeps it in
 * the queue until it ends; `messageId`: the queue takes that id once; `endsWait`: a parked task's wait is over
 * with it, else it comes back when the turn changed nothing. Throws what the send throws.
 */
export async function sendThreadNote(sessionId: string, message: string, taskId: string, opts: { afterTurn?: boolean; messageId?: string; endsWait?: boolean } = {}): Promise<void> {
  const { sendMessageToSession } = await import('../session-message-queue.js');
  await sendMessageToSession(sessionId, message, { source: THREAD_RECHECK_SOURCE, taskId, ...(opts.afterTurn ? { afterTurn: true } : {}), ...(opts.endsWait ? { endsWait: true } : {}), ...(opts.messageId ? { messageId: opts.messageId, onceById: true } : {}) });
}

/**
 * The node's session is in a turn of its own now. Running only for its background work (a
 * command, a subagent, a monitor it left behind) is no turn: the foreground one is over, and a
 * node with a long background job would otherwise never be found between turns
 * (sessions/queue-after-turn.ts turnRunning asks the same). Never throws.
 */
export async function inTurnNow(session: { claudeSessionId: string; process_status?: string }): Promise<boolean> {
  if (session.process_status !== 'running') return false;
  const onlyBackground = await import('../../providers/claude-code-session.js')
    .then((m) => m.sessionRunner.onlyBackgroundRuns(session.claudeSessionId)).catch(() => false);
  return !onlyBackground;
}

/**
 * The thread reminder's passes run on this server: never on an ephemeral one (a copied thread would
 * wake a copied node) and never with `WALNUT_THREAD_RECHECK=0`. startThreadRecheck
 * reads it.
 */
export function recheckPassesRun(): boolean {
  return !IS_EPHEMERAL && process.env.WALNUT_THREAD_RECHECK !== '0';
}

/** The session a pass tells: the node's delivery session, unless the user stopped it himself (null). Never throws. */
async function tellTargetOf(taskId: string): Promise<{ target: SessionRecord | null }> {
  const [{ getSessionsForTask }, { pickDeliverySession }] = await Promise.all([import('../session-tracker.js'), import('../routines/session-target.js')]);
  const sessions = await getSessionsForTask(taskId).catch(() => [] as SessionRecord[]);
  const target = pickDeliverySession(sessions);
  return { target: target && !personStopped(target) ? target : null };
}

let timer: ReturnType<typeof setTimeout> | null = null;
let passRunning = false;

/**
 * The nodes a pass goes through: every open task that keeps Threads, but one in a team the user
 * stopped in one step (team-stop.ts): its root and every open task under it, not only the members
 * the record lists (it lists those with something to bring back on resume). The count of a pass
 * (thread-note-count.ts) goes through the same ones.
 */
export async function nodesReminded(all: readonly Task[]): Promise<Task[]> {
  const { teamOf } = await import('../sessions/team-stop.js');
  const quieted = new Set(all.filter((t) => t.team_stop).flatMap((root) => teamOf(root, all).map((m) => m.id)));
  return all.filter((t: Task) => keepsThreads(t) && t.phase !== 'COMPLETE' && !t.plugin_only && !quieted.has(t.id));
}

/** One pass: each node with a thread due gets one note. Returns the node task ids woken. Exported for tests. */
export async function runThreadRecheck(nowMs = Date.now()): Promise<string[]> {
  const woken: string[] = [];
  // One pass at a time: a slow one (many nodes, a slow host) never overlaps the next tick.
  if (passRunning) return woken;
  passRunning = true;
  try {
    const { isOrgEnabled } = await import('./org-enabled.js');
    if (!(await isOrgEnabled())) return woken;
    const { listTasks } = await import('../task-manager.js');
    const all = await listTasks();
    // First the threads whose snooze ended (thread-snooze-wake.ts); a node woken for one hears of its overdue ones on a later pass.
    for (const node of untimedNodes()) unsettle(node, nowMs);
    woken.push(...await runSnoozeWakes(all, nowMs));
    const nodes = (await nodesReminded(all)).filter((n) => !woken.includes(n.id));
    const store = await import('./threads-store.js');
    const settle = await import('./thread-handed-settle.js');
    // The request records are reached at most once in a pass, and only for a node with a hand-off row to read.
    const records = settle.recordsOnce();
    // The reasons beside the overdue clock that are on (NOTE_REASONS): once per pass.
    const reasons = await noteReasonsOn();
    const working = await tasksAtWork(all);
    for (const node of nodes) {
      let file = await store.readThreads(node.id).catch(() => null);
      if (!file?.threads.length) continue;
      // A hand-off row with no settle is read against the records first (never throws): a request the
      // handed task answered after the node's summary makes the thread owe him whether or not anyone
      // opened the card since (answered-since.ts finishedAfter reads only the recorded settle).
      if (settle.hasUnsettledHold(file) && await settle.settleHandedHolds(node.id, records)) {
        file = await store.readThreads(node.id).catch(() => file);
        if (!file?.threads.length) continue;
      }
      // A done thread a day after its newest answer closes on this same pass (org/thread-settle-run.ts).
      const settleRun = await import('./thread-settle-run.js');
      await settleRun.closeDoneDays(node.id, file, nowMs);
      // A card holding only his act with no reply, an hour on, settles on this same pass (QA r33).
      await settleRun.settleActsWaitedOut(node.id, file, nowMs);
      const threads = (await (await import('./node-view.js')).nodeThreadsView(node.id, { reader: 'recheck' })).threads;
      const due = threadsDueRecheck(threads, nowMs, all, { node: node.id, working });
      // The lines that are not overdue ones come first, and no skip of the overdue clock drops one.
      let extra = reasons.length ? noteLinesDue(threads, { node, nowMs, working }, reasons) : [];
      if (!due.length && !extra.length) continue;
      const { target } = await tellTargetOf(node.id);
      if (!target) continue;
      const sinceTurn = nowMs - Date.parse(target.last_status_change ?? '');
      extra = extra.filter((l) => !(sinceTurn < (reasonOf(l.reason).afterTurnMs ?? 0)));
      if (!due.length && !extra.length) continue;
      // The node is in a turn now, often the one the same event started (a subtask's notice): that turn
      // writes its threads at its end, and a note queued behind it would arrive stale and cost a turn
      // more. Such a line waits, unmarked, for the first pass that finds the node between turns.
      if (extra.length && await inTurnNow(target)) {
        log.task.info('org threads: lines beside the overdue ones wait for the node\'s turn to end', { taskId: node.id, lines: extra.map((l) => `${l.reason}:${l.thread.id}`) });
        extra = [];
        if (!due.length) continue;
      }
      const at = new Date(nowMs).toISOString();
      const { lines, shown } = noteNames(due, extra);
      const mark = (pending: boolean) => new Map<string, ThreadRecheck>(shown.map((d) => [d.thread.id, { since: d.overdue.since, at, why: d.overdue.why, ...(d.told ? { named: d.told } : {}), ...(pending ? { pending: true } : {}) }]));
      // Recorded first, as on its way: a pass after a failed send (or a restart before it went in)
      // tries again once RETRY_MS passed, never every pass, and the card says "reminded" only once it went in.
      await store.noteThreadsRechecked(node.id, mark(true)).catch(() => {});
      await markNoteLines(node.id, lines, at, true);
      try {
        await sendThreadNote(target.claudeSessionId, threadRecheckMessage(shown, nowMs, lines), node.id);
        await store.noteThreadsRechecked(node.id, mark(false)).catch(() => {});
        await markNoteLines(node.id, lines, at, false);
        woken.push(node.id);
        log.task.info('org threads: overdue threads re-check sent', { taskId: node.id, sessionId: target.claudeSessionId, threads: shown.map((d) => d.thread.id), ...(lines.length ? { lines: lines.map((l) => `${l.reason}:${l.thread.id}`) } : {}) });
      } catch (err) {
        log.task.warn('org threads: overdue re-check not delivered', { taskId: node.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
    // threads_explicit_open: a node whose open-thread list is HELD_WAKE_MS old gets it with a note of its own; one this pass woke has it on that note.
    woken.push(...await (await import('./threads-held-wake.js')).runHeldWake(nodes.filter((n) => !woken.includes(n.id)), nowMs));
  } catch (err) {
    loopFailed('thread-recheck', err);
    log.task.warn('org threads: overdue re-check pass failed', { error: err instanceof Error ? err.message : String(err) });
  } finally {
    passRunning = false;
  }
  return woken;
}

/** The step a snooze's end asks for between two passes: those threads alone (thread-snooze-wake.ts). A pass that runs now does it itself. */
async function runDueSnoozes(): Promise<void> {
  if (passRunning) return;
  passRunning = true;
  try {
    const { isOrgEnabled } = await import('./org-enabled.js');
    if (!(await isOrgEnabled())) { putOffSnoozes(); return; }
    const { listTasks } = await import('../task-manager.js');
    await runSnoozeWakes(await listTasks());
  } catch (err) {
    putOffSnoozes();
    throw err;
  } finally {
    passRunning = false;
  }
}

/** The snoozes a restart forgot are read this long after the start, out of the boot's way. */
const FIRST_SNOOZE_READ_MS = 15_000;

export function startThreadRecheck(): { stop: () => void } {
  // Held here, not only by where the server starts it: on an ephemeral server a copied node's session
  // is the real one's id, so a note there would start a turn in the real session (thread-note-count.ts counts instead).
  if (!recheckPassesRun() || timer) return { stop: () => {} };
  const beat = watchLoop('thread-recheck', THREAD_RECHECK_SCAN_MS);
  let scanAt = Date.now() + THREAD_RECHECK_SCAN_MS;
  let stopped = false;
  const run = (): void => {
    const pass = Date.now() >= scanAt;
    if (pass) scanAt = Date.now() + THREAD_RECHECK_SCAN_MS;
    beat.tick(() => (pass ? runThreadRecheck() : runDueSnoozes()).finally(arm));
  };
  // One timer: the next pass, or the soonest snooze's end when that comes first. Never sooner than the
  // floor (1 s): a snooze a run could not deal with never spins it. A run that hangs stops no later one.
  const arm = (): void => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    // A machine clock set back puts every time far ahead: never more than one period away.
    scanAt = Math.min(scanAt, Date.now() + THREAD_RECHECK_SCAN_MS);
    timer = setTimeout(() => { run(); arm(); }, Math.max(doorTimerFloorMs(), Math.min(scanAt, nextSnoozeEnd() ?? scanAt) - Date.now()));
    timer.unref?.();
  };
  // In the start's own context: a write that sets a snooze arms it, and a run must not count as that write's turn (turn-wrote.ts).
  const plan = AsyncResource.bind(arm);
  plan();
  onSnoozeSet(plan);
  // A task parked, or back from its park: the times nobody chose go by its own clock, or by theirs again (thread-wait-settle.ts).
  const parks = new Map<string, string>();
  bus.subscribe('thread-default-waits', (event) => {
    const task = (event.data as { task?: Task } | undefined)?.task;
    if (!task || !defaultNodes(task.id).length) { if (task) parks.delete(task.id); return; }
    const park = String(parkClock(task));
    if (parks.get(task.id) === park) return;
    parks.set(task.id, park);
    unsettle(task.id, 0);
  }, { global: true, interest: [EventNames.TASK_UPDATED] });
  const first = setTimeout(() => { void readAllSnoozes().catch((err) => log.task.warn('org threads: snoozes not read at the start', { error: err instanceof Error ? err.message : String(err) })); }, FIRST_SNOOZE_READ_MS);
  first.unref?.();
  return { stop: () => { stopped = true; onSnoozeSet(null); bus.unsubscribe('thread-default-waits'); clearTimeout(first); beat.stop(); if (timer) clearTimeout(timer); timer = null; } };
}
