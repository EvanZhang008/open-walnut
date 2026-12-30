/**
 * A mark on the full screen sheets around an element, for what a rule used to read off the sheet
 * with `:has()`.
 *
 * A sheet (`.open-walnut-fullscreen`, hooks/useFullscreen.tsx) holds a whole chat. For a rule written
 * `.open-walnut-fullscreen:has(.x)` the browser looks through every element of the sheet for an
 * `.x` each time it styles the sheet, and it styles the sheet again whenever a row enters the chat
 * (Chromium: once through the sheet with one such rule on it, twice with two or more, which then
 * share a filter it builds on a pass of its own). The component that draws `.x` knows when it is
 * there: it marks the sheets around it, and the rule reads the mark (styles/fullscreen-tab.css).
 *
 * The mark stands on every sheet that holds the element, as `:has()` matched every one of them, and
 * is counted: two chats of one sheet can say the same thing, and the sheet keeps the mark until
 * both took it back. A box around the element that becomes a sheet later, or stops being one, is
 * seen by its class changing, and the marks follow before the next frame is drawn.
 */
import { useInsertionEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** The class of a full screen sheet (hooks/useFullscreen.tsx `fullscreenClass`). */
const SHEET_CLASS = 'open-walnut-fullscreen';

/** On a sheet while a chat inside it reserves the open review column (hooks/useReviewSidebar.ts). */
export const REVIEW_OPEN_ATTR = 'data-review-open';
/** On a sheet while a sheet opened over it stands inside it: a file in full screen, the side chats in full screen. */
export const UNDER_SHEET_ATTR = 'data-under-sheet';

/** How many elements hold each mark of a sheet. */
const held = new WeakMap<Element, Map<string, number>>();

function hold(sheet: Element, attr: string, by: 1 | -1): void {
  const marks = held.get(sheet) ?? new Map<string, number>();
  const n = (marks.get(attr) ?? 0) + by;
  if (n > 0) {
    marks.set(attr, n);
    held.set(sheet, marks);
    if (!sheet.hasAttribute(attr)) sheet.setAttribute(attr, '');
    return;
  }
  marks.delete(attr);
  if (marks.size === 0) held.delete(sheet);
  sheet.removeAttribute(attr);
}

/** `box` carries `attr` until the returned function is called, or until the last of several that asked for it: a mark on any other box, for the same reason. */
export function markBox(box: Element, attr: string): () => void {
  hold(box, attr, 1);
  return () => hold(box, attr, -1);
}

/** Every sheet that holds `el`, nearest first; `el` itself is never one of them. */
function sheetsAround(el: Element): Element[] {
  const out: Element[] = [];
  for (let a = el.parentElement; a; a = a.parentElement) if (a.classList.contains(SHEET_CLASS)) out.push(a);
  return out;
}

/** Marks every sheet around `el` with `attr` until the returned function is called. */
export function markSheetsAround(el: Element, attr: string): () => void {
  let marked: Element[] = [];
  const sync = (): void => {
    const now = sheetsAround(el);
    for (const sheet of now) if (!marked.includes(sheet)) hold(sheet, attr, 1);
    for (const sheet of marked) if (!now.includes(sheet)) hold(sheet, attr, -1);
    marked = now;
  };
  sync();
  const watch = typeof MutationObserver === 'function' ? new MutationObserver(sync) : null;
  for (let a = el.parentElement; a; a = a.parentElement) watch?.observe(a, { attributes: true, attributeFilter: ['class'] });
  return () => {
    watch?.disconnect();
    for (const sheet of marked) hold(sheet, attr, -1);
    marked = [];
  };
}

/**
 * While `on`, the sheets around the element of `ref` carry `attr`.
 *
 * Written in the commit that turns `on`, with the commit's other DOM changes and before any layout
 * effect of it runs, a descendant's included: `:has()` held from the moment the DOM changed, and a
 * layout effect that measures in that commit (the review column placing its cards, inside the chat
 * that calls this) has to find the sheet at the width the mark gives it. A layout effect of the
 * caller would come after every descendant's; an insertion effect comes before them all.
 *
 * An element that mounts in the very commit that turns `on` has no ref yet when insertion effects
 * run (the side chats' popover restored in full screen): it is marked in the layout effect, after
 * the descendants' layout effects and before the frame is drawn.
 *
 * Taken back with the DOM changes of the commit that turns `on` off or takes the caller out,
 * whichever of the two effects wrote it. A subtree React hides and keeps (Suspense suspended again,
 * a hidden Activity) keeps its mark: its DOM is still under the sheet, where `:has()` went on
 * matching it, and React runs no insertion effect for a hide (components/common/KeptBox.tsx stands
 * on the same). So the layout effect returns no cleanup: one would take the mark away with the hide
 * and write it again with the show, and the sheet would change its width twice.
 */
export function useSheetMark(ref: RefObject<Element | null>, attr: string, on: boolean): void {
  // The release of the mark while it is held, whichever effect wrote it.
  const release = useRef<(() => void) | null>(null);
  useInsertionEffect(() => {
    const el = ref.current;
    if (on && el) release.current = markSheetsAround(el, attr);
    return () => {
      release.current?.();
      release.current = null;
    };
  }, [ref, attr, on]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (on && el && !release.current) release.current = markSheetsAround(el, attr);
  }, [ref, attr, on]);
}
