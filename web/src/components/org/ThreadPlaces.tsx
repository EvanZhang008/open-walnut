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
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ICON_CLOSE, ICON_FILTER, ICON_PANEL_LEFT, ICON_PANEL_LEFT_FILLED } from '@/components/common/Icons';
import { Checkbox, DisclosureChevron } from '@/components/controls';
import { menuPlacementStyle, useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { isBoolean, usePageView, usePageViewOf } from '@/utils/view-memory';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { NO_CHOICE, covers, placeAt, placeTick, tickPlace, type Place, type PlaceChoice } from './thread-places';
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

function PlaceRow({ place, depth, open, ticks, p, onPlaces, onOpen }: { place: Place; depth: number; open: boolean; ticks: boolean; p: ThreadPlaces; onPlaces: OnPlaces; onOpen: (id: string) => void }) {
  const { choice, tree } = p;
  const tick = placeTick(place, choice.hidden);
  const on = choice.only === place.id;
  return (
    <div className="thread-place" data-testid="thread-place" data-place={place.id} data-depth={Math.min(depth, 3)} data-on={on ? '' : undefined} data-off={tick === 'none' ? '' : undefined}>
      {place.kids.length > 1
        ? <button type="button" className="btn btn-icon btn-sm thread-place-open" aria-expanded={open} aria-label={`${open ? 'Fold' : 'Open'} ${place.label}`} data-testid="thread-place-open" onClick={() => onOpen(place.id)}><DisclosureChevron open={open} /></button>
        : <span className="thread-place-open" aria-hidden="true" />}
      {ticks
        ? <Checkbox checked={tick === 'all'} indeterminate={tick === 'some'} label={place.label} rowClassName="thread-place-name" data-testid="thread-place-tick" onChange={() => onPlaces(tickPlace(choice, tree, place.id))} />
        : <button type="button" className="thread-place-name" aria-current={on || undefined} data-testid="thread-place-name" onClick={() => { if (!on && place.kids.length > 1 && !open) onOpen(place.id); onPlaces({ ...choice, only: on ? null : place.id }); }}>{place.label}</button>}
      <span className="thread-place-count">{place.count || ''}</span>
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
              {open && x.kids.length > 1 && level(x.kids, x.id, depth + 1)}
            </div>
          );
        })}
        {long && (
          <div className="thread-place" data-depth={Math.min(depth, 3)}>
            <span className="thread-place-open" aria-hidden="true" />
            <button type="button" className="thread-place-name thread-place-more" data-testid="thread-place-more" onClick={() => setWhole((was) => new Set([...was, parent]))}>{list.length - rows.length} more</button>
          </div>
        )}
      </>
    );
  };
  const everything = choice.only === null && choice.kind === 'all';
  return (
    <div className="thread-places-list" data-testid="thread-places-list">
      <div className="thread-place is-top" data-on={everything ? '' : undefined}>
        <button type="button" className="thread-place-name" aria-current={everything || undefined} data-testid="thread-place-all" onClick={() => onPlaces({ ...choice, only: null, kind: 'all' })}>All</button>
        <span className="thread-place-count">{p.total || ''}</span>
      </div>
      {viewer !== 'main' && !ticks && ([['decide', 'To decide', p.decide], ['read', 'To read', p.total - p.decide]] as const).map(([kind, words, n]) => (
        <div key={kind} className="thread-place is-top" data-on={choice.kind === kind ? '' : undefined}>
          <button type="button" className="thread-place-name" aria-pressed={choice.kind === kind} data-testid={`thread-place-${kind}`} onClick={() => onPlaces({ ...choice, kind: choice.kind === kind ? 'all' : kind })}>{words}</button>
          <span className="thread-place-count">{n || ''}</span>
        </div>
      ))}
      <div className="thread-places-head">
        <span>{ticks ? 'Untick what you do not want' : LEVEL_WORDS[viewer]}</span>
        <button type="button" className="btn btn-link btn-sm" aria-pressed={ticks} data-testid="thread-places-ticks" onClick={() => setTicks(!ticks)}>{ticks ? 'Done' : choice.hidden.length ? `${choice.hidden.length} hidden` : 'Hide some'}</button>
      </div>
      {level(tree, '', 0)}
    </div>
  );
}

/** Whether the list's pane has room for the column, and whether he keeps it there. The pane's height is set on the list's root: the column is as tall. */
export function usePlacesSeat(root: RefObject<HTMLElement | null>, on: boolean): { column: boolean; room: boolean; setColumn: (on: boolean) => void } {
  const [kept, setColumn] = usePageView('org', 'threads.placesColumn', true, isBoolean);
  const [room, setRoom] = useState(false);
  useLayoutEffect(() => {
    const el = root.current;
    const pane = on && el && typeof getComputedStyle === 'function' ? scrollBoxOf(el) : null;
    if (!el || !pane) { setRoom(false); return undefined; }
    const read = () => {
      setRoom(pane.clientWidth >= PLACES_ROOM_PX);
      el.style.setProperty('--places-pane', `${pane.clientHeight - (parseFloat(getComputedStyle(pane).scrollPaddingTop) || 0)}px`);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(read);
    ro.observe(pane, { box: 'border-box' });
    return () => { ro.disconnect(); el.style.removeProperty('--places-pane'); };
  }, [root, on]);
  return { column: on && room && kept, room, setColumn };
}

/** The column at the left of the threads. */
export function PlacesColumn({ node, p, onPlaces }: { node: string; p: ThreadPlaces; onPlaces: OnPlaces }) {
  return <div className="thread-places-rail"><nav className="thread-places-column" aria-label="Threads by where they come from" data-testid="thread-places-column"><PlaceList key={node} node={node} p={p} onPlaces={onPlaces} /></nav></div>;
}

/** What the key says: the place he looks at, else what he left out. */
function keyWords({ choice, tree }: ThreadPlaces): string {
  const kind = choice.kind === 'all' ? [] : [choice.kind === 'decide' ? 'To decide' : 'To read'];
  const place = choice.only !== null ? [placeAt(tree, choice.only)?.label ?? 'One place'] : choice.hidden.length && !kind.length ? [`${choice.hidden.length} hidden`] : [];
  return [...place, ...kind].join(', ') || 'Filter';
}

/** The seat among the bar's keys: Filter with its popover, or, beside the column, the key that puts the column away. */
export function PlacesKey({ node, p, seat, onPlaces }: { node: string; p: ThreadPlaces; seat: ReturnType<typeof usePlacesSeat>; onPlaces: OnPlaces }) {
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLSpanElement>(null), box = useRef<HTMLDivElement>(null), key = useRef<HTMLButtonElement>(null);
  const phone = usePhoneLayout();
  const close = (back: boolean) => { setOpen(false); if (back) key.current?.focus({ preventScroll: true }); };
  // By the right end of its seat, which stands still whatever the key says.
  const placement = useMenuPlacement(open && !seat.column, holder, box, { align: 'right', minHeight: 240, onAnchorLost: () => close(false) });
  useOverlayLayer({ open: open && !seat.column, refs: [box, holder], onClose: (reason) => close(reason === 'escape') });
  const showing = open && !seat.column;
  useLayoutEffect(() => { if (showing) box.current?.focus({ preventScroll: true }); }, [showing]);
  if (seat.column) {
    return <span className="thread-places-key" ref={holder}><button type="button" className="btn btn-icon" aria-label="Hide the column of places" title="Hide the column of places" data-testid="thread-places-away" onClick={() => { setOpen(false); seat.setColumn(false); }}>{ICON_PANEL_LEFT_FILLED}</button></span>;
  }
  const { choice } = p;
  const picked = choice.only !== null || choice.kind !== 'all', chosen = picked || choice.hidden.length > 0;
  const words = keyWords(p), clear = picked ? 'Show every place again' : 'Show what is hidden';
  return (
    <span className={`thread-places-key${chosen ? ' is-chosen' : ''}`} ref={holder}>
      <button ref={key} type="button" className="btn btn-sm" aria-haspopup="dialog" aria-expanded={showing} aria-pressed={chosen} aria-label={chosen ? `Filter: ${words}` : 'Filter'} title={chosen ? words : 'Choose whose threads to see'} data-testid="thread-places-key" onClick={() => setOpen(!open)}>
        {ICON_FILTER}<span className="thread-places-word">{words}</span>
      </button>
      {chosen && <button type="button" className="btn btn-icon btn-sm" aria-label={clear} title={clear} data-testid="thread-places-clear" onClick={() => onPlaces(picked ? { ...choice, only: null, kind: 'all' } : NO_CHOICE)}>{ICON_CLOSE}</button>}
      {showing && createPortal(
        <div ref={box} className={`thread-places-menu wn-overlay${phone ? ' is-phone-layer' : ''}`} role="dialog" aria-label="Filter" tabIndex={-1} data-testid="thread-places-menu" style={menuPlacementStyle(placement)} onPointerDown={(e) => e.stopPropagation()}>
          <PlaceList key={node} node={node} p={p} onPlaces={onPlaces} />
          {(phone || seat.room) && (
            <div className="thread-places-menu-foot">
              {seat.room && <button type="button" className="btn btn-sm btn-ghost" data-testid="thread-places-column-on" onClick={() => { setOpen(false); seat.setColumn(true); }}>{ICON_PANEL_LEFT}Keep it at the side</button>}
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
  if (!p.hiddenHere && !(empty && picked)) return null;
  return (
    <p className="thread-places-foot" data-testid="thread-places-foot">
      {p.hiddenHere > 0
        ? <><span>{p.hiddenHere} hidden by you.</span><button type="button" className="btn btn-link btn-sm" data-testid="thread-places-show-hidden" onClick={() => onPlaces({ ...choice, hidden: [] })}>Show them</button></>
        : <><span>Nothing from there now.</span><button type="button" className="btn btn-link btn-sm" onClick={() => onPlaces({ ...choice, only: null, kind: 'all' })}>Show all</button></>}
    </p>
  );
}
