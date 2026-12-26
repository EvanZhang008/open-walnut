/**
 * On a narrow list a card's pinned head is its name alone (2026-12-26: at 390 px the head took two fifths of the page):
 * the line under the name, and the time beside it, go as he scrolls, as the messages do. They are in the head, which is
 * pinned whole, so how much of their row has gone is told to the head's CSS (`--line-gone`, thread-keys-below.css) and is
 * clipped off there: nothing is laid out anew, so nothing he reads moves. One scroll listener for every card, every head
 * read before any write.
 */

interface Pinned { card: HTMLElement; row: number }
const heads = new Map<HTMLElement, Pinned>();
let frame = 0;

const goneOf = (head: HTMLElement, { card, row }: Pinned): number =>
  Math.min(row, Math.max(0, Math.round(head.getBoundingClientRect().top - card.getBoundingClientRect().top)));
function tell(): void {
  frame = 0;
  const now = [...heads].map(([head, p]) => [head, goneOf(head, p)] as const);
  for (const [head, gone] of now) {
    const px = gone > 0 ? `${gone}px` : '';
    if (head.style.getPropertyValue('--line-gone') !== px) head.style.setProperty('--line-gone', px);
  }
}
const soon = (): void => { frame ||= requestAnimationFrame(tell); };

/** How tall the row under the name of `head` is where the list is narrow (`--line-goes`): what goes as he scrolls. 0: the head is pinned whole. */
export function lineRow(head: HTMLElement): number {
  const line = head.querySelector<HTMLElement>(':scope > .org-thread-tldr');
  if (!line?.getClientRects().length || getComputedStyle(head).getPropertyValue('--line-goes').trim() !== '1') return 0;
  return Math.max(0, Math.floor(head.getBoundingClientRect().bottom - parseFloat(getComputedStyle(head).paddingBottom) - line.getBoundingClientRect().top));
}

/** `head` of `card` lets its row of `row` px go; 0, and as the card leaves: no longer. */
export function letLineGo(head: HTMLElement, card: HTMLElement, row: number): void {
  if (!row) {
    if (heads.delete(head)) head.style.removeProperty('--line-gone');
    if (!heads.size) document.removeEventListener('scroll', soon, true);
    return;
  }
  if (!heads.size) document.addEventListener('scroll', soon, { capture: true, passive: true });
  heads.set(head, { card, row });
  soon();
}
