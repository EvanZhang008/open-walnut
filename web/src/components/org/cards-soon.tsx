/**
 * A Threads list draws its first cards in the frame of the click that opened it, and the rest
 * a few at a time in the frames after (2026-12-11, the user: "every click almost need like 1s",
 * "show what every u can show"). Opening a task's Threads view took 500 to 1,600 ms to its first
 * frame in the Mac app (view-open:threads, 27 opens in three days): every card of the list, each
 * with its replies and its reply boxes, was made, styled and laid out before anything showed.
 *
 * Every card of one list takes a place, by its own key, in the order it is first drawn (the
 * list's order). When cards come with none being drawn (the list opens, a folded group opens),
 * the first FIRST of them draw at once, and after the first paint PER_FRAME more each frame until
 * all have. A card not drawn yet draws a light stand-in its list gives (its title, who asked), so
 * the list shows every thread from the first frame. A card that must draw at once (a Watching copy,
 * a merged record's line) takes no place; a card a link asked for draws at once in its place, with
 * the cards after it. A card keeps its place when
 * it is drawn again (StrictMode, a move to another group), and a drawn card stays drawn. A list
 * outside a CardsSoon (a card above the chat) draws everything at once.
 *
 * A list that comes back (thread-cards-tree.tsx: its Tree stood in its place) comes back AT one card
 * (`reopen`): the card a row or a link asked for, or by the switch the card he left at (left at its
 * very start, it comes back as a new list: its first cards). That card and
 * the cards after it draw at once, as for any link, and every other card a few a frame, the ones on
 * screen first. Not its first cards: he is taken to that card, and each card made in the frame of his
 * press is time he waits. Its cards left the page with the list, and "a drawn card stays drawn" made
 * every one of them again in the one commit that brought the list back (2026-12-22, a list of about
 * 90 cards: the card he pressed a row for came a second or more after the press).
 *
 * What he sees comes first: stand-ins on screen (the list scrolled while it fills, a link that
 * brought a card deep in the list into view) draw as the list's observer reports them, before the
 * next frame and before the cards above or below the view, a frame's share at once and the rest in
 * the next step; a press on a stand-in draws its card at once (useStandIn). Waiting for the next
 * step left them their titles a frame more in Chromium, whose observer reports can come after the
 * next frame's callbacks (the deep link guard in tests/e2e/browser/threads-open-heavy.spec.ts).
 * So a frame can draw two shares while titles keep coming on screen (his scroll while it fills):
 * one from the observer's report, one from the step; what he sees is worth the longer frame. While cards
 * above the view grow, the list's scroll keeper holds the row he reads, a stand-in as well as a
 * card (useThreadsHold.ts THREAD_CARD_ROWS).
 */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
/** Cards drawn in the click's frame: more than a window shows. */
export const FIRST = 6;
/** Cards drawn in each frame after it. */
export const PER_FRAME = 3;
/** A card's stand-in, in either list (ThreadSoon, RequestSoon): its class. */
export const STAND_IN = '.is-soon';

/** Runs `cb` at a frame: the first step after the next paint, each later step at the next frame. */
type Frame = (cb: () => void, first: boolean) => () => void;

export interface Soon {
  /** The place of the card `key` (the same for the same key). */
  take(key: string): number;
  drawn(place: number): boolean;
  subscribe(fn: () => void): () => void;
  /** Draws the cards still waiting, a frame at a time; a call while it runs does nothing. */
  start(): void;
  /** Stops it (the list went). */
  stop(): void;
  /** A draw of the list reached the page: the next cards that come open a window of their own. */
  committed(): void;
  /** The card at `place` is on screen: it draws in the next step, before the rest. */
  want(place: number): void;
  /** These cards came on screen: the first of them (a frame's share) draw now, the rest in the next step. */
  seen(places: number[]): void;
  /** The card at `place` and the `n - 1` after it draw now (a link asked for it: what its jump brings into view). */
  drawFrom(place: number, n: number): void;
  /** The card at `place` draws now (a press on its stand-in). */
  drawNow(place: number): void;
  /**
   * The list comes back: in the draw that comes next every card takes a new place and waits its
   * turn, but the card `at` (its key) with the cards after it, and one a link asks for (drawFrom).
   * `start`: it comes back at its start, so its first cards draw at once as a new list's do. Over
   * when that draw reaches the page (`committed`). Cards on the page keep theirs.
   */
  reopen(at?: string, start?: boolean): void;
}

export function createSoon(frame: Frame, first = FIRST, perFrame = PER_FRAME): Soon {
  const places = new Map<string, number>();
  let taken = 0;
  // Every place below `released` is drawn, and every place in `early` (drawn out of turn).
  let released = 0;
  const early = new Set<number>();
  // Places on screen, drawn first by the next step.
  const wanted = new Set<number>();
  let cancel: (() => void) | null = null;
  let opening = false;
  // The draw that brings the list back at one card (reopen), until it reaches the page: the key of
  // that card when the caller knows it, and the place it took in this draw.
  let back: { at: string | null; from: number; start: boolean } | null = null;
  const listeners = new Set<() => void>();
  const notify = () => { for (const fn of [...listeners]) fn(); };
  const drawn = (place: number) => place < released || early.has(place);
  /** Draws `place` out of turn; whether it was waiting. */
  const drawEarly = (place: number) => {
    if (place < 0 || drawn(place)) return false;
    early.add(place);
    wanted.delete(place);
    return true;
  };
  const step = () => {
    cancel = null;
    let n = perFrame;
    for (const p of [...wanted].sort((a, b) => a - b)) {
      if (n <= 0) break;
      wanted.delete(p);
      if (!drawn(p)) { early.add(p); n--; }
    }
    // The rest in their order; one drawn out of turn already costs nothing.
    while (n > 0 && released < taken) {
      if (!early.has(released)) n--;
      released++;
    }
    notify();
    if (released < taken) cancel = frame(step, false);
  };
  const want = (place: number) => {
    if (place < 0 || drawn(place)) return;
    wanted.add(place);
    if (!cancel && released < taken) cancel = frame(step, false);
  };
  return {
    take(key) {
      const had = places.get(key);
      if (had !== undefined) return had;
      // Cards that come while none waits are a new list (or a group opened): the first of this draw
      // draw at once. The window stays open for the whole draw, until it reaches the page (a draw
      // React splits into slices takes its places across tasks).
      if (!cancel && !opening && released >= taken) {
        // A list back at one card draws none of its first cards at once (reopen).
        released = Math.max(released, taken + (back && !back.start ? 0 : first));
        opening = true;
      }
      const place = taken++;
      places.set(key, place);
      if (back) {
        // The card it comes back at, and a frame's share after it: what stands in the view with it.
        if (key === back.at) back.from = place;
        if (back.from >= 0 && place <= back.from + perFrame) early.add(place);
      }
      return place;
    },
    drawn,
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    // A draw that took places and never reached the page (a render thrown away) leaves no window open.
    start() { opening = false; if (!cancel && released < taken) cancel = frame(step, true); },
    stop() { cancel?.(); cancel = null; back = null; },
    committed() { opening = false; back = null; },
    want,
    drawNow(place) {
      if (drawEarly(place)) notify();
    },
    reopen(at, start = false) {
      cancel?.();
      cancel = null;
      opening = false;
      places.clear();
      wanted.clear();
      // No card waits: the next one that comes opens a window of its own (take), with nothing drawn at once.
      released = taken;
      back = { at: at ?? null, from: -1, start };
      // A card still on the page that waited (one drawn over the list by its search) is drawn by that: told now, no step is left to tell it.
      notify();
    },
    drawFrom(place, n) {
      let any = false;
      for (let p = place; p >= 0 && p < Math.min(taken, place + n); p++) any = drawEarly(p) || any;
      if (any) notify();
    },
    seen(list) {
      let n = perFrame;
      let any = false;
      for (const p of [...list].sort((a, b) => a - b)) {
        if (p < 0 || drawn(p)) continue;
        if (n > 0) { drawEarly(p); n--; any = true; }
        else want(p);
      }
      if (any) notify();
    },
  };
}

/** The list's store, and the watch that tells it which stand-ins are on screen. */
interface SoonList { soon: Soon; watch(el: Element, place: number): () => void }

const SoonContext = createContext<SoonList | null>(null);

/** The first step after the next paint, then one a frame. */
const afterPaintFrames: Frame = (cb, first) => {
  let raf = requestAnimationFrame(first ? () => { raf = requestAnimationFrame(cb); } : cb);
  return () => cancelAnimationFrame(raf);
};

function createSoonList(): SoonList {
  const soon = createSoon(afterPaintFrames);
  const placeOf = new WeakMap<Element, number>();
  // On screen: inside the window and not cut away by the box that scrolls the list.
  // A title cut at its top showing less than half (the one above a card a link brought to the top,
  // its last 8 px) is not on screen to read, and drawing it ahead pushed that card down for a frame:
  // it draws in its turn. One whose top shows (a title at the view's bottom edge) is on screen.
  const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
    soon.seen(entries.filter((e) => e.isIntersecting && (e.intersectionRatio >= 0.5 || e.intersectionRect.top <= e.boundingClientRect.top + 0.5)).map((e) => placeOf.get(e.target) ?? -1));
  }, { threshold: [0, 0.5] });
  return {
    soon,
    watch(el, place) {
      if (!io) return () => {};
      placeOf.set(el, place);
      io.observe(el);
      return () => io.unobserve(el);
    },
  };
}

/** The list whose cards draw a few at a time. */
export function CardsSoon({ children }: { children: ReactNode }) {
  const [list] = useState(createSoonList);
  useEffect(() => () => list.soon.stop(), [list]);
  return <SoonContext.Provider value={list}>{children}</SoonContext.Provider>;
}

/** The key of a thread's card in its list's store. */
export const cardKey = (id: string): string => `card:${id}`;

/** The list's store, for what brings the list back at one card (`reopen`, `committed`); null outside a CardsSoon. */
export const useSoon = (): Soon | null => useContext(SoonContext)?.soon ?? null;

const ALWAYS = () => true;
const NO_SUBSCRIBE = () => () => {};

/**
 * Whether the card `key` draws now. `now`: it must (a copy, a merged record's line): it takes no
 * place. `asked`: a link asked for it; it draws now with the cards after it (a frame's share), so
 * the jump that brings it to the top finds the room below it drawn, never the short titles (a jump
 * that stopped short of the top, then moved when the cards drew: 2026-12-11, the deep link guard in
 * tests/e2e/browser/threads-open-heavy.spec.ts). Once drawn it stays drawn.
 */
export function useDrawnSoon(key: string, now = false, asked = false): boolean {
  const soon = useContext(SoonContext)?.soon ?? null;
  const [place] = useState(() => (soon && !now ? soon.take(key) : -1));
  // Before the paint, so the jump's first align (two frames after the ask) has them.
  useLayoutEffect(() => { if (asked && soon && place >= 0) soon.drawFrom(place, PER_FRAME + 1); }, [asked, soon, place]);
  const drawn = useSyncExternalStore(soon && place >= 0 ? soon.subscribe : NO_SUBSCRIBE, soon && place >= 0 ? () => soon.drawn(place) : ALWAYS, ALWAYS);
  // This draw reached the page: a later one opens its own window.
  useLayoutEffect(() => { soon?.committed(); }, [soon]);
  // A card waiting starts the frames after this draw is painted (the store runs them once).
  useEffect(() => { if (!drawn) soon?.start(); }, [drawn, soon]);
  const once = useRef(false);
  if (now || asked || drawn) once.current = true;
  return once.current;
}

/**
 * The stand-in of the card `key` (drawn while useDrawnSoon says not yet): spread on its element.
 * On screen, its card draws in the next step; pressed, at once.
 */
export function useStandIn(key: string): { ref: (el: HTMLElement | null) => (() => void) | void; onPointerDown: () => void } {
  const list = useContext(SoonContext);
  const [parts] = useState(() => {
    const place = list ? list.soon.take(key) : -1;
    return {
      ref: (el: HTMLElement | null) => (el && list ? list.watch(el, place) : undefined),
      onPointerDown: () => list?.soon.drawNow(place),
    };
  });
  return parts;
}
