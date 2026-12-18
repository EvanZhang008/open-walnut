/**
 * The agent decides first (experiment `threads_compact_ask`, on top of Compact, thread-compact.ts):
 * a thread that holds UNSEEN_ASK_MIN or more replies he has not read is named to the node that wrote
 * them, once per batch, in the thread reminder's note (thread-recheck.ts NOTE_REASONS `unseen`). The
 * node knows best whether the newest reply says where it stands, so it decides how he reads them,
 * with the op thread_compact (ops/thread-compact.ts: the Compact route, web/routes/org-threads-compact-v1.ts `keep`):
 *
 *   latest     the newest reply's own words stand for the batch (a Compact record with those words);
 *   combined   one reply of its own words, checked as the small model's are (thread-compact-facts.ts);
 *   apart      each reply stays a box of its own (the record of an Undo: Walnut leaves them apart).
 *
 * Either way nothing is marked read and every original reply stays in the fold (Compact's rules).
 *
 *   the batch  the replies a run of Walnut's own would combine now (compactPlan with COMPACT_AUTO_MIN,
 *              never his own ask), on an open thread of the node's own (one of a task below is
 *              asked on that task's own Threads, where it is stored) that does not wait on his
 *              decision. It is named by its newest reply: a later reply makes a new batch.
 *   told       once per batch (`unseenTold`, its own mark), and never again within UNSEEN_ANSWER_MS of
 *              the last ask on the thread; a mark still pending is tried again after the retry gap.
 *   the wait   while the node has the question (UNSEEN_ANSWER_MS after the note went), or could not be
 *              told yet (in a turn, no session; at most UNSEEN_UNTOLD_MS after the newest reply),
 *              Walnut's own Compact leaves the batch alone (askHolds). After that the thread
 *              reminder's pass runs Compact on it, as it would have run by itself (askFallbackDue).
 *
 * Pure but for the switches the boxes read.
 */
import { COMPACT_AUTO_MIN, compactPlan, partMark, type CompactPart, type CompactThread } from './thread-compact.js';
import type { ThreadUnseenTold } from './threads-model.js';
import { isOpen, type OwnedThread } from './thread-work-ended.js';
import { cutEnd } from '../text-cut.js';

/** The experiment's id (experimental.ts). */
export const UNSEEN_ASK_ID = 'threads_compact_ask';
/** The fewest unread replies on one thread that make the node be asked: the same as Compact by itself. */
export const UNSEEN_ASK_MIN = COMPACT_AUTO_MIN;
/** How long the node has to answer before Walnut combines the replies itself. */
export const UNSEEN_ANSWER_MS = 15 * 60_000;
/** A batch the node could not be told about is held at most this long after its newest reply. */
export const UNSEEN_UNTOLD_MS = 30 * 60_000;

/**
 * What the rule found on a thread: the batch, how many replies, when the newest came, the node whose
 * Threads hold it, and how each of the replies opens (oldest first, the newest UNSEEN_OPENINGS):
 * the node judges by them whether they are steps of one piece of work or different things.
 */
export interface UnseenBatch { batch: string; count: number; newestAt: string; node: string; openings: string[] }

/** How many replies' openings a line shows (the newest ones), and how long each opening is at most. */
export const UNSEEN_OPENINGS = 6;
export const UNSEEN_OPENING_CHARS = 90;

/** A reply's opening: its words on one line, cut at UNSEEN_OPENING_CHARS. Pure. */
export function replyOpening(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length <= UNSEEN_OPENING_CHARS ? one : `${one.slice(0, cutEnd(one, UNSEEN_OPENING_CHARS - 1)).trimEnd()}\u2026`;
}

type AskThread = OwnedThread & CompactThread & { unseenTold?: ThreadUnseenTold };

/** The name of a batch: its newest reply, the time of its words and their mark (a reply written anew is a new batch). Pure. */
export const batchOf = (newest: Pick<CompactPart, 'id' | 'at' | 'text'>): string => `${newest.id}@${newest.at}#${partMark(newest.text)}`;

/** The batch on this thread now, or null. `node`: the task whose Threads hold it. */
export function unseenBatchOf(t: AskThread, node: string, shared: ReadonlySet<string>, now: number): UnseenBatch | null {
  if (!isOpen(t) || t.owner || t.state === 'needs') return null;
  const plan = compactPlan(t, shared, now, UNSEEN_ASK_MIN, false);
  if (plan.why || plan.parts.length < UNSEEN_ASK_MIN) return null;
  const newest = plan.parts[plan.parts.length - 1]!;
  return { batch: batchOf(newest), count: plan.parts.length, newestAt: newest.at, node, openings: plan.parts.slice(-UNSEEN_OPENINGS).map((p) => replyOpening(p.text)) };
}

const sinceMs = (iso: string | undefined, now: number): number => now - Date.parse(iso ?? '');

/**
 * The batch the node is asked about now, or null: once per batch, never within UNSEEN_ANSWER_MS of
 * the last ask, and only while Walnut still holds it for the node (askHolds): a batch its node could
 * not be told about for UNSEEN_UNTOLD_MS, or whose undelivered ask is past its answer time, is
 * combined instead (askFallbackDue), never both. A mark still pending is tried again after `retryMs`.
 */
export function unseenAskDue(t: AskThread, node: string, shared: ReadonlySet<string>, now: number, retryMs: number): UnseenBatch | null {
  const b = unseenBatchOf(t, node, shared, now);
  if (!b) return null;
  const told = t.unseenTold;
  if (told?.pending && told.batch === b.batch) { const since = sinceMs(told.at, now); return since >= retryMs && since < UNSEEN_ANSWER_MS ? b : null; }
  if (told?.batch === b.batch || (told && sinceMs(told.at, now) < UNSEEN_ANSWER_MS)) return null;
  return sinceMs(b.newestAt, now) < UNSEEN_UNTOLD_MS ? b : null;
}

/**
 * Walnut's own Compact leaves this thread's batch alone now: the node was asked less than
 * UNSEEN_ANSWER_MS ago and may still answer, or it has not been told of this batch and its newest
 * reply is less than UNSEEN_UNTOLD_MS old (the note goes on the first pass that finds it between turns).
 */
export function askHolds(t: AskThread, node: string, shared: ReadonlySet<string>, now: number): boolean {
  const b = unseenBatchOf(t, node, shared, now);
  if (!b) return false;
  const told = t.unseenTold;
  if (told && sinceMs(told.at, now) < UNSEEN_ANSWER_MS) return true;
  return told?.batch !== b.batch && sinceMs(b.newestAt, now) < UNSEEN_UNTOLD_MS;
}

/** The batch's wait is over with nothing decided: the pass runs Compact on the thread (thread-recheck.ts). */
export function askFallbackDue(t: AskThread, node: string, shared: ReadonlySet<string>, now: number): boolean {
  return !!unseenBatchOf(t, node, shared, now) && !askHolds(t, node, shared, now);
}

/** The mark of a batch asked about at `at` (ISO): pending before the send, confirmed after it. */
export function unseenToldMark(b: UnseenBatch, at: string, pending: boolean): ThreadUnseenTold {
  return { batch: b.batch, at, ...(pending ? { pending: true } : {}) };
}

/**
 * What the note's head line says once: how the node answers. The call is thread_compact, a Walnut op
 * whose permission Walnut answers itself (ops/thread-compact.ts); `latest` is named last and only for
 * steps of one piece of work, since a node read it as the default (2026-12-17: four of four, three
 * different things among them).
 */
export const UNSEEN_HEAD = 'The threads listed first hold several replies he has not read; each line shows how they open, oldest first. '
  + 'Choose how he reads each with thread_compact and the arguments its line gives, "keep" one of: '
  + '"apart" when they are about different things (the newest alone would hide the others); '
  + '"combined" with "text" when they are one matter and the earlier ones hold what the newest lacks (where it stands now first, then what changed, every number, path and link of the newest kept); '
  + '"latest" only when each earlier reply is an older step of the same work that the newest moved past. '
  + 'Nothing is deleted or marked read; the earlier replies stay in a fold he can open or undo. With no answer in 15 minutes Walnut combines them itself.';

/** One thread's line. Pure. */
export function unseenLine(t: Pick<AskThread, 'id' | 'title'>, b: UnseenBatch, ago: string): string {
  const earlier = b.count - b.openings.length;
  const opens = b.openings.map((o, i) => `(${earlier + i + 1}) ${JSON.stringify(o)}`).join(' ');
  return `- ${t.id} ${JSON.stringify(t.title)}: ${b.count} replies he has not read, the newest ${ago}${earlier > 0 ? `; the newest ${b.openings.length}` : ''}: ${opens}. thread_compact {"thread":"${t.id}","keep":"..."}`;
}
