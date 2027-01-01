/**
 * The cards Walnut closed over an answer the user had not acted on, counted and never touched. A card that Walnut opened for a task's
 * question closes once the question is over (ask-threads.ts closeEndedAskThreads); before that close asked for unread messages, it also
 * closed over the task's answer, and a closed card reads Done whatever is unread on it.
 *
 * Which close is that one, by what is stored: the card was opened for a question (`askThread`), it is closed as dropped with a reason, on no
 * word of the user's and by no rule (`quoted`, `onHisWord`, `settled`), and the writer is Walnut, a task whose report said the question is
 * over, or the user for an answer on the card. A session's own close marks what was unread as handled with it and names it (`closed.unread`,
 * thread-close-handled.ts), so none of its cards is here. The user's press on Close gives no reason.
 *
 * Beside them, the open cards of completed tasks that the same close would take and that nothing asked it for, and the questions answered on a
 * merged card whose task was never told (thread-merged-untold.ts).
 *
 * Ids and numbers only. A task that is kept local, or stands under one that is, gives one total and no id. Whether the user opened such a
 * card after the close is stored nowhere, so it is said to be not recorded.
 *
 * A card closed more than seven days ago is deleted, unless an agent or Walnut closed it over an unread answer (threads-model.ts closedKept).
 * One whose close is written as the user's, or that the user wrote on after the answer, is gone by then: `older` is short of those, and
 * `older_holds` says so.
 *
 * Asked through GET /api/v1/thread-closed-unread (web/routes/thread-closed-unread-v1.ts). Reads only.
 */
import type { Task } from '../types.js';
import type { OrgThread } from './threads-model.js';
import { ASK_OVER } from '../ask-decision.js';
import { keptLocal } from '../private-tasks/visibility.js';
import { tasksByIdOf } from '../task-tree-index.js';
import { endedAskThread } from './ask-threads.js';
import { isAskThread } from './ask-thread-mark.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { closedBy } from './thread-closed-by.js';
import { countMerged, nothingMerged, type MergedUntold, type UntoldAnswer } from './thread-merged-untold.js';
import { repliesOn } from './thread-return.js';
import { messageStatus, statusItemsOf, type Status5Thread } from './thread-status5.js';

/** What was counted of some closed cards. */
export interface ClosedUnread {
  cards: number; replies: number;
  /** Of `replies`: the user wrote or pressed something on the same card later, or did not. */
  replies_with_later_word: number; replies_without: number;
  /** Of `cards`: another card of the same task is open and was written on after the close. */
  cards_whose_task_went_on: number;
}
/** What the count looked at, step by step, so that a 0 shows where the cards went. Cards of tasks kept local are in none of it. */
export interface CardsRead {
  nodes: number; cards: number; closed: number;
  /** Opened by Walnut for a question. */
  for_a_question: number;
  /** Of those, the closed ones by who closed them: `its_question` is the close this count is about. */
  for_a_question_closed: { its_question: number; user: number; session: number; rule: number; moved_or_merged: number };
  /** Of `its_question`: the cards with a reply after the user's first word or press there. */
  answered_after_the_user: number;
  /** Those replies by what the user did with each (`none`: nothing). */
  acts: Record<string, number>;
}

export interface ClosedUnreadCount {
  at: string;
  total: ClosedUnread;
  /** By the day of the close (UTC): each of the last seven days that has one, and all before them. */
  last_7_days: ClosedUnread; by_day: Record<string, ClosedUnread>; older: ClosedUnread;
  older_holds: typeof OLDER_HOLDS;
  opened_after_the_close: 'not recorded';
  read: CardsRead;
  threads: Array<{ task: string; thread: string; closed_at: string; replies: number }>;
  /** The other way round: cards still open on a completed task that nothing holds open (stuckOpen), by the day the task was completed. */
  stuck_open: { last_7_days: number; older: number };
  /** Questions of other tasks a merge brought under a card, and whether their task was told his answer there (thread-merged-untold.ts); `merged_untold`: each answer it is not known to have been told. */
  merged: MergedUntold; merged_untold: UntoldAnswer[];
  /** Of tasks kept local, in the numbers above nowhere. `merged`: the task that asked, or the card's own, is one. */
  kept_local: { cards: number; stuck_open: number; merged: MergedUntold };
}

const nothingRead = (): CardsRead => ({ nodes: 0, cards: 0, closed: 0, for_a_question: 0, for_a_question_closed: { its_question: 0, user: 0, session: 0, rule: 0, moved_or_merged: 0 }, answered_after_the_user: 0, acts: {} });
const none = (): ClosedUnread => ({ cards: 0, replies: 0, replies_with_later_word: 0, replies_without: 0, cards_whose_task_went_on: 0 });
const DAY = 86_400_000;
const OLDER_HOLDS = 'only the cards still kept: one closed as answered by the user, or written on by the user after the answer, is deleted after seven days';

/** Walnut closed `t` by itself, its question over. Pure. */
export function closedByItsQuestion(t: OrgThread): boolean {
  const c = t.closed;
  if (!c || !isAskThread(t) || t.movedTo || t.mergedInto || c.how !== 'dropped' || !c.why || c.quoted || c.onHisWord || c.settled || c.unread) return false;
  return c.by !== 'human' || c.why === ASK_OVER.card;
}

/** The replies on `t` the user has not acted on, whatever the card reads. Pure. */
export function unreadOn(t: OrgThread, now: number): Array<{ id: string; at: string }> {
  const ids = new Set(statusItemsOf(t as unknown as Status5Thread, { boxes: false }).filter((x) => messageStatus(x.item, now) === 'read').flatMap((x) => (x.key ? [x.key] : [])));
  return repliesOn(t).flatMap((r) => (r.id && ids.has(r.id) ? [{ id: r.id, at: r.at }] : []));
}

/** One card's part of the count, or null: not closed that way, or nothing unread on it. Pure. */
export function closedUnreadOf(t: OrgThread, others: readonly OrgThread[], now: number): ClosedUnread | null {
  if (!closedByItsQuestion(t)) return null;
  const unread = unreadOn(t, now);
  if (!unread.length) return null;
  const later = unread.filter((r) => t.messages.some((m) => m.at > r.at && hisOwnMessage(m) && !m.delivery?.withdrawn)).length;
  const went = others.some((x) => x.id !== t.id && !x.closed && !x.movedTo && !x.mergedInto && x.updatedAt > t.closed!.at);
  return { cards: 1, replies: unread.length, replies_with_later_word: later, replies_without: unread.length - later, cards_whose_task_went_on: went ? 1 : 0 };
}

/** `t` counted into what was read. */
function countedIn(to: CardsRead, t: OrgThread): void {
  to.cards += 1;
  const by = closedBy(t);
  if (by) to.closed += 1;
  if (!isAskThread(t)) return;
  to.for_a_question += 1;
  if (!by) return;
  if (!closedByItsQuestion(t)) { to.for_a_question_closed[by === 'gone' ? 'moved_or_merged' : by === 'walnut' ? 'rule' : by === 'him' ? 'user' : 'session'] += 1; return; }
  to.for_a_question_closed.its_question += 1;
  const first = t.messages.find((m) => hisOwnMessage(m) && !m.delivery?.withdrawn)?.at;
  const after = first === undefined ? [] : repliesOn(t).filter((r) => r.kind !== 'ask' && r.at > first);
  if (after.length) to.answered_after_the_user += 1;
  for (const r of after) { const how = r.acted?.how ?? 'none'; to.acts[how] = (to.acts[how] ?? 0) + 1; }
}

/**
 * `t` is a card opened for a question, open on a task completed at `completedAt`, with its question over, nothing on it unread and nothing on its
 * way: the close Walnut makes would take it (ask-threads.ts endedAskThread), and nothing asked for that close. Pure.
 */
export const stuckOpen = (t: OrgThread, completedAt: string | undefined, now: number): boolean => endedAskThread(t, completedAt, now);

function add(to: ClosedUnread, x: ClosedUnread): void { for (const k of Object.keys(to) as Array<keyof ClosedUnread>) to[k] += x[k]; }

/** The task, or one above it, is kept local. */
function keptWith(id: string, byId: ReadonlyMap<string, Task>): boolean {
  const seen = new Set<string>();
  for (let t = byId.get(id); t && !seen.has(t.id); t = t.parent_task_id ? byId.get(t.parent_task_id) : undefined) { if (keptLocal(t)) return true; seen.add(t.id); }
  return false;
}

/** Every node's cards, counted at `now`. A node that cannot be read fails the count: a number short of it would be believed. */
export async function countClosedUnread(now = Date.now()): Promise<ClosedUnreadCount> {
  const [{ listThreadNodes, readThreads }, { taskStoreSnapshot }] = await Promise.all([import('./threads-store.js'), import('../task-manager.js')]);
  const byId = tasksByIdOf(await taskStoreSnapshot());
  const out: ClosedUnreadCount = { at: new Date(now).toISOString(), total: none(), last_7_days: none(), by_day: {}, older: none(), older_holds: OLDER_HOLDS, opened_after_the_close: 'not recorded', read: nothingRead(), threads: [], stuck_open: { last_7_days: 0, older: 0 }, merged: nothingMerged(), merged_untold: [], kept_local: { cards: 0, stuck_open: 0, merged: nothingMerged() } };
  for (const node of (await listThreadNodes()).sort()) {
    // A node whose task is gone says nothing of who may know of it.
    const { threads } = await readThreads(node), task = byId.get(node), kept = !task || keptWith(node, byId);
    if (!kept) { out.read.nodes += 1; for (const t of threads) countedIn(out.read, t); }
    const mergedOf = (asker: string): MergedUntold => (kept || !byId.has(asker) || keptWith(asker, byId) ? out.kept_local.merged : out.merged);
    for (const t of threads) countMerged(t, node, threads, byId, now, mergedOf, (asker, one) => { if (mergedOf(asker) === out.merged) out.merged_untold.push(one); });
    if (task?.phase === 'COMPLETE') {
      const n = threads.filter((t) => stuckOpen(t, task.completed_at, now)).length;
      if (kept) out.kept_local.stuck_open += n; else out.stuck_open[now - Date.parse(task.completed_at ?? '') <= 7 * DAY ? 'last_7_days' : 'older'] += n;
    }
    for (const t of threads) {
      const one = closedUnreadOf(t, threads, now);
      if (!one) continue;
      if (kept) { out.kept_local.cards += 1; continue; }
      const at = t.closed!.at, day = at.slice(0, 10);
      add(out.total, one);
      if (now - Date.parse(at) <= 7 * DAY) { add(out.last_7_days, one); add(out.by_day[day] ??= none(), one); } else add(out.older, one);
      out.threads.push({ task: node, thread: t.id, closed_at: at, replies: one.replies });
    }
  }
  return out;
}
