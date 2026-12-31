/**
 * A Threads list draws its first cards in the frame of the click that opened it, and the rest
 * a few at a time in the frames after, so a click shows what is ready without waiting for the
 * whole list. Drawn all at once, a long list delays the first frame of a task's Threads view
 * (view-open:threads) noticeably: every card of the list, each with its replies and its reply
 * boxes, is made, styled and laid out before anything shows.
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
 * (`reopen`): the card a row or a link asked for, or by the switch the card the user left at (left at its
 * very start, it comes back as a new list: its first cards). That card and
 * the cards after it draw at once, as for any link, and every other card a few a frame, the ones on
 * screen first. Not its first cards: the user is taken to that card, and each card made in the frame
 * of the press adds to the wait. Its cards left the page with the list, and "a drawn card stays drawn" made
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
 *
 * The cards out of sight are paced (`createPace`): one at a time, more only while a step stays well
 * under a frame's stall, a free frame between two dear ones, and none while he scrolls, presses or
 * types. Drawn three a frame whatever they cost, a list of 42 long cards held the page for two
 * seconds after every change of view, though all he looked at was drawn in the first frame. They
 * draw outwards from what he looks at: the cards below it, then the ones above.
 *
 * A stand-in is as tall as its card was when the list last left the page (`keepHeights`, read in the
 * press that changes the view), so a card that draws takes the room its title held: nothing under it
 * moves, and the scroll bar stays. Those heights also say how many cards fill the window, so the
 * press draws those and no more.
 */
import { STAND_IN } from './thread-list-read';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
/** Cards drawn in the click's frame: more than a window shows. Fewer where their heights are known (`keepHeights`). */
export const FIRST = 6;
/** Cards drawn in each frame after it, at most: those on screen, and those out of sight while they cost little. */
export const PER_FRAME = 3;
export { STAND_IN };

/** Runs `cb` at a frame: the first step after the next paint, each later step at the next frame. `cb` says whether it drew a card. */
type Frame = (cb: () => boolean, first: boolean) => () => void;

/** What the steps may spend on cards out of sight, and the room there is to fill. */
export interface Pace {
  /** How many cards out of sight this step draws (0: none now, he is at work). */
  share: () => number;
  /** How tall the window is, in px. */
  room: () => number;
}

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
   * `start`: it comes back at its start, so its first cards draw at once as a new list's do.
   * `as`: the view it comes back as and its width now, for the heights its stand-ins hold (`others`:
   * those of another view too, where this one has none). `as.reads`: the card read there, when it
   * is not `at` but one below it; `offset`: where the top of the card read will stand in the view, in
   * px. `as.writes`: the card whose field he writes in, drawn at once wherever it stands: his keys go
   * on in it. Over when that draw reaches the page (`committed`). Cards on the page keep theirs.
   */
  reopen(at?: string, start?: boolean, offset?: number, as?: Back): void;
  /** How tall each card of `view` is now, at this width of the list, by its key: what its stand-in holds until it is drawn again. 0: not known. A card not named (a title still) keeps what was said of it at this width. */
  keepHeights(view: string, width: number, heights: Iterable<readonly [string, number]>): void;
  /** How tall the card `key` was as its list last left the page: in the view that comes back, else in another one, at the same width only. */
  heightOf(key: string): number | undefined;
}

interface Back { view: string; width: number; others?: boolean; reads?: string; writes?: string }

export function createSoon(frame: Frame, first = FIRST, perFrame = PER_FRAME, pace: Pace = { share: () => perFrame, room: () => Infinity }): Soon {
  const places = new Map<string, number>();
  const heights = new Map<string, { width: number; by: ReadonlyMap<string, number> }>();
  // The heights that hold for the list as it came back last, its own view's first.
  let sizes: ReadonlyArray<ReadonlyMap<string, number>> = [];
  const heightOf = (key: string): number | undefined => { for (const by of sizes) { const px = by.get(key); if (px !== undefined) return px || undefined; } return undefined; };
  let taken = 0;
  // Every place below `released` is drawn, and every place in `early`.
  let released = 0;
  const early = new Set<number>();
  // Places on screen, drawn first by the next step.
  const wanted = new Set<number>();
  // The place he looks at: the cards out of sight draw outwards from it.
  let near = 0;
  let cancel: (() => void) | null = null;
  // The draw going on, until it reaches the page: how many more of its cards draw at once, and how much of the window those before them fill.
  let opening: { left: number; px: number } | null = null;
  // The draw that brings the list back at one card (reopen), until it reaches the page: the key of that card when the caller knows it.
  let back: { at: string | null; start: boolean; offset: number; reads: string | null; writes?: string } | null = null;
  const listeners = new Set<() => void>();
  const notify = () => { for (const fn of [...listeners]) fn(); };
  const drawn = (place: number) => place < released || early.has(place);
  /** Draws `place`; whether it was waiting. */
  const draw = (place: number) => {
    if (place < 0 || drawn(place)) return false;
    early.add(place);
    wanted.delete(place);
    while (early.delete(released)) released++;
    return true;
  };
  const waits = () => released < taken;
  /** The next card out of sight: the first one waiting below what he looks at, else the nearest above it. */
  const nextOut = (): number => {
    for (let p = Math.max(near, released); p < taken; p++) if (!drawn(p)) return p;
    for (let p = Math.min(near, taken) - 1; p >= released; p--) if (!drawn(p)) return p;
    return -1;
  };
  const step = () => {
    cancel = null;
    let n = perFrame;
    let any = false;
    for (const p of [...wanted].sort((a, b) => a - b)) {
      if (n <= 0) break;
      wanted.delete(p);
      if (draw(p)) { n--; any = true; }
    }
    // Out of sight only once nothing on screen waits.
    if (n === perFrame) for (n = Math.min(n, pace.share()); n > 0 && waits(); n--) any = draw(nextOut()) || any;
    if (any) notify();
    if (waits() && !cancel) cancel = frame(step, false);
    return any;
  };
  const want = (place: number) => {
    if (place < 0 || drawn(place)) return;
    wanted.add(place);
    if (!cancel && waits()) cancel = frame(step, false);
  };
  return {
    take(key) {
      const had = places.get(key);
      if (had !== undefined) return had;
      // Cards that come while none waits are a new list (or a group opened): the first of this draw
      // draw at once, as many as fill the window. The window stays open for the whole draw, until it
      // reaches the page (a draw React splits into slices takes its places across tasks). A list back
      // at one card draws none of its first cards at once (reopen).
      if (!cancel && !opening && !waits()) opening = { left: back && !back.start ? 0 : first, px: 0 };
      const place = taken++;
      places.set(key, place);
      // The card it comes back at, and a frame's share after it: what stands in the view with it.
      // The window is counted from the card he reads: one above it, cut by the view's top, takes none of its room.
      if (back && !back.start && key === back.at) { opening = { left: perFrame + 1, px: key === back.reads ? back.offset : -Infinity }; near = place; }
      else if (back && opening && key === back.reads) opening.px = back.offset;
      if (opening && opening.left > 0 && opening.px < pace.room()) {
        opening.left--;
        draw(place);
      }
      if (back && key === back.writes) draw(place);
      if (opening) opening.px += heightOf(key) ?? 0;
      return place;
    },
    drawn,
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    // A draw that took places and never reached the page (a render thrown away) leaves no window open.
    start() { opening = null; if (!cancel && waits()) cancel = frame(step, true); },
    stop() { cancel?.(); cancel = null; back = null; },
    committed() { opening = null; back = null; },
    want,
    drawNow(place) {
      if (draw(place)) notify();
    },
    reopen(at, start = false, offset = 0, as) {
      cancel?.();
      cancel = null;
      opening = null;
      places.clear();
      wanted.clear();
      early.clear();
      // No card waits: the next one that comes opens a window of its own (take), with nothing drawn at once.
      released = near = taken;
      back = { at: at ?? null, start, offset, reads: as?.reads ?? at ?? null, writes: as?.writes };
      const own = as && heights.get(as.view);
      sizes = as ? [...(own ? [own] : []), ...(as.others ? [...heights.values()].filter((h) => h !== own) : [])].filter((h) => sameWidth(h.width, as.width)).map((h) => h.by) : [];
      // A card still on the page that waited (one drawn over the list by its search) is drawn by that: told now, no step is left to tell it.
      notify();
    },
    drawFrom(place, n) {
      let any = false;
      if (place >= 0) near = place;
      for (let p = place; p >= 0 && p < Math.min(taken, place + n); p++) any = draw(p) || any;
      if (any) notify();
    },
    seen(list) {
      let n = perFrame;
      let any = false;
      for (const p of [...list].sort((a, b) => a - b)) {
        if (p < 0 || drawn(p)) continue;
        near = p;
        if (n > 0) { draw(p); n--; any = true; }
        else want(p);
      }
      if (any) notify();
    },
    keepHeights(view, width, all) {
      const was = heights.get(view);
      heights.set(view, { width, by: new Map([...(was && sameWidth(was.width, width) ? was.by : []), ...all]) });
    },
    heightOf,
  };
}

/** A step under this many ms leaves room for one card more in the next. */
const CHEAP_MS = 12;
/** A step over this many ms: one card in the next, a free frame before it. */
const DEAR_MS = 24;
/**
 * He is at work until this long after his last scroll, press or key (ms): past the moment a press takes to
 * settle, so the cards out of sight never hold up what he pressed (click-latency.ts QUIET_MS).
 */
export const AT_WORK_MS = 400;
/** Two widths of the list its lines break alike in. */
const sameWidth = (a: number, b: number): boolean => Math.abs(a - b) < 1;

/**
 * How much of a frame the cards out of sight may take: `ran` says what the last step cost, from its
 * start to its frame drawn; `his` that he scrolled, pressed or typed.
 */
export function createPace(now: () => number = () => performance.now()): { share: () => number; ran: (ms: number) => void; his: () => void } {
  let next = 1;
  let rest = false;
  let last = -Infinity;
  return {
    share() {
      if (now() - last < AT_WORK_MS) return 0;
      if (rest) { rest = false; return 0; }
      return next;
    },
    ran(ms) {
      if (ms > DEAR_MS) { next = 1; rest = true; } else if (ms < CHEAP_MS) next = Math.min(PER_FRAME, next + 1);
    },
    his() { last = now(); },
  };
}

/** The list's store, and the watch that tells it which stand-ins are on screen. */
interface SoonList { soon: Soon; /** `tall`: it is as tall as its card. */ watch(el: Element, place: number, tall: boolean): () => void; /** Hears what he does while the list is on the page; the returned stop ends it. */ hear(): () => void }

const SoonContext = createContext<SoonList | null>(null);

/** The first step after the next paint, then one a frame; `ran` is told what each that drew a card cost, its frame's style, layout and paint in it: one that drew none says how busy the page is, not what a card costs. */
const afterPaintFrames = (ran: (ms: number) => void): Frame => (cb, first) => {
  const run = () => {
    const from = performance.now();
    if (!cb()) return;
    const after = new MessageChannel();
    after.port1.onmessage = () => { after.port1.close(); ran(performance.now() - from); };
    after.port2.postMessage(0);
  };
  let raf = requestAnimationFrame(first ? () => { raf = requestAnimationFrame(run); } : run);
  return () => cancelAnimationFrame(raf);
};

/** What he does that a card drawn out of sight must not hold up. */
const HIS_WORK = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;

function createSoonList(): SoonList {
  const pace = createPace();
  const soon = createSoon(afterPaintFrames(pace.ran), FIRST, PER_FRAME, { share: pace.share, room: () => window.innerHeight || Infinity });
  const placeOf = new WeakMap<Element, { place: number; tall: boolean }>();
  // On screen: inside the window and not cut away by the box that scrolls the list.
  // A title cut at its top showing less than half (the one above a card a link brought to the top,
  // its last 8 px) is not on screen to read, and drawing it ahead pushed that card down for a frame:
  // it draws in its turn. One whose top shows (a title at the view's bottom edge) is on screen, and so
  // is any part of a stand-in as tall as its card (`tall`): its card takes the room it holds.
  const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
    soon.seen(entries.flatMap((e) => {
      const at = placeOf.get(e.target);
      return at && e.isIntersecting && (at.tall || e.intersectionRatio >= 0.5 || e.intersectionRect.top <= e.boundingClientRect.top + 0.5) ? [at.place] : [];
    }));
  }, { threshold: [0, 0.5] });
  return {
    soon,
    watch(el, place, tall) {
      if (!io) return () => {};
      placeOf.set(el, { place, tall });
      io.observe(el);
      return () => io.unobserve(el);
    },
    hear() {
      for (const type of HIS_WORK) window.addEventListener(type, pace.his, { capture: true, passive: true });
      return () => { for (const type of HIS_WORK) window.removeEventListener(type, pace.his, true); };
    },
  };
}

/** The list whose cards draw a few at a time. */
export function CardsSoon({ children }: { children: ReactNode }) {
  const [list] = useState(createSoonList);
  useEffect(() => { const deaf = list.hear(); return () => { deaf(); list.soon.stop(); }; }, [list]);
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
 * On screen, its card draws in the next step; pressed, at once. As tall as the card was, where that is known.
 */
export function useStandIn(key: string): { ref: (el: HTMLElement | null) => (() => void) | void; onPointerDown: () => void; style?: CSSProperties } {
  const list = useContext(SoonContext);
  const [parts] = useState(() => {
    const place = list ? list.soon.take(key) : -1;
    const height = list?.soon.heightOf(key);
    return {
      ref: (el: HTMLElement | null) => (el && list ? list.watch(el, place, height !== undefined) : undefined),
      onPointerDown: () => list?.soon.drawNow(place),
      ...(height !== undefined ? { style: { minHeight: height } } : {}),
    };
  });
  return parts;
}
