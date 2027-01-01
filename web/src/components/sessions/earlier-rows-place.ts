/**
 * "Load earlier turns" inside a block of the chat (ChatEarlierBlock, a fold of TaskEarlierSessions): the
 * rows open ABOVE the reader, and WebKit has no scroll anchoring to hold their place, so their distance
 * from the timeline's bottom is read on the press and put back once the rows are drawn.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Call the answer on the press; `drawn` changes when the rows are in. */
export function useKeepPlaceBelow(block: RefObject<HTMLElement | null>, drawn: unknown): () => void {
  const pendingBottom = useRef<number | null>(null);
  const box = () => block.current?.closest<HTMLElement>('.session-history');
  useLayoutEffect(() => {
    const dist = pendingBottom.current;
    pendingBottom.current = null;
    const scroller = box();
    if (dist !== null && scroller) scroller.scrollTop = scroller.scrollHeight - dist;
  }, [drawn]); // eslint-disable-line react-hooks/exhaustive-deps -- the box is read as the rows land
  return () => {
    const scroller = box();
    if (scroller) pendingBottom.current = scroller.scrollHeight - scroller.scrollTop;
  };
}
