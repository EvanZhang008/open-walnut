/**
 * The flat layout's lists as layers (experiment threads_layers): OrgThreads hands its four lists and
 * its card here and draws each list with `draw(name)`; the groups layout (OrgThreadsByState) reads
 * the same `value` from the context this provides. Off, `value` is null and every list draws its
 * plain cards (plainLists), so the view is today's exactly.
 */
import { useMemo, type ReactNode } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { LAYER_FLAT_ORDER, layerFlatLists, plainLists } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { ThreadLayersContext, type ThreadLayers } from './thread-layers-context';
import { drawEntries } from './thread-layer-entries';

type FlatList = typeof LAYER_FLAT_ORDER[number];

export function useLayerLists(parts: Omit<ThreadLayers, 'all'> & { all: readonly OrgThread[] | null }, lists: Readonly<Record<FlatList, readonly OrgThread[]>>) {
  const on = useExperimental('threads_layers');
  const { all, card } = parts;
  const { open, hidden, snoozed, closed } = lists;
  const entries = useMemo(() => {
    const ls = { open, hidden, snoozed, closed };
    return on && all ? layerFlatLists(ls, all) : plainLists(ls);
  }, [on, all, open, hidden, snoozed, closed]);
  const value: ThreadLayers | null = on && all ? { ...parts, all } : null;
  return {
    Provider: ThreadLayersContext.Provider,
    value,
    draw: (name: FlatList): ReactNode[] => drawEntries(entries[name], card),
  };
}
