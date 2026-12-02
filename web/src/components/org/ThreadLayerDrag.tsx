/**
 * Drag a thread card onto another card or a parent card to hang it there (experiment threads_layers;
 * the design page promised it beside the card menu's Move under...). The app's one drag library,
 * dnd-kit, as Watching uses it (OrgThreadsWatching.tsx): a grip in the card's tools starts it (a
 * pointer only; a keyboard keeps the menu), and the drop hangs the card under the card or parent
 * under the pointer with the same write and Undo toast as the menu (useThreadLayerMove.ts). A card
 * dropped on a branch goes under that branch's parent; a drop on itself, its own parent or one of
 * its own branches does nothing.
 */
import { useRef, useState, type ReactNode } from 'react';
import { DndContext, DragOverlay, PointerSensor, useDraggable, useSensor, useSensors, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from '@dnd-kit/core';
import { moveTargets, threadParents } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { log } from '@/utils/log';
import { useThreadLayerMove } from './useThreadLayerMove';
import type { ThreadLayers } from './thread-layers-context';
import '@/styles/thread-layer-drag.css';

const DRAG = { activationConstraint: { distance: 5 } };
const DROP_MARK = 'data-drop-target';

/** What a pointer at (x, y) would hang `t` under: a parent card's parent, a card's thread (or its parent); null for none it may go under. */
export function dropTarget(t: OrgThread, all: readonly OrgThread[], x: number, y: number): { id: string; title: string; el: HTMLElement } | null {
  const at = document.elementFromPoint(x, y);
  const parentEl = at?.closest<HTMLElement>('[data-testid="org-thread-parent"]');
  const cardEl = at?.closest<HTMLElement>('[data-testid="org-thread"]:not([data-copy])');
  const el = parentEl ?? cardEl;
  const raw = parentEl?.dataset.parentId ?? cardEl?.dataset.threadId;
  if (!el || !raw) return null;
  const id = threadParents(all).get(raw)?.id ?? raw;
  const place = moveTargets(all, t.id).find((p) => p.id === id);
  if (!place || threadParents(all).get(t.id)?.id === id) return null;
  return { id: place.id, title: place.title, el };
}

/** The point the pointer is at now: where the drag started, moved by its delta. */
function pointOf(e: DragMoveEvent | DragEndEvent): { x: number; y: number } | null {
  const start = e.activatorEvent as PointerEvent | undefined;
  if (!start || typeof start.clientX !== 'number') return null;
  return { x: start.clientX + e.delta.x, y: start.clientY + e.delta.y };
}

export function LayerDragArea({ layers, children }: { layers: ThreadLayers | null; children: ReactNode }) {
  const sensors = useSensors(useSensor(PointerSensor, DRAG));
  const move = useThreadLayerMove(layers?.state);
  const [dragging, setDragging] = useState<OrgThread | null>(null);
  const marked = useRef<HTMLElement | null>(null);
  const mark = (el: HTMLElement | null) => {
    if (marked.current === el) return;
    marked.current?.removeAttribute(DROP_MARK);
    el?.setAttribute(DROP_MARK, 'true');
    marked.current = el;
  };
  const onStart = useLeanCallback((e: DragStartEvent) => setDragging((e.active.data.current?.thread as OrgThread | undefined) ?? null), []);
  const onMove = useLeanCallback((e: DragMoveEvent) => {
    const p = pointOf(e);
    mark(dragging && layers && p ? dropTarget(dragging, layers.all, p.x, p.y)?.el ?? null : null);
  }, [dragging, layers]);
  const onEnd = useLeanCallback((e: DragEndEvent) => {
    const t = dragging;
    const p = pointOf(e);
    mark(null);
    setDragging(null);
    if (!t || !layers || !p) return;
    const to = dropTarget(t, layers.all, p.x, p.y);
    log.info('org-threads', 'thread card dropped', { threadId: t.id, to: to?.id ?? null });
    if (to) void move(t, { id: to.id, title: to.title }, threadParents(layers.all).get(t.id)?.title);
  }, [dragging, layers, move]);
  if (!layers) return <>{children}</>;
  return (
    <DndContext sensors={sensors} onDragStart={onStart} onDragMove={onMove} onDragEnd={onEnd} onDragCancel={() => { mark(null); setDragging(null); }}>
      {children}
      <DragOverlay dropAnimation={null} style={{ pointerEvents: 'none' }}>
        {dragging && <span className="org-thread-layer-drag" data-testid="org-thread-layer-drag">{dragging.title}</span>}
      </DragOverlay>
    </DndContext>
  );
}

/** The grip a card is dragged by (a pointer only: no Tab stop, the menu is the keyboard's way). */
export function LayerGrip({ t }: { t: OrgThread }) {
  const { setNodeRef, listeners } = useDraggable({ id: `layer-${t.id}`, data: { thread: t } });
  return (
    <span ref={setNodeRef} className="org-thread-layer-grip" data-testid="org-thread-layer-grip" title="Drag onto another card to put it under that one" aria-hidden="true" {...listeners}>
      <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true"><circle cx="3" cy="3" r="1.2" /><circle cx="7" cy="3" r="1.2" /><circle cx="3" cy="7" r="1.2" /><circle cx="7" cy="7" r="1.2" /><circle cx="3" cy="11" r="1.2" /><circle cx="7" cy="11" r="1.2" /></svg>
    </span>
  );
}
