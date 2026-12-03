/**
 * What the card menu's Move under... reads (experiment threads_layers): the node's threads and its
 * list's state, provided once by OrgThreads. Nothing is nested any more (2026-12-03): the menu is
 * the one way to set a thread's parent by hand, and the line a card carries
 * (ThreadParentLine.tsx) shows it. Absent (the top of a chat, a held ask's card, a Watching copy),
 * no menu is drawn.
 */
import { createContext, useContext, useMemo } from 'react';
import { branchesDrawn } from '@open-walnut/thread-groups';
import { useExperimental } from '@/hooks/useExperimental';
import type { OrgThread } from '@/api/org-threads';
import type { OrgThreadsState } from './useOrgThreads';

export interface ThreadLayers {
  /** The node's threads, every one, as drawn: a placement of Walnut's only while threads_layers_auto is on (a parent's name is read from them, never from a filtered list). */
  all: readonly OrgThread[];
  state: OrgThreadsState;
}

export const ThreadLayersContext = createContext<ThreadLayers | null>(null);

/** The node's layers, or null where none are drawn. */
export function useThreadLayers(): ThreadLayers | null {
  return useContext(ThreadLayersContext);
}

/** The value OrgThreads provides: null with the experiment off or before the threads are read. */
export function useThreadLayersValue(all: readonly OrgThread[] | null, state: OrgThreadsState): ThreadLayers | null {
  const on = useExperimental('threads_layers');
  const walnutOn = useExperimental('threads_layers_auto');
  const drawn = useMemo(() => (all ? branchesDrawn(all, walnutOn) : null), [all, walnutOn]);
  return useMemo(() => (on && drawn ? { all: drawn, state } : null), [on, drawn, state]);
}
