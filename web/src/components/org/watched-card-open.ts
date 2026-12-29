/**
 * Which watched thread's card is open under its key in the bar (ThreadWatchBar.tsx says it, WatchedCard.tsx draws it). One per
 * window. Kept apart from the list, for the card is drawn outside it: inside, it stood in the list's own hold of what he is
 * looking at, and was greyed "No longer in this list" with the list's copy.
 */
import { useSyncExternalStore } from 'react';

export interface WatchedOpen {
  id: string;
  /** The task whose bar it was opened from, and the one it lives on. */
  viewer: string; node: string;
  /** Its key, the bar it is one of (a press there is not outside the card), and the pane the card stays in. */
  at: HTMLElement; bar: HTMLElement | null; pane: HTMLElement | null;
  /** What was new to him as he opened it is newer than this ('': nothing was). */
  since: string;
  /** The mark of its newest words then: another one, and something came while it was open. */
  newsAt?: string | undefined;
  /** Its key was pressed again while it was open: something new had come. */
  again?: true;
  /** The same while it is open (null: nothing new came), whether a message is among it, and his having it in front of him. */
  news: () => string | null; words: () => boolean; seen: () => void;
}
let open: WatchedOpen | null = null;
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
let leaving: (() => void) | null = null;
/** `tell` hears that he leaves the open card (another key, x, Escape, a press outside) while it is still drawn. Its stop. */
export function onLeaving(tell: () => void): () => void { leaving = tell; return () => { if (leaving === tell) leaving = null; }; }
export function openWatched(next: WatchedOpen | null): void { if (open === next) return; if (open && open.id !== next?.id) leaving?.(); open = next; for (const cb of [...listeners]) cb(); }
/** `bar` is gone from the page: its card with it (another list of the same node keeps its own). */
export function closeWatchedOf(bar: HTMLElement | null): void { if (bar && open?.bar === bar) openWatched(null); }
/** What new on each thread he has had in sight in its card (land-on-decision.ts newsKey), while its dot is lit: opened again, it starts past that. */
const had = new Map<string, Set<string>>();
export function hadInSight(id: string): Set<string> { let set = had.get(id); if (!set) had.set(id, set = new Set()); return set; }
/** Its dot is out: what comes next is all new. */
export function forgetSight(id: string): void { had.delete(id); }
export const useWatchedOpen = (): WatchedOpen | null => useSyncExternalStore(subscribe, () => open, () => null);
