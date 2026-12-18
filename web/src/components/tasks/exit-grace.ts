/**
 * The exit grace of the task panel (TodoPanel.tsx): a task completed or parked while the page
 * shows it stays where it was drawn for EXIT_GRACE_MS, then fades out with its batch, so the row
 * leaves under the eye instead of popping.
 *
 * Only a task the page has drawn in the state it leaves has a grace: one completed or parked
 * before this page ever had it open has nothing to fade out. 2026-12-18: a task parked through the
 * API a second before the page opened was held as Working in its tier for the rest of its window,
 * so the first All view counted Waiting two short, and the same view a moment later (or after its
 * tab was picked again) counted it right (task-status-and-wait.spec.ts, red on main). Pure, so
 * tests/web/exit-grace.test.ts holds the rule.
 */
import type { Task } from '@open-walnut/core';

export const EXIT_GRACE_MS = 3_150;

/** What the page has drawn so far: the tasks it had open (not done) and not parked. */
export interface DrawnStates {
  open: Set<string>;
  unparked: Set<string>;
}

export const newDrawnStates = (): DrawnStates => ({ open: new Set(), unparked: new Set() });

const isDone = (t: Pick<Task, 'status' | 'phase'>): boolean => t.status === 'done' || t.phase === 'COMPLETE';

/** Parked is the WAITING phase itself: the grace follows the park write, not the state a reader shows. */
const isParked = (t: Pick<Task, 'phase'>): boolean => t.phase === 'WAITING';

/** Notes what the page drew (call after a render with its tasks is committed, after the batch
 *  effect read the states before it), and forgets a task no longer in the list. */
export function noteDrawnStates(drawn: DrawnStates, tasks: readonly Pick<Task, 'id' | 'status' | 'phase'>[]): void {
  const present = new Set<string>();
  for (const t of tasks) {
    present.add(t.id);
    if (!isDone(t)) drawn.open.add(t.id);
    if (!isParked(t)) drawn.unparked.add(t.id);
  }
  for (const set of [drawn.open, drawn.unparked]) {
    for (const id of set) if (!present.has(id)) set.delete(id);
  }
}

const inWindow = (at: string | undefined | null, now: number): boolean => {
  if (!at) return false;
  const elapsed = now - new Date(at).getTime();
  return elapsed >= 0 && elapsed < EXIT_GRACE_MS;
};

/** A window that closed between the render that drew the task held and the effect after it: the
 *  render's memos still hold it and no timer will redraw it, so the effect redraws once. */
export function graceClosedSince(at: number, renderAt: number, now: number): boolean {
  return now - at >= EXIT_GRACE_MS && at + EXIT_GRACE_MS > renderAt;
}

/** A done task the page drew open, completed inside the window. */
export function inCompletionGrace(t: Pick<Task, 'id' | 'status' | 'phase' | 'completed_at'>, drawn: DrawnStates, now: number): boolean {
  return isDone(t) && drawn.open.has(t.id) && inWindow(t.completed_at, now);
}

/** A parked task the page drew before it was parked, parked inside the window. */
export function inParkingGrace(t: Pick<Task, 'id' | 'phase' | 'phase_changed_at'>, drawn: DrawnStates, now: number): boolean {
  return isParked(t) && drawn.unparked.has(t.id) && inWindow(t.phase_changed_at, now);
}
