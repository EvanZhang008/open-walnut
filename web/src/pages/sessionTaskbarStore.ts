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
  forgetMinimizedMark, minimizeOffStrip, moveChip, recentToChips, removeChip, restoreTaskbar, sameList, taskbarAfterStripChange, type TaskbarLists,
} from './sessionTaskbar';
import type { SessionSlot } from './sessionColumns';
import { ORG_OPEN_GRACE_MS, orgAfterShownChange, orgDropMarksOnHome, orgForgetMark, orgTakeFromBar, parseOrgMarks } from './orgTaskbarMarks';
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
  // A session on Home's strip is Home's: an Org mark of it goes now, not on the Org page's next report.
  const onHome = new Set(after.map(c => c.id));
  setOrg((l, marks) => ({ lists: l, marks: orgDropMarksOnHome(marks, onHome) }));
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
  // × on a chip lets the session go: no Org mark brings it back either.
  setOrg((l, marks) => ({ lists: l.chips.includes(sessionId) ? { ...l, chips: removeChip(l.chips, sessionId) } : l, marks: orgForgetMark(marks, sessionId) }));
  noteClosed(sessionId);
}

export function closeRecent(sessionId: string): void {
  set(prev => (prev.recent.includes(sessionId) ? { ...prev, recent: removeChip(prev.recent, sessionId) } : prev));
  noteClosed(sessionId);
}

/** A Recent session kept on the chips (its key in the bar, or dropped on the chips at `toIndex`). */
export function keepRecentMinimized(sessionId: string, toIndex?: number): void {
  set(prev => recentToChips(prev, sessionId, toIndex));
}

/** Whether this session, shown on a panel now, keeps its minimized state: Home's mark (a chip
 *  opened back onto the strip) or the Org page's. Such a panel's Minimize key wears the accent
 *  (2026-12-17, the user: "the minimized if marked ... shoudl be high lighted, liek ... blue"). */
export function isKeptMinimized(sessionId: string): boolean {
  return current().open.includes(sessionId) || currentOrgMarks().includes(sessionId);
}

/** isKeptMinimized, live. */
export function useKeptMinimized(sessionId: string): boolean {
  const read = () => isKeptMinimized(sessionId);
  return useSyncExternalStore(subscribe, read, read);
}

export function moveTaskbarChip(sessionId: string, toIndex: number): void {
  set(prev => {
    const chips = moveChip(prev.chips, sessionId, toIndex);
    return chips === prev.chips ? prev : { ...prev, chips };
  });
}

// The Org page's minimized marks (orgTaskbarMarks.ts), kept in this device's own storage: what
// the Org page shows is this device's (its place and kept panels, org-place.ts), so another
// device's page never turns this one's sessions into chips.
const ORG_MARKS_KEY = 'walnut.org.minimized-marks';
let orgMarks: readonly string[] | null = null;
/** What the Org page showed last (null: not shown in this page's life). */
let orgShown: ReadonlySet<string> | null = null;
let orgGrace: ReturnType<typeof setTimeout> | null = null;

function currentOrgMarks(): readonly string[] {
  if (!orgMarks) {
    let raw: string | null = null;
    try { raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(ORG_MARKS_KEY); } catch { /* storage off */ }
    orgMarks = parseOrgMarks(raw);
  }
  return orgMarks;
}

// Another window of this device changed the marks: read them again (each window writes its whole list).
if (typeof window !== 'undefined') window.addEventListener('storage', (e) => { if (e.key === ORG_MARKS_KEY) { orgMarks = parseOrgMarks(e.newValue); for (const l of listeners) l(); } });

function setOrg(update: (lists: TaskbarLists, marks: readonly string[]) => { lists: TaskbarLists; marks: readonly string[] }): void {
  const prevMarks = currentOrgMarks();
  const next = update(current(), prevMarks);
  const before = current();
  const marksMoved = next.marks !== prevMarks;
  // The marks first: the listeners the lists' change calls read them (useKeptMinimized).
  if (marksMoved) {
    orgMarks = next.marks;
    try { localStorage.setItem(ORG_MARKS_KEY, JSON.stringify(next.marks)); } catch { /* storage off or full */ }
  }
  set(() => next.lists);
  // The marks alone changed: tell the listeners the lists' change did not.
  if (marksMoved && current() === before) for (const l of listeners) l();
}

/** The Org page shows these sessions now: a marked one it shows is off the bar, one it does not is a chip. */
export function applyOrgShown(shown: ReadonlySet<string>): void {
  orgShown = shown;
  const home = new Set(stripIds());
  setOrg((l, marks) => orgAfterShownChange(l, marks, shown, home));
}

/** A session opened from the bar on a page that is not Home's strip (the Org page): it leaves the
 *  bar, and a chip keeps its minimized mark there (orgTaskbarMarks.ts). An open the page never
 *  shows comes back to the bar after ORG_OPEN_GRACE_MS (the page reports only what changes). */
export function takeFromTaskbar(sessionId: string): void {
  setOrg((l, marks) => orgTakeFromBar(l, marks, sessionId, orgShown ?? undefined));
  if (orgGrace) clearTimeout(orgGrace);
  orgGrace = setTimeout(() => { orgGrace = null; if (orgShown) applyOrgShown(orgShown); }, ORG_OPEN_GRACE_MS);
}

/** The user closed this session's panel on the Org page: its mark goes. Called before it leaves. */
export function forgetOrgMinimized(sessionId: string): void {
  setOrg((l, marks) => ({ lists: l, marks: orgForgetMark(marks, sessionId) }));
}

// A Minimize on any panel: the session joins the chips. Home hears the same request and takes
// the column off its strip when it shows one (its strip change then finds the chip already there).
if (typeof window !== 'undefined') onMinimizeToTaskbar((sessionId) => setOrg((l, marks) => ({ lists: minimizeOffStrip(l, sessionId), marks: orgForgetMark(marks, sessionId) })));

/** Tests only: hear what a live hook hears. */
export function subscribeTaskbarForTests(listener: () => void): () => void {
  return subscribe(listener);
}

/** Tests only: forget the lists, to read them from storage again. */
export function resetTaskbarStoreForTests(): void {
  lists = null;
  orgMarks = null;
  orgShown = null;
  if (orgGrace) { clearTimeout(orgGrace); orgGrace = null; }
  for (const l of listeners) l();
}
