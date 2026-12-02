/**
 * Draw a list's entries (core/org/thread-layers-view.ts): a parent card, or a thread's own card with
 * the mark of the parent it hangs under. Every list of thread cards draws through this one function
 * (tests/web/thread-layers-lists-guard.test.ts), so a list never skips the layers; with
 * threads_layers off its entries are the plain cards (plainLists) and nothing else changes.
 */
import type { ReactNode } from 'react';
import type { LayerEntry } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { ThreadParentCard } from './ThreadParentCard';
import type { ThreadLayers } from './thread-layers-context';

export type LayerCard = ThreadLayers['card'];

export function drawEntries(entries: readonly LayerEntry<OrgThread>[], card: LayerCard): ReactNode[] {
  return entries.map((e) => (e.kind === 'parent' ? <ThreadParentCard key={e.key} entry={e} /> : card(e.thread, e.under ? { under: e.under } : undefined)));
}

/** A group whose threads all sit in a parent card drawn above it: its count stays its threads (rule 4), and it says where they are. */
export function LayerNote({ n }: { n: number }) {
  return (
    <li className="org-thread-layer-note" data-testid="org-thread-layer-note">
      {n === 1 ? 'It is a row of a card above' : `All ${n} are rows of cards above`}
    </li>
  );
}
