/**
 * A join that had to wait (experiment threads_join_later, 2026-12-01). With threads_one_matter on, a
 * node's join of a thread of his words into one that waits on his decision is refused on purpose
 * (thread-one-matter.ts joinRefusal): his chat words are never read as his answer to it. In real use
 * a session asked exactly that join, was refused, the decision ended six minutes later, and nothing
 * made the join then: two answered cards about one matter stood for six hours, until the thread
 * check's second read merged them.
 *
 * With the switch on the refusal still refuses, but it carries the join it refused (carryJoin), and
 * the store's locked write that meets it keeps it on the moving thread (`joinAfter`, written by
 * thread-join-due.ts markJoinLater), answering in words that say Walnut makes the join itself after
 * his decision, once the card shows him something again, and that nothing is lost. The first write after which the target no longer waits makes it, in that same
 * write (thread-join-due.ts joinsDue, run by threads-store.ts mutateThreads).
 *
 * This module is the part the model needs: the mark's shape and reader, and the refusal's payload.
 * Types only from the model, so the model can import it.
 */
import { QUEUED_IDS_MAX, type ReplyTurn } from './thread-question.js';
import type { ThreadWriter } from './threads-model.js';

/** On the moving thread: the join refused because `into` waited on his decision, made once it does not. */
export interface ThreadJoinAfter {
  /** The target, as the refused join named it (followed through later merges: threadIdNow). */
  into: string;
  /** When the join was first refused. */
  at: string;
  /** Who asked the join: the deferred merge is made as theirs, by the same rules. */
  by: ThreadWriter;
  /** The reply's turn that asked it, so his words of that turn read answered as in the reply's own join (thread-question.ts mergedState). */
  turn?: ReplyTurn;
  /**
   * The node itself asked it (a refused join it made, thread-join-due.ts markJoinLater, or its decision's
   * fold, thread-decision-fold.ts), with or without a reply turn: with threads_agent_files on, a mark with
   * neither is given up (joinsDue `no_turn`; marks from before this field). An older release drops it on read.
   */
  asked?: true;
}

/** The join a refusal carries: the moving thread, its target, the writer and the turn. */
export interface RefusedJoin extends Omit<ThreadJoinAfter, 'at'> { from: string }

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const validTime = (v: unknown): v is string => isStr(v) && Number.isFinite(Date.parse(v));
/**
 * A turn's queued ids (thread-question.ts ReplyTurn.queued and queuedAll): a list of ids, or the
 * whole turn fenced. A list too long or not one of ids fences the whole turn: never read as
 * "nothing queued" (review 2026-12-05 round 2, R2-S1).
 */
const queuedOf = (v: unknown, all: unknown): { queued?: string[]; queuedAll?: true } => {
  if (all === true) return { queuedAll: true };
  if (v === undefined) return {};
  return Array.isArray(v) && v.length <= QUEUED_IDS_MAX && v.every(isStr) ? (v.length ? { queued: [...v] } : {}) : { queuedAll: true };
};

/** The field as read from disk: kept only whole (its turn dropped when that is broken), else dropped. Pure. */
export function normalizeJoinAfter(v: unknown): ThreadJoinAfter | undefined {
  const x = v as Partial<ThreadJoinAfter> | undefined;
  if (!x || typeof x !== 'object' || !isStr(x.into) || !validTime(x.at) || !isStr(x.by)) return undefined;
  const t = x.turn;
  const turn = t && typeof t === 'object' && isStr(t.sid) && validTime(t.upTo) && (t.after === undefined || validTime(t.after))
    ? { sid: t.sid, upTo: t.upTo, ...(t.after ? { after: t.after } : {}), ...(queuedOf(t.queued, t.queuedAll)) } : undefined;
  return { into: x.into, at: x.at, by: x.by as ThreadWriter, ...(turn ? { turn } : {}), ...(x.asked === true ? { asked: true as const } : {}) };
}

const CARRIED = 'joinLater';

/** The refusal `err` (thrown by mergeThreads) carries the join it refused, for the write that meets it. Returns `err`. */
export function carryJoin<E extends Error>(err: E, join: RefusedJoin): E {
  return Object.assign(err, { [CARRIED]: join });
}

/** The join a refusal carries, or null. Pure. */
export function refusedJoinOf(err: unknown): RefusedJoin | null {
  const j = err && typeof err === 'object' ? (err as Record<string, unknown>)[CARRIED] as RefusedJoin | undefined : undefined;
  return j && isStr(j.from) && isStr(j.into) && isStr(j.by) ? j : null;
}

/**
 * The refusal's words once the join is remembered: it is refused now, Walnut makes it later and
 * when (thread-join-due.ts joinsDue: after his decision, at the first write after which the kept
 * card shows him something again, usually the node's answer there), nothing is lost, nothing to ask
 * again. 2026-12-15 review: the words said "once that decision is made", and an agent waiting for
 * the join right after his answer read it as not made. The hours are JOIN_LATER_MAX_MS
 * (tests/core/org/thread-join-later.test.ts holds them equal).
 */
export function joinLaterWords(from: string, into: string): string {
  return `Thread ${into} waits on his decision, so his words in ${from} do not join it now. `
    + `Walnut has kept this join and makes it by itself, with nothing more from you: after he answers on ${into}, at the first write after which ${into} shows him something again (usually your answer to him there). `
    + `Nothing is lost meanwhile: his words stay in ${from}. If either thread is closed or moves away, ${into} is set pending with no new word on it, ${from} is placed apart or gets a new message of his, or 72 hours pass first, the join is given up and the two stay apart. `
    + `Do not ask the join again. Give ${from} its own line for now; if his words answer that decision, say so on ${into}.`;
}
