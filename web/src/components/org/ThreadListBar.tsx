/**
 * The one bar row at the top of a Threads list (OrgThreads.tsx). At its left, what the sweep says
 * (experiment threads_sweep: ThreadSweepBar.tsx, the count key and the lines under it); at its right,
 * the list's keys, its children: List / Tree (experiment threads_cards_tree) and Organize (experiment
 * threads_organize: ThreadOrganize.tsx). "Clear all" is not a key of the row: it stands on every
 * greyed card, beside its Undo (stay-label.tsx).
 *
 * With something in it the row stays at the top of the list's own scroller, marked LIST_BAR, the one
 * mark every reader of "what covers the list's top" looks for (thread-focus.ts listBarOf), with an
 * edge at its bottom while cards are scrolled under it. Where the whole row would take more than its
 * share of the view (a phone, a short pane) its lines give way one at a time, the count and the view
 * keys last (barStays): a line that gives way slides under the ones that stay as the cards scroll
 * (BAR_TUCKS), and stands in its place again at the list's start. Where not even the keys fit, the row
 * is the list's first row, unmarked, and scrolls away with the cards (`data-scrolls-away`). With
 * nothing in it there is no row (thread-list-bar-model.ts barRow).
 *
 * The row's height depends only on its width and on which lines it has, never on the words in a line:
 * under a count the keys stand at the right of the count's line from the keys' threshold up (a phone
 * 359 px wide) and on a line of their own under it in a narrower one, by the row's width alone
 * (thread-list-bar.css, container queries). Where the count's line has no room for all it says, the
 * count key's arrow gives way first, then the word of Organize to its icon (thread-organize.css):
 * that changes a key, never a line.
 *
 * Over lighter cards (threads_light_card, thread-light-bar.css) the counts are what stays: a narrow row has the keys first and
 * the counts last, so all but the counts scrolls away with the cards.
 */
import { Children, useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { LIST_BAR } from './thread-focus';
import { useHeldState } from '@/hooks/held-state';
import { keepEqual } from '@/utils/keep-equal';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { BAR_KEPT_SHARE, BAR_KEPT_SHARE_NARROW, BAR_LINE, BAR_NARROW_PX, BAR_ROW, BAR_TUCKS, LIGHT_LINE, barPinnedPx, barRow, barStays, keepTabFocusBelowBar, type BarStay } from './thread-list-bar-model';
import { useBarStuck } from './thread-sweep-stuck';
import { useKeysBelow } from './keys-below';
import { useLightCard } from './light-card';
import { useBarFit } from './useBarFit';
import { frameLater } from '@/utils/frame-later';
import { ThreadSweepBar, sweepDrawn } from './ThreadSweepBar';
import type { ThreadSweep } from './useThreadSweep';
import '@/styles/thread-list-bar.css';
import '@/styles/thread-light-bar.css';

export interface ThreadListBarProps {
  /** The list's sweep, when it has one: its count and lines are the row's left side while it draws them. */
  sweep?: ThreadSweep;
  /** The list's keys (a key that is not there is passed as null, never as an empty element). */
  children?: ReactNode;
  /** The view switch has a third key, Time: the row's other keys give way sooner (thread-time.css). */
  three?: boolean;
  /** A line of its own under the keys, whatever the row's width: the Time view's By thread / By conversation. */
  line?: ReactNode;
  /** The threads he watches, between the count and the keys (threads_watch_bar, ThreadWatchBar.tsx). */
  watch?: ReactNode;
  /** Some thread is watched: a narrow row over lighter cards gives the eye its room (thread-watch-bar.css). */
  watching?: boolean;
  /** Where the threads come from (ThreadPlaces.tsx), before the view's keys. */
  filter?: ReactNode;
  /** What stands for that line among the keys of a narrow row over lighter cards. */
  lineKey?: ReactNode;
}

/** A row with nothing in it: watched by nothing (thread-sweep-stuck.ts reads the ref it is given once per ref). */
const NO_ROW = { current: null };

/** How the row stands (barStays), and where its lines that stay stand while others are tucked under them (thread-list-bar.css; px from its top). */
interface Stands extends BarStay { /** Under it, a line comes and goes that says where he is (BAR_LINE; px). */ line: number; pad: number; gap: number; head: number; keys: number }
const WHOLE: Stands = { level: 0, tucks: 0, line: 0, pad: 0, gap: 0, head: 0, keys: 0 };

/** The row's lines as they are laid out now, by their heights: a line that sticks reports its place as stuck. */
function linesOf(bar: HTMLElement): { older: number; way: number } & Pick<Stands, 'pad' | 'gap' | 'head' | 'keys'> {
  const style = getComputedStyle(bar);
  const pad = parseFloat(style.paddingTop) || 0, gap = parseFloat(style.rowGap) || 0;
  const tall = (el: HTMLElement | null) => (el ? el.offsetHeight + gap : 0);
  const older = [...bar.querySelectorAll<HTMLElement>(':scope > .thread-sweep > p')].reduce((px, el) => px + tall(el), 0);
  const line = bar.querySelector<HTMLElement>(':scope > .thread-list-bar-line');
  // A wide row holds it in the count's own line (thread-time.css): it takes no line of its own.
  const way = line && getComputedStyle(line).gridRowStart !== '1' ? tall(line) : 0;
  const head = bar.offsetHeight - pad - (parseFloat(style.paddingBottom) || 0) - older - way;
  const count = bar.querySelector<HTMLElement>(':scope > .thread-sweep > .thread-sweep-top')?.offsetHeight ?? 0;
  const keys = bar.querySelector<HTMLElement>(':scope > .thread-list-bar-keys')?.offsetHeight ?? 0;
  // A narrow row has the keys on a line of their own under the count.
  return { older, way, pad, gap, head, keys: count && keys && head > Math.max(count, keys) + gap ? pad + count + gap : pad };
}

/** A narrow row over lighter cards has the counts last (thread-light-bar.css): how tall what stands over them is, which scrolls away with the cards. 0 elsewhere. */
function overCounts(bar: HTMLElement): number {
  const counts = bar.querySelector<HTMLElement>(':scope > .thread-sweep > .thread-light-keys-line'), keys = bar.querySelector<HTMLElement>(':scope > .thread-list-bar-keys');
  return counts && keys && counts.offsetTop >= keys.offsetTop + keys.offsetHeight ? counts.offsetTop : 0;
}

export function ThreadListBar({ sweep, children, three, line, lineKey, watch, watching, filter }: ThreadListBarProps) {
  const swept = !!sweep && sweepDrawn(sweep);
  const more = Children.toArray(children);
  const row = barRow(swept, more.length + (filter ? 1 : 0));
  const rowRef = useRef<HTMLDivElement>(null);
  // Kept at the top of the list's view, all of it or the lines that fit in its share of the view (barStays).
  // Read as the row and the view change size; every line keeps its place in the list, so the reading moves nothing.
  // Only the row's own change of height keeps to the band (barKeptAtTop `was`); a new view size or row width decides afresh: in a
  // narrow list as if kept, for there the row is one line until the threads load, and it stood by how the list came to its size.
  const [stands, , setStands] = useHeldState<Stands>(WHOLE, keepEqual);
  const keysBelow = useKeysBelow();
  const hasLine = !!line, light = useLightCard();
  useLayoutEffect(() => {
    const el = rowRef.current;
    // A document with no styles to read (a unit test's) has no box: the row stays at the top, as before.
    const view = row === 'bar' && el && typeof getComputedStyle === 'function' ? scrollBoxOf(el) : null;
    if (!el || !view) { setStands(WHOLE); return; }
    // A new width is a new layout too (the row's lines are laid out by its width: thread-list-bar.css):
    // the window resized (2026-12-20, from 359 to 1256 px the view kept its 312 px by chance, and the
    // row, 72 px of it on one line, stayed unkept from the 192 px it took at 359).
    let seen: { view: number; width: number; level: BarStay['level'] } = { view: -1, width: -1, level: 0 };
    const read = () => {
      const h = view.clientHeight;
      const w = el.offsetWidth;
      const over = light ? overCounts(el) : 0;
      if (over) { seen = { view: h, width: w, level: 1 }; setStands({ ...WHOLE, level: 1, tucks: over, line: LIGHT_LINE }); return; }
      const narrow = keysBelow && w <= BAR_NARROW_PX;
      const { older, way, ...at } = linesOf(el);
      const stay = barStays(el.offsetHeight, older, way, h, h === seen.view && w === seen.width ? seen.level : undefined, narrow, narrow ? BAR_KEPT_SHARE_NARROW : BAR_KEPT_SHARE);
      seen = { view: h, width: w, level: stay.level };
      setStands(stay.tucks ? { ...WHOLE, ...stay, ...at } : { ...WHOLE, level: stay.level });
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    // The view's border box: the keeper's room in it is a padding (useScrollAnchor.ts), no new view.
    ro.observe(view, { box: 'border-box' });
    return () => ro.disconnect();
  // Another view's row (with its line of ways, or without) is another row: decided afresh, before it is painted.
  }, [row, keysBelow, setStands, hasLine, light]);
  const keptAtTop = row === 'bar' && stands.level < 3;
  const { tucks, line: under } = stands;
  // threads_keys_below: a card's name stays at the top of the list under this row, however many lines of the row stay there (--list-bar, thread-keys-below.css).
  const below = keysBelow && keptAtTop;
  useLayoutEffect(() => {
    const el = rowRef.current;
    const list = below ? el?.parentElement : null;
    if (!el || !list) return undefined;
    const say = () => list.style.setProperty('--list-bar', `${barPinnedPx(el)}px`);
    say();
    const later = frameLater(say);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => later());
    ro?.observe(el);
    return () => { ro?.disconnect(); later.cancel(); list.style.removeProperty('--list-bar'); };
  }, [below, tucks, under]);
  const has = `${three ? ' has-three' : ''}${line ? ' has-line' : ''}${filter ? ' has-filter' : ''}${light ? ' thread-light-bar' : ''}${watch ? ` has-watch${watching ? ' is-watching' : ''}` : ''}`;
  useBarFit(rowRef, light && swept, has);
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
    <div ref={rowRef} className={`${BAR_ROW}${has}`} data-testid="thread-list-bar" {...(keptAtTop ? { [LIST_BAR]: '' } : { 'data-scrolls-away': '' })}
      {...(keptAtTop && tucks ? { [BAR_TUCKS]: tucks, ...(under ? { [BAR_LINE]: under } : {}), ...(stands.level === 2 ? { 'data-tucks-line': '' } : {}), style: { '--bar-tucks': `${tucks}px`, '--bar-pad': `${stands.pad}px`, '--bar-gap': `${stands.gap}px`, '--bar-head': `${stands.head}px`, '--bar-keys': `${stands.keys}px` } as CSSProperties } : {})}>
      {swept && sweep && <ThreadSweepBar sweep={sweep} />}
      {watch}
      {(more.length > 0 || filter) && <div className="thread-list-bar-keys" data-testid="thread-list-bar-keys">{filter}{light && lineKey ? [more[0], lineKey, ...more.slice(1)] : more}</div>}
      {line && <div className="thread-list-bar-line">{line}</div>}
    </div>
  );
}
