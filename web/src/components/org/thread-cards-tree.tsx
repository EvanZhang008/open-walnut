/**
 * List or Tree on the Threads list (OrgThreads.tsx, the cards; experiment threads_cards_tree, with
 * threads_layers on). The new Threads screen has had List / Tree on its bar since its sub-threads
 * came (OrgRequestView.tsx); the cards had only the "Parent: <title>" line, so the same node showed
 * the switch on one screen and not on the other.
 *
 *   List   the cards in their groups, as before.
 *   Tree   the one tree the new screen draws (request-view-tree.tsx RequestTree, its model
 *          request-view-tree-model.ts threadTree): every thread of the node once, each sub-thread
 *          under its parent with its counts, closed ones with no sub-thread folded under "Closed".
 *          A row opens its card: back to List, and the card brought into view and marked through
 *          the one jump every thread link takes (thread-focus.ts askThreadFocus). A named parent
 *          (a name, no card of its own) opens its first sub-thread's card.
 *
 * The choice is kept per node under the new screen's own key (view-memory.ts), so a node is on the
 * Tree on both screens or on neither. Any jump to a card (a chat's thread line, a Parent link, the
 * sweep) shows the list first (`toList`), so the card it asks for is there to show. A list with no
 * task of its own has no card a row could bring into view: no switch there.
 */
import { useMemo, type ReactNode } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { usePageViewOf } from '@/utils/view-memory';
import { SegmentedControl } from '@/components/controls';
import { LoadingState } from '@/components/common/EmptyState';
import { RequestTree, type TreeNav } from './request-view-tree';
import { threadTree, type TreeNode } from './request-view-tree-model';
import { REQUEST_VIEW_PAGE } from './request-view-model';
import { askThreadFocus } from './thread-focus';
// The tree's rows and counts, as the new screen draws them.
import '@/styles/org-requests.css';

export type CardsView = 'list' | 'tree';
const isView = (v: unknown): v is CardsView => v === 'list' || v === 'tree';
const OPTIONS = [
  { value: 'list', label: 'List', testId: 'org-threads-view-list' },
  { value: 'tree', label: 'Tree', testId: 'org-threads-view-tree' },
] as const;

/** Said above the tree's rows: a row goes back to the list, at that thread's card. */
export const TREE_HINT = 'Pick a thread to go to its card in the list.';

/** The card a tree row opens: the thread's own; a named parent's (no card of its own) its first sub-thread's; none for an id not in the tree. Pure. */
export function rowCard(tree: readonly TreeNode[], id: string): string | null {
  for (const n of tree) {
    if (n.id === id) return n.t ? n.id : n.branches[0]?.id ?? null;
    if (n.branches.some((b) => b.id === id)) return id;
  }
  return null;
}

/** Where a tree row goes: back to List, its card asked into view (built at module level: it keeps no render alive, useLeanCallback.ts). */
function cardsNav(rows: readonly TreeNode[], owner: string | undefined, setView: (v: CardsView) => void): TreeNav {
  return {
    open: (id) => {
      const card = rowCard(rows, id);
      setView('list');
      if (card && owner) askThreadFocus(owner, card);
    },
    tree: () => setView('tree'),
  };
}

export interface CardsTree {
  /** The List / Tree switch for the bar's keys; null with the switch off. */
  key: ReactNode;
  /** Tree is picked (and the switch on): the list draws `body` in place of its cards. */
  tree: boolean;
  body: ReactNode;
  /** Back to the cards: a jump to a card shows the list first. */
  toList: () => void;
}

/**
 * `node`: what the choice is kept by (the list's fold node, as the new screen's); `owner`: the task
 * whose cards a row brings into view (none: no switch); `all`: the node's threads (null: not read
 * yet); `failed`: the read failed (the list says so above: no loading line here).
 */
export function useCardsTree(node: string, owner: string | undefined, all: readonly OrgThread[] | null, failed: boolean): CardsTree {
  const switchOn = useExperimental('threads_cards_tree');
  const layersOn = useExperimental('threads_layers');
  const walnutOn = useExperimental('threads_layers_auto');
  const on = switchOn && layersOn && !!owner;
  const [view, setView] = usePageViewOf<CardsView>(REQUEST_VIEW_PAGE, 'view', node, 'list', isView);
  const tree = on && view === 'tree';
  const rows = useMemo(() => (tree && all ? threadTree(all, walnutOn) : []), [tree, all, walnutOn]);
  // An updater that keeps 'list' as it is writes nothing (view-memory.ts): a jump on the list costs no write.
  const toList = useLeanCallback(() => setView((v) => (v === 'list' ? v : 'list')), [setView]);
  const nav = useMemo(() => cardsNav(rows, owner, setView), [rows, owner, setView]);
  // Drawn again only when what they show changed, never with every draw of the list around them.
  const key = useMemo(() => (on ? (
    <SegmentedControl<CardsView> key="cards-view" size="sm" aria-label="Show threads as" value={view} onChange={setView} options={OPTIONS} />
  ) : null), [on, view, setView]);
  const body = useMemo(() => (tree ? (
    <div className="org-threads-tree" data-testid="org-threads-tree">
      {/* What a row does, said once above the rows: it leaves the Tree for the thread's card. */}
      {all !== null && rows.length > 0 && <p className="org-request-note org-threads-tree-hint" data-testid="org-threads-tree-hint">{TREE_HINT}</p>}
      {all !== null ? <RequestTree tree={rows} nav={nav} node={node} /> : !failed && <LoadingState size="section" title="Loading threads…" />}
    </div>
  ) : null), [tree, all, failed, rows, nav, node]);
  return { key, tree, body, toList };
}
