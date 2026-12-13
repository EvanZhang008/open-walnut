/**
 * Which open threads the status question lists (2026-11-24, the threads inspection: the question
 * listed the 12 threads changed last, and each line it got moved them first again, so the same 12
 * were rewritten every turn while his VP held 91 open threads; one that needed a line, his words
 * unanswered or overdue, was never asked). The question still lists THREAD_LIST_MAX, picked by
 * need first (needRank), newest within a need. Below the needs (a reaction to ask about, the rest)
 * the ones listed longest ago come first, never listed first of all, so the places left go round:
 * a line that changes nothing writes nothing, so newest first would list the same ones again. A
 * thread with a held title brings the thread it reads like right after it, and an untitled one the
 * threads it may be the subject of (status-thread-title.ts nearThreads), so their merge is asked.
 * Pure, but for the record of when each thread was last listed (in memory, per task).
 */
import { summaryBehindHim, summaryOwed, threadOverdue } from '../org/thread-view.js';
import { asksHimNow } from '../org/thread-summary-content.js';
import { owesAnswer } from '../org/thread-done-kind.js';
import { heldOwed, owesNothingSince } from '../org/answered-since.js';
import { handedWorkNow, type HandedWorkOf } from '../org/handed-work-read.js';
import type { OrgThread } from '../org/threads-model.js';

type Pickable = OrgThread & { asked?: boolean; joined?: unknown; held?: { like: string }; wrote?: boolean; untitled?: boolean; retitle?: boolean; near?: readonly string[]; besideOnly?: boolean };

/**
 * The ranks needRank gives, by name (lower is more need). The table is the one list of them: the
 * reminder (status-thread-remind.ts ASKED_BETWEEN) places each by name, so a new one must be placed.
 */
export const NEED_RANK = { asks: 0, joined: 1, behind: 2, overdue: 3, owed: 4, title: 5, wrote: 6, rest: 7 } as const;
export type NeedName = keyof typeof NEED_RANK;
/** Ranks from here on are no need of a line: they go round by when they were listed last. */
export const ROUND = NEED_RANK.wrote;
const TASKS_MAX = 500;
const listedAt = new Map<string, Map<string, number>>();

/**
 * How much a thread needs a line now: lower is more. His words on the thread after its summary
 * come before a mere reaction to check: on his VP (2026-11-24) "he wrote elsewhere since an answer
 * here" held for 68 of 91 threads, his words on the thread itself for 10. A card an older build
 * stored asking him to decide out of his Needs you is asked first, as a dropped line is
 * (status-thread-asked.ts; the tidy check reads the same words, thread-capture.ts).
 * `overdue: false` leaves the overdue clock out: with threads_reminder on, an overdue thread brings
 * the reminder instead of a line of its own each turn (status-thread-remind.ts).
 * A question of his that holds only holding words is owed whatever its state and description
 * (owesAnswer), and one handed to tasks that all stopped waits on the node for its result now, as
 * his words after the summary do (resultDue). 2026-12-12: once a status answer's words became an
 * answered hand-off card's description (status-thread-line.ts readablePlan), it ranked as the plain
 * rest, so the question after its task finished left it out, behind the 12 that still waited or as a
 * short reminder item already written.
 */
export function needRank(t: Pickable, now: number, opts: { overdue?: boolean } = {}): number {
  return NEED_RANK[needName(t, now, opts)];
}

/** needRank by name. Pure. */
export function needName(t: Pickable, now: number, opts: { overdue?: boolean } = {}): NeedName {
  if (t.asked || (t.state !== 'needs' && asksHimNow(t.reply))) return 'asks';
  if (t.joined || t.held) return 'joined';
  if (summaryBehindHim(t) || resultDue(t)) return 'behind';
  if (opts.overdue !== false && threadOverdue(t, now)) return 'overdue';
  // Holding words the node answered past after his last message are owed no more (answered-since.ts).
  if (summaryOwed(t) || (owesAnswer(t) && !owesNothingSince(t))) return 'owed';
  if (t.untitled || t.retitle) return 'title';
  if (t.wrote) return 'wrote';
  return 'rest';
}

/**
 * A question of his on a hand-off's holding words whose tasks are all known and none works: the
 * node owes its result now. While one works, or with no handed work known, it is no more than owed
 * (the overdue clock reads the same handed work, thread-view.ts threadOverdue). On an answered thread
 * it is owed only by the record (answered-since.ts heldOwed: a settle after the summary), never by
 * the tasks' live state alone. Pure but for the reader.
 */
export function resultDue(t: Pick<OrgThread, 'state' | 'messages' | 'reply' | 'replyAt' | 'reply_by'>, work: HandedWorkOf | undefined = handedWorkNow()): boolean {
  if (!work || t.state === 'needs') return false;
  return t.messages.some((m) => {
    const to = m.answer?.handedTo;
    // The live state, before the settle is stamped, on a thread still in the node's hands; an answered one only by its record (heldOwed).
    return !!to?.length && heldOwed(t, m) && to.every((id) => work(id)?.working === false);
  });
}

/** When the question last listed each of the task's threads. */
export function lastListed(taskId: string): ReadonlyMap<string, number> {
  return listedAt.get(taskId) ?? new Map();
}

/** Record the threads a question listed. */
export function noteListed(taskId: string, ids: readonly string[], now: number = Date.now()): void {
  const cur = listedAt.get(taskId) ?? new Map<string, number>();
  for (const id of ids) cur.set(id, now);
  listedAt.set(taskId, cur);
  if (listedAt.size > TASKS_MAX) listedAt.delete(listedAt.keys().next().value!);
}

/**
 * `listed` (newest first) by need first, newest within a need, the rest by when last listed.
 * `rotate` (threads_reminder): within a need too the one listed longest ago first, so a reminder
 * with more needs than places does not drop the same ones each time. Pure.
 */
export function byNeed<T extends Pickable>(listed: readonly T[], now: number = Date.now(), last: ReadonlyMap<string, number> = new Map(), opts: { rotate?: boolean } = {}): T[] {
  const rows = listed.map((t, i) => ({ t, i, r: needRank(t, now), seen: last.get(t.id) ?? -1 }));
  const sorted = rows.sort((a, b) => Math.min(a.r, ROUND) - Math.min(b.r, ROUND)
    || (a.r >= ROUND ? a.seen - b.seen || a.r - b.r : a.r - b.r || (opts.rotate ? a.seen - b.seen : 0)) || a.i - b.i).map((x) => x.t);
  // A held title's thread is asked beside the one it reads like (status-thread-title.ts).
  const out: T[] = [];
  const placed = new Set<string>();
  const byId = new Map(sorted.map((t) => [t.id, t] as const));
  for (const t of sorted) {
    // Listed only beside the untitled thread that brought it, never for a rank of its own.
    if (placed.has(t.id) || t.besideOnly) continue;
    out.push(t);
    placed.add(t.id);
    // And an untitled one's possible subjects (status-thread-title.ts nearThreads), so their merge can be asked.
    for (const id of [...(t.held ? [t.held.like] : []), ...(t.untitled ? t.near ?? [] : [])]) {
      const like = byId.get(id);
      if (like && !placed.has(like.id)) { out.push(like); placed.add(like.id); }
    }
  }
  return out;
}

/** Tests only. */
export function resetListed(): void {
  listedAt.clear();
}
