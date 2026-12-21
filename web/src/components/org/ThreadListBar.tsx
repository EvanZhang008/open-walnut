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
 * (thread-list-bar-model.ts barRow). In a narrow row with three keys or more its keys are drawn tight
 * (Clear all without its number, as on a card) beside the count; only a row with no room for both puts
 * them on a line of their own under it (barFit, useBarFit.ts).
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
import { CLEAR_ALL_WORD, clearAllName } from './stay-words';
import { LIST_BAR } from './thread-focus';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { BAR_ROW, barKeptAtTop, barRow, clearKeyRoom, clearKeyWords, keepFocusAfterClear, keepTabFocusBelowBar, keyMayCome, letGoBy, pressLetGo, type ClearDoor, type LetGo } from './thread-list-bar-model';
import { useBarStuck } from './thread-sweep-stuck';
import { BarKeysTight, CLEAR_ROOM, useBarFit } from './useBarFit';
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
   * segment is drawn 44 px tall, so the row stands that tall and centres its count and every key on
   * its middle line (thread-list-bar.css).
   */
  segmented?: boolean;
  /** The list's cards and what of a card takes the focus, for the focus after a press on Clear all (the Threads list's own when none). */
  door?: ClearDoor;
  /** More keys of the list, after Clear all (a key that is not there is passed as null, never as an empty element). */
  children?: ReactNode;
}

/**
 * The key's words with its number, over the room of its widest label (thread-list-bar-model.ts
 * clearKeyRoom; thread-list-bar.css): a count that gains a digit changes no width. A tight key says no number.
 */
function ClearWords({ n, tight }: { n: number; tight: boolean }) {
  if (tight) return <>{CLEAR_ALL_WORD}</>;
  return <span className="thread-list-clear-words" data-room={clearKeyRoom(n)}><span>{clearKeyWords(n)}</span></span>;
}

/** A row with nothing in it: watched by nothing (thread-sweep-stuck.ts reads the ref it is given once per ref). */
const NO_ROW = { current: null };

export function ThreadListBar({ sweep, clear, kept = false, segmented = false, door = LIST_ONWARD, children }: ThreadListBarProps) {
  const swept = !!sweep && sweepDrawn(sweep);
  const more = Children.toArray(children);
  const row = barRow(swept, more.length + (clear ? 1 : 0), kept);
  const rowRef = useRef<HTMLDivElement>(null);
  const lastN = useRef(1);
  const keyRef = useRef<HTMLButtonElement>(null);
  // Three keys or more, counting a Clear all that may come: in a narrow row they are drawn tight, and only
  // a row that still has no room for the count beside them stacks them under it (thread-list-bar-model.ts
  // barFit). Counted with the key that may come, so its coming and going never changes the layout.
  const fit = useBarFit(rowRef, row === 'bar' && more.length + (clear || kept ? 1 : 0) >= 3, kept, !!clear);
  const tight = fit !== 'line';
  // Kept at the top of the list's view only while it takes no more than its share of it (barKeptAtTop):
  // in a short pane it is the list's first row and scrolls away with the cards. Read as the row and
  // the view change size; sticky or not, the row stands in the same place, so the reading moves nothing.
  // Only the row's own change of height keeps to the band (barKeptAtTop `was`); a new view size, row width or layout of its keys decides afresh.
  const [atTop, setAtTop] = useState(true);
  useLayoutEffect(() => {
    const el = rowRef.current;
    // A document with no styles to read (a unit test's) has no box: the row stays at the top, as before.
    const view = row === 'bar' && el && typeof getComputedStyle === 'function' ? scrollBoxOf(el) : null;
    if (!el || !view) { setAtTop(true); return; }
    // A new width, or a new layout of its keys (barFit, a frame after the width: this effect runs again),
    // is a new layout too: the window resized (2026-12-20, from 359 to 1256 px the view kept its 312 px by
    // chance, and the row, 72 px of it on one line, stayed unkept from the 192 px it took stacked at 359).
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
    ro.observe(el);
    ro.observe(view);
    return () => ro.disconnect();
  }, [row, fit]);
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
  // While Clear all may come, the keys' column keeps its room (the key drawn unseen in its place): what
  // stands beside it (the count, the decisions key under it when both do not fit) keeps its width, so the
  // row's height stays as the key comes and goes (2026-12-20, QA on a copy of his data: a row of 442 px, 72
  // px tall, 95 once the key came, the decisions key gone under the count). Its words read the last count.
  const slotKept = row === 'bar' && kept;
  if (clear) lastN.current = clear.n;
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
    <div ref={rowRef} className={BAR_ROW} {...(tight ? { 'data-fit': fit } : {})} {...(segmented ? { 'data-segmented': '' } : {})} {...(row === 'bar' ? { 'data-testid': 'thread-list-bar', ...(keptAtTop ? { [LIST_BAR]: '' } : { 'data-scrolls-away': '' }) } : { 'data-testid': 'thread-list-bar-room' })}>
      {swept && sweep && <ThreadSweepBar sweep={sweep} />}
      {(more.length > 0 || clear || slotKept) && (
        <div className="thread-list-bar-keys" data-testid="thread-list-bar-keys">
          {clear && <button ref={keyRef} type="button" className={tight ? 'btn btn-sm btn-tight' : 'btn btn-sm'} data-testid="thread-list-clear" aria-label={clearAllName(clear.n)} onClick={(e) => press(e.currentTarget)}><ClearWords n={clear.n} tight={tight} /></button>}
          {/* Its room while it is not there: the same key drawn unseen (thread-list-bar.css), so the keys' column keeps its width. */}
          {!clear && slotKept && <span className={tight ? 'btn btn-sm btn-tight' : 'btn btn-sm'} {...{ [CLEAR_ROOM]: '' }} aria-hidden="true"><ClearWords n={lastN.current} tight={tight} /></span>}
          <BarKeysTight.Provider value={tight}>{more}</BarKeysTight.Provider>
        </div>
      )}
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
