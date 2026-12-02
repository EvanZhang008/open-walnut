/**
 * "Show me this thread": a click on a chat message's thread line (sessions/reply-thread-line.tsx)
 * asks the node's Threads to bring that thread into view and mark it a moment. Every view of that
 * node's threads takes the ask once when it shows (OrgThreads, the thread on show above the chat:
 * TopThread), whether it is already on screen or opens right after the click (the Org page's side
 * bar, a task's Threads beside its chat, another node). Kept a short while, so a view that mounts
 * after the click still takes it; once a view took it, only a moment more.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

const ASK_MS = 30_000;
/** After a view took the ask: how long one that opens because of the click may still take it. */
const TAKEN_MS = 3_000;
const asks = new Map<string, { thread: string; at: number; seq: number; until: number }>();
const listeners = new Set<() => void>();
let tick = 0;

/**
 * The one destination marked now (2026-12-02 review: two jumps in a row left two outlines). Every
 * jump starts a new one: a thread line's ask (askThreadFocus), a parent card's jump (markDestination);
 * the mark of the one before goes at once, in every view (useFocusedThread drops its own).
 */
let destination = 0;
const destinationListeners = new Set<() => void>();
let marked: HTMLElement | null = null;
let markTimer: number | undefined;

function unmark(): void {
  if (marked) { delete marked.dataset.focused; marked.classList.remove('is-focused'); marked = null; }
  if (markTimer !== undefined) { window.clearTimeout(markTimer); markTimer = undefined; }
}

function nextDestination(): void {
  destination += 1;
  unmark();
  for (const l of destinationListeners) l();
}

/** Mark one element as the destination of a jump a moment (FOCUS_MARK_MS), clearing every mark before it. */
export function markDestination(el: HTMLElement): void {
  nextDestination();
  marked = el;
  el.dataset.focused = 'true';
  el.classList.add('is-focused');
  markTimer = window.setTimeout(unmark, FOCUS_MARK_MS);
}

function useDestination(): number {
  return useSyncExternalStore(
    (l) => { destinationListeners.add(l); return () => { destinationListeners.delete(l); }; },
    () => destination,
  );
}

export function askThreadFocus(node: string, thread: string, now = Date.now()): void {
  nextDestination();
  tick += 1;
  asks.set(node, { thread, at: now, seq: tick, until: now + ASK_MS });
  for (const l of listeners) l();
}

/** Changes with every new ask, so a view on screen looks again. */
export function useThreadFocusTick(): number {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => tick,
  );
}

/** The ask on this node, if any (still kept), without taking it. */
function askOf(node: string | undefined, now = Date.now()): { thread: string; seq: number } | null {
  const ask = node ? asks.get(node) : undefined;
  if (!ask) return null;
  if (now >= ask.until) { asks.delete(node!); return null; }
  return ask;
}

/** The thread asked for on this node, if any (still kept). */
export function threadFocusAsk(node: string | undefined, now = Date.now()): string | null {
  return askOf(node, now)?.thread ?? null;
}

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

/** How long a card a thread line opened stays marked. */
export const FOCUS_MARK_MS = 2_400;
/** How long a card brought into view is kept at the top while the pane settles. */
const SETTLE_MS = 1_200;
/** The space above the card's top. */
const HEAD_GAP = 8;
/** Him scrolling or acting himself: the card is no longer held in place. */
const HIS_INPUT = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

/**
 * Bring a card's top into view (2026-11-21, a review on his data: Show all scrolled to the middle
 * of a long card, and once, from a deeply scrolled Archived, the card ended above the view). A long
 * card's start is what he reads first, so it aligns at its start, never its centre, and at once: a
 * smooth scroll lands wrong when a fold opening or the cards' words move the layout under it.
 * While the pane settles (SETTLE_MS) every change of its size aligns it again, until he scrolls or
 * acts himself. Returns the stop.
 */
export function scrollCardToTop(root: HTMLElement, id: string): () => void {
  // Its own group's card, never its one-line copy in Watching (drawn first).
  return scrollToTop(root, `[data-thread-id="${CSS.escape(id)}"]:not([data-copy])`);
}

/** The same for any element of the list (a parent card, thread-layers-context.ts jumpToParent): the first match of `selector` in `root`. */
export function scrollToTop(root: HTMLElement, selector: string): () => void {
  let card: HTMLElement | null = null;
  const align = () => {
    card = root.querySelector<HTMLElement>(selector);
    if (!card) return;
    card.style.scrollMarginTop = `${HEAD_GAP}px`;
    card.scrollIntoView?.({ block: 'start', behavior: 'auto' });
  };
  let raf = requestAnimationFrame(() => { raf = requestAnimationFrame(align); });
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => align());
  ro?.observe(root);
  const stop = () => {
    cancelAnimationFrame(raf); ro?.disconnect(); window.clearTimeout(settle);
    if (card) card.style.scrollMarginTop = '';
    for (const e of HIS_INPUT) window.removeEventListener(e, stop, true);
  };
  const settle = window.setTimeout(stop, SETTLE_MS);
  for (const e of HIS_INPUT) window.addEventListener(e, stop, { capture: true, passive: true });
  return stop;
}

/**
 * A view's side of an ask (OrgThreads, TopThread): once its list holds the asked thread, `reveal`
 * makes it show (its section opens, the top steps to it), the card's top scrolls into view inside
 * `root` (scrollCardToTop), and the id it returns marks it a moment. Each view takes one ask once.
 */
export function useFocusedThread<T extends { id: string }>(node: string | undefined, list: readonly T[] | null, root: RefObject<HTMLElement | null>, reveal: (t: T) => void): string | null {
  const askTick = useThreadFocusTick();
  const dest = useDestination();
  const [focused, setFocused] = useState<{ id: string; seq: number; dest: number } | null>(null);
  const handled = useRef(0);
  useEffect(() => {
    const ask = askOf(node);
    if (!node || !ask || !list || ask.seq <= handled.current) return;
    // A list read before the thread was there keeps the ask for the next read.
    const t = list.find((x) => x.id === ask.thread);
    if (!t) return;
    handled.current = ask.seq;
    takeThreadFocus(node, ask.thread);
    reveal(t);
    setFocused({ id: ask.thread, seq: ask.seq, dest: destination });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per ask, on the list as it is then
  }, [askTick, node, list]);
  // A later jump (another thread, a parent card) takes the mark: this one goes at once. Read from
  // the state as it is when the update runs, never from this render's: an ask this view took in
  // the same commit (the effect above) has already put its own mark there, and clearing by the
  // render's older one took the new mark with it (2026-12-02: a second jump in this view within
  // FOCUS_MARK_MS of the first left no card marked).
  useEffect(() => { setFocused((f) => (f && dest > f.dest ? null : f)); }, [dest]);
  useEffect(() => {
    if (!focused) return;
    const el = root.current;
    const stop = el ? scrollCardToTop(el, focused.id) : undefined;
    const done = window.setTimeout(() => setFocused(null), FOCUS_MARK_MS);
    return () => { stop?.(); window.clearTimeout(done); };
  }, [focused, root]);
  return focused?.id ?? null;
}
