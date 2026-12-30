/**
 * The arithmetic of keeping a row in place, apart from the DOM so it can be pinned without a browser
 * (`useScrollAnchor` is the hook that measures and scrolls).
 */

/** Where the anchor row was, measured from the scroll box's top edge, and the box's scroll then. */
export interface AnchorMark {
  top: number;
  scrollTop: number;
}

/**
 * How far the anchor row moved IN THE CONTENT because something above it changed height, in px.
 * Positive means it was pushed down.
 *
 * A scroll since the mark is taken out first. A wheel or a key moves the box before its `scroll`
 * event is dispatched (that waits for the next frame), and a render in between would otherwise read
 * the person's own scroll as drift and scroll them back.
 */
export function anchorDrift(mark: AnchorMark, top: number, scrollTop: number): number {
  const expected = mark.top - (scrollTop - mark.scrollTop);
  return top - expected;
}

/**
 * The scroll position that puts the anchor row back where the mark saw it, or `scrollTop` itself
 * when nothing has to move.
 *
 * Normally the current position plus the drift: whatever the person scrolled since the mark stays
 * theirs. The exception is the browser's CLAMP. When the content got shorter while the box sat at
 * its end, the browser has already pulled the position up by the lost height, and that pull is part
 * of `scrollTop`. Adding the drift on top would count the same rows twice (a 28px row leaving above
 * the view at the end of the list threw every row 28px down). So at the end, after a pull, the
 * position is worked out from the mark's instead, and capped at the end (`ceil`, the end itself
 * unless the caller makes room past it: roomBelow).
 */
export function anchoredScrollTop(mark: AnchorMark, top: number, scrollTop: number, max: number, floor = 0, ceil = max): number {
  const drift = anchorDrift(mark, top, scrollTop);
  if (Math.abs(drift) < ANCHOR_SLOP_PX) return scrollTop;
  const clamped = scrollTop >= max - ANCHOR_SLOP_PX && scrollTop < mark.scrollTop;
  const target = clamped ? mark.scrollTop + drift : scrollTop + drift;
  return Math.max(floor, Math.min(ceil, target));
}

/**
 * The room kept at the top of a box (`room` px of padding, made when a row above left at scroll 0)
 * once a row was let in above the held one, which went down by `moved` px: the new row takes the
 * room first, so no blank band stays above it; what is left of the room stays. Pure.
 */
export function roomAfterLetIn(room: number, moved: number): number {
  return Math.max(0, room - Math.max(0, moved));
}

/**
 * The top a held row is held at after a keep: `wanted` (where the keep meant to put it) when the row
 * stands within a pixel of it, else where it stands (`now`). A scroll is written in whole pixels, so
 * a keep can leave the row a part of a pixel off its place; held from there, each keep gave that part
 * away for good (2026-12-23, the feed probe: a card above shrank 234 px in ten steps of 23.4, the
 * list went 23 each time, and the row he read ended 4 px up). Held at its place, the parts never add
 * up: the next keep takes them in. Pure.
 */
export function carriedTop(wanted: number, now: number): number {
  return Math.abs(now - wanted) < 1 ? wanted : now;
}

/**
 * Where a held copy of a card that left (no row: the close motion's, leave-motion-stay.ts) stands once
 * it shrank to its one line: `top` as held, `was` its height then, `now` its height. Cut by the top
 * edge (`top` < 0), holding its top hid the line above the view and left the view empty (2026-12-11,
 * the old list at 390 px: a blank list under news); its bottom stands where the card's did, the rows
 * below it still, the line in view (at the edge when the card showed less than the line). A card cut by
 * both edges (taller than the box's `view`, its bottom below it too) holds the line at the bottom edge,
 * the nearest to where the card ended that is still in view (2026-12-11 r14, 800 px: its bottom held 120
 * px below the view, the line out of sight). Pure.
 */
export function shrunkCopyTop(top: number, was: number | undefined, now: number, view = Infinity): number {
  if (was === undefined || top >= 0 || now >= was - ANCHOR_SLOP_PX) return top;
  return Math.max(0, Math.min(top + was - now, view - now));
}

/**
 * Where the row he reads stands once its height changed by something not his (news drawn into it):
 * `top` as held, `was` its height then, `now` its height, `view` the box's height. Cut by the top edge
 * with its bottom in view, the part he sees is its foot (a Threads card taller than a phone's view, read
 * at its field and Send), so its bottom holds and the change goes upward, out of sight (2026-12-12, 390
 * px: news grew the card 40 px and its field and Send went down 40 px). Its top in view, or the row cut
 * by both edges, keeps its top. A change his own input made since the mark (`his`: what he opened inside
 * the card opens where he pressed) keeps its top too.
 * `seen` (a row whose parts are known: lookedPart, the task owner's rule of 2026-12-13): the part of it he
 * looks at holds instead, to the pixel, whatever grew or shrank above or below it (`moved`: how far that
 * part moved in the row since the mark, or the line of it at the top edge when the part is cut there too,
 * partSeen; undefined once it is no longer drawn), the row cut by both edges too, and its height the same
 * (a line above it shrank, one below grew: review of rsfix2, minor 2). Once it is gone, the edge it was
 * tied to: its bottom when it was in the row's last part (`foot`: a Threads card's field and Send, 390 px,
 * news took the field away), else its top, the row's place in its list (1280 px, thread-reply-stays.spec.ts:
 * the answer to his reply drew the decision box he used anew, and holding the bottom moved the card 18 to
 * 53 px). Pure.
 */
export function cutReadTop(top: number, was: number | undefined, now: number, view: number, his: boolean, seen?: { moved: number | undefined; foot: boolean }): number {
  if (his || was === undefined) return top;
  // Its top in view: the part he looks at holds when the reader of the row knows it (PartLook `middle`), else the top.
  if (top >= -ANCHOR_SLOP_PX) return top - (seen?.moved ?? 0);
  const bottom = top + was;
  if (bottom <= 0) return top;
  if (seen?.moved !== undefined) return top - seen.moved;
  if (Math.abs(now - was) < ANCHOR_SLOP_PX) return top;
  if (bottom > view + ANCHOR_SLOP_PX || (seen && !seen.foot)) return top;
  return bottom - now;
}

/**
 * Which part of a row cut by the top edge he looks at (cutReadTop `seen`; the task owner's rule,
 * 2026-12-13): the part he last pressed in while any of it is in view (his box, his field, the decision
 * he answered); else the part holding the middle of what is in view of the row, and when the middle
 * falls between parts (the gap between two entries, the card's head line) the part nearest it, never the
 * row's own top (review of rsfix2, medium 2: 390 px, the middle in a 6 px gap held the card's top and 40
 * px of news above dropped the field and Send 40 px). `parts` in document order (a part before the parts
 * inside it), each with its top and bottom in the box's view and whether his last press was in it; `top`
 * and `bottom` the row's, `view` the box's height. The innermost part of those that qualify; -1 when the
 * row has no part with a height. Pure.
 */
export function heldPartIndex(parts: readonly { top: number; bottom: number; pressed?: boolean }[], top: number, bottom: number, view: number): number {
  const last = (ok: (p: { top: number; bottom: number; pressed?: boolean }) => boolean) => {
    for (let i = parts.length - 1; i >= 0; i--) if (ok(parts[i]!)) return i;
    return -1;
  };
  const pressed = last((p) => !!p.pressed && p.bottom > 0 && p.top < view && p.bottom > p.top);
  if (pressed >= 0) return pressed;
  const mid = (Math.max(0, top) + Math.min(view, bottom)) / 2;
  const at = last((p) => p.top <= mid && p.bottom > mid);
  if (at >= 0) return at;
  let near = -1;
  let gap = Infinity;
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]!;
    const d = p.top > mid ? p.top - mid : mid - p.bottom;
    if (p.bottom > p.top && d < gap) { near = i; gap = d; }
  }
  return near;
}

/** Whether input of his that scrolls or opens came since `mark` was read (or a pointer is held down). */
export const hisSince = (mark: { at?: number }, input: ScrollInput) => input.down || input.at > (mark.at ?? 0);

/**
 * Room at the bottom of a box, for the row being read when what stands below it got shorter at the
 * end of the range (2026-11-25, the Threads list: the card he read went to another group from the
 * end of the list, the list got 186px shorter below the place he read, and every card above it moved
 * down by 380px). `scrollTop` is the scroll that holds the row, `end` the box's true end (its range
 * without the room): the room is what the end lacks. The hook makes it while he reads there, and
 * otherwise only lets it shrink to this, so giving it back never moves what is on screen: the room
 * goes as he scrolls up out of it or the list grows below. At the very top no room is ever needed: a
 * scroll of 0 stands in any list (2026-12-05: a box at 0 whose rows were shorter than it kept 30 px,
 * the room holding itself up, its end below 0 by just that much). Pure.
 */
export function roomBelow(scrollTop: number, end: number): number {
  return scrollTop <= 0 ? 0 : Math.max(0, scrollTop - end);
}

/** How much of a row has to be in sight for it to be seen: a line of its words, or the whole of a lower row (px). */
export const SEEN_LINE_PX = 24;

/**
 * Whether a row held at `top`, `height` tall, would be seen there: `sight` is the part of the box he
 * sees, less what stands over it (a Threads list's bar). Room is made only to keep a row where he sees it.
 * A row whose place is out of sight has nothing to keep still, and the room for it pushed the whole list
 * out of the view, blank until he scrolled (2026-12-25: a card read far below its top and drawn again as
 * one line of the Tree, 788 px of list with 17,100 px of room under it; and Unsnooze pressed on the last
 * card at 390 px, where the card before it stood behind the bar and 641 of 676 px were room). Pure.
 */
export function rowInSight(top: number, height: number, sight: { top: number; bottom: number }): boolean {
  return Math.min(top + height, sight.bottom) - Math.max(top, sight.top) >= Math.min(SEEN_LINE_PX, height);
}

/**
 * The room at the bottom once more, measured: `max` is the box's scroll range with `room` in it, `to`
 * the scroll the room is for. A list shorter than its box reads its range as 0 (a scrollHeight never
 * below the box's own height), so roomBelow, given that end, falls short by the gap under the list; what
 * the range still lacks is added (2026-12-10, the old list at 1440 px: news drew a 344 px group above the
 * card he had followed up, the scroll held all but 27 px of it and everything in view moved down 27 px).
 * Once the room makes the box overflow its range grows with the room, so one more step reaches `to`. Pure.
 */
export function moreRoom(room: number, to: number, max: number): number {
  const lack = to - max;
  return lack < 0.5 ? room : room + lack;
}

/**
 * Room at the top of a box, for the row being read when what stands above it got shorter than the
 * box can scroll up (2026-11-25, the Threads list: a card above left while he read near the top, and
 * no scroll could keep his card where it was). `raw` is the scroll that puts the row back, below 0
 * when no scroll can (anchoredScrollTop with no floor), with the room there is now (`slack`) counted
 * in. The room grows by what the scroll lacks, and shrinks first when something above grows again:
 * the scroll moves only once there is no room left. Pure.
 */
export function slackStep(slack: number, raw: number): { slack: number; scrollTop: number } {
  const next = Math.max(0, slack - raw);
  return { slack: next, scrollTop: raw + next - slack };
}

/**
 * A row held with no room at the top (read with nothing of the list where he is: useScrollAnchor):
 * its place is held by the scroll alone, the room at the top let go (`slack`, counted in `raw` as
 * slackStep's is), never below the very top. What no scroll can hold is no hole above the list: the
 * rows glide up (2026-12-05: 318 px of room above a list shorter than its box). Pure.
 */
export function standInStep(slack: number, raw: number): { slack: number; scrollTop: number } {
  return { slack: 0, scrollTop: Math.max(0, raw - slack) };
}

/** The room there is stays, and no more is made: what of it is not needed goes first, as in slackStep, the scroll never below the very top. Pure. */
export function keptStep(slack: number, raw: number): { slack: number; scrollTop: number } {
  const next = Math.min(slack, Math.max(0, slack - raw));
  return { slack: next, scrollTop: Math.max(0, raw + next - slack) };
}

/** What a hold that began at the very top saw, so its end can go back there (releaseScrollTop). */
export interface ReadSession { fromTop: boolean; scrolled: boolean }

/**
 * Where the box goes when the person leaves the rows they read: back to the very top when they were
 * there as the hold began and did not scroll themselves, so what arrived above meanwhile shows (as it
 * would have, had they not been reading); else where it is, less the room kept at the top, which goes
 * with the hold, so nothing on screen moves. Pure.
 */
export function releaseScrollTop(session: ReadSession, slack: number, scrollTop: number): number {
  if (session.fromTop && !session.scrolled) return 0;
  return Math.max(0, scrollTop - slack);
}

/** What the person did that scrolls (a wheel, a key, a pointer or a touch): when last, and a pointer held down now. */
export interface ScrollInput { at: number; down: boolean }

/** The window events that step the ScrollInput (stepScrollInput). */
export const SCROLL_INPUT_EVENTS = ['wheel', 'keydown', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'dragend', 'touchstart', 'touchmove'] as const;

/** Keys that move a text field's caret by lines or pages, which can scroll the box around it. */
export const SCROLLING_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);

/**
 * The person's scroll input after one event at `now`. A wheel, a key, a press or a touch scrolls, so
 * its time is stamped; a pointer move scrolls nothing, and neither does a letter typed in a text field
 * (`inField`; 2026-11-25: a word typed in a card's Follow up box counted as his scroll, and WebKit's
 * pull at the end of the list stayed in, 376px). A press holds the pointer down until it goes up or
 * is cancelled, and also until a native drag ends, the pointer moves with no button pressed, or a
 * wheel or a key comes: a press with no release (a ctrl-click's context menu, a native drag on macOS)
 * left it down, and the engine's pull was never taken out again until his next click (2026-11-25, a
 * review). Pure; an event that changes nothing returns `input` itself.
 */
export function stepScrollInput(input: ScrollInput, e: { type: string; buttons?: number; key?: string; inField?: boolean }, now: number): ScrollInput {
  const up = input.down ? { ...input, down: false } : input;
  switch (e.type) {
    case 'pointerdown': return { at: now, down: true };
    case 'pointerup': case 'pointercancel': case 'dragend': return up;
    case 'pointermove': return e.buttons ? input : up;
    case 'keydown': return e.inField && !SCROLLING_KEYS.has(e.key ?? '') ? up : { at: now, down: false };
    case 'wheel': return { at: now, down: false };
    default: return { ...input, at: now };
  }
}

/**
 * Whether a commit's keep may put back a pull short of the end (enginePull `quiet`): only when nothing
 * but the commit's own DOM changes can have moved the box since its render began. The page made no
 * scroll of its own since (`marks`), no frame was drawn in between (`frames`: a scroll of his, a
 * wheel's tail or a momentum fling, is applied and dispatched only at a frame), and the row held was not
 * picked again since (`held.at`: his scroll's own event repicked it, and the render's scroll is not
 * where the mark stands). Else the old rule holds: put back only at the end of the range (review of
 * 5b7f82e7ad: a render that yielded across frames read 60 px of his wheel as the engine's and undid it). Pure.
 */
export function quietSinceRender(render: { at: number; marks: number; frames: number }, held: { at?: number }, now: { marks: number; frames: number }): boolean {
  return now.marks === render.marks && now.frames === render.frames && (held.at ?? -Infinity) <= render.at;
}

/**
 * How far the engine pulled the box up during one commit (px, 0 for none): the mark sat at the end of
 * the range (`atEnd`, taken at `at`), the box is higher now than as the commit's render began
 * (`before`), and no input that scrolls came since the mark. WebKit pulls a box at its end up by the
 * height of a row moved in the DOM above the view (out, then in again: a reorder, a row going to
 * another group) and never gives it back; the hook would read that as the person's own scroll
 * (2026-11-25, the Threads list: leaving it let its order follow again, and every card on screen
 * moved 386px). A scroll the page made before the render is in `before`, so it is never undone.
 * WebKit pulls a box short of its end too: a commit that takes a part of a row out and puts its new
 * part in its place (an approval box drawn live, then greyed) lays the box out in between, and the
 * box is pulled up by as much as the part is taller than what it had left below its view (2026-12-13,
 * the old Threads list in WebKit at 800 px: his Approve moved the card 57 px, his Follow up 158 px).
 * So with `quiet` (quietSinceRender: nothing but the commit's own DOM changes moved the box since
 * `before`) the pull is put back wherever the mark sat. `mark.at`: when `before` was read; input of his since
 * then makes the move his. Pure.
 */
export function enginePull(mark: { atEnd?: boolean; at?: number }, before: number | null, scrollTop: number, input: ScrollInput, quiet = false): number {
  if (!(mark.atEnd || quiet) || before === null || hisSince(mark, input)) return 0;
  const pull = before - scrollTop;
  return pull > ANCHOR_SLOP_PX ? pull : 0;
}

/**
 * How far the engine pulled the box up as a row was taken out and put in again in one task (a close
 * motion putting back the card React just removed: SCROLL_PUTBACK_EVENT), from the scroll the row was
 * marked at (px, 0 for none). WebKit pulls a box up then by as much as the row is taller than what the
 * box had left below its view, at the end of its range or not, and never gives it back (2026-12-02,
 * macOS WebKit: a card answered 97px from the end of the list moved every card on screen 21px). His
 * own press that closed the card (`his`) scrolls nothing; any other input since the mark, or a pointer
 * held down, makes the move his. Pure.
 */
export function putBackPull(mark: { scrollTop: number; at?: number }, scrollTop: number, input: ScrollInput, his: boolean): number {
  if (input.down || (!his && input.at > (mark.at ?? 0))) return 0;
  const pull = mark.scrollTop - scrollTop;
  return pull > ANCHOR_SLOP_PX ? pull : 0;
}

/**
 * Whether a scroll the hook did not write is the engine's clamp at the end and no scroll of the
 * person's: the mark sat at the end with no input since (enginePull, measured from the mark's own
 * scroll), and the box now sits at its new, lower end. WebKit sends that scroll before the
 * ResizeObserver sees the row that got shorter, so read as his scroll it moved what he read by the
 * lost height (2026-11-25, the Threads list: the line of the card he answered faded at the end of
 * the list, and the card above it moved 38px). A scroll the page makes itself from the end lands at
 * its end only when the end itself moved up. Pure.
 */
export function endClamp(mark: AnchorMark & { atEnd?: boolean; at?: number }, scrollTop: number, max: number, input: ScrollInput): boolean {
  return scrollTop >= max - ANCHOR_SLOP_PX && enginePull(mark, mark.scrollTop, scrollTop, input) > 0;
}

/**
 * Where the row being read stands for the next correction: the first of `places` still there (`ok`)
 * and measured when the row was picked (`top`). The hook passes the row itself (there and in its
 * order), then the row drawn right before it, then the one right after it: a row that left its place
 * (a card he answers goes to another group and is drawn again there) leaves its neighbour to hold
 * the place he read, where holding nothing moved every card he saw by its new height (2026-11-25, a
 * review: 186px). The row before it first: nothing above the pointer moves, and what was below closes
 * up under its line (holding the row after a tall card pushed the rows above it down, with room at
 * the top). Null when none is: a row is picked afresh. Pure.
 */
export function heldPlace<T>(places: ReadonlyArray<{ el: T | null; top?: number; ok: boolean }>): { el: T; top: number } | null {
  for (const p of places) if (p.el && p.ok && p.top !== undefined) return { el: p.el, top: p.top };
  return null;
}

/**
 * Whether `el` is the box itself or holds rows: a container, never the row being read. Its own top
 * does not move when rows come and go inside it, so holding it would hold nothing (2026-11-25, the
 * Threads list: the list itself held, a new card above pushed every card on screen). Pure.
 */
export function holdsRows(box: Pick<Element, 'querySelector'>, rows: string, el: Pick<Element, 'querySelector'>): boolean {
  return el === box || el.querySelector(rows) !== null;
}

/** Under half a pixel is subpixel layout, not a move: correcting it would fight rounding forever. */
export const ANCHOR_SLOP_PX = 0.5;

/**
 * A scroll box another keeper holds for a moment carries this attribute (a fold toggle, which
 * `useFoldAnchor` keeps in place by its clicked row), and `useScrollAnchor` leaves the box to it:
 * two keepers correcting one move undo each other, and the fold's keeper lets go of any scroll it
 * did not make. The keeper dispatches `SCROLL_RELEASED_EVENT` on the box when it lets go.
 */
export const SCROLL_HELD_ATTR = 'data-scroll-held';
export const SCROLL_RELEASED_EVENT = 'walnut-scroll-released';
/**
 * Dispatched on the box by an owner whose `reading` row changed with no scroll and no commit (the
 * pointer went to another row, the focus came in): `useScrollAnchor` picks its row again now, so the
 * next change above is measured against the row being read.
 */
export const SCROLL_REPICK_EVENT = 'walnut-scroll-repick';
/**
 * A box where a copy of a row that left holds its place (the close motion, components/org/leave-motion.ts)
 * carries this attribute: `useScrollAnchor` keeps holding rows, but a leave's release (back to the top,
 * the room at the top let go) waits until it is gone, so nothing moves the copy in its hold. Its setter
 * dispatches `SCROLL_REPICK_EVENT` as it takes the attribute away: the release that waited runs then.
 */
export const SCROLL_STAY_ATTR = 'data-scroll-stay';

/**
 * Dispatched on the box right after a row React removed was put back in its place (the close motion,
 * components/org/leave-motion.ts), saying when his own press closed it (putBackEvent): `useScrollAnchor`
 * puts back what the engine pulled meanwhile (putBackPull), before the frame is drawn. A keeper takes it
 * (preventDefault), so the motion knows a box no keeper holds (the retired request view's old cards): there
 * it keeps a copy's shrunk line in view itself (leave-scroll.ts holdShrunkLine).
 */
export const SCROLL_PUTBACK_EVENT = 'walnut-scroll-putback';
type PutBack = Event & { his?: boolean };
/** That event, saying whether his own press closed the row (a plain Event: every DOM dispatches it). */
export function putBackEvent(his: boolean): Event {
  const e: PutBack = new Event(SCROLL_PUTBACK_EVENT, { cancelable: true });
  e.his = his;
  return e;
}
export const putBackByHim = (e: Event): boolean => !!(e as PutBack).his;

/**
 * Dispatched (bubbling) from an element a scroll of his own brings into view, right before it scrolls:
 * a focus asked for by id (a search hit, a thread line, a link, a notification, a card's open), a
 * group he opened, a card he sent, a conversation opened at his message (scroll-jump.ts jumpTo). `useScrollAnchor` of every box above it
 * takes the jump as his: the row it held is let go (its old place is never written back, and no glide
 * is owed for the distance the jump moved), and a box with `reading` holds that element as the row
 * being read until he moves the pointer, scrolls, presses or types (2026-12-09, measured on the live
 * build: a search hit's card aligned 35,000 px down was put back where the row under his still
 * pointer had been, then glided down over 49 s).
 */
export const SCROLL_JUMP_EVENT = 'walnut-scroll-jump';
/**
 * Dispatched (not bubbling) on the box when the layout under its rows changed with no scroll and
 * nothing of the rows drawn (scroll-jump.ts tellKeepersMoved): `useScrollAnchor` reads the place it
 * holds again from the layout as it is now and goes on holding from there. Unlike the jump, nothing
 * is let go, written or taken as his scroll, and a box with nothing held stays with nothing held.
 */
export const SCROLL_RELAID_EVENT = 'walnut-scroll-relaid';

/** The keeper of a box is told what to hold (scroll-jump.ts holdInBox): `el` where it stands, or the place it holds `by` px higher in the box. */
export const SCROLL_HOLD_EVENT = 'walnut-scroll-hold';
export type HoldAsked = { el: Element } | { by: number };

/** Moving the pointer by more than this (px) is his move; a move the engine sends after a scroll or a layout change comes where the pointer already was. */
const JUMP_MOVE_PX = 2;

/**
 * Whether one input of his ends the hold of what his jump brought into view (`at`: where the pointer
 * was as it came, null when unknown): a wheel, a key, a press or a touch always; a pointer move only
 * once it is somewhere else (one with no place known ends nothing); a release, a cancel or a drag's end
 * never (they end a press made before). Pure.
 */
export function jumpEndsAt(at: { x: number | null; y: number | null }, e: { type: string; x: number | null; y: number | null }): boolean {
  if (e.type === 'pointerup' || e.type === 'pointercancel' || e.type === 'dragend') return false;
  if (e.type !== 'pointermove') return true;
  if (at.x === null || at.y === null || e.x === null || e.y === null) return false;
  return Math.abs(e.x - at.x) > JUMP_MOVE_PX || Math.abs(e.y - at.y) > JUMP_MOVE_PX;
}

/** What his jump brought into view, held as the row being read, and where the pointer rests since (null: no move seen yet). */
export interface JumpHold<T = Element> { el: T; x: number | null; y: number | null }

/**
 * The jump's hold after one input of his (`e`: its type and the pointer's place, null when it has
 * none): the first pointer move after the jump says where the pointer rests (an engine sends one
 * after a scroll or a layout change, where the pointer already was); every input after that ends the
 * hold or not by jumpEndsAt. Null stays null; whatever else the hold carries is kept. Pure.
 */
export function stepJump<J extends JumpHold<unknown>>(j: J | null, e: { type: string; x: number | null; y: number | null }): J | null {
  if (!j) return null;
  if (e.type === 'pointermove' && j.x === null && e.x !== null && e.y !== null) return { ...j, x: e.x, y: e.y };
  return jumpEndsAt(j, e) ? null : j;
}
