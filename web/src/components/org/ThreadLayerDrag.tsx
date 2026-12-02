/**
 * Drag a thread card onto another card or a parent card to hang it there (experiment threads_layers;
 * the design page promised it beside the card menu's Move under...). The app's one drag library,
 * dnd-kit, as Watching uses it (OrgThreadsWatching.tsx): a grip in the card's tools starts it (a
 * pointer only; a keyboard keeps the menu), and the drop hangs the card under the card or parent
 * under the pointer with the same write and Undo toast as the menu (useThreadLayerMove.ts). A card
 * dropped on a branch goes under that branch's parent; a drop on itself, its own parent or one of
 * its own branches does nothing. The dragged title rides just outside the card it would go under (above
 * it, else below it), so that card's title and summary stay readable, and never leaves the window
 * (chipAt; 2026-12-02 review: it clipped at the right edge on pickup and covered the target's summary).
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DndContext, PointerSensor, useDraggable, useSensor, useSensors, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from '@dnd-kit/core';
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

/** Gap between the pointer and the dragged title, and between the title and the window's edge. */
const CHIP_GAP = 16;
const EDGE = 8;

/**
 * Where the dragged title's top-left goes for a pointer at `p`: just above the card it would go under
 * (`over`, its top and bottom), else just below it, else above the pointer (no card, or one taller
 * than the window); to the pointer's right, slid left at the right edge; always inside the window. Pure.
 */
export function chipAt(
  p: { x: number; y: number }, chip: { w: number; h: number }, view: { w: number; h: number }, over?: { top: number; bottom: number } | null,
): { x: number; y: number } {
  const clamp = (v: number, hi: number) => Math.max(EDGE, Math.min(v, hi));
  const fits = (y: number) => y >= EDGE && y + chip.h <= view.h - EDGE;
  const ys = [...(over ? [over.top - EDGE - chip.h, over.bottom + EDGE] : []), p.y - CHIP_GAP - chip.h, p.y + CHIP_GAP];
  const y = ys.find(fits) ?? p.y + CHIP_GAP;
  return { x: clamp(p.x + CHIP_GAP, view.w - chip.w - EDGE), y: clamp(y, view.h - chip.h - EDGE) };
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
  const chip = useRef<HTMLSpanElement | null>(null);
  const point = useRef<{ x: number; y: number } | null>(null);
  // Set straight on the element: the title follows every pointer move without a render.
  const place = () => {
    const el = chip.current;
    const p = point.current;
    if (!el || !p) return;
    const over = marked.current?.getBoundingClientRect() ?? null;
    const at = chipAt(p, { w: el.offsetWidth, h: el.offsetHeight }, { w: window.innerWidth, h: window.innerHeight }, over);
    el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
  };
  useLayoutEffect(place, [dragging]);
  const mark = (el: HTMLElement | null) => {
    if (marked.current === el) return;
    marked.current?.removeAttribute(DROP_MARK);
    el?.setAttribute(DROP_MARK, 'true');
    marked.current = el;
  };
  const onStart = useLeanCallback((e: DragStartEvent) => {
    const start = e.activatorEvent as PointerEvent | undefined;
    point.current = start && typeof start.clientX === 'number' ? { x: start.clientX, y: start.clientY } : null;
    setDragging((e.active.data.current?.thread as OrgThread | undefined) ?? null);
  }, []);
  const onMove = useLeanCallback((e: DragMoveEvent) => {
    const p = pointOf(e);
    point.current = p;
    mark(dragging && layers && p ? dropTarget(dragging, layers.all, p.x, p.y)?.el ?? null : null);
    place();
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
      {dragging && createPortal(<span ref={chip} className="org-thread-layer-drag" data-testid="org-thread-layer-drag">{dragging.title}</span>, document.body)}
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
