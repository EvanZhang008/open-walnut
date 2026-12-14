import { startTransition, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { HeldList } from '@/contexts/TasksContext';
import { afterPaintOrSoon } from '@/utils/after-paint';

/** A collapsed panel's tasks before its turn: one empty list, so its memos hold. */
const NO_TASKS: HeldList['tasks'] = [];

/**
 * Home's task panel gets its first loaded list at once when it is shown, and when it is collapsed
 * only once the frame that shows the rest of the first screen has painted.
 *
 * The panel stays mounted while collapsed (width 0), so opening it is instant. Its first render with
 * the list was the largest piece of work in a start: on a copy of the user's data it sat in the one
 * scheduler task that also painted the first screen, 492 to 1,090 ms, the panel's own subtree 199 to
 * 510 ms of it (2026-12-13, WebKit). Nobody sees a collapsed panel, so until its turn it is handed
 * the list as still loading (the panel, its shortcuts and its listeners stay mounted: only the list
 * waits, as TasksHeldWhileAway holds only the list), and the list follows after the paint, as a
 * transition of this component alone (the page around it does not draw again). Shown before that,
 * the list goes through in the same render that shows the panel.
 *
 * `onDrawn` runs after the commit that hands the panel its loaded list (the saved scroll comes back
 * then); what it returns runs when that list goes away again or the panel unmounts.
 * Guard: tests/web/first-list-after-paint.test.ts.
 */
export function FirstListAfterPaint({ list, shown, onDrawn, children }: {
  list: HeldList;
  shown: boolean;
  onDrawn?: () => (() => void) | undefined;
  children: (list: HeldList) => ReactNode;
}) {
  const [through, setThrough] = useState(shown);
  // Shown before its turn: through in this same render (React's state from a render, no extra commit).
  if (shown && !through) setThrough(true);
  const listIn = !list.loading;
  useEffect(() => {
    if (through || !listIn) return undefined;
    let gone = false;
    afterPaintOrSoon(() => { if (!gone) startTransition(() => setThrough(true)); });
    return () => { gone = true; };
  }, [through, listIn]);
  // Before its turn the loaded list is handed as still loading. `shown` too: the render that sets
  // it, which React runs again at once, hands the list over as well.
  const waiting = listIn && !through && !shown;
  const handed = useMemo(() => (waiting ? { ...list, tasks: NO_TASKS, loading: true } : list), [waiting, list]);
  useEffect(() => (handed.loading ? undefined : onDrawn?.()), [handed.loading, onDrawn]);
  return children(handed);
}
