/**
 * The one owner of a timeline's reading place (reading-place.ts has the rule).
 * Runs in SessionChatHistory for every box that shows a page: the panel's own
 * timeline and each Tree Mode page beside it.
 *
 * Records only a box the reader moved (a reader scroll, reader-scroll-judge.ts has the
 * rule; a scroll the layout made never writes):
 * 150ms after that scroll stops, at once on a
 * pointer or key press in the box (the click that opens another page comes
 * next), and when the box unmounts (its rows are still in the document then).
 * A box that only landed (a restore, a page shown beside another box showing
 * the same page, the sibling page) never writes, so two boxes of one page never
 * overwrite the reader's place with a landing. Never while a restore waits for
 * its rows or holds them. A send or the arrow (`release`) keeps the end. And
 * when the box itself leaves a page for another (`keep`, the stack's capture,
 * right before the rows swap): a reader scroll still to be written is written, and a
 * page with no place yet keeps what the box shows of it, as last seen on screen.
 * As the page leaves (`leave`), the box that wrote the place keeps what it shows now, for this window
 * alone: after the last reader scroll the chat may have followed its end, or the reader anchor kept the
 * line under rows that grew. A box the reader never scrolled keeps nothing: it comes back to where it landed.
 *
 * Restores: before paint whenever the box shows a page (mount, another page, the
 * other view). A page with a kept place goes back there: the line the reader looked at
 * (else the first kept row it draws) at the same height, or its end when the reader left it at the end. A kept
 * row outside the box's render window moves the window to it first. Then it holds
 * that place against late layout (row heights, pictures, the map gutter, a new width) until
 * the reader moves, at most HOLD_MS, and owns the landing meanwhile: the
 * initial-load bottom pin and the forced load scrolls stand down (`held`).
 * The row goes back each frame, and in the frame that draws a row anew, before its paint (late-rows.ts).
 */
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import { NO_FRAME_MS, watchRows } from './late-rows';
import { isShown, RouteShownSignalContext, whileShown } from '@/contexts/RouteShownContext';
import { afterLayout } from '@/utils/after-layout';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { applyPlace, flushPlaces, getPlace, keepAsLeft, pageShown, placeDrift, readPlace, setPlace, type ReadingPlace } from './reading-place';
import { READER_SCROLL_EVENT } from './phone-session-layer';
import { readerScrollJudge, wheelAsks, type ReaderInput } from './reader-scroll-judge';
import { READER_HOLD_INPUTS } from '@/utils/reader-hold-input';

const RECORD_QUIET_MS = 150;
const HOLD_MS = 1500;
/** The hold lasts this long after the box last moved on screen, up to HOLD_MAX_MS. */
const HOLD_SETTLE_MS = 300;
const HOLD_MAX_MS = 4000;
/** What lands late above the kept row moves it with the box standing still (the lines a slow read
 *  draws into rows already shown, a thread's card opening over the box's top): the hold goes on
 *  this long after it last put the row back for that, up to HOLD_LATE_MAX_MS, so what lands next
 *  is put back too; and it does not end while rows still wait for such content (`loading`).
 *  On a busy host such lines can come several seconds after a reload, and a card later still, both
 *  after HOLD_MS has passed: without the longer hold the reader would come back to a shifted place.
 *  The reader's own input still ends the hold at once.
 *  Nor does it end while the chat is too short under the kept row for the box to reach it, or too short over it
 *  with rows above still to come: what is missing is waited for as rows not drawn yet are (PENDING_MS). What rewraps the rows taller
 *  (the threads' map beside them) can come long after the rows on a busy host, and a hold over by then
 *  would leave a chat read a little over its end standing at its end. */
const HOLD_LATE_MS = 1500;
const HOLD_LATE_MAX_MS = 10_000;
/** The longest a kept place waits for its rows, or for a chat long enough to reach it (a slow load, an older page of history);
 *  rows that arrive in time are always tried first. */
const PENDING_MS = 30_000;
/** Rows a landing asks for first when it cannot tell which row fills the room over the kept one; twice as many each time
 *  after that. Rows may add no height at all (the steps of a turn draw as one shut fold), and each ask draws the whole
 *  chat once before the first paint: six asks reach past every row a loaded page holds, and no more are made. */
const REACH_ROWS = 8;
const REACH_ASKS = 6;
/** A landing that has asked for no rows above it yet. */
const NO_REACH = { asks: 0, rows: 0, nonce: '', older: false };
const BOX_INPUTS = ['wheel', 'touchstart', 'touchmove'] as const;
const PAGE_INPUTS = ['pointerdown', 'keydown'] as const;

export interface UseReadingPlaceArgs {
  sessionId: string;
  /** The page the box shows (placeKeyOf). */
  pageKey: string;
  /** The view: a switch between Conversation Mode and Tree Mode redraws the same page. */
  view: string;
  containerRef: RefObject<HTMLDivElement | null>;
  isAtBottom: MutableRefObject<boolean>;
  /** The rows the timeline holds (its render window may draw fewer). */
  messages: ReadonlyArray<{ msgId?: string; walnutMessageId?: string }>;
  /** Changes whenever the drawn rows may have (a wider window, more rows). */
  renderNonce: string;
  /** Move the render window to the row at `index` (its request reaches back to `from`). */
  showRow: (from: number, index: number) => void;
  /** The first of `messages` the render window draws: 0 when nothing above is left undrawn. */
  drawnFrom: () => number;
  /** The load has settled: a kept row it does not hold is in no page of it yet... */
  loaded: boolean;
  /** ...unless the history has older rows than it holds (the lazy tail): then those are fetched. */
  older: boolean;
  loadOlder: () => void;
  /** Rows on screen still wait for content that changes their height (the lines a slow read draws
   *  into them): a landing's hold goes on meanwhile, up to HOLD_LATE_MAX_MS. */
  loading?: () => boolean;
  /** The landing is over (its hold ended, by its time or the reader's input): the box is the reader's again. */
  onLanded?: () => void;
}

export interface ReadingPlaceApi {
  /** A kept place owns this page's landing now: no forced scroll to the bottom. */
  held: MutableRefObject<boolean>;
  /** A kept place is landing now (it waits for its rows, or its hold keeps the box): `held` stays
   *  true long after, for as long as the place stands. */
  landing: () => boolean;
  /** The page showed a kept place at its end and nothing came since (its last row is one the
   *  reader saw there): the phone's open-time landing keeps that end (phone-turn-start.ts). */
  keepsEnd: () => boolean;
  /** When `pageKey`'s place was kept, if it has one (the stack landing defers to it). */
  placeAt: (pageKey: string) => number | undefined;
  /** The stack landing puts this page back itself (a pop in this box, to the
   *  place this box left it), or a jump takes the reader to a message: the kept
   *  place lets go of the landing, and its hold ends. */
  adopt: () => void;
  /** The reader asked for the end (a send, the arrow): the kept place lets go now. */
  release: () => void;
  /** The box changed size (useLineAnchor's ResizeObserver): true when a kept place
   *  that just landed holds the box and has put its row back in the new size, so the
   *  line anchor leaves it alone. */
  resized: () => boolean;
  /** The view is about to switch for a gesture on this row (an Ask inline from
   *  Tree Mode): that row keeps its height on screen in the new view. */
  carryRow: (msgId: string) => void;
  /** This box is about to swap `pageKey`'s rows for another page's (the stack's
   *  capture): what it shows of that page now is where the reader left it. */
  keep: (pageKey: string) => void;
}

export function useReadingPlace(a: UseReadingPlaceArgs): ReadingPlaceApi {
  // Home on show, read and watched without a draw: the timeline draws nothing on a move to and from Home.
  const shownSignal = useContext(RouteShownSignalContext);
  const shown = () => isShown(shownSignal);
  const { sessionId, pageKey, view, containerRef, isAtBottom } = a;
  const argsRef = useRef(a);
  argsRef.current = a;
  /** The page the DOM shows (set in the same commit that swaps the rows). */
  const keyRef = useRef<string | null>(null);
  const held = useRef(false);
  /** The kept place this showing started from. */
  const shownPlace = useRef<ReadingPlace | null>(null);
  const pending = useRef<{ key: string; place: ReadingPlace; until: number; olderAsked?: boolean } | null>(null);
  const hold = useRef<{ stop: () => void; follow: () => void; place: ReadingPlace } | null>(null);
  const recordTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** A reader's scroll paused before its quiet-period write when Home was hidden. */
  const recordOwed = useRef(false);
  /** The reader moved this page in this box since it showed it (`shownAt`). */
  const dirty = useRef(false);
  const shownAt = useRef(0);
  /** Something other than the reader scrolled the box after his last place. */
  const moved = useRef(false);
  /** This box, as places it reads name it (a remount is another box). */
  const boxId = useRef(`b${Math.random().toString(36).slice(2, 10)}`).current;

  const record = useCallback((asLeft = false) => {
    clearTimeout(recordTimer.current);
    recordTimer.current = undefined;
    const el = containerRef.current;
    const key = keyRef.current;
    if (!shown() || !el || key === null || pending.current || hold.current) return;
    const place = readPlace(el, boxId, true);
    // A box with no row drawn stands at its end too: no place of the reader's.
    if (!place) return;
    // Left while it follows its end, it may have grown with the follow still to come (a hidden tab draws no frame): the end is
    // the reader's place. Also from inside the band over it: the chat follows its end there too, and the next reply goes to it.
    const atBottom = place.atBottom || (asLeft && isAtBottom.current);
    if (place.rows.length === 0 && (!atBottom || !el.querySelector('[data-message-id]'))) return;
    if (asLeft) { keepAsLeft(argsRef.current.sessionId, key, { ...place, atBottom }); return; }
    setPlace(argsRef.current.sessionId, key, place);
    recordOwed.current = false;
  }, [containerRef, boxId, isAtBottom]);

  const stopHold = useCallback(() => {
    hold.current?.stop();
    hold.current = null;
  }, []);

  /** Keep `el` at `place` every frame until the reader moves or HOLD_MS pass. */
  const startHold = useCallback((el: HTMLElement, place: ReadingPlace) => {
    stopHold();
    let raf = 0;
    let first = true;
    const heardFrom = performance.now();
    let startedAt = heardFrom;
    let until = startedAt + HOLD_MS;
    let frameAt = startedAt;
    let lastTop = Math.round(el.getBoundingClientRect().top);
    // A new size while it holds rewraps the rows: the hold puts the kept row back at its
    // share in the new width itself, at once from the box's ResizeObserver (`resized`,
    // before paint) and on its next frame, and useLineAnchor stands down: a line it read
    // off this landing is not the reader's. A view switch brings its width a commit or
    // more after the rows (Conversation Mode's review column, its passive effects), with
    // frames between or not: the line anchor put back a line read in the frame between
    // and stopped this hold (2026-11-30: the reader's message came back 7px off, -426 vs
    // -419, once the composer row no longer set state in every commit, which had pulled
    // that column into the first frame).
    let width = el.clientWidth;
    const stop = () => {
      cancelAnimationFrame(raf);
      rowsEnd();
      for (const t of READER_HOLD_INPUTS) el.removeEventListener(t, onInput);
      el.removeEventListener(READER_SCROLL_EVENT, onMoved);
      if (hold.current?.stop !== stop) return;
      hold.current = null;
      argsRef.current.onLanded?.();
    };
    // The key or press that brought this page back is still being dispatched
    // (a listener added now hears it): only input after the hold began is his.
    function onInput(e: Event) { if (e.timeStamp > heardFrom) stop(); }
    for (const t of READER_HOLD_INPUTS) el.addEventListener(t, onInput, { passive: true });
    // Someone moved the reader on purpose and told the box (the find bar going to its match, the
    // phone's turn start): the box is theirs. Not this hold's own tell, which only ends the load's pin.
    let telling = false;
    function onMoved() { if (!telling) stop(); }
    el.addEventListener(READER_SCROLL_EVENT, onMoved);
    // The box still settling (a path bar leaving above it, a column opening beside it): hold on.
    const settling = () => { until = Math.max(until, Math.min(startedAt + HOLD_MAX_MS, performance.now() + HOLD_SETTLE_MS)); };
    /** Where this hold last left the box. */
    let leftAt = el.scrollTop;
    /** The box stands at its end, the kept row still too low. */
    let short = false;
    /** The box stands at its very top, the kept row still too high. */
    let high = false;
    /** Rows above the ones drawn are still to come: undrawn, on the server, or in a read that has not landed. */
    const moreAbove = () => { const { loaded, older, drawnFrom } = argsRef.current; return !loaded || older || drawnFrom() > 0; };
    /** The time for what lands late counts from here: the landing, or when the chat was last too short to reach the row. */
    let lateFrom = startedAt;
    const follow = () => {
      if (el.clientWidth !== width) { width = el.clientWidth; settling(); }
      const drift = placeDrift(el, place, boxId);
      short = high = false;
      if (drift !== null && Math.abs(drift) > 1) {
        const from = el.scrollTop;
        el.scrollTop += drift;
        const left = drift - (el.scrollTop - from);
        short = left > 1;
        high = left < -1;
        if (short || high) lateFrom = performance.now();
        // The kept row is back, with the box somewhere else than this hold last left it: something
        // landed late above it, and the next thing to land is put back too. A box that was scrolled
        // with no word of it (a window step) ends where it was, and gets no more time.
        if (Math.abs(el.scrollTop - leftAt) >= 1) until = Math.max(until, Math.min(lateFrom + HOLD_LATE_MAX_MS, performance.now() + HOLD_LATE_MS));
      }
      leftAt = el.scrollTop;
    };
    const rowsEnd = watchRows(el, follow, true);
    const tick = () => {
      const at = performance.now();
      if (at - frameAt > NO_FRAME_MS) { startedAt += at - frameAt; lateFrom += at - frameAt; until += at - frameAt; }
      frameAt = at;
      if (first) {
        first = false;
        // Stop the initial bottom pin even if this hold was hidden before its first frame.
        telling = true;
        el.dispatchEvent(new Event(READER_SCROLL_EVENT));
        telling = false;
      }
      if (!shown() || el.clientWidth === 0) { stop(); return; }
      isAtBottom.current = false;
      const top = Math.round(el.getBoundingClientRect().top);
      if (top !== lastTop) { lastTop = top; settling(); }
      follow();
      const now = performance.now();
      // Not while the kept row waits for what makes the chat long enough, or rows for their late content: what comes is this hold's to put back.
      const latest = short || (high && moreAbove()) ? startedAt + PENDING_MS : argsRef.current.loading?.() ? lateFrom + HOLD_LATE_MAX_MS : 0;
      if (now > until && now >= latest) { stop(); return; }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    hold.current = { stop, follow, place };
  }, [isAtBottom, stopHold, boxId]);

  /** What this landing asked for above the rows drawn: how often, back to how many rows from the end, in which pass; and older rows of the server. */
  const reach = useRef(NO_REACH);
  /**
   * The box stands at its very top and the kept line is still too high: the rows drawn hold less above that line than
   * the reader had on screen (a chat loaded anew draws its last rows first). The window reaches back, in this commit,
   * to the first row he had in view; where that one is drawn, or is not among the rows held, a few rows back and twice
   * as many each time (REACH_ROWS), since rows above may add no height. With every row held drawn, the older ones are
   * asked of the server, once: the line lands as near as it gets, and the hold puts it back as they come.
   * True while rows asked for in this pass are to come. A box that reaches its place asks for nothing, and one whose rows did
   * not come with the next pass stays as near as it got.
   */
  const reachAbove = useLeanCallback((el: HTMLElement, place: ReadingPlace): boolean => {
    if (place.atBottom || el.scrollTop > 0) return false;
    const { messages, drawnFrom, showRow, renderNonce, loaded, older, loadOlder } = argsRef.current;
    const from = drawnFrom();
    const r = reach.current;
    if (messages.length - from < r.rows) return r.nonce === renderNonce;
    if (from > 0 ? r.asks >= REACH_ASKS : !older || !loaded || r.older) return false;
    if ((placeDrift(el, place, boxId) ?? 0) >= -1) return false;
    if (from <= 0) {
      reach.current = { ...NO_REACH, older: true };
      loadOlder();
      return false;
    }
    const first = messages.findIndex((m) => (m.msgId ?? m.walnutMessageId) === place.rows[0]?.id);
    const back = first >= 0 && first < from ? first : Math.max(0, from - REACH_ROWS * 2 ** r.asks);
    isAtBottom.current = false;
    reach.current = { ...r, asks: r.asks + 1, rows: messages.length - back, nonce: renderNonce };
    showRow(back, first >= 0 ? first : back);
    return true;
  }, []);

  /** Apply the pending place if its rows are drawn; widen the window when not. */
  const tryRestore = useCallback((): void => {
    const p = pending.current;
    const el = containerRef.current;
    if (!shown() || !p || !el) return;
    if (p.key !== keyRef.current) { pending.current = null; held.current = false; return; }
    const result = applyPlace(el, p.place, boxId);
    if (result === 'bottom') {
      pending.current = null;
      held.current = false;
      isAtBottom.current = true;
      return;
    }
    if (result === 'restored') {
      // The pass that draws what is missing comes before the paint, and this runs again after it.
      if (reachAbove(el, p.place)) return;
      pending.current = null;
      held.current = true;
      isAtBottom.current = false;
      startHold(el, p.place);
      return;
    }
    const giveUp = () => { pending.current = null; held.current = false; };
    if (performance.now() > p.until) { giveUp(); return; }
    // Not drawn: a kept row the timeline holds but its window leaves out. The window moves to it
    // (never widens to the end: a place at the top of a long session drew every row below it).
    const { messages, showRow, loaded, older, loadOlder } = argsRef.current;
    for (const kept of p.place.rows) {
      const at = messages.findIndex((m) => (m.msgId ?? m.walnutMessageId) === kept.id);
      // Off the live end first: a window following the bottom would cut the row back out.
      if (at >= 0) { isAtBottom.current = false; showRow(at, at); return; }
    }
    if (!loaded) return; // a reload still loading: wait for its rows
    // Older than the rows held (a long session after a reload, whose cache keeps
    // the last 400): fetch the rest once, as a pin jump does, and wait for it.
    if (older && !p.olderAsked) {
      p.olderAsked = true;
      p.until = Math.max(p.until, performance.now() + PENDING_MS);
      loadOlder();
      return;
    }
    if (older) return; // still coming
    // Gone from a history that is all in (a rewind, a /compact): the box lands
    // as it would with no place.
    giveUp();
  }, [containerRef, isAtBottom, startHold, boxId]);

  // A view switch redraws the rows of the page on screen in the other view
  // (Tree Mode's question page is part of Conversation Mode's one timeline): the
  // rows the reader sees are read here, while the DOM still shows them, and stay
  // on screen in the new view. Read during render, before the commit swaps them.
  const viewRef = useRef(view);
  const carried = useRef<{ place: ReadingPlace; from: string | null } | null>(null);
  if (viewRef.current !== view) {
    viewRef.current = view;
    const el = containerRef.current;
    if (recordTimer.current !== undefined && dirty.current) record();
    // A row the switch was asked to keep (`carryRow`) goes first.
    const named = carried.current;
    // While a place still lands (its hold keeps the box), that place is what the new view goes
    // to, never the rows on screen: they stand as THIS view lays them out, and the first of
    // them in view may be another row than the place names. 2026-12-13, a reload whose full
    // read was slow: the chat drew as Conversation Mode first, where the kept row is 197 px
    // shorter and ended above the box's edge; Tree Mode took the next row's height from the
    // screen and came back 197 px off.
    const seen = el && !pending.current ? (hold.current?.place ?? readPlace(el, boxId)) : null;
    if (named) named.place.rows.push(...(seen?.rows ?? []).filter((r) => r.id !== named.place.rows[0]?.id));
    else carried.current = seen && (seen.atBottom || seen.rows.length) ? { place: seen, from: keyRef.current } : null;
  }

  useLayoutEffect(() => pageShown(sessionId, pageKey), [sessionId, pageKey]);

  // Showing a page: its place, before paint.
  const keyView = useRef(view);
  useLayoutEffect(() => {
    clearTimeout(recordTimer.current);
    recordTimer.current = undefined;
    stopHold();
    keyRef.current = pageKey;
    keyView.current = view;
    dirty.current = false;
    moved.current = false;
    recordOwed.current = false;
    shownAt.current = performance.now();
    const switched = carried.current;
    carried.current = null;
    const el = containerRef.current;
    // The rows carried over a view switch, when the new view draws them (its end
    // only when it is the same page's end); else the page's own kept place.
    const drawn = (p: ReadingPlace) => !!el && p.rows.some((r) => el.querySelector(`[data-message-id="${CSS.escape(r.id)}"]`));
    const place = switched && drawn(switched.place)
      ? { ...switched.place, atBottom: switched.place.atBottom && switched.from === pageKey }
      : getPlace(sessionId, pageKey);
    shownPlace.current = place ?? null;
    reach.current = NO_REACH;
    if (!place) { pending.current = null; held.current = false; return; }
    pending.current = { key: pageKey, place, until: performance.now() + PENDING_MS };
    held.current = !place.atBottom;
    tryRestore();
  }, [sessionId, pageKey, view, stopHold, tryRestore, containerRef]);

  // Hidden: the hold and the write it owes stop. Shown again: a place still pending is tried, the
  // write owed goes. In the commit that moves the page, before paint (the signal moves first).
  useLayoutEffect(() => {
    const flip = (now: boolean) => {
      if (!now) {
        if (hold.current) containerRef.current?.dispatchEvent(new Event(READER_SCROLL_EVENT));
        stopHold();
        recordOwed.current ||= recordTimer.current !== undefined && dirty.current && !moved.current;
        clearTimeout(recordTimer.current);
        recordTimer.current = undefined;
      } else {
        // The page shown in the same commit as another page or view of this box: the effect above
        // runs after the signal's and takes that page's place (a write now would file the new
        // page's rows under the old key), as it did when it ran first.
        if (keyRef.current !== argsRef.current.pageKey || keyView.current !== argsRef.current.view) return;
        if (pending.current) {
          pending.current.until = Math.max(pending.current.until, performance.now() + PENDING_MS);
          tryRestore();
        }
        if (recordOwed.current && dirty.current && !moved.current) record();
      }
    };
    flip(isShown(shownSignal));
    return shownSignal?.watch(flip);
  }, [shownSignal, stopHold, tryRestore, containerRef, record]);

  // The rows it waits for may be drawn now.
  const { renderNonce, loaded, older } = a;
  useLayoutEffect(() => {
    if (pending.current) { tryRestore(); return; }
    // Landed as near as the rows then held let it: older ones may be held now.
    const el = containerRef.current;
    const h = hold.current;
    if (!h || !el) return;
    h.follow();
    reachAbove(el, h.place);
  }, [renderNonce, loaded, older, tryRestore, containerRef]);

  // Recording, while the page is on show.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    return whileShown(shownSignal, () => {
      // Was a scroll his? One rule, fed his input and the box's scrolls (reader-scroll-judge.ts).
      // The box's scrollTop is read once the frame has laid the page out (after-layout.ts), not
      // as the page is shown: this runs before the frame on a switch, and its read laid out the
      // whole page the switch drew (2026-12-13: one forced layout per Home > Org switch).
      const judge = readerScrollJudge();
      afterLayout(() => judge.seat(el.scrollTop));
      // His input: a wheel or a finger on the box, a press or a key anywhere (a
      // jump he clicks moves the box too: the outline, a pin, the find bar), except
      // typing into the composer. A click that shows another page in this box
      // starts a new showing (`shownAt`), so the landing it causes is not his.
      const onInput = (e: Event) => {
        if (!shown()) return;
        const t = e.target as HTMLElement | null;
        judge.input({
          type: e.type as ReaderInput['type'],
          at: performance.now(),
          width: el.clientWidth,
          typing: e.type === 'keydown' && !!t?.closest?.('textarea, [contenteditable="true"], [contenteditable=""]'),
          asks: e.type === 'wheel' ? wheelAsks(el, e as WheelEvent) : 0,
        });
      };
      const onScroll = () => {
        if (!shown()) return;
        // Only his scroll writes. A scroll the layout made (a list opening narrows
        // the box and the text rewraps) is no place of his, even right after a click.
        if (!judge.scrolled(el.scrollTop, performance.now(), el.clientWidth, shownAt.current)) {
          // Moved since by something else: what the box shows is no longer his.
          if (dirty.current && recordTimer.current === undefined) moved.current = true;
          return;
        }
        dirty.current = true;
        moved.current = false;
        clearTimeout(recordTimer.current);
        recordTimer.current = setTimeout(record, RECORD_QUIET_MS);
      };
      // Capture phase: before the click's own handler opens another page.
      const now = () => { judge.endRun(); if (dirty.current && !moved.current && !hold.current) record(); };
      // A page leaving runs no timer: his last scroll is written before it goes (flushPlaces).
      // A phone hides a page before it throws it away and seldom says pagehide, and a hidden
      // page's timers stop: hidden is a leave too.
      // And what is on screen as the page goes is where this window comes back to, where this box keeps the
      // place: the last reader scroll may be old by now. What was seen last, that is: a page already hidden (a
      // reload behind another tab) shows nothing, and what it drew since without a frame to follow its end is
      // no place of the reader's: kept, the chat would come back over its end and follow it no more.
      // Asked as the listeners are hung too: hung on a page already hidden, they hear of no change.
      let seenLeft = document.visibilityState === 'hidden';
      const leave = () => {
        const key = keyRef.current;
        if (recordTimer.current !== undefined && !moved.current) record();
        if (!seenLeft && key !== null && getPlace(argsRef.current.sessionId, key)?.box === boxId) record(true);
        flushPlaces();
      };
      const onHidden = () => {
        if (document.visibilityState === 'hidden') leave();
        seenLeft = document.visibilityState === 'hidden';
      };
      window.addEventListener('pagehide', leave);
      document.addEventListener('visibilitychange', onHidden);
      el.addEventListener('scroll', onScroll, { passive: true });
      el.addEventListener('pointerdown', now, { capture: true, passive: true });
      el.addEventListener('keydown', now, { capture: true, passive: true });
      for (const t of BOX_INPUTS) el.addEventListener(t, onInput, { passive: true });
      for (const t of PAGE_INPUTS) document.addEventListener(t, onInput, { capture: true, passive: true });
      return () => {
        window.removeEventListener('pagehide', leave);
        document.removeEventListener('visibilitychange', onHidden);
        el.removeEventListener('scroll', onScroll);
        el.removeEventListener('pointerdown', now, { capture: true });
        el.removeEventListener('keydown', now, { capture: true });
        for (const t of BOX_INPUTS) el.removeEventListener(t, onInput);
        for (const t of PAGE_INPUTS) document.removeEventListener(t, onInput, { capture: true });
      };
    }, { afterCommit: true });
  }, [containerRef, record, sessionId, shownSignal, boxId]);

  // Unmounting (Main leaving the left page, a remount): its rows are still drawn.
  useLayoutEffect(() => () => {
    stopHold();
    if (dirty.current && !moved.current) record();
  }, [record, stopHold]);

  const placeAt = useCallback((key: string) => getPlace(argsRef.current.sessionId, key)?.at, []);
  const adopt = useCallback(() => {
    stopHold();
    pending.current = null;
    held.current = false;
  }, [stopHold]);
  const release = useCallback(() => {
    stopHold();
    pending.current = null;
    held.current = false;
    // The end is the reader's place now, whatever the box held before.
    const key = keyRef.current;
    if (key !== null) setPlace(argsRef.current.sessionId, key, { rows: [], width: 0, atBottom: true, at: Date.now() });
  }, [stopHold]);
  const keep = useCallback((key: string) => {
    if (keyRef.current !== key) return;
    // A place the reader made here stands (the click that leaves can change the
    // layout first: a list opening narrows the box); one still to be written is
    // written now. A page with no place yet keeps the box's view, a landing he
    // saw. A kept place a box only showed is never replaced by that box (the same
    // page can be in two boxes, and the other may be where he moved it).
    if (dirty.current ? recordTimer.current !== undefined : !getPlace(argsRef.current.sessionId, key)) record();
  }, [record]);
  const carryRow = useCallback((msgId: string) => {
    const el = containerRef.current;
    const row = el?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(msgId)}"]`);
    if (!el || !row) return;
    const box = el.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    carried.current = {
      place: { rows: [{ id: msgId, top: Math.round(r.top - box.top), height: Math.round(r.height) }], width: Math.round(el.clientWidth), atBottom: false, at: Date.now(), box: boxId, boxTop: Math.round(box.top) },
      from: keyRef.current,
    };
  }, [containerRef, boxId]);
  const resized = useLeanCallback((): boolean => {
    if (!hold.current) return false;
    hold.current.follow();
    return true;
  }, []);
  const landing = useLeanCallback((): boolean => pending.current !== null || hold.current !== null, []);
  const keepsEnd = useLeanCallback((): boolean => {
    const p = shownPlace.current;
    if (!p?.atBottom) return false;
    // The last row the box draws (the timeline's list also holds rows it never draws).
    const drawn = containerRef.current?.querySelectorAll<HTMLElement>('[data-message-id]');
    const id = drawn && drawn.length ? drawn[drawn.length - 1]!.dataset.messageId : undefined;
    return !!id && p.rows.some((r) => r.id === id);
  }, [containerRef]);

  return { held, landing, keepsEnd, placeAt, adopt, release, keep, carryRow, resized };
}
