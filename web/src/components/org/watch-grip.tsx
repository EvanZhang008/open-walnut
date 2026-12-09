/**
 * The grip a Watching copy is dragged by (OrgThreadsWatching), drawn inside the copy itself: a card of
 * the cards' Watching (OrgThreads ThreadCard) and a row of the new Threads screen's (request-view-watching.tsx).
 */
import type { WatchingCopy } from './OrgThreadsWatching';

export function WatchGrip({ title, copy }: { title: string; copy: WatchingCopy }) {
  // A handle, not a button of the family: dnd-kit gives it its role and keyboard focus.
  return (
    <span className="org-thread-grip" data-testid="org-thread-watch-grip" aria-label={`Drag "${title}" to reorder Watching`} title="Drag to reorder" {...copy.grip}>
      <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true"><circle cx="3" cy="3" r="1.2" /><circle cx="7" cy="3" r="1.2" /><circle cx="3" cy="7" r="1.2" /><circle cx="7" cy="7" r="1.2" /><circle cx="3" cy="11" r="1.2" /><circle cx="7" cy="11" r="1.2" /></svg>
    </span>
  );
}
