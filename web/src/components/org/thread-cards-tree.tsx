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
 *          (a name, no card of its own) opens its first sub-thread's card. Under it, "From tasks
 *          below": each task below whose threads came up here, with those threads; then "Moved or
 *          merged": a thread moved or merged away, as the list's Closed draws it
 *          (thread-cards-tree-model.ts: no card of the list is left out of the Tree).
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
import { Counts, RequestTree, type TreeNav } from './request-view-tree';
import { threadLabel } from './request-view-tree-model';
import { REQUEST_VIEW_PAGE } from './request-view-model';
import { NO_ROWS, cardCounts, cardsTreeRows, openBelow, rowCard, type BelowGroup, type CardsTreeRows, type RowCard } from './thread-cards-tree-model';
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

/** How long a row's press waits for its card to be drawn before it gives the focus up. */
const CARD_WAIT_MS = 3000;
const FOCUSABLE = 'button:not([disabled]), a[href], textarea, input, select, [tabindex]:not([tabindex="-1"])';

/**
 * The keyboard focus goes with the jump: the row's button leaves with the Tree, so focus moves into
 * the card it opens (its first control), once that card is drawn in the same list (`root`, the list
 * the row stood in). Nothing when the press left no focus on the row (a pointer press in WebKit).
 */
function focusCardWhenDrawn(root: Element | null, card: RowCard): void {
  if (!root) return;
  const sel = `[data-thread-id="${CSS.escape(card.id)}"]${card.owner ? `[data-owner="${CSS.escape(card.owner)}"]` : ''}:not([data-copy])`;
  const until = Date.now() + CARD_WAIT_MS;
  const look = () => {
    if (!root.isConnected) return;
    const el = root.querySelector<HTMLElement>(sel)?.querySelector<HTMLElement>(FOCUSABLE);
    // Not before the list holds it, and only while nothing else took the focus meanwhile.
    const free = document.activeElement === document.body || document.activeElement === null;
    if (el && free) { el.focus({ preventScroll: true }); return; }
    if (!el && Date.now() < until) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

/** Where a tree row goes: back to List, its card asked into view (built at module level: it keeps no render alive, useLeanCallback.ts). */
function cardsNav(rows: CardsTreeRows, owner: string | undefined, setView: (v: CardsView) => void): TreeNav {
  return {
    open: (id) => {
      const card = rowCard(rows, id);
      // The list the pressed row stands in, read before the Tree goes.
      const root = document.activeElement?.closest('[data-testid="org-threads"]') ?? null;
      setView('list');
      if (!card || !owner) return;
      askThreadFocus(owner, card.id, card.owner ? { owner: card.owner } : {});
      focusCardWhenDrawn(root, card);
    },
    tree: () => setView('tree'),
  };
}

/** The headings of the Tree's parts after the node's own tree. */
export const BELOW_HEADING = 'From tasks below';
export const OTHER_HEADING = 'Moved or merged';

/** One thread's row, drawn as the tree's rows are (request-view-tree.tsx RequestTree): a whole row that opens its card. */
function ThreadRow({ t, nav, depth, counts }: { t: OrgThread; nav: TreeNav; depth: number; counts: string }) {
  return (
    <li className={`org-request-tree-row${depth ? ' is-branch' : ''}`} data-testid="org-request-tree-row" data-thread-id={t.id} data-depth={depth}>
      <button type="button" className="btn btn-block btn-ghost org-request-tree-open" data-testid="org-request-tree-open" onClick={() => nav.open(t.id)}>
        <span className="org-request-tree-title">{threadLabel(t)}</span>
        <Counts text={counts} testId="org-request-tree-counts" />
      </button>
    </li>
  );
}

/** A part of the Tree under its heading: the threads of tasks below, each task's name over its threads, or the rest as plain rows. */
function TreePart({ heading, testId, children }: { heading: string; testId: string; children: ReactNode }) {
  return (
    <div className="org-threads-tree-part" data-testid={testId}>
      <span className="org-request-note">{heading}</span>
      <ul className="org-request-tree">{children}</ul>
    </div>
  );
}

function BelowTasks({ groups, nav }: { groups: readonly BelowGroup[]; nav: TreeNav }) {
  return (
    <TreePart heading={BELOW_HEADING} testId="org-threads-tree-below">
      {groups.map((g) => (
        <li key={g.id} className="org-request-tree-row" data-testid="org-threads-tree-task" data-task-id={g.id}>
          <span className="org-request-tree-name org-threads-tree-task-name">{g.title}</span>
          <ul className="org-request-tree-branches">{g.threads.map((t) => <ThreadRow key={t.id} t={t} nav={nav} depth={1} counts={cardCounts(t)} />)}</ul>
        </li>
      ))}
    </TreePart>
  );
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
  const rows = useMemo<CardsTreeRows>(() => (tree && all ? cardsTreeRows(all, walnutOn) : NO_ROWS), [tree, all, walnutOn]);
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
      {all !== null && all.length > 0 && <p className="org-request-note org-threads-tree-hint" data-testid="org-threads-tree-hint">{TREE_HINT}</p>}
      {/* The node's own tree; with none of its own, its "No threads yet" only when nothing else is drawn either. */}
      {all === null ? !failed && <LoadingState size="section" title="Loading threads…" /> : (rows.tree.length > 0 || all.length === 0) && <RequestTree tree={rows.tree} nav={nav} node={node} noOpenLine={!openBelow(rows)} countsOf={cardCounts} />}
      {all !== null && rows.below.length > 0 && <BelowTasks groups={rows.below} nav={nav} />}
      {all !== null && rows.other.length > 0 && <TreePart heading={OTHER_HEADING} testId="org-threads-tree-other">{rows.other.map((t) => <ThreadRow key={t.id} t={t} nav={nav} depth={0} counts={t.closed ? 'Closed' : cardCounts(t)} />)}</TreePart>}
    </div>
  ) : null), [tree, all, failed, rows, nav, node]);
  return { key, tree, body, toList };
}
