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
  /** The same while it is open (null: nothing new came), and his having it in front of him. */
  news: () => string | null; seen: () => void;
}
let open: WatchedOpen | null = null;
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
export function openWatched(next: WatchedOpen | null): void { if (open === next) return; open = next; for (const cb of [...listeners]) cb(); }
/** `bar` is gone from the page: its card with it (another list of the same node keeps its own). */
export function closeWatchedOf(bar: HTMLElement | null): void { if (bar && open?.bar === bar) openWatched(null); }
export const useWatchedOpen = (): WatchedOpen | null => useSyncExternalStore(subscribe, () => open, () => null);
