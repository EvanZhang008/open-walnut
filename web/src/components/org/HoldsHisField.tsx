/**
 * The Card view's body keeps the field he writes in where it is, by the keeper the Threads list has (useScrollAnchor.ts): what comes on
 * the card stands over his field, so the card goes up by its height, with room made under it where a short card has none to scroll.
 * Only while his caret is in a field of it: the view itself says where each card starts and where a press of his leads.
 * It draws nothing, so the view is not drawn again as he goes into a field and out of it.
 */
import { useEffect, useState, type RefObject } from 'react';
import { useScrollAnchor } from '@/hooks/useScrollAnchor';
import { THREAD_CARD_PARTS, THREAD_CARD_ROWS, threadRowKey } from './useThreadsHold';

/** The card in `body` with the field his caret is in, or null. */
const writtenIn = (body: HTMLElement | null): Element | null => {
  const on = document.activeElement;
  return on instanceof HTMLTextAreaElement && body?.contains(on) ? on.closest(THREAD_CARD_ROWS) : null;
};

export function HoldsHisField({ body }: { body: RefObject<HTMLElement | null> }): null {
  const [writes, setWrites] = useState(false);
  useEffect(() => {
    const read = () => setWrites(!!writtenIn(body.current));
    read();
    document.addEventListener('focusin', read); document.addEventListener('focusout', read);
    return () => { document.removeEventListener('focusin', read); document.removeEventListener('focusout', read); };
  }, [body]);
  useScrollAnchor(body, THREAD_CARD_ROWS, !writes, () => writtenIn(body.current), threadRowKey, undefined, true, THREAD_CARD_PARTS);
  return null;
}
