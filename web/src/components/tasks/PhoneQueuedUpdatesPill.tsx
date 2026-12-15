/**
 * `1 update` / `N updates` at the top of the home list (spec 4.5, C61): the
 * reorders useStableOrder held back while the thumb was on the list or a layer
 * was open. A tap applies them and goes to the top; so does coming to rest at
 * the top of the list. 44 px tall, floating just under the search row.
 */
import { useQueuedUpdates, updatesLabel } from './useStableOrder';
import { homeListScroller } from './phone-row-behavior';
import { tellKeeperOf } from '@/hooks/scroll-jump';

export function PhoneQueuedUpdatesPill() {
  const { pending, apply } = useQueuedUpdates();
  if (pending <= 0) return null;
  return (
    <button
      type="button"
      className="btn btn-primary phone-updates-pill"
      data-testid="phone-updates-pill"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        apply();
        // His tap's scroll: the list's keeper is told first, before the reorder commits (after this
        // handler), so that commit holds no row it would put back against the scroll; at the top
        // already, nothing moves and the keeper keeps what it holds (as the title's tap, PhoneTopBar.tsx).
        const box = homeListScroller();
        if (box) { if (box.scrollTop > 0) tellKeeperOf(box); box.scrollTo({ top: 0, behavior: 'smooth' }); }
      }}
    >
      {updatesLabel(pending)}
    </button>
  );
}
