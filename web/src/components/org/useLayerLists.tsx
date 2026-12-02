/**
 * The flat layout's lists as layers (experiment threads_layers): OrgThreads hands its four lists, its
 * card and how to open a folded list here, draws each list with `draw(name)`, and wraps the view in
 * `Provider`, which gives its parts the layers (thread-layers-context.ts) and the drag that hangs a
 * card under another (ThreadLayerDrag.tsx). The groups layout (OrgThreadsByState) reads the same
 * layers from the context. Off, there are no layers and every list draws its plain cards
 * (plainLists), so the view is today's exactly. Walnut's own placements are drawn only while
 * threads_layers_auto is on (core/org/thread-layers-view.ts branchesDrawn): every layer part reads
 * `all` from here, so off, each such thread is its own card again everywhere at once.
 */
import { useMemo, useRef, type ReactNode } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { branchesDrawn, LAYER_FLAT_ORDER, layerFlatLists, plainLists } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { ThreadLayersContext, type ThreadLayers } from './thread-layers-context';
import { drawEntries } from './thread-layer-entries';
import { LayerDragArea } from './ThreadLayerDrag';

type FlatList = typeof LAYER_FLAT_ORDER[number];

function LayersProvider({ value, children }: { value: ThreadLayers | null; children: ReactNode }) {
  return (
    <ThreadLayersContext.Provider value={value}>
      <LayerDragArea layers={value}>{children}</LayerDragArea>
    </ThreadLayersContext.Provider>
  );
}

export function useLayerLists(
  parts: Omit<ThreadLayers, 'all' | 'reveal'> & { all: readonly OrgThread[] | null; openList: (list: Exclude<FlatList, 'open'>) => void },
  lists: Readonly<Record<FlatList, readonly OrgThread[]>>,
) {
  const on = useExperimental('threads_layers');
  // Walnut's own placements are drawn only while its switch is on (branchesDrawn): off, each is its own card again.
  const walnutOn = useExperimental('threads_layers_auto');
  const { state, node, now, openList } = parts;
  const all = useMemo(() => (parts.all ? branchesDrawn(parts.all, walnutOn) : null), [parts.all, walnutOn]);
  const { open, hidden, snoozed, closed } = lists;
  const entries = useMemo(() => {
    const ls = { open, hidden, snoozed, closed };
    return on && all ? layerFlatLists(ls, all) : plainLists(ls);
  }, [on, all, open, hidden, snoozed, closed]);
  // The card is made anew on every render (it reads the list's focus): read through a ref, so the value stays one object.
  const cardRef = useRef(parts.card);
  cardRef.current = parts.card;
  const card = useLeanCallback<ThreadLayers['card']>((t, o) => cardRef.current(t, o), []);
  // A jump to a parent card folded in a list (the Needs you card's Show): that list opens first.
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const reveal = useLeanCallback((key: string) => {
    const list = LAYER_FLAT_ORDER.find((l) => entriesRef.current[l].some((e) => e.key === key));
    if (list && list !== 'open') openList(list);
  }, [openList]);
  const value = useMemo<ThreadLayers | null>(() => (on && all ? { all, state, node, now, card, reveal } : null), [on, all, state, node, now, card, reveal]);
  return {
    Provider: LayersProvider,
    value,
    draw: (name: FlatList): ReactNode[] => drawEntries(entries[name], card),
  };
}
