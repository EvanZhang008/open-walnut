/**
 * Where the threads on show come from, chosen level by level (experiment threads_by_place; useThreadPlaces.ts). One list
 * of places, drawn in two seats:
 *
 *   the column   in a pane wide enough for it (PLACES_ROOM_PX), at the left of the threads, staying as they scroll;
 *   the key      "Filter" in the bar's keys, with the list in a popover: in a narrower pane, on a phone, and in a wide
 *                pane whose column he put away.
 *
 * At rest a row is a name and how many there need him; a press on the name shows only that place. "Hide some" turns the
 * rows into ticks. Only the first level shows until he opens one, and a long level shows its first few. Nothing here moves by itself: a row keeps
 * its place for as long as he is on the page (thread-places.ts placeTree).
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ICON_CLOSE, ICON_FILTER, ICON_PANEL_LEFT, ICON_PANEL_LEFT_FILLED } from '@/components/common/Icons';
import { Checkbox, DisclosureChevron } from '@/components/controls';
import { EmptyState } from '@/components/common/EmptyState';
import { ListMoreRow } from '@/components/common/ListMoreRow';
import { menuPlacementStyle, useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useHeldState } from '@/hooks/held-state';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { keepAt, placeInList, type Place as StoodAt } from '@/hooks/scroll-jump';
import { isBoolean, usePageView, usePageViewOf } from '@/utils/view-memory';
import { frameLater } from '@/utils/frame-later';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { caretFromPoint } from '@/utils/thread-mark-hit';
import { NO_CHOICE, covers, hiddenPlaces, kidsOf, placeAt, placeTick, showHiddenHere, tickPlace, type Place, type PlaceChoice } from './thread-places';
import type { ThreadPlaces } from './useThreadPlaces';
import '@/styles/thread-places.css';

/** The pane's width from which the column stands beside the threads: its own 264 px, and 600 for the cards. */
export const PLACES_ROOM_PX = 880;
/** A level longer than this shows its first LEVEL_SHOWN, the rest behind one row. */
const LEVEL_MOST = 10, LEVEL_SHOWN = 8;

const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 200 && v.every((x) => typeof x === 'string' && x.length <= 600);
/** Changed by his press: the choice, and that the list then stands at its start. */
export type OnPlaces = (next: PlaceChoice) => void;

const LEVEL_WORDS = { main: 'By VP', lead: 'By project', task: 'By task' } as const;

/** A row he presses: the shared nav item, its name, how many there need him. */
function RowKey({ label, count, zero, testId, onPress, ...current }: { label: string; count: number; /** None is said too. */ zero?: boolean; testId: string; onPress: () => void; 'aria-current'?: 'page' }) {
  return (
    <button type="button" {...current} className="wn-nav-item thread-place-key" aria-label={count ? `${label}, ${count} need you` : label} title={label} data-testid={testId} onClick={onPress}>
      <span className="thread-place-label"><span className="thread-place-words">{label}</span></span><span className="thread-place-count">{count || (zero ? 0 : '')}</span>
    </button>
  );
}

function PlaceRow({ place, depth, open, ticks, p, onPlaces, onOpen }: { place: Place; depth: number; open: boolean; ticks: boolean; p: ThreadPlaces; onPlaces: OnPlaces; onOpen: (id: string) => void }) {
  const { choice, tree } = p;
  const tick = placeTick(place, choice.hidden);
  const on = choice.only === place.id, opens = kidsOf(place).length > 1;
  return (
    <div className="thread-place" data-testid="thread-place" data-place={place.id} data-depth={Math.min(depth, 3)} data-off={tick === 'none' ? '' : undefined}>
      {opens
        ? <span className="thread-place-open"><button type="button" className="btn btn-icon btn-sm" aria-expanded={open} aria-label={`${open ? 'Fold' : 'Open'} ${place.label}`} data-testid="thread-place-open" onClick={() => onOpen(place.id)}><DisclosureChevron open={open} /></button></span>
        : <span className="thread-place-open" aria-hidden="true" />}
      {ticks
        ? <><Checkbox checked={tick === 'all'} indeterminate={tick === 'some'} label={<span className="thread-place-words">{place.label}</span>} title={place.label} rowClassName="thread-place-label" data-testid="thread-place-tick" onChange={() => onPlaces(tickPlace(choice, tree, place.id))} /><span className="thread-place-count">{place.count || ''}</span></>
        : <RowKey label={place.label} count={place.count} testId="thread-place-name" aria-current={on ? 'page' : undefined} onPress={() => { if (!on && opens && !open) onOpen(place.id); onPlaces({ ...choice, only: on ? null : place.id }); }} />}
    </div>
  );
}

/** The list of places itself, the same in both seats. */
function PlaceList({ node, p, onPlaces }: { node: string; p: ThreadPlaces; onPlaces: OnPlaces }) {
  const { choice, tree, viewer } = p;
  const [openIds, setOpen] = usePageViewOf<string[]>('org', 'threads.placesOpen', node, [], isIds);
  const [ticks, setTicks] = useState(false);
  const [whole, setWhole] = useState<ReadonlySet<string>>(() => new Set());
  const onOpen = (id: string) => setOpen((was) => (was.includes(id) ? was.filter((x) => x !== id) : [...was, id]));
  // The rows it brings stand where it stood: the keyboard goes on at the first of them.
  const showWhole = (parent: string, key: HTMLElement) => {
    const last = key.closest('.thread-place-more')?.previousElementSibling;
    flushSync(() => setWhole((was) => new Set([...was, parent])));
    last?.nextElementSibling?.querySelector<HTMLElement>('.thread-place-key, input')?.focus({ preventScroll: true });
  };
  const hides = hiddenPlaces(tree, choice.hidden);
  const level = (all: readonly Place[], parent: string, depth: number) => {
    // A place he hid is out of the list at rest, but for the one he looks at or into.
    const list = ticks ? all : all.filter((x) => placeTick(x, choice.hidden) !== 'none' || (choice.only !== null && covers(x.id, choice.only)));
    const long = list.length > LEVEL_MOST && !whole.has(parent);
    // The one he looks at is never behind the last row.
    const rows = long ? list.filter((x, i) => i < LEVEL_SHOWN || (choice.only !== null && covers(x.id, choice.only))) : list;
    return (
      <>
        {rows.map((x) => {
          const open = openIds.includes(x.id);
          return (
            <div key={x.id} role="group" aria-label={x.label} className="thread-place-branch">
              <PlaceRow place={x} depth={depth} open={open} ticks={ticks} p={p} onPlaces={onPlaces} onOpen={onOpen} />
              {open && kidsOf(x).length > 1 && level(x.kids, x.id, depth + 1)}
            </div>
          );
        })}
        {long && (
          <div className="thread-place-more" data-depth={Math.min(depth, 3)}><ListMoreRow data-testid="thread-place-more" onClick={(e) => showWhole(parent, e.currentTarget)}>{list.length - rows.length} more</ListMoreRow></div>
        )}
      </>
    );
  };
  const everything = choice.only === null && choice.kind === 'all';
  return (
    <div className="thread-places-list" data-testid="thread-places-list">
      <RowKey label="All" count={p.total} zero={hides > 0} testId="thread-place-all" aria-current={everything ? 'page' : undefined} onPress={() => onPlaces({ ...choice, only: null, kind: 'all' })} />
      {viewer !== 'main' && ([['decide', 'To decide', p.decide], ['read', 'To read', p.read]] as const).map(([kind, words, n]) => (
        <RowKey key={kind} label={words} count={n} testId={`thread-place-${kind}`} aria-current={choice.kind === kind ? 'page' : undefined} onPress={() => onPlaces({ ...choice, kind: choice.kind === kind ? 'all' : kind })} />
      ))}
      <div className="thread-places-head">
        <span>{ticks ? 'Untick what you do not want' : LEVEL_WORDS[viewer]}</span>
        <button type="button" className="btn btn-link btn-sm" aria-pressed={ticks} data-testid="thread-places-ticks" onClick={() => setTicks(!ticks)}>{ticks ? 'Done' : hides ? `${hides} hidden` : 'Hide some'}</button>
      </div>
      {level(tree, '', 0)}
    </div>
  );
}

/** Whether the list's pane has room for the column, and whether he keeps it there. The pane's height is set on the list's root: the column is as tall. */
function letterAt(x: number, y: number): Range | null {
  const at = caretFromPoint(document, x, y), text = at?.node.nodeType === Node.TEXT_NODE ? (at.node as Text) : null;
  if (!text || !text.data.trim()) return null;
  const from = Math.min(at!.offset, text.data.length - 1), letter = document.createRange();
  letter.setStart(text, from);
  letter.setEnd(text, from + 1);
  return letter;
}

/** A card's head and foot stick to the edges of the list: where they stand says nothing of how far it is scrolled. */
function sticks(el: Element, root: HTMLElement): boolean {
  for (let at: Element | null = el; at && at !== root; at = at.parentElement) if (/sticky|fixed/.test(getComputedStyle(at).position)) return true;
  return false;
}

/** The letter he reads: the word nearest the middle of the list as his window shows it, or the box there when no word is near (a field alone). */
function letterRead(root: HTMLElement | null): { el: Element; at: StoodAt; letter: Range | null } | null {
  const card = root?.querySelector('.org-thread'), view = root && scrollBoxOf(root)?.getBoundingClientRect();
  if (!card || !view || typeof document.elementFromPoint !== 'function') return null;
  const { left, width } = card.getBoundingClientRect(), middle = (Math.max(view.top, 0) + Math.min(view.bottom, window.innerHeight)) / 2;
  let box: Element | null = null;
  for (let off = 0; off <= 160; off += 10) {
    for (const y of off ? [middle + off, middle - off] : [middle]) {
      // Words stand at the left of a card or, his own, at its right.
      for (const x of [left + width / 3, left + width * 0.85]) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || hit === root || !root.contains(hit) || !hit.closest('.org-thread') || sticks(hit, root)) continue;
        if (!hit.matches('.org-thread')) box ??= hit;
        const letter = letterAt(x, y), el = letter?.startContainer.parentElement;
        const r = letter && el && root.contains(el) && !sticks(el, root) ? letter.getBoundingClientRect() : null;
        // The caret of a point beside the words is of a line that may be far from it.
        if (r && r.height > 0 && r.top <= y + 4 && r.bottom >= y - 4) return { el: el!, at: placeInList(el!, r.top), letter };
      }
    }
  }
  return box && { el: box, at: placeInList(box), letter: null };
}

/** What was read stands where it stood: its letter, for the words of its box wrap anew. */
function keepRead({ el, at, letter }: NonNullable<ReturnType<typeof letterRead>>): void {
  if (!el.isConnected) return;
  const inBox = letter?.startContainer.isConnected ? letter.getBoundingClientRect().top - el.getBoundingClientRect().top : 0;
  keepAt(el, { ...at, top: at.top - inBox });
}

export function usePlacesSeat(root: RefObject<HTMLElement | null>, on: boolean): { column: boolean; room: boolean; setColumn: (on: boolean) => void } {
  const [kept, keepColumn] = usePageView('org', 'threads.placesColumn', true, isBoolean);
  // The cards get narrower or wider by his press, and their words wrap anew: the line he reads stays where it is.
  const read = useRef<ReturnType<typeof letterRead>>(null);
  const setColumn = (to: boolean) => { read.current = letterRead(root.current); keepColumn(to); };
  const [room, setRoom] = useState(false);
  useLayoutEffect(() => {
    const el = root.current;
    const pane = on && el && typeof getComputedStyle === 'function' ? scrollBoxOf(el) : null;
    if (!el || !pane) { setRoom(false); return undefined; }
    const read = () => {
      setRoom(pane.offsetWidth >= PLACES_ROOM_PX);
      el.style.setProperty('--places-pane', `${pane.clientHeight - (parseFloat(getComputedStyle(pane).scrollPaddingTop) || 0)}px`);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const later = frameLater(read), ro = new ResizeObserver(later);
    ro.observe(pane, { box: 'border-box' });
    return () => { ro.disconnect(); later.cancel(); el.style.removeProperty('--places-pane'); };
  }, [root, on]);
  const column = on && room && kept;
  useLayoutEffect(() => { const was = read.current; read.current = null; if (was) keepRead(was); }, [column]);
  return { column, room, setColumn };
}

/** The column at the left of the threads. */
export function PlacesColumn({ node, p, onPlaces }: { node: string; p: ThreadPlaces; onPlaces: OnPlaces }) {
  return <div className="thread-places-rail"><nav className="thread-places-column" aria-label="Threads by where they come from" data-testid="thread-places-column"><PlaceList key={node} node={node} p={p} onPlaces={onPlaces} /></nav></div>;
}

/** How long after the last change of the window's size the popover follows its key. */
const RESIZE_SETTLE_MS = 400;

/** What the bar says beside the count where the key has no room for the name: the place he looks at whole, else what he left out. */
export function whereWords({ choice, tree }: ThreadPlaces): string {
  if (choice.only !== null) return `in ${placeAt(tree, choice.only)?.label ?? 'one place'}`;
  const hides = hiddenPlaces(tree, choice.hidden);
  return hides ? `${hides} ${hides === 1 ? 'place' : 'places'} hidden by you` : '';
}

/** What the key says: the place he looks at, else what he left out. */
function keyWords({ choice, tree }: ThreadPlaces): string {
  const hides = hiddenPlaces(tree, choice.hidden);
  const kind = choice.kind === 'all' ? [] : [choice.kind === 'decide' ? 'To decide' : 'To read'];
  const place = choice.only !== null ? [placeAt(tree, choice.only)?.label ?? 'One place'] : hides && !kind.length ? [`${hides} hidden`] : [];
  return [...place, ...kind].join(', ') || 'Filter';
}

interface Stands { x: number; y: number; bottom: number; right: number; align: 'start' | 'right' }
/** The held one while the key did not move: a new object would place the popover anew. */
const sameStand = (was: Stands | null, now: Stands | null): Stands | null =>
  was && now && was.align === now.align && (['x', 'y', 'bottom', 'right'] as const).every((k) => Math.abs(was[k] - now[k]) < 0.5) ? was : now;

/** The key's box, and the side the popover hangs from: its left edge where it begins its line, else its right one. */
function standsAt(key: HTMLElement | null): Stands | null {
  const line = key?.closest('.thread-list-bar')?.getBoundingClientRect(), k = key?.getBoundingClientRect();
  return k && line ? { x: k.left, y: k.top, bottom: k.bottom, right: k.right, align: k.left - line.left < 12 ? 'start' as const : 'right' as const } : null;
}

/** The seat among the bar's keys: Filter with its popover, or, beside the column, the key that puts the column away. */
export function PlacesKey({ node, p, seat, onPlaces }: { node: string; p: ThreadPlaces; seat: ReturnType<typeof usePlacesSeat>; onPlaces: OnPlaces }) {
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLSpanElement>(null), box = useRef<HTMLDivElement>(null), key = useRef<HTMLButtonElement>(null);
  const phone = usePhoneLayout();
  const close = (back: boolean) => { setOpen(false); if (back) key.current?.focus({ preventScroll: true }); };
  // Where the key stood as it was pressed: a longer name moves the key, and the popover stays under his pointer.
  const [at, , setAt] = useHeldState<Stands | null>(null, sameStand);
  const press = () => { setAt(standsAt(holder.current)); setOpen(!open); };
  // A new size of the window lays the bar out again, some of it a render or two later: the key is read again each frame until it settled.
  useEffect(() => {
    if (!open) return undefined;
    let frame = 0, until = 0;
    const read = () => {
      frame = 0;
      setAt(standsAt(holder.current));
      if (performance.now() < until) frame = requestAnimationFrame(read);
    };
    const again = () => { until = performance.now() + RESIZE_SETTLE_MS; if (!frame) frame = requestAnimationFrame(read); };
    window.addEventListener('resize', again);
    return () => { window.removeEventListener('resize', again); if (frame) cancelAnimationFrame(frame); };
  }, [open, setAt]);
  const placement = useMenuPlacement(open && !seat.column, holder, box, { anchorPoint: at, align: at?.align, minHeight: 240 });
  useOverlayLayer({ open: open && !seat.column, refs: [box, holder], onClose: (reason) => close(reason === 'escape') });
  const showing = open && !seat.column;
  // The key he pressed gives its seat to the other one: the keyboard stays there.
  const swapped = useRef(false);
  const setColumn = (to: boolean) => { swapped.current = true; setOpen(false); seat.setColumn(to); };
  useLayoutEffect(() => { if (swapped.current) holder.current?.querySelector('button')?.focus({ preventScroll: true }); swapped.current = false; }, [seat.column]);
  useLayoutEffect(() => { if (showing) box.current?.focus({ preventScroll: true }); }, [showing]);
  if (seat.column) {
    return <span className="thread-places-key" ref={holder}><button type="button" className="btn btn-icon" aria-label="Hide the column of places" title="Hide the column of places" data-testid="thread-places-away" onClick={() => setColumn(false)}>{ICON_PANEL_LEFT_FILLED}</button></span>;
  }
  const { choice } = p;
  const picked = choice.only !== null || choice.kind !== 'all', chosen = picked || hiddenPlaces(p.tree, choice.hidden) > 0;
  const words = keyWords(p), clear = picked ? 'Show every place again' : 'Show what is hidden';
  return (
    <span className={`thread-places-key${chosen ? ' is-chosen' : ''}`} ref={holder}>
      <button ref={key} type="button" className="btn btn-sm" aria-haspopup="dialog" aria-expanded={showing} aria-pressed={chosen} aria-label={chosen ? `Filter: ${words}` : 'Filter'} title={chosen ? words : 'Choose whose threads to see'} data-testid="thread-places-key" onClick={press}>
        {ICON_FILTER}<span className="thread-places-word">{words}</span>
      </button>
      {chosen && <button type="button" className="btn btn-icon" aria-label={clear} title={clear} data-testid="thread-places-clear" onClick={() => onPlaces(picked ? { ...choice, only: null, kind: 'all' } : NO_CHOICE)}>{ICON_CLOSE}</button>}
      {showing && createPortal(
        <div ref={box} className={`thread-places-menu wn-overlay${phone ? ' is-phone-layer' : ''}`} role="dialog" aria-label="Filter" tabIndex={-1} data-testid="thread-places-menu" style={menuPlacementStyle(placement)} onPointerDown={(e) => e.stopPropagation()}>
          <PlaceList key={node} node={node} p={p} onPlaces={onPlaces} />
          {(phone || seat.room) && (
            <div className="thread-places-menu-foot">
              {seat.room && <button type="button" className="btn btn-sm btn-ghost" data-testid="thread-places-column-on" onClick={() => setColumn(true)}>{ICON_PANEL_LEFT}Keep it at the side</button>}
              {phone && <button type="button" className="btn btn-sm" data-testid="thread-places-close" onClick={() => close(true)}>Close</button>}
            </div>
          )}
        </div>, document.body)}
    </span>
  );
}

/** Under the list: how many his ticks left out of it, and a list his choice leaves empty. */
export function PlacesFoot({ p, empty, onPlaces }: { p: ThreadPlaces; empty: boolean; onPlaces: OnPlaces }) {
  const { choice } = p;
  const picked = choice.only !== null || choice.kind !== 'all';
  if (!p.hiddenHere && !(empty && (picked || choice.hidden.length > 0))) return null;
  // Hidden with something in it, everything hidden with nothing in it, or a place he picked with nothing open.
  const [words, key, next] = p.hiddenHere > 0 ? [`${p.hiddenHere} ${p.hiddenHere === 1 ? 'thread' : 'threads'} hidden by you.`, 'Show them', showHiddenHere(choice)] as const
    : picked ? ['Nothing open from there now.', 'Show all', { ...choice, only: null, kind: 'all' as const }] as const
      : ['Nothing open outside what you hid.', 'Show it', showHiddenHere(choice)] as const;
  return (
    <div data-testid="thread-places-foot">
      <EmptyState size="row" title={words} action={{ label: key, onClick: () => onPlaces(next), testId: key === 'Show all' ? 'thread-places-show-all' : 'thread-places-show-hidden' }} />
    </div>
  );
}
