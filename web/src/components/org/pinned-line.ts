/**
 * On a narrow list a card's pinned head is its name alone (2026-12-26: at 390 px the head took two fifths of the page):
 * the line under the name, and the time beside it, go as he scrolls, as the messages do. They are in the head, which is
 * pinned whole, so how much of their row has gone is told to the head's CSS (`--line-gone`, thread-keys-below.css) and is
 * clipped off there: nothing is laid out anew, so nothing he reads moves. One scroll listener for every card, every head
 * read before any write. A Request's title is pinned the same way in every view: its first line stays, the lines under it go.
 */

interface Pinned { card: HTMLElement; row: number; /** How far under its card's top the head stands before it is pinned. */ from: number }
const heads = new Map<HTMLElement, Pinned>();
let frame = 0;
/** Told as all under the name of a head has gone, or some of it is back. */
const told = new WeakMap<HTMLElement, () => void>();
export function whenPinned(head: HTMLElement, fn: () => void): () => void {
  told.set(head, fn);
  return () => { if (told.get(head) === fn) told.delete(head); };
}

const goneOf = (head: HTMLElement, { card, row, from }: Pinned): number =>
  Math.min(row, Math.max(0, Math.round(head.getBoundingClientRect().top - card.getBoundingClientRect().top - from)));
function tell(): void {
  frame = 0;
  const now = [...heads].map(([head, p]) => [head, goneOf(head, p)] as const);
  const tall = new Map(now.map(([head]) => [head, head.getBoundingClientRect().height]));
  for (const [head, gone] of now) {
    const px = gone > 0 ? `${gone}px` : '';
    if (head.style.getPropertyValue('--line-gone') !== px) head.style.setProperty('--line-gone', px);
    // All of it gone: an item's title ends its first line with an ellipsis, as tall as it was (thread-time.css).
    const one = gone > 0 && gone === heads.get(head)!.row;
    if (one !== head.hasAttribute('data-one-line')) { if (one) head.style.setProperty('--name-full', `${tall.get(head)}px`); head.toggleAttribute('data-one-line', one); told.get(head)?.(); }
  }
}
const soon = (): void => { frame ||= requestAnimationFrame(tell); };

/** How tall the row under the name of `head` is where the list is narrow (`--line-goes`): what goes as he scrolls. 0: the head is pinned whole. */
export function lineRow(head: HTMLElement): number {
  const line = head.querySelector<HTMLElement>(':scope > .org-thread-tldr');
  if (!line?.getClientRects().length || getComputedStyle(head).getPropertyValue('--line-goes').trim() !== '1') return 0;
  return Math.max(0, Math.floor(head.getBoundingClientRect().bottom - parseFloat(getComputedStyle(head).paddingBottom) - line.getBoundingClientRect().top));
}

/** The name in an item's head: a Request's, the same as the line that folds it, or its thread's. */
const NAME = '.org-request-head, .org-request-line-key, .thread-time-name';
/** What of the head of an item stands under its name's first line: 0 with one line. */
export function linesUnder(head: HTMLElement): number {
  const name = head.querySelector<HTMLElement>(NAME);
  if (!name) return 0;
  const css = getComputedStyle(name), line = parseFloat(css.lineHeight), box = head.getBoundingClientRect();
  return line ? Math.max(0, Math.floor(box.bottom - name.getBoundingClientRect().top - (parseFloat(css.paddingTop) || 0) - line - 2)) : 0;
}

/** `head` is at another width (the phone turned): its name wraps anew, so it is whole again before it is read. It pins again at the next frame. */
export function wrapAnew(head: HTMLElement): void {
  head.removeAttribute('data-one-line');
  head.style.removeProperty('--name-full');
}

/** `head` of `card` lets its row of `row` px go; 0, and as the card leaves: no longer. `from`: Pinned.from. */
export function letLineGo(head: HTMLElement, card: HTMLElement, row: number, from = 0): void {
  if (!row) {
    if (heads.delete(head)) { head.style.removeProperty('--line-gone'); head.removeAttribute('data-one-line'); }
    if (!heads.size) document.removeEventListener('scroll', soon, true);
    return;
  }
  if (!heads.size) document.addEventListener('scroll', soon, { capture: true, passive: true });
  heads.set(head, { card, row, from });
  soon();
}

/** A card's head as drawn: its height, how many lines the row under its name has, its width. */
interface Tall { px: number; lines: number; wide: number }
const talls = new WeakMap<HTMLElement, Tall>();
export function tallOf(head: HTMLElement): Tall {
  const box = head.getBoundingClientRect(), line = head.querySelector<HTMLElement>(':scope > .org-thread-tldr');
  const each = line ? parseFloat(getComputedStyle(line).lineHeight) : 0;
  return { px: box.height, wide: box.width, lines: each ? Math.max(1, Math.round(line!.getBoundingClientRect().height / each)) : 1 };
}
const KEPT = 'data-kept-tall';
const letTallGo = (head: HTMLElement): void => { head.removeAttribute(KEPT); head.style.removeProperty('--head-kept'); head.style.removeProperty('--line-kept'); };
/** The head's size changed: what a press after this keeps. One kept already stays so, but at another width (the phone turned) its words wrap anew. */
export function sawTall(head: HTMLElement, now: Tall): void {
  if (head.hasAttribute(KEPT)) { if (Math.abs(now.wide - (talls.get(head)?.wide ?? now.wide)) < 1) return; letTallGo(head); }
  talls.set(head, now);
}
/**
 * The head keeps the height it had before his press, and its line no more lines than it had (2026-12-26: at his pick the line went from two
 * lines to one, and all under it, the choice he had just pressed too, moved up by 19.5 px). Till he comes back or his Clear all: the
 * answer lets it go.
 */
export function holdTall(head: HTMLElement): (() => void) | undefined {
  const was = talls.get(head);
  if (!was) return undefined;
  head.style.setProperty('--head-kept', `${was.px}px`);
  head.style.setProperty('--line-kept', String(was.lines));
  head.setAttribute(KEPT, '');
  return () => letTallGo(head);
}
