/**
 * "Show me this thread": a click on a chat message's thread line (sessions/reply-thread-line.tsx)
 * asks the node's Threads to bring that thread into view and mark it a moment. Every view of that
 * node's threads takes the ask once when it shows (OrgThreads, the thread on show above the chat:
 * TopThread), whether it is already on screen or opens right after the click (the Org page's side
 * bar, a task's Threads beside its chat, another node). Kept a short while, so a view that mounts
 * after the click still takes it; once a view took it, only a moment more.
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { SCROLL_JUMP_EVENT } from '@/hooks/scroll-anchor';
import { jumpTo, scrollerOf, untilHisInput } from '@/hooks/scroll-jump';
import { viewOf } from '@/utils/clip-ancestors';
import { insideAwayHome } from '@/utils/home-away';
import { askedBesideIn, decisionPastEnd, forHimIn, forHimPastEnd } from './land-on-decision';
import { namesNow, type OrgThreadsState } from './org-threads-state';
import { barPinnedPx } from './thread-list-bar-model';
import { LIST_BAR, STAND_IN, barEndOf, listBarOf } from './thread-list-read';

export { LIST_BAR, barEndOf, listBarOf };

const ASK_MS = 30_000;
/** After a view took the ask: how long one that opens because of the click may still take it. */
const TAKEN_MS = 3_000;
/**
 * `owner`: the task below whose record of the thread is asked for (its card carries data-owner): a
 * thread moved down there keeps a closed pointer here with the same id, so the id alone can pick the
 * pointer (the Tree's row of a task below names it, thread-cards-tree.tsx).
 */
export interface FocusAt {
  owner?: string;
  /** He pressed the thread itself in the chat: the one row above it opens its card (TopThread), where a name alone would change. */
  open?: true;
  /** He was told of a question the thread keeps open beside its own decision (TopThread): that one comes up, never the decision he had before him. */
  beside?: true;
}
const asks = new Map<string, { thread: string; at: number; seq: number; until: number; where: FocusAt }>();
const listeners = new Set<() => void>();
let tick = 0;

/**
 * The one destination marked now (2026-12-02 review: two jumps in a row left two outlines). Every
 * jump starts a new one (a thread line's ask, a card's parent button: askThreadFocus); the mark of
 * the one before goes at once, in every view (useFocusedThread drops its own).
 */
let destination = 0;
const destinationListeners = new Set<() => void>();

function nextDestination(): void {
  destination += 1;
  for (const l of destinationListeners) l();
}

function useDestination(): number {
  return useSyncExternalStore(
    (l) => { destinationListeners.add(l); return () => { destinationListeners.delete(l); }; },
    () => destination,
  );
}

export function askThreadFocus(node: string, thread: string, where: FocusAt = {}, now = Date.now()): void {
  nextDestination();
  tick += 1;
  asks.set(node, { thread, at: now, seq: tick, until: now + ASK_MS, where });
  for (const l of listeners) l();
}

/**
 * The ask kept on this node (a chat's thread line, a card's parent link, the top card's "read
 * whole"; never the search's own, whose hits of other agents open where they are kept), by its
 * number, else 0: the found cards over the list give way to it, so the card it asked for shows
 * (useThreadsViewSearch.ts).
 */
export function outsideAskSeq(node: string | undefined, now = Date.now()): number {
  return askOf(node, now)?.seq ?? 0;
}

/** Changes with every new ask, so a view on screen looks again. */
export function useThreadFocusTick(): number {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => tick,
  );
}

/** The ask on this node, if any (still kept), without taking it. */
function askOf(node: string | undefined, now = Date.now()): { thread: string; seq: number; where: FocusAt } | null {
  const ask = node ? asks.get(node) : undefined;
  if (!ask) return null;
  if (now >= ask.until) { asks.delete(node!); return null; }
  return ask;
}

/** The thread asked for on this node, if any (still kept). */
export function threadFocusAsk(node: string | undefined, now = Date.now()): string | null {
  return askOf(node, now)?.thread ?? null;
}

/**
 * The thread last asked for on this node while the calling view stands: its list names it (useOrgThreads `asked`), so a
 * card closed past its week, which no list holds, is there for the jump, as every other card is. Its place ends with the
 * next ask, or with the view.
 */
export function useThreadAsked(node: string | undefined): string | null {
  useThreadFocusTick();
  const last = useRef<{ node: string; id: string } | null>(null), id = threadFocusAsk(node);
  if (node && id) last.current = { node, id };
  const was = last.current;
  return was && was.node === node ? was.id : null;
}

/** He went to another view by his own press since: the ask places nothing any more. */
export function endThreadFocus(node: string | undefined): void { if (node) asks.delete(node); }

/** A view took the ask: it is kept only a moment more, for a view the click is opening. */
export function takeThreadFocus(node: string, thread: string, now = Date.now()): void {
  const ask = asks.get(node);
  if (ask?.thread === thread) ask.until = Math.min(ask.until, now + TAKEN_MS);
}

/** The threads each node's chat shows on its top now (TopThread, not hidden): a line about one of them steps the top to it. */
const atTop = new Map<string, ReadonlySet<string>>();

export function setTopThreads(node: string, ids: readonly string[] | null): void {
  if (ids?.length) atTop.set(node, new Set(ids)); else atTop.delete(node);
}

export function topShows(node: string, thread: string): boolean {
  return !!atTop.get(node)?.has(thread);
}

/** How long a card a thread line opened stays marked, from when the card is on the page. */
export const FOCUS_MARK_MS = 2_400;
/** How often a mark whose card is not drawn yet looks for it. */
const CARD_POLL_MS = 100;
/** How long a card brought into view is kept at the top while the pane settles. */
const SETTLE_MS = 1_200;
/** Kept longer while the list still draws its cards (cards-soon.tsx), at most this long. */
const FILLING_MAX_MS = 10_000;
/** The space above the card's top. */
export const HEAD_GAP = 8;
/**
 * A card's head, to give it the focus from a file that draws no card. Unquoted: the card-file guards
 * (thread-origin, thread-badge) read the quoted test id as a file that draws one.
 */
export const CARD_HEAD = '[data-testid=org-thread-head]';
/** On the one conversation of a thread that a jump to the thread goes to, where each is an item of its own (ThreadTimeList.tsx). */
export const THREAD_ITEM = 'data-thread-item';
/** What of the view that row covers once the list is scrolled: the lines of it that stay (thread-list-bar-model.ts barStays). */
const barRoomOf = (root: Element): number => { const bar = listBarOf(root); return (bar && barPinnedPx(bar)) || 0; };
/** The room a row brought to the top of the list `root` keeps above itself: the gap, below the bar row the list keeps there (whatever that row holds). */
export const headRoomOf = (root: Element): number => HEAD_GAP + barRoomOf(root);

/**
 * Bring a card's top into view, also from a deeply scrolled list, where the card could otherwise
 * end above the view. A long card's start is what the user reads first, so it aligns at its start,
 * never its centre, and at once: a
 * smooth scroll lands wrong when a fold opening or the cards' words move the layout under it.
 * While the pane settles (SETTLE_MS) every change of its size aligns it again, until the user scrolls
 * or acts: the input that ends the list keeper's hold of the card ends this too, one rule
 * (untilHisInput), so a resize after the user moved onto another card never puts the hold back on
 * this one. A list that still draws its cards a few a frame (cards-soon.tsx) keeps
 * it longer, until no card is left a title: the titles below a card deep in the list are short, so
 * the first jump can stop short of the top, and it is the cards drawing that make the room
 * (2026-12-11, WebKit on a slow machine: a fill longer than SETTLE_MS left the card 640 px down).
 * Returns the stop. `ownTop`: a card waiting on his decision too starts at its own top (the sweep: its Enter
 * acknowledges what he read on the way down, so he starts above it), not at the decision (scrollToTop).
 */
export function scrollCardToTop(root: HTMLElement, id: string, ownTop = false): () => void {
  return scrollToTop(root, cardOfStop(id), ownTop);
}

/** How much of a card's end shows below the bar at least, where the view's own bottom room would leave it under the bar. */
const END_ROOM = 48;

/**
 * `el`'s top to the top of the view of the list `root`, just below the bar row the list keeps there
 * (headRoomOf, read now: the row can hold the sweep's lines too). The ONE write that brings a row of
 * the list under the bar (a card asked for: scrollToTop; the Organize panel: ThreadOrganizeRun.tsx).
 * `over`: the room kept above it, when more than the bar stays there (a card's pinned head).
 * His own act, so the list's keepers are told (jumpTo); returns whether they were. The row keeps the
 * scroll margin until its caller takes it off.
 */
export function bringUnderBar(root: Element, el: HTMLElement, over = headRoomOf(root)): boolean {
  el.style.scrollMarginTop = `${over}px`;
  return jumpTo(el, { block: 'start', behavior: 'auto' });
}

/**
 * Where `el` stands in the view of the list `root`, below its bar row: `top`, its start shows there
 * with some of what follows (END_ROOM); `any`, some part of it shows. A row whose start shows is
 * never moved: what he reads stays where it is.
 */
export function shownUnderBar(root: Element, el: Element): { top: boolean; any: boolean } {
  const view = viewOf(el);
  const from = Math.max(view.top, barEndOf(root) ?? view.top);
  const r = el.getBoundingClientRect();
  return { top: r.top >= from - 0.5 && r.top + Math.min(END_ROOM, r.height) <= view.bottom + 0.5, any: r.bottom > from && r.top < view.bottom };
}

/**
 * The card of thread `id` in `root` with its bottom at the bottom of the view: once, nothing held
 * after. Room the list keeps at its bottom (a sticky row's scroll padding) can leave a short view's
 * card still under the bar (`floor`, its bottom): then its end comes to just below the bar.
 */
export function scrollCardEndIntoView(root: HTMLElement, id: string, floor?: number): void {
  const card = root.querySelector<HTMLElement>(cardOfStop(id));
  if (!card) return;
  jumpTo(card, { block: 'end', behavior: 'auto' });
  if (floor === undefined) return;
  const room = Math.min(END_ROOM, (viewOf(card).bottom - floor) / 2);
  const short = floor + room - card.getBoundingClientRect().bottom;
  if (short <= 0) return;
  // The same jump with the card's bottom margin taken in by what it fell short: its end just below the bar.
  card.style.scrollMarginBottom = `${-short}px`;
  jumpTo(card, { block: 'end', behavior: 'auto' });
  card.style.scrollMarginBottom = '';
}

/** A thread's own group's card, never its one-line copy in Watching (drawn first). */
const cardOfThread = (id: string, owner?: string) => `[data-thread-id="${CSS.escape(id)}"]${owner ? `[data-owner="${CSS.escape(owner)}"]` : ''}:not([data-copy], .thread-time-item:not([${THREAD_ITEM}]))`;
/** The same, or an item of Time by conversation by its own id (thread-sweep-frame.tsx stopIdOf). */
const cardOfStop = (id: string) => `${cardOfThread(id)}, .thread-time-item[data-group="${CSS.escape(id)}"]`;
/** The task below a record of the list is from (a thread popped up here), if any. */
const ownerOf = (x: { id: string }): string | undefined => (x as { owner?: { task_id?: string } }).owner?.task_id;

/** The record of `list` an ask is for: the first with its id, of the task below it names when it names one. Pure. */
export function recordAsked<T extends { id: string }>(list: readonly T[], thread: string, where: FocusAt): T | undefined {
  return list.find((x) => x.id === thread && (!where.owner || ownerOf(x) === where.owner));
}

/**
 * A writer that takes its place again while the pane `root` settles, the ONE rule for it (a card
 * brought to the top: scrollToTop; a view's saved place: thread-cards-tree.tsx): `align` runs two
 * frames on and at every change of size of `root` (and of `also`), until his input (untilHisInput:
 * the input that ends the list keeper's hold ends this too), until SETTLE_MS passed with no card of
 * `root` left a title (cards-soon.tsx), or FILLING_MAX_MS at most. So it never writes a scroll long
 * after, under what he reads then. `align` is handed the watch of his input (its `restart`, for the
 * writer's first jump). Returns the stop; `ended` runs once, however it ends. `align` runs inside
 * the observer's delivery and writes a scroll and a card's scroll margin; telling a box's keeper
 * there lets it give back the room it kept in that box (its padding), so a writer tells it only
 * right before a write that moves the box. `waits`: what he reads has not had its place yet, so this input of his (none: any)
 * is no choice of another one; `align` runs once more as it is drawn, and that input ends it then. A jump of his to something in
 * `root` (a chat's thread line: jumpTo) is one, and ends it at once.
 */
export function whileSettling(root: HTMLElement, align: (his: { restart: () => void }) => void, ended?: () => void, also: readonly Element[] = [], waits?: (e?: Event) => boolean): () => void {
  let over = false, acted = false;
  const his = untilHisInput((e) => (waits?.(e) ? (acted = true) : stop())), jumped = () => stop();
  if (waits) root.addEventListener(SCROLL_JUMP_EVENT, jumped);
  const step = () => { align(his); if (acted && !waits!()) stop(); };
  let raf = requestAnimationFrame(() => { raf = requestAnimationFrame(step); });
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(step);
  ro?.observe(root);
  for (const el of also) ro?.observe(el);
  const stop = () => {
    if (over) return;
    over = true;
    cancelAnimationFrame(raf); ro?.disconnect(); window.clearTimeout(settle);
    his.stop(); root.removeEventListener(SCROLL_JUMP_EVENT, jumped);
    ended?.();
  };
  const from = Date.now();
  const ends = () => {
    if (root.isConnected && root.querySelector(STAND_IN) && Date.now() - from < FILLING_MAX_MS) { settle = window.setTimeout(ends, 200); return; }
    stop();
  };
  let settle = window.setTimeout(ends, SETTLE_MS);
  return stop;
}

/**
 * The first match of `find` in `root` (or what it returns) to the top of the view below the bar, held there while the
 * list settles (whileSettling). A card waiting on a decision with old messages over it starts at the decision, its
 * name pinned above: started at its top, it would show the old messages and leave the question past the view's end.
 * A card of Requests starts at the first message that waits for the user, the sweep's too (forHimPastEnd).
 */
function scrollToTop(root: HTMLElement, find: string | (() => HTMLElement | null), ownTop = false, beside = false): () => void {
  const moved = new Set<HTMLElement>();
  let first = true;
  return whileSettling(root, (his) => {
    const card = typeof find === 'string' ? root.querySelector<HTMLElement>(find) : find();
    if (!card) return;
    const bar = barRoomOf(root), view = viewOf(card), list = scrollerOf(card);
    const pad = list ? parseFloat(getComputedStyle(list).scrollPaddingTop) || 0 : 0;
    const room = view.bottom - view.top - pad - bar - HEAD_GAP;
    const told = beside ? askedBesideIn(card) : null;
    const at = told ? forHimPastEnd(card, room, told) : forHimPastEnd(card, room) ?? (ownTop ? null : decisionPastEnd(card, room));
    moved.add(at?.decision ?? card);
    // Below a bar the list keeps at its top (ThreadListBar.tsx): the card's top is never under it.
    // His own act: the list's keeper holds this card from here, never the row under a still pointer.
    // Where the pointer rests is read from the first jump that told it, as the keeper reads it.
    if ((at ? bringUnderBar(root, at.decision, bar + at.head + HEAD_GAP) : bringUnderBar(root, card)) && first) { first = false; his.restart(); }
  }, () => { for (const el of moved) el.style.scrollMarginTop = ''; });
}

let toHim: (() => void) | null = null;
/**
 * A press on a card's "Needs you" word: the first message on it that waits for him comes up, under the names pinned over it.
 * False: it is in sight already, or the card says none by itself, so the press is the head's own.
 */
export function goToHim(card: HTMLElement | null | undefined): boolean {
  const root = card?.parentElement, el = card && forHimIn(card);
  if (!card || !root || !el) return false;
  const view = viewOf(el), at = el.getBoundingClientRect(), over = card.querySelector<HTMLElement>(CARD_HEAD)?.getBoundingClientRect().bottom ?? view.top;
  if (at.top >= Math.max(view.top, over) - 1 && at.top + Math.min(END_ROOM, at.height) <= view.bottom) return false;
  toHim?.();
  toHim = scrollToTop(root, () => (card.isConnected ? card : null));
  return true;
}

/**
 * A view's side of an ask (OrgThreads, TopThread): once its list holds the asked
 * thread, `reveal` makes it show (its section opens, the top steps to it), the card's top scrolls into view inside `root` (scrollCardToTop; `target`, the
 * selector of what to bring up instead, for a view that has a closer place for the ask), and the id
 * it returns marks it a moment. Each view takes one ask once. `went`: the asked card was merged into another, which is
 * the one brought up (useOrgThreads).
 */
export function useFocusedThread<T extends { id: string }>(node: string | undefined, list: readonly T[] | null, root: RefObject<HTMLElement | null>, reveal: (t: T, where: FocusAt) => void, target?: (id: string, where: FocusAt) => string | null, went?: OrgThreadsState['went']): string | null {
  const askTick = useThreadFocusTick();
  const dest = useDestination();
  const [focused, setFocused] = useState<{ id: string; seq: number; dest: number; where: FocusAt } | null>(null);
  // The ask whose mark is over: the mark goes after FOCUS_MARK_MS, the card's hold at the top does
  // not (it ends on his input, a later jump, or once the list is drawn: scrollToTop).
  const [unmarked, setUnmarked] = useState(0);
  const handled = useRef(0);
  const targetOf = useRef(target);
  targetOf.current = target;
  // Before the paint: the frame that first shows the view shows the asked card as a card, marked,
  // and its jump begun. Taken after it, a list that came back for the card (cards-soon.tsx reopen)
  // showed a frame of titles first, and any list the card unmarked and out of view (2026-12-22).
  useLayoutEffect(() => {
    const ask = askOf(node);
    if (!node || !ask || !list || ask.seq <= handled.current) return;
    // A list read before the thread was there keeps the ask for the next read.
    const t = recordAsked(list, namesNow({ went }, ask.thread), ask.where);
    if (!t) return;
    handled.current = ask.seq;
    // A view kept on Home while another page shows brings the card up for when Home is back, and
    // leaves the ask its full life: taking it there cut that to TAKEN_MS, and the view that opens for
    // it (the Org page's side panel, its chat still loading) found it gone and marked no card.
    if (!insideAwayHome(root.current)) takeThreadFocus(node, ask.thread);
    reveal(t, ask.where);
    setFocused({ id: t.id, seq: ask.seq, dest: destination, where: ask.where });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per ask, on the list as it is then
  }, [askTick, node, list, went]);
  // A later jump (another thread, a parent card) takes the mark: this one goes at once. Read from
  // the state as it is when the update runs, never from this render's: an ask this view took in
  // the same commit (the effect above) has already put its own mark there, and clearing by the
  // render's older one took the new mark with it (2026-12-02: a second jump in this view within
  // FOCUS_MARK_MS of the first left no card marked).
  useEffect(() => { setFocused((f) => (f && dest > f.dest ? null : f)); }, [dest]);
  useEffect(() => {
    if (!focused) return;
    const el = root.current;
    const stop = el ? scrollToTop(el, targetOf.current?.(focused.id, focused.where) ?? cardOfThread(focused.id, focused.where.owner), false, focused.where.beside) : undefined;
    return () => { stop?.(); };
  }, [focused, root]);
  // The mark's moment starts once its card is on the page, never at the ask: a list that holds the
  // thread can still draw its stand-in a while (cards-soon.tsx), or the view open behind a task that
  // is opening, and a mark that ran out before the card came was never seen (2026-12-15, a link to
  // another task's thread in another engine: the card opened unmarked). Waited for at most FILLING_MAX_MS.
  useEffect(() => {
    if (!focused) return;
    const el = root.current;
    const sel = targetOf.current?.(focused.id, focused.where) ?? `${cardOfThread(focused.id, focused.where.owner)}:not(${STAND_IN})`;
    const from = Date.now();
    let done = 0;
    const start = () => {
      if (el && !el.querySelector(sel) && Date.now() - from < FILLING_MAX_MS) { done = window.setTimeout(start, CARD_POLL_MS); return; }
      done = window.setTimeout(() => setUnmarked(focused.seq), FOCUS_MARK_MS);
    };
    start();
    return () => window.clearTimeout(done);
  }, [focused, root]);
  return focused && focused.seq !== unmarked ? focused.id : null;
}
