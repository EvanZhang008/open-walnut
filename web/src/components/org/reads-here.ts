/**
 * Whether he reads in `el` now: the line at the middle of its scroll box is in it (the line the list's keeper holds: useThreadsHold.ts),
 * or he types in it. What leaves or folds by a clock waits while this says so, and goes once he has scrolled or typed elsewhere: gone
 * from under his eyes, no scroll could put the line back. A pointer that only rests on it is no reading: it rests there after every
 * press. On a page he does not see he reads nothing.
 */
import { isTypingField } from '@/utils/focus-unless-typing';
import { scrollBoxOf } from '@/utils/scroll-box';

/** Whether the line at the middle of `box` runs through `part`. Pure. */
export const middleIn = (part: Pick<DOMRect, 'top' | 'bottom'>, box: Pick<DOMRect, 'top' | 'height'>): boolean => {
  const middle = box.top + box.height / 2;
  return part.top <= middle && part.bottom > middle;
};

export function readsHere(el: HTMLElement): boolean {
  const box = scrollBoxOf(el), doc = el.ownerDocument;
  if (!box || !box.clientHeight || doc.visibilityState === 'hidden') return false;
  if (middleIn(el.getBoundingClientRect(), box.getBoundingClientRect())) return true;
  return typesHere(el);
}

/** Whether the caret stands in a field of `el`, with words in it or none. */
export function typesHere(el: Element): boolean {
  const at = el.ownerDocument.activeElement;
  return !!at && el.contains(at) && isTypingField(at);
}
