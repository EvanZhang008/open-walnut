/**
 * A thread card's ⋯ menu with threads_layers on: "Move under..." is a setting row (the parent it hangs
 * under as its value) that opens the list of the node's open top-level threads and its parents, the
 * parents first, then the newest (the one it hangs under checked), and "Take out" takes it out of its
 * parent. The list is its own portalled flyout of at most 8 rows with a filter box (OptionPickerFlyout,
 * as the project picker does), never rows inside the menu: a node has dozens of threads. Each pick is
 * one write (useThreadLayerMove.ts); the card stays and its "Parent: ..." line changes (ThreadParentLine.tsx). The shared ContextMenu hung under its button
 * (placed by useMenuPlacement, portalled), as NoteProtectMenu is. Those rows are drawn only inside a
 * list that provides the layers (thread-layers-context.ts) and for the node's own threads.
 *
 * It is the THREAD's menu (a box has its own, thread-card-box-menu.tsx), so what else is done to the
 * whole thread is a row of it too: with threads_compact on, "Compact replies" and "Undo compact"
 * (thread-compact-menu.tsx), after the layer rows, or alone where the list draws no layers and on a
 * card of a task below (PoppedThreadCard.tsx: a thread kept on that task, which the layers never
 * move). With no row of either kind the card has no menu. Every card that draws a combined box has
 * this menu (tests/web/thread-compact-menu-guard.test.ts).
 */
import { useEffect, useMemo, useRef } from 'react';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import { OptionPickerFlyout, useCursorFlyout } from '@/components/tasks/CursorFlyout';
import { useMenuButton } from '@/components/settings/sections/useMenuButton';
import { ICON_MORE } from '@/components/common/Icons';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { moveTargets, threadParents } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { useThreadLayers } from './thread-layers-context';
import { useThreadLayerMove } from './useThreadLayerMove';
import { compactMenuItems } from './thread-compact-menu';
import { useCompactMenu } from './useThreadCompact';

/** An arrow out of a box: Take out. */
const ICON_TAKE_OUT = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5V13a.5.5 0 0 1-.5.5h-8A.5.5 0 0 1 3 13V5a.5.5 0 0 1 .5-.5H7" /></svg>;

/** The most rows the list of places shows at once, and the count of places above which it has a filter box. */
export const PLACES_MAX_ROWS = 8;
export const PLACES_FILTER_FROM = 6;

/** The menu's rows: Move under... (the parent it hangs under as its value), then Take out. Pure. */
export function layerMenuItems(t: OrgThread, all: readonly OrgThread[], run: (to: { id: string; title: string } | null) => void, openPlaces: () => void): ContextMenuItem[] {
  const current = threadParents(all).get(t.id);
  const places = moveTargets(all, t.id);
  return [
    {
      key: 'move-under', label: 'Move under…', value: current?.title ?? 'None',
      disabled: !places.length, title: places.length ? 'Pick the thread to put it under' : 'It has no other open thread to go under',
      onSelect: openPlaces,
    },
    { key: 'div', divider: true },
    { key: 'take-out', label: 'Take out', icon: ICON_TAKE_OUT, disabled: !current, title: current ? `Take it out of "${current.title}"` : 'It hangs under no parent', onSelect: () => run(null) },
  ];
}

export function ThreadLayerMenu({ t }: { t: OrgThread }) {
  const layers = useThreadLayers();
  const anchor = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const button = useLeanCallback(() => buttonRef.current, []);
  const { menu, buttonProps, close } = useMenuButton(button);
  const move = useThreadLayerMove(layers?.state);
  const all = layers?.all;
  const places = useCursorFlyout<null>();
  const openPlaces = useRef(places.openFrom);
  openPlaces.current = places.openFrom;
  // The layer rows: only where the list draws layers, on the node's own open threads.
  const layered = !!layers && !t.owner && !t.closed;
  // The Compact rows (threads_compact): what the card's boxes say it may offer now.
  const compact = useCompactMenu();
  // The list hangs against the ⋯ button and follows it: the page lays out under an open list (a
  // node's chat arriving gives every card its Follow up box), and the button moves with its card.
  const items = useMemo(() => {
    if (!menu) return [];
    const own = layered && all ? layerMenuItems(t, all, (to) => { void move(t, to); }, () => {
      const el = button();
      if (el) openPlaces.current(null, el);
    }) : [];
    const more = compact ? compactMenuItems(compact) : [];
    return own.length && more.length ? [...own, { key: 'div-compact', divider: true }, ...more] : [...own, ...more];
  }, [menu, layered, all, t, move, button, compact]);
  const options = useMemo(() => (all ? moveTargets(all, t.id).map((p) => ({ value: p.id, label: p.title })) : []), [all, t.id]);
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
  if (!layered && !compact) return null;
  // Named by what it holds: the layer rows' own name where it has them (as before), else the thread's.
  const name = layered ? `Move "${t.title}" under a parent` : `More for "${t.title}"`;
  return (
    <span ref={anchor} className="org-thread-layer-anchor" onPointerDown={(e) => e.stopPropagation()}>
      <button ref={buttonRef} type="button" className="btn btn-sm btn-ghost org-thread-layer-btn" aria-label={name} title={layered ? 'Move under a parent, or take out' : 'More'} data-testid="org-thread-layer-menu-btn" aria-busy={compact?.busy || undefined} {...buttonProps}>
        {ICON_MORE}
      </button>
      {menu && (
        <ContextMenu
          point={menu}
          anchorRef={anchor}
          ariaLabel={name}
          testId="org-thread-layer-menu"
          returnFocus={button()}
          highlightFirst={menu.keys}
          onClose={close}
          items={items}
        />
      )}
      {places.state && layers && (
        <OptionPickerFlyout
          {...places.anchor}
          options={options}
          current={threadParents(layers.all).get(t.id)?.id}
          ariaLabel={`Put "${t.title}" under`}
          maxRows={PLACES_MAX_ROWS}
          filterFrom={PLACES_FILTER_FROM}
          onPick={(id) => {
            const to = options.find((o) => o.value === id);
            if (to) void move(t, { id, title: to.label });
          }}
          onClose={places.close}
        />
      )}
    </span>
  );
}
