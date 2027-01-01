/**
 * When a scroll in the timeline's bottom band turns follow-bottom back on.
 *
 * Only the reader turns following off (wheel up, a finger moving down the
 * screen, a move they asked for), and only the reader turns it back on, by
 * bringing the view back down: below where they left, or back at the very end
 * after going up. Two scrolls inside the band are not that:
 *
 *  - a flick's momentum moving UP, which has no input event of its own and whose
 *    first frames sit inside the band;
 *  - the late echo of the app's own follow write, delivered after the touch that
 *    left: the view did not move at all, and is often still at the end.
 *
 * Either one turned following back on, and the echo guard then snapped the rest
 * of the reader's flick back to the bottom once 500 ms had passed since the
 * finger lifted (2026-11-03, WebKit: phone-touch-scroll-while-streaming.spec.ts,
 * half its runs; on a loaded CI runner the same shape undid a Chromium pan).
 */
export interface FollowLeave {
  /** scrollTop when the reader turned following off. */
  leftAt: number;
  /** The smallest scrollTop since then (the highest the view has been). */
  highestSinceLeft: number;
}

/**
 * The reader's leaving point once they turned following off at `scrollTop`. The first one stands while they read on.
 * One the reader did not make does not: the hold that landed a kept place (`'place'`) set it where the box stood then,
 * and with rows drawn above since, a small wheel up would read as below it and bring following back.
 */
export function leaveAt(scrollTop: number, leave: FollowLeave | null, following: boolean, atCard: boolean | 'choice' | 'row' | 'place'): FollowLeave {
  return following || !leave || atCard === 'place' ? { leftAt: scrollTop, highestSinceLeft: scrollTop } : leave;
}

/**
 * A hold scrolled the box by `by` to keep the reader's line where it stood: what grew is above him, he went nowhere. The
 * point he left at and the highest he went moved down the chat with his line. Without it, a chat read a little over its
 * end whose earlier rows are drawn stands under the point he left at, and was taken to its end as if he had come back.
 */
export function leaveKept(leave: FollowLeave | null, by: number): FollowLeave | null {
  return leave && { leftAt: leave.leftAt + by, highestSinceLeft: leave.highestSinceLeft + by };
}

/**
 * How far up the view must have gone before coming back to the end counts as the
 * reader's return: a flick's first momentum frames (and a half-pixel step on a
 * high-density screen) move 1 or 2px up from an end-aligned leave, and that is
 * still the very end.
 */
export const RETURN_FROM_ABOVE_PX = 8;

/**
 * How long after the reader's own downward input (a wheel down, a finger moving
 * up the screen, End or Page Down) the scroll it causes still counts as theirs.
 * The same half second the echo guard gives input before a scroll.
 */
export const READER_DOWN_MS = 500;

/**
 * `readerDown`: the reader's own input moved the view DOWN just now. The 8px
 * rule above exists for scrolls no input explains (upward momentum, the echo
 * of a write); a downward input that lands at the end is the reader's return
 * however short the trip up was. Without it, a wheel 1px up and back to the
 * end left following off for good, so the transcript stopped keeping its tail
 * above a growing composer (2026-11-04, composer-in-flow.webkit.spec.ts, every
 * run after 5d9ea90b1), and on a trackpad a small nudge up did the same.
 *
 * `atCard`: a card he acted on turned following off (holdAtCard), and he has not
 * moved the view since. A scroll is not his then: the card above the chat left
 * as he chose, the chat got taller, the browser moved it to its new end, and
 * that scroll took following back, so his own row pushed the card he had pressed
 * up. A kept place that landed over the end is the same (`'place'`), and there `leave`
 * is no leaving of the reader's either: it says where the box stood as the hold that landed it took the box.
 */
export function followResumes(leave: FollowLeave | null, scrollTop: number, gap: number, readerDown = false, atCard: boolean | 'choice' | 'row' | 'place' = false): boolean {
  if (!leave || atCard === 'place') return !atCard || readerDown;
  if (scrollTop > leave.leftAt + 0.5) return true;
  if (gap > 2) return false;
  return readerDown || leave.highestSinceLeft < leave.leftAt - RETURN_FROM_ABOVE_PX;
}

/**
 * The reader's downward input arriving while the view already sits at the end:
 * the push moves nothing, so no scroll event will carry it. Only at the end:
 * mid-history, a second wheel tick below where they left is reading on, never
 * a return (review of the 2026-11-04 fix: it pulled the view down to the end).
 */
export function downInputResumesAtEnd(leave: FollowLeave | null, scrollTop: number, gap: number): boolean {
  return !!leave && gap <= 2 && followResumes(leave, scrollTop, gap, true);
}

/**
 * A card's hold on following (SessionChatHistory holdAtCard): the rows its cards opened, whether the
 * chat followed its end when the first one took it, and how many times the reader had left by then.
 */
export interface CardHold { open: number; followed: boolean; leftSeq: number; tall: number }

export const noCardHold = (): CardHold => ({ open: 0, followed: false, leftSeq: 0, tall: 0 });

/** A card's row takes the hold. The first one records what the hold turns off (and how tall the chat stood, `tall`): a later one finds following already off. */
export function takeCardHold(h: CardHold, following: boolean, leftSeq: number, tall = 0): void {
  if (h.open === 0) { h.followed = following; h.leftSeq = leftSeq; h.tall = tall; }
  h.open++;
}

/**
 * The chat still stands near its end as a card's hold is given back: within `band` of it, not
 * counting what the chat grew by while the hold stood. His own words are drawn in the card under a
 * top that does not move, so a long reply leaves him its height from the end: that is not him
 * leaving it, and the answer that comes next is followed (2026-12-13 review).
 */
export const heldNearEnd = (h: CardHold, toEnd: number, tall: number, band: number): boolean => toEnd <= band + Math.max(0, tall - h.tall);

/**
 * A card's row gives the hold back: whether following comes back. Only what the hold itself turned
 * off, and only once no row holds it: a chat he had stopped following before (reading a little above
 * the end), or left while a row was open, stays where he reads, and one row closing never moves the
 * card whose row is still open (2026-12-13 review: the release pulled him to the end on Cancel).
 */
export function giveCardHold(h: CardHold, leftSeq: number, nearEnd: boolean): boolean {
  if (h.open === 0) return false;
  h.open--;
  return h.open === 0 && h.followed && h.leftSeq === leftSeq && nearEnd;
}
