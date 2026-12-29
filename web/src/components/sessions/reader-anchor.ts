/**
 * The reader's place in a session chat, held across everything that changes the rows.
 *
 * The chat box has `overflow-anchor: none` (and WebKit anchors nothing), so whenever something above
 * the line a reader reads changes height, the box keeps its scroll offset and that line moves. Each
 * cause used to get a hold of its own, with an anchor of its own (a window step, a row absorbed, a
 * fold, the hidden lines a slow read brings), and what had none moved the line: a thread card that
 * gains rows when its store answers, an image that loads, a code block laid out late, a tool result
 * filled into a row already drawn. 2026-12-12, the user's chat: 68 px, and up to 704 px; measured
 * with nothing holding: 200 px for a row 200 px taller, 152 px for a picture, 115 px for two cards.
 *
 * Here is the one hold. It keeps ONE place, what the reader is looking at:
 *   - the line of text at the middle of the box, with the next few after it. What lands above it
 *     moves the rows above it up and leaves it still; what lands under it moves only what is under
 *     it; so less than half of the view ever moves. A row is no anchor: late lines stand INSIDE
 *     the row they belong to, above its words. A line drawn again as another element (a reply drawn
 *     as written, a streamed reply on each delta) is found by its row, tag, words and place among
 *     those;
 *   - the first rows in view, for when none of those lines is drawn any more;
 *   - for a moment after a press on a control in the box, that control: what a press opens grows
 *     away from the pointer, and the thing pressed stays under it (holding the middle would take a
 *     control above it away);
 *   - after a jump to a message, that message, while its top is in view, until the reader scrolls
 *     on or the box has been still for a while: what lands late inside it, above the middle,
 *     would else move the message the jump just showed (`at`; 2026-12-13: 68 px, with the middle
 *     line held).
 * The place is read while nothing is changing (never in render), moves with every scroll, and is
 * put back (`settle`) after each commit of the chat, before it paints, and whenever a row changes
 * size by itself (a ResizeObserver over the rows: a child's own commit, a picture, a code block)
 * or the room the rows have in the box does (the padding that clears what lies over its top).
 *
 * Whoever MOVES the reader is not held: a jump, the live end, a kept place landing (`reading` says
 * when; once it is over, `landed`), a window step that leaves the box where it is on purpose
 * (`moved`), a scroll in flight (the reader's, or a smooth jump: a write would stop it half way),
 * and any writer that moved the box since the place was read: its place stands and is read as the
 * new one. A change of the box's own size is line-anchor.ts's.
 *
 * The holds that came before this one each keep a row of their own (a fold's first row, a row
 * absorbed, a window step's top row). With this hold on they ask it first (`put`): the one place
 * goes back and they write nothing; only when it holds none, or none of it is drawn any more, do
 * they keep their row (and say so: `held`, `moved`).
 */
import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import type { RouteShownSignal } from '@/contexts/RouteShownContext';
import { LAYER_RELEASE_ATTR } from '@/utils/layer-release-mark';
import { endLayerRelease, layerReleaseOut } from './release-offscreen-layers';
import { pointerHeld } from '@/utils/still-watch';
import { ROWS_HELD_EVENT } from './line-anchor';
import { keepFrom, placeShift, pressable, readerPlaceIn, sendsInto, type ReaderPlace } from './reader-place';
import { pressOnScrollbar } from '@/utils/scrollbar-press';

/** Frames a write made in the ResizeObserver phase is watched: WebKit can take it back at the frame's commit. */
const CHASE_FRAMES = 4;
/** The box is still once no scroll came for this long (SessionChatHistory's STEP_SCROLL_QUIET_MS). */
export const SCROLL_QUIET_MS = 150;
/** How long a pressed control is the place: what the press opens is drawn by then. */
export const PRESS_MS = 2000;
/** The longest a send's block stays the place: a send that took longer has let the card go (chat-card-reply-model.ts SENDING_HOLD_MS). */
export const SEND_HOLD_MS = 30_000;
/** How long a jump's target is the place once the box is still: what the jump brings late (the
 *  lines a slow read draws into the rows it showed) is drawn by then; after it the reader reads on,
 *  and what grows above the line they read must not move it. */
export const JUMP_MS = 10_000;
/** The keys that scroll the box. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
/**
 * The class of a live row's wrapper (SessionChatHistory.tsx), which draws no box of its own
 * (globals.css: `display: contents`): the rows in it are watched, not it. Told by its class, never
 * by its style: a row added under the chat is looked at right after the commit that added it, and
 * asking its style there has the browser work out the style of all that commit changed, before the
 * frame does (2026-12-14, WebKit, Org > Home: 'getComputedStyle div.session-msg-bare' and
 * '... div.session-msg--threaded', a forced layout in the switch for each row added).
 * tests/web/live-row-wrapper.test.ts holds this name, the chat's wrapper and the stylesheet's rule
 * for it to one source.
 */
export const LIVE_ROW_CLASS = 'session-live-row';
export interface ReaderAnchorArgs {
  boxRef: RefObject<HTMLElement | null>;
  /** The chat this box draws: a place never crosses to another chat. */
  chat: string;
  /** The reader is somewhere to be held: off the chat's end, the page shown, and nothing landing
   *  the box (a jump, a kept place, a pass to the end). Asked whenever a place is read or put back. */
  reading: () => boolean;
  /** The page the box is on (null: always shown): a page that shows again has its place read again. */
  shown?: RouteShownSignal | null;
  /** The box was scrolled by `by` to put the place back; `why`: 'commit' or 'resize'. */
  onPut?: (by: number, why: 'commit' | 'resize') => void;
  /** Read in a commit: the box has a new size, and the browser brought it up to its end at `top`
   *  (its rows shorter in all: `clampedSince`), no writer's move. That layout may be one no
   *  ResizeObserver delivery sees: the box laid out again before the frame (useLineAnchor `clampedTo`). */
  onClamped?: (top: number) => void;
}
export interface ReaderAnchor {
  /** After a commit of the chat, as its last layout effect: the place goes back where it stood. */
  settle(): void;
  /** This commit moved the reader on purpose, or left the box where it is on purpose (a window
   *  step): the place is what the box shows after it. Called before `settle`. */
  moved(): void;
  /** A hold of this commit scrolled the box to keep a row of its own where it was: the reader was
   *  not moved, and the line is still to put back. Called right after that write, before `settle`. */
  held(): void;
  /** A hold of this commit that keeps a row of its own (a fold, a row absorbed, a window step)
   *  asks before it writes: true when the one place was put back where it stood, and the hold
   *  writes nothing; false, with nothing changed, when this hold has none to put back (it is off,
   *  the reader is not reading, another writer moved the box, the box is scrolling, or nothing of
   *  the place is drawn any more): the hold then keeps its row. `step`: a window step, which opens
   *  rows between a control just pressed ("Load earlier turns") and what the reader reads: that
   *  control is no place for it. */
  put(step?: boolean): boolean;
  /** A landing that held the box is over (a kept place's hold): what the box shows now is the
   *  place, read at once (no commit follows, and what grows next is to be put back). */
  landed(): void;
  /** A jump is about to scroll the box to `el` (a message, or the passage in it): it is the place
   *  through the jump's own scroll and until the reader scrolls on, or JUMP_MS after the box was
   *  last scrolled. Called before that scroll. Null: no jump's target is the place any more (Back).
   *  `again`: what the target is drawn as now, once `el` left the page (a row drawn again as
   *  another element); left out, the row that wears `el`'s `data-message-id`. */
  at(el: Element | null, again?: () => Element | null): void;
  /** How far the place stands now from where it stood, in px down; null when none is held, the reader is not
   *  reading, the box was moved or got another size since it was read, or none of it is drawn any more.
   *  Reads only. The one rule for every writer of the box asks it around each write (utils/still-watch.ts). */
  far(): number | null;
  /** Whether a box that got taller or shorter now, its width the same, is this hold's to put back: the line anchor then leaves it alone (one owner). */
  holds(): boolean;
}

const NO_ANCHOR: ReaderAnchor = { settle() {}, moved() {}, held() {}, put: () => false, landed() {}, at() {}, far: () => null, holds: () => false };
/** The hook's one answer for the component's life: it keeps the door, never a render. */
const through = (door: RefObject<ReaderAnchor>): ReaderAnchor => ({
  settle: () => door.current.settle(),
  moved: () => door.current.moved(),
  held: () => door.current.held(),
  put: (step) => door.current.put(step),
  landed: () => door.current.landed(),
  at: (el, again) => door.current.at(el, again),
  far: () => door.current.far(),
  holds: () => door.current.holds(),
});
const now = (): number => performance.now();

/** Holds the reader's place in the box (see the top of this file). `on` false: nothing is read or written. */
export function useReaderAnchor({ boxRef, chat, reading, shown, onPut, onClamped }: ReaderAnchorArgs, on: boolean): ReaderAnchor {
  const live = useRef({ reading, onPut, onClamped });
  live.current = { reading, onPut, onClamped };
  const door = useRef<ReaderAnchor>(NO_ANCHOR);
  // A layout effect: the place of another chat is gone before this chat's first commit settles.
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!on || !box) return;
    let place: ReaderPlace | null = null;
    /** The control the reader pressed (the place for PRESS_MS), or a jump's target: until they scroll on. */
    let pressed: Element | null = null;
    let pressTimer: ReturnType<typeof setTimeout> | undefined;
    /** `pressed` is a jump's target, with what finds it once it was drawn again. Only the reader's own
     *  input lets go of it: the jump's scroll is told by scroll events alone, like a reader's by a
     *  key, and its frames come far apart on a busy page, so no gap between them says whose it is. */
    let jump: { again: () => Element | null } | null = null;
    /** `pressed` is the block a send draws into, sent from a field in view (`press` with `send`):
     *  held by its top, in view or not. */
    let sends = false;
    /** The box's size when the place was read. */
    let w = box.clientWidth;
    let h = box.clientHeight;
    /** Where the box's top stood on the screen then: a strip or a banner that comes or goes over it moves no line he sees. */
    let edge = box.getBoundingClientRect().top;
    /** A write made in the ResizeObserver phase, watched for a few frames. */
    let chase: { before: number; wrote: number; frames: number; raf: number } | null = null;
    /** Where a hold of this commit left the box (`held`), until this commit settles: no move of the reader. */
    let heldTop = NaN;
    /** The last scroll event that told of a move (this hold's own writes tell of none: the place is read after each). */
    let scrolledAt = -Infinity;
    /** The frame that looks again for a jump's target the chat was not reading at (`seekTarget`). */
    let seek = 0;
    /** When it stops looking: a jump's time from the jump itself, which no scroll renews. */
    let seekUntil = 0;

    const stopChase = () => {
      if (chase?.raf) cancelAnimationFrame(chase.raf);
      chase = null;
    };
    /** The place is what the box shows now. Nothing is measured while the reader is not reading
     *  (a chat that follows its end commits on every word of a reply). */
    const adopt = () => {
      if (!live.current.reading()) { place = null; return; }
      // A jump's target drawn again as another element: what it is drawn as now.
      if (jump && pressed && !pressed.isConnected) pressed = jump.again();
      w = box.clientWidth;
      h = box.clientHeight;
      edge = box.getBoundingClientRect().top;
      place = h > 0 ? readerPlaceIn(box, pressed, sends) : null;
    };
    /**
     * A jump's target read while the chat was not reading (the jump starts at the chat's end, or
     * the window of drawn rows is still stepping to the target) is read again once a frame until
     * it is: nothing tells when the chat reads again, and a jump some engines make in one scroll
     * sends no later event to read it at (2026-12-13, WebKit, the user's chat copy: the target was
     * never read, and a row growing above it four seconds later moved it 160 px). Ends with the
     * jump (its time, or the reader scrolling on), and JUMP_MS after the jump was made at the
     * latest: each scroll renews the jump's own time, and a reply streaming at the chat's end
     * scrolls on every word, so a look a frame would otherwise last as long as the reply.
     */
    const seekTarget = () => {
      if (seek || place || !jump || now() > seekUntil) return;
      const look = () => {
        seek = 0;
        if (place || !jump) return;
        adopt();
        if (!place && now() <= seekUntil) seek = requestAnimationFrame(look);
      };
      seek = requestAnimationFrame(look);
    };
    /** The browser itself brought the box up to its new end: the rows got shorter in all, and the
     *  box stands at its end, higher than it was. Never a reader's small scroll up from the end. */
    const clampedSince = (p: ReaderPlace, top: number) => {
      const full = box.scrollHeight;
      return top < p.scrollTop && full < p.scrollHeight && top >= full - box.clientHeight - 1;
    };
    /** `placeShift` as he sees it: with how far the box itself went on the screen. As useLineAnchor: what comes in over a chat at its very top pushes it down. */
    const offPlace = (p: ReaderPlace) => {
      const shift = placeShift(box, p), down = box.getBoundingClientRect().top - edge;
      if (shift && (down < 0 || box.scrollTop > 0)) shift.by += down;
      return shift;
    };
    const watchWrite = (before: number, wrote: number) => {
      stopChase();
      const tick = () => {
        const c = chase;
        if (!c) return;
        c.raf = 0;
        const top = box.scrollTop;
        // Neither where this hold left the box nor where it was before: another writer's place stands.
        if (top !== c.wrote && top !== c.before) { chase = null; return; }
        if (top === c.before) box.scrollTop = c.wrote;
        if (--c.frames > 0) c.raf = requestAnimationFrame(tick);
        else chase = null;
      };
      chase = { before, wrote, frames: CHASE_FRAMES, raf: requestAnimationFrame(tick) };
    };
    /**
     * Put the place back where it stood. Else, with nothing changed, why not: 'none' no place is
     * held or the reader is not reading; 'theirs' not this hold's to put back: the box changed width
     * (line-anchor.ts keeps its top line; a box only taller or shorter, a field that grew or a strip over it, is this hold's:
     * a row over the middle that grew in the same frame moved his line by all of it, 2026-12-29, 259 px), another writer moved it since the place was read (a
     * jump, a window step; `theirs`: where a hold of this commit left it, which is no move), or it
     * is scrolling (the reader's own scroll, a smooth jump: a write would stop it half way);
     * 'gone' nothing of the place is drawn any more.
     */
    const putBack = (why: 'commit' | 'resize', theirs: number): 'put' | 'none' | 'theirs' | 'gone' => {
      const p = place;
      if (!p || !live.current.reading()) return 'none';
      // WebKit took this hold's last write back: it stands again before anything is measured.
      if (chase && box.scrollTop === chase.before) box.scrollTop = chase.wrote;
      const top = box.scrollTop;
      const kept = top === p.scrollTop || clampedSince(p, top) || top === theirs;
      const wider = box.clientWidth !== w, resized = wider || box.clientHeight !== h;
      // In a commit: what the box's own observer will see (`resize`) is that observer's to judge.
      const clamped = resized && why === 'commit' && clampedSince(p, top);
      if (clamped) live.current.onClamped?.(top);
      // A divider in his hand takes the box and its lines along (line-anchor.ts pushedDown).
      if (wider || clamped || (resized && pointerHeld()) || !kept || now() - scrolledAt < SCROLL_QUIET_MS) return 'theirs';
      // Rows WebKit's layer release has out for this frame keep the height they went out with:
      // what this commit drew into them would take its room a frame later. They come back first.
      // (A row that changes size by itself tells the observer again when it is back.)
      if (why === 'commit' && layerReleaseOut(box)) endLayerRelease(box);
      const shift = offPlace(p);
      if (!shift) return 'gone';
      if (Math.abs(shift.by) < 0.5) {
        if (resized || top !== p.scrollTop) adopt();
        else { keepFrom(box, p, shift.mark, shift.el); p.scrollHeight = box.scrollHeight; }
        return 'put';
      }
      box.scrollTop = top + shift.by;
      const wrote = box.scrollTop;
      adopt();
      if (wrote === top) return 'put';
      live.current.onPut?.(wrote - top, why);
      if (why === 'resize') watchWrite(top, wrote);
      return 'put';
    };
    /** Put the place back where it stood; whatever happens, `place` is true for the box after it:
     *  where it was not put back, what the box shows now is the place. */
    const settle = (why: 'commit' | 'resize') => {
      const theirs = heldTop;
      heldTop = NaN;
      const did = putBack(why, theirs);
      if (did === 'theirs') stopChase();
      if (did !== 'put') { adopt(); seekTarget(); }
    };

    const onScroll = () => {
      const top = box.scrollTop;
      if (chase && (top === chase.wrote || top === chase.before)) return;
      stopChase();
      const p = place;
      const by = p ? top - p.scrollTop : NaN;
      if (by === 0) return;
      // The browser's own clamp after rows got shorter (WebKit tells of it before the observer
      // runs): the rows did not move with it, the place goes back now.
      if (p && clampedSince(p, top)) { settle('resize'); return; }
      scrolledAt = now();
      // The jump's time runs from the box's last scroll: its own scroll may take long on a busy page.
      if (jump) { clearTimeout(pressTimer); pressTimer = setTimeout(toMiddle, JUMP_MS); }
      if (!p) { adopt(); seekTarget(); return; }
      // The rows moved with the box: so did the place. A quarter of a screen on, the lines it
      // names are no longer what the reader looks at: it is read again.
      for (const m of p.lines) m.top -= by;
      for (const m of p.rows) m.top -= by;
      p.scrollTop = top;
      p.moved += by;
      if (Math.abs(p.moved) > h / 4) {
        if (!jump) letGo();
        adopt();
      }
    };
    /** The pressed control is the place no more. */
    const letGo = () => {
      clearTimeout(pressTimer);
      pressed = null;
      jump = null;
      sends = false;
    };
    /** The middle is the place again, read as the box stands (what is not settled yet goes back first). */
    const toMiddle = () => {
      if (!pressed) return;
      letGo();
      settle('resize');
      adopt();
    };
    // The reader scrolls on: before the box moves, the place is the middle again.
    const scrollsOn = () => {
      toMiddle();
      scrolledAt = now();
    };
    /** `send`: Enter, which in a field of a block that draws what it sends (sendsInto) holds that
     *  block's top, for as long as the field is there (SEND_HOLD_MS at most: a row left open by a
     *  refused send gives the middle back): what the send draws lands under that top. A top above
     *  the view is held too (`sends`), but only for a field in view at the Enter: what a field
     *  scrolled off above the view sends lands above the view, where that top would move every
     *  line the reader does see, and the middle is the place as before. */
    const press = (target: EventTarget | null, send = false) => {
      const el = target instanceof Element ? pressable(box, target) : null;
      if (!el) return;
      settle('resize');
      letGo();
      const into = send ? sendsInto(el) : null;
      pressed = into ?? el;
      const field = el.getBoundingClientRect();
      const edge = box.getBoundingClientRect();
      sends = !!into && field.top >= edge.top - 1 && field.top < edge.bottom;
      const until = now() + SEND_HOLD_MS;
      const due = () => { if (into && el.isConnected && pressed === into && now() < until) pressTimer = setTimeout(due, PRESS_MS); else toMiddle(); };
      pressTimer = setTimeout(due, PRESS_MS);
      adopt();
    };
    // The reader scrolls on from a jump's target with the box's own scrollbar (never its padding or the
    // room between rows, which hit the box too: utils/scrollbar-press.ts), or with a key (below).
    const onPointerDown = (e: Event) => { if (jump && pressOnScrollbar(e, box)) scrollsOn(); else press(e.target); };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') press(document.activeElement, e.key === 'Enter' && !e.shiftKey && !e.isComposing); };
    // A key that scrolls the box reaches it only with the focus inside it: with the focus on the
    // page the browser scrolls the box last pressed, and the key is the page's. Typing is no scroll.
    const onPageKey = (e: KeyboardEvent) => {
      if (!jump || !SCROLL_KEYS.has(e.key)) return;
      if (e.target instanceof Element && e.target.closest('textarea, input, select, [contenteditable="true"], [contenteditable=""]')) return;
      scrollsOn();
    };
    // A part outside the box scrolled it to keep its rows where they stand (the top over the chat): the rows did not move
    // with it, so neither did the place (2026-12-24: taken for the reader's scroll, it was put back 44 px off two seconds later).
    const onRowsHeld = () => {
      const p = place;
      const top = box.scrollTop;
      if (!p) return;
      p.scrollTop = top;
    };
    box.addEventListener(ROWS_HELD_EVENT, onRowsHeld);
    box.addEventListener('scroll', onScroll, { passive: true });
    box.addEventListener('wheel', scrollsOn, { passive: true });
    box.addEventListener('touchmove', scrollsOn, { passive: true });
    box.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });
    box.addEventListener('keydown', onKeyDown, { capture: true });
    document.addEventListener('keydown', onPageKey, { capture: true, passive: true });

    // A row that changes size by itself: a child's own commit (a thread card when its store
    // answers), a picture, a code block laid out late. After layout, before the frame is drawn.
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
      // A row the layer release has out keeps its height on purpose: that pass's doing, no growth.
      if (entries.every((e) => e.target.hasAttribute(LAYER_RELEASE_ATTR))) return;
      settle('resize');
    });
    const rows = sizes && typeof MutationObserver !== 'undefined' ? new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.removedNodes) if (n instanceof Element) unwatch(n);
        for (const n of r.addedNodes) if (n instanceof Element) watch(n);
      }
    }) : null;
    /** Watch a row's size; a live row's wrapper, with no box of its own, is watched by its children,
     *  those it has and those it gets. */
    const watch = (el: Element) => {
      if (!sizes) return;
      if (el.classList.contains(LIVE_ROW_CLASS)) {
        rows?.observe(el, { childList: true });
        for (const child of el.children) watch(child);
      } else {
        // Its border box: a row whose own padding changes moves what is under it, with no content box
        // changed (2026-12-28: 240 px, tests/e2e/browser/chat-still-while-reading.spec.ts).
        sizes.observe(el, { box: 'border-box' });
      }
    };
    /** A row that left the chat is let go of, with what a wrapper was watched by: an observer keeps its targets. */
    const unwatch = (el: Element) => {
      if (!sizes) return;
      if (el.classList.contains(LIVE_ROW_CLASS)) for (const child of el.children) unwatch(child);
      else sizes.unobserve(el);
    };
    rows?.observe(box, { childList: true });
    for (const row of box.children) watch(row);
    // The box's own room: what lies over its top (the header, the strip under it: its padding)
    // gets taller when a thread's card loads, and every row moves down with no row changing size
    // (2026-12-13, the user's chat: 332 px, a second after a reload).
    sizes?.observe(box);
    // And its border box: a change of the size `putBack` compares (clientWidth, clientHeight) that
    // its padding alone makes, the content box the same (the bottom padding, 2026-12-20, WebKit, the
    // exit of full screen: 794 to 790 px). Unseen, the size read stayed the old one, and the next row
    // that grew above the reader was taken for a change of the box's size, left to the line anchor,
    // which had seen none either: the reader's line went 18 px down. Seen, it is the line anchor's
    // (useLineAnchor watches the same box) and the size read is the new one.
    const frame = sizes ? new ResizeObserver(() => settle('resize')) : null;
    frame?.observe(box, { box: 'border-box' });

    door.current = {
      settle: () => settle('commit'),
      // A jump's target stays the place: the window steps to draw it, and again as rows come in above it.
      moved: () => { stopChase(); if (!jump) letGo(); place = null; seekTarget(); },
      held: () => { heldTop = box.scrollTop; },
      put: (step) => !(step && pressed && !jump) && putBack('commit', heldTop) === 'put',
      // A control pressed stays the place: the press that ended the landing is heard here first.
      landed: () => { stopChase(); adopt(); seekTarget(); },
      at: (el, again) => {
        stopChase();
        const had = jump;
        letGo();
        if (el) {
          pressed = el;
          const key = el.getAttribute('data-message-id');
          jump = { again: again ?? (() => (key ? box.querySelector(`[data-message-id="${CSS.escape(key)}"]`) : null)) };
          pressTimer = setTimeout(toMiddle, JUMP_MS);
          seekUntil = now() + JUMP_MS;
        } else if (!had) return;
        adopt();
        seekTarget();
      },
      far: () => {
        if (!place || !live.current.reading() || box.clientWidth !== w) return null;
        // A write not yet told of is what is asked about.
        return offPlace(place)?.by ?? null;
      },
      holds: () => !!place && live.current.reading() && box.clientWidth === w && box.scrollTop === place.scrollTop && !pointerHeld() && now() - scrolledAt >= SCROLL_QUIET_MS,
    };
    adopt();
    // Shown again: what the box shows now is the place (nothing was read while it was away).
    const unwatchShown = shown?.watch((here) => { if (here) { stopChase(); adopt(); } });
    return () => {
      unwatchShown?.();
      door.current = NO_ANCHOR;
      stopChase();
      if (seek) cancelAnimationFrame(seek);
      clearTimeout(pressTimer);
      sizes?.disconnect();
      frame?.disconnect();
      rows?.disconnect();
      box.removeEventListener(ROWS_HELD_EVENT, onRowsHeld);
      box.removeEventListener('scroll', onScroll);
      box.removeEventListener('wheel', scrollsOn);
      box.removeEventListener('touchmove', scrollsOn);
      box.removeEventListener('pointerdown', onPointerDown, { capture: true });
      box.removeEventListener('keydown', onKeyDown, { capture: true });
      document.removeEventListener('keydown', onPageKey, { capture: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the box of this chat, once
  }, [boxRef, chat, on, shown]);
  return useMemo(() => through(door), []);
}
