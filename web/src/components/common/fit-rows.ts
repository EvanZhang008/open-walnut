/**
 * The one way an input box's text grows with what is typed (styles/input-box.css): up to
 * `maxRows` lines of 20 px, then it scrolls. The padding is read from the box itself, since a
 * phone's one-line box pads its line more than a desktop's (2026-11-21: a fixed 12 px cut the
 * last line in half there).
 */
import { fitAfterCommit } from '@/components/common/textarea-fit';
import { tryingSizes } from '@/utils/size-try';

export const INPUT_LINE_PX = 20;

/** The most a text area of `maxRows` lines may grow to, as CSS (for its max-height). */
export function maxRowsHeight(maxRows: number): string {
  return `calc(${maxRows * INPUT_LINE_PX}px + 2 * var(--input-pad, 6px))`;
}

function rowsMax(el: HTMLTextAreaElement, maxRows: number): number {
  const cs = getComputedStyle(el);
  const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  return maxRows * INPUT_LINE_PX + padY;
}

/** Fit the text area's height to its text, at most `maxRows` lines. */
export function fitRows(el: HTMLTextAreaElement, maxRows: number): void {
  tryingSizes([el], () => {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, rowsMax(el, maxRows))}px`;
  });
}

/** The same, with every box asked in this commit (or these effects) at once: a page of thread cards
 *  mounts a box each, and each fitted alone laid the page out again (textarea-fit.ts). */
export function fitRowsAfterCommit(el: HTMLTextAreaElement, maxRows: number): void {
  fitAfterCommit(el, 'fit', { max: (box) => rowsMax(box, maxRows), overflow: false });
}
