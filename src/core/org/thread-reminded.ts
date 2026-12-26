/**
 * What the threads' reminder (thread-recheck.ts) asks of a thread, for every reason it has: which messages of his
 * the node owes a word (waitsOnNode), and which of them it was not told of yet (toRemind).
 *
 * 2026-12-26: one thread was rewritten four times in 50 minutes, each time because of a reminder. One named his first
 * question as unanswered after the result to all four of his messages had come, and what the agent wrote about one
 * reminder made the next one.
 */
import { handOffOf, personsReply } from './thread-answer-facts.js';
import type { HandedWorkOf } from './handed-work-read.js';
import { handedClock } from './thread-view.js';
import { isTold, requestsOf, type RequestThread } from './thread-requests.js';
import { repliesUnderHis, unansweredOf, type Status5Thread } from './thread-status5.js';
import { answeredSince } from './answered-since.js';
import { reachedAt, summaryReplyAt } from './thread-reply-standing.js';
import type { OrgThread } from './threads-model.js';

type His = OrgThread['messages'][number];
const last = (...of: Array<string | null | undefined>): string => of.map((x) => x ?? '').sort().pop()!;
/** When what `m` waits for last changed: he wrote it, it went to a task, or that task was done. */
const changedAt = (m: His): string => last(reachedAt(m), m.answer?.handedSettledAt, handOffOf(m)?.at);

/**
 * His messages the reminder may name, oldest first: nobody answered them by the status rule (unansweredOf), and no answer of
 * the node came after them, under any message he sent no earlier or as its word on the whole thread (answeredSince): that one
 * is in front of him, whatever state the thread is in. An answer to a message he sent before it is none (he wrote while that
 * turn ran: 2026-12-24, the reminder was lost), nor are words that only tell how the work goes. One handed to a task counts
 * from when that task was done, or with no result from when it stopped (`handed`: the tasks as they stand): that is newer
 * than what the node told him before. Pure.
 */
export function waitsOnNode(t: OrgThread, handed?: HandedWorkOf): His[] {
  const s = t as unknown as Status5Thread, owed = unansweredOf(s);
  if (!owed.length) return [];
  const real = repliesUnderHis(s, requestsOf(t as unknown as RequestThread)).filter(({ r }) => !isTold(r));
  return t.messages.filter((m) => {
    if (!owed.includes(m.id) || answeredSince(t, m)) return false;
    const hand = handOffOf(m), since = last(changedAt(m), hand && !hand.settledAt && handed ? handedClock(m, handed) : '');
    return !real.some(({ r, asked }) => asked >= m.at && r.at > since);
  });
}

/**
 * The node wrote something after his message `m`, so it is no message with no reply: words of its own, words under one he sent
 * no earlier (one box holds what he wrote in a row), or the thread's summary. Pure.
 */
export function hasWords(t: OrgThread, m: His): boolean {
  const s = t as unknown as Status5Thread, after = (at: string | undefined) => (at ?? '') > reachedAt(m);
  return !!m.answer || !!m.replies?.length || after(summaryReplyAt(t)) || repliesUnderHis(s, requestsOf(t as unknown as RequestThread)).some(({ r, asked }) => asked >= m.at && after(r.at));
}

const told = (t: OrgThread) => [t.recheck, t.wipTold].filter((x): x is NonNullable<typeof x> => !!x && !x.pending);

const toldOf = (t: OrgThread, m: His): boolean => told(t).some((x) => x.at >= changedAt(m) && (!x.named || x.named.includes(m.id)));

/** The reminder's one read of a thread (toRemind). */
export interface ToRemind {
  /** The messages of his that wait on the node now. */
  waiting: His[];
  /** Those no reminder of any reason named since what each waits for last changed (changedAt). */
  fresh: His[];
  /** One of his went to a task that works: it waits there, on nobody here. */
  elsewhere: boolean;
  /** What the mark holds once `fresh` is named: with them, each he still waits for that was named before, or the next reminder would name it again. */
  named: string[];
}

/**
 * Which of his messages a reminder of any reason may name: each is told of once, and again only when it went to a task after
 * that and the task stopped, or was done. `handed`: the tasks as they stand; one with a task that works waits there. Pure.
 */
export function toRemind(t: OrgThread, handed: HandedWorkOf | undefined): ToRemind {
  const all = waitsOnNode(t, handed), waiting = all.filter((m) => handedClock(m, handed) !== null), fresh = waiting.filter((m) => !toldOf(t, m));
  const owed = unansweredOf(t as unknown as Status5Thread);
  return { waiting, fresh, elsewhere: waiting.length < all.length, named: t.messages.filter((m) => fresh.includes(m) || (owed.includes(m.id) && toldOf(t, m))).map((m) => m.id) };
}

/**
 * The same for a thread no message of his waits on: named by a reminder, and since then he wrote nothing on it and no task
 * it was handed to came back. What the node writes is no news here, or its answer to one reminder would ask for the next. Pure.
 */
export function remindedAlready(t: OrgThread): boolean {
  const at = last(...told(t).map((x) => x.at));
  return !!at && !t.messages.some((m) => (personsReply(m) && reachedAt(m) > at) || (m.answer?.handedSettledAt ?? '') > at);
}
