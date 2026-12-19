/**
 * A thread that sat too long with nothing from the node wakes the node (2026-11-07, the user, on a
 * thread with no reply for hours: "something must be wrong: the AI should go and answer it, and if
 * not, our system reminds"). thread-view.ts threadOverdue decides when a thread is overdue: in the
 * node's hands (new, working) REPLY_DUE_MS after the last thing on it, or waiting on him (needs)
 * NEEDS_QUIET_MS (a day) with nothing new, or once in the day before a linked task's deadline.
 * Each pass sends every Main or lead with an overdue thread ONE note
 * naming those threads, once per overdue stretch (`recheck` on the thread, recorded as pending
 * before the send and as sent after it, so a failed wake is tried again every RETRY_MS, never every
 * pass); the node's next write starts a new stretch, but a needs check keeps the daily gap, and a
 * reply reminder in a row with nothing new from him waits twice as long as the last (repeatGapMs).
 * A working thread he does not see is left alone while the node's own work runs on and wakes it
 * (nodeCarriesOn): its next turn's status line says where it stands.
 * No news needs no write or repeated ask. The card shares this clock (thread-view.ts overdueLine).
 * An answered thread whose summary the node wrote after his question is not reminded again until
 * something recorded after that summary (his asking message, later holding words, a hand-off's
 * settle) makes it owe him (answered-since.ts); a handed task's live status never does (2026-12-13).
 * The same pass finds the lines that are not overdue ones (NOTE_REASONS, one entry per reason, each
 * behind its own switch). A thread whose work ended (thread-work-ended.ts) is told on the next pass,
 * in a notice of its own (thread-work-ended-notice.ts, `alone`), never inside the overdue note: a pass
 * that sends that notice sends the node nothing else (one note, one turn), and the overdue note and
 * the other lines wait, unmarked, for the next pass. The note itself
 * carries a thread with several replies he has not read, whose node decides how he reads them
 * (thread-unseen-ask.ts); with no answer they stay as they are. What the next pass would send is
 * counted, never sent, by thread-note-count.ts.
 *
 * Primary only, never on an ephemeral server (a copied thread would wake a copied node), and not
 * while the org is off; a node whose team or session the user stopped is not woken. `WALNUT_THREAD_RECHECK=0`
 * turns it off.
 */
import { IS_EPHEMERAL } from '../../constants.js';
import { log } from '../../logging/index.js';
import type { SessionRecord, Task } from '../types.js';
import { agoWords } from '../user-status.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { REPLY_DUE_MS, hasUnseenAnswer, sharedAnswers, threadDeadline, threadOverdue, type ThreadOverdue } from './thread-view.js';
import { cutEnd } from '../text-cut.js';
import { hisLastAt } from './thread-reply-standing.js';
import { heldOwed, owesNothingSince } from './answered-since.js';
import type { OrgThread, ThreadRecheck } from './threads-model.js';
import { endedToldMark, isOpen, workEndDue, type EndTask, type OwnedThread, type WorkEnd } from './thread-work-ended.js';
import { experimentalEnabled, type ExperimentalFeatureId } from '../experimental.js';
import { keepsThreads } from './keeps-threads.js';
import { handedWorkOf } from './thread-at-work.js';
import { threadsKeptNow } from './threads-kept.js';
import { ANSWERED_THERE_RECHECK } from '../answered-there.js';
import { STATUS_QUESTION } from '../../lib/internal-lines.js';
import { THREADS_WRITE_END } from '../../lib/turn-end-marker.js';
import { workEndedMessage } from './thread-work-ended-notice.js';
import { UNSEEN_HEAD, unseenAskDue, unseenLine, unseenToldMark, type UnseenBatch } from './thread-unseen-ask.js';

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

export interface DueThread { thread: OrgThread; overdue: ThreadOverdue }

/** The longest gap between two reply reminders of one thread in a row. */
export const MAX_REPEAT_GAP_MS = 8 * 3600_000;

/**
 * How long after the last reminder the `repeats`-th one in a row may come: the reply clock doubled
 * each time (1 h, 2 h, 4 h, at most MAX_REPEAT_GAP_MS). 2026-11-23, the org reflection: a working
 * thread whose node answered each reminder with "still waiting" was reminded every 30 minutes
 * (each answer started a new stretch), 6 times in one night.
 */
export function repeatGapMs(repeats: number): number {
  return Math.min(REPLY_DUE_MS * 2 ** Math.max(0, repeats), MAX_REPEAT_GAP_MS);
}

/**
 * The `repeats` the reminder of this stretch records: one more than the last reply reminder's when
 * the thread is quiet (quietWorking), the last one went in and nothing came from him since; a retry
 * of a reminder not delivered keeps its count; anything else (a first reminder, a needs check, a
 * deadline, his message with no reply, an answer he has not seen, a new message from him) is 0, so
 * a thread with something for him keeps the plain reply clock. Pure.
 */
export function nextRepeats(t: OrgThread, o: ThreadOverdue, shared: ReadonlySet<string>): number {
  const r = t.recheck;
  if (!r || r.why !== 'reply' || !quietWorking({ thread: t, overdue: o }, shared)) return 0;
  if (r.pending || r.since === o.since) return r.repeats ?? 0;
  return hisLastAt(t) > r.at ? 0 : (r.repeats ?? 0) + 1;
}

/**
 * A working thread with nothing for him on it: no message of his without a reply (a summary written
 * after it is its reply, thread-reply-standing.ts) and no answer he has not seen, so he does not see
 * it (thread-view.ts shownToHim). While the node's own work runs on
 * and wakes it (nodeCarriesOn), its next turn's status line says where such a thread stands. Pure.
 */
export function quietWorking(d: DueThread, shared: ReadonlySet<string>): boolean {
  return d.overdue.why === 'reply' && !d.overdue.deadline && d.thread.state === 'working'
    && !d.overdue.unanswered && !d.overdue.holding && !hasUnseenAnswer(d.thread, shared);
}

/**
 * The open threads of one node due a wake now: overdue, not woken yet for this stretch, and a quiet
 * repeat only once its gap passed (repeatGapMs). `carriesOn`: the node's own work runs on and wakes
 * it, so its quiet working threads are left to that turn (quietWorking), but never longer than
 * MAX_REPEAT_GAP_MS after the later of its last reminder and the time this stretch fell due: a fact that went stale (a
 * background job whose end was never seen, a trigger that will not fire) cannot silence one for good. Pure.
 */
export function threadsDueRecheck(
  threads: readonly OrgThread[], nowMs: number, tasks: readonly (Pick<Task, 'id' | 'due_date' | 'phase'> & Partial<Pick<Task, 'user_status' | 'updated_at' | 'completed_at'>>)[] = [],
  opts: { carriesOn?: boolean } = {},
): DueThread[] {
  const out: DueThread[] = [];
  const shared = sharedAnswers(threads);
  // A question handed on to a task that works keeps no clock (thread-view.ts threadOverdue `work`).
  const work = handedWorkOf(tasks);
  for (const t of threads) {
    // The record's schedule, never the told one (toldOverdue): the reminder makes the node do what the
    // record says it still owes, a question held while another one was answered too (review round 3, M3).
    // A thread the node answered after his last message owes nothing (answered-since.ts): no reminder.
    if (owesNothingSince(t)) continue;
    const o = threadOverdue(t, nowMs, threadDeadline(t, tasks, nowMs), work);
    const r = t.recheck;
    if (!o || (r?.pending && nowMs - Date.parse(r.at) < RETRY_MS)
      || (!o.deadline && r?.since === o.since && !r.pending)) continue;
    const repeats = nextRepeats(t, o, shared);
    if (repeats > 0 && r && !r.pending && nowMs < Date.parse(r.at) + repeatGapMs(repeats)) continue;
    if (opts.carriesOn && quietWorking({ thread: t, overdue: o }, shared)
      && nowMs - Math.max(Date.parse(r?.at ?? o.dueAt), Date.parse(o.dueAt)) < MAX_REPEAT_GAP_MS) continue;
    out.push({ thread: t, overdue: o });
    if (out.length >= MAX_PER_NOTE) break;
  }
  return out;
}

/**
 * What of the node's own work runs on after its turn and wakes it, or null: a background command or
 * subagent, its agent team, a wakeup or /loop it armed (outliving-work.ts), a trigger that will
 * really wake it (user-status-sync.ts wakingTriggers), its WAITING clock (wait_until), or a
 * snooze the user set. Pure.
 */
export function nodeCarriesOn(
  node: Pick<Task, 'wait_until' | 'user_status'>, facts: { outliving: readonly string[]; triggers: number }, nowMs: number,
): string | null {
  if (facts.outliving.length) return facts.outliving.join(', ');
  if (facts.triggers > 0) return 'trigger';
  // A wait_until belongs to WAITING alone (phase.ts setPhase clears it on any move out): its park's clock.
  if (node.wait_until && Date.parse(node.wait_until) > nowMs) return 'wait_until';
  // Snoozed by the user (snooze.ts): its threads he cannot see wait with it, never past the backstop.
  if (node.user_status?.snoozed) return 'snoozed';
  return null;
}

function q(s: string): string { return JSON.stringify(s); }

/** How much of a held question the reminder quotes, and how many of them. */
const HELD_WORDS_MAX = 160;
const HELD_LISTED = 3;
/** How a held question gets its answer: the same words for every state. */
const HELD_ANSWER_HOW = 'the reply with its line, answered with the result (waiting if a team has it).';
const cutWords = (s: string, max: number): string => (s.length > max ? `${s.slice(0, cutEnd(s, max - 1))}\u2026` : s);
/**
 * Where a thread's line is written: in the status question when Walnut keeps the threads from its
 * answer (threads-kept.ts), else by the node's own thread_update. One wording for every line of the note.
 */
const lineWhere = (kept: boolean = threadsKeptNow()): string => (kept ? `in ${STATUS_QUESTION}` : 'with thread_update');

/** How much of a task's title and a change's label an ended line quotes. */
const ENDED_TITLE_MAX = 40;

/** What ended, in the line's words. Pure. */
function endedWhat(e: WorkEnd): string {
  const task = `task ${q(cutWords(e.taskTitle, ENDED_TITLE_MAX))}`;
  if (e.kind === 'task') return `${task} (${e.taskId}) completed`;
  const change = `the change${e.label ? ` ${cutWords(e.label, ENDED_TITLE_MAX)}` : ''} of ${task}`;
  if (e.kind === 'deploy') return `${change} finished deploying`;
  return `${change} ${e.reviewState === 'closed' ? 'was closed unmerged' : 'was merged'}`;
}

/**
 * The line of a thread whose work ended (thread-work-ended.ts). With a word of his still open on it
 * (`owed`), the line asks for his answer and says no close. "Close it" is said only when every task
 * the thread is with has ended; while one is open (a change merged, its task still deploying or
 * working on) or the thread lists none, it is one line on what ended and what still runs. Pure but
 * for the switch that says where a line is written (lineWhere).
 */
export function endedLine(t: OrgThread, e: WorkEnd, nowMs: number): string {
  const kept = threadsKeptNow();
  const head = `- ${t.id} ${q(t.title)}: ${endedWhat(e)} ${agoWords(nowMs - Date.parse(e.at))}, after this thread was last written (state ${t.state})`;
  if (e.owed) {
    return `${head}. A message of his on it still has no answer: give him that answer now ${lineWhere(kept)}, with what this end brought. Do not close it before he has it.`;
  }
  if (e.allEnded) {
    return `${head}. Its work ended: close it now (thread_update with close_why) when nothing is left for him to read or decide; else say how it ended in ONE line ${lineWhere(kept)} (${kept ? 'answered with the result, or done' : 'answered with the summary'}). No further progress line.`;
  }
  const still = e.tasks > 1 ? `; ${e.open} of its ${e.tasks} tasks are still open` : e.tasks === 1 ? '; its task is still open' : '';
  return `${head}${still}. Bring it up to date in ONE line ${lineWhere(kept)}: what ended and what still runs. Close it only when all of it is over.`;
}

/** What a reason reads beside the thread: the node whose Threads these are, the store's tasks by id, the clock. */
export interface NoteReasonContext {
  node: { id: string; org_role?: string }; tasks: ReadonlyMap<string, EndTask>; nowMs: number;
  /** How many open threads of its own the node holds (noteLinesDue counts them): a reason may read "its one thread". */
  ownOpen?: number;
  /** The answers shared between the node's threads (thread-view.ts sharedAnswers; noteLinesDue reads them once). */
  shared?: ReadonlySet<string>;
}

/**
 * A line of the note that is not an overdue one: why a thread is named, what its line says, and how
 * it is recorded as told (pending before the send, confirmed after it, as `recheck` is). Each reason
 * keeps a mark of its own on the thread: two reasons writing one mark would re-arm each other every pass.
 */
interface NoteReasonBase<F> {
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
}
/** A reason whose lines go in the overdue note: what the note's head line says when it carries one, and the envelope's `note`. */
interface NoteReasonInNote<F> extends NoteReasonBase<F> { alone?: undefined; head: string; about: string }
/**
 * A reason whose lines go in a notice of their own, built by `alone` from the lines (aloneMessage),
 * never in the overdue note, and no overdue line stands in for one. A pass that sends it sends the
 * node nothing else.
 */
interface NoteReasonAlone<F> extends NoteReasonBase<F> { alone: (lines: readonly string[]) => string; head?: undefined; about?: undefined }
export type NoteReason<F> = NoteReasonInNote<F> | NoteReasonAlone<F>;

/** The reasons, in the order their lines stand in the note. The next reason is one entry here. */
export const NOTE_REASONS = {
  ended: {
    switch: 'threads_work_ended_tell',
    alone: workEndedMessage,
    due: (t, ctx) => workEndDue(t, ctx.node, ctx.tasks, ctx.nowMs, RETRY_MS, { sole: ctx.ownOpen === 1 }),
    line: endedLine,
    mark: async (taskId, facts, at, pending) => {
      const { noteThreadsEndedTold } = await import('./threads-store.js');
      await noteThreadsEndedTold(taskId, new Map([...facts].map(([id, end]) => [id, endedToldMark(end, at, pending)])));
    },
  } satisfies NoteReason<WorkEnd>,
  unseen: {
    switch: 'threads_compact_ask',
    // The answers are Compact's records: only while Compact itself is in force.
    ready: async () => (await import('./thread-compact-run.js')).compactOn(),
    head: UNSEEN_HEAD,
    about: 'threads with several replies he has not read',
    due: (t, ctx) => unseenAskDue(t, ctx.node.id, ctx.shared ?? new Set(), ctx.nowMs, RETRY_MS),
    line: (t, b, nowMs) => unseenLine(t, b, agoWords(nowMs - Date.parse(b.newestAt))),
    mark: async (taskId, facts, at, pending) => {
      const { noteThreadsUnseenTold } = await import('./threads-store.js');
      await noteThreadsUnseenTold(taskId, new Map([...facts].map(([id, b]) => [id, unseenToldMark(b, at, pending)])));
    },
  } satisfies NoteReason<UnseenBatch>,
} as const;
export type NoteReasonName = keyof typeof NOTE_REASONS;
const reasonOf = (name: NoteReasonName): NoteReason<unknown> => NOTE_REASONS[name] as unknown as NoteReason<unknown>;

/** One such line: the thread, the reason that named it, what the reason found, and the line itself. */
export interface NoteLine { thread: OrgThread; reason: NoteReasonName; fact: unknown; text: string }

/** The lines due for these threads, one per thread (the first reason of `on` that names it), in thread order. Pure. */
export function noteLinesDue(threads: readonly OrgThread[], ctx: NoteReasonContext, on: readonly NoteReasonName[]): NoteLine[] {
  const out: NoteLine[] = [];
  const full: NoteReasonContext = { ...ctx, ownOpen: threads.filter((t) => isOpen(t) && !(t as OwnedThread).owner).length, shared: ctx.shared ?? sharedAnswers(threads) };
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
 * What one note names, MAX_PER_NOTE threads in all, one line per thread: the lines of the other
 * reasons first (`lines`), then the overdue threads none of them names (`shown`). A thread that owes
 * him an answer (his message with no reply, his question on holding words) keeps its overdue line:
 * no other reason's line stands in for it, and that line stays unmarked for a later pass (it asks
 * for something else). `woke`: the overdue threads whose stretch this note records as woken: the
 * ones shown, and a quiet one another reason's line names (that line asks for its write too); one
 * past the cap waits for the next pass, unmarked. A reason with a notice of its own (`alone`) is
 * never handed here. Pure.
 */
export function noteNames(due: readonly DueThread[], extra: readonly NoteLine[]): { lines: NoteLine[]; shown: DueThread[]; woke: DueThread[] } {
  const owed = new Set(due.filter((d) => d.overdue.unanswered || d.overdue.holding).map((d) => d.thread.id));
  const lines = extra.filter((l) => !owed.has(l.thread.id)).slice(0, MAX_PER_NOTE);
  const named = new Set(lines.map((l) => l.thread.id));
  const shown = due.filter((d) => !named.has(d.thread.id)).slice(0, MAX_PER_NOTE - lines.length);
  return { lines, shown, woke: due.filter((d) => named.has(d.thread.id) || shown.includes(d)) };
}

/**
 * The lines of one notice of its own (NoteReason `alone`): the first such reason's, MAX_PER_NOTE of
 * them; `aloneLeft` (past the cap, or of another such reason) wait for the next pass. And the rest. Pure.
 */
export function splitAlone(extra: readonly NoteLine[]): { alone: NoteLine[]; aloneLeft: number; rest: NoteLine[] } {
  const all = extra.filter((l) => !!reasonOf(l.reason).alone);
  const alone = all.filter((l) => l.reason === all[0]?.reason).slice(0, MAX_PER_NOTE);
  return { alone, aloneLeft: all.length - alone.length, rest: extra.filter((l) => !reasonOf(l.reason).alone) };
}

/** The notice of lines of one reason that goes alone (splitAlone): built by that reason. Pure. */
export function aloneMessage(lines: readonly NoteLine[]): string {
  const build = lines.length ? reasonOf(lines[0]!.reason).alone : undefined;
  if (!build) throw new Error('aloneMessage: no line of a reason that goes alone');
  return build(lines.map((l) => l.text));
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

/** What the envelope says of the overdue lines, and the rest of their head line. */
const OVERDUE_ABOUT = 'threads with no reply for too long';
const OVERDUE_HEAD = 'are due a check. Answer missing replies; an unchanged ask is not a reason to remind him again.';

/**
 * The note: each thread, what is wrong with it, and what the node does about it. His message with no
 * reply is aged from when he wrote it (`hisAt`), never from the node's last write on the thread.
 * `extra`: the lines that are not overdue ones (NOTE_REASONS), which come first. Pure.
 */
export function threadRecheckBody(due: readonly DueThread[], nowMs: number, extra: readonly NoteLine[] = []): string {
  // A thread the node answered after his last message owes nothing (answered-since.ts): never a line that says it does.
  const lines = due.filter(({ thread: t }) => !owesNothingSince(t)).map(({ thread: t, overdue: o }) => {
    const ago = agoWords(nowMs - Date.parse(o.since));
    const hisAgo = agoWords(nowMs - Date.parse(o.hisAt ?? o.since));
    if (o.why === 'needs') {
      return `- ${t.id} ${q(t.title)}: waits on him with nothing new since ${ago}${o.deadline ? `; a linked task is due ${o.deadline}` : ''}. Check it still stands without asking him again. If nothing changed, leave the thread unchanged; do not rewrite its summary just to change a checked time. Only update it for real news, or close it when evidence shows it no longer needs him.`;
    }
    // Walnut keeps the threads from the status answer (threads-kept.ts): the line is the write.
    // threads_reply_is_card: his question holds only the node's holding words ("on it"): it still waits for its answer.
    // By its own words (review round 3, M3): on a card already answered it is not the result he read.
    if (o.holding) {
      const held = t.messages.filter((m) => heldOwed(t, m)).map((m) => q(cutWords(m.text, HELD_WORDS_MAX)));
      const asked = held.length > 1 ? `his questions ${held.slice(-HELD_LISTED).join(', ')} have` : `his question ${held[0] ?? q(t.title)} has`;
      // On an answered thread the node's result is another question's answer (answered-since.ts): never
      // "give him the answer" bare (2026-12-12: a node sent the same answer four times).
      const how = t.state === 'answered'
        ? `If an answer you already gave him covers it, do not send that answer again: rewrite the thread's summary in new words that cover this question too, with thread_update (state answered); the same words change nothing and this reminder comes back. Else give him its answer now: ${HELD_ANSWER_HOW}`
        : `Give him the answer to it now: ${HELD_ANSWER_HOW}`;
      return `- ${t.id} ${q(t.title)}: ${asked} only your holding words so far (state ${t.state}, nothing new since ${ago}). ${how}`;
    }
    if (threadsKeptNow()) {
      return o.unanswered
        ? `- ${t.id} ${q(t.title)}: his last message (${hisAgo}) has no reply on this thread (state ${t.state}). Answer it now; its line (${lineWhere(true)}) sets its summary and state (waiting if a team has it); a decision for him is thread_update into needs.`
        : `- ${t.id} ${q(t.title)}: still ${t.state}, unchanged since ${ago}; he does not see it. Give it a line ${lineWhere(true)}: answered with the result, waiting if a team has it, or done.`;
    }
    return o.unanswered
      ? `- ${t.id} ${q(t.title)}: his last message (${hisAgo}) has no reply on this thread (state ${t.state}). Answer it now: thread_update with the summary and answered or needs, or pending if it only went to a team.`
      : `- ${t.id} ${q(t.title)}: still ${t.state} with nothing new since ${ago}; he does not see it. Give it its state: answered or needs with the summary, pending if a team has it, or close it if he reacted to it as finished.`;
  });
  // Each reason's head once, then the overdue lines' own; with no line of another reason, the head it always was.
  const heads = [...new Set(extra.map((l) => l.reason))].flatMap((name) => reasonOf(name).head ?? []);
  if (lines.length || !extra.length) heads.push(`${extra.length ? 'The other threads' : 'These threads'} ${OVERDUE_HEAD}`);
  // A thread that waits on him may have been answered where it lives (answered-there.ts).
  const there = due.some((d) => d.overdue.why === 'needs') ? `\n${ANSWERED_THERE_RECHECK}` : '';
  // How the turn ends: its result is on the threads, so his chat gets no line (2026-12-13).
  return `${heads.join(' ')}${there}\n${[...extra.map((l) => l.text), ...lines].join('\n')}\n${THREADS_WRITE_END}`;
}

/**
 * The note as it goes in. A notification, not a trigger: the node only gives words, so a wait it is
 * parked on stays (task-wait-resume.ts reads a trigger envelope as what the wait waited for). Its
 * source and outcome are the same with lines of another reason (`extra`): the queue, the wait and the
 * wake policy read it as the one note of the threads' own.
 */
export function threadRecheckMessage(due: readonly DueThread[], nowMs: number, extra: readonly NoteLine[] = []): string {
  const about = [...new Set(extra.flatMap((l) => reasonOf(l.reason).about ?? [])), ...(due.length || !extra.length ? [OVERDUE_ABOUT] : [])];
  return buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut: threads', outcome: 'threads-overdue', note: about.join(', and ') },
    body: threadRecheckBody(due, nowMs, extra),
  });
}

/** The live facts nodeCarriesOn reads: the delivery session's outliving work, the triggers that will wake the task. */
async function workFacts(
  node: Task, session: { claudeSessionId: string; process_status?: string }, sessions: readonly SessionRecord[],
): Promise<{ outliving: readonly string[]; triggers: number }> {
  const live = session.process_status === 'running' || session.process_status === 'idle';
  const outliving = live
    ? await import('../../providers/claude-code-session.js').then((m) => m.sessionRunner.outlivingWorkOf(session.claudeSessionId)).catch(() => [])
    : [];
  const triggers = await (async () => {
    const { armedTriggersByTask, wakingTriggers } = await import('../user-status-sync.js');
    const { allEndedAtMs, sessionWorkEndedAtMs } = await import('../task-wait-wake.js');
    const own = sessions.filter((s) => !s.archived);
    const list = (await armedTriggersByTask()).get(node.id) ?? [];
    return wakingTriggers(node, list, {
      anyRunning: own.some((s) => s.process_status === 'running'),
      workEndedMs: allEndedAtMs(own.map((s) => sessionWorkEndedAtMs(s))),
    }).length;
  })().catch(() => 0);
  return { outliving, triggers };
}

/**
 * One note of the threads' own into a node's session, under the re-check's source (the org's off
 * switch blocks it, a wait it interrupts comes back): this pass's, and a decision line the turn's end
 * refused after its status question (reply-card-told.ts). `afterTurn`: a turn that runs keeps it in
 * the queue until it ends. Throws what the send throws.
 */
export async function sendThreadNote(sessionId: string, message: string, taskId: string, opts: { afterTurn?: boolean } = {}): Promise<void> {
  const { sendMessageToSession } = await import('../session-message-queue.js');
  await sendMessageToSession(sessionId, message, { source: THREAD_RECHECK_SOURCE, taskId, ...(opts.afterTurn ? { afterTurn: true } : {}) });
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
 * wake a copied node) and never with `WALNUT_THREAD_RECHECK=0`. startThreadRecheck and
 * nodeWillBeAsked both read it.
 */
export function recheckPassesRun(): boolean {
  return !IS_EPHEMERAL && process.env.WALNUT_THREAD_RECHECK !== '0';
}

/** The node's sessions, and the one a pass tells: its delivery session, unless the user stopped it himself (null). Never throws. */
async function tellTargetOf(taskId: string): Promise<{ sessions: SessionRecord[]; target: SessionRecord | null }> {
  const [{ getSessionsForTask }, { pickDeliverySession }] = await Promise.all([import('../session-tracker.js'), import('../routines/session-target.js')]);
  const sessions = await getSessionsForTask(taskId).catch(() => [] as SessionRecord[]);
  const target = pickDeliverySession(sessions);
  return { sessions, target: target && !personStopped(target) ? target : null };
}

/**
 * A thread reminder's pass will tell this node: the passes run here (recheckPassesRun), the org is on,
 * the pass goes through the node (nodesReminded) and it has a session the user did not stop
 * (tellTargetOf), the same checks the pass makes. Walnut's own Compact holds a batch not asked about
 * yet only then (thread-compact-run.ts); on any other node it gets the run by itself as before.
 * Never throws (false).
 */
export async function nodeWillBeAsked(taskId: string): Promise<boolean> {
  if (!recheckPassesRun()) return false;
  try {
    const { isOrgEnabled } = await import('./org-enabled.js');
    if (!(await isOrgEnabled())) return false;
    const { listTasks } = await import('../task-manager.js');
    if (!(await nodesReminded(await listTasks())).some((t) => t.id === taskId)) return false;
    return !!(await tellTargetOf(taskId)).target;
  } catch {
    return false;
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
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
    const nodes = await nodesReminded(all);
    const store = await import('./threads-store.js');
    const settle = await import('./thread-handed-settle.js');
    // The request records are reached at most once in a pass, and only for a node with a hand-off row to read.
    const records = settle.recordsOnce();
    // The reasons beside the overdue clock that are on (NOTE_REASONS), and the tasks by id they read: once per pass.
    const reasons = await noteReasonsOn();
    const byId = reasons.length ? new Map(all.map((t) => [t.id, t] as const)) : new Map<string, Task>();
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
      const threads = (await (await import('./node-view.js')).nodeThreadsView(node.id)).threads;
      let due = threadsDueRecheck(threads, nowMs, all);
      // The lines that are not overdue ones come first, and no skip of the overdue clock drops one.
      const found = reasons.length ? noteLinesDue(threads, { node, tasks: byId, nowMs }, reasons) : [];
      // A work end goes in a notice of its own, never inside the overdue note (NoteReason `alone`).
      let { alone, rest: extra } = splitAlone(found);
      if (!due.length && !extra.length && !alone.length) continue;
      const { sessions, target } = await tellTargetOf(node.id);
      if (!target) continue;
      // The node is in a turn now, often the one the same event started (a subtask's notice): that turn
      // writes its threads at its end, and a note queued behind it would arrive stale and cost a turn
      // more. Such a line waits, unmarked, for the first pass that finds the node between turns.
      if ((extra.length || alone.length) && await inTurnNow(target)) {
        log.task.info('org threads: lines beside the overdue ones wait for the node\'s turn to end', { taskId: node.id, lines: [...alone, ...extra].map((l) => `${l.reason}:${l.thread.id}`) });
        extra = [];
        alone = [];
        if (!due.length) continue;
      }
      const at = new Date(nowMs).toISOString();
      const shared = sharedAnswers(threads);
      // Its own work runs on and wakes it (2026-11-23, the org reflection: 48 of 51 reminders in one
      // night made a node run a full turn to say "still waiting" while its subagent or land ran): a
      // working thread he does not see waits for that turn's status line, never a turn of its own.
      if (due.some((d) => quietWorking(d, shared))) {
        const carries = nodeCarriesOn(node, await workFacts(node, target, sessions), nowMs);
        if (carries) {
          due = threadsDueRecheck(threads, nowMs, all, { carriesOn: true });
          log.task.info('org threads: quiet working threads left to the node\'s own work', { taskId: node.id, carries });
        }
      }
      // A notice of its own (ended work) goes first, and alone: one note, one turn per pass. Its threads'
      // overdue stretch is recorded as woken with it (its line asks for their write); the overdue note
      // and the other lines wait, unmarked, for the next pass. A notice not delivered leaves the note as it was.
      if (alone.length) {
        await markNoteLines(node.id, alone, at, true);
        try {
          await sendThreadNote(target.claudeSessionId, aloneMessage(alone), node.id);
          await markNoteLines(node.id, alone, at, false);
          woken.push(node.id);
          log.task.info('org threads: work ended notice sent', { taskId: node.id, sessionId: target.claudeSessionId, lines: alone.map((l) => `${l.reason}:${l.thread.id}`) });
          const named = new Set(alone.map((l) => l.thread.id));
          const wokeAlone = due.filter((d) => named.has(d.thread.id));
          if (wokeAlone.length) {
            await store.noteThreadsRechecked(node.id, new Map<string, ThreadRecheck>(wokeAlone.map((d) => {
              const repeats = nextRepeats(d.thread, d.overdue, shared);
              return [d.thread.id, { since: d.overdue.since, at, why: d.overdue.why, ...(repeats ? { repeats } : {}) }];
            }))).catch(() => {});
          }
          continue;
        } catch (err) {
          log.task.warn('org threads: work ended notice not delivered', { taskId: node.id, error: err instanceof Error ? err.message : String(err) });
        }
      }
      if (!due.length && !extra.length) continue;
      // A thread another reason names gets that line only; its overdue stretch is still recorded as woken.
      const { lines, shown, woke } = noteNames(due, extra);
      const told = lines;
      const mark = (pending: boolean) => new Map<string, ThreadRecheck>(woke.map((d) => {
        const repeats = nextRepeats(d.thread, d.overdue, shared);
        return [d.thread.id, { since: d.overdue.since, at, why: d.overdue.why, ...(repeats ? { repeats } : {}), ...(pending ? { pending: true } : {}) }];
      }));
      // Recorded first, as on its way: a pass after a failed send (or a restart before it went in)
      // tries again once RETRY_MS passed, never every pass, and the card says "reminded" only once it went in.
      await store.noteThreadsRechecked(node.id, mark(true)).catch(() => {});
      await markNoteLines(node.id, told, at, true);
      try {
        await sendThreadNote(target.claudeSessionId, threadRecheckMessage(shown, nowMs, lines), node.id);
        await store.noteThreadsRechecked(node.id, mark(false)).catch(() => {});
        await markNoteLines(node.id, told, at, false);
        woken.push(node.id);
        log.task.info('org threads: overdue threads re-check sent', { taskId: node.id, sessionId: target.claudeSessionId, threads: shown.map((d) => d.thread.id), ...(lines.length ? { lines: lines.map((l) => `${l.reason}:${l.thread.id}`) } : {}) });
      } catch (err) {
        log.task.warn('org threads: overdue re-check not delivered', { taskId: node.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
    // threads_explicit_open: a node whose open-thread list is HELD_WAKE_MS old gets it with a note of its own; one this pass woke has it on that note.
    woken.push(...await (await import('./threads-held-wake.js')).runHeldWake(nodes.filter((n) => !woken.includes(n.id)), nowMs));
  } catch (err) {
    log.task.warn('org threads: overdue re-check pass failed', { error: err instanceof Error ? err.message : String(err) });
  } finally {
    passRunning = false;
  }
  return woken;
}

export function startThreadRecheck(): { stop: () => void } {
  // Held here, not only by where the server starts it: on an ephemeral server a copied node's session
  // is the real one's id, so a note there would start a turn in the real session (thread-note-count.ts counts instead).
  if (!recheckPassesRun() || timer) return { stop: () => {} };
  timer = setInterval(() => { void runThreadRecheck(); }, THREAD_RECHECK_SCAN_MS);
  timer.unref?.();
  return { stop: () => { if (timer) clearInterval(timer); timer = null; } };
}
