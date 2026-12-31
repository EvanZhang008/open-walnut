/**
 * A Threads list holds still while he reads it (2026-11-23, the user, of cards that came and went
 * around the one he was reading: "it should remain the exact ... keep this location from changing,
 * or it keeps flashing, some things removed, some added, I cannot tell which one changes"):
 *
 *  - order: while he is at the list (the pointer over it, or the focus in it: a Follow up box he
 *    types in), every card keeps the place it had in its list (hold-order.ts, as the Org list and
 *    the task rail hold theirs); a card that arrives meanwhile goes after them, one that leaves is
 *    gone. Leaving the list lets the order follow again;
 *  - position: the card he reads stays where it is on screen when anything above it comes, goes
 *    or changes height (a card, a group's head, Watching, a move's note, a read after a reconnect):
 *    at the list, the card under the pointer or holding the focus, at the very top too (2026-11-25,
 *    the user: a new card above "still pushes my page out"; the top of the view was held, and at
 *    the very top nothing); when that card itself goes (a Needs you card he answers moves to Done),
 *    the card that stood before it holds his place (2026-11-25, a review: every card moved 186px);
 *    in the card he types in, the field itself stays, wherever that card's top is (scroll-anchor-field.ts);
 *    with the pointer on no card (it left the list, a phone has none), the card he last pressed (2026-12-25);
 *    away from it, the card at the top of the view, and at the very top
 *    nothing, so new cards show there. useScrollAnchor, on the box that scrolls the list, in both
 *    engines: WebKit has no CSS scroll anchoring, org-threads.css turns Chromium's own off there.
 *
 * Both lists of OrgThreads use it: the plain list and the groups (OrgThreadsByState).
 *
 * With threads_feed_stable on (`stable`) ONE way keeps the list still instead, the same for the groups
 * and the plain list: the order is the data's (each list newest change first: core/org/
 * thread-view.ts orderedForHim) when the list is drawn anew (a new visit), and within a visit every card
 * keeps the place it was drawn at, new content or not (kept-order.ts); the scroll keeper holds the card he reads, else
 * the card at the top of the view, at the very top too and wherever the pointer is (useScrollAnchor
 * `still`); the rule that let a card in at the very top (shows-new-at-top.ts, useScrollAnchor `topFree`)
 * answers no since 2026-12-23, so nothing is let in; and a card that would land among the cards in view waits at its place behind a dot
 * until his click (useFeedHold.ts, FeedDots.tsx).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, type FocusEvent, type PointerEvent, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useHeldInWindow } from '@/hooks/useHeldInWindow';
import { justBack } from './ack-stay-release';
import { minuteGoes } from './minute-going';
import { useKeysBelow } from './keys-below';
import { useLightCard } from './light-card';
import { useScrollAnchor } from '@/hooks/useScrollAnchor';
import { SCROLL_REPICK_EVENT } from '@/hooks/scroll-anchor';
import { usePointerHold } from './hold-order';
import { useFeedHold, viewOf, type FeedHold, type FeedSections } from './useFeedHold';
import { ownMove } from '@/api/own-thread-writes';
import { snoozedNow } from '@open-walnut/thread-view';
import { enteredIn, useKeptOrder, type Entered } from './kept-order';
import { sentOnSince } from './sent-on';
import type { ThreadListFolds } from './useThreadListFolds';
import { isTypingField } from '@/utils/focus-unless-typing';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { LIST_BAR } from './thread-focus';
import { insideAwayHome } from '@/utils/home-away';
import { watchStill } from '@/utils/still-watch';
import { useShowsNewAtTop } from './shows-new-at-top';

/** The plain list's sections that fold, each with its fold line (OrgThreadsFlat.tsx). */
const FLAT_FOLDS = { snoozed: 'org-threads-snoozed', hidden: 'org-threads-hidden', closed: 'org-threads-closed' } as const;
const NO_FOR_HIM = () => false;
const NO_STAYS: ReadonlySet<string> = new Set();

/** What the plain list draws below his open cards (OrgThreadsFlat.tsx), for the feed's sections. */
export interface FlatRest { hidden: readonly OrgThread[]; snoozed: readonly OrgThread[]; closed: readonly OrgThread[]; folds: Pick<ThreadListFolds, 'hidden' | 'snoozed' | 'closed'> }

/** What feedSections reads of the plain list's rest: its three lists and whether each fold is open (a FlatRest is one). */
export type FlatSections = Pick<FlatRest, 'hidden' | 'snoozed' | 'closed'> & { folds: Record<keyof typeof FLAT_FOLDS, { open: boolean }> };

/**
 * The sections a list draws, for the feed (useFeedHold.ts): each group, or the plain list's open
 * cards, snoozed, in progress and closed, in the order they are drawn. Pure.
 */
export function feedSections(open: readonly OrgThread[], groups: Readonly<Record<string, readonly OrgThread[]>> | null, shown: ReadonlySet<string>, flat: FlatSections | null): FeedSections {
  if (groups) return { lists: groups, open: shown, startOf: (root, key) => root.querySelector(`[data-testid="org-thread-group"][data-group="${CSS.escape(key)}"]`) };
  const keys = Object.keys(FLAT_FOLDS) as Array<keyof typeof FLAT_FOLDS>;
  return {
    lists: { open, snoozed: flat?.snoozed ?? [], hidden: flat?.hidden ?? [], closed: flat?.closed ?? [] },
    open: new Set(['open', ...keys.filter((k) => flat?.folds[k].open)]),
    startOf: (root, key) => root.querySelector(key === 'open' ? '[data-testid="org-thread-list"][data-show="open"]' : `[data-testid="${FLAT_FOLDS[key as keyof typeof FLAT_FOLDS]}"]`),
  };
}

/** The cards a person reads by: the anchor is the first one in view. A card not drawn yet (its title,
 *  cards-soon.tsx) is one too: it carries its card's thread and group, so the keeper follows it into
 *  the card, and holds his place while the cards above it draw. A conversation of the Time view
 *  (ThreadTimeList.tsx) is a row of its own, its `data-group` the conversation. */
export const THREAD_CARD_ROWS = '[data-testid="org-thread"], [data-testid="org-thread-soon"], [data-testid="thread-time-item"]';
/** The heads of the list's groups: what stands in view when no card does (useScrollAnchor `lines`). */
export const THREAD_GROUP_HEADS = '[data-testid="org-thread-group-head"]';
/** The parts of a card he looks at (useScrollAnchor `parts`): its boxes, each message in a Request (one is taller than the view) and its fields. */
export const THREAD_CARD_PARTS = '[data-testid="org-thread-entry"], [data-testid="org-request-response"], .org-request-top, [data-testid="reply-composer"]';

/** What makes a card the same card when it is drawn again (folded to its line, opened by Show): its
 *  thread in its group. A card drawn in another group is one that moved (useScrollAnchor followRedrawn). */
export const threadRowKey = (row: Element): string | null => {
  const id = row.getAttribute('data-thread-id');
  return id ? `${id}|${row.getAttribute('data-group') ?? ''}` : null;
};

/** The nearest box above `el` that scrolls vertically: one finder for the hold and a conversation's open (utils/open-at-newest.ts). */
export { scrollBoxOf };

/** `list` in the order `at` gives (the held order), each card not in it after the rest in its own order. Pure. */
export function inHeldOrder(list: readonly OrgThread[], at: ReadonlyMap<string, number>): OrgThread[] {
  const end = at.size;
  return list.map((t, i) => ({ t, i, k: at.get(t.id) ?? end + i })).sort((a, b) => a.k - b.k).map((x) => x.t);
}

/**
 * A focus that says he is at the list: in a box he types in, or one the keyboard moved
 * (`:focus-visible`). A button Chromium focused on a click says nothing once the pointer left.
 */
export function focusReads(el: Element | null): boolean {
  if (!el) return false;
  return isTypingField(el) || (typeof el.matches === 'function' && el.matches(':focus-visible'));
}

/**
 * The focus he reads the list by: one that says he is at it (focusReads), inside the list, and never
 * on a key of the bar row kept at the list's top. That row stands still while the rows scroll under
 * it: held as the row he reads, every scroll of his was read as the rows moving and was scrolled
 * again by the same amount, to the list's end and back (2026-12-22: after the Tab key reached the
 * List / Tree switch, the wheel could not bring the list to a place deeper than one view).
 */
export function readFocus(root: HTMLElement, doc: Pick<Document, 'activeElement' | 'body'> = document): Element | null {
  const active = doc.activeElement;
  if (!active || active === doc.body || !root.contains(active) || !focusReads(active)) return null;
  return active.closest(`[${LIST_BAR}]`) ? null : active;
}

/**
 * The card he reads while he is at the list: the one holding his focus (readFocus), else the one
 * under the pointer, else (the pointer between cards: a group's head, a line) the first card below
 * it, else (below every card: a folded group's head under Done) the last card above it, so what is
 * under the pointer stays still (2026-11-25, a review: the list itself was held there, whose top
 * never moves, and a new card above pushed everything 265px). Cards with no box (inside a fold) are
 * skipped. The list itself only with no card at all: he is still at it, with nothing to hold. Null
 * only when he is at neither: the anchor reads that as his leaving the list (useScrollAnchor's room
 * at the top goes, and the top comes back).
 * `moved`: he moved the pointer since the focus came or he last pressed a key. A key's focus then says only what he pressed
 * before (2026-12-24: he sent a reply, pointed at the next one to read it, and the answer moved that one 64 px); a field he
 * types in keeps it.
 * `pressed`: the card he pressed on last, his while the pointer is on none: it left the list, or rests on the bar row, which
 * says nothing of the rows (2026-12-25: an answer in the card above moved the one he had just acknowledged 72 px).
 */
export function readCard(root: HTMLElement | null, pointer: { x: number; y: number } | null, doc: Pick<Document, 'activeElement' | 'body' | 'elementFromPoint'> = document, moved = false, pressed: Element | null = null): Element | null {
  if (!root) return null;
  const focus = readFocus(root, doc);
  // Cards leave by their own minute: none of the pointer, a key's focus or his last press says where he reads then (minute-going.ts).
  if (minuteGoes()) return focus && isTypingField(focus) ? focus.closest(THREAD_CARD_ROWS) ?? focus : null;
  if (focus && !(moved && pointer && !isTypingField(focus))) return focus.closest(THREAD_CARD_ROWS) ?? focus;
  const hit = pointer && doc.elementFromPoint(pointer.x, pointer.y);
  const card = hit && root.contains(hit) ? hit.closest(THREAD_CARD_ROWS) : null;
  if (card || pressed) return card ?? pressed;
  if (!pointer || (hit && root.contains(hit) && hit.closest(`[${LIST_BAR}]`))) return null;
  let above: Element | null = null;
  for (const el of root.querySelectorAll(THREAD_CARD_ROWS)) {
    if (el.getClientRects().length === 0) continue;
    if (el.getBoundingClientRect().bottom > pointer.y) return el;
    above = el;
  }
  return above ?? root;
}

/**
 * The cards he is in: the one holding his focus or under his pointer, and the one across the middle of what he
 * sees of the list (a phone has no pointer; a wheel leaves it behind).
 */
export function cardsHeIsIn(root: HTMLElement | null, pointer: { x: number; y: number } | null, doc: Pick<Document, 'activeElement' | 'body' | 'elementFromPoint'> = document): ReadonlySet<string> {
  const out = new Set<string>();
  if (!root) return out;
  const add = (el: Element | null | undefined) => { const id = el?.closest(THREAD_CARD_ROWS)?.getAttribute('data-thread-id'); if (id && root.contains(el!)) out.add(id); };
  add(readFocus(root, doc));
  if (pointer) add(doc.elementFromPoint(pointer.x, pointer.y));
  const view = viewOf(root);
  const middle = (view.top + view.bottom) / 2;
  for (const el of root.querySelectorAll(THREAD_CARD_ROWS)) {
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.top <= middle && r.bottom >= middle) { add(el); break; }
  }
  return out;
}

/**
 * Something of the list is where he is: the focus he reads by, or a part of a row under the pointer
 * (a card, a group's head or list, a line, a gap with a row below it), never the list's bare box
 * past the top of its last row nor what lies outside it. Only then may the keeper make room at the
 * top to hold the row he reads (useScrollAnchor `onRow`); else its place is held by the scroll alone
 * (2026-12-05, Threads only: the pointer rested where Pending triage's head had been, over the bare
 * list beside its last line, and 243 to 318 px of room held the card above it after the card being
 * written above that left: a blank band above a list shorter than its box).
 * `last` is what was under the pointer at his last move: while it is still a drawn part of a row, it
 * answers, never the layout after a commit, which moved the rows and not him (2026-12-05, the
 * ackhold4 review: a card 383 px tall above the last, short card left, the pointer low on that card
 * then rested past every row, and the card slid 389 px up from under it).
 */
export function somethingUnder(root: HTMLElement | null, pointer: { x: number; y: number } | null, doc: Pick<Document, 'activeElement' | 'body' | 'elementFromPoint'> = document, last: Element | null = null): boolean {
  if (!root) return false;
  if (readFocus(root, doc)) return true;
  if (!pointer) return false;
  if (last && last !== root && last.isConnected && root.contains(last) && last.getClientRects().length > 0) return true;
  // What he pointed at left the page: a row that came under the still pointer since is the layout's
  // move, not his, and no room holds it (2026-12-08, a task's own Threads grouped by state: his click
  // opened Pending triage, its card being written came down into it from the top and the head he
  // clicked was held with 243 px of room; at the reply's end that head left with its group, Working's
  // head was drawn where it stood, under the pointer, and the room stayed for good).
  if (last && last !== root && last.isConnected === false) return false;
  const hit = doc.elementFromPoint(pointer.x, pointer.y);
  if (!hit || !root.contains(hit)) return false;
  if (hit !== root) return true;
  // The list's own box: a gap between its rows (a row starts below the pointer), never past them.
  return Array.from(root.children).some((el) => el.getClientRects().length > 0 && el.getBoundingClientRect().top > pointer.y);
}

/**
 * Whether a pointer event over the list is a move of his: the pointer was not over the list yet, or it
 * is somewhere else now. One at the point where it already rests is the engine's: a row under a still
 * pointer was taken out, and Chromium sends a pointerover on what is drawn there now, which React hands
 * the list's root as onPointerEnter (its from-node is gone, so it reads as an enter from outside). Read as
 * his, that row became what he pointed at (2026-12-12, the pane beside the chat: Pending triage's head
 * left at a reply's end, the over came on Working's head drawn where it stood, and 333 px of room held
 * the card below for good). Pure.
 */
export function hisMove(was: { x: number; y: number } | null, e: { clientX: number; clientY: number }): boolean {
  return !was || was.x !== e.clientX || was.y !== e.clientY;
}

/** The inputs that scroll the rows under a still pointer (somethingUnder's `last` goes with them), and the keys among them. */
const DROP_ON = ['wheel', 'touchmove', 'keydown'] as const;
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta']);
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ']);

/** `then` once the scroll of `box` rests: a frame drawn with it where the frame before had it. A new `watch` starts over. */
export function scrollRests(box: () => HTMLElement | null, then: () => void): { watch: () => void; stop: () => void } {
  let frame = 0;
  const stop = () => { if (frame) cancelAnimationFrame(frame); frame = 0; };
  const look = (at: number | null) => {
    const top = box()?.scrollTop ?? 0;
    if (top !== at) { frame = requestAnimationFrame(() => look(top)); return; }
    frame = 0;
    then();
  };
  return { watch: () => { stop(); if (typeof requestAnimationFrame !== 'undefined') frame = requestAnimationFrame(() => look(null)); }, stop };
}

/**
 * The card of the list `root` he pressed on last, found again under its key when it was drawn anew (readCard `pressed`).
 * His press elsewhere in the list ends it, one outside the list does not; a finger that scrolls presses nothing. Once he
 * scrolled, it is his only while it stands whole in view: past that he reads another.
 */
export function lastPress(root: () => HTMLElement | null, box: () => HTMLElement | null): { card: () => Element | null; watch: () => () => void } {
  type Pressed = { el: Element; key: string | null } | null;
  let now: Pressed = null, before: Pressed = null, scrolled = false;
  const down = (e: Event) => {
    const at = e.target instanceof Element && root()?.contains(e.target) ? e.target : null;
    before = now;
    if (!at) return;
    const el = at.closest(THREAD_CARD_ROWS);
    now = el && { el, key: threadRowKey(el) };
    scrolled = false;
  };
  const cancel = () => { now = before; };
  const scroll = (e: Event) => { if (e.target instanceof Node && box()?.contains(e.target) && (e.type !== 'keydown' || (SCROLL_KEYS.has((e as KeyboardEvent).key) && !isTypingField(e.target as Element)))) scrolled = true; };
  return {
    card: () => {
      const list = root();
      if (!now || !list) return null;
      if (!now.el.isConnected) { const { key } = now, el = [...list.querySelectorAll(THREAD_CARD_ROWS)].find((x) => !x.hasAttribute('data-copy') && threadRowKey(x) === key); if (!el) return null; now.el = el; }
      const r = now.el.getBoundingClientRect(), view = viewOf(list);
      if (r.height > 0 && r.bottom > view.top && r.top < view.bottom && (!scrolled || (r.top >= view.top - 1 && r.bottom <= view.bottom + 1))) return now.el;
      now = null;
      return null;
    },
    watch: () => {
      const on = { capture: true, passive: true };
      window.addEventListener('pointerdown', down, on);
      window.addEventListener('pointercancel', cancel, on);
      for (const t of DROP_ON) window.addEventListener(t, scroll, on);
      return () => {
        window.removeEventListener('pointerdown', down, true);
        window.removeEventListener('pointercancel', cancel, true);
        for (const t of DROP_ON) window.removeEventListener(t, scroll, true);
      };
    },
  };
}

/** The feed's hold runs: threads_feed_stable in force (`stable`) and the list drawn as cards, not as rows (`rows`: the Tree). Pure. */
export const feedHoldOn = (stable: boolean, rows: boolean): boolean => stable && !rows;

/** What the list's root spreads: the order's hold and where he is reading. */
export interface ThreadsHoldHandlers {
  onPointerEnter: (e: PointerEvent<HTMLElement>) => void;
  onPointerMove: (e: PointerEvent<HTMLElement>) => void;
  onPointerLeave: (e: PointerEvent<HTMLElement>) => void;
  onFocus: (e: FocusEvent<HTMLElement>) => void;
  onBlur: (e: FocusEvent<HTMLElement>) => void;
}

/**
 * `feedOf.rows`: the list draws every thread as a row at its own place (the Tree): no card waits behind
 * a dot there. The feed's hold is off for as long, so what arrived while he read the rows waits for
 * nothing when the cards come back: he has seen its row (useFeedHold starts fresh when it comes on
 * again, and nothing waits on a first draw). Off rather than "land all at the switch": a hold that
 * still ran under the rows kept measuring places of cards that are not drawn (2026-12-23 review).
 * `feedOf.never`: nothing new is ever drawn in view above what he looks at, at the very top too (the
 * Time view's conversations: ThreadTimeList.tsx puts them on top and says so with its dot).
 */
export function useThreadsHold<G extends string>(rootRef: RefObject<HTMLElement | null>, open: readonly OrgThread[], groups: Readonly<Record<G, readonly OrgThread[]>> | null, feedOf?: { shown: ReadonlySet<string>; flat: FlatRest; forHim: (t: OrgThread) => boolean; rows?: boolean; never?: boolean; /** One thing fills the pane in a box of its own (the Card view): this box holds nothing. */ alone?: boolean; /** Which order is drawn (kept-order.ts `view`). */ order?: string; stays: ReadonlySet<string> } | null): {
  open: readonly OrgThread[];
  groups: Record<G, OrgThread[]> | null;
  /** The plain list's lists below its open cards, in the order they are drawn (with threads_feed_stable, kept-order.ts). */
  rest: FlatRest | null;
  /** With threads_feed_stable (`feedOf`): the cards waiting at their places and the dots (useFeedHold.ts), and the sections they are in. */
  feed: FeedHold | null;
  sections: FeedSections | null;
  handlers: ThreadsHoldHandlers;
  /** He is at the list: its order is held (the lifted cards hold with it: card-stream.ts useLiftedLive). */
  reading: boolean;
} {
  const stable = !!feedOf;
  const rows = useMemo(() => (stable ? [] : groups ? (Object.values(groups) as OrgThread[][]).flat() : [...open]).map((t) => ({ key: t.id })), [open, groups, stable]);
  const hold = usePointerHold(rows);
  const { shown, flat: given, stays = NO_STAYS } = feedOf ?? {};
  // Each list in the order this visit drew it, a new card entering by the true order (kept-order.ts).
  const lists = useMemo((): Readonly<Record<string, readonly OrgThread[]>> => groups ?? { open, hidden: given?.hidden ?? [], snoozed: given?.snoozed ?? [], closed: given?.closed ?? [] }, [groups, open, given?.hidden, given?.snoozed, given?.closed]);
  // Where the pointer is over the list, and the card it was last over: a new card under it is a new
  // card he reads, picked again at once (no scroll or commit would pick it).
  const pointer = useRef<{ x: number; y: number } | null>(null);
  // Where a card goes after his own act is his doing: his words or his Acknowledge on the thread since it came into the
  // section it is drawn in (sent-on.ts), a stay that held it there and let it go (his Clear all), or a write of this page's
  // a moment ago that leaves neither (ownMove).
  const entered = useRef<ReadonlyMap<string, Entered<OrgThread>>>(new Map());
  const goesNow = useRef((t: OrgThread): boolean => { const e = entered.current.get(t.id); return !!e && (e.stayed || sentOnSince(e.row, t)); }).current;
  // One closed or put aside left the open cards: another task's write of that is a stay (gone-stay.ts), his own on another screen takes it away.
  const inside = useRef((moved: readonly OrgThread[]): ReadonlySet<string> => {
    const open = moved.filter((t) => !t.closed && !snoozedNow(t, Date.now()) && !ownMove(t.id, undefined, t.letter?.id) && !goesNow(t));
    const there = open.length ? cardsHeIsIn(rootRef.current, pointer.current) : null;
    return new Set(there ? open.filter((t) => there.has(t.id)).map((t) => t.id) : []);
  }).current;
  // The one rule of this list, read by its order, its feed and its keeper alike.
  const top = useShowsNewAtTop(stable, rootRef);
  const kept = useKeptOrder(stable, lists, inside, feedOf?.order, useLightCard() ? justBack : undefined);
  useLayoutEffect(() => { entered.current = stable ? enteredIn(kept, entered.current, stays) : new Map(); }, [stable, kept, stays]);
  const keptOpen = groups ? open : kept.open!;
  const flat = useMemo(() => (given && !groups ? { ...given, hidden: kept.hidden!, snoozed: kept.snoozed!, closed: kept.closed! } : given), [given, groups, kept]);
  const sections = useMemo(() => (shown && flat ? feedSections(keptOpen, groups ? kept : null, shown, { hidden: flat.hidden, snoozed: flat.snoozed, closed: flat.closed, folds: { hidden: { open: flat.folds.hidden.open }, snoozed: { open: flat.folds.snoozed.open }, closed: { open: flat.folds.closed.open } } }) : null), [keptOpen, groups, kept, shown, flat?.hidden, flat?.snoozed, flat?.closed, flat?.folds.hidden.open, flat?.folds.snoozed.open, flat?.folds.closed.open]);
  const feedOn = feedHoldOn(stable, !!feedOf?.rows);
  const feed = useFeedHold(feedOn, rootRef, sections, feedOf?.forHim ?? NO_FOR_HIM, top.free, goesNow);
  const held = useMemo(() => {
    if (stable) return { open: keptOpen, groups: (groups ? kept : null) as Record<G, OrgThread[]> | null };
    const at = new Map(hold.shown.map((r, i) => [r.key, i]));
    return {
      open: inHeldOrder(open, at),
      groups: groups ? Object.fromEntries(Object.entries(groups).map(([g, list]) => [g, inHeldOrder(list as readonly OrgThread[], at)])) as Record<G, OrgThread[]> : null,
    };
  }, [hold.shown, open, groups, stable, keptOpen, kept]);
  // The box is found from the list's own root each commit, before the anchor reads it (effects run in order).
  const boxRef = useRef<HTMLElement | null>(null);
  const rootSeen = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (rootSeen.current === rootRef.current && boxRef.current?.isConnected) return;
    rootSeen.current = rootRef.current;
    boxRef.current = scrollBoxOf(rootRef.current);
  });
  // What he reads moved by itself: said with its cause (utils/still-watch.ts). Moves nothing.
  const still = useRef<{ box: HTMLElement | null; stop: () => void }>({ box: null, stop: () => {} }).current;
  useEffect(() => {
    if (boxRef.current === still.box) return;
    still.stop();
    still.box = boxRef.current;
    still.stop = still.box ? watchStill(still.box, { name: 'threads', of: feedOf?.order ?? '', rows: () => rootRef.current?.querySelectorAll(THREAD_CARD_ROWS) ?? [], follows: () => insideAwayHome(rootRef.current), on: () => readCard(rootRef.current, pointer.current, document, moved.current, press.card()) }) : () => {};
  });
  useEffect(() => () => { still.stop(); still.box = null; still.stop = () => {}; }, [still]);
  const over = useRef<Element | null>(null);
  // He moved the pointer since the focus came or his last key (readCard): picked again at each change.
  const moved = useRef(false);
  // What was under the pointer at his last move (somethingUnder's `last`).
  const hit = useRef<Element | null>(null);
  const repick = () => boxRef.current?.dispatchEvent(new Event(SCROLL_REPICK_EVENT));
  const press = useRef(lastPress(() => rootRef.current, () => boxRef.current)).current;
  useEffect(() => press.watch(), [press]);
  // A scroll by the wheel, a finger or a key moves the rows under a still pointer, and an engine may
  // send no move after it (2026-12-05 review: WebKit not shown either way): what was under it at his
  // last move says nothing then: the layout answers till the scroll rests, and then what it left under
  // the pointer does, as after a move. Asked of the layout only once a card had gone, the pointer rested past the
  // last row and the card he read slid up 594 px (2026-12-30: he had scrolled, and closed the card above it on another screen).
  useEffect(() => {
    let left: Element | null = null;
    const rest = scrollRests(() => boxRef.current, () => {
      const el = pointer.current && document.elementFromPoint(pointer.current.x, pointer.current.y);
      if (el && rootRef.current?.contains(el)) left = hit.current ??= el;
    });
    // It went on (a smooth scroll starts a frame or two after its key): asked again as that rests.
    const goesOn = (e: Event) => { if (left && hit.current === left && e.target === boxRef.current) { left = hit.current = null; rest.watch(); } };
    const drop = (e: Event) => {
      if (e.type !== 'keydown' || SCROLL_KEYS.has((e as KeyboardEvent).key)) hit.current = null;
      if (hit.current === null) rest.watch();
      // By the keyboard again: what has the focus is where he is, before what this key does is drawn.
      if (e.type === 'keydown' && moved.current && !MODIFIERS.has((e as KeyboardEvent).key) && rootRef.current?.contains(document.activeElement)) { moved.current = false; repick(); }
    };
    for (const t of DROP_ON) window.addEventListener(t, drop, { capture: true, passive: true });
    window.addEventListener('scroll', goesOn, { capture: true, passive: true });
    return () => { rest.stop(); window.removeEventListener('scroll', goesOn, true); for (const t of DROP_ON) window.removeEventListener(t, drop, true); };
  }, []);
  // A card folded by its × (or opened by Show) is drawn again in its own group: still his row.
  // A card he reads, cut by the list's top edge, holds the part of it he looks at (2026-12-13): THREAD_CARD_PARTS.
  // With `stable` the keeper asks the list's one rule (shows-new-at-top.ts, which the feed reads too)
  // whether a card that entered above the row it holds is let in: the rule answers no, so it holds
  // through every change above, a card entering as a change of size.
  const topFree = feedOf?.never ? undefined : top.free;
  useScrollAnchor(boxRef, THREAD_CARD_ROWS, !!feedOf?.alone, () => readCard(rootRef.current, pointer.current, document, moved.current, press.card()), threadRowKey, () => somethingUnder(rootRef.current, pointer.current, document, hit.current), stable, THREAD_CARD_PARTS, topFree, stable ? THREAD_GROUP_HEADS : undefined, () => viewOf(rootRef.current!));
  useHeldInWindow(boxRef, useKeysBelow());
  // A focus that dropped to the page (its card left: no blur is sent) holds the order no longer.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (rootRef.current && (!active || active === document.body)) hold.onBlur({ currentTarget: rootRef.current, relatedTarget: null });
  });
  // Where the pointer is and what is under it, from his moves only (hisMove): the one writer of both.
  const pointAt = (e: PointerEvent<HTMLElement>): boolean => {
    if (!hisMove(pointer.current, e)) return false;
    pointer.current = { x: e.clientX, y: e.clientY };
    if (!moved.current) { moved.current = true; repick(); }
    hit.current = e.target instanceof Element ? e.target : null;
    return true;
  };
  const handlers: ThreadsHoldHandlers = {
    onPointerEnter: (e) => { if (!pointAt(e)) return; hold.onPointerEnter(); repick(); },
    onPointerMove: (e) => {
      if (!pointAt(e)) return;
      const card = e.target instanceof Element ? e.target.closest(THREAD_CARD_ROWS) : null;
      if (card !== over.current) { over.current = card; repick(); }
    },
    onPointerLeave: (e) => { pointer.current = null; over.current = null; hit.current = null; hold.onPointerLeave(e); repick(); },
    onFocus: (e) => { moved.current = false; if (!focusReads(e.target instanceof Element ? e.target : null)) return; hold.onFocus(); repick(); },
    // The focus went to a key of the list he clicked, which says nothing of where he reads: the card he
    // typed in is let go for the one under his pointer, or what grew under his press moved that one
    // (2026-12-23: he typed in one card, pressed Reply in the card above it, and it went up by the field's
    // height). By the keyboard, with no pointer in the list, the hold stays: a key he tabs to is no
    // :focus-visible yet as this comes, and onFocus picks its card next.
    onBlur: (e) => {
      hold.onBlur(e);
      const to = e.relatedTarget instanceof Element && e.currentTarget.contains(e.relatedTarget) ? e.relatedTarget : null;
      if (!to || (pointer.current && !focusReads(to))) repick();
    },
  };
  return { ...held, rest: flat ?? null, feed: feedOn ? feed : null, sections, handlers, reading: hold.holding };
}
