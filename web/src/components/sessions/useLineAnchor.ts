/**
 * Holds a timeline's top line across a change of its box's size (line-anchor.ts
 * has the why). Runs for every SessionChatHistory: the panel's own timeline, the
 * reading pane of the split, a Tree Mode page.
 *
 * Reads the anchor while nothing changes the box's size: after each scroll and
 * each change of the rows (once a frame at most), never in a frame whose layout
 * already has the new size (the box's size is checked against the last one seen).
 * When the box's size changes, the ResizeObserver callback (after layout, before
 * paint) puts the anchored line back, so no frame shows the moved text.
 * Not while a kept place's landing holds the box (useReadingPlace `resized`): the
 * landing puts its own row back in the new size. A box that
 * follows the end goes to its end instead when its width changed (a rewrap); a
 * change of height alone stays with the follow paths that own it (SessionChatHistory
 * Path B-2). While it follows, no anchor is read at all (nothing would use it).
 *
 * The same character stays the anchor while its line has not moved: a fresh read
 * after a resize would take the first character of the line in the NEW width, which
 * in the old width sits a line higher, so each fullscreen round would creep one line
 * up (seen in WebKit).
 *
 * WebKit can revert a scrollTop written in the ResizeObserver phase at the frame's
 * commit (SessionChatHistory's shrink pin has the measurement), so the same anchor
 * is applied again for a few frames, unless another writer moved the box meanwhile
 * (the load's bottom pin, a jump): that writer's place stands.
 *
 * WebKit also dispatches the scroll event of the clamp a shrink of the rows causes
 * BEFORE the ResizeObserver callback, and the follow paths take that clamp to the
 * end as the reader arriving there (2026-11-16, side by side back to stacked: the
 * chat jumped to its end). So whether the box followed is the state before the
 * change, and a line put back off the end announces the reader's place
 * (READER_SCROLL_EVENT: the scroll handler records the leave, the load pin stops).
 *
 * A line the box cannot bring back to its place (a wider box made the rows below it
 * shorter than the box: the scroll stops at the end) stays the anchor: the next
 * resize (fullscreen off again) puts that line back, not the end the clamp left.
 * The reader's own input, or a new row after it, lets go of it (older rows drawn in above are no news).
 *
 * A width the box leaves and comes back to (the session's Files window opens and the chat is a
 * narrow column, then it closes) brings the reader back to the line read before it left: the anchor
 * read at that width is kept (`origin`) while the box is away, and put back when the width is that
 * one again. Away, the anchor is read again whenever what lies over the box's top changes height
 * (a thread's card wraps again in the narrow column), and that line, read in the other wrap under
 * another edge, is not the line the reader was on: putting it back would land many pixels off
 * after a single round. The reader's own scroll while away, or any other writer's,
 * lets go of it: the place they made there is theirs.
 *
 * This hook's own writes are never another writer's: a second change of the box's size while the
 * first one's line is still being put back (the narrow column settles over a few frames) goes on
 * with the same line. Reading "scrolled since the anchor was read" off its own write would
 * take a fresh line there, mid change. Where the box stood before that write is this hook's too:
 * WebKit's revert takes the box back there, and a resize that finds it there goes on with the line.
 *
 * Whether somebody else moved the box while it was away is judged in the frames between the
 * resizes, never in the frame that brings the width back: there the browser moves the box itself.
 * WebKit lays the page out more than once in that frame and clamps the box to the end of a layout
 * in between, which is not the end of the final one, so no rule tells that clamp from a writer
 * (2026-12-13, WebKit run: the box left 34 px short of its end read as another writer's place, the
 * kept line was let go of and nothing was put back, 1754 px off).
 *
 * What grows while the box is away, between its top line and the line the reader anchor holds,
 * stays between them: back at the width, the top line stands where it stood and the line read
 * lower by what grew. Letting go of the kept line there would leave the other wrap's top line,
 * which is further off.
 *
 * A notice that comes in over the box, or goes, moves the box's top edge and changes nothing else: at the
 * same width the line stays where it stands on the screen, not at the same distance from the edge
 * (2026-12-24, QA: "This session's folder is gone" pushed the chat down 170 px, 260 on a phone, under
 * his eyes). A box at its very start makes way for what comes: its first rows are never covered.
 * Not while a new width still settles (its chase has not ended): the panel's header, wrapped into one
 * more row some frames after the chat came back narrow, is that width's own layout, and the line keeps
 * its distance from the edge (2026-12-24: 19 px higher in the box after each round of full screen).
 *
 * Rows WebKit's layer release has out of the layout when the size changes (release-offscreen-layers.ts)
 * keep the height they had in the old size, and the pass that took them puts back a row's top it
 * read before the change once they return. So they come back before anything is measured, with
 * no scroll of the pass's own: the line is put back in the layout the reader sees, and nobody
 * moves it after (2026-12-13, CI WebKit: a window made narrower while a batch was out, the pass
 * put its row's top back 0.5 s later and the line read went 264 px down in both panes).
 */
import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import { isShown, type RouteShownSignal } from '@/contexts/RouteShownContext';
import { applyLineAnchor, pushedDown, ROWS_HELD_EVENT, followsAtResize, lineAnchorDrift, lineInRows, readLineAnchor, type LineAnchor } from './line-anchor';
import { READER_SCROLL_EVENT } from './phone-session-layer';
import { endLayerRelease } from './release-offscreen-layers';
import { isTimelineRow } from './timeline-rows';
import { READER_HOLD_INPUTS } from '@/utils/reader-hold-input';

/** Frames the anchor is applied again after a resize (WebKit's revert). */
const CHASE_FRAMES = 4;


export interface UseLineAnchorArgs {
  containerRef: RefObject<HTMLDivElement | null>;
  /** The box follows the end of the conversation (never for the reading pane). */
  isAtBottom: MutableRefObject<boolean>;
  /** The page the box is on (RouteShownSignalContext; null: always shown). A hidden page reads
   *  nothing and keeps its anchor; once it shows again the anchor is read again. Watched, never
   *  drawn for: the timeline draws nothing on a move to and from Home. */
  shown: RouteShownSignal | null;
  /** A text selection is open: no jump to the end under it. */
  selectionActive: () => boolean;
  /** The box's size changed: true when a kept place that just landed holds the box and
   *  put its row back (useReadingPlace `resized`); a line read off that landing is not
   *  the reader's, so none is put back. */
  onResized?: () => boolean;
  /** The reader anchor puts back a box that only got taller or shorter (reader-anchor.ts `holds`). */
  readerHolds?: () => boolean;
  /** The box was scrolled by `by` px to keep the reader's line where it was: by this hook, or by another hold that told
   *  it so (the door's `held`). A hold added later tells of itself too. The one that does not is a
   *  kept place still being brought back (useReadingPlace): nothing follows the end while it is. */
  onKept?: (by: number) => void;
}

export interface LineAnchorDoor {
  /** Another hold scrolled the box by `by` px to keep the reader's line where it was (the reader
   *  anchor, for what grew above it; WebKit's layer release, for rows that came back another
   *  height): no move of the reader, so the line kept for the width the box left stays kept, and
   *  the next change of size does not read it as another writer's place. */
  held(by: number): void;
  /**
   * Run `run` once this hook is done with the box's size: now when the box has the size it last
   * saw and no line is being put back, else once its handling of the new size ends (the chase
   * done or let go, or a resize that put nothing back). For a hold that reads the reader's place
   * in a commit that also changes the box's size (the review column reaching back as full screen
   * opens it): read before the line was put back, that place is the one the browser left the box
   * at in the new width, and the reader's line or end is lost. The same `run` asked again while
   * it waits runs once. One still waiting when the box goes runs then.
   */
  settled(run: () => void): void;
  /**
   * The browser brought the box to its end at `top` in a layout this hook's ResizeObserver does not
   * see: the box was laid out at a new size (its rows shorter in all, so scrollTop was clamped), then
   * laid out again before the frame, its rows taller (the review column opening as full screen
   * does). The observer meets the box short of its end, and a clamp it cannot tell from another
   * writer's scroll. Told by a hold that read the box in that layout (the reader anchor, whose
   * place was read before it): the next resize takes a box still at `top` for that clamp, and puts
   * the line back. Anything else moving the box (the reader, another writer) leaves it elsewhere.
   */
  clampedTo(top: number): void;
  /**
   * The row (its `data-message-id`) of the line this hook puts back for a change of the box's size
   * it has not handled yet: the size changed in this frame's layout, and its ResizeObserver comes
   * after it. Read in that layout, the row at the box's top is the one the browser left there in
   * the new size, not the reader's: a pass that keeps the reader's row on screen asks this first
   * (useWindowEnd.ts). Null when the box has the size last seen, follows the end, or keeps no line
   * by a row.
   */
  keptRow(): string | null;
}

/**
 * An older hold's write of the box (the window's restore, a fold's row: they write only when the
 * reader anchor holds no place), told to this hook as a hold by what it moved the box (`held`).
 * Untold, a chase still putting a line back takes the write for another writer's scroll, and a line
 * kept for a width the box left takes it for the reader's: both let go of the line (2026-12-20,
 * Chromium, the heavy Home: the exit of full screen while an older page came in, the window put its
 * row back with the rows between it and the line 20 px taller, and the line stood 20 px off).
 */
export function toldAsHeld(door: Pick<LineAnchorDoor, 'held'>, el: HTMLElement, write: () => void): void {
  const was = el.scrollTop;
  write();
  const by = el.scrollTop - was;
  if (by !== 0) door.held(by);
}

export function useLineAnchor({ containerRef, isAtBottom, shown, selectionActive, onResized, readerHolds, onKept }: UseLineAnchorArgs): LineAnchorDoor {
  const holds = useRef(readerHolds);
  holds.current = readerHolds;
  const kept = useRef(onKept);
  kept.current = onKept;
  const door = useRef<LineAnchorDoor['held']>(() => {});
  const settledDoor = useRef<LineAnchorDoor['settled']>((run) => run());
  const clampedDoor = useRef<LineAnchorDoor['clampedTo']>(() => {});
  const keptRowDoor = useRef<LineAnchorDoor['keptRow']>(() => null);
  /** One object for the component's life: what it calls is the running effect's. */
  const api = useRef<LineAnchorDoor>({
    held: (by) => { kept.current?.(by); door.current(by); }, settled: (run) => settledDoor.current(run), clampedTo: (top) => clampedDoor.current(top),
    keptRow: () => keptRowDoor.current(),
  });
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let anchor: LineAnchor | null = null;
    /** An anchor the last resize could not bring back to its place (see the header). */
    let held: LineAnchor | null = null;
    /** The box followed the end at the last read (before any resize since). */
    let following = isAtBottom.current;
    /** scrollTop at the last read (NaN until the first, in the next frame): another writer since (a
     *  jump to the end made in the same commit that resized the box) makes the anchor stale. */
    let topAtRead = NaN;
    /** `pushedDown` at the last read or resize (NaN until the first). */
    let edge = NaN;
    /** The box has a new width and has not stood at one size since (its chase runs on): see the header. */
    let settling = false;
    /** It ends in the frame after the chase's last: that one's own change of size is told after its frame callback. */
    let settleRaf = 0;
    const settled = () => { settleRaf = 0; if (!chasing) settling = false; };
    /** The anchor read at a width the box has left since, and where this hook last left the box:
     *  put back when the box is that wide again (see the header). */
    let origin: { w: number; a: LineAnchor; at: number } | null = null;
    /** Where the box stood before this hook's write still being put back (NaN: none): WebKit's
     *  revert takes it there, and the box found there was moved by nobody else. */
    let revertTo = NaN;
    const reverted = (top: number) => Math.abs(top - revertTo) <= 1;
    /** Where the box stood before the line was first put back, and how much of the way from there `onKept` was told of. */
    let toldFrom = 0;
    let told = 0;
    /** Where the browser clamped the box in a layout the observer did not see (NaN: none since the last read; `clampedTo`). */
    let clampTop = NaN;
    // The box's size and scroll as it is drawn: read by the first read (readSoon below, a callback
    // of the next frame) or by the observer's first delivery, whichever comes first, not here: this
    // effect can run before the frame (a switch's commit), and these reads laid out the whole page the
    // commit drew (2026-12-13: an Org page visited again). A frame callback runs before that frame's
    // layout, so a read there lays out what the page still holds (counted to the paint,
    // tests/e2e/browser/home-to-org-commit-reads.ts). A box drawn hidden reads 0 there, as here.
    let w = -1;
    let h = -1;
    const drawnAs = () => {
      if (w < 0) { w = el.clientWidth; h = el.clientHeight; }
      if (Number.isNaN(topAtRead)) topAtRead = el.scrollTop;
    };
    let readRaf = 0;
    let chaseRaf = 0;
    let chasing = false;
    /** The running chase's places moved by another hold's scroll (the door): set by each chase. */
    let chaseHeld: (by: number) => void = () => {};
    /** What waits for this hook to be done with the box's size (`settled`). */
    const waiting = new Set<() => void>();
    const runWaiting = () => {
      const runs = [...waiting];
      waiting.clear();
      for (const run of runs) run();
    };
    /** Done with the size: no chase runs and the box has the size last seen (a hidden box waits to show). */
    const settledNow = () => {
      if (waiting.size > 0 && !chasing && el.clientWidth === w && el.clientHeight === h) runWaiting();
    };

    const offEnd = () => el.scrollHeight - el.clientHeight - el.scrollTop > 2;
    /** The anchor to keep: the same character while its line has not moved (see the header). */
    const fresh = (a: LineAnchor | null): LineAnchor | null => {
      if (a) {
        const drift = lineAnchorDrift(el, a);
        if (drift !== null && Math.abs(drift) <= 1) return a;
      }
      return readLineAnchor(el);
    };
    /** Away from the origin's width, the box stands elsewhere than this hook left it: the reader
     *  (or a jump) made a place there, and the origin is let go. Not for the browser's own clamp
     *  to the box's new end (the rows got shorter in all): nobody moved the reader. */
    const originStands = () => {
      if (!origin || chasing) return;
      const top = el.scrollTop;
      if (Math.abs(top - origin.at) <= 1 || reverted(top)) return;
      if (top < origin.at && top >= el.scrollHeight - el.clientHeight - 1) return;
      origin = null;
    };
    const read = () => {
      readRaf = 0;
      drawnAs();
      // A change of size not seen yet: its ResizeObserver callback judges this frame (see the header).
      if (el.clientWidth !== w || el.clientHeight !== h) return;
      originStands();
      if (held || chasing || !isShown(shown) || el.clientHeight === 0) return;
      topAtRead = el.scrollTop;
      edge = pushedDown(el);
      settling = false;
      revertTo = NaN;
      clampTop = NaN;
      following = isAtBottom.current;
      anchor = following ? null : fresh(anchor);
    };
    /** The box's top edge is at `now`: the kept lines stay where they are on the screen. */
    const moveEdge = (now: number): void => {
      const by = Number.isNaN(edge) ? 0 : now - edge;
      edge = now;
      if (by && anchor) anchor = { ...anchor, dy: anchor.dy - by };
      if (by && held) held = { ...held, dy: held.dy - by };
    };
    const readSoon = () => { if (!readRaf && !chasing && !held) readRaf = requestAnimationFrame(read); };

    /** The line the chase under way puts back (none: it takes the box to its end). */
    let chased: LineAnchor | undefined;
    const stopChase = () => {
      if (chaseRaf) cancelAnimationFrame(chaseRaf);
      chaseRaf = 0;
      chasing = false;
    };
    /**
     * Apply `step` now and on the next CHASE_FRAMES frames, unless another writer moves
     * the box meanwhile (a value that is neither what the last step left nor what was
     * there before it: WebKit's revert goes back to that). Then the anchor stays `a`
     * (held when its line could not be brought back), or is read afresh. Another hold that
     * says what it scrolled the box by (the door) moves both by as much: it kept the line.
     */
    const chase = (step: () => void, a?: LineAnchor, sameWidth = false) => {
      stopChase();
      chasing = true;
      chased = a;
      let before = el.scrollTop;
      // Found where the last chase's write was taken back to: the way is still the one told of.
      if (Number.isNaN(revertTo) || !reverted(before)) { toldFrom = before; told = 0; }
      revertTo = before;
      /** Where this hook left the box: its own write, never another writer's (see the header). */
      const wrote = () => {
        topAtRead = el.scrollTop;
        if (origin) origin.at = topAtRead;
        return topAtRead;
      };
      /** What this hook's last step left (NaN until the first is written). */
      let left = NaN;
      chaseHeld = (by) => { left += by; before += by; toldFrom += by; revertTo = before; };
      step();
      left = wrote();
      let frames = 0;
      const done = () => {
        chasing = false;
        if (settling && !settleRaf) settleRaf = requestAnimationFrame(settled);
        const drift = a ? lineAnchorDrift(el, a) : null;
        // At the chat's very start with the width as it was, nothing will ever bring the line lower: what it shows is the place.
        const spent = sameWidth && el.scrollTop <= 0;
        held = a && !spent && drift !== null && Math.abs(drift) > 1 ? a : null;
        anchor = a && !spent && drift !== null ? a : (isAtBottom.current ? null : readLineAnchor(el));
        // A held line is a place mid-history, whatever the clamp's echo made of isAtBottom.
        following = held ? false : isAtBottom.current;
        topAtRead = el.scrollTop;
        revertTo = NaN;
        settledNow();
      };
      const tick = () => {
        chaseRaf = 0;
        if (el.clientWidth !== w || el.clientHeight !== h) { chasing = false; return; } // the next resize takes over
        const now = el.scrollTop;
        if (Math.abs(now - left) > 1 && Math.abs(now - before) > 1) { chasing = false; held = null; origin = null; revertTo = NaN; readSoon(); settledNow(); return; }
        step();
        left = wrote();
        if (++frames < CHASE_FRAMES) { chaseRaf = requestAnimationFrame(tick); return; }
        done();
      };
      chaseRaf = requestAnimationFrame(tick);
    };
    /** Put `a`'s line back. Left off the end while the follow paths think it follows
     *  (the clamp's echo): the reader's place is announced, so they let go properly. */
    const putBack = (a: LineAnchor) => {
      applyLineAnchor(el, a);
      // The whole way, less what was told of it: a write WebKit took back is made again and is no second move.
      const by = el.scrollTop - toldFrom - told;
      if (by !== 0) { told += by; kept.current?.(by); }
      if (isAtBottom.current && offEnd()) el.dispatchEvent(new Event(READER_SCROLL_EVENT));
    };
    // The reader's input is his: stop putting the old line back.
    const onInput = (e: Event) => {
      // A wheel or a finger scrolls the box: the place they go to is theirs (a press or a key may
      // be the one that closes the window the box is narrow in).
      if (e.type === 'wheel' || e.type === 'touchstart') origin = null;
      const was = chasing || held;
      held = null;
      revertTo = NaN;
      clampTop = NaN;
      if (chasing) stopChase();
      if (was) readSoon();
      settledNow();
    };

    /**
     * Another hold scrolled the box to keep the rows where they stood. A line over all the rows did not go
     * with them (older rows opened between the two), so it is not where the reader is: put back, it would take
     * their rows away (as with "Load earlier turns" at the top of the box). The line on screen now is.
     */
    const letGoOverRows = () => {
      if (origin && !lineInRows(origin.a, el)) origin = null;
      const a = chasing ? chased : held ?? anchor;
      if (!a || lineInRows(a, el)) return;
      stopChase();
      held = null;
      anchor = null;
      if (readRaf) cancelAnimationFrame(readRaf);
      read();
      settledNow();
    };

    // The reader was moved off the end on purpose (a jump, the find bar): a follow read before that is over, and so
    // is a chase to the end. A chat a jump brought on screen is laid out in the jump's first frame, and was chased back.
    const onMoved = () => {
      following = false;
      if (!chasing || chased) return;
      stopChase();
      readSoon();
      settledNow();
    };

    const ro = new ResizeObserver(() => {
      resized();
      settledNow();
    });
    const resized = () => {
      const nw = el.clientWidth;
      const nh = el.clientHeight;
      // Its first size and place, should this come before the frame's read (a later resize
      // compares the scroll with the place it was drawn at, never with none).
      if (w < 0) { w = nw; h = nh; }
      if (Number.isNaN(topAtRead)) topAtRead = el.scrollTop;
      if (nw === 0 || nh === 0) { settling = false; return; } // hidden: keep the anchor for when it shows again
      if (nw === w && nh === h) return;
      // Rows WebKit's layer release has out keep the height they had in the old size: they come
      // back first, so the line is measured and put back in the layout the reader will see (see
      // the header).
      endLayerRelease(el);
      const widthChanged = nw !== w;
      const from = w;
      w = nw;
      h = nh;
      // How far the box's top edge moved with its width as it was: what comes in over it, or goes (see the header).
      const nowEdge = pushedDown(el);
      if (widthChanged) settling = true;
      if (!settling && !(nowEdge > edge && el.scrollTop <= 0)) moveEdge(nowEdge);
      edge = nowEdge;
      if (readRaf) { cancelAnimationFrame(readRaf); readRaf = 0; }
      // A landing holds the box: it put its row back in the new size, and the line is read
      // again once it settled. Whether a frame came between the landing and this resize (so a
      // line was read off the landing) depends on how the commits fall, never on the reader.
      if (onResized?.()) { held = null; origin = null; stopChase(); readSoon(); return; }
      const top = el.scrollTop;
      // The resize's own clamp to the end only lowers scrollTop to its new maximum; or the clamp
      // of a layout before this one, the rows grown since (`clampedTo`).
      const clamped = top < topAtRead && (top >= el.scrollHeight - el.clientHeight - 1 || Math.abs(top - clampTop) <= 1);
      clampTop = NaN;
      // Only taller or shorter, and the reader anchor has the line at the middle: it alone puts that back. The line at the top edge
      // put back after it undid it when a row between the two grew in that frame (2026-12-29, 259 px).
      if (!widthChanged && !settling && !clamped && !held && holds.current?.()) { stopChase(); readSoon(); return; }
      // Following: before the change, or since by a path that set it with no scroll (a
      // wheel down at the end, End), unless that is the clamp's echo.
      // A held line goes first: only the reader's input or a new row lets go of it.
      // Back at the width the box left (a pixel of rounding apart at most): the line read then,
      // when it is still drawn. Before the follow below: the wider box's rows are shorter in all,
      // the browser clamps the box to its new end, and WebKit's scroll event for that clamp
      // reaches the follow paths first (see the header), so `isAtBottom` says nothing here.
      if (widthChanged && origin && Math.abs(origin.w - nw) <= 1) {
        const a = origin.a;
        origin = null;
        if (lineAnchorDrift(el, a) !== null) {
          held = null;
          // Also the line for a change of size that comes while it is still being put back: not the other width's.
          anchor = a;
          following = false;
          chase(() => putBack(a), a);
          return;
        }
      }
      if (held) {
        const a = held;
        chase(() => putBack(a), a, !widthChanged);
        return;
      }
      // A follow read before another writer took the box off the end is stale (followsAtResize).
      const follows = followsAtResize({ following, atBottom: isAtBottom.current, clamped, offEnd: offEnd() });
      if (follows) {
        origin = null;
        if (widthChanged && !selectionActive()) chase(() => { el.scrollTop = el.scrollHeight; isAtBottom.current = true; });
        else readSoon(); // a height change alone: Path B-2 owns it
        return;
      }
      // Scrolled since the anchor was read, and not by the clamp: that writer's place stands.
      if (Math.abs(top - topAtRead) > 1 && !reverted(top) && !clamped && !chasing) { origin = null; stopChase(); readSoon(); return; }
      const a = anchor;
      if (!a || lineAnchorDrift(el, a) === null) { origin = null; stopChase(); readSoon(); return; }
      // The box leaves a width: the line read there is kept for when it comes back to it.
      if (widthChanged && !origin) origin = { w: from, a, at: top };
      chase(() => putBack(a), a, !widthChanged);
    };
    // Both boxes: what `resized` compares (clientWidth, clientHeight) changes with either alone. The
    // padding moves the border box only: watched by its content box alone, a box 4 px shorter by its
    // bottom padding was never told (2026-12-20, WebKit, the exit of full screen), and the reader
    // anchor, which compares the same sizes, left the next growth above to this hook. The scroll bar
    // coming or going (6 px, no scrollbar-gutter) moves the content box only: watched by its border
    // box alone, every read after it stopped at "a change of size not seen yet" (tests/web/
    // line-anchor-scrollbar.test.ts). One element observed twice by one observer keeps the last box
    // only, so a second observer; a delivery that finds the size it last saw does nothing.
    ro.observe(el, { box: 'border-box' });
    const inner = new ResizeObserver(() => {
      resized();
      settledNow();
    });
    inner.observe(el, { box: 'content-box' });
    // Rows change (a stream, a row opening, older rows above): the anchor is read again.
    // A new row after a kept line lets go of it: the box shows what came since. Older rows drawn in
    // above it (the review column's reach back, a window step, "Load earlier turns") came before it
    // and are no news: the line stays kept. Letting go there lost the line read in the column when
    // full screen was left while the reach back drew its rows (2026-12-20, Chromium, the heavy Home,
    // the exit right after the enter: the window's hold, read in full screen's width, put the
    // reader's row back in the column's, 1252 px off the line).
    /** Where the kept line is in the box: its text, or its row drawn again (none: it is gone). */
    const keptAt = (a: LineAnchor): Node | null => (a.node.isConnected && el.contains(a.node) ? a.node
      : a.row ? el.querySelector(`[data-message-id="${CSS.escape(a.row)}"]`) : null);
    const cameAfter = (a: LineAnchor, records: MutationRecord[]) => {
      const at = keptAt(a);
      return records.some((r) => r.type === 'childList' && Array.from(r.addedNodes).some((n) =>
        // A row added and gone again in the same batch is no news (its position says nothing).
        n.isConnected && isTimelineRow(n) && (!at || (at.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)));
    };
    const mo = new MutationObserver((records) => {
      if (held && cameAfter(held, records)) held = null;
      if (origin && cameAfter(origin.a, records)) origin = null;
      readSoon();
    });
    mo.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'open', 'hidden'] });
    el.addEventListener('scroll', readSoon, { passive: true });
    // A picture loading moves the rows under it with no mutation (load does not bubble: capture).
    el.addEventListener('load', readSoon, true);
    for (const t of READER_HOLD_INPUTS) el.addEventListener(t, onInput, { passive: true });
    el.addEventListener(READER_SCROLL_EVENT, onMoved);
    // Not read yet: NaN stays NaN, and the read takes the scroll this hold left.
    // A hold inside a chase (a layer release pass coming back across the width change) moves the
    // chase's places too: else its next frame takes the hold's scroll for another writer's and lets
    // go of the line, and of the line kept for the width the box left (2026-12-19, WebKit, trunk:
    // after a round of full screen the chat stood 183368 px from its end, 908 before).
    door.current = (by) => {
      if (origin) origin.at += by;
      topAtRead += by;
      clampTop += by;
      if (chasing) chaseHeld(by);
      letGoOverRows();
    };
    // It read the rows with the edge where it is now, so that is no push left to make up for.
    const rowsHeld = (e: Event) => {
      kept.current?.((e as CustomEvent<number>).detail);
      door.current((e as CustomEvent<number>).detail);
      if (el.clientWidth === w) moveEdge(pushedDown(el));
    };
    el.addEventListener(ROWS_HELD_EVENT, rowsHeld);
    clampedDoor.current = (top) => { if (top < topAtRead) clampTop = top; };
    // The line `resized` puts back for the size the box has now: the one kept for that width, or the
    // one read (see `keptRow`). A held line is the one read too: a chase that holds a line reads it as
    // its anchor, and nothing reads another while one is held.
    keptRowDoor.current = () => {
      if (w < 0) return null;
      const nw = el.clientWidth;
      const nh = el.clientHeight;
      if (nw === 0 || nh === 0 || (nw === w && nh === h)) return null;
      const back = nw !== w && origin && Math.abs(origin.w - nw) <= 1 ? origin.a : null;
      return (back ?? (following ? null : anchor))?.row ?? null;
    };
    settledDoor.current = (run) => {
      drawnAs();
      if (chasing || el.clientWidth !== w || el.clientHeight !== h) waiting.add(run);
      else run();
    };
    readSoon();
    // Shown again: the anchor is read again (a read while away was skipped).
    const unwatch = shown?.watch((now) => { if (now) readSoon(); });
    return () => {
      door.current = () => {};
      settledDoor.current = (run) => run();
      clampedDoor.current = () => {};
      keptRowDoor.current = () => null;
      unwatch?.();
      ro.disconnect();
      inner.disconnect();
      mo.disconnect();
      el.removeEventListener('scroll', readSoon);
      el.removeEventListener('load', readSoon, true);
      el.removeEventListener(ROWS_HELD_EVENT, rowsHeld);
      for (const t of READER_HOLD_INPUTS) el.removeEventListener(t, onInput);
      el.removeEventListener(READER_SCROLL_EVENT, onMoved);
      if (settleRaf) cancelAnimationFrame(settleRaf);
      if (readRaf) cancelAnimationFrame(readRaf);
      stopChase();
      runWaiting();
    };
  }, [containerRef, isAtBottom, selectionActive, onResized, shown]);
  return api.current;
}
