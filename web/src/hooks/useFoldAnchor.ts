import { useEffect, type RefObject } from 'react';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { insideAwayHome } from '@/utils/home-away';
import { SCROLL_HELD_ATTR, SCROLL_RELEASED_EVENT } from './scroll-anchor';

/**
 * A fold toggle keeps the row that was clicked where it was on screen: only what is
 * below it moves (2026-09-23: "it should stay where it was clicked, the below
 * collapses", then "all thing should be like this").
 *
 * One listener instead of a scroll fix in every handler: the task panel's fold rows
 * belong to half a dozen components, and some folds reach rows other than the one
 * clicked ("Collapse all tiers", an older every-tier project fold). Chromium's
 * native scroll anchoring covers part of this and WebKit, which the Mac app runs,
 * has none. So the clicked row's top is read in the capture phase, before any
 * handler runs, and the nearest scroller is moved by the row's drift in the frames
 * after the fold commits, before they paint.
 *
 * A heading stuck to the top (the panel's headings are sticky) shows where it is stuck,
 * not where it sits in the list. Folding it would leave it stuck there with the rows
 * below sliding up under it, so once the fold has changed the list, what is held is
 * its place in the list: scrolled until that place is where the heading was showing.
 * A click that changes nothing (its ··· menu) moves nothing.
 *
 * A fold the clock makes (a status fold folding 60 s after the last action in its panel) is held the
 * same way: its toggle dispatches FOLD_PIN_EVENT right before it folds.
 *
 * A fold near the end of the list is the case scrolling alone cannot answer: the
 * content gets shorter than the scroll position, the browser clamps it, and every
 * row moves down. The scroller then gets that much room past its end, which drains
 * as the user scrolls back up (only the part still on screen is kept).
 */

/** A fold that folds by itself (a status fold's 60-second clock, useFoldStore) asks for the
 *  same hold as a click: it dispatches this event from its toggle just before it folds. */
export const FOLD_PIN_EVENT = 'walnut-fold-pin';
/** Its `detail`: `inView` lands a heading scrolled above the scroller on its top edge, since
 *  nobody clicked it and the user would not see what folded, and adds no room past the end for
 *  it: a list the fold made too short just ends. A heading on screen keeps its place, as a
 *  clicked one does. */
export type FoldPinDetail = { inView?: boolean };
/** …and this one once its fold has committed, so the hold corrects before the frame paints. */
export const FOLD_SETTLE_EVENT = 'walnut-fold-settle';

const FOLD_ROWS = [
  '.navigation-heading', // Pinned, Projects and every tier heading
  '.tier-project-label', // a project's run inside a tier
  '.task-group-chip', // a folder
  '.todo-group-project-header', // a project in the Projects list
  '.todo-search-fold-toggle', // a fold in the search results
].join(', ');
/** Menu items that fold: ContextMenu renders each item's key as `data-menu-key`. */
const FOLD_MENU_ITEMS = '.wn-context-menu-item[data-menu-key^="collapse"]';
/** Frames the row is held for. A fold commits inside its click, so the first frame
 *  already carries it; the rest catch a follow-up render. */
const HOLD_FRAMES = 3;

/** The nearest ancestor that scrolls. One that only COULD (overflow auto, content fits)
 *  is a fallback: the stacked view nests scroll boxes that are switched off that way. */
function scrollParent(el: Element, root: Element): HTMLElement | null {
  let fallback: HTMLElement | null = null;
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') {
      if (node.scrollHeight > node.clientHeight) return node;
      fallback ??= node;
    }
    if (node === root) break;
  }
  return fallback;
}

/** The sticky heading a row is (or sits in), if any. */
function stickyOf(row: Element, scroller: HTMLElement): HTMLElement | null {
  for (let node: Element | null = row; node && node !== scroller; node = node.parentElement) {
    if (node instanceof HTMLElement && getComputedStyle(node).position === 'sticky') return node;
  }
  return null;
}

/** Where a row sits in the list, which for a stuck heading is not where it shows. */
function listTop(row: Element, stuck: HTMLElement | null): number {
  if (!stuck) return row.getBoundingClientRect().top;
  const inline = stuck.style.position;
  stuck.style.position = 'static';
  const top = row.getBoundingClientRect().top;
  stuck.style.position = inline;
  return top;
}

export function useFoldAnchor(rootRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // `expected` = where the scroller should be; anything else means something else
    // scrolled it, and the hold lets go rather than pull it back.
    // `list` = the row's place in the list at the click, `top` = where it showed; the
    // two differ only for a stuck heading. The box it sticks inside is what its fold
    // resizes, so a change in `box`'s height says the fold has landed.
    let hold: {
      row: Element; stuck: HTMLElement | null; box: Element | null; boxHeight: number; top: number; list: number;
      scroller: HTMLElement; frames: number; expected: number; anchor: string; settled: boolean; noRoom: boolean;
    } | null = null;
    let raf = 0;
    // The row a menu was opened from. Its fold items render in a portal outside the
    // panel, so the click that folds carries no trace of the row.
    let menuOrigin: Element | null = null;

    // Room added past the scroller's end, as extra bottom padding.
    let endRoom: { scroller: HTMLElement; px: number; base: number; inline: string } | null = null;
    const setEndRoom = (px: number) => {
      if (!endRoom) return;
      const { scroller } = endRoom;
      if (px > 0) {
        endRoom.px = px;
        scroller.style.paddingBottom = `${endRoom.base + px}px`;
        return;
      }
      scroller.style.paddingBottom = endRoom.inline;
      scroller.removeEventListener('scroll', drainEndRoom);
      endRoom = null;
    };
    const addEndRoom = (scroller: HTMLElement, px: number) => {
      if (endRoom && endRoom.scroller !== scroller) setEndRoom(0);
      if (!endRoom) {
        endRoom = { scroller, px: 0, base: parseFloat(getComputedStyle(scroller).paddingBottom) || 0, inline: scroller.style.paddingBottom };
        scroller.addEventListener('scroll', drainEndRoom, { passive: true });
      }
      setEndRoom(endRoom.px + px);
    };
    /** Keeps only the part of the added room that is on screen; the rest was never seen. */
    function drainEndRoom() {
      if (!endRoom) return;
      const { scroller, px } = endRoom;
      const onScreen = Math.ceil(scroller.scrollTop + scroller.clientHeight - (scroller.scrollHeight - px));
      if (onScreen < px) setEndRoom(Math.max(0, onScreen));
    }

    const release = () => {
      cancelAnimationFrame(raf);
      if (hold) {
        hold.scroller.style.overflowAnchor = hold.anchor;
        // The live-update keeper (useScrollAnchor) takes the box back.
        hold.scroller.removeAttribute(SCROLL_HELD_ATTR);
        hold.scroller.dispatchEvent(new Event(SCROLL_RELEASED_EVENT));
      }
      hold = null;
    };
    const step = () => {
      if (!hold) return;
      const { row, scroller } = hold;
      // Home left while the row was held: moved far off the window (utils/home-away.ts), the row's
      // place on screen says nothing, and its drift would be the whole distance Home moved.
      if (insideAwayHome(scroller)) { release(); return; }
      const now = scroller.scrollTop;
      // A fold that shortens the content at the very bottom clamps the scroller; that
      // is the fold's doing, not another scroll.
      const clamped = now < hold.expected && now >= scroller.scrollHeight - scroller.clientHeight - 1;
      if (!row.isConnected || (Math.abs(now - hold.expected) > 1 && !clamped)) { release(); return; }
      const folded = hold.settled || (!!hold.box && Math.abs(hold.box.getBoundingClientRect().height - hold.boxHeight) >= 0.5);
      const drift = listTop(row, hold.stuck) - (folded ? hold.top : hold.list);
      if (Math.abs(drift) >= 0.5) {
        const want = now + drift;
        const short = want - (scroller.scrollHeight - scroller.clientHeight);
        if (short > 0 && !hold.noRoom) addEndRoom(scroller, short);
        markProgrammaticScroll(scroller);
        scroller.scrollTop = want;
      }
      // A fold that grew the content may have pushed earlier room off screen.
      drainEndRoom();
      hold.expected = scroller.scrollTop;
      if (--hold.frames > 0) raf = requestAnimationFrame(step);
      else release();
    };
    const pin = (row: Element, inView = false) => {
      const scroller = scrollParent(row, root);
      // A fold while Home is away (a status fold's clock) is seen by nobody: nothing to hold, and a
      // place read off the window would be wrong once Home shows.
      if (!scroller || insideAwayHome(scroller)) return;
      release();
      const stuck = stickyOf(row, scroller);
      const box = stuck?.parentElement ?? null;
      const shown = row.getBoundingClientRect().top;
      const edge = scroller.getBoundingClientRect().top;
      // A heading scrolled above lands on the top edge, and a list that got too short just ends;
      // one on screen keeps its place like a clicked one, with room past the end if it needs it.
      const above = inView && shown < edge - 0.5;
      hold = {
        row, stuck, box, boxHeight: box?.getBoundingClientRect().height ?? 0,
        top: above ? edge : shown, list: listTop(row, stuck),
        scroller, frames: HOLD_FRAMES, expected: scroller.scrollTop, anchor: scroller.style.overflowAnchor, settled: false, noRoom: above,
      };
      // Chromium's own anchoring would move the scroller by a rule of its own; off
      // for the hold, so both engines end up exactly here.
      scroller.style.overflowAnchor = 'none';
      // …and so is the live-update keeper (useScrollAnchor): it would move the scroller by its own
      // row in the fold's commit, which this hold reads as another scroll and lets go.
      scroller.setAttribute(SCROLL_HELD_ATTR, '');
      raf = requestAnimationFrame(step);
    };

    const onClick = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      if (root.contains(target)) {
        const row = target.closest(FOLD_ROWS);
        if (row && root.contains(row)) pin(row);
      } else if (target.closest(FOLD_MENU_ITEMS) && menuOrigin?.isConnected && root.contains(menuOrigin)) {
        pin(menuOrigin.closest(FOLD_ROWS) ?? menuOrigin);
      }
    };
    // Any new press or scroll gesture ends a hold, so it never fights the user.
    const onPress = (e: Event) => {
      release();
      if (e.target instanceof Element && root.contains(e.target)) menuOrigin = e.target;
    };
    const onContextMenu = (e: Event) => { if (e.target instanceof Element) menuOrigin = e.target; };
    const onPin = (e: Event) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target && root.contains(target)) pin(target.closest(FOLD_ROWS) ?? target, !!(e as CustomEvent<FoldPinDetail>).detail?.inView);
    };
    const onSettle = () => {
      if (!hold) return;
      // The fold has committed: from here the row keeps `top`, not its old place in the list.
      hold.settled = true;
      cancelAnimationFrame(raf);
      step();
    };

    const passive = { capture: true, passive: true } as const;
    document.addEventListener('click', onClick, true);
    root.addEventListener('pointerdown', onPress, true);
    root.addEventListener('contextmenu', onContextMenu, true);
    root.addEventListener(FOLD_PIN_EVENT, onPin);
    root.addEventListener(FOLD_SETTLE_EVENT, onSettle);
    root.addEventListener('wheel', release, passive);
    root.addEventListener('touchmove', release, passive);
    root.addEventListener('keydown', release, true);
    return () => {
      release();
      setEndRoom(0);
      document.removeEventListener('click', onClick, true);
      root.removeEventListener('pointerdown', onPress, true);
      root.removeEventListener('contextmenu', onContextMenu, true);
      root.removeEventListener(FOLD_PIN_EVENT, onPin);
      root.removeEventListener(FOLD_SETTLE_EVENT, onSettle);
      root.removeEventListener('wheel', release, passive);
      root.removeEventListener('touchmove', release, passive);
      root.removeEventListener('keydown', release, true);
    };
  }, [rootRef]);
}
