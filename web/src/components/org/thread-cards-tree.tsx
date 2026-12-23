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
 * The two views are drawn in one scroll box, and each keeps its own place there: the place is saved
 * when he leaves a view, however he leaves it (a row, the switch, a jump to a card), and taken again
 * when he comes back to it by the switch (none saved: the top). A view he comes to for a card (a
 * row's press, a jump from outside) is placed by that card's own jump. The List always comes back AT
 * a card (cards-soon.tsx reopen): the one asked for, or by the switch the card he read when he left
 * (the first that showed below the bar), put back where it stood; that card and the ones after it
 * are drawn at once and the rest after, never every card of the list in the commit of his press. The last row he went to a card
 * from is marked as the list's selected row (`aria-current`) until he goes from another.
 *
 * The places are kept by node for as long as the page lives (thread-cards-tree-model.ts placesOf), not
 * by the list: the list leaves the page whenever he looks at another tab of the rail or at another
 * node, its place is saved as it goes, and it comes back in the view he left, at that place, by the
 * same way back as the switch's. A reload starts fresh.
 *
 * The choice is kept per node (view-memory.ts, REQUEST_VIEW_PAGE). Any jump to a card (a chat's thread line, a Parent link, the
 * sweep) shows the list first (`toList`), so the card it asks for is there to show. A list with no
 * task of its own has no card a row could bring into view: no switch there.
 */
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { tellKeeperOf } from '@/hooks/scroll-jump';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { usePageViewOf } from '@/utils/view-memory';
import { DisclosureButton, SegmentedControl } from '@/components/controls';
import { LoadingState } from '@/components/common/EmptyState';
import { Counts, RequestTree, RowLine, Signal, type TreeNav } from './request-view-tree';
import { threadLabel } from './request-view-tree-model';
import { REQUEST_VIEW_PAGE } from './request-view-model';
import { PLACED_ATTR } from './leave-scroll';
import { NO_ROWS, cameFrom, cardCounts, cardsTreeRows, firstShown, offersDecision, keepPlace, openBelow, placesOf, restoredTop, rowCard, type BelowGroup, type CardsTreeRows, type RowCard, type ViewPlace } from './thread-cards-tree-model';
import { CARD_HEAD, askThreadFocus, listBarOf, threadFocusAsk, whileSettling } from './thread-focus';
import { STAND_IN, cardKey, useSoon } from './cards-soon';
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

/** How far the list's own top stands from the top of the box it scrolls in, in px (negative once it is scrolled): a view's place, as he sees it. */
const listTopIn = (box: Element, list: Element | null): number => (list ? list.getBoundingClientRect().top - box.getBoundingClientRect().top : 0);

/**
 * Every row of the list `root` that is a thread's card, title or folded line, in the order drawn:
 * never a Watching copy, a list drawn inside a card, or a merged record's line (it takes no place in
 * the staged drawing, cards-soon.tsx, so the list cannot come back at it).
 */
const CARD_ROWS = 'li.org-thread[data-thread-id]:not([data-copy]):not(.is-merged), li.org-thread-folded[data-thread-id]:not([data-copy])';
/** The task below a row's record is from (a thread moved down keeps a pointer here under the same id). */
const ownerOfRow = (el: Element): string | undefined => el.getAttribute('data-owner') ?? undefined;
const cardRowsOf = (root: Element): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(CARD_ROWS)).filter((el) => el.closest('[data-testid="org-threads"]') === root);

/** The card he reads in the list `root`: the first that shows below its bar row, with how far its top stands from `edge` (the box's top). */
function cardRead(root: Element, edge: number): { id: string; offset: number; owner?: string } | null {
  const below = listBarOf(root)?.getBoundingClientRect().bottom ?? edge;
  const row = firstShown(cardRowsOf(root).map((el) => { const r = el.getBoundingClientRect(); return { id: el.getAttribute('data-thread-id')!, owner: ownerOfRow(el), top: r.top, bottom: r.bottom }; }), below);
  return row ? { id: row.id, offset: row.top - edge, ...(row.owner ? { owner: row.owner } : {}) } : null;
}

/** How he goes to a view: by the switch, or for a card (a row of the Tree with its key, or a jump from outside). */
type Go = (to: CardsView, row?: { id: string; key: Element | null }, forCard?: boolean) => void;

/**
 * Where a tree row goes: back to List, its card asked into view (built at module level: it keeps no render alive, useLeanCallback.ts).
 * `go` leaves the Tree for the list, told which row was pressed; `from`: the row he came from.
 */
function cardsNav(rows: CardsTreeRows, owner: string | undefined, go: Go, from: string | null): TreeNav {
  return {
    cameFrom: from,
    open: (id, key) => {
      const card = rowCard(rows, id);
      // The list the pressed row stands in, read before the Tree goes: from the row itself (a press in WebKit leaves the focus on the page).
      const at = key ?? document.activeElement;
      const root = at?.closest('[data-testid="org-threads"]') ?? null;
      go('list', { id, key: at }, true);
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
      <RowLine>
        <button type="button" className="btn btn-block btn-ghost org-request-tree-open" data-testid="org-request-tree-open" aria-current={nav.cameFrom === t.id ? 'true' : undefined} onClick={(e) => nav.open(t.id, e.currentTarget)}>
          <span className="org-request-tree-title">{offersDecision(t) && <Signal />}{threadLabel(t)}</span>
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

/** The Tree's body: the hint, the node's own tree, the threads of tasks below, then the moved and merged ones. */
export function TreeBody({ treeRef, all, failed, rows, nav, node }: { treeRef?: RefObject<HTMLDivElement | null>; all: readonly OrgThread[] | null; failed: boolean; rows: CardsTreeRows; nav: TreeNav; node: string }) {
  return (
    <div ref={treeRef} className="org-threads-tree" data-testid="org-threads-tree">
      {/* What a row does, said once above the rows: it leaves the Tree for the thread's card. */}
      {all !== null && all.length > 0 && <p className="org-request-note org-threads-tree-hint" data-testid="org-threads-tree-hint">{TREE_HINT}</p>}
      {/* The node's own tree; with none of its own, its "No threads yet" only when nothing else is drawn either. */}
      {all === null ? !failed && <LoadingState size="section" title="Loading threads…" /> : (rows.tree.length > 0 || all.length === 0) && <RequestTree tree={rows.tree} nav={nav} node={node} noOpenLine={!openBelow(rows)} countsOf={cardCounts} needsOf={offersDecision} />}
      {all !== null && (rows.below.length > 0 || rows.belowClosed.length > 0) && <BelowTasks groups={rows.below} closed={rows.belowClosed} nav={nav} node={node} />}
      {all !== null && rows.other.length > 0 && <TreePart heading={OTHER_HEADING} testId="org-threads-tree-other">{rows.other.map((t) => <ThreadRow key={t.id} t={t} nav={nav} depth={0} counts={t.closed ? 'Closed' : cardCounts(t)} />)}</TreePart>}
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
 * yet); `failed`: the read failed (the list says so above: no loading line here); `root`: the list's
 * own element, by which the box both views scroll in is found.
 */
export function useCardsTree(node: string, owner: string | undefined, all: readonly OrgThread[] | null, failed: boolean, root: RefObject<HTMLElement | null>): CardsTree {
  const switchOn = useExperimental('threads_cards_tree');
  const layersOn = useExperimental('threads_layers');
  const walnutOn = useExperimental('threads_layers_auto');
  const on = switchOn && layersOn && !!owner;
  const [view, setView] = usePageViewOf<CardsView>(REQUEST_VIEW_PAGE, 'view', node, 'list', isView);
  const tree = on && view === 'tree';
  const rows = useMemo<CardsTreeRows>(() => (tree && all ? cardsTreeRows(all, walnutOn) : NO_ROWS), [tree, all, walnutOn]);
  const shown: CardsView = tree ? 'tree' : 'list';
  // The view he is on his way to; each view's place in the one box both are drawn in is kept by node (model: placesOf).
  const entering = useRef<{ view: CardsView; restore: boolean } | null>(null);
  // A saved place the box could not reach (the restore below), with where that left the list in the
  // box: still the view's place while the list stands there.
  const unreached = useRef<{ node: string; view: CardsView; place: ViewPlace; at: number } | null>(null);
  // The last row he went to a card from: the Tree's mark.
  const [picked, setPicked] = useState<{ node: string; id: string } | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const cards = useSoon();
  // Every way out of a view goes through here, the list going off the page too (another tab of the
  // rail, another node): the place of the view he leaves is kept. `row`: the Tree's row that took him away.
  const keep = useLeanCallback((row?: { id: string; key: Element | null }) => {
    const box = scrollBoxOf(root.current);
    // A box with no height is not on screen (a hidden pane): it shows no place to keep.
    if (!box || !box.clientHeight) return;
    const edge = box.getBoundingClientRect().top;
    const seen = listTopIn(box, root.current);
    // A place the box never reached is the place he leaves while the list stands where the restore
    // left it: the short scroll written meanwhile never replaces it. Once he moved the list, what he sees is.
    const short = unreached.current;
    const held = short && short.node === node && short.view === shown && Math.abs(seen - short.at) < 1 ? short.place : null;
    // The row the place is read by: the Tree's, the row he pressed; the List's, the card he reads.
    // Not a List at its very start (what lands above its first card while he is away shows when he
    // is back), nor one that stands where a restore fell short (the place kept is the one he left).
    const by = row?.key ? { id: row.id, offset: row.key.getBoundingClientRect().top - edge }
      : shown === 'list' && !held && box.scrollTop > 0.5 && root.current ? cardRead(root.current, edge) : null;
    keepPlace(node, shown, { ...(held ?? { root: seen }), ...(by ? { row: by } : {}) });
  }, [shown, node]);
  const go = useLeanCallback<Go>((to, row, forCard = false) => {
    if (to === shown) return;
    keep(row);
    unreached.current = null;
    // A view he comes to for a card is placed by that card's own jump, never by the place saved.
    entering.current = { view: to, restore: !forCard };
    // The List comes back at a card (cards-soon.tsx reopen): the one asked for (its ask names it), or
    // by the switch the card he left at.
    // With no card saved (he left it at its start, or the card is not known) it comes back as a new list.
    const left = forCard ? null : placesOf(node).list;
    if (to === 'list' && (forCard || left)) cards?.reopen(left?.row ? cardKey(left.row.id) : undefined, !!left && !left.row);
    if (row) setPicked({ node, id: row.id });
    setView(to);
  }, [shown, node, setView, cards, keep]);
  // The list comes on the page (the rail's tab picked again, his node picked again) in the view it
  // was left in, at the place kept for it: the same way back as by the switch. Not when a card was
  // asked for meanwhile (a chat's thread line): that card's own jump places the list.
  const back = (): ViewPlace | undefined => (threadFocusAsk(owner) ? undefined : placesOf(node)[shown]);
  // Before its first cards take their places: the List comes back AT the card he read (cards-soon.tsx reopen).
  useState(() => { const at = shown === 'list' ? back()?.row : undefined; if (at) cards?.reopen(cardKey(at.id)); });
  useLayoutEffect(() => {
    if (back()) entering.current = { view: shown, restore: true };
    return () => keep();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the list comes and goes: `keep` reads the view and node it leaves (useLeanCallback)
  }, []);
  // A jump to a card shows the list first; on the list it changes nothing.
  const toList = useLeanCallback(() => go('list', undefined, true), [go]);
  const from = tree ? cameFrom(rows, picked && picked.node === node ? picked.id : null) : null;
  const nav = useMemo(() => cardsNav(rows, owner, go, from), [rows, owner, go, from]);
  // The view he came to takes its saved place once it is drawn: once the node's threads are read
  // (a list that comes on the page before its read has no card to come back at yet).
  const ready = all !== null;
  useLayoutEffect(() => {
    const come = entering.current;
    if (!come || come.view !== shown || !ready) return;
    entering.current = null;
    // The draw that brought the view is on the page: a reopen it never used (no card took a place) is over.
    cards?.committed();
    const box = come.restore ? scrollBoxOf(root.current) : null;
    // A close in motion holds the box: its copies are placed by the scroll (leave-scroll.ts), so the view stays where it is.
    if (!box || box.querySelector(`[${PLACED_ATTR}]`)) return;
    const place = placesOf(node)[shown];
    const rowNow = (): number | null => {
      if (!place?.row) return null;
      const id = CSS.escape(place.row.id);
      const line = shown === 'tree'
        ? treeRef.current?.querySelector(`[data-testid="org-request-tree-row"][data-thread-id="${id}"] > .org-request-tree-line`)
        : root.current ? cardRowsOf(root.current).find((el) => el.getAttribute('data-thread-id') === place.row!.id && ownerOfRow(el) === place.row!.owner) : null;
      return line ? line.getBoundingClientRect().top - box.getBoundingClientRect().top : null;
    };
    // Where the place saved is from where the box stands, in px. The list's place in the box is what
    // he sees, so it reads the same whatever room the box's keeper keeps above the list.
    const off = (): number => restoredTop(place, { top: box.scrollTop, root: listTopIn(box, root.current), row: rowNow() }) - box.scrollTop;
    // Takes the place; answers whether the box reached it. Never while a close holds a placed copy in
    // the box, and the box's keeper is told only before a write: it lets go of the room it kept above
    // and under the list (which changes the box's range), then the place is read again and taken.
    const take = (): boolean => {
      if (box.querySelector(`[${PLACED_ATTR}]`)) return false;
      // A view with a place saved that stands there already: nothing to write, no one to tell. (A view
      // with none goes to its top, the keeper told: the room it kept above the list goes too.)
      if (place && Math.abs(off()) < 0.5) return true;
      // The place is further down than the box can go: no write would move it, and the room the keeper
      // gives back only shortens the box's range, so the keeper keeps what it holds.
      if (off() > 0 && box.scrollTop >= box.scrollHeight - box.clientHeight - 0.5) return false;
      tellKeeperOf(box);
      const to = box.scrollTop + off();
      if (Math.abs(box.scrollTop - to) >= 0.5) { markProgrammaticScroll(box); box.scrollTop = to; }
      return box.scrollTop >= to - 1;
    };
    // The List back at a card still draws the cards above it (cards-soon.tsx): the card is held at
    // its place until they are in.
    const filling = (): boolean => shown === 'list' && !!place?.row && !!root.current?.querySelector(STAND_IN);
    const reached = take();
    if ((reached && !filling()) || !place || !root.current) { unreached.current = null; return; }
    // The box cannot reach the place yet (the card he left is gone and the list's cards are drawn after
    // their titles), or the list still fills above it: it is taken again while the pane settles, by the
    // one rule for that (thread-focus.ts whileSettling: his input ends it, and it ends by itself once
    // the list is drawn), and `go` saves it, not the short scroll, if he leaves with the list still
    // where this left it.
    const short = (): void => { unreached.current = { node, view: shown, place, at: listTopIn(box, root.current) }; };
    if (reached) unreached.current = null; else short();
    const stop = whileSettling(root.current, () => {
      if (!box.isConnected) { stop(); return; }
      if (take()) { unreached.current = null; if (!filling()) stop(); } else short();
    }, undefined, [box]);
    return stop;
  }, [shown, ready, node, cards]);
  // Drawn again only when what they show changed, never with every draw of the list around them.
  const key = useMemo(() => (on ? (
    <SegmentedControl<CardsView> key="cards-view" size="sm" aria-label="Show threads as" value={view} onChange={(v) => go(v)} options={OPTIONS} />
  ) : null), [on, view, go]);
  const body = useMemo(() => (tree ? <TreeBody treeRef={treeRef} all={all} failed={failed} rows={rows} nav={nav} node={node} /> : null), [tree, all, failed, rows, nav, node]);
  return { key, tree, body, toList };
}
