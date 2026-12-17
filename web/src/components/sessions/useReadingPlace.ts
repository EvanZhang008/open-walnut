/**
 * The one owner of a timeline's reading place (reading-place.ts has the rule).
 * Runs in SessionChatHistory for every box that shows a page: the panel's own
 * timeline and each Tree Mode page beside it.
 *
 * Records only a box the reader moved (a scroll within a second of his wheel or
 * touch on it, or a press or key anywhere, at the width the box had then, the
 * momentum that goes on from his scroll the same way, and the scroll his wheel
 * asked for however late WebKit brings it, wheel-owed.ts; a
 * scroll the layout made never writes):
 * 150ms after that scroll stops, at once on a
 * pointer or key press in the box (the click that opens another page comes
 * next), and when the box unmounts (its rows are still in the document then).
 * A box that only landed (a restore, a page shown beside another box showing
 * the same page, the sibling page) never writes, so two boxes of one page never
 * overwrite the reader's place with a landing. Never while a restore waits for
 * its rows or holds them. A send or the arrow (`release`) keeps the end. And
 * when the box itself leaves a page for another (`keep`, the stack's capture,
 * right before the rows swap): his scroll still to be written is written, and a
 * page with no place yet keeps what the box shows of it, as he last saw it.
 *
 * Restores: before paint whenever the box shows a page (mount, another page, the
 * other view). A page with a kept place goes back there: the first kept row it
 * draws at the same height, or its end when the reader left it at the end. A kept
 * row outside the box's render window moves the window to it first. Then it holds
 * that place against late layout (row heights, pictures, the map gutter, a new width) until
 * the reader moves, at most HOLD_MS, and owns the landing meanwhile: the
 * initial-load bottom pin and the forced load scrolls stand down (`held`).
 */
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import { isShown, RouteShownSignalContext, whileShown } from '@/contexts/RouteShownContext';
import { afterLayout } from '@/utils/after-layout';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { applyPlace, flushPlaces, getPlace, placeDrift, readPlace, setPlace, type ReadingPlace } from './reading-place';
import { READER_SCROLL_EVENT } from './phone-session-layer';
import { wheelAsks, wheelOwed } from './wheel-owed';

const RECORD_QUIET_MS = 150;
const HOLD_MS = 1500;
/** The hold lasts this long after the box last moved on screen, up to HOLD_MAX_MS. */
const HOLD_SETTLE_MS = 300;
const HOLD_MAX_MS = 4000;
/** What lands late above the kept row moves it with the box standing still (the lines a slow read
 *  draws into rows already shown, a thread's card opening over the box's top): the hold goes on
 *  this long after it last put the row back for that, up to HOLD_LATE_MAX_MS, so what lands next
 *  is put back too; and it does not end while rows still wait for such content (`loading`).
 *  2026-12-13, the user's chat on a busy host: the lines came 2.3 to 3.2 s after a reload (6.4 s
 *  on a cold one) and a card a second after them, both after the hold's 1.5 s, and the reader came
 *  back 100 to 332 px off (5 reloads of 13). The reader's own input still ends the hold at once. */
const HOLD_LATE_MS = 1500;
const HOLD_LATE_MAX_MS = 10_000;
/** The longest a kept place waits for its rows (a slow load, an older page of history);
 *  rows that arrive in time are always tried first. */
const PENDING_MS = 30_000;
const HOLD_STOPPERS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
/** A scroll this soon after the reader's input in the box is his. */
const INPUT_SCROLL_MS = 1000;
const BOX_INPUTS = ['wheel', 'touchstart', 'touchmove'] as const;
/**
 * A scroll that goes on from his own, the same way, is his: a fling's momentum, which a phone and
 * a trackpad run on for seconds after the finger left (2026-11-25: a fling that coasted past
 * INPUT_SCROLL_MS was kept where the second ran out, mid-way). Read by direction, not by the gap
 * between frames: a busy page (a recording, a headless WebKit) skips frames. The run ends with a
 * press or a key anywhere (what scrolls after a click is the click's doing: a page it opens, a send's
 * landing), a scroll not his, a turn of direction, another page shown, or MOMENTUM_MAX_MS after his
 * own wheel or touch on the box.
 */
const MOMENTUM_MAX_MS = 3000;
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

  const record = useCallback(() => {
    clearTimeout(recordTimer.current);
    recordTimer.current = undefined;
    const el = containerRef.current;
    const key = keyRef.current;
    if (!shown() || !el || key === null || pending.current || hold.current) return;
    const place = readPlace(el, boxId);
    if (!place || (!place.atBottom && place.rows.length === 0)) return;
    setPlace(argsRef.current.sessionId, key, place);
    recordOwed.current = false;
  }, [containerRef, boxId]);

  const stopHold = useCallback(() => {
    hold.current?.stop();
    hold.current = null;
  }, []);

  /** Keep `el` at `place` every frame until the reader moves or HOLD_MS pass. */
  const startHold = useCallback((el: HTMLElement, place: ReadingPlace) => {
    stopHold();
    let raf = 0;
    let first = true;
    const startedAt = performance.now();
    let until = startedAt + HOLD_MS;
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
      for (const t of HOLD_STOPPERS) el.removeEventListener(t, onInput);
      el.removeEventListener(READER_SCROLL_EVENT, onMoved);
      if (hold.current?.stop !== stop) return;
      hold.current = null;
      argsRef.current.onLanded?.();
    };
    // The key or press that brought this page back is still being dispatched
    // (a listener added now hears it): only input after the hold began is his.
    function onInput(e: Event) { if (e.timeStamp > startedAt) stop(); }
    for (const t of HOLD_STOPPERS) el.addEventListener(t, onInput, { passive: true });
    // Someone moved the reader on purpose and told the box (the find bar going to its match, the
    // phone's turn start): the box is theirs. Not this hold's own tell, which only ends the load's pin.
    let telling = false;
    function onMoved() { if (!telling) stop(); }
    el.addEventListener(READER_SCROLL_EVENT, onMoved);
    // The box still settling (a path bar leaving above it, a column opening beside it): hold on.
    const settling = () => { until = Math.max(until, Math.min(startedAt + HOLD_MAX_MS, performance.now() + HOLD_SETTLE_MS)); };
    /** Where this hold last left the box. */
    let leftAt = el.scrollTop;
    const follow = () => {
      if (el.clientWidth !== width) { width = el.clientWidth; settling(); }
      const drift = placeDrift(el, place, boxId);
      if (drift !== null && Math.abs(drift) > 1) {
        el.scrollTop += drift;
        // The kept row is back, with the box somewhere else than this hold last left it: something
        // landed late above it, and the next thing to land is put back too. A box that was scrolled
        // with no word of it (a window step) ends where it was, and gets no more time; nor a row
        // the box cannot reach (it stands at its end: the write moved nothing, and every frame
        // would ask for more).
        if (Math.abs(el.scrollTop - leftAt) >= 1) until = Math.max(until, Math.min(startedAt + HOLD_LATE_MAX_MS, performance.now() + HOLD_LATE_MS));
      }
      leftAt = el.scrollTop;
    };
    const tick = () => {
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
      // Not while rows still wait for their late content: what it brings is this hold's to put back.
      if (now > until && !(now < startedAt + HOLD_LATE_MAX_MS && argsRef.current.loading?.())) { stop(); return; }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    hold.current = { stop, follow, place };
  }, [isAtBottom, stopHold, boxId]);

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
    if (pending.current) tryRestore();
  }, [renderNonce, loaded, older, tryRestore]);

  // Recording, while the page is on show.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    return whileShown(shownSignal, () => {
      let inputAt = -Infinity;
      let inputWidth = -1;
      /** The way his own run moves (1 down, -1 up), 0 when none goes on; the box's last scrollTop
       *  (null until read). Read once the frame has laid the page out (after-layout.ts), not as the
       *  page is shown: this runs before the frame on a switch, and its read laid out the whole page
       *  the switch drew (2026-12-13: one forced layout per Home > Org switch). */
      let runDir = 0;
      let lastTop: number | null = null;
      afterLayout(() => { if (lastTop === null) lastTop = el.scrollTop; });
      let boxInputAt = -Infinity;
      // What his wheel asked and the box has not moved yet: WebKit can bring that scroll seconds
      // after the wheel, and it is still his (wheel-owed.ts).
      const owed = wheelOwed();
      // His input: a wheel or a finger on the box, a press or a key anywhere (a
      // jump he clicks moves the box too: the outline, a pin, the find bar), except
      // typing into the composer. A click that shows another page in this box
      // starts a new showing (`shownAt`), so the landing it causes is not his.
      const onInput = (e: Event) => {
        if (!shown()) return;
        // A press or a key anywhere ends his scroll's run, the composer's too (a send's landing
        // that follows is not his momentum).
        if (e.type === 'pointerdown' || e.type === 'keydown') { runDir = 0; owed.clear(); }
        if (e.type === 'keydown') {
          const t = e.target as HTMLElement | null;
          if (t && t.closest('textarea, [contenteditable="true"], [contenteditable=""]')) return;
        }
        inputAt = performance.now();
        inputWidth = el.clientWidth;
        // His wheel or finger on the box: the momentum window counts from it, never from a press.
        if (e.type === 'wheel' || e.type === 'touchstart' || e.type === 'touchmove') boxInputAt = inputAt;
        if (e.type === 'wheel') owed.asked(wheelAsks(el, e as WheelEvent), inputAt);
      };
      const onScroll = () => {
        if (!shown()) return;
        // Only his scroll writes. A scroll the layout made (a list opening narrows
        // the box and the text rewraps) is no place of his, even right after a click.
        // A fling's momentum goes on from his own scroll, the same way (MOMENTUM_MAX_MS).
        const t = performance.now();
        const top = el.scrollTop;
        const by = lastTop === null ? 0 : top - lastTop;
        const dir = Math.sign(by);
        lastTop = top;
        // Taken first: what his wheel's own scroll moved is no longer owed, whichever rule hears it.
        const fromWheel = owed.takes(by, t, shownAt.current);
        const his = (t - inputAt < INPUT_SCROLL_MS && inputAt > shownAt.current)
          || (runDir !== 0 && dir === runDir && t - boxInputAt < MOMENTUM_MAX_MS && boxInputAt > shownAt.current)
          || fromWheel;
        // A momentum goes on from his scroll, which came late: its window counts from here.
        if (fromWheel) boxInputAt = t;
        if (!his || el.clientWidth !== inputWidth) {
          runDir = 0;
          // Moved since by something else: what the box shows is no longer his.
          if (dirty.current && recordTimer.current === undefined) moved.current = true;
          return;
        }
        if (dir !== 0) runDir = dir;
        dirty.current = true;
        moved.current = false;
        clearTimeout(recordTimer.current);
        recordTimer.current = setTimeout(record, RECORD_QUIET_MS);
      };
      // Capture phase: before the click's own handler opens another page.
      const now = () => { runDir = 0; if (dirty.current && !moved.current && !hold.current) record(); };
      // A page leaving runs no timer: his last scroll is written before it goes (flushPlaces).
      // A phone hides a page before it throws it away and seldom says pagehide, and a hidden
      // page's timers stop: hidden is a leave too.
      const leave = () => { if (recordTimer.current !== undefined && !moved.current) record(); flushPlaces(); };
      const onHidden = () => { if (document.visibilityState === 'hidden') leave(); };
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
  }, [containerRef, record, sessionId, shownSignal]);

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
