/**
 * The bar row of a Threads list (ThreadListBar.tsx): how it is drawn, what its Clear all key reads,
 * the one Clear all of a screen that draws several lists that grey, and where the focus goes after
 * a press on the key. Pure, the last part over the DOM; the React file reads only this.
 */
import { tellKeepers } from '@/hooks/scroll-jump';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { STAY_GREYED } from '@/utils/stay-live';
import { viewOf } from '@/utils/clip-ancestors';
import type { FocusOnward } from './ack-stay-focus';
import { COPY_ROWS, wholeIn } from './leave-motion-parts';
import { CLEAR_ALL_WORD } from './stay-words';
import { listBarOf } from './thread-focus';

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

/**
 * The most of its list's view the row may take and still be kept at the top while he reads. A row
 * that takes more (a short pane: the Org page's side bar stacked above the chat at 390 px, its view
 * 339 px, its row with the count, List / Tree and the older cards' line 140 px of that) is the list's
 * first row and scrolls away with the cards: kept, the cards had about 60 % of the pane.
 */
export const BAR_KEPT_SHARE = 0.25;
/**
 * How far the row's own growth or shrinking may carry it past that share before it changes over:
 * a key that comes into it or a count's line that wraps, while he reads, never sends the row and the
 * key he is about to press out of his view (or back) in the same moment. A new view size decides afresh.
 */
export const BAR_KEPT_BAND = 0.05;

/**
 * The row, `rowPx` tall, is kept at the top of a list's view `viewPx` tall (one not laid out yet:
 * kept, as before). `was`: whether it is kept now, when only the row changed size since (the view is
 * the same); then it changes over only past the band. Pure.
 */
export function barKeptAtTop(rowPx: number, viewPx: number, was?: boolean): boolean {
  if (viewPx <= 0) return true;
  const share = was === undefined ? BAR_KEPT_SHARE : was ? BAR_KEPT_SHARE + BAR_KEPT_BAND : BAR_KEPT_SHARE - BAR_KEPT_BAND;
  return rowPx <= viewPx * share;
}

/**
 * The list's bar row as drawn, kept at the top or not (the one to find a key of the row in; what
 * covers the list's top is thread-focus.ts listBarOf, a kept row only), or null.
 */
export const listRowOf = (root: Element): HTMLElement | null => Array.from(root.children).find((el): el is HTMLElement => el.classList.contains(BAR_ROW) && el.getAttribute('data-testid') === 'thread-list-bar') ?? null;

/**
 * How the row lays out its keys and the sweep's count (`data-fit`). `line`: as it always did, the count
 * at the left, the keys at the right of the same line. A narrow row with three keys or more (Clear all,
 * List / Tree, Organize: about 266 px of 356 in the Org side bar at its default width beside the chat)
 * squeezed the count key until its words ran past its edges. There the keys are drawn tight (`tight`:
 * the standard's tight key, and Clear all without its number, as on a card) and the count keeps the
 * line beside them; only a row that still has no room for both puts the keys on a line of their own
 * under the count (`stacked`: the count stays first).
 */
export type BarFit = 'line' | 'tight' | 'stacked';
/** Below this width (px) a row with three keys or more draws them tight. */
export const BAR_TIGHT_BELOW = 420;
/** How much room a stacked row must have to spare before it goes back to one line (px): a count that grows or shrinks by a digit while he reads never flips it to and fro. */
export const BAR_FIT_BAND = 12;

/** What the row measures: its width inside, the count key's own width (0: none), the keys' width, and what a Clear all that may come will take beside them (0: it is there, or will not come). */
export interface BarRoom { many: boolean; row: number; count: number; keys: number; reserve: number; gap: number }

/**
 * The row's layout, from what it measures and the layout it has now. Measured with the Clear all that
 * may come counted (`reserve`), so the key's coming and going never changes it. From `line` a narrow
 * row goes `tight` first (its keys were measured at their full width); from `stacked` it goes back to
 * one line only with BAR_FIT_BAND to spare. A row not laid out (no width, or not a number): `line`. Pure.
 */
export function barFit(m: BarRoom, was: BarFit): BarFit {
  if (!m.many || !(m.row > 0) || m.row >= BAR_TIGHT_BELOW) return 'line';
  if (was === 'line') return 'tight';
  const need = (m.count > 0 ? m.count + m.gap : 0) + m.keys + m.reserve;
  // A tight row stacks only past a pixel: widths read whole, one at a time, may add up a pixel apart.
  return need <= m.row + (was === 'stacked' ? -BAR_FIT_BAND : 1) ? 'tight' : 'stacked';
}

/** The key's words: the stay's own "Clear all" (stay-words.ts) and how many cards it lets go. Pure. */
export const clearKeyWords = (n: number): string => `${CLEAR_ALL_WORD} (${n})`;

/** How many digits of its number the key always keeps room for: a count up to 999 never changes its width. */
export const CLEAR_ROOM_DIGITS = 3;

/**
 * The words the key keeps room for, whatever its number says now: its widest label, the number as
 * CLEAR_ROOM_DIGITS digits at least (drawn in tabular figures, every digit one width). So the key, its
 * unseen room while it is not there, and the keys' column are as wide at 9 as at 10 and at 99 as at
 * 100, and nothing beside them moves when only the number changes (2026-12-20, QA: 7 px a digit). Pure.
 */
export const clearKeyRoom = (n: number): string => `${CLEAR_ALL_WORD} (${'0'.repeat(Math.max(CLEAR_ROOM_DIGITS, String(Math.max(0, Math.trunc(n))).length))})`;

/** Where the focus goes after a press on the bar's Clear all (focusAfterClear). */
export type AfterClear = { to: 'key' } | { to: 'card'; at: number } | { to: 'none' };

/**
 * After his press on the bar's Clear all. The key still drawn (a card whose press is on its way to
 * the server keeps its place, so the key counts it still) keeps the focus. The key gone with the
 * last greyed card: the first card of the list that takes the focus and whose head is whole in his
 * view; else the first whose card is in his view at all (its head cut by the view's top: the card he
 * reads); else nowhere. The list is never scrolled for the focus: the press is in his view, and a
 * jump to a card out of it moved the list 1,600 px away from where he read (QA 2026-12-17, 800 and
 * 390 px: the jump went to the list's first card).
 *
 * The rule is read once the list stands still (keepFocusAfterClear), and again only when what took
 * the focus left the page.
 *
 * `cards`: the list's cards in its order; `takes`, it stays and has a head to focus; `seen`, that head
 * is whole in his view below the bar; `shown`, some of the card is in that view. Pure.
 */
export function focusAfterClear(keyStays: boolean, cards: readonly { takes: boolean; seen: boolean; shown?: boolean }[]): AfterClear {
  if (keyStays) return { to: 'key' };
  const seen = cards.findIndex((c) => c.takes && c.seen);
  if (seen >= 0) return { to: 'card', at: seen };
  const shown = cards.findIndex((c) => c.takes && c.shown);
  return shown >= 0 ? { to: 'card', at: shown } : { to: 'none' };
}

/** What the focus rule reads of a list: its cards, and what of a card takes the focus (the list's own way on: ack-stay-focus.ts). */
export type ClearDoor = Pick<FocusOnward, 'cards' | 'head'>;

/**
 * What of a card takes the focus when it draws no head: a card folded to one line (thread-fold.tsx
 * ThreadFoldedItem) has only its Show key (2026-12-18, QA on his data: the one card left after Clear
 * all was folded, no head took the focus and it stayed on the page).
 */
const FOLDED_KEY = '[data-testid="org-thread-show"]';

/** A card or a box greyed in place, on either Threads screen (useAckStay.tsx ackStayAttrs, utils/stay-live.ts STAY_GREYED). */
const GREYED = `[data-ack-stay], [${Object.keys(STAY_GREYED)[0]}]`;

/** A copy that plays a card's leaving, or a card inside one: no card of the list (placeFocusAfterClear, letGoBy). */
const isCopy = (c: HTMLElement): boolean => c.hasAttribute('data-copy') || !!c.closest(COPY_ROWS);

/**
 * The cards of `list` greyed as his press on the bar's Clear all finds them, by thread: what the press
 * lets go. Read before the press runs: a card his × greyed (useAckStay `folds`, the retired request view's
 * old cards) is drawn after it folded to its line, no longer greyed, and only this says the press let it go.
 * Its scope is only that: a card still greyed at the press. A card folded before the press is not in it
 * and keeps its Show key for the focus (a card he folded stays in the list). A copy playing a card's
 * leaving is no card here either.
 */
export function letGoBy(list: HTMLElement, door: ClearDoor): ReadonlySet<string> {
  const ids = Array.from(list.querySelectorAll<HTMLElement>(door.cards)).filter((c) => !isCopy(c) && c.matches(GREYED)).map((c) => c.dataset.threadId);
  return new Set(ids.filter((id): id is string => !!id));
}

/** How long after the press the focus is placed again when what took it leaves, and how often that is looked at. */
const KEEP_MS = 3000;
const LOOK_MS = 100;

/** What a run of presses let go (pressLetGo), till `until`. */
export interface LetGo { ids: ReadonlySet<string>; until: number }

/**
 * What his press at `now` lets go, with `fresh` its own (letGoBy): while the focus rule of an earlier
 * press is still in force (`was`, till its `until`), what that one let go is let go still, so a card the
 * first press folded to its line never takes the focus on its Show key after a second press. Pure.
 */
export function pressLetGo(was: LetGo | null, fresh: ReadonlySet<string>, now: number): LetGo {
  const ids = was && now < was.until ? new Set([...was.ids, ...fresh]) : fresh;
  return { ids, until: now + KEEP_MS };
}

/**
 * focusAfterClear on the list `list` as it is drawn after the press: `key`, the bar's key when it is
 * still drawn. A card takes it on its head, or on its Show key when it is folded to one line. A copy
 * that plays a card's leaving is no card; a greyed card never takes the focus (a second Enter would
 * act on what he did not see); nor does a card the press let go (`letGo`, letGoBy) that stays drawn
 * folded to its line: it is one of the cards he cleared, not one that stays, and Enter on its Show
 * key would open again what he just let go (2026-12-18: on the retired request view the old card his ×
 * greyed took the focus above the request card that stays). No card in his view to take it: the
 * first key left in the bar row (the Organize key), where his press was, else the list itself (made
 * focusable by script, out of the Tab order), never the page. Nothing is scrolled. Returns what took the focus.
 */
export function placeFocusAfterClear(list: HTMLElement, key: HTMLElement | null, door: ClearDoor, letGo: ReadonlySet<string> = new Set()): HTMLElement {
  if (key?.isConnected) { key.focus({ preventScroll: true }); return key; }
  const cards = Array.from(list.querySelectorAll<HTMLElement>(door.cards)).filter((c) => !isCopy(c));
  const foldedKey = (c: HTMLElement) => (c.dataset.threadId && letGo.has(c.dataset.threadId) ? null : c.querySelector<HTMLElement>(FOLDED_KEY));
  const heads = cards.map((c) => (c.matches(GREYED) ? null : c.querySelector<HTMLElement>(door.head) ?? foldedKey(c)));
  const floor = listBarOf(list)?.getBoundingClientRect().bottom;
  const viewBelowBar = (el: HTMLElement) => { const view = viewOf(el); return { top: Math.max(view.top, floor ?? view.top), bottom: view.bottom }; };
  const seen = (head: HTMLElement): boolean => wholeIn(head.getBoundingClientRect(), viewBelowBar(head));
  const shown = (card: HTMLElement): boolean => { const r = card.getBoundingClientRect(); const v = viewBelowBar(card); return r.height > 0 && r.bottom > v.top && r.top < v.bottom; };
  const to = focusAfterClear(false, heads.map((h, i) => ({ takes: !!h, seen: !!h && seen(h), shown: !!h && shown(cards[i]!)})));
  if (to.to !== 'card') {
    // No key there either (no Organize key, a row with nothing to press): the list itself, so the focus
    // is never on the page, where his next Tab would start from the top of the screen.
    const other = listRowOf(list)?.querySelector<HTMLElement>('button:not([disabled])') ?? list;
    if (other === list && !list.hasAttribute('tabindex')) list.setAttribute('tabindex', '-1');
    other.focus({ preventScroll: true });
    return other;
  }
  const head = heads[to.at]!;
  head.focus({ preventScroll: true });
  return head;
}

/**
 * The focus after a press on the bar's Clear all, in `list`: placed once the list stands still, no
 * copy playing a card's or a box's leaving any more (or the moment is over), never while they play.
 * A focus placed while they play is read by the leave motion as where he reads (leave-motion-parts.ts
 * readAt): a head below a box that left made the scroll take the box's place, and what stood above it
 * in his view came down by its height (2026-12-18, 800 px: 200 px). Then kept for a moment: when what
 * took it leaves the page (a card let go a moment later, the key with the press it waited for), the
 * focus has fallen to the page and is placed again by the same rule, once the list stands still again. A
 * focus he moved himself, while the list settles or after, ends it: nothing is pulled back. `keyNow`:
 * the bar's key as drawn now, or null; `letGo`, what the press let go (letGoBy). Returns the stop.
 */
export function keepFocusAfterClear(list: HTMLElement, keyNow: () => HTMLElement | null, door: ClearDoor, letGo: ReadonlySet<string> = new Set()): () => void {
  if (typeof requestAnimationFrame === 'undefined') { placeFocusAfterClear(list, keyNow(), door, letGo); return () => {}; }
  let placed: HTMLElement | null = null;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  const until = Date.now() + KEEP_MS;
  const onPage = (a: Element | null) => !a || a === document.body;
  // The timer only looks at where the focus is and whether a copy still plays; what reads the list's layout runs in a frame, never from a timer.
  const look = () => {
    timer = undefined;
    frame = 0;
    if (!list.isConnected) return;
    const active = document.activeElement;
    const late = Date.now() >= until;
    if (settled) {
      // Fallen to the page only when what took it left the page: on the page with it still drawn, he
      // pressed the pane's ground himself. Fallen, it waits again for the list to stand still.
      if (!(onPage(active) && !!placed && !placed.isConnected)) { if (active === placed && !late) timer = setTimeout(look, LOOK_MS); return; }
      settled = false;
    }
    // He moved the focus himself while the list settles (anywhere but the page and the key): his.
    if (!onPage(active) && active !== keyNow()) return;
    if (late || !list.querySelector(COPY_ROWS)) { settled = true; frame = requestAnimationFrame(place); }
    else timer = setTimeout(look, LOOK_MS);
  };
  const place = () => {
    frame = 0;
    if (!list.isConnected) return;
    placed = placeFocusAfterClear(list, keyNow(), door, letGo);
    if (Date.now() < until) timer = setTimeout(look, LOOK_MS);
  };
  frame = requestAnimationFrame(look);
  return () => { if (frame) cancelAnimationFrame(frame); if (timer !== undefined) clearTimeout(timer); };
}

/** The room a control he tabbed to keeps between itself and the row above it (px), as a jump to a card keeps (thread-focus.ts headRoomOf). */
const TAB_GAP = 8;
/** How long after a Tab key a focus that comes is the keyboard's (ms). */
const TAB_MS = 150;

/**
 * What he tabs to is never left under the row kept at the list's top. The row stands over the list's
 * scroller, so a control scrolled under it is "in view" for the browser: Shift+Tab onto it moved the
 * focus and scrolled nothing, and the focus stood where he could not see it (2026-12-20, in the Org
 * rail and on the Threads-only page alike, whose `scroll-padding-top` counts only its header). Here,
 * once per focus that a Tab key brought into the list `bar` is the row of: the view `box` scrolls up
 * by what the row covers of the control, and a little room. Only the keyboard's own focus: a focus
 * placed by script chose its place (after Clear all the list is never scrolled for the focus), and a
 * pointer cannot press what the row covers. The list's keepers are told, as for the card's stuck row
 * (stuck-bar-clear.ts): a scroll done for him at his own key. Returns the stop.
 */
export function keepTabFocusBelowBar(bar: HTMLElement, box: HTMLElement): () => void {
  const list = bar.parentElement;
  if (!list || typeof performance === 'undefined') return () => {};
  let tabAt = -Infinity;
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Tab') tabAt = performance.now(); };
  const onFocus = (e: FocusEvent) => {
    const to = e.target;
    if (!(to instanceof HTMLElement) || performance.now() - tabAt > TAB_MS || bar.contains(to) || !bar.isConnected) return;
    const short = bar.getBoundingClientRect().bottom + TAB_GAP - to.getBoundingClientRect().top;
    if (short > 0) { tellKeepers(box); markProgrammaticScroll(box); box.scrollTop -= short; }
  };
  document.addEventListener('keydown', onKey, true);
  list.addEventListener('focusin', onFocus);
  return () => { document.removeEventListener('keydown', onKey, true); list.removeEventListener('focusin', onFocus); };
}
