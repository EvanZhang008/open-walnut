/**
 * ContextMenu — Walnut's OWN right-click menu, for any surface that is an app
 * object rather than a document (tabs, rows, icons, message bubbles).
 *
 * Why a shared one: four surfaces had each hand-rolled a portal + clamp + Escape
 * + backdrop (notes tree, session file tree, code view, calendar), and every new
 * surface either copied ~80 lines or shipped the browser menu instead. This is
 * the same behaviour once:
 *
 *   · placed by `useMenuPlacement` (measured flip + viewport clamp + height cap,
 *     so a long menu near the bottom edge scrolls instead of hanging off it),
 *   · portalled to <body> so a scroll container can't clip it,
 *   · a backdrop that swallows the NEXT right-click too (a second right-click
 *     elsewhere moves the menu instead of stacking two),
 *   · Escape / outside-click / scroll dismissal — a cursor anchor is a frozen
 *     viewport point, so once the page scrolls it no longer points at its row,
 *   · arrow-key + Home/End navigation with Enter to run the focused item.
 *
 * `useContextMenu` is the call-site half: it holds the target and applies the
 * keep-the-native-menu rules (`utils/context-menu.ts`). Typical use is two lines:
 *
 *   const menu = useContextMenu<Row>()
 *   <div onContextMenu={(e) => menu.open(e, row)} />
 *   {menu.state && <ContextMenu point={menu.state.point} items={…} onClose={menu.close} />}
 */
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { SparklesIcon } from '@/components/icons/SparklesIcon';
import '@/styles/pick-and-nav.css';
import '@/styles/context-menu-setting.css';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useMoreBelow } from '@/hooks/useMoreBelow';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import {
  keepNativeContextMenu,
  normalizeContextMenuItems,
  selectionForGesture,
  type ContextMenuItem,
  type PressSelection,
} from '@/utils/context-menu';
import { rowAnchorOf, scrollMovedRow, type RowAnchor } from '@/utils/cursor-menu-scroll';
import { releasePageSelection } from '@/utils/selection-release';
import { Chip, MenuCaret } from '@/components/controls';

export { normalizeContextMenuItems };
export type { ContextMenuItem };

/**
 * The ✦ that leads an AI row's words (`item.ai`).
 *
 * INSIDE the label span, before the text, rather than in the `icon` slot: `icon` is a 14px column, so
 * on a menu that draws no other icons it would indent one group's words and leave the rest flush left.
 * One implementation here, so every surface's AI rows carry the same glyph in the same place.
 */
function aiMark() {
  return <span className="wn-context-ai-mark"><SparklesIcon size={13} /></span>;
}

export interface ContextMenuPoint {
  x: number;
  y: number;
}

interface ContextMenuProps {
  point: ContextMenuPoint;
  items: ContextMenuItem[];
  /**
   * `why` = 'anchor': the press that closed it landed on the element it opened from (`returnFocus`,
   * else `anchorRef`), under the backdrop. Its owner swallows the click that follows, which WebKit
   * delivers to that button and which would open the menu again (2026-11-05 review: a second
   * click on Remote Hosts' Add host left its menu open).
   */
  onClose: (why?: 'anchor') => void;
  /** Accessible name — say what the menu acts on ("Note tab actions"). */
  ariaLabel?: string;
  testId?: string;
  /**
   * Extra class on the box, for a surface that wants ONE width for every object it opens on.
   *
   * The default box is content-sized between `min-width` and `max-width`, which is right for a menu
   * whose rows are all labels; it is wrong where a row carries the object's own title, because then the
   * panel edge moved by up to 105px between two right-clicks in one triage pass (measured on a mail
   * list) and a flipped-left menu moved every item's x with it.
   */
  className?: string;
  /**
   * The element the gesture started on, refocused when ESCAPE closes the menu.
   *
   * Without it `document.activeElement` was `<body>` after Escape, so a keyboard user's place in a
   * fifty-row list restarted at the top of the document. Escape only, deliberately: an outside click has
   * already focused what it landed on, an item can open a composer or navigate, and a window blur means
   * focus left the window. See the Escape handler for what that narrowness is protecting.
   */
  returnFocus?: HTMLElement | null;
  /**
   * Which edge of the box sits at `point`: 'left' (default, the right-click convention: it opens
   * rightward from the cursor) or 'right' (it opens leftward, for a menu dropped from a button at
   * the right end of a bar).
   */
  align?: 'left' | 'right';
  /**
   * A menu a BUTTON opens (Remote Hosts' Add host): placed under that button with its right edge on
   * the button's, at every width, instead of at `point` opening rightward. A cursor point clamped at
   * a narrow window's edge slid the menu under the neighbouring button, detached from its own.
   */
  anchorRef?: RefObject<HTMLElement | null>;
  /**
   * Opened from the keyboard (Enter, Space or ArrowDown on its button): the first item is
   * highlighted at once, so Enter runs it (2026-11-04 Remote Hosts review: nothing was).
   */
  highlightFirst?: boolean;
  /**
   * A button-opened menu (`anchorRef`) that should open above its button when there is room there,
   * into the free space of the box it sits in (a thread card's box menu at the box's foot). Default down.
   */
  preferSide?: 'up' | 'down';
}

/**
 * Which rows the highlight walks, which now INCLUDES the disabled ones.
 *
 * A disabled item carries the reason it is disabled, and that reason used to ride in `title` alone: a
 * mouse could hover it, a keyboard could never reach it, so four greyed-out lines on a send-less account
 * read as inactive with no reachable explanation. The highlight is a class plus `aria-activedescendant`
 * on the container rather than DOM focus, so a `disabled` button can hold it perfectly well; only
 * RUNNING one is refused (`canRunItem`).
 */
export const contextMenuNavigable = (item: ContextMenuItem) =>
  !item.divider && !item.section && !item.info && (!!item.onSelect || !!item.disabled);

/** May Enter run this row? The disabled ones are reachable, never runnable. */
export const contextMenuRunnable = (item: ContextMenuItem) =>
  contextMenuNavigable(item) && !item.disabled && !!item.onSelect;

const isFocusable = contextMenuNavigable;
const canRunItem = contextMenuRunnable;

/**
 * Does focus leaving the menu end it? The decision the `onBlur` below makes, on its own so it can be
 * graded without a DOM (this tier has no jsdom, and the answer is the whole rule).
 *
 * Three cases, and only the first closes. A real element outside the menu means focus has walked into
 * the page behind (Tab), and leaving the menu mounted there is the failure this exists for: an
 * `inset: 0` backdrop still over everything, swallowing the next click, while the arrow keys steer a
 * menu nothing is focused in. A node INSIDE the menu is ordinary navigation between its own items. A
 * null `relatedTarget` means focus went nowhere, which is exactly what pressing a <button> does in
 * WebKit (macOS does not focus buttons on mousedown), so closing on it would unmount the menu between
 * the press and the click on every single item.
 */
export function closeContextMenuOnBlur(
  next: Node | null,
  menu: { contains(node: Node): boolean } | null,
): boolean {
  if (!next) return false;
  return !menu?.contains(next);
}

/**
 * Does this key move the highlight, and by how much? `0` means it is not ours.
 *
 * TAB IS OURS, and that is the whole point of this function. The items are real `<button>`s, so Tab
 * walked DOM FOCUS through them while the highlight (a class) stayed where the arrows left it: Enter
 * then ran the item the browser had focused and not the one the human could see highlighted, which on
 * a mail row menu is a provider write against the wrong message. Captured here, Tab is just another
 * step of the same single focusIndex, and the two engines stop disagreeing (WebKit's first Tab used to
 * blur the menu and close it, Chromium's walked eight items and closed on the ninth).
 */
export function contextMenuStep(key: string, shift: boolean): number {
  if (key === 'ArrowDown') return 1;
  if (key === 'ArrowUp') return -1;
  if (key === 'Tab') return shift ? -1 : 1;
  return 0;
}

/**
 * Which `info` rows END a run of adjacent info rows, so the run can be drawn as a TITLE BLOCK.
 *
 * A mail row's menu opens with two info lines (the message, then its account), and styled like the rows
 * under them they read as two disabled items: the account line sat 1px above the first action with no
 * rule between them, so the line immediately above the item people aim for looked like a menu line and
 * swallowed the click. The last row of the run carries the rule (see `heading-end` in globals.css).
 */
export function contextMenuHeadingEnds(rows: ContextMenuItem[]): Set<number> {
  const out = new Set<number>();
  rows.forEach((row, index) => {
    if (!row.info) return;
    const next = rows[index + 1];
    if (!next || !next.info) out.add(index);
  });
  return out;
}

/**
 * Where the "why is this disabled" sentence goes: AFTER the last row of each run of adjacent disabled
 * rows that share one reason, as its own row.
 *
 * Drawn once per run, because the three send items share one capability gate and three copies of one
 * sentence is a wall rather than an explanation. Its own row rather than a second line inside the first
 * one, which is what made one of three grouped rows 52px tall next to two 30px siblings, and what
 * indented the sentence 22px for an icon column this menu never draws.
 */
export function contextMenuReasonRows(rows: ContextMenuItem[]): Map<number, string> {
  const out = new Map<number, string>();
  let why = '';
  let at = -1;
  const flush = () => { if (why && at >= 0) out.set(at, why); };
  rows.forEach((row, index) => {
    // A rule or a heading between two disabled rows does not restart the run: they are still the same
    // group as far as the eye is concerned.
    if (row.divider || row.section || row.info) return;
    const next = row.disabled ? (row.title ?? '') : '';
    if (next !== why) { flush(); why = next; at = -1; }
    if (next) at = index;
  });
  flush();
  return out;
}

/**
 * The anchor rides a sticky or fixed part of its pane (a settings pane's compact header): a scroll
 * moves the content under it, never the anchor, so where the anchor sits says nothing about that
 * scroll. What it rides over does: a person's scroll moves that content, while the browser's scroll
 * anchoring (a live update above, which shifts scrollTop to keep the view where it was) does not.
 * So the menu reads the content under the pinned part (`under`): the row on screen right below it,
 * found at a point just under its bottom edge. Not the block it sticks in: a task added to the same
 * project above the visible rows moves that block's top while anchoring keeps the rows in place.
 * With nothing on screen there, the block or the pane's first other child that moves with the
 * content (in flow, with a box). Every Home navigation project header is sticky
 * (home-navigation.css), and "any scroll of the pane closes" (1a91f2a69) took its menu down under
 * the hand whenever a task was added or removed above it (2026-11-10, a shared CI fixture). A fixed
 * part has no such content: any scroll of its pane closes (`under` null).
 */
function pinnedInPane(el: HTMLElement): { under: HTMLElement | null } | null {
  let holder: HTMLElement | null = null;
  for (let p: HTMLElement | null = el; p; p = p.parentElement) {
    const cs = getComputedStyle(p);
    const scrolls = /(auto|scroll|overlay)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight;
    if (!holder) {
      if (cs.position === 'fixed') return { under: null };
      if (cs.position === 'sticky') { holder = p; continue; }
      if (scrolls) return null;
    } else if (scrolls || !p.parentElement) {
      return { under: contentUnder(holder, p) };
    }
  }
  return null;
}

/** Moves with its pane's content: no sticky, fixed or absolute box between it and the pane, and a
 *  box of its own. */
function movesWithContent(el: HTMLElement, pane: HTMLElement): boolean {
  if (el.getBoundingClientRect().height <= 0) return false;
  for (let p: HTMLElement | null = el; p && p !== pane; p = p.parentElement) {
    if (/^(sticky|fixed|absolute)$/.test(getComputedStyle(p).position)) return false;
  }
  return true;
}

function contentUnder(holder: HTMLElement, pane: HTMLElement): HTMLElement | null {
  const r = holder.getBoundingClientRect();
  // Every element at that point, the menu's backdrop and the menu first: they are not in the pane.
  const hits = typeof document.elementsFromPoint === 'function'
    ? document.elementsFromPoint(r.left + Math.min(16, r.width / 2), r.bottom + 2) : [];
  for (const hit of hits) {
    if (!(hit instanceof HTMLElement) || hit === pane || !pane.contains(hit) || holder.contains(hit)) continue;
    if (movesWithContent(hit, pane)) return hit;
  }
  const block = holder.parentElement;
  const candidates = block && block !== pane ? [block] : [...pane.children];
  return candidates.find((c): c is HTMLElement => c !== holder && c instanceof HTMLElement && movesWithContent(c, pane)) ?? null;
}

export function ContextMenu({
  point, items, onClose, ariaLabel, testId, className, returnFocus, align = 'left', anchorRef, highlightFirst, preferSide,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const baseId = useId();
  // useMenuPlacement takes a trigger ref for the button path; a context menu has
  // no trigger element, only the cursor, so the ref stays empty by design.
  const noTrigger = useRef<HTMLElement | null>(null);
  const [focusIndex, setFocusIndex] = useState(-1);
  // Did a KEY move the highlight last? Only then is the row ringed (data-highlight="keys" on the box):
  // under the pointer it is the grey fill alone, as in every other menu.
  const [keyed, setKeyed] = useState(false);
  // Where the pointer last really was (a cursor-opened menu starts at its point). A row that slides
  // under a pointer at rest (the box followed a key, or the menu opened right here) gets a mouseenter
  // too, and that is no move: the highlight stays the keyboard's, ring and all. Before this the
  // highlight jumped to that row and Enter ran a row nobody picked.
  const pointerAt = useRef<{ x: number; y: number } | null>(anchorRef ? null : { x: point.x, y: point.y });
  const pointerOn = (e: React.MouseEvent, index: number) => {
    const was = pointerAt.current;
    pointerAt.current = { x: e.clientX, y: e.clientY };
    // With no place known yet (a menu opened from its button), a keyboard's menu waits for a second event.
    if (was ? was.x === e.clientX && was.y === e.clientY : keyed) return;
    setKeyed(false);
    setFocusIndex(index);
  };
  const rows = useMemo(() => normalizeContextMenuItems(items), [items]);
  // align 'left' = the menu's LEFT edge sits at the cursor and it opens
  // rightward, which is the platform convention (and never covers the row the
  // click landed on). The hook still flips/clamps at the viewport edges.
  const placement = useMenuPlacement(true, anchorRef ?? noTrigger, menuRef, anchorRef ? { align: 'right', gap: 4, ...(preferSide ? { preferSide } : {}) } : { anchorPoint: point, align, gap: 2 });

  // Held in a ref so the Escape handler below does not have to be rebuilt when the prop identity moves.
  const back = useRef<HTMLElement | null>(returnFocus ?? null);
  back.current = returnFocus ?? back.current;
  // The button a button-opened menu hangs from, read by the scroll closer below (subscribed once).
  const button = useRef(anchorRef);
  button.current = anchorRef;

  useEffect(() => {
    menuRef.current?.focus({ preventScroll: true });
    if (highlightFirst) { setKeyed(true); setFocusIndex(rows.findIndex(isFocusable)); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dismissal. Scroll closes outright: the anchor is a viewport point, so after
  // a scroll the menu would describe a row that has moved out from under it.
  //
  // The scroll dismisser arms ONE FRAME LATE, and that delay is load-bearing: it
  // is what stops the menu from dismissing ITSELF on its own opening. Opening a
  // menu re-renders its host row, and when that row lives in a scroll container
  // the commit can clamp the container's scrollTop, which fires `scroll` — so the
  // menu vanished a few milliseconds after it appeared. Measured on the main
  // list's project header (menu mounted at t=4175ms, `scroll` on
  // `.todo-panel-list` at t=4183, menu gone at t=4186), where it surfaced as a
  // right-click that intermittently produced no menu at all, and as a menu whose
  // rows a test could see and then not find. The settle scroll belongs to the
  // mount commit's own frame, so anything arriving in a LATER frame is a real
  // scroll and still closes; a user cannot scroll inside the frame in which their
  // own right-click opened the menu.
  // The dismissal listeners subscribe ONCE, reading the latest `onClose` from a ref. Hosts pass an
  // inline arrow, so with `[onClose]` as the dependency every host re-render re-subscribed them, and a
  // re-render that happened INSIDE a keystroke (the page's own Escape handler deselects the task, which
  // re-renders the panel) removed this Escape listener before the window reached it: the menu stayed
  // open and the task lost its selection instead (2026-09-23, after a Locate).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const backdropRef = useRef<HTMLDivElement | null>(null);
  // Escape is the shared overlay layer's (useOverlayLayer): it is taken in the capture phase before
  // any page handler (the full screen's Esc, a task deselect) and only the topmost layer closes, so
  // one Esc never closes the menu AND the full screen under it (2026-10-02, the chat column's tab
  // list). An outside press is the backdrop's (it is in `refs`, so the layer never closes twice).
  useOverlayLayer({
    passOutsideClick: true,
    open: true,
    refs: [menuRef, backdropRef],
    trapFocus: false,
    onClose: (reason) => {
      if (reason !== 'escape') return;
      closeRef.current();
      // ESCAPE ONLY, and that narrowness is the design. Escape is the one dismissal whose whole point is
      // "put me back where I was": without this `document.activeElement` was `<body>`, so a keyboard user
      // in a fifty-row list restarted at the top of the document. The other dismissals must NOT do this:
      // an outside click has already focused whatever it landed on, a window blur means focus left the
      // window, and restoring in an unmount cleanup fires on React's StrictMode double-mount, which
      // focused the row while the menu was still opening and closed the menu through its own `onBlur`.
      // `isConnected`, because a sync can have dropped the row in the meantime.
      const row = back.current;
      if (row?.isConnected) row.focus({ preventScroll: true });
    },
  });
  useEffect(() => {
    const close = () => closeRef.current();
    // Where the anchored row sat once the menu was up (a frame late: the gesture's own re-render can
    // clamp its list's scrollTop first).
    let anchor: RowAnchor | null = null;
    let scrollArmed = false;
    // A menu on a sticky or fixed control (pinnedInPane): a scroll moves the content under it, never
    // the control, so a scroll of the pane holding it closes the menu once that content moved.
    let pinned = false;
    let under: RowAnchor | null = null;
    const arm = requestAnimationFrame(() => {
      scrollArmed = true;
      anchor = rowAnchorOf(back.current);
      const pin = back.current?.isConnected ? pinnedInPane(back.current) : null;
      pinned = !!pin;
      under = rowAnchorOf(pin?.under);
    });
    const onScroll = (e: Event) => {
      if (!scrollArmed) return;
      if (menuRef.current?.contains(e.target as Node)) return;
      // A menu a BUTTON opened (anchorRef) never closes on a scroll. Its placement follows the
      // button on every scroll (useMenuPlacement), so it never points at the wrong thing; and a
      // person cannot scroll the page behind it without closing it first (the backdrop takes the
      // press and the wheel). So a scroll heard here is the page laying itself out: a section
      // above filling in, scroll anchoring that kept the row only roughly in place, a landing
      // holding its row in view (2026-11-14: Remote Hosts' Overview read its hosts after Settings
      // landed on a row, the row moved 61px under its open More menu, and the menu closed under
      // the hand). A button gone from the page falls through to the row rule below.
      if (button.current?.current?.isConnected) return;
      // ONLY a scroll that MOVED the anchored row (cursor-menu-scroll.ts). Closing on scroll exists
      // because the row moves out from under the menu. This listener is on `window` in the CAPTURE
      // phase, so it also hears every unrelated pane: a folder list restoring its offset after a sync,
      // a timeline following its own tail, a drawer opening. Each of those took the menu down under a
      // hand that never moved: the "right-click disappears after about two seconds" report
      // (2026-09-22). And the row's own list scrolls without moving it: a live update above the row
      // (another task, project or tier changing) makes the browser's scroll anchoring shift scrollTop
      // to keep the row in place (2026-11-04, the folder menu's Sprint picker on a shared CI fixture).
      // With no anchor to reason about (a caller that passes no `returnFocus`), any scroll closes.
      if (pinned) {
        const scrolled = e.target;
        if (anchor?.el.isConnected && scrolled instanceof Node && !scrolled.contains(anchor.el)) return;
        // The content under the pinned control stayed put: scroll anchoring, not a scroll.
        if (under && !scrollMovedRow(under, scrolled)) return;
        close();
        return;
      }
      if (scrollMovedRow(anchor, e.target)) close();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      cancelAnimationFrame(arm);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, []);

  // Did the KEYBOARD move the highlight? Only then may the box scroll to it (see the effect below): a
  // hovered item is visible by definition, and scrolling under the pointer moves the row out from under
  // the press that is landing on it.
  const followKey = useRef(false);

  const move = useCallback((delta: number) => {
    followKey.current = true;
    setKeyed(true);
    setFocusIndex((current) => {
      const focusables = rows.map((row, index) => (isFocusable(row) ? index : -1)).filter((i) => i >= 0);
      if (!focusables.length) return -1;
      const position = focusables.indexOf(current);
      const next = position === -1
        ? (delta > 0 ? 0 : focusables.length - 1)
        : (position + delta + focusables.length) % focusables.length;
      return focusables[next];
    });
  }, [rows]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const step = contextMenuStep(e.key, e.shiftKey);
    if (step !== 0) { e.preventDefault(); move(step); return; }
    if (e.key === 'Home') {
      e.preventDefault();
      followKey.current = true;
      setKeyed(true);
      setFocusIndex(rows.findIndex(isFocusable));
      return;
    }
    if (e.key === 'End') {
      e.preventDefault();
      followKey.current = true;
      setKeyed(true);
      const last = [...rows].reverse().findIndex(isFocusable);
      setFocusIndex(last === -1 ? -1 : rows.length - 1 - last);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      const row = rows[focusIndex];
      // A disabled row can hold the highlight (so its reason is reachable) and must not run.
      if (row && isFocusable(row)) {
        e.preventDefault();
        if (!canRunItem(row)) return;
        row.onSelect?.();
        if (!row.keepOpen) onClose();
      }
    }
  };

  // The highlight stays INSIDE the clamped box. `useMenuPlacement` caps the height in a short window,
  // and the arrows walked the highlight straight off the visible edge: the seventh ArrowDown highlighted
  // an item 7px below the box, End highlighted one 37px below it, `scrollTop` never moved, and Enter then
  // ran an item nobody could see. Scrolled by hand rather than with `scrollIntoView`, which in WebKit
  // walks up and scrolls the page behind a fixed box.
  useLayoutEffect(() => {
    const box = menuRef.current;
    const byKey = followKey.current;
    followKey.current = false;
    // HOVER never scrolls. The item under the pointer is already visible, and a box that nudges itself
    // by a pixel of rounding moves the row out from under the click that is landing on it (measured: a
    // menu press took 1.5s to settle while the pointer and the box chased each other).
    if (!box || focusIndex < 0 || !byKey) return;
    // By ID, never `box.children[focusIndex]`: the box also holds rows that are not items (a title
    // block, a disabled group's reason), so the index of a row in `rows` is not its index in the DOM.
    // An attribute selector rather than `#id`, because `useId` produces ids holding `:`.
    const item = box.querySelector<HTMLElement>(`[id="${itemId(focusIndex)}"]`);
    if (!item) return;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  }, [focusIndex]);

  // Anything past the bottom edge fades the foot (useMoreBelow); measured after every placement
  // change, because the cap is what creates the overflow.
  const more = useMoreBelow(menuRef, [placement, rows.length]);

  // The reason a row is disabled is drawn ONCE per run of adjacent disabled rows that share it: the
  // three send items share one capability gate, and three copies of one sentence is a wall rather than
  // an explanation. Each of those rows still carries it in `title`, so hovering any of them says it too.
  const reasonRows = useMemo(() => contextMenuReasonRows(rows), [rows]);
  // The info rows that close a title block, so the block gets a rule under it (R3-01).
  const headingEnds = useMemo(() => contextMenuHeadingEnds(rows), [rows]);

  const itemId = (index: number) => `${baseId}-item-${index}`;
  // EVERY heading line, so a screen reader hears what the menu is about (a mail row's menu names the
  // message on one line and its account on the next). `info` rows are not focusable, so nothing else
  // would ever announce them.
  const infoIds = rows
    .map((row, index) => (row.info ? `${baseId}-info-${index}` : ''))
    .filter(Boolean)
    .join(' ');

  return createPortal(
    <>
      <div
        ref={backdropRef}
        className="wn-context-backdrop"
        onPointerDown={(e) => {
          const own = back.current ?? anchorRef?.current ?? null;
          const r = own?.isConnected ? own.getBoundingClientRect() : null;
          const onOwn = !!r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
          onClose(onOwn ? 'anchor' : undefined);
        }}
        onContextMenu={(e) => { e.preventDefault(); onClose(); }}
        // A WHEEL over the page behind CLOSES the menu, which is the same rule the `scroll` listener
        // above already states: the anchor is a frozen viewport point, so once the list moves the menu
        // no longer points at its row. The backdrop is `inset: 0` and takes the wheel before any
        // scroller sees it, so without this a flick over the list neither scrolled the list nor closed
        // the menu and the gesture was silently inert. The menu is a SIBLING of this, so a wheel over
        // the menu itself still scrolls the menu.
        onWheel={() => onClose()}
      />
      <div
        ref={menuRef}
        className={`wn-context-menu wn-overlay wn-menu${rows.some((row) => row.pill) ? ' has-pills' : ''}${className ? ` ${className}` : ''}`}
        style={menuPlacementStyle(placement)}
        role="menu"
        aria-label={ariaLabel}
        // The container holds focus and the highlight is a class, so the highlighted item has to be
        // NAMED for anything but a sighted user: without this the arrows moved and assistive tech was
        // told nothing at all.
        {...(focusIndex >= 0 ? { 'aria-activedescendant': itemId(focusIndex) } : {})}
        {...(infoIds ? { 'aria-describedby': infoIds } : {})}
        data-testid={testId}
        data-more={more ? 'true' : undefined}
        data-highlight={keyed ? 'keys' : undefined}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        // The pointer's place over anything in the box that is not a row (a rule, a heading, the padding).
        onMouseMove={(e) => { pointerAt.current = { x: e.clientX, y: e.clientY }; }}
        // Focus LEAVING the menu ends it. Tab is answered above now, so this is the backstop for every
        // other way focus can walk out into the page behind while this stays mounted: an `inset: 0`
        // backdrop over everything, swallowing clicks, and arrow keys that no longer reach the menu they
        // are steering. The window's own `blur` (above) does not cover it, because focus never left the
        // window.
        //
        // Which blurs count is `closeContextMenuOnBlur` above, in one place because that is the rule
        // a test can grade.
        onBlur={(e) => {
          if (closeContextMenuOnBlur(e.relatedTarget as Node | null, menuRef.current)) onClose();
        }}
        // A right-click INSIDE the menu must not open the browser's menu on top
        // of ours, and must not close it either (that reads as a mis-click).
        onContextMenu={(e) => e.preventDefault()}
        // Menu-portal hard rule (web/src/AGENTS.md): React events bubble through
        // portals into the OWNING component tree, so without this a press inside
        // the menu reaches a dnd-kit activator row and arms a drag of that row.
        onPointerDown={(e) => e.stopPropagation()}
      >
        {rows.map((row, index) => {
          if (row.pill) {
            // The run's FIRST pill draws the whole line; the rest of the run is already inside it.
            const group = row.pill.group;
            if (index > 0 && rows[index - 1].pill?.group === group) return null;
            let end = index;
            while (end + 1 < rows.length && rows[end + 1].pill?.group === group) end += 1;
            const why = reasonRows.get(end);
            return (
              <Fragment key={`pills-${group}`}>
                <div className="wn-context-menu-pills" role="group" aria-label={row.pill.label}>
                  <span className="wn-context-menu-pills-label">{row.pill.label}</span>
                  <span className="wn-context-menu-pills-options">
                    {rows.slice(index, end + 1).map((pill, offset) => {
                      const at = index + offset;
                      return (
                        // The shared Chip, as the task menu's Pin to row: one look for every pill,
                        // its colour on the icon only (an off pill's icon reads in the off colour).
                        <Chip
                          key={pill.key ?? `pill-${at}`}
                          id={itemId(at)}
                          role="menuitemradio"
                          pressed={!!pill.checked}
                          tabIndex={-1}
                          className={`wn-context-menu-pill${focusIndex === at ? ' focused' : ''}`}
                          disabled={pill.disabled}
                          title={pill.title}
                          data-menu-key={pill.key}
                          onMouseEnter={(e) => pointerOn(e, at)}
                          onMouseMove={(e) => pointerOn(e, at)}
                          onClick={(e) => {
                            e.stopPropagation();
                            pill.onSelect?.();
                            if (!pill.keepOpen) onClose();
                          }}
                          leading={pill.icon && (
                            <span
                              className="wn-context-menu-pill-icon"
                              style={pill.pill?.color && !pill.disabled ? { color: pill.pill.color } : undefined}
                              aria-hidden="true"
                            >
                              {pill.icon}
                            </span>
                          )}
                        >
                          {pill.label}
                        </Chip>
                      );
                    })}
                  </span>
                </div>
                {why && <div className="wn-context-menu-reason" data-testid="wn-context-menu-reason">{why}</div>}
              </Fragment>
            );
          }
          if (row.divider) return <div key={row.key ?? `div-${index}`} className="wn-context-menu-divider" />;
          if (row.section) {
            return (
              <div key={row.key ?? `sec-${index}`} className="wn-context-menu-section wn-menu-heading" role="presentation">{row.label}</div>
            );
          }
          if (row.info) {
            return (
              <div
                key={row.key ?? `info-${index}`}
                id={`${baseId}-info-${index}`}
                className={`wn-context-menu-info${headingEnds.has(index) ? ' heading-end' : ''}`}
                // No role of its own, deliberately: `role="menu"` allows only menuitem-ish children, so
                // a `note` here would be an invalid structure. The menu points `aria-describedby` at
                // this line instead, which is what makes a screen reader say what the menu is about.
                title={row.title}
                data-ai={row.ai ? 'true' : undefined}
              >
                {row.icon && <span className="wn-context-menu-icon">{row.icon}</span>}
                <span className="wn-context-menu-label">{row.ai && aiMark()}{row.label}</span>
              </div>
            );
          }
          const why = reasonRows.get(index);
          return (
            <Fragment key={row.key ?? `item-${index}`}>
              <button
                id={itemId(index)}
                type="button"
                role={row.checked === undefined ? 'menuitem' : row.toggle ? 'menuitemcheckbox' : 'menuitemradio'}
                aria-checked={row.checked}
                // OUT of the tab order: Tab is answered above as a step of the same highlight, and a
                // tabbable item is what let DOM focus and the highlight point at different rows.
                // A tabindex makes the row mouse-focusable in Safari; a press focuses it only without a
                // scroll (utils/menu-press-focus.ts), or WebKit moves a cut row from under the click.
                tabIndex={-1}
                className={`wn-context-menu-item${row.checked !== undefined ? ' wn-pick-row' : ''}${row.value !== undefined ? ' setting' : ''}${row.danger ? ' danger' : ''}${focusIndex === index ? ' focused' : ''}`}
                aria-haspopup={row.value !== undefined ? 'true' : undefined}
                disabled={row.disabled}
                title={row.title}
                data-ai={row.ai ? 'true' : undefined}
                // Lets a panel recognise what an item does from the click alone (useFoldAnchor).
                data-menu-key={row.key}
                onMouseEnter={(e) => pointerOn(e, index)}
                onMouseMove={(e) => pointerOn(e, index)}
                onClick={(e) => {
                  e.stopPropagation();
                  row.onSelect?.();
                  if (!row.keepOpen) onClose();
                }}
              >
                {/* A radio or on/off row shows its state by colour (a Picked row), never a check. */}
                {row.icon && <span className="wn-context-menu-icon">{row.icon}</span>}
                <span className="wn-context-menu-label">{row.ai && aiMark()}{row.label}</span>
                {row.value !== undefined && (
                  <span className="wn-context-menu-value">
                    <span className="wn-context-menu-value-text">{row.value}</span>
                    <MenuCaret size={9} className="wn-context-menu-value-caret" />
                  </span>
                )}
              </button>
              {/* WHY the group above is disabled, for anyone not holding a mouse: the reason used to live
                  in `title` alone, so it was a hover tooltip and nothing else. UNDER the group rather than
                  inside its first row, which made one of three grouped rows 52px tall and indented the
                  sentence for an icon column this menu does not draw. Each row still carries it in
                  `title`, so hovering any of them says it too. */}
              {why && (
                <div className="wn-context-menu-reason" data-testid="wn-context-menu-reason">{why}</div>
              )}
            </Fragment>
          );
        })}
      </div>
    </>,
    document.body,
  );
}

export interface ContextMenuState<T> {
  point: ContextMenuPoint;
  payload: T;
  /**
   * The row the gesture started on (the event's `currentTarget`), for `ContextMenu`'s `returnFocus`.
   *
   * Taken here rather than read from `document.activeElement` at mount: a right-press does not focus
   * the element in every engine (WebKit does not focus on mousedown at all), so the active element at
   * mount is usually `<body>` and restoring it would be the bug this exists to fix.
   */
  origin: HTMLElement | null;
}

/**
 * Call-site half of the pair: holds the open menu's cursor point + payload and
 * enforces the native-menu exemptions. `open` returns false when it deliberately
 * let the browser menu through, so a caller can log/branch on it.
 */
/**
 * The selection as the right-press found it, recorded once for the whole app.
 *
 * ONE capture listener, because the answer is a property of the gesture and not of a row: a listener
 * per menu would record the same thing N times. It runs in the capture phase, so it sees the selection
 * BEFORE the press's default action replaces it, which is the entire point (see `selectionForGesture`).
 */
let pressSelection: PressSelection | null = null;
let pressWatched = false;

function watchPressSelection(): void {
  if (pressWatched || typeof document === 'undefined') return;
  pressWatched = true;
  document.addEventListener('pointerdown', () => {
    const selection = typeof window !== 'undefined' ? window.getSelection() : null;
    const text = selection && !selection.isCollapsed ? selection.toString() : '';
    pressSelection = { text, at: Date.now() };
  }, true);
}

export function useContextMenu<T = undefined>(
  options: { overrideLinks?: boolean; ignorePressSelection?: boolean } = {},
) {
  const { overrideLinks, ignorePressSelection } = options;
  const [state, setState] = useState<ContextMenuState<T> | null>(null);
  // Armed only for surfaces that asked: the listener is harmless, but a surface that never consults
  // the snapshot has no reason to add one.
  useEffect(() => { if (ignorePressSelection) watchPressSelection(); }, [ignorePressSelection]);

  const open = useCallback((event: ReactMouseEvent | MouseEvent, payload: T): boolean => {
    const target = event.target as Element | null;
    const scope = (event.currentTarget as Element | null) ?? null;
    const selection = typeof window !== 'undefined' ? window.getSelection() : null;
    const live = selection && !selection.isCollapsed ? selection.toString() : '';
    if (keepNativeContextMenu(target, {
      selectionText: ignorePressSelection
        ? selectionForGesture(live, pressSelection, Date.now())
        : live,
      selectionAnchor: selection?.anchorNode ?? null,
      scope,
      overrideLinks,
    })) {
      return false;
    }
    // A gesture-created selection is also not something to leave lit up behind the menu.
    if (ignorePressSelection && live && !selectionForGesture(live, pressSelection, Date.now())) {
      releasePageSelection(selection);
    }
    event.preventDefault();
    // Don't let an ancestor row open its own menu for the same click — the
    // innermost surface owns the gesture (nested rows: message inside a column).
    event.stopPropagation();
    setState({
      point: { x: event.clientX, y: event.clientY },
      payload,
      origin: scope instanceof HTMLElement ? scope : null,
    });
    return true;
  }, [overrideLinks]);

  const close = useCallback(() => setState(null), []);

  return { state, open, close, isOpen: state !== null };
}
