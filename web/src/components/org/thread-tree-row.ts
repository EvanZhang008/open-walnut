/**
 * A Threads list drawn as its Tree (thread-cards-tree.tsx): every card of the list is its one folded
 * line (thread-fold.tsx ThreadFoldedItem), the same row the List draws for a folded card, and the row
 * opens the card in the List. The list's own components read this, so the Tree needs no row, group
 * or order of its own. None: the list is the List.
 */
import { createContext, useContext } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { threadOrigin } from './thread-origin';

export interface TreeRow {
  /** The node's name, for the hover of a row's task label. */
  name: string;
  /** Back to the List, at this thread's card; `row`: the row pressed (its place in the Tree is kept by it). */
  open: (t: OrgThread, row: Element | null) => void;
  /** Drawn one indent in: a sub-thread under its parent. */
  isChild: (t: OrgThread) => boolean;
  /** The named parent said on a line above this row (the first of its sub-threads). */
  nameAbove: (t: OrgThread) => string | undefined;
  /** The row he went to a card from last: marked as the list's selected row. */
  current: (t: OrgThread) => boolean;
}

export const TreeRowContext = createContext<TreeRow | null>(null);
export const useTreeRow = (): TreeRow | null => useContext(TreeRowContext);

/** Said to a screen reader and on hover for a row's Show in the Tree. */
export const TREE_ROW_TITLE = "Go to this thread's card in the list";

/**
 * The task a row names, in the words its card says it in the List (thread-origin.ts): the task below
 * the thread came from, or the task it was moved here from. A thread he or this task opened here
 * names no other task: no label.
 */
export function taskLabelOf(t: OrgThread, name: string): { words: string; hover: string; from: 'own' | 'below' } | null {
  if (!t.owner && !t.movedFrom?.title.trim()) return null;
  const o = threadOrigin(t, name);
  return { words: o.words, hover: o.hover, from: o.from };
}
