/**
 * A thread card's ⋯ menu with threads_layers on: "Move under..." is a setting row (the parent it hangs
 * under as its value) that opens the list of the node's open top-level threads and its parents, the
 * parents first, then the newest (the one it hangs under checked), and "Take out" takes it out of its
 * parent. The list is its own portalled flyout of at most 8 rows with a filter box (OptionPickerFlyout,
 * as the project picker does), never rows inside the menu: a node has dozens of threads. Each pick is
 * one write with an Undo toast (useThreadLayerMove.ts). The shared ContextMenu hung under its button
 * (placed by useMenuPlacement, portalled), as NoteProtectMenu is. Drawn only inside a list that
 * provides the layers (thread-layers-context.ts) and for the node's own threads.
 */
import { useMemo, useRef } from 'react';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import { OptionPickerFlyout, useCursorFlyout } from '@/components/tasks/CursorFlyout';
import { useMenuButton } from '@/components/settings/sections/useMenuButton';
import { ICON_MORE } from '@/components/common/Icons';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { moveTargets, threadParents } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { useThreadLayers } from './thread-layers-context';
import { useThreadLayerMove } from './useThreadLayerMove';
import { LayerGrip } from './ThreadLayerDrag';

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
  const button = useLeanCallback(() => anchor.current?.querySelector<HTMLButtonElement>('button') ?? null, []);
  const { menu, buttonProps, close } = useMenuButton(button);
  const move = useThreadLayerMove(layers?.state);
  const all = layers?.all;
  const places = useCursorFlyout<null>();
  const openPlaces = useRef(places.open);
  openPlaces.current = places.open;
  const items = useMemo(() => (menu && all ? layerMenuItems(t, all, (to) => { void move(t, to, threadParents(all).get(t.id)?.title); }, () => {
    const rect = button()?.getBoundingClientRect();
    if (rect) openPlaces.current(null, { x: rect.left, y: rect.top, bottom: rect.bottom + 4 }, button());
  }) : []), [menu, all, t, move, button]);
  const options = useMemo(() => (all ? moveTargets(all, t.id).map((p) => ({ value: p.id, label: p.title })) : []), [all, t.id]);
  if (!layers || t.owner || t.closed) return null;
  return (
    <span ref={anchor} className="org-thread-layer-anchor" onPointerDown={(e) => e.stopPropagation()}>
      <LayerGrip t={t} />
      <button type="button" className="btn btn-sm btn-ghost org-thread-layer-btn" aria-label={`Move "${t.title}" under a parent`} title="Move under a parent, or take out" data-testid="org-thread-layer-menu-btn" {...buttonProps}>
        {ICON_MORE}
      </button>
      {menu && (
        <ContextMenu
          point={menu}
          anchorRef={anchor}
          ariaLabel={`Move "${t.title}" under a parent`}
          testId="org-thread-layer-menu"
          returnFocus={button()}
          highlightFirst={menu.keys}
          onClose={close}
          items={items}
        />
      )}
      {places.state && (
        <OptionPickerFlyout
          anchorPoint={places.state.point}
          anchorRef={places.noTrigger}
          options={options}
          current={threadParents(layers.all).get(t.id)?.id}
          ariaLabel={`Put "${t.title}" under`}
          maxRows={PLACES_MAX_ROWS}
          filterFrom={PLACES_FILTER_FROM}
          onPick={(id) => {
            const to = options.find((o) => o.value === id);
            if (to) void move(t, { id, title: to.label }, threadParents(layers.all).get(t.id)?.title);
          }}
          onClose={places.close}
        />
      )}
    </span>
  );
}
