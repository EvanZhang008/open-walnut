/**
 * The one bar row at the top of a Threads list (OrgThreads.tsx). At its left, what the sweep says
 * (experiment threads_sweep: ThreadSweepBar.tsx, the count key and the lines under it); at its right,
 * the list's keys, its children: List / Tree (experiment threads_cards_tree) and Organize (experiment
 * threads_organize: ThreadOrganize.tsx). "Clear all" is not a key of the row: it stands on every
 * greyed card, beside its Undo (stay-label.tsx).
 *
 * With something in it the row stays at the top of the list's own scroller, marked LIST_BAR, the one
 * mark every reader of "what covers the list's top" looks for (thread-focus.ts listBarOf), with an
 * edge at its bottom while cards are scrolled under it; in a short pane, where it would take more than
 * its share of the view (barKeptAtTop), it is the list's first row instead, unmarked, and scrolls away
 * with the cards (`data-scrolls-away`). With nothing in it there is no row
 * (thread-list-bar-model.ts barRow).
 *
 * The row's height depends only on its width and on which lines it has, never on the words in a line:
 * under a count the keys stand at the right of the count's line from the keys' threshold up (a phone
 * 359 px wide) and on a line of their own under it in a narrower one; the decisions key, while a
 * decision is open, is the first thing the row says: a line of its own above the count up to the one
 * line's threshold and at the head of the count's line from there (a row of 442 px is one line), all by the row's width alone
 * (thread-list-bar.css, container queries). Where the count's line has no room for all it says, the
 * count key's arrow gives way first, then the word of Organize to its icon (thread-organize.css):
 * that changes a key, never a line.
 */
import { Children, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { LIST_BAR } from './thread-focus';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { BAR_KEPT_SHARE, BAR_KEPT_SHARE_NARROW, BAR_NARROW_PX, BAR_ROW, barKeptAtTop, barRow, keepTabFocusBelowBar } from './thread-list-bar-model';
import { useBarStuck } from './thread-sweep-stuck';
import { useKeysBelow } from './keys-below';
import { frameLater } from '@/utils/frame-later';
import { ThreadSweepBar, sweepDrawn } from './ThreadSweepBar';
import type { ThreadSweep } from './useThreadSweep';
import '@/styles/thread-list-bar.css';

export interface ThreadListBarProps {
  /** The list's sweep, when it has one: its count and lines are the row's left side while it draws them. */
  sweep?: ThreadSweep;
  /** The list's keys (a key that is not there is passed as null, never as an empty element). */
  children?: ReactNode;
  /** The view switch has a third key, Time: the row's other keys give way sooner (thread-time.css). */
  three?: boolean;
  /** A line of its own under the keys, whatever the row's width: the Time view's By thread / By conversation. */
  line?: ReactNode;
}

/** A row with nothing in it: watched by nothing (thread-sweep-stuck.ts reads the ref it is given once per ref). */
const NO_ROW = { current: null };

export function ThreadListBar({ sweep, children, three, line }: ThreadListBarProps) {
  const swept = !!sweep && sweepDrawn(sweep);
  const more = Children.toArray(children);
  const row = barRow(swept, more.length);
  const rowRef = useRef<HTMLDivElement>(null);
  // Kept at the top of the list's view only while it takes no more than its share of it (barKeptAtTop):
  // in a short pane it is the list's first row and scrolls away with the cards. Read as the row and
  // the view change size; sticky or not, the row stands in the same place, so the reading moves nothing.
  // Only the row's own change of height keeps to the band (barKeptAtTop `was`); a new view size or row width decides afresh: in a
  // narrow list as if kept, for there the row is one line until the threads load, and it stood by how the list came to its size.
  const [atTop, setAtTop] = useState(true);
  const keysBelow = useKeysBelow();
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
      const narrow = keysBelow && w <= BAR_NARROW_PX;
      const kept = barKeptAtTop(el.offsetHeight, h, h === seen.view && w === seen.width ? seen.kept : narrow || undefined, narrow ? BAR_KEPT_SHARE_NARROW : BAR_KEPT_SHARE);
      seen = { view: h, width: w, kept };
      setAtTop(kept);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    // The view's border box: the keeper's room in it is a padding (useScrollAnchor.ts), no new view.
    ro.observe(view, { box: 'border-box' });
    return () => ro.disconnect();
  }, [row, keysBelow]);
  const keptAtTop = row === 'bar' && atTop;
  // threads_keys_below: a card's name stays at the top of the list under this row, however many lines the row has (--list-bar, thread-keys-below.css).
  const below = keysBelow && keptAtTop;
  useLayoutEffect(() => {
    const el = rowRef.current;
    const list = below ? el?.parentElement : null;
    if (!el || !list) return undefined;
    const say = () => list.style.setProperty('--list-bar', `${el.offsetHeight}px`);
    say();
    const later = frameLater(say);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => later());
    ro?.observe(el);
    return () => { ro?.disconnect(); later.cancel(); list.style.removeProperty('--list-bar'); };
  }, [below]);
  // Cards scrolled under it: only a row kept at the top has any.
  useBarStuck(keptAtTop ? rowRef : NO_ROW);
  // What he tabs to is never left under it (keepTabFocusBelowBar): in every layout the list is drawn in.
  useEffect(() => {
    const el = rowRef.current;
    const view = keptAtTop && el && typeof getComputedStyle === 'function' ? scrollBoxOf(el) : null;
    return el && view ? keepTabFocusBelowBar(el, view) : undefined;
  }, [keptAtTop]);
  if (row === 'none') return null;
  return (
    <div ref={rowRef} className={`${BAR_ROW}${three ? ' has-three' : ''}${line ? ' has-line' : ''}`} data-testid="thread-list-bar" {...(keptAtTop ? { [LIST_BAR]: '' } : { 'data-scrolls-away': '' })}>
      {swept && sweep && <ThreadSweepBar sweep={sweep} />}
      {more.length > 0 && <div className="thread-list-bar-keys" data-testid="thread-list-bar-keys">{more}</div>}
      {line && <div className="thread-list-bar-line">{line}</div>}
    </div>
  );
}
