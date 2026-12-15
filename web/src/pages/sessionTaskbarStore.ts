// The one taskbar of the app (2026-11-08, the user: "org view shoud also have this minimze
// button adn bar, this should be global"). Its lists live here, outside any page, so the bar
// the app shell draws on every page and every session panel's Minimize share them. The rules
// of what goes where are pages/sessionTaskbar.ts; this file only holds, persists and shares.
//
// Writers: Home's strip (applyStripChange, after each change of its columns) and a Minimize
// from any panel (utils/taskbar-minimize.ts, heard here), the bar's own x, drag and open.

import { useSyncExternalStore } from 'react';
import { readColumns, readLayoutField, writeLayoutField } from '@/utils/layout-record';
import { onMinimizeToTaskbar } from '@/utils/taskbar-minimize';
import {
  forgetMinimizedMark, minimizeOffStrip, moveChip, removeChip, restoreTaskbar, sameList, taskbarAfterStripChange, type TaskbarLists,
} from './sessionTaskbar';
import type { SessionSlot } from './sessionColumns';
import { taskbarSettingsNow } from '@/hooks/useTaskbarSettings';

let lists: TaskbarLists | null = null;

/** The ids of Home's saved strip: a mark is kept only for a session on it. */
function stripIds(): string[] {
  return readColumns('homeColumns', { session: null }).map(s => s.id);
}
const listeners = new Set<() => void>();

function current(): TaskbarLists {
  if (!lists) {
    lists = restoreTaskbar(readLayoutField('homeMinimized'), readLayoutField('homeRecent'), readLayoutField('homeTaskbar'), readLayoutField('homeMinimizedOpen'), stripIds());
    persist(lists);
  }
  return lists;
}

/** Writes the fields that changed from `prev` (all of them with none), so a window changing its
 *  Recent never writes back its stale chips over another window's Minimize. */
function persist(next: TaskbarLists, prev?: TaskbarLists): void {
  // The chips' field is always written, an empty list included: its presence says the old
  // mixed field was already read into Recent (restoreTaskbar). The old field itself is left as
  // it was, so an older release on the same data still opens with its own bar.
  // By content: the rules build a new array even when its ids stayed the same.
  if (!prev || !sameList(next.chips, prev.chips)) writeLayoutField('homeMinimized', next.chips);
  if (!prev || !sameList(next.recent, prev.recent)) writeLayoutField('homeRecent', next.recent.length > 0 ? next.recent : null);
  if (!prev || !sameList(next.open, prev.open)) writeLayoutField('homeMinimizedOpen', next.open.length > 0 ? next.open : null);
}

function set(update: (prev: TaskbarLists) => TaskbarLists): void {
  const prev = current();
  const next = update(prev);
  if (next === prev) return;
  lists = next;
  persist(next, prev);
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The bar's lists, live. */
export function useTaskbarLists(): TaskbarLists {
  return useSyncExternalStore(subscribe, current, current);
}

/** Home's strip went from `before` to `after`; `minimized` are the ids its Minimize took off. */
export function applyStripChange(before: readonly SessionSlot[], after: readonly SessionSlot[], minimized: ReadonlySet<string>): void {
  set(prev => taskbarAfterStripChange(prev, before, after, minimized, taskbarSettingsNow().leaving));
}

/** Whether this session, open on Home's strip, carries the minimized mark. A close with an
 *  Undo reads it first and keeps it in the Undo's own state (a reload's revive included). */
export function isMinimizedMarked(sessionId: string): boolean {
  return current().open.includes(sessionId);
}

/** The user closed this session's column (×, a completed task's close): its minimized mark goes,
 *  so it leaves for Recent, never back to the chips. Called before the strip removes it. */
export function forgetMinimized(sessionId: string): void {
  set(prev => forgetMinimizedMark(prev, sessionId));
}

/** An Undo put back a closed column that was marked (isMinimizedMarked, read at its close): the
 *  mark comes back with it. Called before the strip takes the column back, so the strip change
 *  that follows finds it marked. */
export function restoreMinimizedMark(sessionId: string): void {
  set(prev => (prev.open.includes(sessionId) ? prev : { ...prev, open: [...prev.open, sessionId] }));
}

const closeListeners = new Set<(sessionId: string) => void>();

/** The bar's own x closed a session (a chip or a Recent one): Home forgets it for its regrow, so
 *  a widen never brings back a column the user closed here. Returns the unsubscribe. */
export function onTaskbarClose(listener: (sessionId: string) => void): () => void {
  closeListeners.add(listener);
  return () => { closeListeners.delete(listener); };
}

function noteClosed(sessionId: string): void {
  for (const l of closeListeners) l(sessionId);
}

export function closeChip(sessionId: string): void {
  set(prev => (prev.chips.includes(sessionId) ? { ...prev, chips: removeChip(prev.chips, sessionId) } : prev));
  noteClosed(sessionId);
}

export function closeRecent(sessionId: string): void {
  set(prev => (prev.recent.includes(sessionId) ? { ...prev, recent: removeChip(prev.recent, sessionId) } : prev));
  noteClosed(sessionId);
}

export function moveTaskbarChip(sessionId: string, toIndex: number): void {
  set(prev => {
    const chips = moveChip(prev.chips, sessionId, toIndex);
    return chips === prev.chips ? prev : { ...prev, chips };
  });
}

/** A session opened from the bar on a page that is not Home's strip: it leaves the bar. */
export function takeFromTaskbar(sessionId: string): void {
  set(prev => (prev.chips.includes(sessionId) || prev.recent.includes(sessionId)
    ? { chips: removeChip(prev.chips, sessionId), recent: removeChip(prev.recent, sessionId), open: prev.open }
    : prev));
}

// A Minimize on any panel: the session joins the chips. Home hears the same request and takes
// the column off its strip when it shows one (its strip change then finds the chip already there).
if (typeof window !== 'undefined') onMinimizeToTaskbar((sessionId) => set(prev => minimizeOffStrip(prev, sessionId)));

/** Tests only: forget the lists, to read them from storage again. */
export function resetTaskbarStoreForTests(): void {
  lists = null;
  for (const l of listeners) l();
}
