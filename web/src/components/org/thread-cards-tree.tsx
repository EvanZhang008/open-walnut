/**
 * List or Tree on the Threads list (OrgThreads.tsx, the cards; experiment threads_cards_tree, with
 * threads_layers on).
 *
 *   List   the cards in their groups, as before.
 *   Tree   the node's tree (request-view-tree.tsx RequestTree, its model
 *          request-view-tree-model.ts threadTree): every thread of the node once, each sub-thread
 *          under its parent with its counts, closed ones with no sub-thread folded under "Closed".
 *          A row opens its card: back to List, and the card brought into view and marked through
 *          the one jump every thread link takes (thread-focus.ts askThreadFocus), the focus moved
 *          into it (focusCardWhenDrawn). A named parent (a name, no card of its own) opens its
 *          first sub-thread's card. Under it, "From tasks below": each task below whose threads
 *          came up here, with those threads, the ones that are over (closed, or their task
 *          completed) folded under one line; then "Moved or
 *          merged": a thread moved or merged away, as the list's Closed draws it
 *          (thread-cards-tree-model.ts: no card of the list is left out of the Tree).
 *
 * Back in the Tree after a row took him to its card, the Tree stands where he left it (the same scroll
 * position) and the row he picked is marked as the list's selected row (`aria-current`), kept for this
 * list while it is drawn; any other opening of the Tree starts at its top, clear of the bar row.
 *
 * The choice is kept per node (view-memory.ts, REQUEST_VIEW_PAGE). Any jump to a card (a chat's thread line, a Parent link, the
 * sweep) shows the list first (`toList`), so the card it asks for is there to show. A list with no
 * task of its own has no card a row could bring into view: no switch there.
 */
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { tellKeepers } from '@/hooks/scroll-jump';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { usePageViewOf } from '@/utils/view-memory';
import { DisclosureButton, SegmentedControl } from '@/components/controls';
import { LoadingState } from '@/components/common/EmptyState';
import { Counts, RequestTree, RowLine, type TreeNav } from './request-view-tree';
import { threadLabel } from './request-view-tree-model';
import { REQUEST_VIEW_PAGE } from './request-view-model';
import { NO_ROWS, cameFrom, cardCounts, cardsTreeRows, openBelow, placeOf, rowCard, treeTop, type BelowGroup, type CardsTreeRows, type RowCard, type TreePlace } from './thread-cards-tree-model';
import { CARD_HEAD, askThreadFocus } from './thread-focus';
// The tree's rows and counts (org-requests.css).
import '@/styles/org-requests.css';

export type CardsView = 'list' | 'tree';
const isView = (v: unknown): v is CardsView => v === 'list' || v === 'tree';
const OPTIONS = [
  { value: 'list', label: 'List', testId: 'org-threads-view-list' },
  { value: 'tree', label: 'Tree', testId: 'org-threads-view-tree' },
] as const;

/** Said above the tree's rows: a row goes back to the list, at that thread's card. */
export const TREE_HINT = 'Pick a thread to go to its card in the list.';

/** How long a row's press keeps the focus in the card it opens: while it waits for the card, and while the card still redraws. */
const CARD_WAIT_MS = 3000;
const FOCUSABLE = 'button:not([disabled]), a[href], textarea, input, select, [tabindex]:not([tabindex="-1"])';
/** A card's own × (thread-fold.tsx): never what takes the focus, a second Enter there would fold the card he just opened. */
const CLOSE_KEY = '[data-testid="org-thread-close"]';

/** The card of a row in the list `root`: its own group's, of the task below it names, never a Watching copy (thread-focus.ts cardOfThread). */
const cardIn = (root: Element, card: RowCard): HTMLElement | null =>
  root.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(card.id)}"]${card.owner ? `[data-owner="${CSS.escape(card.owner)}"]` : ''}:not([data-copy])`);

/** What of a drawn card takes the focus: its head, else its first control that is not its ×; none while it is a title only (cards-soon.tsx). */
export function focusTargetIn(card: HTMLElement): HTMLElement | null {
  return card.querySelector<HTMLElement>(CARD_HEAD) ?? Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE)).find((el) => !el.matches(CLOSE_KEY)) ?? null;
}

/**
 * The focus goes with the jump, however the row was picked (Enter, a mouse press, a tap: WebKit leaves
 * no focus on a pressed button, so the press itself names the list, never `document.activeElement`):
 * the row leaves with the Tree, so the focus moves into the card it opens, once that card is drawn in
 * the same list (`root`). Kept for CARD_WAIT_MS: a card that starts folded to its line and opens for
 * the jump (a closed one, thread-fold.tsx), or a title that becomes its card, takes what had the focus
 * off the page, and the focus is placed again in what the card draws then. A card with nothing to
 * focus (a merged record's line) takes it itself at the end of the wait. A focus he moved himself,
 * and his next press or key, end it: nothing is pulled back.
 */
export function focusCardWhenDrawn(root: Element | null, card: RowCard): void {
  if (!root || typeof requestAnimationFrame === 'undefined') return;
  const until = Date.now() + CARD_WAIT_MS;
  let placed: HTMLElement | null = null;
  // His next press or key ends it: a press on the pane's ground (or, in WebKit, on any key) leaves the
  // focus on the page, and placing it again then would take it from where he pressed.
  let his = false;
  const HIS = ['pointerdown', 'keydown'] as const;
  const stop = () => { for (const t of HIS) window.removeEventListener(t, onHis, true); };
  const onHis = () => { his = true; stop(); };
  for (const t of HIS) window.addEventListener(t, onHis, { capture: true, passive: true });
  const look = () => {
    if (his) return;
    if (!root.isConnected) { stop(); return; }
    const active = document.activeElement;
    const free = !active || active === document.body;
    // His own focus (anything but the page and what this placed): his.
    if (!free && active !== placed) { stop(); return; }
    const late = Date.now() >= until;
    if (free) {
      const el = cardIn(root, card);
      let to = el ? focusTargetIn(el) : null;
      // Nothing of it to focus when the wait ends: the card itself, out of the Tab order.
      if (!to && el && late) { if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1'); to = el; }
      to?.focus({ preventScroll: true });
      placed = to && document.activeElement === to ? to : null;
    }
    if (late) stop(); else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

/**
 * Where a tree row goes: back to List, its card asked into view (built at module level: it keeps no render alive, useLeanCallback.ts).
 * `leave` is told where the Tree stood and which row he picked, before the Tree goes; `from`: the row he came from.
 */
function cardsNav(rows: CardsTreeRows, owner: string | undefined, setView: (v: CardsView) => void, leave: (top: number, id: string) => void, from: string | null): TreeNav {
  return {
    cameFrom: from,
    open: (id, key) => {
      const card = rowCard(rows, id);
      // The list the pressed row stands in, read before the Tree goes: from the row itself (a press in WebKit leaves the focus on the page).
      const at = key ?? document.activeElement;
      const root = at?.closest('[data-testid="org-threads"]') ?? null;
      leave((at instanceof HTMLElement ? scrollBoxOf(at) : null)?.scrollTop ?? 0, id);
      setView('list');
      if (!card || !owner) return;
      askThreadFocus(owner, card.id, card.owner ? { owner: card.owner } : {});
      focusCardWhenDrawn(root, card);
    },
  };
}

/** The headings of the Tree's parts after the node's own tree. */
export const BELOW_HEADING = 'From tasks below';
export const OTHER_HEADING = 'Moved or merged';
/** The fold of the threads of tasks below that are over: closed, or their task completed. */
export const BELOW_CLOSED_HEADING = 'Closed, or its task is done';

/** One thread's row, drawn as the tree's rows are (request-view-tree.tsx RequestTree): a whole row that opens its card. */
function ThreadRow({ t, nav, depth, counts }: { t: OrgThread; nav: TreeNav; depth: number; counts: string }) {
  return (
    <li className={`org-request-tree-row${depth ? ' is-branch' : ''}`} data-testid="org-request-tree-row" data-thread-id={t.id} data-depth={depth}>
      <RowLine cameFrom={nav.cameFrom === t.id}>
        <button type="button" className="btn btn-block btn-ghost org-request-tree-open" data-testid="org-request-tree-open" aria-current={nav.cameFrom === t.id ? 'true' : undefined} onClick={(e) => nav.open(t.id, e.currentTarget)}>
          <span className="org-request-tree-title">{threadLabel(t)}</span>
          <Counts text={counts} testId="org-request-tree-counts" />
        </button>
      </RowLine>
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

const isFlag = (v: unknown): v is boolean => typeof v === 'boolean';

/** The tasks below, each task's name over its threads. */
function TaskGroups({ groups, nav }: { groups: readonly BelowGroup[]; nav: TreeNav }) {
  return groups.map((g) => (
    <li key={g.id} className="org-request-tree-row" data-testid="org-threads-tree-task" data-task-id={g.id}>
      {/* The task's name is a heading over its threads, not a key: drawn as the Tree's headings are (org-requests.css). */}
      <span className="org-threads-tree-task-name" data-testid="org-threads-tree-task-name">{g.title}</span>
      <ul className="org-request-tree-branches">{g.threads.map((t) => <ThreadRow key={t.id} t={t} nav={nav} depth={1} counts={cardCounts(t)} />)}</ul>
    </li>
  ));
}

/**
 * "From tasks below": the live threads by task, then the ones that are over (closed, or their task
 * completed: thread-cards-tree-model.ts overBelow) folded under one line he can open, as the node's own
 * closed threads are (request-view-tree.tsx RequestTree), kept per node as that fold is.
 */
function BelowTasks({ groups, closed, nav, node }: { groups: readonly BelowGroup[]; closed: readonly BelowGroup[]; nav: TreeNav; node: string }) {
  const [closedOpen, setClosedOpen] = usePageViewOf(REQUEST_VIEW_PAGE, 'tree-below-closed', node, false, isFlag);
  const n = closed.reduce((sum, g) => sum + g.threads.length, 0);
  return (
    <div className="org-threads-tree-part" data-testid="org-threads-tree-below">
      <span className="org-request-note">{BELOW_HEADING}</span>
      {groups.length > 0 && <ul className="org-request-tree"><TaskGroups groups={groups} nav={nav} /></ul>}
      {n > 0 && (
        <div className="org-request-tree-closed" data-testid="org-threads-tree-below-closed">
          <DisclosureButton expanded={closedOpen} data-testid="org-threads-tree-below-closed-toggle" trailing={<span className="org-request-count">{n} {n === 1 ? 'thread' : 'threads'}</span>} onClick={() => setClosedOpen((v) => !v)}>{BELOW_CLOSED_HEADING}</DisclosureButton>
          {closedOpen && <ul className="org-request-tree"><TaskGroups groups={closed} nav={nav} /></ul>}
        </div>
      )}
    </div>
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
 * `node`: what the choice is kept by (the list's fold node); `owner`: the task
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
  // Where he left this node's Tree, kept for this list while it is drawn: a reload starts fresh.
  const [left, setLeft] = useState<TreePlace | null>(null);
  const place = placeOf(left, node);
  const leave = useLeanCallback((top: number, id: string) => setLeft({ node, top, id }), [node]);
  const from = tree ? cameFrom(rows, place) : null;
  const nav = useMemo(() => cardsNav(rows, owner, setView, leave, from), [rows, owner, setView, leave, from]);
  // The Tree opens where he left it, else at its top: the list's own scroll position is the cards',
  // and would leave the Tree's first rows under the bar row. Once per opening, when its rows are drawn.
  const treeRef = useRef<HTMLDivElement>(null);
  const drawn = tree && all !== null;
  useLayoutEffect(() => {
    const box = drawn ? scrollBoxOf(treeRef.current) : null;
    if (!box) return;
    const to = treeTop(place);
    if (box.scrollTop === to) return;
    tellKeepers(box);
    markProgrammaticScroll(box);
    box.scrollTop = to;
    // Only the opening places the view: where he left it is read then, and a later scroll of his stays his.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn, node]);
  // Drawn again only when what they show changed, never with every draw of the list around them.
  const key = useMemo(() => (on ? (
    <SegmentedControl<CardsView> key="cards-view" size="sm" aria-label="Show threads as" value={view} onChange={setView} options={OPTIONS} />
  ) : null), [on, view, setView]);
  const body = useMemo(() => (tree ? (
    <div ref={treeRef} className="org-threads-tree" data-testid="org-threads-tree">
      {/* What a row does, said once above the rows: it leaves the Tree for the thread's card. */}
      {all !== null && all.length > 0 && <p className="org-request-note org-threads-tree-hint" data-testid="org-threads-tree-hint">{TREE_HINT}</p>}
      {/* The node's own tree; with none of its own, its "No threads yet" only when nothing else is drawn either. */}
      {all === null ? !failed && <LoadingState size="section" title="Loading threads…" /> : (rows.tree.length > 0 || all.length === 0) && <RequestTree tree={rows.tree} nav={nav} node={node} noOpenLine={!openBelow(rows)} countsOf={cardCounts} />}
      {all !== null && (rows.below.length > 0 || rows.belowClosed.length > 0) && <BelowTasks groups={rows.below} closed={rows.belowClosed} nav={nav} node={node} />}
      {all !== null && rows.other.length > 0 && <TreePart heading={OTHER_HEADING} testId="org-threads-tree-other">{rows.other.map((t) => <ThreadRow key={t.id} t={t} nav={nav} depth={0} counts={t.closed ? 'Closed' : cardCounts(t)} />)}</TreePart>}
    </div>
  ) : null), [tree, all, failed, rows, nav, node]);
  return { key, tree, body, toList };
}
