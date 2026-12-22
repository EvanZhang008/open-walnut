/**
 * Watching: the threads he keeps an eye on, a group of their own at the top of a node's Threads
 * (2026-11-23, the user, translated: "turn the pin into a watch ... its own category ... of course
 * it is still in working or whatever, but at the same time it is in Watching ... the same idea as
 * our tasks: a task can become watching, also its own category"). Each watched thread is drawn here
 * AND in its own group, by the same card (OrgThreads ThreadItem with a `copy`); nothing else about
 * it moves. The list is oldest watch first and he drags a card by its grip to reorder it, written as
 * the thread's `watched.at` (the task Watching's order, tasks/status-sections.ts watchReorder). It
 * opens unfolded and keeps his fold (utils/view-memory.ts). With every group folding (experiment
 * threads_fold_by_state) the list gives its fold (`fold`, thread-group-folds.ts): folded at first,
 * kept with the list's other groups, its folded head carrying the unread dot (`news`).
 */
import { memo, useMemo, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react';
import { DndContext, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { PointerSensor } from '@/utils/dnd-pointer-sensor';
import { useSortable, verticalListSortingStrategy, type AnimateLayoutChanges, defaultAnimateLayoutChanges } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { SameOrderSortableContext } from '@/components/common/SameOrderSortableContext';
import { ICON_EYE_FILLED } from '@/components/common/Icons';
import type { OrgThread } from '@/api/org-threads';
import { watchReorder } from '../tasks/status-sections';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { ThreadLayersContext } from './thread-layers-context';
import { ThreadGroupHead } from './ThreadGroupHead';
import type { Fold } from './useThreadListFolds';
import { COVER_LIST_PROPS } from './leave-motion-names';

/**
 * The card drawn a second time, in Watching (OrgThreads.tsx ThreadCard): its element ids get a suffix
 * so the two copies never share one, and its grip drags it in that list.
 */
export interface WatchingCopy {
  setNodeRef: (el: HTMLElement | null) => void;
  style: CSSProperties;
  grip: HTMLAttributes<HTMLElement>;
  dragging: boolean;
}

const DRAG = { activationConstraint: { distance: 5 } };
// A card that was just dropped takes its place at once, with no slide back from where it started.
const noAnimateAfterDrag: AnimateLayoutChanges = (args) => (args.isSorting || args.wasDragging ? false : defaultAnimateLayoutChanges(args));

const SortableCard = memo(function SortableCard({ t, card }: { t: OrgThread; card: (t: OrgThread, copy: WatchingCopy) => ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: t.id, animateLayoutChanges: noAnimateAfterDrag });
  const copy = useMemo<WatchingCopy>(() => ({
    setNodeRef,
    style: { transform: CSS.Transform.toString(transform), transition, ...(isDragging ? { zIndex: 2, position: 'relative' as const } : {}) },
    grip: { ...attributes, ...listeners },
    dragging: isDragging,
  }), [setNodeRef, attributes, listeners, transform, transition, isDragging]);
  return <>{card(t, copy)}</>;
});

/** The places a drop writes: each moved thread's new `watched.at`. Pure. */
export function watchingReorder(threads: readonly OrgThread[], fromId: string, toIndex: number, now: number): { id: string; watch_at: string }[] {
  const rows = threads.map((t) => ({ id: t.id, watched_at: t.watched?.at }));
  return watchReorder(rows, fromId, toIndex, now).map((w) => ({ id: w.id, watch_at: w.watched_at }));
}

export function OrgThreadsWatching({ threads, card, onReorder, fold, news = false }: {
  /** The watched threads, in Watching's order (thread-view.ts watchingOf). */
  threads: readonly OrgThread[];
  card: (t: OrgThread, copy: WatchingCopy) => ReactNode;
  onReorder: (writes: { id: string; watch_at: string }[]) => void;
  /** Its fold as the list keeps it (threads_fold_by_state); left out, its own. */
  fold?: Fold;
  /** Something in it is for him (thread-group-folds.ts groupHasNews): the folded head's dot. */
  news?: boolean;
}) {
  // Folded or open stays as he left it, like the task panel's Watching (utils/view-memory.ts).
  const [ownOpen, setOwnOpen] = usePageView('org', 'threads.watchingOpen', true, isBoolean);
  const open = fold ? fold.open : ownOpen;
  const setOpen = fold ? fold.set : setOwnOpen;
  const sensors = useSensors(useSensor(PointerSensor, DRAG));
  const ids = useMemo(() => threads.map((t) => t.id), [threads]);
  const onDragEnd = useLeanCallback((e: DragEndEvent) => {
    const to = e.over ? ids.indexOf(String(e.over.id)) : -1;
    if (to < 0 || String(e.active.id) === String(e.over?.id)) return;
    const writes = watchingReorder(threads, String(e.active.id), to, Date.now());
    if (writes.length) onReorder(writes);
  }, [ids, threads, onReorder]);
  if (!threads.length) return null;
  return (
    <section className="org-thread-group org-thread-watching" data-testid="org-thread-group" data-group="watching" data-open={open ? 'true' : 'false'}>
      <ThreadGroupHead open={open} count={threads.length} cards={threads} news={news} onClick={() => setOpen(!open)}>
        <span className="org-thread-group-label"><span className="org-thread-watching-eye" aria-hidden="true">{ICON_EYE_FILLED}</span>Watching</span>
      </ThreadGroupHead>
      {open && (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SameOrderSortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ul className="org-thread-list" {...COVER_LIST_PROPS} data-testid="org-thread-list" data-show="watching">
              {/* A copy here draws no layers (no Move under menu): its own group's card has them. */}
              <ThreadLayersContext.Provider value={null}>{threads.map((t) => <SortableCard key={t.id} t={t} card={card} />)}</ThreadLayersContext.Provider>
            </ul>
          </SameOrderSortableContext>
        </DndContext>
      )}
    </section>
  );
}
