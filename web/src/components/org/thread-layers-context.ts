/**
 * Threads under a parent in a node's lists (experiment threads_layers; the rule is
 * core/org/thread-layers-view.ts, read through @open-walnut/thread-groups). OrgThreads provides
 * this once per list, so its parts (the parent card, a card's "Under" mark, the card menu's Move
 * under...) read the same node, the same threads and the same card without being threaded through
 * every list. Absent (the top of a chat, a held ask's card), nothing of the layers is drawn.
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { UnderMark } from '@open-walnut/thread-groups';
import type { OrgThreadsState } from './useOrgThreads';
import { FOCUS_MARK_MS, scrollToTop } from './thread-focus';

export interface ThreadLayers {
  /** The node's threads, every one (a parent's name is read from them, never from a filtered list). */
  all: readonly OrgThread[];
  state: OrgThreadsState;
  /** The node's task id. */
  node: string | undefined;
  /**
   * A thread's card as the list draws it: `under`, the mark of the parent it hangs under; `onClose`,
   * opened from its row inside the parent card (no fold of its own: its × folds it back to the row).
   */
  card: (t: OrgThread, opts?: { under?: UnderMark; onClose?: () => void }) => ReactNode;
  /** The clock the cards read. */
  now: number;
  /** Open the folded group a parent card sits in (OrgThreadsByState), so a jump can reach it. */
  reveal?: (parentKey: string) => void;
}

export const ThreadLayersContext = createContext<ThreadLayers | null>(null);

/** The list's layers, or null where none are drawn. */
export function useThreadLayers(): ThreadLayers | null {
  return useContext(ThreadLayersContext);
}

/** The element a parent card draws, for a jump. */
export const parentSelector = (key: string) => `[data-testid="org-thread-parent"][data-parent-key="${CSS.escape(key)}"]`;

/**
 * Bring a parent card into view and mark it a moment (a card's "Under" mark, rule 5): its folded
 * group opens first. Returns the stop of its scroll.
 */
export function jumpToParent(root: HTMLElement | null, key: string, reveal?: (key: string) => void): void {
  if (!root) return;
  reveal?.(key);
  requestAnimationFrame(() => {
    const el = root.querySelector<HTMLElement>(parentSelector(key));
    if (!el) return;
    scrollToTop(root, parentSelector(key));
    el.dataset.focused = 'true';
    el.classList.add('is-focused');
    window.setTimeout(() => { delete el.dataset.focused; el.classList.remove('is-focused'); }, FOCUS_MARK_MS);
  });
}
