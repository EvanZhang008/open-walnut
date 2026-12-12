/**
 * A reply that only hands his request on is no answer to it (threads_reply_is_card, 2026-12-03: a
 * lead's reply said it had passed a new complaint of his to a task; filed as that message's answer,
 * the card no longer read as his question still waiting, and Walnut's own merge moved it onto an
 * older answered card of the task). Such a reply is holding words, the one fact every reader already
 * asks (ThreadAnswer.interim, thread-answer-facts.ts): his message keeps its waiting row, is owed, is
 * reminded about, and the next result fills it (mayFillHeld). `handedTo` says with whom it is.
 *
 * Known by what the turn DID, never by reading its words. A hand-off is noted only where the node
 * itself gave the work away on purpose (review round 1, S2):
 *  - a task op naming the thread (task_create, task_send or task_start with `thread`, or `hands_on`
 *    for the threads that list the task), or a quoted hand-off settled (threads_hand_quoted), each
 *    through thread-handoff-run.ts holdForHandOff; the quoted one's reply was filed before it was
 *    decided, so it is held after the fact (heldAfterHandOff); never the guessed link
 *    of a send that named none (linkAwaiting), which keeps its chip and notes nothing;
 *  - the node's own thread_update (by `task:<node>`, routes/org-threads-v1.ts) that adds or names a
 *    task, or that puts the thread in pending (S1: his Acknowledge, a snooze, Walnut's own park or a
 *    letter's tasks never count).
 * The note is kept under each message of his that waited on the thread then (no answer yet, or only
 * holding words), by its id (M1): an id goes with the message through every merge, split, move and
 * the answered check's group merge, so no chain of `mergedFrom` is walked, and the note needs no
 * window opening at his message (it was made while the message waited, so after it).
 *
 * A whole reply (the chat's read, the answered check's judged one) filed under a noted message is
 * held, unless the node itself set a result state (answered, needs) on the thread: a result state a
 * line wrote (`lineState`) after a hand-off is that line's reading of the hand-off. The upper end is
 * the turn's end on the server's clock, which the filing door knows (`upTo`, S3: never the
 * transcript's time against the server's). A reply's part is the line's word and is never held here;
 * a part above a working or waiting line in the turn that handed the request on is the hand-off's
 * row (handedThisTurn, filed with `handedTo` by reply-part-answers.ts, never the card's description),
 * and so is a part whose line says no state (a merge line's words: handedByStatelessLine), as the whole
 * reply would be, and a holding part that takes a hand-off's place keeps its `handedTo` (thread-answer-write.ts fileAnswer).
 *
 * The record is in memory, bounded: after a restart nothing holds an answer, which only files it as
 * before. With the switch off nothing here changes an answer.
 * Guard: tests/core/org/reply-part-answers-guard.test.ts (every answer setAnswers files goes through
 * handOffHold; the notes are made only at the doors above; every write of a thread's task list is listed).
 */
import type { OrgThread, ThreadAnswer, ThreadMessage, ThreadPatch } from './threads-model.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import { isInterim, waitsForAnswer } from './thread-answer-facts.js';

/** Messages remembered, at most (the oldest go first). */
const MESSAGES_MAX = 5000;
/** Hand-offs kept per message. */
const NOTES_MAX = 8;
/** A hand-off older than this is no turn the answers still being read belong to. */
const KEEP_MS = 24 * 3600_000;
/** The tasks an answer names, at most. */
export const HANDED_TO_MAX = 6;

/** `asks`: the reply requests the hand-off made (rq-..., session-requests.ts), when it made one. */
interface HandOff { at: string; tasks: string[]; asks?: string[] }
/** His message's id -> the hand-offs made while it waited, oldest first. */
const notes = new Map<string, HandOff[]>();

/**
 * The messages of his on `t` a hand-off now covers: each still waits for its answer (none, or holding
 * words), and was written by `upTo` when given (a send drained after he wrote more). Pure.
 */
export function waitingMessageIds(t: Pick<OrgThread, 'messages'>, upTo?: string): string[] {
  const by = upTo ? Date.parse(upTo) : NaN;
  return t.messages.filter((m) => m.via !== 'letter' && waitsForAnswer(t, m) && !(Date.parse(m.at) > by)).map((m) => m.id);
}

/**
 * The node gave the work of thread `t` to `tasks` now (`at`, the server's clock): noted under each
 * message of his waiting there, with the reply requests the hand-off made (`asks`), which the holding
 * words keep (ThreadAnswer.handedAsks) so the result of those requests can be told later.
 * `waitedBy`: only his messages written by then (a host's send drained later, `at` its send time).
 */
export function noteHandedOn(t: Pick<OrgThread, 'messages'>, tasks: readonly string[], at: string = new Date().toISOString(), asks: readonly string[] = [], waitedBy?: string): void {
  const ids = waitingMessageIds(t, waitedBy);
  if (!ids.length) return;
  const cut = new Date(Date.parse(at) - KEEP_MS).toISOString();
  const named = [...new Set(tasks.filter(Boolean))];
  const asked = [...new Set(asks.filter(Boolean))];
  for (const id of ids) {
    const list = [...(notes.get(id) ?? []).filter((n) => n.at >= cut), { at, tasks: named, ...(asked.length ? { asks: asked } : {}) }].slice(-NOTES_MAX);
    notes.delete(id);
    notes.set(id, list);
  }
  while (notes.size > MESSAGES_MAX) notes.delete(notes.keys().next().value!);
}

/**
 * What the node's own thread_update gave the thread's work to (S1, S2): the tasks it added or named
 * anew, else the thread's own tasks when it put the thread in pending; null when it gave nothing
 * away. `was`: the thread before the write, `after`: as written. Pure.
 */
export function handedByWrite(was: Pick<OrgThread, 'tasks'> | undefined, patch: Pick<ThreadPatch, 'tasks' | 'add_tasks' | 'state'>, after: Pick<OrgThread, 'tasks'>): string[] | null {
  const added = [...(patch.add_tasks ?? []), ...(patch.tasks ?? []).filter((x) => !(was?.tasks ?? []).includes(x))];
  if (added.length) return added;
  return patch.state === 'pending' ? [...(after.tasks ?? [])] : null;
}

/** The tasks his message `id` was handed to, by hand-offs no later than `upTo` (the server's clock; none = any); undefined for none. */
export function handedOnFor(id: string, upTo?: string): string[] | undefined {
  const hits = (notes.get(id) ?? []).filter((n) => !upTo || n.at <= upTo);
  return hits.length ? [...new Set(hits.flatMap((n) => n.tasks))] : undefined;
}

/**
 * What this turn handed on of `his`, the messages of his on a thread the turn answered (reply-part.ts
 * turnMessages): the tasks of the hand-offs noted under them within the turn, after its start
 * (`after`) and by its end (`upTo`, the server's clock), an empty list when such a hand-off named none;
 * undefined when the turn handed none of them on. The one reading of "this line's words are a
 * hand-off's" (2026-12-03): a part above a working or waiting line in that turn is filed as the
 * hand-off's row, with `handedTo` (reply-part-answers.ts), and is never the card's description,
 * whatever its length: its line writes the state and the latest line (reply-card.ts cardLines). Pure but for the record.
 */
export function handedThisTurn(his: readonly Pick<ThreadMessage, 'id'>[], turn: { after?: string; upTo: string } | undefined): string[] | undefined {
  if (!turn) return undefined;
  const hits = his.flatMap((m) => (notes.get(m.id) ?? []).filter((n) => n.at <= turn.upTo && (!turn.after || n.at > turn.after)));
  return hits.length ? [...new Set(hits.flatMap((n) => n.tasks))].slice(0, HANDED_TO_MAX) : undefined;
}

/**
 * The reply requests the hand-offs noted under `his` made, no later than `upTo` and after `after` when
 * given (the same hand-offs handedOnFor and handedThisTurn read). Pure but for the record.
 */
export function handedAsksOf(his: readonly Pick<ThreadMessage, 'id'>[], upTo?: string, after?: string): string[] {
  const hits = his.flatMap((m) => (notes.get(m.id) ?? []).filter((n) => (!upTo || n.at <= upTo) && (!after || n.at > after)));
  return [...new Set(hits.flatMap((n) => n.asks ?? []))].slice(0, HANDED_TO_MAX);
}

/** Tests only. */
export function resetHandedOn(): void {
  notes.clear();
}

/** The states that say the node's result is in, or that it asks him: a hand-off in them is not what the thread stands on. */
const RESULT_STATES: ReadonlySet<string> = new Set(['answered', 'needs']);

/**
 * Whether `a`, filed under his message `m` on `t`, is a reply that handed the request on: the rule
 * above, with `handed` the tasks a hand-off noted under `m` gave the work to (handedOnFor), if any. Pure.
 */
export function holdsHandOff(t: Pick<OrgThread, 'state' | 'lineState'>, m: Pick<ThreadMessage, 'via'>, a: Pick<ThreadAnswer, 'part' | 'from'>, handed: readonly string[] | undefined): boolean {
  if (m.via === 'letter' || a.from === 'letter') return false;
  // A line's part is the line's word, held or not by its own state (R4).
  if (a.part) return false;
  return !!handed && !(RESULT_STATES.has(t.state) && !t.lineState);
}

/**
 * The tasks his message `m` on `t` was handed to, when words filed under it by a line that says no state of its own
 * (a merge line's words on the thread his message is on now: reply-card-merged.ts carrierOf) are that hand-off's
 * holding words; undefined when they are his answer. Such words read as the whole reply does (handOffHold), message
 * by message: the hand-offs noted under `m` by `upTo` (handedOnFor), unless the node set a result state on `t`
 * (holdsHandOff). So a later worded merge while the task still works stays holding words (2026-12-12: a reply whose
 * only line merged his newer thread into the older one, after handing that request on, was filed as his answer). The
 * words of a close or decision line left behind by a merge keep that line's reading and never come here. Pure but for the record.
 */
export function handedByStatelessLine(t: Pick<OrgThread, 'state' | 'lineState'>, m: Pick<ThreadMessage, 'id' | 'via'>, upTo?: string): string[] | undefined {
  const handed = handedOnFor(m.id, upTo);
  return holdsHandOff(t, m, {}, handed) ? handed : undefined;
}

/**
 * The one place that decides whether an answer filed under a message of his is holding words
 * because its turn handed the thread on (thread-answer-write.ts setAnswers asks it for every
 * answer it files): `a` as given, or `a` marked `interim` with `handedTo` (the tasks the hand-off
 * gave the work to, else the thread's own). `upTo`: the end of the turn the answer is from, on the
 * server's clock. Switch off: `a` as given. Pure but for the switch and the record.
 */
export function handOffHold(t: Pick<OrgThread, 'state' | 'tasks' | 'lineState'>, m: Pick<ThreadMessage, 'id' | 'via'>, a: ThreadAnswer, upTo?: string): ThreadAnswer {
  if (!replyIsCardNow()) return a;
  const handed = handedOnFor(m.id, upTo);
  if (!holdsHandOff(t, m, a, handed)) return a;
  const to = [...new Set(handed!.length ? handed! : t.tasks ?? [])].slice(0, HANDED_TO_MAX);
  const asks = handedAsksOf([m], upTo);
  // `handedTo` marks a hand-off's holding words, empty when no task is known (a thread the node set pending with none listed).
  return { ...a, interim: true, handedTo: to, ...(asks.length ? { handedAsks: asks } : {}) };
}

/**
 * `t` with the replies under his messages `ids` that were filed before this hand-off was decided
 * held as its words now (threads_hand_quoted: the turn's reply is read under his quoted message at the
 * turn's end, and the hand-off settles after it, thread-hand-quote-settle.ts). The same rule and the
 * same fields as handOffHold (holdsHandOff; `interim` with `handedTo`), so every reader sees one kind of
 * holding words. Never an answer the answered check judged his answer (`judged`), a line's part, a
 * letter's answer or holding words already. Switch off (threads_reply_is_card): `t` as given. Pure but
 * for the switch.
 */
export function heldAfterHandOff(t: OrgThread, ids: ReadonlySet<string>, tasks: readonly string[], asks: readonly string[] = []): OrgThread {
  if (!replyIsCardNow() || !ids.size) return t;
  const to = [...new Set(tasks.filter(Boolean))].slice(0, HANDED_TO_MAX);
  const asked = [...new Set(asks.filter(Boolean))].slice(0, HANDED_TO_MAX);
  let hit = false;
  const messages = t.messages.map((m) => {
    const a = m.answer;
    if (!ids.has(m.id) || !a || a.judged || isInterim(m) || !holdsHandOff(t, m, a, to)) return m;
    hit = true;
    return { ...m, answer: { ...a, interim: true as const, handedTo: to, ...(asked.length ? { handedAsks: asked } : {}) } };
  });
  return hit ? { ...t, messages } : t;
}
