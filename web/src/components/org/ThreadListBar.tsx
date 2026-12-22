/**
 * The one bar row at the top of a Threads list (OrgThreads.tsx). At its left, what the sweep says
 * (experiment threads_sweep: ThreadSweepBar.tsx, the count key and the lines under it); at its right,
 * the list's keys: "Clear all (n)" (experiment threads_ack_clear), the list's own Clear all, the one a
 * greyed card's foot offers (stay-label.tsx), so he finds it without hunting for a greyed card. More
 * keys of the list go in the same slot as children, after Clear all (the Organize key, experiment
 * threads_organize: ThreadOrganize.tsx): Clear all comes and goes with the greyed cards, so a key
 * that is always there keeps its place at the row's right end.
 *
 * With something in it the row stays at the top of the list's own scroller, marked LIST_BAR, the one
 * mark every reader of "what covers the list's top" looks for (thread-focus.ts listBarOf), with an
 * edge at its bottom while cards are scrolled under it; in a short pane, where it would take more than
 * its share of the view (barKeptAtTop), it is the list's first row instead, unmarked, and scrolls away
 * with the cards (`data-scrolls-away`). With nothing in it, in a list where the key
 * may come (`kept`), its room is kept, empty and unmarked (the same element, named as the room and
 * not as the bar), so the key's coming and going moves no card; else there is no row
 * (thread-list-bar-model.ts barRow).
 *
 * The row's height depends only on its width and on which lines it has, never on the words in a line:
 * under a count the keys stand at the right of the count's line in a wide row and on a line of their
 * own under it in a narrow one, by the row's width alone: one mark on the row (`data-narrow`,
 * thread-list-bar-model.ts barNarrow), written from its width before the row is painted, and one
 * style sheet that reads it (thread-list-bar.css). The row is no query container: a size container
 * inside a scroller loses the scroller's place in WebKit when an ancestor is hidden and shown again
 * (tests/web/scroller-size-container.test.ts).
 * That line is there whenever a key is or may come (`kept`), so Clear all's coming adds no line. In a
 * row narrower than its keys Clear all's words give way (a span, cut with an ellipsis), never a key.
 *
 * After a press on the key the focus follows one rule (thread-list-bar-model.ts focusAfterClear),
 * read once the list stands still: the key keeps it while it is still drawn, else the first card that
 * stays and is in his view takes it, the list never scrolled for it; placed again when what took it
 * leaves the page (keepFocusAfterClear).
 */
import { Children, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { LIST_ONWARD } from './ack-stay-focus';
import type { StayClear } from './ack-stay-release';
import { clearAllName } from './stay-words';
import { LIST_BAR } from './thread-focus';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { BAR_NARROW, BAR_ROW, barKeptAtTop, barNarrow, barRow, clearKeyWords, keepFocusAfterClear, keepTabFocusBelowBar, keyMayCome, letGoBy, pressLetGo, type ClearDoor, type LetGo } from './thread-list-bar-model';
import { useBarStuck } from './thread-sweep-stuck';
import { ThreadSweepBar, sweepDrawn } from './ThreadSweepBar';
import { useHoldsPresses, useStayClear } from './useAckStay';
import type { ThreadSweep } from './useThreadSweep';
import '@/styles/thread-list-bar.css';

export interface ThreadListBarProps {
  /** The list's sweep, when it has one: its count and lines are the row's left side while it draws them. */
  sweep?: ThreadSweep;
  /** The list's own Clear all (null: nothing greyed, or the switch off): the same one its cards' keys call. */
  clear: StayClear | null;
  /** The list's Clear all may come (thread-list-bar-model.ts keyMayCome): the row's room is kept while nothing is in it. */
  kept?: boolean;
  /**
   * A segmented switch is among its keys (the list's List / Tree, thread-cards-tree.tsx): on a phone a
   * segment is drawn 44 px tall in a track of 48, so the count's line and the keys' line are each 48
   * and centre what they hold (thread-list-bar.css).
   */
  segmented?: boolean;
  /** The list's cards and what of a card takes the focus, for the focus after a press on Clear all (the Threads list's own when none). */
  door?: ClearDoor;
  /** More keys of the list, after Clear all (a key that is not there is passed as null, never as an empty element). */
  children?: ReactNode;
}

/** A row with nothing in it: watched by nothing (thread-sweep-stuck.ts reads the ref it is given once per ref). */
const NO_ROW = { current: null };

export function ThreadListBar({ sweep, clear, kept = false, segmented = false, door = LIST_ONWARD, children }: ThreadListBarProps) {
  const swept = !!sweep && sweepDrawn(sweep);
  const more = Children.toArray(children);
  const row = barRow(swept, more.length + (clear ? 1 : 0), kept);
  const rowRef = useRef<HTMLDivElement>(null);
  const keyRef = useRef<HTMLButtonElement>(null);
  // The row's two size marks (thread-list-bar.css): `wideRef` is as wide as the row inside its padding
  // and has no height; `tallRef`, one box deeper, is as tall and as wide as the row.
  const wideRef = useRef<HTMLSpanElement>(null);
  const tallRef = useRef<HTMLSpanElement>(null);
  // The row's layout follows its width alone (barNarrow): the mark is written here, before the first
  // paint and inside the delivery of every later width, so no frame shows the other layout. What is
  // watched is the width mark, whose own size the write never changes; the write moves the row's
  // height, which is read from the height mark, one box deeper, so it is delivered in the same pass
  // and never left undelivered (resize-observer-writes-ratchet.test.ts).
  useLayoutEffect(() => {
    const el = rowRef.current;
    const mark = wideRef.current;
    if (!el || !mark) return;
    const write = () => {
      const px = mark.getBoundingClientRect().width;
      // No width (a hidden pane, a document with no styles to read): the row stays as it was.
      if (px <= 0) return;
      const narrow = barNarrow(px);
      if (narrow === el.getAttribute(BAR_NARROW)) return;
      if (narrow === null) el.removeAttribute(BAR_NARROW);
      else el.setAttribute(BAR_NARROW, narrow);
    };
    write();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(write);
    ro.observe(mark);
    return () => ro.disconnect();
  }, [row]);
  // Kept at the top of the list's view only while it takes no more than its share of it (barKeptAtTop):
  // in a short pane it is the list's first row and scrolls away with the cards. Read as the row and
  // the view change size; sticky or not, the row stands in the same place, so the reading moves nothing.
  // Only the row's own change of height keeps to the band (barKeptAtTop `was`); a new view size or row width decides afresh.
  const [atTop, setAtTop] = useState(true);
  useLayoutEffect(() => {
    const el = rowRef.current;
    // A document with no styles to read (a unit test's) has no box: the row stays at the top, as before.
    const view = row === 'bar' && el && typeof getComputedStyle === 'function' ? scrollBoxOf(el) : null;
    if (!el || !view) { setAtTop(true); return; }
    // A new width is a new layout too (the row's lines are laid out by its width: thread-list-bar.css):
    // the window resized (2026-12-20, from 359 to 1256 px the view kept its 312 px by chance, and the
    // row, 72 px of it on one line, stayed unkept from the 192 px it took at 359).
    let seen = { view: -1, width: -1, kept: true };
    const read = () => {
      const h = view.clientHeight;
      const w = el.offsetWidth;
      const kept = barKeptAtTop(el.offsetHeight, h, h === seen.view && w === seen.width ? seen.kept : undefined);
      seen = { view: h, width: w, kept };
      setAtTop(kept);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    // The row's size by its height mark (above), the view's by its border box: neither is a box the
    // row's own change of layout leaves undelivered (a scroll bar that comes with a taller row moves no border).
    if (tallRef.current) ro.observe(tallRef.current);
    ro.observe(view, { box: 'border-box' });
    return () => ro.disconnect();
  }, [row]);
  const keptAtTop = row === 'bar' && atTop;
  // Cards scrolled under it: only a row kept at the top has any.
  useBarStuck(keptAtTop ? rowRef : NO_ROW);
  // What he tabs to is never left under it (keepTabFocusBelowBar): in every layout the list is drawn in.
  useEffect(() => {
    const el = rowRef.current;
    const view = keptAtTop && el && typeof getComputedStyle === 'function' ? scrollBoxOf(el) : null;
    return el && view ? keepTabFocusBelowBar(el, view) : undefined;
  }, [keptAtTop]);
  // His press on Clear all: the list it was pressed in and the cards it let go (letGoBy, read before it runs), read once the press is drawn (the key gone or still there).
  const pressedIn = useRef<{ list: HTMLElement; letGo: ReadonlySet<string> } | null>(null);
  const [, drawn] = useReducer((n: number) => n + 1, 0);
  // The focus after that press (keepFocusAfterClear), until it ends by itself, the next press, or the row's end.
  const stopFocus = useRef<(() => void) | null>(null);
  // What the presses let go while their focus rule is in force (pressLetGo): a second press keeps the first's.
  const letGo = useRef<LetGo | null>(null);
  useLayoutEffect(() => {
    const pressed = pressedIn.current;
    pressedIn.current = null;
    if (!pressed) return;
    stopFocus.current?.();
    stopFocus.current = keepFocusAfterClear(pressed.list, () => keyRef.current, door, pressed.letGo);
  });
  useLayoutEffect(() => () => stopFocus.current?.(), []);
  if (row === 'none') return null;
  const press = (key: HTMLButtonElement) => {
    const list = key.closest<HTMLElement>(`.${BAR_ROW}`)?.parentElement ?? null;
    if (list) letGo.current = pressLetGo(letGo.current, letGoBy(list, door), Date.now());
    pressedIn.current = list ? { list, letGo: letGo.current!.ids } : null;
    // The key is in no card: the list's own rule for a card's Clear all moves no focus, this row's does (above).
    clear?.run(key);
    drawn();
  };
  return (
    <div ref={rowRef} className={BAR_ROW} {...(segmented ? { 'data-segmented': '' } : {})} {...(row === 'bar' ? { 'data-testid': 'thread-list-bar', ...(keptAtTop ? { [LIST_BAR]: '' } : { 'data-scrolls-away': '' }) } : { 'data-testid': 'thread-list-bar-room' })}>
      {swept && sweep && <ThreadSweepBar sweep={sweep} />}
      {/* The keys' line: there under a count while Clear all may come too, nothing in it, so the key's coming adds no line to a narrow row. */}
      {(more.length > 0 || clear || (swept && kept)) && (
        <div className="thread-list-bar-keys" data-testid="thread-list-bar-keys">
          {clear && <button ref={keyRef} type="button" className="btn btn-sm thread-list-clear" data-testid="thread-list-clear" aria-label={clearAllName(clear.n)} onClick={(e) => press(e.currentTarget)}><span>{clearKeyWords(clear.n)}</span></button>}
          {more}
        </div>
      )}
      {/* The row's size marks, after everything he reads or presses: they draw nothing and take no place in the row's grid. */}
      <span ref={wideRef} className="thread-list-bar-wide" aria-hidden="true" />
      <span className="thread-list-bar-tall" aria-hidden="true"><span ref={tallRef} /></span>
    </div>
  );
}

/**
 * The bar of a list that greys (useAckStay.tsx): its Clear all is the list's own, read where its cards
 * read theirs (AckClearContext). `cards`: the list has a card to draw, so the key may come.
 */
export function StayListBar({ cards, ...props }: Omit<ThreadListBarProps, 'clear' | 'kept'> & { cards: boolean }) {
  const clears = useExperimental('threads_ack_clear');
  return <ThreadListBar {...props} clear={useStayClear()} kept={keyMayCome(useHoldsPresses() && clears, cards)} />;
}
