/**
 * What the top of a chat shows of its task's Threads (experiment top_thread, TopThread.tsx), kept
 * apart from the component so the strip and the tests read it without React. Pure.
 */
import './reads-nothing-switch';
import type { ActionItem } from '@open-walnut/user-status';
import { decidesHere, orderedForHim, threadCountLabel } from '@open-walnut/thread-view';
import { HELD_BY_THREAD, threadsForHim } from '@open-walnut/thread-groups';
import './done-kind-switch';
import './at-work-switch';
import type { OrgThread } from '@/api/org-threads';

/** Where the top's Hide is kept (utils/view-memory.ts): one choice for every chat, kept over a reload and across devices. */
export const TOP_HIDDEN_VIEW = { page: 'session', name: 'topThread.hidden' } as const;

/** The threads the top steps through, in its order: the ones that wait on him (threadsForHim, the
 *  header's count), newest change first as in every list. The one on show keeps its place when a
 *  newer one comes in before it (topIndex). Pure. */
export function topThreads(threads: readonly OrgThread[] | null, now: number): OrgThread[] {
  return threads ? orderedForHim(threadsForHim(threads, now)) : [];
}

/**
 * Which Action needed items a thread can hold, so a decision is drawn once, as the thread: the
 * server's rule (src/core/org/thread-holds.ts). Every kind is named (tests/web/top-thread.test.ts).
 */
export { HELD_BY_THREAD };

/**
 * The task's Action needed items that are not one of the threads the top shows (`listed`,
 * topThreads): a live prompt, an approval, and a letter, an ask or a choice no listed thread holds.
 * One a listed thread holds is that thread now, so it shows once, as the thread (behind ‹ ›, the
 * bar points to it: decisionsElsewhere, and the hidden line names it: hiddenAsk); while that thread
 * is out of the list (the node's move, snoozed, closed), the item shows, so it never vanishes from
 * both. Pure.
 */
export function actionsNotThreads(items: readonly ActionItem[], listed: readonly OrgThread[]): ActionItem[] {
  return items.filter((it) => {
    const held = HELD_BY_THREAD[it.kind];
    return !held || !listed.some((t) => held(it, t));
  });
}

/**
 * Whether an item is out of its snooze at `now` (2026-11-23, the user, on a snoozed card that still
 * filled the top of his chat: that he had snoozed it and it still showed). Pure.
 */
export function awakeAt(item: Pick<ActionItem, 'snoozedUntil'>, now: number): boolean {
  const until = item.snoozedUntil ? Date.parse(item.snoozedUntil) : NaN;
  return !(until > now);
}

/**
 * The items the strip above a chat draws: the ones no listed thread holds (actionsNotThreads), and
 * none he snoozed, until its time comes (the top's clock ticks, so it comes back by itself). A
 * snoozed one stays greyed with its Unsnooze on the task's row, as a snoozed thread leaves the top
 * for the Threads view's Snoozed group. Pure.
 */
export function stripItems(items: readonly ActionItem[], listed: readonly OrgThread[], now: number): ActionItem[] {
  return actionsNotThreads(items, listed).filter((it) => awakeAt(it, now));
}

/**
 * The other listed threads that ask him for a decision, their own (decidesHere) or one of the task's (`items`), by their place in `list`:
 * what the top's bar points to while the thread on show (`i`) is another one (review 2026-11-22:
 * "1 / 2" with the ask on the second). The bar names it and steps to it; the strip above never
 * redraws it, so stepping through the threads never moves the arrows under his pointer. Pure.
 */
export function decisionsElsewhere(list: readonly OrgThread[], i: number, items: readonly ActionItem[]): number[] {
  const out: number[] = [];
  list.forEach((t, k) => {
    if (k !== i && (decidesHere(t) || items.some((it) => HELD_BY_THREAD[it.kind]?.(it, t)))) out.push(k);
  });
  return out;
}

/**
 * The thread the hidden line names: the first that holds one of the task's decisions (`items`; the
 * strip leaves those to it, so the line is where the question still shows), else the first waiting
 * on him (2026-11-23, the user, on a hidden top with the same question in the strip above it).
 * None when no thread holds a decision or waits on him. Pure.
 */
export function hiddenAsk<T extends OrgThread>(list: readonly T[], items: readonly ActionItem[]): T | undefined {
  return holdingThreads(list, items)[0] ?? list.find((t) => decidesHere(t));
}

/** The listed threads that hold one of `items`, in the list's order, each once (the hidden line names the first). Pure. */
export function holdingThreads<T extends OrgThread>(list: readonly T[], items: readonly ActionItem[]): T[] {
  return list.filter((t) => items.some((it) => HELD_BY_THREAD[it.kind]?.(it, t)));
}

/**
 * The hidden line's parts: the threads for him ("16 threads (1 needs you)", "3 threads (2 need you)",
 * "2 threads"; none with none). The count of those being worked on after them was the experiment
 * threads_each_question, removed 2026-12-19. Pure.
 */
export function hiddenParts(list: readonly Pick<OrgThread, 'state' | 'above'>[]): string[] {
  // A decision asked in this list (decidesHere): a completed task's card below is his to read, never "needs you".
  const k = list.filter((t) => decidesHere(t)).length;
  return list.length ? [`${threadCountLabel(list.length)}${k ? ` (${k} ${k === 1 ? 'needs' : 'need'} you)` : ''}`] : [];
}

/** The hidden line's words as one string (hiddenParts): "3 threads (1 needs you)". Pure. */
export function hiddenLine(list: readonly Pick<OrgThread, 'state'>[]): string {
  return hiddenParts(list).join(' · ');
}

/**
 * How the top draws the thread on show. With the chat's cards mode on (chat-cards-mode.ts
 * chatCardsOn) the chat already draws each thread's card, so the top is one row that names the
 * thread and floats its card over the chat on a click (TopThreadRow.tsx), whatever its close key
 * chose before: the row is already one line. Off: today's card, or the line that key folded it to. Pure.
 */
export type TopForm = 'row' | 'card' | 'line';
export function topForm(cardsOn: boolean | undefined, hidden: boolean): TopForm {
  if (cardsOn) return 'row';
  return hidden ? 'line' : 'card';
}

/**
 * Where the top goes once he answered the thread at `i`: the next one after it he has not dealt with (`done`:
 * its card held greyed whole), then round from the first; -1 when there is none, and the top stays. Pure.
 */
export function nextToAnswer(list: readonly Pick<OrgThread, 'id'>[], i: number, done: (id: string) => boolean): number {
  for (let k = 1; k < list.length; k++) {
    const at = (i + k) % list.length;
    if (!done(list[at]!.id)) return at;
  }
  return -1;
}

/**
 * Where the top goes by itself once he answered the thread at `i`: the one rule of it (top-onward.tsx).
 * Nowhere (-1) while a greyed card leaves only at his own Clear all (`tillClear`: threads_ack_clear, the
 * key every greyed card offers): the card he answered stays on show, greyed, as a card of the Threads list
 * does (decided 2026-12-23: an answered card greys in place, and the card on show changes only by his
 * own action). The bar's "1 / N" and "N more" still say what waits, and its arrows are his own move. With
 * no such key a greyed card could only wait out its minute, so the top goes on as before
 * (nextToAnswer). Pure.
 */
export function onwardOnceAnswered(list: readonly Pick<OrgThread, 'id'>[], i: number, done: (id: string) => boolean, tillClear: boolean): number {
  return tillClear ? -1 : nextToAnswer(list, i, done);
}

/** The thread he greyed on show, and where it stood in the top's list (top-onward.tsx useKeptOnShow). */
export interface KeptOnShow { id: string; at: number }

/**
 * The top's list with the thread he greyed on show still in it (`kept`), at its place, once the list holds
 * it no more: news of its node ended its grey and made it the node's move, which is no move of his
 * (decided 2026-12-23: the card on show changes only by his own action). Its row as it is read now
 * (`all`), so it is drawn live with that news. The list itself while it lists the thread, or once the
 * thread is no row of the node's at all. Pure.
 */
export function withKeptOnShow<T extends Pick<OrgThread, 'id'>>(list: T[], all: readonly T[] | null, kept: KeptOnShow | null): T[] {
  if (!kept || list.some((t) => t.id === kept.id)) return list;
  const row = all?.find((t) => t.id === kept.id);
  if (!row) return list;
  const at = Math.max(0, Math.min(kept.at, list.length));
  return [...list.slice(0, at), row, ...list.slice(at)];
}

/**
 * Where the top stands: the thread it showed, while it is still listed; else the same place in the
 * list (the next one moved up into it), the last one when the list got shorter. Pure.
 */
export function topIndex(list: readonly Pick<OrgThread, 'id'>[], atId: string | null, lastIndex: number): number {
  if (!list.length) return -1;
  const i = atId ? list.findIndex((t) => t.id === atId) : -1;
  return i >= 0 ? i : Math.max(0, Math.min(lastIndex, list.length - 1));
}

