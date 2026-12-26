/**
 * What hidden Home needs beside its CSS (utils/home-away.ts): it is hidden without visibility,
 * which took the focus away by itself, and without losing its size, which the page area beside
 * another page does not give it.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { HOME_AWAY_CLASS, stopPast, tabStopsOutside } from '@/utils/home-away';
import { focusStopFrom } from '@/utils/focus-walk';
import { hidePeek } from '@/utils/truncation-peek';
import { dropFocus } from '@/utils/composer-caret-keep';

/** The inline properties that hold hidden Home at its size. */
const HELD = ['width', 'height', 'margin-bottom', 'margin-right'] as const;

/**
 * Hidden Home keeps the size it had on show, and takes no focus.
 *
 * Size: hidden at height 0, every box in Home was laid out again at no height, and again at its own
 * on the way back, where each chat's size keepers (useHeightVar, useLineAnchor, the composer's row
 * fit) read and wrote for frames. A page with its own padding (Calendar, Tasks, Routines) or the
 * side bar beside it also made the page area narrower, so every chat rewrapped as well (2026-12-10:
 * 1 to 1.4 s a switch on a dev host, the whole page's style recalc three times over). Held at the
 * size it had, with that height taken back below it so it takes no room, nothing in it changes
 * size: it is laid out where it was, and no size keeper of it hears of the switch. The width is
 * taken back beside it too: a page area narrower than Home (a side bar open beside the page) would
 * otherwise scroll sideways to Home's untransformed box (Chromium counts it).
 *
 * Held and let go in the layout effect of the wrapper's first child (HiddenHomeKeeper, App.tsx),
 * before any of Home's own layout effects: a chat that measures on its way back measures Home at
 * the size it shows at (a window resized while Home was away), never the held one.
 *
 * Focus: on hiding, an element of it that has the focus lets it go (a shortcut that opens another
 * page while the caret is in a Home composer). While it is away, a Tab that lands in it carries on
 * to the next stop past it, the same way, and code that focuses something in it hands the focus
 * back to where it was (or to nobody); either way every box the focus scrolled to show it (the page
 * area too) is put back before the frame is drawn. Code that waits to focus an element until it
 * shows asks insideAwayHome (focus-when-shown.ts). A copy leaves its words out.
 *
 * The top layer: no transform of Home reaches what it has there. A cut-off text's peek
 * (truncation-peek.ts) closes; any other open popover or modal dialog in it, and one that opens
 * while it is away, is taken out of the drawing (display: none, inline, on that element alone)
 * until Home shows again.
 */
export function useHiddenHome(ref: RefObject<HTMLElement | null>, hidden: boolean): void {
  // The wrapper's size while it shows (a ResizeObserver: no layout read of ours).
  const shownSize = useRef({ width: 0, height: 0 });
  // What it had in the top layer when it hid, with the inline display each had.
  const lifted = useRef<Array<{ el: HTMLElement; display: string; priority: string }>>([]);
  const hiddenNow = useRef(hidden);
  useEffect(() => {
    const home = ref.current;
    if (!home || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      if (hiddenNow.current) return;
      const box = entries[entries.length - 1]?.borderBoxSize?.[0];
      const size = box ? { width: box.inlineSize, height: box.blockSize } : home.getBoundingClientRect();
      if (size.width > 0 && size.height > 0) shownSize.current = { width: size.width, height: size.height };
    });
    ro.observe(home);
    return () => ro.disconnect();
  }, [ref]);

  // In the commit that hides or shows it: one element's style, before the frame is drawn.
  useLayoutEffect(() => {
    hiddenNow.current = hidden;
    const home = ref.current;
    if (!home) return;
    if (!hidden) {
      for (const p of HELD) home.style.removeProperty(p);
      for (const { el, display, priority } of lifted.current) {
        if (display) el.style.setProperty('display', display, priority);
        else el.style.removeProperty('display');
      }
      lifted.current = [];
      return;
    }
    const { width, height } = shownSize.current;
    if (width > 0) {
      home.style.width = `${width}px`;
      home.style.height = `${height}px`;
      home.style.marginBottom = `${-height}px`;
      home.style.marginRight = `${-width}px`;
    }
    const active = document.activeElement as HTMLElement | null;
    if (active && home.contains(active)) dropFocus(active);
    hidePeek();
    for (const el of inTopLayer(home)) liftOut(lifted.current, el);
  }, [ref, hidden]);

  // In the commit that hides it (a layout effect: a page switch commits as a transition, and its
  // passive effects come after the frame is drawn, a frame in which a Tab or a focus got in). The
  // wrapper's ref is set after this effect in the first commit (the keeper is its child): opened on
  // another page, the guard starts as that commit ends.
  useLayoutEffect(() => {
    if (!hidden) return;
    let stop: (() => void) | undefined;
    let gone = false;
    const start = () => { const home = ref.current; if (!gone && home) stop = guardAway(home, (el) => liftOut(lifted.current, el)); };
    if (ref.current) start();
    else queueMicrotask(start);
    return () => { gone = true; stop?.(); };
  }, [ref, hidden]);
}

/** Out of the drawing until Home shows (display: none, inline, that element alone), its own inline
 *  display kept for then. */
function liftOut(lifted: Array<{ el: HTMLElement; display: string; priority: string }>, el: HTMLElement): void {
  if (lifted.some((l) => l.el === el)) return;
  lifted.push({ el, display: el.style.getPropertyValue('display'), priority: el.style.getPropertyPriority('display') });
  el.style.setProperty('display', 'none', 'important');
}

/** Home's elements in the top layer. One query each: an engine without one selector keeps the other. */
function inTopLayer(home: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (const sel of [':popover-open', 'dialog:modal']) {
    try { for (const el of home.querySelectorAll<HTMLElement>(sel)) found.push(el); } catch { /* not this engine's */ }
  }
  return found;
}

/** While Home is away: focus and Tab that reach it go back or on, a copy leaves its words out, and
 *  a popover (or, where the engine says so, a dialog) that opens in it is not drawn. */
function guardAway(home: HTMLElement, lift: (el: HTMLElement) => void): () => void {
  // How far down each box around Home is (the page area, the page) as of its last scroll: a focus
  // into Home scrolls them to show its target, in Chromium before its focusin fires (in WebKit
  // after), so the place to put back is the one they had before it. Boxes inside Home are read at
  // the focus: laid out as on show, they hold the target in view already, and they move while away
  // (a chat's window grows) without a reader.
  const scrolledTo = new Map<Element, number>();
  const boxOf = (t: EventTarget | null): Element | null => (t instanceof Document ? t.scrollingElement : t instanceof Element ? t : null);
  const onScroll = (e: Event) => {
    const box = boxOf(e.target);
    if (box && box !== home && box.contains(home)) scrolledTo.set(box, box.scrollTop);
  };
  // Those around it once the page shown has been laid out (a read then forces no layout of its own).
  const first = requestAnimationFrame(() => {
    for (let box = home.parentElement; box; box = box.parentElement) if (!scrolledTo.has(box)) scrolledTo.set(box, box.scrollTop);
  });
  // A Tab moves the focus inside its own keydown's task: a focus into Home in that task is the Tab's.
  let tabbing = false;
  let tabBack = false;
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    tabbing = true;
    tabBack = e.shiftKey;
    setTimeout(() => { tabbing = false; }, 0);
  };
  const onFocusIn = (e: FocusEvent) => {
    const target = e.target as HTMLElement | null;
    // Shown again, before this guard is let go (a focus inside the commit that shows it).
    if (!target || !home.contains(target) || !home.classList.contains(HOME_AWAY_CLASS)) return;
    // The focus scrolls every box around its target to show it (the page area to its top, toward
    // Home), before this listener or after it: each is put back now, once the code that focused
    // returns, and for a Tab (the browser's own step) before the next frame is drawn. Pages do not
    // scroll sideways (vertical-pages-no-sideways-scroll.spec.ts): how far down each is, is kept.
    const places = scrollPlaces(target, scrolledTo);
    const putBack = () => { for (const p of places) if (p.box.scrollTop !== p.top) p.box.scrollTop = p.top; };
    putBack();
    queueMicrotask(putBack);
    requestAnimationFrame(putBack);
    const from = e.relatedTarget as HTMLElement | null;
    if (tabbing) {
      // From the stop past Home on, the one walk: a stop that cannot take the focus is passed over.
      // When none takes it the focus is dropped below, never left on a page he cannot see.
      const stops = tabStopsOutside(home);
      const past = stopPast(home, stops, tabBack);
      if (past && focusStopFrom(stops, stops.indexOf(past), tabBack, { preventScroll: true })) return;
    } else if (from && from.isConnected && !home.contains(from)) {
      from.focus({ preventScroll: true });
      return;
    }
    dropFocus(target);
  };
  // Out of the window, its words are still in the page's text (visibility: hidden kept them out):
  // Select All and copy on another page took in every Home chat.
  const onCopy = (e: ClipboardEvent) => {
    const sel = document.getSelection();
    if (!e.clipboardData || !sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!range.intersectsNode(home)) return;
    e.preventDefault();
    if (home.contains(range.commonAncestorContainer)) { e.clipboardData.setData('text/plain', ''); return; }
    const box = document.createElement('div');
    box.append(range.cloneContents());
    for (const el of box.querySelectorAll('.main-page-wrapper')) el.remove();
    // Its text as drawn (line breaks from the layout) needs it in the page, for the moment.
    // A helper node off the screen, never a floating surface (tests/web/overlay-family-scan.ts HELPER_NODE).
    box.style.position = 'fixed';
    box.style.left = '-100000px';
    box.style.top = '0';
    document.body.append(box);
    const text = box.innerText;
    const html = box.innerHTML;
    box.remove();
    e.clipboardData.setData('text/plain', text);
    e.clipboardData.setData('text/html', html);
  };
  // Before it opens (a top-layer element no transform of Home reaches): it opens undrawn.
  const onBeforeToggle = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (target && home.contains(target) && (e as Event & { newState?: string }).newState === 'open') lift(target);
  };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  document.addEventListener('copy', onCopy, true);
  home.addEventListener('focusin', onFocusIn);
  home.addEventListener('beforetoggle', onBeforeToggle, true);
  return () => {
    cancelAnimationFrame(first);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('scroll', onScroll, true);
    document.removeEventListener('copy', onCopy, true);
    home.removeEventListener('focusin', onFocusIn);
    home.removeEventListener('beforetoggle', onBeforeToggle, true);
  };
}

/** How far each box around `el` was scrolled down (as of its last scroll), the page's own scroller
 *  included. */
function scrollPlaces(el: Element, scrolledTo: ReadonlyMap<Element, number>): Array<{ box: Element; top: number }> {
  const places: Array<{ box: Element; top: number }> = [];
  for (let box = el.parentElement; box; box = box.parentElement) places.push({ box, top: scrolledTo.get(box) ?? box.scrollTop });
  return places;
}

/** useHiddenHome as the first child of Home's wrapper (App.tsx), so its layout effect runs before
 *  any of Home's own. */
export function HiddenHomeKeeper({ home, hidden }: { home: RefObject<HTMLElement | null>; hidden: boolean }): null {
  useHiddenHome(home, hidden);
  return null;
}
