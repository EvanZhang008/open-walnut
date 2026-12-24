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
 *   told       once per batch (`unseenTold`, its own mark), on the first pass that finds the node
 *              between turns, and never again within UNSEEN_ANSWER_MS of the last ask on the thread;
 *              a mark still pending (a send not confirmed) is tried again each time the retry gap passed.
 *   no answer  Walnut's own Compact leaves the batch alone (askHolds), however long the node takes:
 *              the replies stay as they are until the node answers or he presses Compact himself.
 *              (2026-12-18: the timed fallback that combined them after 15 or 30 minutes was removed.)
 *              A batch the node was asked about is held whether or not a pass could tell the node
 *              now; one never asked about is held only while a pass will ask (thread-recheck.ts
 *              nodeWillBeAsked), else Compact by itself combines it as before.
 *
 * Pure but for the switches the boxes read.
 */
import { COMPACT_AUTO_MIN, compactPlan, partMark, type CompactPart, type CompactThread } from './thread-compact.js';
import type { OrgThread, ThreadUnseenTold } from './threads-model.js';
import { cutEnd } from '../text-cut.js';

/** The experiment's id (experimental.ts). */
export const UNSEEN_ASK_ID = 'threads_compact_ask';
/** The fewest unread replies on one thread that make the node be asked: the same as Compact by itself. */
export const UNSEEN_ASK_MIN = COMPACT_AUTO_MIN;
/** The gap between two asks on one thread. */
export const UNSEEN_ANSWER_MS = 15 * 60_000;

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

/** One of a task below carries that task as its `owner` (thread-view.ts). */
type AskThread = OrgThread & { owner?: { task_id: string; title: string } } & CompactThread & { unseenTold?: ThreadUnseenTold };

/** The name of a batch: its newest reply, the time of its words and their mark (a reply written anew is a new batch). Pure. */
export const batchOf = (newest: Pick<CompactPart, 'id' | 'at' | 'text'>): string => `${newest.id}@${newest.at}#${partMark(newest.text)}`;

/** The batch on this thread now, or null. `node`: the task whose Threads hold it. */
export function unseenBatchOf(t: AskThread, node: string, shared: ReadonlySet<string>, now: number): UnseenBatch | null {
  if (t.closed || t.movedTo || t.owner || t.state === 'needs') return null;
  const plan = compactPlan(t, shared, now, UNSEEN_ASK_MIN, false);
  if (plan.why || plan.parts.length < UNSEEN_ASK_MIN) return null;
  const newest = plan.parts[plan.parts.length - 1]!;
  return { batch: batchOf(newest), count: plan.parts.length, newestAt: newest.at, node, openings: plan.parts.slice(-UNSEEN_OPENINGS).map((p) => replyOpening(p.text)) };
}

const sinceMs = (iso: string | undefined, now: number): number => now - Date.parse(iso ?? '');

/**
 * The batch the node is asked about now, or null: once per batch, never within UNSEEN_ANSWER_MS of
 * the last ask. A mark still pending (a send not confirmed) is tried again once `retryMs` passed
 * since the last try, however old it is: Walnut's own Compact holds the batch meanwhile, so a retry
 * that stopped would leave it held without the node ever being asked.
 */
export function unseenAskDue(t: AskThread, node: string, shared: ReadonlySet<string>, now: number, retryMs: number): UnseenBatch | null {
  const b = unseenBatchOf(t, node, shared, now);
  if (!b) return null;
  const told = t.unseenTold;
  if (told?.pending && told.batch === b.batch) { const since = sinceMs(told.at, now); return since >= retryMs ? b : null; }
  if (told?.batch === b.batch || (told && sinceMs(told.at, now) < UNSEEN_ANSWER_MS)) return null;
  return b;
}

/**
 * Walnut's own Compact leaves this thread's batch to its node, with no time limit: a batch the node
 * was told about (its `unseenTold` names this batch, the send confirmed) always, and one not told yet
 * (no mark, or a pending one whose send was never confirmed) only while a pass will ask (`willAsk`,
 * thread-recheck.ts nodeWillBeAsked): a pending ask no pass will retry is never held for good. Only
 * the node's answer or his own Compact combines a held batch. Pure.
 */
export function askHolds(t: AskThread, node: string, shared: ReadonlySet<string>, now: number, willAsk: boolean): boolean {
  const b = unseenBatchOf(t, node, shared, now);
  if (!b) return false;
  const told = t.unseenTold;
  return willAsk || (told?.batch === b.batch && !told.pending);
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
  + 'Nothing is deleted or marked read; the earlier replies stay in a fold he can open or undo. With no answer they stay as they are.';

/** What stands for UNSEEN_HEAD once the conversation holds it (hints/standing-lines.ts). */
export const UNSEEN_HEAD_SHORT = 'The threads listed first hold several replies he has not read. Choose with thread_compact "keep" how he reads each, so nothing he needs stays hidden: '
  + '"apart" for different things, "combined" with "text" when the newest lacks what an earlier one holds, "latest" only for older steps of the same work.';

/** One thread's line. Pure. */
export function unseenLine(t: Pick<AskThread, 'id' | 'title'>, b: UnseenBatch, ago: string): string {
  const earlier = b.count - b.openings.length;
  const opens = b.openings.map((o, i) => `(${earlier + i + 1}) ${JSON.stringify(o)}`).join(' ');
  return `- ${t.id} ${JSON.stringify(t.title)}: ${b.count} replies he has not read, the newest ${ago}${earlier > 0 ? `; the newest ${b.openings.length}` : ''}: ${opens}. thread_compact {"thread":"${t.id}","keep":"..."}`;
}
