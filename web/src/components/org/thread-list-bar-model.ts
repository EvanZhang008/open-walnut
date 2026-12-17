/**
 * The bar row of a Threads list (ThreadListBar.tsx): how it is drawn, what its Clear all key reads,
 * the one Clear all of a screen that draws several lists that grey, and where the focus goes after
 * a press on the key. Pure, the last part over the DOM; the React file reads only this.
 */
import { STAY_GREYED } from '@/utils/stay-live';
import { viewOf } from '@/utils/clip-ancestors';
import type { StayClear } from './ack-stay-release';
import type { FocusOnward } from './ack-stay-focus';
import { COPY_ROWS, wholeIn } from './leave-motion-parts';
import { CLEAR_ALL_WORD } from './stay-words';
import { listBarOf, scrollPartToTop } from './thread-focus';

/** The row's class (styles/thread-list-bar.css). */
export const BAR_ROW = 'thread-list-bar';

/**
 * How the row is drawn:
 *  - 'bar': something is in it (the sweep's count, a key). Kept at the top of the list's scroller,
 *    on the pane's ground, marked as the list's bar (thread-focus.ts LIST_BAR);
 *  - 'place': nothing is in it, and a key may come (`kept`). Its room is kept, one key's line tall,
 *    with no ground, no edge and no mark, in its own place in the list: so the key's coming and
 *    going moves no card, in a list too short to scroll too (there no scroll can take the row's
 *    height up, and the card under his pointer went down by it);
 *  - 'none': nothing is in it and no key can come. No row at all.
 */
export type BarRowState = 'bar' | 'place' | 'none';

/** The row's state: `sweep`, the sweep draws its count; `keys`, how many keys it holds; `kept`, a key may come (keyMayCome). Pure. */
export const barRow = (sweep: boolean, keys: number, kept: boolean): BarRowState => (sweep || keys > 0 ? 'bar' : kept ? 'place' : 'none');

/**
 * The list's Clear all may come: the list greys what he presses and offers Clear all (`clears`:
 * threads_ack_clear on, in a list that holds his presses) and it has a card to grey (`cards`). An
 * empty list keeps no room: nothing in it can be pressed. Pure.
 */
export const keyMayCome = (clears: boolean, cards: boolean): boolean => clears && cards;

/** The key's words: the stay's own "Clear all" (stay-words.ts) and how many cards it lets go. Pure. */
export const clearKeyWords = (n: number): string => `${CLEAR_ALL_WORD} (${n})`;

/**
 * The one Clear all of a screen that draws several lists that grey (the new Threads screen: its own
 * requests, useRequestStay.ts, and the old cards among them, each list with a Clear all of its own):
 * its count is the sum, and one press runs every one of them, each given what was pressed. A key that
 * says "all" never leaves a greyed card of another list behind. One list alone is that list's own
 * (the same object); none, or nothing greyed anywhere: none. Pure.
 */
export function sumClears(clears: readonly (StayClear | null | undefined)[]): StayClear | null {
  const live = clears.filter((c): c is StayClear => !!c && c.n > 0);
  if (live.length < 2) return live[0] ?? null;
  return { n: live.reduce((sum, c) => sum + c.n, 0), run: (from) => { for (const c of live) c.run(from); } };
}

/** Where the focus goes after a press on the bar's Clear all (focusAfterClear). */
export type AfterClear = { to: 'key' } | { to: 'card'; at: number; jump: boolean } | { to: 'none' };

/**
 * After his press on the bar's Clear all. The key still drawn (a card whose press is on its way to
 * the server keeps its place, so the key counts it still) keeps the focus. The key gone with the
 * last greyed card: the first card of the list that takes the focus and is in his view, with no
 * scroll (the list holds still where he reads); with none in view, the first card of the list that
 * takes it, brought into view by the list's own jump (`jump`), so it lands below the bar. No card
 * left to take it: nowhere.
 *
 * The rule is read twice: a frame after the press, while the cards the clear let go still play their
 * leaving (`settled` false), and once more when the list stands still. A card that took the focus the
 * first time and is still in his view keeps it (`has`): the focus never moves twice under his eyes.
 * The jump waits for the second reading: a jump made while cards above still fold lands somewhere else.
 *
 * `cards`: the list's cards in its order; `takes`, it stays and has a head to focus; `seen`, that head
 * is whole in his view below the bar; `has`, that head has the focus now. Pure.
 */
export function focusAfterClear(keyStays: boolean, cards: readonly { takes: boolean; seen: boolean; has?: boolean }[], settled = true): AfterClear {
  if (keyStays) return { to: 'key' };
  const has = cards.findIndex((c) => c.takes && c.seen && c.has);
  if (has >= 0) return { to: 'card', at: has, jump: false };
  const seen = cards.findIndex((c) => c.takes && c.seen);
  if (seen >= 0) return { to: 'card', at: seen, jump: false };
  const first = cards.findIndex((c) => c.takes);
  return first >= 0 ? { to: 'card', at: first, jump: settled } : { to: 'none' };
}

/** What the focus rule reads of a list: its cards, and what of a card takes the focus (the list's own way on: ack-stay-focus.ts). */
export type ClearDoor = Pick<FocusOnward, 'cards' | 'head'>;

/** A card or a box greyed in place, on either Threads screen (useAckStay.tsx ackStayAttrs, utils/stay-live.ts STAY_GREYED). */
const GREYED = `[data-ack-stay], [${Object.keys(STAY_GREYED)[0]}]`;

/** How the rule is read on a drawn list: the list stands still (`settled`), and what an earlier reading gave the focus and still has it (`held`). */
export interface ClearReading { settled: boolean; held: HTMLElement | null }

/**
 * focusAfterClear on the list `list` as it is drawn after the press: `key`, the bar's key when it is
 * still drawn. A copy that plays a card's leaving is no card; a greyed card never takes the focus (a
 * second Enter would act on what he did not see). The jump is the list's own, the one every jump to a
 * card uses (thread-focus.ts scrollPartToTop: the card's top below the bar, the list's keeper told).
 * Returns what took the focus, or null.
 */
export function placeFocusAfterClear(list: HTMLElement, key: HTMLElement | null, door: ClearDoor, at: ClearReading = { settled: true, held: null }): HTMLElement | null {
  if (key?.isConnected) { key.focus({ preventScroll: true }); return key; }
  const cards = Array.from(list.querySelectorAll<HTMLElement>(door.cards)).filter((c) => !c.hasAttribute('data-copy') && !c.closest(COPY_ROWS));
  const heads = cards.map((c) => (c.matches(GREYED) ? null : c.querySelector<HTMLElement>(door.head)));
  const floor = listBarOf(list)?.getBoundingClientRect().bottom;
  const seen = (head: HTMLElement): boolean => {
    const view = viewOf(head);
    return wholeIn(head.getBoundingClientRect(), { top: Math.max(view.top, floor ?? view.top), bottom: view.bottom });
  };
  const to = focusAfterClear(false, heads.map((h) => ({ takes: !!h, seen: !!h && seen(h), has: !!h && h === at.held })), at.settled);
  if (to.to !== 'card') return null;
  if (to.jump) scrollPartToTop(list, cards[to.at]!);
  const head = heads[to.at]!;
  if (head !== at.held) head.focus({ preventScroll: true });
  return head;
}

/** How long after the press the focus is placed again when what took it leaves, and how often that is looked at. */
const KEEP_MS = 3000;
const LOOK_MS = 100;

/**
 * The focus after a press on the bar's Clear all, in `list`: placed a frame after the press is drawn
 * (the cards that leave play as copies, so what is in his view is read as he sees it), then kept for a
 * moment. When what took it leaves the page while the list settles (a card the clear let go folds to
 * its line, and its head goes with it), the focus has fallen to the page and is placed again by the
 * same rule. Once no copy plays a leaving the list stands still, and the rule is read one more time
 * (focusAfterClear `settled`): a card that has the focus in his view keeps it, one that the leaving
 * took out of his view gives it to the first that is in it, and only now does a jump bring a card up.
 * A focus he moved himself ends it: nothing is pulled back. `keyNow`: the bar's key as drawn now, or
 * null. Returns the stop.
 */
export function keepFocusAfterClear(list: HTMLElement, keyNow: () => HTMLElement | null, door: ClearDoor): () => void {
  if (typeof requestAnimationFrame === 'undefined') { placeFocusAfterClear(list, keyNow(), door); return () => {}; }
  let placed: HTMLElement | null = null;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const until = Date.now() + KEEP_MS;
  // The timer only looks at where the focus is and whether a copy still plays; what reads the list's layout runs in a frame, never from a timer.
  const look = () => {
    timer = undefined;
    if (!list.isConnected) return;
    const active = document.activeElement;
    // Fallen to the page only when what took it left the page: on the page with it still drawn, he pressed the pane's ground himself.
    const fell = (!active || active === document.body) && !placed?.isConnected;
    if (!fell && active !== placed) return;
    const late = Date.now() >= until;
    // Still: no copy plays a leaving any more, or its moment is over (a copy that stays for a stay of its own moves nothing).
    const stands = !settled && (late || !list.querySelector(COPY_ROWS));
    if (stands) settled = true;
    if (fell || stands) frame = requestAnimationFrame(place);
    else if (!late) timer = setTimeout(look, LOOK_MS);
  };
  const place = () => {
    frame = 0;
    if (!list.isConnected) return;
    const active = document.activeElement;
    placed = placeFocusAfterClear(list, keyNow(), door, { settled, held: placed && active === placed ? placed : null });
    if (Date.now() < until) timer = setTimeout(look, LOOK_MS);
  };
  let frame = requestAnimationFrame(place);
  return () => { if (frame) cancelAnimationFrame(frame); if (timer !== undefined) clearTimeout(timer); };
}
