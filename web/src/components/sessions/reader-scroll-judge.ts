/**
 * Was this scroll of a chat box the reader's? The one rule the reading place records by
 * (useReadingPlace): pure, fed his input and the box's scrolls with their times, so a test runs
 * it on a timeline of its own.
 *
 * His scroll is one of:
 *  - a scroll within INPUT_SCROLL_MS of his input (a wheel or a finger on the box, a press or a key
 *    anywhere but a typing field), at the width the box had then;
 *  - a fling's momentum: a scroll the same way as his run, within MOMENTUM_MAX_MS of his own wheel
 *    or touch on the box (a phone and a trackpad coast for seconds after the finger left,
 *    2026-11-25);
 *  - the scroll his wheel asked for, however late WebKit brings it (`wheelOwed`).
 *
 * WebKit (the Mac app, Safari) scrolls a box off the page's main thread and tells the page
 * afterwards: on a busy page the box's new scrollTop came 1.5 to 2.3 s after the wheel event
 * (WebKit trace of session-reading-place.spec.ts, 2026-12-16), past the second, so his place was
 * not kept and the page came back to the place before his wheel. A fling that goes on from such a
 * late scroll counts its window from that scroll, but only for parts no larger than the largest
 * part of his run (DECAY_SLACK_PX): a coast never outruns the scroll that launched it, while a
 * layout move the same way in that window (a streaming row that shrinks and clamps the box,
 * 2026-12-17 review) is a jump, and is not his. The largest, not the last: WebKit eases a wheel's
 * own scroll out in shrinking parts, and the coast that follows is larger than its last one
 * (2026-12-17, the spec's 6 px coast after a wheel whose scroll ended in parts of a pixel or two).
 *
 * His run ends with a press or a key anywhere (what scrolls after a click is the click's doing: a
 * page it opens, a send's landing), a scroll not his, a turn of direction, another width, or
 * another page shown (`shownAt`: input before it was another page's).
 */

/** A scroll this soon after the reader's input is his. */
export const INPUT_SCROLL_MS = 1000;
/** A fling's momentum counts this long after his own wheel or touch on the box (or his wheel's late scroll). */
export const MOMENTUM_MAX_MS = 3000;
/** How long a wheel's scroll can still arrive. */
export const WHEEL_OWED_MS = 5000;
/** A wheel's delta in lines or pages, as px: at most this much a line (an upper bound is enough). */
const LINE_PX = 40;
/** A late scroll may bring a little more than the deltas added up to (rounding, a row's late px). */
const SLACK_PX = 4;
/** A coast's part after a late scroll may be this much larger than his run's largest part. */
const DECAY_SLACK_PX = 2;

/** A wheel event's vertical delta in px (`deltaMode` 1 is lines, 2 is pages of `pagePx`). */
export function wheelPx(e: Pick<WheelEvent, 'deltaY' | 'deltaMode'>, pagePx: number): number {
  return e.deltaMode === 1 ? e.deltaY * LINE_PX : e.deltaMode === 2 ? e.deltaY * pagePx : e.deltaY;
}

/**
 * What a wheel on `box` asks of it, in px (down positive): 0 for a pinch or a zoom (ctrlKey), a
 * sideways wheel, or when a scroller between the wheel's target and the box can still move that way
 * (it takes the wheel); else the delta up to the room the box has that way.
 */
export function wheelAsks(
  box: HTMLElement, e: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'target' | 'ctrlKey'>,
  overflowY: (el: Element) => string = (el) => getComputedStyle(el).overflowY,
): number {
  if (e.ctrlKey) return 0;
  const px = wheelPx(e, box.clientHeight);
  if (!px) return 0;
  for (let n = e.target as Element | null; n && n !== box && box.contains(n); n = n.parentElement) {
    if (n.scrollHeight <= n.clientHeight + 1) continue;
    const room = px > 0 ? n.scrollHeight - n.clientHeight - n.scrollTop : n.scrollTop;
    if (room > 0.5 && /auto|scroll/.test(overflowY(n))) return 0;
  }
  const room = px > 0 ? box.scrollHeight - box.clientHeight - box.scrollTop : box.scrollTop;
  return Math.sign(px) * Math.min(Math.abs(px), Math.max(0, room));
}

export interface WheelOwed {
  /** His wheel asked for `px` (down positive) at `at`. */
  asked(px: number, at: number): void;
  /** A press or a key: what scrolls next is its doing. */
  clear(): void;
  /** The box moved `by` px at `at`: true when that is owed to his wheel (and it is no longer owed).
   *  `since`: when the page the box shows now was shown; a wheel before it was another page's. */
  takes(by: number, at: number, since: number): boolean;
}

/**
 * The scroll his wheels asked for and the box has not made yet. Each wheel adds what it asks (the
 * same way as what is still owed, else in its place), a scroll the same way takes what it moved
 * off it, and a scroll is the wheel's while anything is owed, for WHEEL_OWED_MS after the wheel. A
 * scroll the other way, one past what was asked, one after a press or a key, or one after the page
 * shown now was shown, is not.
 */
export function wheelOwed(): WheelOwed {
  let px = 0;
  let at = -Infinity;
  return {
    asked(by, when) {
      if (!by) return;
      px = Math.sign(by) === Math.sign(px) ? px + by : by;
      at = when;
    },
    clear() { px = 0; },
    takes(by, when, since) {
      if (!px || !by || Math.sign(by) !== Math.sign(px) || at <= since || when - at >= WHEEL_OWED_MS) return false;
      if (Math.abs(by) > Math.abs(px) + SLACK_PX) { px = 0; return false; }
      px -= by;
      if (Math.sign(px) !== Math.sign(by)) px = 0;
      return true;
    },
  };
}

export interface ReaderInput {
  type: 'wheel' | 'touchstart' | 'touchmove' | 'pointerdown' | 'keydown';
  /** performance.now() of the event. */
  at: number;
  /** The box's clientWidth then. */
  width: number;
  /** A key typed into a text field (the composer): it ends his run and is no input of his. */
  typing?: boolean;
  /** A wheel's ask of the box (wheelAsks). */
  asks?: number;
}

export interface ReaderScrollJudge {
  /** The box's scrollTop before its first scroll (read once the frame laid the page out). */
  seat(top: number): void;
  /** His input (see ReaderInput). */
  input(e: ReaderInput): void;
  /** A press or a key in the box itself: his run ends (the click's landing is not his momentum). */
  endRun(): void;
  /** The box scrolled to `top` at `at`, `width` wide, on a page shown at `shownAt`: his? */
  scrolled(top: number, at: number, width: number, shownAt: number): boolean;
}

export function readerScrollJudge(): ReaderScrollJudge {
  let inputAt = -Infinity;
  let inputWidth = -1;
  /** The way his own run moves (1 down, -1 up), 0 when none goes on. */
  let runDir = 0;
  let lastTop: number | null = null;
  /** His last wheel or touch on the box. */
  let boxInputAt = -Infinity;
  /** His wheel's last late scroll, and the largest part of his run (a coast from it never outruns it). */
  let lateAt = -Infinity;
  let runMax = 0;
  const owed = wheelOwed();
  return {
    seat(top) { if (lastTop === null) lastTop = top; },
    input(e) {
      if (e.type === 'pointerdown' || e.type === 'keydown') { runDir = 0; runMax = 0; owed.clear(); }
      if (e.typing) return;
      inputAt = e.at;
      inputWidth = e.width;
      // His wheel or finger on the box: the momentum window counts from it, never from a press.
      if (e.type === 'wheel' || e.type === 'touchstart' || e.type === 'touchmove') boxInputAt = e.at;
      if (e.type === 'wheel') owed.asked(e.asks ?? 0, e.at);
    },
    endRun() { runDir = 0; runMax = 0; },
    scrolled(top, at, width, shownAt) {
      const by = lastTop === null ? 0 : top - lastTop;
      const dir = Math.sign(by);
      lastTop = top;
      // Taken first: what his wheel's own scroll moved is no longer owed, whichever rule hears it.
      const fromWheel = owed.takes(by, at, shownAt);
      const run = runDir !== 0 && dir === runDir;
      const his = (at - inputAt < INPUT_SCROLL_MS && inputAt > shownAt)
        || (run && at - boxInputAt < MOMENTUM_MAX_MS && boxInputAt > shownAt)
        || (run && at - lateAt < MOMENTUM_MAX_MS && lateAt > shownAt && Math.abs(by) <= runMax + DECAY_SLACK_PX)
        || fromWheel;
      if (!his || width !== inputWidth) { runDir = 0; runMax = 0; return false; }
      // A coast goes on from his wheel's scroll, which came late: its window counts from here.
      if (fromWheel) lateAt = at;
      if (dir !== 0 && dir !== runDir) runMax = 0;
      if (dir !== 0) runDir = dir;
      runMax = Math.max(runMax, Math.abs(by));
      return true;
    },
  };
}
