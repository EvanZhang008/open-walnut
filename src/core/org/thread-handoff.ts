/**
 * A hand-off's outcome and the lines it says (thread-handoff-run.ts handOffThread), and the one decision
 * of the experiment `threads_one_id` at a hand-off (thread-one-id.ts oneIdDecision): made before the
 * send, so the message that hands the work over tells the task which thread it is
 * (sameIdLineBeforeSend: task_send and task_start; a create's first message gets it from the op),
 * and again at the move, which wins: when the thread changed in between, the task hears the move in
 * one line on its next message, as before (2026-11-25, the lead's review: in the turn that receives
 * the work the task must already know its thread).
 *
 * And the hand-off no thread was named for (awaitingThreads): a node that hands work on while one
 * message of his waits for its answer is handing that message's work on, so the thread it is on
 * lists the task by itself and his card carries the link to who has it (2026-11-23, the user asked
 * where the link was, on a card that said his words had gone to a team). Naming `thread` was a rule
 * in the prompt only: in five days of real use, 22 of 58 sends a node made while answering him
 * named none and left his card with no task on it. Only the plain case is listed by itself (one
 * thread waiting, a task that is no Org node, in the sender's own team when the sender is a lead);
 * anything else is named in the op's outcome with the call that does it (review 2026-11-28: with
 * two threads waiting each would list the other's task, and a node listed on a thread never
 * completes, so the thread would never end).
 */
import { threadIdNow, type MoveEnd, type OrgThread, type ThreadMessage } from './threads-model.js';
import type { FollowTask, OrgPlaces } from './thread-follow.js';
import { keepsThreads } from './keeps-threads.js';
import { isBelow, oneIdDecision, oneIdOn, openTask, quotedTaskLine, sameIdTaskLine, type OneIdDecision } from './thread-one-id.js';

export interface HandOffResult {
  /**
   * `same_card`: moved to the task itself under threads_one_id; the caller shows that one card
   * (thread-one-id-view.ts). `quoted`: no thread was named, and the handed text quoted his words
   * waiting on it (threads_hand_quoted, thread-hand-quote.ts): it went as if named.
   */
  moved: Array<{ id: string; title: string; to: MoveEnd; same_card?: true; quoted?: true }>;
  /**
   * `stays`: why it stayed on the caller with threads_one_id on. `guessed`: no thread was named and
   * his message waiting on this one made it the thread (awaitingThreads); `was`: its tasks before.
   * `quoted`: as on `moved`.
   */
  linked: Array<{ id: string; title: string; stays?: string; guessed?: { was: string[] }; quoted?: true }>;
  /**
   * No thread was named and none was linked by itself: the threads his waiting messages are on, and
   * the task the work went to. `node`: that task is an Org node, which a thread never lists (the
   * thread goes to it whole: thread_move).
   */
  unnamed?: { task: string; threads: Array<{ id: string; title: string }>; more?: number; node?: true };
  /** Why the named thread was not handed on. */
  refused?: string;
}

/** A message of his with no answer counts as what the node is answering for this long. */
export const AWAITING_MAX_MS = 12 * 3600_000;
/**
 * How long a quoted hand-off's mark waits for its turn end before the follow pass drops it
 * (thread-hand-quote-settle.ts QUOTE_SETTLE_AFTER_MS), and how late a host's drained hand-off may
 * still be read for a guess or a quote (thread-handoff-run.ts HOST_HANDOFF_GUESS_MS): one window, so
 * a drained quote is never marked older than its settle allows.
 */
export const HAND_QUOTE_WINDOW_MS = 5 * 60_000;
/** How many waiting threads an outcome names (the last ones he wrote in). */
export const AWAITING_NAMED_MAX = 3;

/**
 * The threads a node is answering now: its open threads that hold a message of his with no answer
 * yet, sent after the node last answered him (an older one with none is not what this turn is
 * about) and within AWAITING_MAX_MS. His answer to a letter is left out: its answer is read on the
 * letter's own thread, so here it would wait for its whole time. The one he wrote in last comes
 * first. `threads`: every thread of the node, closed ones too (their answers say when it last
 * spoke). Pure.
 */
export function awaitingThreads(threads: readonly OrgThread[], nowMs: number): OrgThread[] {
  return awaitingMessages(threads, nowMs).map((x) => x.thread);
}

/**
 * The same reading as awaitingThreads, with the messages of his that wait on each thread (the
 * quote rule compares them: thread-hand-quote.ts). Pure.
 */
export function awaitingMessages(threads: readonly OrgThread[], nowMs: number): Array<{ thread: OrgThread; messages: ThreadMessage[] }> {
  let spoke = '';
  for (const t of threads) for (const m of t.messages) if (m.answer?.at && m.answer.at > spoke) spoke = m.answer.at;
  const waiting = (t: OrgThread): ThreadMessage[] => t.messages.filter((m) => {
    if (m.answer || m.letter || m.at <= spoke) return false;
    const ms = Date.parse(m.at);
    return Number.isFinite(ms) && nowMs - ms <= AWAITING_MAX_MS;
  });
  const latest = (ms: readonly ThreadMessage[]): string => ms.reduce((at, m) => (m.at > at ? m.at : at), '');
  return threads
    .filter((t) => !t.closed && !t.movedTo)
    .map((t) => { const messages = waiting(t); return { thread: t, messages, at: latest(messages) }; })
    .filter((x) => x.at)
    .sort((a, b) => b.at.localeCompare(a.at))
    .map(({ thread, messages }) => ({ thread, messages }));
}

const q = (s: string) => JSON.stringify(s);

const NO_THREADS = 'Only Main, a lead or a task with Threads on keeps Threads: no thread was handed on.';

/** Who hands work on and to which task, or why no thread goes with it. `prefix`: `target` may be a unique id prefix. */
export async function handOffParties(callerSid: string | undefined, targetRef: string, opts: { prefix?: boolean } = {}): Promise<{ from: FollowTask; target: FollowTask; p: OrgPlaces } | { refused: string }> {
  const { resolveBoardCaller } = await import('../boards/board-team.js');
  const caller = await resolveBoardCaller(callerSid);
  if (caller.kind !== 'task') return { refused: NO_THREADS };
  const { orgTasks } = await import('./org-store.js');
  const p = (await import('./thread-follow.js')).orgPlaces(await orgTasks());
  const from = p.byId.get(caller.taskId);
  const named = opts.prefix && !p.byId.has(targetRef) ? (await import('../../lib/id-ref.js')).matchIdRef(p.byId.values(), targetRef) : [];
  const target = p.byId.get(targetRef) ?? (named.length === 1 ? named[0] : undefined);
  if (!from || !keepsThreads(from)) return { refused: NO_THREADS };
  if (!target) return { refused: `No task ${targetRef}: no thread was handed on.` };
  return { from, target, p };
}

/** The line an op's outcome carries about a hand-off (empty when there was none). */
export function handOffLine(r: HandOffResult | null | undefined): string {
  if (!r) return '';
  const parts: string[] = [];
  // threads_hand_quoted: a thread nobody named says why it went.
  const head = (x: { id: string; title: string; quoted?: true }) => `Thread ${x.id} ${q(x.title)}${x.quoted ? ' (taken from his words you quoted; you named no thread)' : ''}`;
  for (const m of r.moved) parts.push(`${head(m)} ${m.same_card ? `is on ${m.to.title}'s Threads now, same id: your Threads show that one card while it has something for the user` : `moved to ${m.to.title}'s Threads with the work; it is closed on yours`}.`);
  for (const l of r.linked) {
    parts.push(l.guessed
      // No thread named: what was linked and the call that takes it off, in one line.
      ? `Thread ${l.id} ${q(l.title)} lists this task now: his message waiting on it is what you are answering, and you named no thread. Not for it: thread_update ${JSON.stringify({ id: l.id, tasks: l.guessed.was })}.`
      : l.quoted
        // threads_hand_quoted: listed at the send; the sender's turn end decides the rest (thread-hand-quote.ts quoteSettleDecision).
        ? `${head(l)} lists this task now. When your turn ends it goes with the work as if you had named it, unless your reply answers it or asks him, or you quoted it to another task too.`
        : `${head(l)} lists this task now${l.stays ? `; it stays on yours: ${l.stays}` : ''}.`);
  }
  if (r.unnamed?.threads.length) {
    const u = r.unnamed;
    const names = u.threads.map((t) => `${t.id} ${q(t.title)}`).join(', ') + (u.more ? ` and ${u.more} more` : '');
    parts.push(`You named no thread, and his messages waiting for your answer are on ${names}: none lists this task. For the one this work is for: ${u.node
      ? `thread_move ${JSON.stringify({ id: u.threads[0].id, to: u.task })} hands the thread to that node`
      : `thread_update ${JSON.stringify({ id: u.threads[0].id, add_tasks: [u.task] })} (a thread whose tasks all work in another team goes there with them)`}.`);
  }
  if (r.refused) parts.push(r.refused);
  return parts.join(' ');
}

/**
 * Pure: the one-id decision for the thread `from` names, handing work to `target`, whose work is in
 * node `to` (thread-follow.ts ownerNodeOf, given only when `from` is an Org node). A node's own team
 * is the tasks whose node it is; a task's, the tasks below it.
 */
export function sameIdDecision(input: { from: FollowTask; target: FollowTask; thread: OrgThread; to: FollowTask | undefined; p: OrgPlaces }): OneIdDecision {
  const { from, target, to, p } = input;
  return oneIdDecision({
    on: true, from, target, thread: input.thread,
    ownTeam: to ? to.id === from.id : isBelow(target, from.id, p.byId),
    isOpen: (id) => { const t = p.byId.get(id); return !!t && openTask(t); },
  });
}

/**
 * The line the handing message carries; the named threads it told the task of (handOffThread's
 * `told`); and, with no thread named, the threads whose waiting words of his the text quotes
 * (`quoted`, with those messages: handOffThread reads this same answer; absent when none was looked for).
 */
export interface LineBeforeSend { line: string; told: string[]; quoted?: Array<{ thread: string; messages: string[] }> }
export const NO_LINE: LineBeforeSend = { line: '', told: [] };

/**
 * Before the send: the line the message that hands the work over carries when the thread it names
 * will go to the target under its id (sameIdDecision), else none. With no thread named, the threads
 * the handed `text` quotes his waiting words from (experiment threads_hand_quoted,
 * thread-hand-quote.ts quotedMatches): the send only lists the task on them and they may move at
 * the sender's turn end, so their line says only what holds either way (quotedTaskLine). Reads
 * only; the hand-off runs after the send succeeded (handOffThread), so a failed send changes
 * nothing. `target`: a task id or a unique prefix of one. Never throws.
 */
export async function sameIdLineBeforeSend(input: { callerSid?: string; target?: string; threadId?: string; text?: string }): Promise<LineBeforeSend> {
  if (!input.target || !(input.threadId || input.text) || !(await oneIdOn())) return NO_LINE;
  try {
    const quote = input.threadId ? null : await import('./thread-hand-quote.js');
    if (quote && !(await quote.handQuotedOn())) return NO_LINE;
    const follow = await import('./thread-follow.js');
    const parties = await handOffParties(input.callerSid, input.target, { prefix: true });
    if ('refused' in parties) return NO_LINE;
    const { from, target, p } = parties;
    const { readThreads } = await import('./threads-store.js');
    // The thread as it is named there now: an id a merge put under another thread names that one.
    const file = await readThreads(from.id);
    const matches = quote ? quote.quotedMatches({ threads: file.threads, text: input.text!, nowMs: Date.now(), target: target.id }) : [];
    const picked = quote ? matches.map((m) => m.thread) : file.threads.filter((x) => x.id === threadIdNow(file, input.threadId!) && !x.closed);
    const to = follow.handOffTo(from, target, p);
    const moving = picked.filter((t) => sameIdDecision({ from, target, thread: t, to, p }).move);
    if (!quote) return { line: moving.map((t) => sameIdTaskLine(t.id, t.title)).join(' '), told: moving.map((t) => t.id) };
    const holder = (await import('./org-tree.js')).orgDisplayTitle(from);
    return { line: moving.map((t) => quotedTaskLine(t.id, t.title, holder)).join(' '), told: [], quoted: matches.map((m) => ({ thread: m.thread.id, messages: m.messages })) };
  } catch {
    return NO_LINE;
  }
}

/** The message that hands the work over, with the task's line after its words. */
export function withSameIdLine(text: string, line: string): string {
  return line ? `${text}\n\n${line}` : text;
}
