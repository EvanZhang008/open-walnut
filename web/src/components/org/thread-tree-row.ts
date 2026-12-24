/**
 * A Threads list drawn as its Tree (thread-cards-tree.tsx): every card of the list is its one folded
 * line (thread-fold.tsx ThreadFoldedItem), the same row the List draws for a folded card, and the row
 * opens the card in the List. The list's own components read this, so the Tree needs no row, group
 * or order of its own. None: the list is the List.
 */
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { threadOrigin } from './thread-origin';

/** What the Tree says of one row: how many levels in (0: a top row), the named parent said above it, the row he came from. */
export interface TreeRowLook { level: number; nameAbove?: string; current: boolean }

/** What the rows of one Tree read, as it stands now (TreeFrame writes it on each draw of the list). */
export interface TreeRowsNow {
  /** The node's name, for the hover of a row's task label. */
  name: string;
  /** Back to the List, at this thread's card; `row`: the row pressed (its place in the Tree is kept by it). */
  open: (t: OrgThread, row: Element | null) => void;
  look: (t: OrgThread) => TreeRowLook;
}

/**
 * The one value every row of a Tree reads, the same object for as long as the Tree shows: a row is
 * drawn again only when what the Tree says of IT changes (`useTreeRowLook`), never because another
 * thread changed (a context value made new on every read of the node drew every row again).
 */
export interface TreeRow {
  now: () => TreeRowsNow;
  subscribe: (heard: () => void) => () => void;
}

/** The store behind a Tree's rows: `set` takes what the rows read now and tells them. */
export function treeRowStore(first: TreeRowsNow): TreeRow & { set: (next: TreeRowsNow) => void } {
  let at = first;
  const heard = new Set<() => void>();
  return {
    now: () => at,
    subscribe: (h) => { heard.add(h); return () => { heard.delete(h); }; },
    set: (next) => { at = next; for (const h of [...heard]) h(); },
  };
}

export const TreeRowContext = createContext<TreeRow | null>(null);
/** The Tree this card is drawn in (none: the List). The same object while the Tree shows. */
export const useTreeRow = (): TreeRow | null => useContext(TreeRowContext);

const NOT_IN_TREE = 'x';
const noTree = (): (() => void) => () => {};
/** One row's look as one string: the same string, no new draw. */
const lookKey = (l: TreeRowLook): string => `${l.level}${l.current ? '*' : ''}${l.nameAbove === undefined ? '' : `:${l.nameAbove}`}`;

/** What the Tree says of thread `t`'s row, read so that only a change of it draws the row again; null in the List. */
export function useTreeRowLook(t: OrgThread): (TreeRowLook & { tree: TreeRow }) | null {
  const tree = useTreeRow();
  const read = (): string => (tree ? lookKey(tree.now().look(t)) : NOT_IN_TREE);
  const key = useSyncExternalStore(tree?.subscribe ?? noTree, read, read); // the third: a render with no browser (a test's static markup) reads the same look
  if (!tree || key === NOT_IN_TREE) return null;
  return { ...tree.now().look(t), tree };
}

/** The class of the frame the Tree draws the list's rows in (thread-cards-tree.tsx TreeFrame). */
export const TREE_FRAME_CLASS = 'org-threads-tree';
/**
 * `el` is drawn in a Tree: a row there stands for a card of the List and is none itself. What acts on
 * the List's cards (the sweep's jump, which presses a folded card's Show to draw it whole) asks this,
 * so it waits for the List and never presses a row, whose Show goes somewhere (2026-12-23 review: the
 * sweep's key, pressed in the Tree, pressed the row's Show and marked a row he never picked).
 */
export const inTreeFrame = (el: Element): boolean => !!el.closest(`.${TREE_FRAME_CLASS}`);

/** Said on hover for a row's Show in the Tree. */
export const TREE_ROW_TITLE = "Go to this thread's card in the list";
/**
 * What a row's Show is named to a screen reader in the Tree: the word the key shows first (a voice
 * command says what he sees: "Show"), then where it goes and for which thread. `title`: the title as
 * the row draws it, its ids out (card-ids.ts).
 */
export const treeRowLabel = (title: string): string => `Show the card of ${title} in the list`;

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
