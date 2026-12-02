/**
 * A thread card's ⋯ menu with threads_layers on: "Move under..." lists the node's open top-level
 * threads and its parents (the one it hangs under checked), and "Take out" takes it out of its
 * parent. Each pick is one write with an Undo toast (useThreadLayerMove.ts). The shared ContextMenu
 * hung under its button (placed by useMenuPlacement, portalled), as NoteProtectMenu is. Drawn only
 * inside a list that provides the layers (thread-layers-context.ts) and for the node's own threads.
 */
import { useMemo, useRef } from 'react';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import { useMenuButton } from '@/components/settings/sections/useMenuButton';
import { ICON_FOLDER, ICON_MORE } from '@/components/common/Icons';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { moveTargets, threadParents } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { useThreadLayers } from './thread-layers-context';
import { useThreadLayerMove } from './useThreadLayerMove';
import { LayerGrip } from './ThreadLayerDrag';

/** An arrow out of a box: Take out. */
const ICON_TAKE_OUT = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5V13a.5.5 0 0 1-.5.5h-8A.5.5 0 0 1 3 13V5a.5.5 0 0 1 .5-.5H7" /></svg>;

/** The menu's rows: the heading, one row per place it may go (its own checked), then Take out. Pure. */
export function layerMenuItems(t: OrgThread, all: readonly OrgThread[], run: (to: { id: string; title: string } | null) => void): ContextMenuItem[] {
  const current = threadParents(all).get(t.id);
  const places = moveTargets(all, t.id);
  return [
    { key: 'move-under', label: 'Move under…', section: true },
    ...places.map((p): ContextMenuItem => ({
      key: `under-${p.id}`, label: p.title, icon: ICON_FOLDER, checked: current?.id === p.id,
      title: p.named ? `Put it under "${p.title}"` : `Put it under the thread "${p.title}"`,
      onSelect: () => { if (current?.id !== p.id) run(p); },
    })),
    ...(places.length ? [] : [{ key: 'none', label: 'No other open thread here', info: true }]),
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
  const items = useMemo(() => (menu && all ? layerMenuItems(t, all, (to) => { void move(t, to, threadParents(all).get(t.id)?.title); }) : []), [menu, all, t, move]);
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
    </span>
  );
}
