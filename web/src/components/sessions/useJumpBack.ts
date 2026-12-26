/**
 * "Back to where I was", after a jump from the outline or the question map.
 *
 * The place is kept by the rows on screen (reading-place.ts), never as a scrollTop: rows come in and
 * go above the reader while the chat stands (the window opens older ones, a jump widens it, a cut
 * drops them), and every one of them moves what a scrollTop names. A row the window no longer draws
 * is drawn first, as for any other jump.
 */
import { useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import type { SessionHistoryMessage } from '@/types/session';
import { useSetOnChange } from '@/hooks/useSetOnChange';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { indexOfRowId } from './reader-row';
import { placeDrift, readPlace, type ReadingPlace } from './reading-place';

interface JumpBackArgs {
  containerRef: RefObject<HTMLElement | null>;
  isAtBottom: MutableRefObject<boolean>;
  messages: readonly SessionHistoryMessage[];
  /** The page on screen: a place taken on another page is none of this one's. */
  pageKey: string;
  /** Move the window to a row it does not draw (useWindowEnd.ts). */
  showRows: (from: number, at: number) => void;
  /** Rows below the window's end that are not drawn: the box's end is not the chat's. */
  rowsBelow: MutableRefObject<number>;
  /** The way to the chat's live end. */
  toLiveEnd: () => void;
  /** Called before the box moves: where Back lands is the reader's place, no more the jump's target. */
  onBack: () => void;
}

export function useJumpBack(a: JumpBackArgs) {
  const { containerRef, isAtBottom, pageKey } = a;
  const from = useRef<ReadingPlace | null>(null);
  const [canGoBack, setCanGoBack] = useSetOnChange<boolean>(false);
  // Before paint, so a new page never shows the old page's Back for a frame.
  useLayoutEffect(() => {
    from.current = null;
    setCanGoBack(false);
  }, [pageKey, setCanGoBack]);

  /** A jump is about to leave: this is the place it leaves from. */
  const arm = useLeanCallback(() => {
    const el = containerRef.current;
    from.current = el && readPlace(el);
    setCanGoBack(from.current !== null);
  }, [containerRef, setCanGoBack]);

  const jumpBack = useLeanCallback(() => {
    const el = containerRef.current;
    const place = from.current;
    if (!el || !place) return;
    from.current = null;
    setCanGoBack(false);
    a.onBack();
    if (place.atBottom && a.rowsBelow.current > 0) { a.toLiveEnd(); return; }
    const land = (): boolean => {
      const drift = placeDrift(el, place);
      if (drift === null) return false;
      el.scrollTo({ top: el.scrollTop + drift, behavior: 'smooth' });
      return true;
    };
    if (land()) return;
    const at = place.rows.map((r) => indexOfRowId(a.messages, r.id)).find((i) => i >= 0);
    if (at === undefined) return;
    // Off the live end first: a window following it would cut the row back out.
    isAtBottom.current = false;
    a.showRows(at, at);
    // Two frames, as a jump gives the rows it asked for. A jump made since goes first.
    requestAnimationFrame(() => requestAnimationFrame(() => { if (!from.current) land(); }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onBack, toLiveEnd read refs: any render's do
  }, [a.messages, a.showRows, a.rowsBelow, containerRef, isAtBottom, setCanGoBack]);

  return { canGoBack, arm, jumpBack };
}
