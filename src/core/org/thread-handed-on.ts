/**
 * A reply that only hands his request on is no answer to it (threads_reply_is_card, 2026-12-03: a
 * lead's reply said it had passed a new complaint of his to a task; filed as that message's answer,
 * the card no longer read as his question still waiting, and Walnut's own merge moved it onto an
 * older answered card of the task). Such a reply is holding words, the one fact every reader already
 * asks (ThreadAnswer.interim, thread-answer-facts.ts): his message keeps its waiting row, is owed, is
 * reminded about, and the next result fills it (mayFillHeld). `handedTo` says with whom it is.
 *
 * Known by what the turn DID, never by reading its words:
 *  - the thread is `pending` when the answer is filed (the node set it handed off), or
 *  - the node gave the thread's work to a task after his message and no later than the answer
 *    (`noteHandedOn`: task_create, task_send or task_start naming the thread, or listing it by
 *    itself, thread-follow.ts handOffThread; or a node's write that added a task to the thread,
 *    threads-store.ts patchThread), and the thread is in no result state (answered, needs) that the
 *    node set itself: a result state a line wrote (`lineState`, the status answer's or a card line's
 *    state) after a hand-off is that line's reading of the hand-off, not a result (2026-12-03: the
 *    status answer of the hand-off's turn called it answered; the chat's read may come after it).
 * A reply's part from a line in answered, done or needs is the node's real answer and is never
 * touched (a node may answer and hand a follow-up on: that text-only case is the answered check's,
 * thread-answered-check.ts). A letter's answer neither: nothing fills a letter note's answer.
 *
 * The record of hand-offs is in memory, bounded: after a restart only the `pending` state holds an
 * answer, which only files it as before. With the switch off nothing here runs.
 * Guard: tests/core/org/reply-part-answers-guard.test.ts (every answer setAnswers files goes through handOffHold).
 */
import type { OrgThread, ThreadAnswer, ThreadMessage } from './threads-model.js';
import { replyIsCardNow } from './reply-is-card-switch.js';

const NODES_MAX = 2000;
const NOTES_MAX = 32;
/** A hand-off older than this is no turn the answers still being read belong to. */
const KEEP_MS = 24 * 3600_000;
/** The tasks an answer names, at most. */
export const HANDED_TO_MAX = 6;

/** Per node: `${threadId}` -> hand-offs, oldest first. */
const notes = new Map<string, Map<string, Array<{ at: string; tasks: string[] }>>>();

/** Node `taskId` gave the work of thread `threadId` to these tasks now (`at`, ISO). */
export function noteHandedOn(taskId: string, threadId: string, tasks: readonly string[], at: string = new Date().toISOString()): void {
  if (!taskId || !threadId) return;
  const mine = notes.get(taskId) ?? new Map<string, Array<{ at: string; tasks: string[] }>>();
  const cut = new Date(Date.parse(at) - KEEP_MS).toISOString();
  const list = [...(mine.get(threadId) ?? []).filter((n) => n.at >= cut), { at, tasks: [...new Set(tasks.filter(Boolean))] }].slice(-NOTES_MAX);
  mine.set(threadId, list);
  notes.delete(taskId);
  notes.set(taskId, mine);
  while (notes.size > NODES_MAX) notes.delete(notes.keys().next().value!);
}

/** The tasks node `taskId` gave thread `threadId`'s work to after `after` and no later than `upTo`; undefined for none. */
export function handedOnIn(taskId: string, threadId: string, after: string, upTo: string): string[] | undefined {
  const hits = (notes.get(taskId)?.get(threadId) ?? []).filter((n) => n.at > after && n.at <= upTo);
  return hits.length ? [...new Set(hits.flatMap((n) => n.tasks))] : undefined;
}

/**
 * When thread `threadId`'s work was last given away after his message `m`, on the server's clock:
 * the newest hand-off noted, else his message's own time (a restart forgot the record, or the node
 * only set it pending). A status answer about a turn that began after it may fill the hand-off's
 * holding words (threads-model.ts updateThread); one about the hand-off's own turn may not. Never
 * the answer's `at`: that is the transcript's clock, which may run ahead of the server's.
 */
export function handedOnAt(taskId: string, threadId: string, m: Pick<ThreadMessage, 'at'>): string {
  const hits = (notes.get(taskId)?.get(threadId) ?? []).filter((n) => n.at > m.at);
  return hits.length ? hits[hits.length - 1].at : m.at;
}

/** Tests only. */
export function resetHandedOn(): void {
  notes.clear();
}

/** The states that say the node's result is in, or that it asks him: a hand-off in them is not what the thread stands on. */
const RESULT_STATES: ReadonlySet<string> = new Set(['answered', 'needs']);

/**
 * Whether `a`, filed under his message `m` on `t`, is a reply that handed the request on: the rule
 * above, with `handed` the tasks this turn gave the thread's work to (handedOnIn), if any. Pure.
 */
export function holdsHandOff(t: Pick<OrgThread, 'state' | 'lineState'>, m: Pick<ThreadMessage, 'via'>, a: Pick<ThreadAnswer, 'part' | 'interim' | 'from'>, handed: readonly string[] | undefined): boolean {
  if (m.via === 'letter' || a.from === 'letter') return false;
  // A line's real answer (answered, done, needs) is the node's word: never read as a hand-off.
  if (a.part && !a.interim) return false;
  return t.state === 'pending' || (!!handed && !(RESULT_STATES.has(t.state) && !t.lineState));
}

/**
 * The one place that decides whether an answer filed under a message of his is holding words
 * because its turn handed the thread on (thread-answer-write.ts setAnswers asks it for every
 * answer it files): `a` as given, or `a` marked `interim` with `handedTo` (the tasks the turn gave
 * the work to, else the thread's own). Switch off: `a` as given. Pure but for the switch and the record.
 */
export function handOffHold(taskId: string, t: Pick<OrgThread, 'id' | 'state' | 'tasks' | 'lineState'>, m: Pick<ThreadMessage, 'via' | 'at'>, a: ThreadAnswer): ThreadAnswer {
  if (!replyIsCardNow()) return a;
  const handed = handedOnIn(taskId, t.id, m.at, a.at);
  if (!holdsHandOff(t, m, a, handed)) return a;
  const to = [...new Set([...(handed ?? []), ...(t.tasks ?? [])])].slice(0, HANDED_TO_MAX);
  // `handedTo` marks a hand-off's holding words, empty when no task is known (a thread set pending with none listed).
  return { ...a, interim: true, handedTo: to };
}
