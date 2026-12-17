/**
 * Which side bars show beside a full screen sheet. None by default: a sheet covers the task panel
 * and the side bars, and a click on a side bar's rail icon while it shows brings that one out
 * beside it (2026-12-17, the user, of a full screen chat with Home's task list and Scratchpad
 * beside it: "default don't show anything, but if user click one more time for the side bar icon
 * of that, show it"). The choice lasts while any sheet is full screen on screen: a sheet opened
 * inside another, or one taking over from the last in the same commit, keeps it; once none is on
 * screen (closed, or its page left with the sheet kept behind it) the next one covers them again.
 * pageAreaLeft (page-side-bar.ts) starts the sheet's area beside the panes shown here, and
 * CompanionColumn lays them out at the page's left edge.
 */
import { useSyncExternalStore } from 'react';
import { fullscreenArea } from './fullscreen-area';

export type BesidePane = 'agenda' | 'scratchpad';

const NONE: ReadonlySet<BesidePane> = new Set();
let beside: ReadonlySet<BesidePane> = NONE;
const listeners = new Set<() => void>();

interface Snapshot { inUse: boolean; beside: ReadonlySet<BesidePane> }
let snapshot: Snapshot = { inUse: false, beside: NONE };
function refresh(): void {
  const inUse = fullscreenArea.onScreen();
  const shown = inUse ? beside : NONE;
  if (snapshot.inUse === inUse && snapshot.beside === shown) return;
  snapshot = { inUse, beside: shown };
  for (const listener of [...listeners]) listener();
}

function set(next: ReadonlySet<BesidePane>): void {
  beside = next.size ? next : NONE;
  refresh();
}

// Read after the commit that changed it: a sheet's effect that releases and retains again (its
// boxes changed) or one sheet handing over to the next is not the last sheet leaving.
let pending = false;
fullscreenArea.subscribe(() => {
  if (pending) return;
  pending = true;
  queueMicrotask(() => {
    pending = false;
    if (!fullscreenArea.onScreen()) beside = NONE;
    refresh();
  });
});

/** The panes shown beside the sheet now (empty while no sheet is full screen). */
export function besidePanes(): ReadonlySet<BesidePane> {
  return snapshot.beside;
}

/** A sheet is full screen on screen now. */
export function fullScreenShown(): boolean {
  return fullscreenArea.onScreen();
}

export function showBeside(pane: BesidePane): void {
  if (!fullscreenArea.onScreen() || beside.has(pane)) return;
  set(new Set([...beside, pane]));
}

export function hideBeside(pane: BesidePane): void {
  if (!beside.has(pane)) return;
  set(new Set([...beside].filter((p) => p !== pane)));
}

/** Whether a sheet is full screen, and which side bars show beside it. */
export function useFullScreenSideBars(): Snapshot {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => snapshot,
    () => snapshot,
  );
}
