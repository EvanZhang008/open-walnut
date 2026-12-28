/**
 * List, Tree or Time on the Threads list (OrgThreads.tsx, the cards; experiment threads_cards_tree, with
 * threads_layers on).
 *
 *   List   the cards in their groups, as before.
 *   Tree   the same list, every card as its one folded line (thread-fold.tsx ThreadFoldedItem: its
 *          state's dot and word, its title, its line, the task it names), in the same groups and the
 *          same order, drawn by the list's own components (OrgThreadsByState, OrgThreadsFlat); each
 *          sub-thread stands under its parent, one more indent in for each level (thread-cards-tree-model.ts inFamilies).
 *          A family stays together, so a group also draws relatives: members the List draws in
 *          another group (relativeIn). The group's head says its own count as the List does, then
 *          how many relatives stand with it ("26 + 16 related"); their rows are as every other row.
 *          What needs him is the list's first group, red as on its card. A row opens its card: back
 *          to List, and the card brought into view and marked through the one jump every thread link
 *          takes (thread-focus.ts askThreadFocus), the focus moved into it (focusCardWhenDrawn).
 *          The folds of the groups are the List's own: a group he opened is open in both.
 *
 * The two views are drawn in one scroll box, and each keeps its own place there: the place is saved
 * when he leaves a view, however he leaves it (a row, the switch, a jump to a card), and taken again
 * when he comes back to it by the switch (none saved: the top). Time by conversation goes by the time: picked, it is
 * made anew with its newest on top, and he starts there. A view he comes to for a card (a
 * row's press, a jump from outside) is placed by that card's own jump. The List always comes back AT
 * a card (cards-soon.tsx reopen): the one asked for, or by the switch the card he read when he left
 * (the first that showed below the bar), put back where it stood; that card and the ones after it
 * are drawn at once and the rest after, never every card of the list in the commit of his press. The last row he went to a card
 * from is marked as the list's selected row (`aria-current`) until he goes from another.
 *
 * The places are kept for the tab (thread-place-store.ts placesOf), by list (its node and where on the
 * page it is drawn), not in the list: the list leaves the page whenever he looks at another tab of the
 * rail, another node, another task or another page, and a reload takes the whole page. Either way it
 * comes back in the view he left, at that place, by the same way back as the switch's, once its
 * threads are read; a scroll of his own before that drops the place saved (it is never written under
 * him). The place kept is the one read last while the page was at rest (after each scroll of its box,
 * scrolled-at-rest.ts), kept as it is read: a reload gives no moment to save it, and the list leaves
 * inside the commit of a page switch, where a read of a box lays the whole new page out.
 *
 * The choice is kept per node (view-memory.ts, REQUEST_VIEW_PAGE). Any jump to a card (a chat's thread line, a Parent link, the
 * sweep) shows the list first (`toList`), so the card it asks for is there to show. A list with no
 * task of its own has no card a row could bring into view: no switch there.
 */
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { tellKeeperOf, tellKeepersMoved, untilHisScroll } from '@/hooks/scroll-jump';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { usePageViewOf } from '@/utils/view-memory';
import { SegmentedControl } from '@/components/controls';
import { REQUEST_VIEW_PAGE } from './request-view-model';
import { isTimeWay, type TimeWay } from './thread-time-model';
import { TimeWayMenu } from './TimeWayMenu';
import { PLACED_ATTR } from './leave-scroll';
import { afterScrollOf } from './scrolled-at-rest';
import { enteringNow, firstShown, inFamilies, parentsHere, restoredTop, rowCard, rowReadIn, type Entering, type Families, type PlacedView, type RowCard, type ViewPlace } from './thread-cards-tree-model';
import { KEEPS_WRITING } from '@/utils/composer-caret-keep';
import { dropPlace, keepPlace, listKeyOf, placesOf } from './thread-place-store';
import { CARD_HEAD, askThreadFocus, endThreadFocus, listBarOf, threadFocusAsk, whileSettling } from './thread-focus';
import { STAND_IN, cardKey, useSoon } from './cards-soon';
import { TREE_FRAME_CLASS, TreeRowContext, treeRowStore, type TreeRowsNow } from './thread-tree-row';
// The Tree's hint, indent and named parents (org-requests.css).
import '@/styles/org-requests.css';

export type CardsView = 'list' | 'tree' | 'time';
const isView = (v: unknown): v is CardsView => v === 'list' || v === 'tree' || v === 'time';
const OPTIONS = [
  { value: 'list', label: 'List', testId: 'org-threads-view-list', data: KEEPS_WRITING },
  { value: 'tree', label: 'Tree', testId: 'org-threads-view-tree', data: KEEPS_WRITING },
  { value: 'time', label: 'Time', testId: 'org-threads-view-time', data: KEEPS_WRITING },
] as const;
/** What one item of the Time view is: a thread's card, or one conversation (ThreadTimeList.tsx). */
const WAYS = [
  { value: 'thread', label: 'By thread', testId: 'org-threads-time-thread', data: KEEPS_WRITING },
  { value: 'conversation', label: 'By conversation', testId: 'org-threads-time-conversation', data: KEEPS_WRITING },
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

/** The items of Time by conversation (ThreadTimeList.tsx), in the order drawn: each named by its own id. */
const itemRowsOf = (root: Element): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>('.thread-time-item[data-group]'));
/**
 * What he reads by in `view`: its cards (the Tree's rows are the cards' folded lines, so the same
 * rows), or its conversations. The Tree's place at rest is a row too, as the List's is a card: read
 * as the list's pixels only, a Tree whose rows above came back taller or shorter after a reload
 * stood 342 px from the row he read (2026-12-24, a list of 400 threads). A row he pressed is still
 * the row his leave is read by (readPlace).
 */
const READ_BY: Record<PlacedView, { rows: (root: Element) => HTMLElement[]; id: string }> = {
  list: { rows: cardRowsOf, id: 'data-thread-id' }, tree: { rows: cardRowsOf, id: 'data-thread-id' }, 'time-thread': { rows: cardRowsOf, id: 'data-thread-id' }, 'time-conversation': { rows: itemRowsOf, id: 'data-group' },
};

/** The row he reads in `view` of the list `root` (rowReadIn), below its bar row, with how far its top stands from `edge` (the box's top; `end`: its bottom). */
function rowRead(view: PlacedView, root: Element, edge: number, end: number): ViewPlace['row'] | null {
  const by = READ_BY[view];
  const below = listBarOf(root)?.getBoundingClientRect().bottom ?? edge;
  const rows = by.rows(root).map((el) => { const r = el.getBoundingClientRect(); return { el, id: el.getAttribute(by.id)!, owner: ownerOfRow(el), top: r.top, bottom: r.bottom }; });
  // One he is writing in, its top in view, is the one he reads: another in view may come back shorter, and its field would move. In the Time
  // view its top may be above the view too (a decision taller than a phone's pane).
  const inTime = view.startsWith('time-');
  const writes = rows.find((r) => (inTime ? r.bottom > below : r.top >= below - 1) && r.top < end && [...r.el.querySelectorAll('textarea')].some((f) => f.value.trim()));
  const row = writes ?? rowReadIn(rows, below, end);
  const from = firstShown(rows, below);
  return row ? { id: row.id, offset: row.top - edge, ...(row.owner ? { owner: row.owner } : {}), ...(from && from !== row ? { from: from.id } : {}) } : null;
}

/** The Tree's row that took him away: its record, and the row pressed. */
interface RowLeft { id: string; owner?: string; key: Element | null }
/** How he goes to a view: by the switch, or for a card (a row of the Tree, or a jump from outside). */
type Go = (to: CardsView, row?: RowLeft, forCard?: boolean) => void;

/** Every row of the Tree `root` that is thread `id`'s; `owner`: the task below whose record it is. */
const treeRowIn = (root: Element | null, id: string, owner: string | undefined): HTMLElement | null => {
  const rows = Array.from(root?.querySelectorAll<HTMLElement>(`li[data-thread-id="${CSS.escape(id)}"]:not([data-copy])`) ?? []);
  return rows.find((el) => ownerOfRow(el) === owner) ?? rows[0] ?? null;
};

/** What a row does and which one he came from (useCardsTree makes it; TreeFrame hands it to the rows). */
export interface TreeNav { open: TreeRowsNow['open']; current: (t: OrgThread) => boolean }

/** What the rows read now, from the Tree's nav and its families (built at module level: it keeps no render alive, useLeanCallback.ts). */
function rowsNow(nav: TreeNav, name: string, families: Pick<Families<string>, 'child' | 'named'> | null): TreeRowsNow {
  return {
    name, open: nav.open,
    look: (t) => {
      const nameAbove = families?.named.get(t);
      return { level: families?.child.get(t) ?? 0, current: nav.current(t), ...(nameAbove !== undefined ? { nameAbove } : {}) };
    },
  };
}

/**
 * The Tree around the list's own lists: what a row does, said once above them, and what every card
 * of those lists reads to draw as its row (thread-tree-row.ts): its indent, its named parent's name,
 * the mark of the row he came from. The rows read one store that stays the same object while the
 * Tree shows, so a change of one thread draws its own row again, never every row.
 */
export function TreeFrame({ treeRef, nav, name, families, hint, children }: {
  treeRef: RefObject<HTMLDivElement | null>;
  nav: TreeNav;
  name: string;
  /** The lists drawn inside, each family together (inFamilies); none: no sub-thread is indented. */
  families: Pick<Families<string>, 'child' | 'named'> | null;
  hint: boolean;
  children: ReactNode;
}) {
  const now = useMemo(() => rowsNow(nav, name, families), [nav, name, families]);
  // How deep the Tree goes: a narrow one makes each step smaller for it, so every level still stands further in (org-requests.css).
  const deepest = useMemo(() => { let d = 1; for (const level of families?.child.values() ?? []) d = Math.max(d, level); return d; }, [families]);
  // Read by the rows drawn in this commit; the rows not drawn again are told once it is on the page.
  const latest = useRef(now);
  latest.current = now;
  const [store] = useState(() => { const s = treeRowStore(now); return { ...s, now: () => latest.current }; });
  useLayoutEffect(() => { store.set(now); }, [store, now]);
  return (
    <TreeRowContext.Provider value={store}>
      <div ref={treeRef} className={TREE_FRAME_CLASS} style={{ '--tree-deepest': deepest } as CSSProperties} data-testid="org-threads-tree">
        {/* What a row does, said once above the rows: it leaves the Tree for the thread's card. */}
        {hint && <p className="org-request-note org-threads-tree-hint" data-testid="org-threads-tree-hint">{TREE_HINT}</p>}
        {children}
      </div>
    </TreeRowContext.Provider>
  );
}

/** Where a row goes: back to List, its card asked into view; the row he came from last is marked (module level, as rowsNow). */
function treeNav(owner: string | undefined, go: Go, from: { id: string; owner?: string } | null): TreeNav {
  return {
    current: (t) => !!from && from.id === t.id && from.owner === t.owner?.task_id,
    open: (t, key) => {
      const card = rowCard(t);
      // The list the pressed row stands in, read before the Tree goes: from the row itself (a press in WebKit leaves the focus on the page).
      const at = key ?? document.activeElement;
      const listRoot = at?.closest('[data-testid="org-threads"]') ?? null;
      go('list', { ...card, key: at }, true);
      if (!owner) return;
      askThreadFocus(owner, card.id, card.owner ? { owner: card.owner } : {});
      focusCardWhenDrawn(listRoot, card);
    },
  };
}

/** The List's lists with each family together, for these parents (module level, as rowsNow). */
function familiesFor(parents: ReturnType<typeof parentsHere>): CardsTree['families'] {
  return (lists, order) => inFamilies(lists, order, parents);
}

/**
 * The list's lists as the view draws them: inside the Tree's frame, or as they are (the List). One
 * call for both, so the list draws each of its lists once, whichever view shows (a frame around them
 * is another parent: the lists are made new when the view changes, never moved from one to the other).
 */
export function inTree(frame: Omit<Parameters<typeof TreeFrame>[0], 'children'> | null, lists: ReactNode): ReactNode {
  return frame ? <TreeFrame {...frame}>{lists}</TreeFrame> : lists;
}

export interface CardsTree {
  /** The List / Tree switch for the bar's keys; null with the switch off. */
  key: ReactNode;
  /** The switch has Time (experiment threads_time_view). */
  timeOn: boolean;
  /** Tree is picked (and the switch on): the list draws its lists inside a TreeFrame, every card as its row. */
  tree: boolean;
  /** Time is picked (experiment threads_time_view): what one item of it is; null in the List and the Tree. */
  time: TimeWay | null;
  /** The card or conversation he read as the list left the page in Time: it draws to there at once when it is back. */
  readAt: string | undefined;
  /** Its By thread / By conversation switch, a line of the bar row under the keys; null outside Time. */
  wayKey: ReactNode;
  /** The same choice as one key with a menu, for a narrow bar over lighter cards. */
  wayMenu: ReactNode;
  /** The Tree's own element (TreeFrame), by which a saved row is found again. */
  treeRef: RefObject<HTMLDivElement | null>;
  /** What a row does and which one he came from (TreeFrame `nav`). */
  nav: TreeNav;
  /** The List's lists, in the order it draws them, with each family together (thread-cards-tree-model.ts inFamilies): the same whatever is folded. */
  families: <K extends string>(lists: Readonly<Record<K, readonly OrgThread[]>>, order: readonly K[]) => Families<K>;
  /** Back to the cards: a jump to a card shows the list first. */
  toList: (from?: RowLeft) => void;
}

/** The flat list's lists, in the order it draws them (OrgThreadsFlat). */
const FLAT_LISTS = ['open', 'snoozed', 'hidden', 'closed'] as const;
type Below = Record<'snoozed' | 'hidden' | 'closed', readonly OrgThread[]>;

/** What the list's hold hands out (useThreadsHold.ts): the lists in the order held while he reads. */
export interface HeldLists<G extends string> { groups: Record<G, OrgThread[]> | null; open: readonly OrgThread[]; rest: Below | null }

/** The lists as the view draws them: the groups (null: the plain list), the plain list's lists, and in the Tree which rows are indented and which stand in a group only with their family (the heads count those apart). */
export interface DrawnLists<G extends string> { groups: Record<G, OrgThread[]> | null; flat: Record<(typeof FLAT_LISTS)[number], readonly OrgThread[]>; families: Pick<Families<string>, 'child' | 'named' | 'relative'> | null }

/**
 * The lists the view draws, the ONE place that derives them, and only from the hold (`hold`: what
 * useThreadsHold handed out): the List draws the held lists as they are, the Tree the same held lists
 * with each family together (inFamilies keeps the held order inside a family and between families).
 * So whatever holds the List still while he reads holds the Tree: a list made beside the hold would
 * move under his pointer again (tests/web/threads-hold.test.ts). `below`: the plain list's lists
 * under its open cards as the list made them, drawn where the hold keeps none of its own (`rest`).
 */
export function useDrawnLists<G extends string>(tree: Pick<CardsTree, 'tree' | 'families'>, hold: HeldLists<G>, order: readonly G[], below: Below): DrawnLists<G> {
  const { groups, open, rest } = hold;
  const on = tree.tree;
  const families = tree.families;
  return useMemo(() => {
    const flat = { open, snoozed: rest?.snoozed ?? below.snoozed, hidden: rest?.hidden ?? below.hidden, closed: rest?.closed ?? below.closed };
    if (!on) return { groups, flat, families: null };
    if (groups) { const f = families(groups, order); return { groups: f.lists, flat, families: f }; }
    const f = families(flat, FLAT_LISTS);
    return { groups: null, flat: f.lists, families: f };
  }, [on, families, groups, open, rest, order, below.snoozed, below.hidden, below.closed]);
}

/**
 * `node`: what the choice is kept by (the list's fold node); `owner`: the task
 * whose cards a row brings into view (none: no switch); `all`: the node's threads (null: not read
 * yet); `root`: the list's own element, by which the box both views scroll in is found; `surface`:
 * where on the page the list is drawn (a task's pane, the Org page's rail), each read at its own place.
 */
export function useCardsTree(node: string, owner: string | undefined, all: readonly OrgThread[] | null, root: RefObject<HTMLElement | null>, surface?: string): CardsTree {
  // Which list this is, for its places (thread-place-store.ts).
  const list = listKeyOf(node, surface);
  const switchOn = useExperimental('threads_cards_tree');
  const layersOn = useExperimental('threads_layers');
  const on = switchOn && layersOn && !!owner;
  const [view, setView] = usePageViewOf<CardsView>(REQUEST_VIEW_PAGE, 'view', node, 'list', isView);
  const timeOn = useExperimental('threads_time_view') && !!owner;
  const [way, setWay] = usePageViewOf<TimeWay>(REQUEST_VIEW_PAGE, 'time-way', node, 'thread', isTimeWay);
  const time = timeOn && view === 'time';
  const tree = on && view === 'tree';
  // Each sub-thread's parent, as the cards' "Parent:" line reads it; read only while the Tree shows.
  const parents = useMemo(() => parentsHere(tree && all ? all : []), [tree, all]);
  const families = useMemo(() => familiesFor(parents), [parents]);
  const shown: PlacedView = tree ? 'tree' : time ? `time-${way}` : 'list';
  // The views drawn as cards, a few a frame (cards-soon.tsx): each comes back at the card he read.
  const asCards = (v: PlacedView): boolean => v === 'list' || v === 'time-thread';
  // The view he is on his way to; each view's place in the one box both are drawn in is kept by list (thread-place-store.ts placesOf).
  const entering = useRef<Entering | null>(null);
  // The list and view of the draw before, and whether he scrolled the list himself since it came: a
  // view or a list that changed by no press of his takes its own saved place (model: enteringNow).
  const drawn = useRef({ list, view: shown });
  const scrolled = useRef(false);
  // A saved place the box could not reach (the restore below), with where that left the list in the
  // box: still the view's place while the list stands there.
  const unreached = useRef<{ node: string; view: PlacedView; place: ViewPlace; at: number } | null>(null);
  // The last row he went to a card from: the Tree's mark.
  const [picked, setPicked] = useState<{ node: string; id: string; owner?: string } | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const cards = useSoon();
  // The place of the view he is in, read from the page (null: none shows). It reads boxes, so it runs
  // only where the page is laid out: in his press (`go`), or after a frame's layout (`note`).
  // `row`: the Tree's row that took him away.
  const readPlace = useLeanCallback((row?: RowLeft): ViewPlace | null => {
    const box = scrollBoxOf(root.current);
    // A box with no height is not on screen (a hidden pane): it shows no place to keep.
    if (!box || !box.clientHeight) return null;
    const { top: edge, bottom: end } = box.getBoundingClientRect();
    const seen = listTopIn(box, root.current);
    // A place the box never reached is the place he leaves while the list stands where the restore
    // left it: the short scroll written meanwhile never replaces it. Once he moved the list, what he sees is.
    const short = unreached.current;
    const held = short && short.node === list && short.view === shown && Math.abs(seen - short.at) < 1 ? short.place : null;
    // The row the place is read by: the Tree row he pressed, when a press took him away; else the card, row or conversation he reads.
    // Not a List at its very start (what lands above its first card while he is away shows when he
    // is back), nor one that stands where a restore fell short (the place kept is the one he left).
    const by = row?.key ? { id: row.id, offset: row.key.getBoundingClientRect().top - edge, ...(row.owner ? { owner: row.owner } : {}) }
      : !held && box.scrollTop > 0.5 && root.current ? rowRead(shown, root.current, edge, end) : null;
    return { ...(held ?? { root: seen }), ...(by ? { row: by } : {}) };
  }, [shown, list]);
  // The place read last while the page was at rest, with the list and view it is of. Read after each
  // scroll of its box (his, or the restore's below), the only thing that moves a place, and kept as it
  // is read: a reload of the page takes the list with no leave. Not while a saved place is still to be
  // taken (the list is back and its threads are not read yet): what the box shows then is not his place.
  const atRest = useRef<{ node: string; view: PlacedView; place: ViewPlace } | null>(null);
  const note = useLeanCallback(() => {
    if (entering.current?.restore && entering.current.view === shown) return;
    const place = readPlace();
    if (!place) return;
    atRest.current = { node: list, view: shown, place };
    keepPlace(list, shown, place);
  }, [shown, list, readPlace]);
  // The list goes off the page (another tab of the rail, another node, another page): its place is
  // the one read at rest, and nothing is read here, in the commit that takes the list away. None read
  // (the box never scrolled since the list came): the place it came back to stays the one kept.
  const leave = useLeanCallback(() => {
    const at = atRest.current;
    if (at && at.node === list && at.view === shown) keepPlace(list, shown, at.place);
  }, [shown, list]);
  // Every way out of a view by his press goes through here: the place of the view he leaves is kept,
  // read in the press itself (the page is laid out there, and it needs the row he pressed).
  const leaveFor = useLeanCallback((to: PlacedView, row?: RowLeft, forCard = false) => {
    const place = readPlace(row);
    if (place) keepPlace(list, shown, place);
    // What is kept now is this read: an older one at rest never replaces it.
    atRest.current = null;
    unreached.current = null;
    // By conversation is made anew each time he picks it, its newest on top: a place of his in the one before is none in it.
    if (to === 'time-conversation') dropPlace(list, to);
    // A view he comes to for a card is placed by that card's own jump, never by the place saved.
    entering.current = { view: to, restore: !forCard };
    // By his switch: a card asked for a moment ago is no longer what he goes to.
    if (!forCard) endThreadFocus(owner);
    // The List, or Time by thread, comes back at a card (cards-soon.tsx reopen): the one asked for (its ask names it), or
    // by the switch the card he left at.
    // With no card saved (he left it at its start, or the card is not known) it comes back as a new list.
    const left = forCard ? null : placesOf(list)[to];
    if (asCards(to) && (forCard || left)) cards?.reopen(left?.row ? cardKey(left.row.from ?? left.row.id) : undefined, !!left && !left.row);
    if (row && tree) setPicked({ node, id: row.id, ...(row.owner ? { owner: row.owner } : {}) });
  }, [shown, node, owner, list, cards, readPlace]);
  const go = useLeanCallback<Go>((to, row, forCard) => {
    const at = to === 'time' ? `time-${way}` as const : to;
    if (at === shown) return;
    leaveFor(at, row, forCard);
    setView(to);
  }, [shown, way, leaveFor, setView]);
  const goWay = useLeanCallback((to: TimeWay) => {
    if (to === way) return;
    leaveFor(`time-${to}`);
    setWay(to);
  }, [way, leaveFor, setWay]);
  // The list comes on the page (the rail's tab picked again, his node picked again) in the view it
  // was left in, at the place kept for it: the same way back as by the switch. Not when a card was
  // asked for meanwhile (a chat's thread line): that card's own jump places the list.
  const back = (): ViewPlace | undefined => (threadFocusAsk(owner) ? undefined : placesOf(list)[shown]);
  // Before its first cards take their places: the List comes back AT the card he read (cards-soon.tsx reopen).
  useState(() => { const at = asCards(shown) ? back()?.row : undefined; if (at) cards?.reopen(cardKey(at.from ?? at.id)); });
  useLayoutEffect(() => {
    if (back()) entering.current = { view: shown, restore: true };
    // His own scroll before that place is taken (the threads are still being read): where he scrolled
    // to is his place, and the saved one is not taken.
    const his = untilHisScroll(() => scrollBoxOf(root.current), () => {
      scrolled.current = true;
      if (entering.current?.restore) entering.current = { view: entering.current.view, restore: false };
    });
    const stop = afterScrollOf(() => root.current, note);
    return () => { his.stop(); stop(); leave(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the list comes and goes: `note` and `leave` read the view and node of the moment (useLeanCallback)
  }, []);
  // A jump to a card shows the list first; on the list it changes nothing.
  const toList = useLeanCallback((from?: RowLeft) => go('list', from, true), [go]);
  // The row he came from last is marked while the Tree shows.
  const from = tree && picked && picked.node === node ? picked : null;
  const nav = useMemo(() => treeNav(owner, go, from), [owner, go, from]);
  // The view he came to takes its saved place once it is drawn: once the node's threads are read
  // (a list that comes on the page before its read has no card to come back at yet).
  const ready = all !== null;
  useLayoutEffect(() => {
    const changed = drawn.current.list !== list ? 'list' : drawn.current.view !== shown ? 'view' : null;
    entering.current = enteringNow(entering.current, changed, shown, !!back(), scrolled.current);
    drawn.current = { list, view: shown };
    const come = entering.current;
    if (!come || come.view !== shown || !ready) return;
    entering.current = null;
    // The draw that brought the view is on the page: a reopen it never used (no card took a place) is over.
    cards?.committed();
    // A card asked for while the threads were read (a chat's thread line): its own jump places the list.
    const box = come.restore && !threadFocusAsk(owner) ? scrollBoxOf(root.current) : null;
    // A close in motion holds the box: its copies are placed by the scroll (leave-scroll.ts), so the view stays where it is.
    if (!box || box.querySelector(`[${PLACED_ATTR}]`)) return;
    const place = placesOf(list)[shown];
    const rowNow = (): number | null => {
      if (!place?.row) return null;
      const line = shown === 'tree'
        ? treeRowIn(treeRef.current, place.row.id, place.row.owner)
        : root.current ? READ_BY[shown].rows(root.current).find((el) => el.getAttribute(READ_BY[shown].id) === place.row!.id && ownerOfRow(el) === place.row!.owner) : null;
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
      // A view with a place saved that stands there already: nothing to write. (A view with none goes to
      // its top, the keeper told: the room it kept above the list goes too.)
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
    const filling = (): boolean => asCards(shown) && !!place?.row && !!root.current?.querySelector(STAND_IN);
    const reached = take();
    // The box's keeper still holds the place of a row as the view he left drew it: it reads its place
    // again in this one, whether or not anything was written. Left alone it put the List 25 px down, by
    // room at the box's top, for the Tree's hint line that went (2026-12-23, a phone, the list at its start).
    if (reached) tellKeepersMoved(box);
    if ((reached && !filling()) || !place || !root.current) { unreached.current = null; return; }
    // The box cannot reach the place yet (the card he left is gone and the list's cards are drawn after
    // their titles), or the list still fills above it: it is taken again while the pane settles, by the
    // one rule for that (thread-focus.ts whileSettling: his input ends it, and it ends by itself once
    // the list is drawn), and `go` saves it, not the short scroll, if he leaves with the list still
    // where this left it.
    const short = (): void => { unreached.current = { node: list, view: shown, place, at: listTopIn(box, root.current) }; };
    if (reached) unreached.current = null; else short();
    const stop = whileSettling(root.current, () => {
      if (!box.isConnected) { stop(); return; }
      if (take()) { unreached.current = null; if (!filling()) stop(); } else short();
    }, undefined, [box]);
    return stop;
  }, [shown, ready, list, cards]);
  // Drawn again only when what they show changed, never with every draw of the list around them.
  const key = useMemo(() => (on || timeOn ? (
    <SegmentedControl<CardsView> key="cards-view" size="sm" aria-label="Show threads as" value={time ? 'time' : tree ? 'tree' : 'list'} onChange={(v) => go(v)} options={OPTIONS.filter((o) => (o.value === 'tree' ? on : o.value === 'time' ? timeOn : true))} />
  ) : null), [on, timeOn, time, tree, go]);
  const wayKey = useMemo(() => (time ? <SegmentedControl<TimeWay> size="sm" aria-label="Order by time" value={way} onChange={goWay} options={WAYS} /> : null), [time, way, goWay]);
  const wayMenu = useMemo(() => (time ? <TimeWayMenu key="time-way" way={way} ways={WAYS} onPick={goWay} /> : null), [time, way, goWay]);
  return { key, timeOn, tree, time: time ? way : null, readAt: placesOf(list)[`time-${way}`]?.row?.id, wayKey, wayMenu, treeRef, nav, families, toList };
}
