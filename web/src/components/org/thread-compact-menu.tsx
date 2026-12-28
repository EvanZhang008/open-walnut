/**
 * The Compact rows of a thread card's own menu (ThreadCardMenu.tsx; experiment threads_compact):
 * "Compact replies" where the thread has two or more replies he has not read, "Undo compact" while
 * its combined box is drawn (thread-compact-model.ts compactMenuOf). A press calls the server
 * (useThreadCompact.ts); while the call is out both rows are off and say so, and nothing on the card
 * is drawn as done until the node's threads are read again.
 */
import type { ContextMenuItem } from '@/components/common/ContextMenu';
import { COMPACT_WORDS, UNDO_COMPACT_WORDS } from './thread-compact-model';
import type { CompactMenuState } from './useThreadCompact';

/** Three lines drawn into one: several replies as one. */
const ICON_COMPACT = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 3.5h10M3 12.5h10M5.5 8h5" /><polyline points="6.5 5.5 8 7 9.5 5.5" /><polyline points="6.5 10.5 8 9 9.5 10.5" /></svg>;
/** The same lines apart again. */
const ICON_UNDO_COMPACT = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 2.5h10M3 13.5h10M5.5 8h5" /><polyline points="6.5 4.5 8 6 9.5 4.5" transform="rotate(180 8 5.25)" /><polyline points="6.5 11.5 8 10 9.5 11.5" transform="rotate(180 8 10.75)" /></svg>;

/** The menu's Compact rows. Pure. */
export function compactMenuItems(c: Pick<CompactMenuState, 'menu' | 'busy' | 'run' | 'undo'>): ContextMenuItem[] {
  const busy = c.busy ? { disabled: true, value: 'Working…' } : {};
  return [
    ...(c.menu.compact ? [{ key: 'compact-replies', label: COMPACT_WORDS, icon: ICON_COMPACT, title: 'Ask the agent that keeps this thread to write one reply in place of those you have not read. Nothing is marked read.', onSelect: c.run, ...busy }] : []),
    ...(c.menu.undo ? [{ key: 'undo-compact', label: UNDO_COMPACT_WORDS, icon: ICON_UNDO_COMPACT, title: 'Draw each reply as its own box again', onSelect: c.undo, ...busy }] : []),
  ];
}
