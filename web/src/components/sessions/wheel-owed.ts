/**
 * The scroll a reader's wheel asked for and the box has not made yet, so a scroll that brings it
 * late is still his (useReadingPlace).
 *
 * WebKit (the Mac app, Safari) scrolls a box off the page's main thread and tells the page
 * afterwards. The page hears the wheel event, and the box's new scrollTop with its scroll event
 * comes when the page is next told: on a busy page that was 1.5 to 2.3 s after the wheel (WebKit
 * trace of session-reading-place.spec.ts, 2026-12-16). Judged only by the time since his input (a
 * second), that scroll was the layout's: his place was not kept, and the page came back to the
 * place before his wheel when it was shown again.
 *
 * So each wheel adds what it asks (its delta, up to the room the box has that way, the same way
 * as what is still owed, else in its place), a scroll the same way takes what it moved off it, and
 * a scroll is the wheel's while anything is owed, for WHEEL_OWED_MS after the wheel. A scroll the
 * other way, one past what was asked, one after a press or a key (what scrolls after a click is
 * the click's doing), or one after the page shown now was shown, is not. A wheel a scroller inside
 * the box takes (a code block, a wide table) asks the box for nothing. A fling's momentum after
 * such a late scroll counts its window from that scroll, not from the wheel event.
 */

/** How long a wheel's scroll can still arrive. */
export const WHEEL_OWED_MS = 5000;
/** A wheel's delta in lines or pages, as px: at most this much a line (an upper bound is enough). */
const LINE_PX = 40;
/** A late scroll may bring a little more than the deltas added up to (rounding, a row's late px). */
const SLACK_PX = 4;

/** A wheel event's vertical delta in px (`deltaMode` 1 is lines, 2 is pages of `pagePx`). */
export function wheelPx(e: Pick<WheelEvent, 'deltaY' | 'deltaMode'>, pagePx: number): number {
  return e.deltaMode === 1 ? e.deltaY * LINE_PX : e.deltaMode === 2 ? e.deltaY * pagePx : e.deltaY;
}

/**
 * What a wheel on `box` asks of it, in px (down positive): 0 when a scroller between the wheel's
 * target and the box can still move that way (it takes the wheel), else the delta up to the room
 * the box has that way.
 */
export function wheelAsks(
  box: HTMLElement, e: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'target'>,
  overflowY: (el: Element) => string = (el) => getComputedStyle(el).overflowY,
): number {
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
