/**
 * A thread card's ⋯ menu: what is done to the whole thread (a box has its own menu,
 * thread-card-box-menu.tsx). With threads_compact on, "Compact replies" and "Undo compact"
 * (thread-compact-menu.tsx); with no row the card has no menu. It has none that merges, splits or moves
 * a thread: the AI does that, and the card has its Undo (ThreadUndoLine.tsx). Every card that draws a
 * combined box has this menu, a card of a task below too (tests/web/thread-compact-menu-guard.test.ts).
 * The shared ContextMenu hung under its button (placed by useMenuPlacement, portalled).
 */
import { useEffect, useMemo, useRef } from 'react';
import { ContextMenu } from '@/components/common/ContextMenu';
import { useMenuButton } from '@/components/settings/sections/useMenuButton';
import { ICON_MORE } from '@/components/common/Icons';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { OrgThread } from '@/api/org-threads';
import { compactMenuItems } from './thread-compact-menu';
import { useCompactMenu } from './useThreadCompact';

export function ThreadCardMenu({ t }: { t: OrgThread }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const button = useLeanCallback(() => buttonRef.current, []);
  const { menu, buttonProps, close } = useMenuButton(button);
  // The Compact rows (threads_compact): what the card's boxes say it may offer now.
  const compact = useCompactMenu();
  const items = useMemo(() => (menu && compact ? compactMenuItems(compact) : []), [menu, compact]);
  // Opening the menu is his next act on the card: a Compact call that did not go is said no longer.
  // Only as it opens (closed, then open): `compact` is a new object at every change of the card's
  // compact state, so a failure that comes while the menu is open would be taken away as it came.
  const wasOpen = useRef(false);
  const clearFailed = compact?.clear;
  useEffect(() => {
    const open = !!menu;
    if (open && !wasOpen.current) clearFailed?.();
    wasOpen.current = open;
  }, [menu, clearFailed]);
  if (!compact) return null;
  const name = `More for "${t.title}"`;
  return (
    <span ref={anchor} className="org-thread-menu-anchor" onPointerDown={(e) => e.stopPropagation()}>
      <button ref={buttonRef} type="button" className="btn btn-sm btn-ghost org-thread-menu-btn" aria-label={name} title="More" data-testid="org-thread-menu-btn" aria-busy={compact.busy || undefined} {...buttonProps}>
        {ICON_MORE}
      </button>
      {menu && (
        <ContextMenu
          point={menu}
          anchorRef={anchor}
          ariaLabel={name}
          testId="org-thread-menu"
          returnFocus={button()}
          highlightFirst={menu.keys}
          onClose={close}
          items={items}
        />
      )}
    </span>
  );
}
