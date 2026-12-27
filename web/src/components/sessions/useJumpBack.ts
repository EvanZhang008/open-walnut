/**
 * "Back to where I was", after a jump from the outline or the question map.
 *
 * The place is kept by the rows on screen, never as a scrollTop: rows come in and go above the reader
 * while the chat stands (the window opens older ones, a jump widens it, a cut drops them), and every
 * one of them moves what a scrollTop names. By the messages on screen first (reading-place.ts), then by
 * the row at the box's top, which may be a run of calls with no message id (reader-row.ts topRowOf). A
 * row the window no longer draws is drawn first, as for any other jump; one inside a shut fold by now
 * is that fold; and with every row it names gone from the chat, the old scrollTop is still nearer than
 * nothing. So a press always moves the box, and Back is not offered when there is nothing to name.
 */
import { useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import type { SessionHistoryMessage } from '@/types/session';
import { sameAsk, type JumpLanding } from './jump-landing';
import { useSetOnChange } from '@/hooks/useSetOnChange';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { isHistoryUserTurn } from '../../../../src/lib/history-turn-window';
import { indexOfRowId, topRowDrift, topRowOf, type TopRow } from './reader-row';
import { placeDrift, readPlace, type ReadingPlace } from './reading-place';
import { turnStart } from './render-skips';

interface JumpBackArgs {
  containerRef: RefObject<HTMLElement | null>;
  messages: readonly SessionHistoryMessage[];
  /** The page on screen: a place taken on another page is none of this one's. */
  pageKey: string;
  /** Move the window to a row it does not draw (useWindowEnd.ts). */
  showRows: (from: number, at: number) => void;
  /** The rows the DOM was last drawn from: a row's `data-msg-index` counts in them. */
  drawnRows: MutableRefObject<readonly SessionHistoryMessage[] | null>;
  /** How many of those, at the end, are not drawn: the box's end is not the chat's. */
  rowsBelow: MutableRefObject<number>;
  /** The way to the chat's live end. */
  toLiveEnd: () => void;
  /** Back is a jump too: it has the one owner of a jump on its way (jump-landing.ts), and any act of his ends it. */
  beginJump: (el: HTMLElement) => JumpLanding;
  /** The box is the jump's: the chat stops following its end. */
  takeBox: (el: HTMLElement) => void;
  /** Runs `then` once the rows just asked for (`showRows`) are drawn and laid out. */
  onceRowsDrawn: (then: () => void) => void;
  /** Called before the box moves: where Back lands is the reader's place, no more the jump's target. */
  onBack: () => void;
}

interface Left { place: ReadingPlace; row: TopRow | null; scrollTop: number }

export function useJumpBack(a: JumpBackArgs) {
  const { containerRef, pageKey } = a;
  const from = useRef<Left | null>(null);
  const [canGoBack, setCanGoBack] = useSetOnChange<boolean>(false);
  // Before paint, so a new page never shows the old page's Back for a frame.
  useLayoutEffect(() => {
    from.current = null;
    setCanGoBack(false);
  }, [pageKey, setCanGoBack]);

  /** A jump is about to leave: this is the place it leaves from. */
  const arm = useLeanCallback(() => {
    // The second click of a double click, in a list that stays open, asks for the same jump again: the chat is on its way
    // by then, or there, and the place he read at is the one kept on the first.
    if (from.current && sameAsk()) return;
    const el = containerRef.current;
    const read = el && readPlace(el);
    // The end of the rows drawn is the chat's end only when none is held below it.
    if (el && read) {
      const place = { ...read, atBottom: read.atBottom && a.rowsBelow.current === 0 };
      const row = topRowOf(el, a.drawnRows.current);
      from.current = place.atBottom || place.rows.length > 0 || row ? { place, row, scrollTop: el.scrollTop } : null;
    } else from.current = null;
    setCanGoBack(from.current !== null);
  }, [a.drawnRows, a.rowsBelow, containerRef, setCanGoBack]);

  const jumpBack = useLeanCallback(() => {
    const el = containerRef.current;
    const left = from.current;
    if (!el || !left) return;
    from.current = null;
    setCanGoBack(false);
    a.onBack();
    const { place, row, scrollTop } = left;
    if (place.atBottom && a.rowsBelow.current > 0) { a.toLiveEnd(); return; }
    const jump = a.beginJump(el);
    // Off the live end before the box moves, as a jump goes: a reply streaming in would write the box to
    // its end under the scroll, and a window that follows it would cut the row back out.
    if (!place.atBottom) a.takeBox(el);
    const rowDrift = () => {
      const drawn = a.drawnRows.current;
      return row && topRowDrift(el, row, drawn, drawn ? drawn.length - a.rowsBelow.current : 0);
    };
    // Asked again once the box is still: rows drawn above it on the way are made up for.
    const aim = () => placeDrift(el, place) ?? rowDrift()?.by ?? null;
    const land = () => {
      if (aim() !== null) jump.go(aim, 'smooth');
      else jump.go(() => scrollTop - el.scrollTop, 'smooth');
    };
    if (placeDrift(el, place) !== null || rowDrift()?.own) { land(); return; }
    const indexOf = (id: string) => indexOfRowId(a.messages, id);
    const at = [...(row?.id ? [row.id] : []), ...place.rows.map((r) => r.id)].map(indexOf).find((i) => i >= 0)
      ?? (row && !row.id && row.at < a.messages.length ? row.at : -1);
    if (at < 0) { land(); return; }
    a.takeBox(el);
    a.showRows(turnStart(a.messages, at, isHistoryUserTurn, 0), at);
    a.onceRowsDrawn(land);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the callbacks read refs: any render's do
  }, [a.messages, a.showRows, a.drawnRows, a.rowsBelow, containerRef, setCanGoBack]);

  return { canGoBack, arm, jumpBack };
}
