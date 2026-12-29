/**
 * The greyed cards of a list leave together (experiment threads_ack_stays, ack-stay.ts): the list's
 * timer ran out and React takes them out in one commit. The close motion (leave-motion.ts) plays that
 * as ONE close of all of them: they fade together
 * and the cards below glide up once, every copy leaving the flow in the same task, the lowest first,
 * so none is drawn where a copy above it left room (close-motion.ts closePlan). Several at once, or
 * a whole group that went with its cards, is still that one close here. With Reduce Motion they go at
 * once. A greyed box of a card that stays (ack-stay.ts stayBoxes) is let go the same way: its box is
 * one of the close's rows, as one answer he acknowledged alone is (leave-motion.ts ownEntry).
 */
import { useSyncExternalStore } from 'react';
import { experimentalOn } from '@/hooks/useExperimental';
import { CARD_ROWS, ENTRY_ROWS, LEAVING_ATTR, LINE_LOOKS, cardsIn, entryLeftByHimAt, type Removed } from './leave-motion-parts';

/**
 * His Clear all on a greyed card or box (threads_ack_clear, stay-label.tsx StayLabel `clear`): how many
 * cards of the list it lets go (`n`, for its name), and the list's own release, run now (`from`: the key
 * he pressed, where the focus goes on from).
 */
export interface StayClear { n: number; run: (from?: HTMLElement) => void }

/** A release is told this long before React takes its cards out (ms). */
const RELEASE_MS = 2_000;

const released = new Map<string, number>();
const boxKey = (threadId: string, ackId: string): string => `${threadId}\n${ackId}`;

function prune(now: number): void {
  for (const [id, at] of released) if (now - at > RELEASE_MS) released.delete(id);
}

/** What else keeps a card at its place (thread-reply-held.ts) hears its release here, before React draws it. */
const heard = new Set<(ids: readonly string[]) => void>();
/** `fn` is told the threads let go, in the task that lets them go: what it lets go then leaves in the same commit. Returns its stop. */
export function onReleased(fn: (ids: readonly string[]) => void): () => void {
  heard.add(fn);
  return () => { heard.delete(fn); };
}
/** His own act took these threads' cards to their next place: nothing else keeps them where they were. */
export function letGoOf(ids: readonly string[]): void {
  if (ids.length) for (const fn of heard) fn(ids);
}

/** The list's timer ran out: these threads' cards, and these boxes (`[thread id, ack id]`) of cards that stay, leave in the next commit. */
export function noteReleased(ids: readonly string[], boxes: ReadonlyArray<readonly [string, string]> = [], now: number = performance.now()): void {
  prune(now);
  for (const id of ids) released.set(id, now);
  for (const [id, ack] of boxes) released.set(boxKey(id, ack), now);
  letGoOf(ids);
}

/**
 * The threads his own Clear all let go of, by when: a clock's release folds no message he reads in a card that stays (2026-12-26).
 * By thread, never by the name a press was made by: one press has the card's name, a box's or a message's, and a message found
 * by its own alone stayed open (2026-12-26).
 */
const cleared = new Map<string, number>();
/** noteReleased, at his Clear all. `threads`: every one it let go of, the ones of `ids` and `boxes` and those that only held their place. */
export function noteCleared(threads: Iterable<string>, ids: readonly string[], boxes: ReadonlyArray<readonly [string, string]>, now: number = performance.now()): void {
  for (const [id, at] of cleared) if (now - at > RELEASE_MS) cleared.delete(id);
  for (const id of threads) cleared.set(id, now);
  noteReleased(ids, boxes, now);
}
const back = new Map<string, number>();
/** His Undo of a Clear all put this thread back just now: it stands where it stood (kept-order.ts). */
export const justBack = (threadId: string): boolean => performance.now() - (back.get(threadId) ?? -Infinity) <= RELEASE_MS;
/** His Undo of that Clear all, however soon, brought cards `ids` back: neither they nor their boxes are let go any more. */
export function noteBack(ids: readonly string[], now: number = performance.now()): void {
  back.clear();
  for (const id of ids) back.set(id, now);
  for (const of of [released, cleared]) for (const key of of.keys()) if (ids.includes(key.split('\n')[0]!)) of.delete(key);
}
/** His Clear all let this thread go just now: what he is done with on it folds. */
export const justCleared = (threadId: string): boolean => performance.now() - (cleared.get(threadId) ?? -Infinity) <= RELEASE_MS;

/** When it did, lately; else null. */
export const clearedAt = (threadId: string): number | null => (justCleared(threadId) ? cleared.get(threadId)! : null);

/** What stands on the page beside the presses his Clear all lets go: every card folds what he is done with on it, however that came to stand open (request-folds.tsx, ThreadTimeList.tsx). */
const folds = new Set<() => void>();
/** `fold` runs at each Clear all. Returns its stop. */
export function onClearAll(fold: () => void): () => void { folds.add(fold); return () => { folds.delete(fold); }; }
export const foldAll = (): void => { for (const fold of [...folds]) fold(); };
let open = 0;
const counts = new Set<() => void>();
const count = (n: number): void => { const was = open > 0; open += n; if (open > 0 !== was) for (const tell of [...counts]) tell(); };
/** Something he is done with stands open from now, till the end this returns. */
export function standsOpen(): () => void { count(1); return () => count(-1); }
const watchOpen = (tell: () => void): (() => void) => { counts.add(tell); return () => { counts.delete(tell); }; };
/** Whether anything he is done with stands open on the page: a Clear all folds it. */
export const useDoneOpen = (): boolean => useSyncExternalStore(watchOpen, () => open > 0);
/** The mark of what he is done with that stands open now: what a Clear all folds. */
export const DONE_OPEN = 'data-done-open';
/** On a Request he is not done with: some of its messages he is. */
export const DONE_IN = 'data-done-in';

/** When the timer let this box of a card go lately, else null. */
export function releasedBoxAt(threadId: string, ackId: string): number | null {
  prune(performance.now());
  return released.get(boxKey(threadId, ackId)) ?? null;
}

/**
 * An answer of a live card in `root` that leaves it while the card stays (leave-motion.ts plays it as
 * one close): one he acknowledged alone, or a greyed box its list's timer let go. Its thread and the
 * id its Acknowledge sent, else null. With the Clear all key a box he acknowledged stays greyed, and only that key
 * takes it: one that news took is no act of his, so no close holds the scroll and the keeper holds the line he reads
 * (2026-12-29: a greyed update went over the answer he read, and the close brought that answer up 125 px).
 */
export function ownEntry(r: Removed, root: HTMLElement): { threadId: string; ackId: string } | null {
  if (!r.node.matches(ENTRY_ROWS) || !(r.parent instanceof HTMLElement)) return null;
  const card = r.parent.closest<HTMLElement>(CARD_ROWS);
  const threadId = card && !card.closest(`[${LEAVING_ATTR}]`) && root.contains(card) ? card.dataset.threadId : undefined;
  const ackId = r.node.dataset.ackId;
  if (!threadId || !ackId) return null;
  const his = experimentalOn('threads_ack_clear') ? clearedAt(threadId) : entryLeftByHimAt(threadId, ackId) ?? releasedBoxAt(threadId, ackId);
  return his !== null ? { threadId, ackId } : null;
}

/** A box row React took out of a card that stays: its thread and its ack id, else null. */
function boxOf(r: Removed): [string, string] | null {
  if (!r.node.matches(ENTRY_ROWS) || !(r.parent instanceof Element)) return null;
  const id = r.parent.closest<HTMLElement>(CARD_ROWS)?.dataset.threadId;
  const ack = r.node.dataset.ackId;
  return id && ack ? [id, ack] : null;
}

/** When the timer let one of `ids` go lately, else null. */
export function releasedAt(ids: readonly string[]): number | null {
  const now = performance.now();
  prune(now);
  let at: number | null = null;
  for (const id of ids) { const t = released.get(id); if (t !== undefined) at = Math.max(at ?? 0, t); }
  return at;
}

/**
 * What went in this commit is a release: some card or box went, and every card and every box (a row
 * with an Acknowledge of a card that stays) that went was let go by its list's timer.
 */
export function isRelease(removed: readonly Removed[]): boolean {
  const ids = removed.flatMap((r) => cardsIn(r.node).map((c) => c.dataset.threadId ?? ''));
  const boxes = removed.filter((r) => !cardsIn(r.node).length).map(boxOf).filter((b): b is [string, string] => !!b);
  return ids.length + boxes.length > 0 && ids.every((id) => !!id && releasedAt([id]) !== null) && boxes.every(([id, ack]) => releasedBoxAt(id, ack) !== null);
}

/**
 * The row React drew right after a greyed card its list let go, when that row is the same thread drawn
 * again as one line (LINE_LOOKS: its x fold on the retired request view's old cards), else null. That copy
 * is no swap drawn over the row (2026-12-12, round 17 finding A: it faded out on top of its fold row and
 * of the next card): it keeps its own box in the flow, the line waiting unseen until the copy leaves the
 * flow, so the line takes its place only as the copy's box closes (leave-motion.ts track).
 */
export function ownLineAfter(node: HTMLElement, ids: readonly string[]): HTMLElement | null {
  const next = node.nextSibling;
  if (!(next instanceof HTMLElement) || !next.matches(LINE_LOOKS)) return null;
  const id = next.dataset.threadId ?? next.dataset.movedId;
  return id && ids.includes(id) ? next : null;
}

/** `els` from the last in the page to the first. */
export function bottomUp<T extends { el: HTMLElement }>(els: readonly T[]): T[] {
  return [...els].sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1));
}

/** How many are kept now (tests). */
export const releasedCount = (): number => released.size;
