/**
 * useMenuPlacement — single source of truth for placing a `position: fixed`
 * dropdown next to its trigger button.
 *
 * Why this exists: a kebab/dropdown here escapes its clipping ancestors by
 * rendering `position: fixed`, which means the component owns the placement
 * math. Several components hand-rolled that math, and two of them GUESSED the
 * menu height with a hardcoded constant (`extraSection ? 560 : 350`). The real
 * two-section menu measures ~770px, so the guess was low: it reported "fits
 * below", opened downward, and the tail hung off the bottom. And since a fixed
 * menu sits in NO scroll container, those overflowing items weren't merely
 * scrolled away — they were unreachable, with no scrollbar and no wheel target.
 *
 * This hook instead MEASURES the menu's natural height after mount and returns
 * a `maxHeight` for the space actually available, so the menu scrolls its own
 * content rather than overflowing the viewport.
 *
 * ⚠️ CONTRACT: `maxHeight` only helps if the menu's CSS also sets
 * `overflow-y: auto`. Without it, a capped menu is clipped-and-unreachable —
 * exactly the original bug. See `.task-kebab-menu` in globals.css.
 *
 * Placement rules:
 *   - Prefer opening downward; flip upward only when the menu doesn't fit below
 *     AND above has more room. The side is decided ONCE and then latched for the
 *     lifetime of that open, so scrolling repositions the menu without ever
 *     flipping it mid-scroll (see PlacementInput.forceSide).
 *   - `maxHeight` = the space available on the chosen side, except when that is
 *     below `minHeight`: a menu squeezed to 40px is useless, so minHeight wins
 *     and the menu is clamped into the viewport and scrolls instead.
 *   - Right-aligned to the trigger, then clamped so the left edge stays on-screen.
 *
 * Adopted by TaskQuickActions, TaskKebabMenu and DatePicker (popover mode). NOT
 * adopted by ViewDropdown / SessionForkButton — those already measure correctly —
 * nor by TaskBatchMenu, which anchors by `bottom` and so needs a different return
 * shape, nor by PriorityPicker, which is short enough to only need the flip.
 *
 * Measurement happens in `useLayoutEffect` (before paint, so no visible jump)
 * and is kept in sync on scroll/resize via a rAF-throttled listener.
 */

import { isPhoneLayout, phoneTopBar } from './usePhoneLayout';
import { besidePlacement, sameArrow, verticalArrow, type PlacementArrow } from './menu-placement-beside';
import { verticalAnchorOf } from './menu-vertical-anchor';
import { useState, useRef, useLayoutEffect, type CSSProperties, type RefObject } from 'react';

export interface MenuPlacement {
  top: number;
  right: number;
  maxHeight: number;
  /** A flyout beside its host (`[data-flyouts-beside]`): the room on its side, so it never covers the host. */
  maxWidth?: number;
  /** Only with `beside`: where the popover's arrow sits, pointing at the anchor. */
  arrow?: PlacementArrow;
  /** The side of its anchor it opened to: it grows from that edge as it opens (motion.css). */
  side?: 'up' | 'down';
}

export interface MenuPlacementOptions {
  /**
   * Called when the anchor stops being placeable — the trigger was unmounted or
   * `display:none`d while the menu was open (the live search filter, a tab
   * switch, a WS-driven re-render). Its rect then reads all zeros, which is NOT
   * a position: without this the menu is placed at the top-left corner detached
   * from everything, and the components' own "did the trigger scroll away?"
   * check can't help because `0 < 0 || 0 > innerHeight` is false. The owner
   * should close the menu.
   */
  onAnchorLost?: () => void;
  /**
   * Re-place when any box that holds the trigger resizes (a picker that follows its button:
   * useCursorFlyout's openFrom). Content growing above the trigger in its card or its list moves
   * it with no scroll and no resize of its own. Off by default: it observes every ancestor.
   */
  followHolders?: boolean;
  /** Gap between the trigger and the menu. */
  gap?: number;
  /** Minimum gutter kept between the menu and the viewport edges. */
  margin?: number;
  /**
   * Never shrink the menu below this — a menu squeezed into a 40px sliver is
   * useless even if technically "on screen". When the chosen side has less room
   * than this, minHeight wins and `top` is clamped so the menu still lands fully
   * on screen and scrolls internally. 180px ≈ 6 rows of .task-kebab-item (28px
   * each) plus padding — enough to be worth opening.
   */
  minHeight?: number;
  /**
   * On a phone a menu stays by its anchor, so `minHeight` counts for 132 px at most there. A picker
   * that is a phone layer of its own (a field over a list) names the least height it needs on a
   * phone instead: with less room by its anchor it lands over it, inside the window.
   */
  phoneMinHeight?: number;
  /**
   * Anchor at a viewport point instead of the trigger element — used by the
   * right-click-a-task-row path, which opens the menu at the cursor. Must be
   * referentially stable (keep it in state), since it is a dependency.
   */
  anchorPoint?: {
    x: number;
    y: number;
    /** The anchor's bottom when it is a line rather than a point (default `y`). */
    bottom?: number;
    /** The anchor's right edge when it is a box (a button) and `x` its left edge:
     *  a 'start' menu that would run off the right then right-aligns to it. */
    right?: number;
  } | null;
  /**
   * Horizontal alignment relative to the anchor. Default 'right' (menu's right
   * edge at the anchor — matches kebab buttons at a row's right edge). 'left'
   * opens rightward from the anchor: used by the calendar's quick-create
   * popover, where opening leftward covered the very slot/day just clicked.
   * 'center' centers the menu on the anchor's midpoint (spreads evenly both
   * ways) and clamps at the viewport edges: used by the draft column's folder
   * picker, which opens from a pill and should grow symmetrically around it.
   * 'start' puts the menu's LEFT edge on the anchor's LEFT edge (a flyout that
   * reads as belonging to a small trigger, like the plugin provenance info
   * button); like 'left' it falls back to right-aligned when the right side of
   * the viewport leaves no room.
   */
  align?: 'right' | 'left' | 'center' | 'start';
  /**
   * What happens when a 'left' or 'start' aligned menu would run off the right
   * edge. Default 'flip': fall back to right-aligned at the anchor (a small
   * flyout stays glued to its trigger). 'clamp': keep the side and slide the
   * menu left only as far as the viewport margin needs, so a wide panel opened
   * from a narrow column's button stays over THAT column instead of jumping
   * across the neighbouring one (measured: a 480px popover from a 298px
   * rightmost session column flipped to x 551..1031 and covered the column to
   * its left, composer and "+" included; clamped it sits at 788..1268).
   */
  edgeOverflow?: 'flip' | 'clamp';
  /**
   * The most the menu is ever tall (px), whatever its content and the room: a long list of choices
   * stops here and scrolls inside itself. The placement reads the capped height too, so a menu opened
   * upward still hangs against its anchor (a cap applied only to the style left it at the window's edge).
   */
  heightCap?: number;
  /**
   * Take the anchor's TOP and BOTTOM from this element instead of the trigger
   * (left/right still come from the trigger). For a menu that belongs to one
   * button of a toolbar but must clear the whole toolbar: the session engine
   * settings popover opens upward from the composer's "+" and, anchored to the
   * button alone, sat on top of the textarea the user would want to click next.
   * Anchored to the composer box it floats above the whole composer. Falls back
   * to the trigger when the element is missing or not connected.
   */
  verticalAnchorRef?: RefObject<HTMLElement | null>;
  /**
   * Which side to PREFER when both fit. Default 'down' (the classic dropdown
   * expectation). 'up' inverts it — open upward unless it doesn't fit above
   * AND below has more room. Used by the draft launch bar, whose triggers sit
   * at the column's bottom: its folder picker opens upward, so its project
   * flyout opening downward read as two different behaviors for two pills in
   * the same row. The flip/clamp/maxHeight rules are unchanged either way.
   */
  preferSide?: 'up' | 'down';
  /**
   * Open to the SIDE of the anchor (right, else left) with an arrow pointing at
   * it, like a calendar's new-event popover next to the block it creates; when
   * neither side has room, below/above as usual (centered, still with an arrow).
   * The result carries `arrow` (menu-placement-beside.ts). `gap` must hold it.
   */
  beside?: boolean;
  /**
   * Re-place when this changes: an anchor that MOVES without resizing or
   * scrolling (a placeholder block following the form's start time) fires
   * nothing the hook listens to.
   */
  anchorKey?: string | number;
  /**
   * The box the menu must fit in. 'visual' (the default in phone layout): the
   * part of the screen the keyboard leaves, under the phone's top bar, so a
   * composer's palette opens upward above the keyboard and never under the bar
   * (spec 4.4, C81). 'layout': the whole window (the desktop default).
   */
  bounds?: 'layout' | 'visual';
  /**
   * Fit inside this element's box instead of the window: a box that belongs to a
   * scrolling timeline stays inside the timeline and never lies on the composer
   * under it. With `bounds: 'visual'` it also stays above a phone keyboard.
   * Sideways it stays over the element's text column (its content box, so a panel
   * in its padding, Tree Mode's Questions list, is not covered), or over its
   * padding box, never its scrollbar, when it is too wide for that, or in the
   * window when it is too wide for both. Falls back to `bounds` when the element
   * is missing.
   */
  boundsRef?: RefObject<HTMLElement | null>;
}

/** The phone top bar's height and the keyboard's inset, from the CSS variables. */
export function visualBounds(): { top: number; height: number } {
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  const px = (v: string) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
  const inset = px(cs.getPropertyValue('--wn-keyboard-inset'));
  const bar = phoneTopBar();
  const top = bar ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
  const vv = window.visualViewport;
  const visible = vv ? vv.height + vv.offsetTop : window.innerHeight;
  return { top, height: Math.max(0, Math.min(visible, window.innerHeight - inset)) };
}

/**
 * How long a trigger that is still in the document may measure 0x0 before the
 * menu treats it as gone. Long enough to survive a re-layout of the surface it
 * belongs to, short enough that a row hidden by a live filter still takes its
 * menu with it while the user is looking at the same screen.
 */
const ANCHOR_LOST_GRACE_MS = 600;

/** Which side the menu opens toward. `null` = decide from the geometry. */
export type OpenSide = 'up' | 'down' | null;

export interface PlacementInput {
  /**
   * Anchor box in viewport coords. Horizontally, `right` drives the default and
   * 'left' alignments; 'center' additionally reads `left` (when present) to
   * find the anchor's midpoint. A cursor anchor is zero-height:
   * `top === bottom === cursor y`.
   */
  anchor: { top: number; bottom: number; right: number; left?: number };
  /** The menu's natural, uncapped height (0 before it has mounted). */
  naturalHeight: number;
  /** The menu's rendered width (0 before it has mounted). */
  menuWidth: number;
  /** The most the menu is ever tall (see MenuPlacementOptions.heightCap). */
  heightCap?: number;
  viewportWidth: number;
  viewportHeight: number;
  gap: number;
  margin: number;
  minHeight: number;
  /**
   * Force a side instead of deriving one. The hook latches the first decision
   * for the lifetime of one open: `place()` re-runs on every scroll frame, and
   * re-deciding there makes a tall menu teleport (measured: a 5px scroll of the
   * trigger past the viewport midpoint flipped the menu 354px). The pre-refactor
   * code decided once at open time; latching preserves that feel while keeping
   * the position glued to the trigger.
   */
  forceSide?: OpenSide;
  /** See MenuPlacementOptions.align. */
  align?: 'right' | 'left' | 'center' | 'start';
  /** See MenuPlacementOptions.edgeOverflow. */
  edgeOverflow?: 'flip' | 'clamp';
  /** See MenuPlacementOptions.preferSide. */
  preferSide?: 'up' | 'down';
  /** Extra room kept free at the top (the phone top bar); default 0. */
  topInset?: number;
  /**
   * Horizontal boxes (viewport coords) to stay inside, tried in order: the first
   * the menu fits in (with `margin` each side) wins; none fitting leaves the
   * viewport. See MenuPlacementOptions.boundsRef.
   */
  boxes?: Array<{ left: number; right: number }>;
}

/**
 * The placement math, extracted as a pure function so the invariants that
 * actually broke ("never taller than the viewport", "never clipped off the
 * bottom", "cap equals the space available") are unit-testable without a DOM.
 */
export function computePlacement(input: PlacementInput): MenuPlacement & { side: 'up' | 'down' } {
  const { anchor, menuWidth, viewportWidth, viewportHeight, gap, margin, minHeight, forceSide } = input;
  const heightCap = input.heightCap ?? Infinity;
  const naturalHeight = Math.min(input.naturalHeight, heightCap);

  const topInset = input.topInset ?? 0;
  const spaceBelow = viewportHeight - anchor.bottom - gap - margin;
  const spaceAbove = anchor.top - gap - margin - topInset;

  // Open toward the preferred side (default: down) unless it doesn't fit AND
  // the other side has more room. A caller that already opened (forceSide)
  // keeps its side — see PlacementInput.forceSide.
  const openUp = forceSide
    ? forceSide === 'up'
    : input.preferSide === 'up'
      ? !(naturalHeight > spaceAbove && spaceBelow > spaceAbove)
      : naturalHeight > spaceBelow && spaceAbove > spaceBelow;
  const available = Math.max(openUp ? spaceAbove : spaceBelow, 0);

  // Cap to the space available, but never below minHeight and never above the
  // viewport itself (a minHeight bigger than the window would re-introduce the
  // very clipping this fixes).
  //
  // The viewport cap is the LAST clamp, so it must never reach 0: a zero-height
  // menu shows nothing at all, which is strictly worse than the clipping this
  // fixes. `viewportHeight <= margin * 2` (a very short window, or a caller
  // passing a large margin) would otherwise produce exactly that — so give up
  // the margins before giving up the menu.
  const ABSOLUTE_MIN = 48;   // ~1 row + padding: still usable, still scrollable
  const viewportCap = Math.max(viewportHeight - topInset - margin * 2, Math.min(viewportHeight, ABSOLUTE_MIN));
  const sideCap = Math.min(Math.max(available, minHeight), viewportCap, heightCap);
  // The height the menu renders at, for the clamp and an upward menu's top.
  const height = Math.min(naturalHeight || sideCap, sideCap);

  // Clamp into the viewport so a menu taller than the chosen side (i.e. one that
  // bottomed out at minHeight) still lands fully on screen and scrolls inside.
  let top = openUp ? anchor.top - gap - height : anchor.bottom + gap;
  top = Math.min(top, viewportHeight - height - margin);
  top = Math.max(top, margin + topInset);

  // The cap is the ROOM, never the height measured a moment ago: a menu that fits needs no cap of
  // its own, and a cap at its measured height clips every row that arrives after the measure until
  // the next re-measure. Measured 2026-11-23: a task row's menu mounted at 421px, its "More fields"
  // group arrived 20 ms later (451px), and the 423px cap hid "Delete" behind a scrollbar while 585px
  // were free below, for 300 to 500 ms in WebKit, whose second animation frame came that late (and
  // for good on one load). The room is the chosen side's and what lies under `top`, so an upward
  // menu that grows never runs off the bottom; never below the height it renders at.
  const maxHeight = Math.min(sideCap, Math.max(height, viewportHeight - top - margin));

  // Horizontal: right edge at the anchor (default), left edge for align:'left'
  // (menu opens rightward, keeping the anchor visible — flips back leftward
  // when the last columns leave no room, else the viewport clamp slides the
  // menu OVER the very day column being clicked), or align:'center' (menu's
  // midpoint at the anchor's midpoint — spreads evenly both ways; the shared
  // clamps below keep it on screen near the edges).
  const anchorLeft = anchor.left ?? anchor.right;
  const anchorMid = (anchorLeft + anchor.right) / 2;
  let right =
    input.align === 'center' && menuWidth > 0
      ? viewportWidth - anchorMid - menuWidth / 2
      : input.align === 'left' && menuWidth > 0
        ? viewportWidth - anchor.right - menuWidth
        : input.align === 'start' && menuWidth > 0
          ? viewportWidth - anchorLeft - menuWidth
          : viewportWidth - anchor.right;
  // The horizontal box: the first of `boxes` the menu fits in, else the viewport.
  const box = (menuWidth > 0 && input.boxes?.find((b) => b.right - b.left >= menuWidth + margin * 2))
    || { left: 0, right: viewportWidth };
  const minRight = viewportWidth - box.right + margin;
  if ((input.align === 'left' || input.align === 'start') && menuWidth > 0 && right < minRight
      && input.edgeOverflow !== 'clamp') {
    right = viewportWidth - anchor.right;
  }
  if (menuWidth > 0) {
    right = Math.min(right, Math.max(minRight, viewportWidth - box.left - menuWidth - margin));
  }
  right = Math.max(right, minRight);

  return { top, right, maxHeight, side: openUp ? 'up' : 'down' };
}

/** The space between a host and the flyout beside it, so the two read as two layers. */
const FLYOUT_BESIDE_GAP = 6;
/** The narrowest a flyout beside its host is made to read in (a list of names still fits). */
const FLYOUT_BESIDE_MIN = 260;

/**
 * Where a flyout goes beside its host (`[data-flyouts-beside]`): its right edge at the host's left,
 * else its left edge at the host's right, its top at the trigger's top; neither with the room, the
 * roomier side with its width capped to it. Null before the flyout is measured.
 */
export function flyoutBesideHost(
  host: { left: number; right: number },
  trigger: { top: number },
  menuWidth: number,
  viewportWidth: number,
  gap: number,
  margin: number,
): { anchor: { top: number; bottom: number; right: number; left: number }; align: 'right' | 'left'; maxWidth?: number } | null {
  if (menuWidth <= 0) return null;
  const at = { top: trigger.top - gap, bottom: trigger.top - gap };
  const leftRoom = host.left - gap - margin;
  const rightRoom = viewportWidth - margin - host.right - gap;
  // Its side: the left when it fits there, else the right, else the roomier one. Its width is capped
  // to that side's room, so a wide list wraps beside the host instead of covering it; the side picked
  // with the capped width is the same one, so the two passes agree. Too little room (under
  // FLYOUT_BESIDE_MIN) keeps its width and slides into the window, over the host as little as it can.
  const left = leftRoom >= menuWidth || (rightRoom < menuWidth && leftRoom >= rightRoom);
  const room = left ? leftRoom : rightRoom;
  const cap = room >= FLYOUT_BESIDE_MIN ? { maxWidth: room } : {};
  return left
    ? { anchor: { ...at, left: host.left - gap, right: host.left - gap }, align: 'right', ...cap }
    : { anchor: { ...at, left: host.right + gap, right: host.right + gap }, align: 'left', ...cap };
}

/**
 * @param open      Whether the menu is rendered.
 * @param triggerRef The button the menu is anchored to.
 * @param menuRef   The menu element (measured for its natural height/width).
 * @returns `null` until measured, then fixed-position coords + a height cap.
 */
export function useMenuPlacement(
  open: boolean,
  triggerRef: RefObject<HTMLElement | null>,
  menuRef: RefObject<HTMLElement | null>,
  options: MenuPlacementOptions = {},
): MenuPlacement | null {
  const {
    gap = 2, margin = 8, minHeight = 180, phoneMinHeight, anchorPoint = null, align = 'right', preferSide = 'down',
    edgeOverflow = 'flip', verticalAnchorRef, onAnchorLost, boundsRef, beside = false, anchorKey, heightCap, followHolders = false,
  } = options;
  const bounds = options.bounds ?? (isPhoneLayout() ? 'visual' : 'layout');
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  // The side is decided ONCE per open and then latched — see PlacementInput.forceSide.
  const sideRef = useRef<OpenSide>(null);
  // Latest callback without making it a dependency (a fresh arrow per render
  // would otherwise tear down and re-run the whole effect every render).
  const onAnchorLostRef = useRef(onAnchorLost);
  onAnchorLostRef.current = onAnchorLost;
  /** When the trigger first measured 0x0 while still in the document; null while it has a box. */
  const lostSinceRef = useRef<number | null>(null);
  /**
   * Whether a placement was set since the menu last closed. A closed menu that holds none is not
   * set to none again: this effect also runs for a menu that never opened (as it mounts, and when
   * the window turns as narrow as a phone or wide again), and a set to the value already held is
   * not dropped by React, it waits in the queue with its lane. The owner's next draw in another
   * lane (a task update) passed over it and then ran the owner's body a second time for it.
   */
  const placedRef = useRef(false);

  useLayoutEffect(() => {
    // Reset the latch on close AND on a new anchor: a second right-click at a
    // different point (or right-click → kebab-button) changes the anchor without
    // `open` ever going false, and a side latched for the old anchor can then be
    // badly wrong (measured: 'down' latched for a cursor at y=660 in a 700px
    // window placed the menu 148px ABOVE the cursor, squeezed to minHeight).
    sideRef.current = null;
    if (!open) {
      if (placedRef.current) { placedRef.current = false; setPlacement(null); }
      return;
    }

    let lostTimer: ReturnType<typeof setTimeout> | undefined;
    const place = () => {
      const menu = menuRef.current;
      // A cursor anchor is a zero-size rect at the click point; otherwise use
      // the trigger button's box.
      const trigger = triggerRef.current;
      const triggerRect = trigger?.getBoundingClientRect();
      // The caller's own vertical anchor, else the whole composer a menu opens from (menu-vertical-anchor.ts).
      const vertical = verticalAnchorOf<HTMLElement>({ given: verticalAnchorRef, trigger, bounds, preferSide, beside })
      // Vertical anchor: the element's own top/bottom, the trigger's left/right.
      const r = anchorPoint
        ? (anchorPoint.right !== undefined
          ? { top: anchorPoint.y, bottom: anchorPoint.bottom ?? anchorPoint.y, left: anchorPoint.x, right: anchorPoint.right }
          : { top: anchorPoint.y, bottom: anchorPoint.bottom ?? anchorPoint.y, right: anchorPoint.x })
        : triggerRect && vertical && vertical.isConnected && vertical.offsetHeight > 0
          ? (() => { const v = vertical.getBoundingClientRect(); return { top: v.top, bottom: v.bottom, left: triggerRect.left, right: triggerRect.right }; })()
          : triggerRect;
      if (!r) return;

      // A trigger that was unmounted or display:none'd while the menu is open
      // reports an all-zero rect. That is "no anchor", not "anchor at 0,0":
      // placing against it parks the menu in the top-left corner (measured:
      // right: 1280px on a 1280px viewport, i.e. fully off-screen left) and no
      // scroll can recover it. Cursor anchors are exempt — they're legitimately
      // zero-HEIGHT, and they don't depend on the trigger still existing.
      //
      // A trigger that is still IN the document but momentarily 0x0 is a
      // different story, and telling the two apart matters: a panel that
      // re-lays-out under load (a session column resizing, a collapsed column
      // painting) can measure 0x0 for a frame or two, and closing a dialog the
      // user opened because of that loses whatever they were doing in it. So a
      // connected-but-empty trigger is given ANCHOR_LOST_GRACE_MS to come back,
      // re-checked by a timer (a hidden trigger fires no scroll, resize or
      // mutation of its own), while a disconnected one is lost immediately.
      const empty = trigger && (trigger.offsetWidth === 0 || trigger.offsetHeight === 0);
      if (!anchorPoint && trigger && (empty || !trigger.isConnected)) {
        if (!trigger.isConnected) { onAnchorLostRef.current?.(); return; }
        if (lostSinceRef.current === null) lostSinceRef.current = Date.now();
        if (Date.now() - lostSinceRef.current >= ANCHOR_LOST_GRACE_MS) { onAnchorLostRef.current?.(); return; }
        clearTimeout(lostTimer);
        lostTimer = setTimeout(place, ANCHOR_LOST_GRACE_MS);
        // Keep the last placement: the menu stays where it was rather than
        // jumping to the corner while the trigger is measuring 0x0.
        return;
      }
      lostSinceRef.current = null;

      // Natural (unconstrained) height. Two subtleties, both load-bearing:
      //  · scrollHeight ignores our own max-height cap, so re-measuring on every
      //    reposition stays stable instead of ratcheting down to whatever we
      //    capped it at last time.
      //  · scrollHeight is a PADDING-box measure, but these menus are
      //    box-sizing: border-box with a 1px border, and max-height applies to
      //    the border box. Feeding the raw scrollHeight back as max-height
      //    therefore leaves exactly (border-top + border-bottom) px permanently
      //    unreachable — a menu that fits perfectly still shows a scrollbar and
      //    swallows wheel events via overscroll-behavior. Add the border back.
      //
      // Read the border from computed style, NOT from `offsetHeight -
      // clientHeight`: that difference is border PLUS any horizontal scrollbar,
      // so the moment a cap makes one appear it inflates by ~16px, and the next
      // pass adds that on top again — the cap then ratchets DOWN instead of
      // tracking the content (measured: a menu with 628px of content in 764px of
      // space stuck at 472px). Computed border widths depend on nothing we set.
      //  · scrollHeight counts only what overflows BELOW the padding box. A child
      //    centred (or end-aligned) in a flex menu that is taller than the cap
      //    overflows above it too, and that part is neither counted nor reachable:
      //    the measure came out about half the overflow short, so the menu stayed
      //    squeezed into a scrolling strip with its first row cut off (2026-11-04,
      //    the selection pill's Ask choice). Add only that unreachable part above:
      //    a child's own box is no measure of content, a flex-grown body keeps the
      //    height of the last cap and would never let the menu shrink again.
      const [borderY, aboveY] = menu
        ? (() => {
            const cs = getComputedStyle(menu);
            const border = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
            const contentTop = menu.getBoundingClientRect().top + (parseFloat(cs.borderTopWidth) || 0)
              + (parseFloat(cs.paddingTop) || 0) - (menu.scrollTop || 0);
            let above = 0;
            for (const child of Array.from(menu.children)) {
              const c = child.getBoundingClientRect();
              // A box with no layout to read (a stubbed or detached one) adds nothing.
              if (c.height > 0 && Number.isFinite(contentTop - c.top)) above = Math.max(above, contentTop - c.top);
            }
            return [border, above];
          })()
        : [0, 0];

      const vp = bounds === 'visual' ? visualBounds() : { height: window.innerHeight, top: 0 };
      const naturalHeight = menu ? menu.scrollHeight + aboveY + borderY : 0;
      const menuWidth = menu ? menu.offsetWidth : 0;
      const besideAt = beside && 'left' in r && r.left !== undefined
        ? besidePlacement({
            anchor: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
            naturalHeight, menuWidth, viewportWidth: window.innerWidth,
            viewportHeight: vp.height, topInset: vp.top, gap, margin,
          })
        : null;
      // A trigger inside a host that lays its flyouts beside it (a pill in the session menu's first
      // row, SessionMenuOpen headerPills) opens next to that host, never over the rows under it.
      const besideRow = !anchorPoint && !beside ? trigger?.closest<HTMLElement>('[data-flyouts-beside]') : null;
      const hostEl = besideRow ? besideRow.closest<HTMLElement>('.wn-menu, [role="menu"], .task-kebab-menu') ?? besideRow : null;
      const sideOfHost = hostEl && triggerRect
        ? flyoutBesideHost(hostEl.getBoundingClientRect(), triggerRect, menuWidth, window.innerWidth, Math.max(gap, FLYOUT_BESIDE_GAP), margin)
        : null;
      const stacked = besideAt ? null : computePlacement({
        anchor: sideOfHost?.anchor ?? { top: r.top, bottom: r.bottom, right: r.right, ...('left' in r ? { left: r.left } : {}) },
        naturalHeight,
        menuWidth,
        viewportWidth: window.innerWidth,
        ...(boundsRef?.current?.isConnected
          ? (() => {
              // The element's box, and on a phone also what the keyboard leaves.
              const el = boundsRef.current!;
              const b = el.getBoundingClientRect();
              const v = bounds === 'visual' ? visualBounds() : { top: 0, height: window.innerHeight };
              // The padding box without the scrollbar, and inside it the text column.
              const cs = getComputedStyle(el);
              const padLeft = b.left + el.clientLeft;
              const padRight = padLeft + el.clientWidth;
              const boxes = [
                { left: padLeft + (parseFloat(cs.paddingLeft) || 0), right: padRight - (parseFloat(cs.paddingRight) || 0) },
                { left: padLeft, right: padRight },
              ];
              return { viewportHeight: Math.min(b.bottom, v.height), topInset: Math.max(0, b.top, v.top), boxes };
            })()
          : bounds === 'visual'
            ? (() => { const b = visualBounds(); return { viewportHeight: b.height, topInset: b.top }; })()
            : { viewportHeight: window.innerHeight }),
        gap, margin, minHeight: bounds === 'visual' ? phoneMinHeight ?? Math.min(minHeight, 132) : minHeight,
        align: beside ? 'center' : sideOfHost?.align ?? align, preferSide, edgeOverflow: sideOfHost ? 'clamp' : edgeOverflow,
        forceSide: sideRef.current,
        ...(heightCap ? { heightCap } : {}),
      });
      const next: MenuPlacement = besideAt
        ?? (beside
          ? { ...stacked!, arrow: verticalArrow(stacked!, r, menuWidth, naturalHeight, window.innerWidth) }
          : sideOfHost?.maxWidth !== undefined ? { ...stacked!, maxWidth: sideOfHost.maxWidth } : stacked!);
      // Latch on the first pass only — but not before the menu has been measured,
      // or we'd freeze a side chosen from naturalHeight 0 (which always "fits
      // below") and never reconsider once the real height is known.
      if (menu && sideRef.current === null && stacked) sideRef.current = stacked.side;

      // ⚠️ LOAD-BEARING, not a micro-optimisation: the ResizeObserver below
      // watches the very element whose size we set (we apply maxHeight → its box
      // changes → RO fires → place() runs again). Two things break that cycle:
      // reading `scrollHeight` (independent of our cap, see above) makes the
      // computed result identical, and this identity bail-out then stops the
      // state update. Remove it and you get an infinite render loop.
      placedRef.current = true;
      setPlacement((prev) =>
        prev && prev.top === next.top && prev.right === next.right && prev.maxHeight === next.maxHeight
          && prev.maxWidth === next.maxWidth && sameArrow(prev.arrow, next.arrow)
          ? prev
          : { top: next.top, right: next.right, maxHeight: next.maxHeight, ...(next.maxWidth !== undefined ? { maxWidth: next.maxWidth } : {}), ...(next.arrow ? { arrow: next.arrow } : {}), ...(stacked && !besideAt ? { side: stacked.side } : {}) });
    };

    place();

    let raf = 0;
    const onScrollOrResize = (e?: Event) => {
      // A scroll INSIDE the menu is the user reading a capped menu — don't
      // reposition (and re-measuring mid-scroll would fight the scrollbar).
      // A window `resize` targets the Window, which is not a Node: `contains`
      // throws on it, and that exception used to abort every re-placement on
      // resize (an open menu stayed where the old viewport put it).
      if (e && e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(place);
    };
    // capture:true — any nested scroller moving the trigger must reposition us.
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    // A trigger can also move with no scroll and no resize: its panel slides open
    // (the task panel's 250ms width transition when a hint brings it back), and a
    // menu opened mid-slide would stay where the moving trigger was. Follow the
    // end of any transition; the menu's own transitions are filtered above.
    document.addEventListener('transitionend', onScrollOrResize, true);

    // The menu's own content can grow AFTER mount — an async task fetch filling
    // in rows, a date picker switching months, an "investigate" result line — and
    // a one-shot measurement would leave the cap and the flip decision stale.
    //
    // ⚠️ Observe the CHILDREN, not the menu. ResizeObserver watches the border
    // box, and once we apply maxHeight that box is pinned: content growth then
    // changes only scrollHeight, so observing the menu itself fires ZERO times
    // (measured: 400px of content added under a cap → 0 callbacks, vs 1 when
    // uncapped). That is exactly backwards — it would work only for menus that
    // already fit. The children are unclamped, so their resize is observable.
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined' && menuRef.current) {
      ro = new ResizeObserver(() => onScrollOrResize());
      for (const child of Array.from(menuRef.current.children)) ro.observe(child);
      // Also watch the TRIGGER. A row hidden with display:none (the live search
      // filter) collapses it to 0x0 without firing scroll, resize or any mutation
      // the menu can see — so nothing would re-run place(), and the anchor-lost
      // check inside it would never get a chance to close the menu.
      if (triggerRef.current) ro.observe(triggerRef.current);
      if (verticalAnchorRef?.current) ro.observe(verticalAnchorRef.current);
      // And every box that holds the trigger: content growing above it in its card or its list
      // moves it with no scroll and no resize of its own, and a menu hung from it stayed where it
      // had been (2026-12-15: a node's chat arrived after its Threads drew, every card took its
      // Follow up box, and the Move under list hung 83 px off its button). A point is not a trigger.
      if (followHolders && !anchorPoint) {
        for (let up = triggerRef.current?.parentElement; up && up !== document.body; up = up.parentElement) ro.observe(up);
      }
    }
    // Rows appearing/disappearing changes the child LIST, which no
    // ResizeObserver reports — re-observe the new children and re-place.
    //
    // Two rAFs, not one: a MutationObserver callback runs as a microtask right
    // after the mutation, BEFORE the frame's layout, so scrollHeight there still
    // reports the old content (measured: a +160px insertion moved the cap by only
    // the 2.5px border correction). Waiting one extra frame lets layout settle so
    // the re-measure sees the real height.
    // The keyboard opening or closing moves the visual bounds.
    if (bounds === 'visual') window.visualViewport?.addEventListener('resize', onScrollOrResize);
    let mo: MutationObserver | undefined;
    let moRaf = 0;
    if (typeof MutationObserver !== 'undefined' && menuRef.current) {
      const menuEl = menuRef.current;
      mo = new MutationObserver(() => {
        if (ro) for (const child of Array.from(menuEl.children)) ro.observe(child);
        cancelAnimationFrame(moRaf);
        moRaf = requestAnimationFrame(() => { moRaf = requestAnimationFrame(place); });
      });
      mo.observe(menuEl, { childList: true, subtree: true });
    }

    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(moRaf);
      clearTimeout(lostTimer);
      lostSinceRef.current = null;
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      document.removeEventListener('transitionend', onScrollOrResize, true);
      if (bounds === 'visual') window.visualViewport?.removeEventListener('resize', onScrollOrResize);
    };
  }, [open, triggerRef, menuRef, gap, margin, minHeight, phoneMinHeight, anchorPoint, align, preferSide, edgeOverflow, verticalAnchorRef, bounds, boundsRef, beside, anchorKey, followHolders]);

  return placement;
}

/** Inline style for a menu placed by {@link useMenuPlacement}. */
export function menuPlacementStyle(p: MenuPlacement | null): CSSProperties {
  if (!p) {
    // Pre-measurement pass: park the menu off-screen so the frame before
    // placement is known never flashes at 0,0. It must stay LAID OUT (hence a
    // position offset rather than display:none) for scrollHeight/offsetWidth to
    // be measurable. pointerEvents:none because an element at left:-9999 is
    // still hit-testable and still matches Playwright's `:visible`, so without
    // it a click could land on the unplaced frame.
    // Transparent too, so its opening fade (overlay-family.css) starts the frame it is placed,
    // never spent off screen while a slow frame measures it.
    return { position: 'fixed', top: 0, left: -9999, zIndex: 'var(--z-menu)', pointerEvents: 'none', opacity: 0 };
  }
  return {
    position: 'fixed', top: p.top, right: p.right, maxHeight: p.maxHeight, ...(p.maxWidth !== undefined ? { maxWidth: p.maxWidth } : {}), zIndex: 'var(--z-menu)',
    // It grows out of the edge that touches its key.
    ...(p.side ? { transformOrigin: p.side === 'up' ? 'bottom center' : 'top center' } : {}),
  };
}
