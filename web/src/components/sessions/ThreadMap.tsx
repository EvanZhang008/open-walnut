/**
 * The question map: the conversation's question tree, always on screen in the
 * timeline's top-left corner (spec slice 1b). It answers "does this conversation
 * have questions, how do they nest, which are open, where am I" without a hover
 * or a click, and one click on a row goes there.
 *
 * Two shapes over the same rows (`utils/thread-map.ts`):
 *  - `panel`: the labelled tree in a gutter the scroll box reserves for it, so no
 *    text ever runs under it;
 *  - `rail`: for a box too narrow to spare that gutter (or when the user hid the
 *    map), one small mark per row in the left padding, the tree's shape at a
 *    glance. Clicking or tapping it opens the same labelled tree over the text;
 *    leaving closes it.
 *
 * Sticky INSIDE the scroll container, like the outline it replaces in a session
 * with questions: it rides the scroll without stacking over the panel header,
 * the composer or the drawer, which own their own layers.
 *
 * Keyboard: the whole map is ONE tab stop (the panel's current row by default,
 * the rail itself in the rail shape, whose ArrowDown enters its list); arrows
 * walk the head's buttons, the rows and Back in order, Home/End jump to the
 * first/last row. A close that took the focused element away (Esc, a row opened
 * from the rail's list, hide / keep open) hands focus to the rail or to the
 * control that undoes it, never to <body>.
 */
import {
  memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent,
  type RefObject,
} from 'react';
import { ThreadStatusWord } from '@/components/sessions/ThreadStatusWord';
import { ThreadListIcon, ThreadPinIcon } from '@/components/sessions/ThreadIcons';
import { ICON_CHEVRON_LEFT, ICON_CHEVRON_RIGHT } from '@/components/common/Icons';
import { DisclosureChevron } from '@/components/controls';
import { useSliverRoomStyle } from '@/contexts/SliverRoomContext';
import { answeredAgo } from '@/components/sessions/ThreadTreeRows';
import { MapArchiveButton, useMapArchive, type MapArchiveApi } from '@/components/sessions/ThreadMapArchive';
import { mapOverlayWidth, mapStep, onPathIds, railMarks, type ThreadMapShape } from '@/utils/thread-map';
import { pluralQuestions, toggleLabel, type ThreadCounts } from '@/utils/thread-meta-counts';
import type { TreeRow } from '@/utils/thread-tree-rows';
import '@/styles/header-fit.css';
import '@/styles/thread-map.css';

export interface ThreadMapProps {
  shape: ThreadMapShape;
  /** The box could hold the panel: the rail's list offers `Keep the map open`. */
  roomy: boolean;
  /** The scroll box's width, px: the rail's list never runs past it. */
  boxWidth: number;
  /** The panel shape's width, px (0 for the rail): decides whether the status
   *  word fits beside the titles. */
  panelWidth: number;
  rows: TreeRow[];
  counts: ThreadCounts;
  unreadKeys: ReadonlySet<string>;
  answeredAt: ReadonlyMap<string, number>;
  /** A pin jump from the map is restorable. */
  canGoBack: boolean;
  onBack: () => void;
  onActivate: (row: TreeRow) => void;
  onOpenList: () => void;
  onCollapse: (collapsed: boolean) => void;
  /** Archive from a row's ×; absent where the questions cannot be written. */
  archive?: MapArchiveApi;
}

/** Close-out delay: a diagonal path from the rail to a row leaves the map for a
 *  frame and would close it under the cursor (the outline rail's number). */
const CLOSE_DELAY_MS = 140;

/** A click the keyboard made (Enter / Space on a button): no pointer, detail 0.
 *  Only a keyboard user is handed focus after a close; a mouse click that focused
 *  a row (Chromium does, WebKit does not) must not leave the rail holding focus,
 *  where Space would open the list instead of scrolling the timeline. */
const byKeyboard = (e: { detail: number }) => e.detail === 0;

/** Focus without letting the browser scroll anything: focus() scrolls every
 *  scroller up the chain to reveal its target, the timeline included, and the
 *  reading position must not move for a focus in the map. A row is kept in view
 *  inside the map's own list by hand instead. */
function focusInPlace(el: HTMLElement | null | undefined): void {
  if (!el) return;
  el.focus({ preventScroll: true });
  const box = el.closest<HTMLElement>('.thread-map-rows');
  if (!box) return;
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  if (r.top < b.top) box.scrollTop -= b.top - r.top;
  else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
}

/** A labelled row's height (`.thread-map-row`), and what the head, Back and
 *  paddings take of the map's height: rows that fit in the rest never scroll. */
const MAP_ROW_PX = 24;
const MAP_LIST_CHROME_PX = 64;

/** The height a map was last handed: where the next one starts. */
let lastHeight = Infinity;

/**
 * The timeline's visible height (inside its paddings), measured HERE rather than
 * by the timeline: it changes on every push and pop (a page's header and
 * padding differ from the root's), and state held by the timeline would re-render
 * the whole transcript for it. Held by the map, only the map re-renders.
 *
 * `inside`: the map's own element, which the box is found from. A ref of the box's is not set yet
 * when the map mounts in the same commit as the box (React attaches a parent's ref after its
 * children's layout effects), as it does in a chat drawn with its messages from its first draw: the
 * map then never measured, and its rail showed one line and "+3" for four rows that fit.
 *
 * The height is the one the browser hands its observer once it has laid the frame out. Read in the
 * effect, it laid the page out inside the commit, once per chat a page switch draws
 * (tests/e2e/browser/home-to-org-commit-reads.ts). Until then a map starts from the last height any map
 * was handed, and the page's first one from Infinity: no limit is known, so it shows all its rows.
 */
export function useVisibleHeight(inside: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(lastHeight);
  const given = useRef(height);
  useLayoutEffect(() => {
    const el = inside.current?.closest<HTMLElement>('.session-history');
    if (!el) return undefined;
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => {
      const inner = entry!.contentRect.height;
      // A chat put out of sight is handed 0: its height stays what it was.
      if (inner <= 0) return;
      lastHeight = Math.max(120, Math.round(inner - 8));
      // The same height again is not set: React would keep that update, undrawn, until the map's next draw.
      if (lastHeight !== given.current) setHeight(given.current = lastHeight);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [inside]);
  return height;
}

/** Non-row tab stops (the rows use their encoded id). */
const STOP_LIST = 'head:list';
const STOP_TOGGLE = 'head:toggle';
const STOP_BACK = 'back';

/** What a row is called, for a tooltip and a screen reader. */
function rowName(row: TreeRow): string {
  if (row.kind === 'pin') return `Pinned passage: ${row.tooltip ?? row.title}`;
  if (row.kind === 'done-group' && row.disclosureDisabled) return `${row.title} (holds the page you are on)`;
  if (row.naming) return `${row.title} (naming)`;
  return row.title;
}

/** A row id as an attribute value: a question key holds a NUL (parent + NUL +
 *  passage), which CSS.escape turns into U+FFFD, so a selector built from the
 *  raw id never matches the element it names (the drawer encodes for its ids). */
export function rowDomId(id: string): string {
  return encodeURIComponent(id);
}

/** Depth only: a question has a number, not a colour. */
function rowStyle(depth: number): CSSProperties {
  return { '--map-depth': depth } as CSSProperties;
}

/**
 * The leading glyph: the question's NUMBER, the pin icon, or the done group's
 * chevron. A pending or draft question (no number yet) shows a plus. Rows and
 * marks take primitives and are memoized: every push and pop rebuilds the row
 * objects (a new current page), and without this every row and every glyph
 * re-rendered for a change that touches two or three of them.
 */
const Lead = memo(function Lead({ kind, number, expanded }: {
  kind: TreeRow['kind']; number: string | undefined; expanded: boolean;
}) {
  if (kind === 'pin') return <ThreadPinIcon size={11} className="thread-map-pin" />;
  if (kind === 'done-group') {
    return <span className="thread-map-fold" data-open={expanded ? 'true' : undefined}><DisclosureChevron open={expanded} /></span>;
  }
  if (kind === 'root') return <span className="thread-map-root-dot" aria-hidden="true" />;
  // A question being asked has no number yet: a plus in the badge's place (an
  // SVG, so a row's text is its title alone).
  if (kind === 'pending' || kind === 'draft') {
    return (
      <span className="thread-map-num thread-map-num--new" aria-hidden="true">
        <svg viewBox="0 0 10 10" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M5 1.5v7M1.5 5h7" /></svg>
      </span>
    );
  }
  return <span className="thread-map-num" aria-hidden="true">{number ?? ''}</span>;
});

export interface MapRowProps {
  id: string;
  stop: string;
  kind: TreeRow['kind'];
  status: TreeRow['status'];
  current: boolean;
  onPath: boolean;
  expanded: boolean;
  disabled: boolean;
  name: string;
  label: string;
  naming: boolean;
  depth: number;
  number: string | undefined;
  tabIndex: number;
  entry: boolean;
  unread: string | undefined;
  /** Room for the status WORD (else the glyph alone, the word as its tooltip). */
  wide: boolean;
  onFocusStop: (stop: string) => void;
  onClickRow: (id: string, byKey: boolean) => void;
}

/** One labelled row; also the Files tab's question rail (FileQuestionRail). */
export const MapRow = memo(function MapRow(r: MapRowProps) {
  return (
    <button
      type="button"
      className="thread-map-row"
      data-map-stop={r.stop}
      data-map-row={r.stop}
      {...(r.entry ? { 'data-map-entry': '' } : {})}
      data-kind={r.kind}
      data-status={r.status}
      data-current={r.current ? 'true' : undefined}
      data-on-path={r.onPath ? 'true' : undefined}
      tabIndex={r.tabIndex}
      aria-current={r.current ? 'page' : undefined}
      aria-expanded={r.kind === 'done-group' ? r.expanded : undefined}
      aria-disabled={r.disabled ? 'true' : undefined}
      aria-label={r.kind === 'pin' ? r.name : undefined}
      title={r.name}
      style={rowStyle(r.depth)}
      onFocus={() => r.onFocusStop(r.stop)}
      onClick={(e) => r.onClickRow(r.id, byKeyboard(e))}
    >
      <span className="thread-map-lead">
        <Lead kind={r.kind} number={r.number} expanded={r.expanded} />
      </span>
      <span className="thread-map-label">{r.label}</span>
      {r.naming && <span className="thread-naming">Naming…</span>}
      {r.kind === 'thread' && (
        <ThreadStatusWord
          status={r.status}
          unread={!!r.unread}
          compact={!r.wide}
          {...(r.unread ? { title: r.unread } : {})}
          className="thread-map-status"
        />
      )}
    </button>
  );
});

interface ListProps extends ThreadMapProps {
  /** Visible height of the timeline, px. */
  maxHeight: number;
  /** Rendered as the rail's overlay (its head offers `Keep the map open`). */
  overlay: boolean;
  /** A row was activated from the overlay: close it. `byKey`: Enter / Space. */
  onDone?: (byKey: boolean) => void;
  /** The head's hide / keep open button was pressed. */
  onToggleShape: (collapsed: boolean, byKey: boolean) => void;
  /** A row's × was pressed (the row's own button is `anchor`'s sibling). */
  onArchiveRow?: (key: string, anchor: HTMLElement) => void;
}

/** The same array while its strings are the same: a render of the list that
 *  changes no row's unread line leaves the memoized rows alone. */
function useSameStrings(next: Array<string | undefined>): Array<string | undefined> {
  const kept = useRef(next);
  const prev = kept.current;
  if (prev.length !== next.length || prev.some((v, i) => v !== next[i])) kept.current = next;
  return kept.current;
}

interface MapRowsProps {
  rows: TreeRow[];
  onPath: ReadonlySet<string>;
  tabStop: string;
  overlay: boolean;
  wide: boolean;
  /** Per row, in order: its unread tooltip, when it has an unread answer. */
  unread: ReadonlyArray<string | undefined>;
  archivable: boolean;
  onFocusStop: (stop: string) => void;
  onClickRow: (id: string, byKey: boolean) => void;
  onArchive: (id: string, el: HTMLElement, byKey: boolean) => void;
}

/**
 * The rows, memoized apart from the list's head: the list renders again for
 * the box's height, its cursor and its head's counts, none of which changes a
 * row. A push or pop renders it once for the new current row (C38: every render
 * of 48 rows built some 150 elements, three times a push).
 */
const MapRows = memo(function MapRows(r: MapRowsProps) {
  return (
    <>
      {r.rows.map((row, i) => {
        const stop = rowDomId(row.id);
        const mapRow = (
          <MapRow
            key={row.id}
            id={row.id}
            stop={stop}
            kind={row.kind}
            status={row.status}
            current={row.current}
            onPath={r.onPath.has(row.id)}
            expanded={row.expanded}
            disabled={row.kind === 'done-group' && row.disclosureDisabled}
            name={rowName(row)}
            label={row.title}
            naming={!!row.naming}
            depth={row.depth}
            number={row.number}
            tabIndex={stop === r.tabStop && !r.overlay ? 0 : -1}
            entry={stop === r.tabStop}
            unread={r.unread[i]}
            wide={r.wide}
            onFocusStop={r.onFocusStop}
            onClickRow={r.onClickRow}
          />
        );
        if (!r.archivable || row.kind !== 'thread' || row.status === 'resolved') return mapRow;
        return (
          <div key={row.id} className="thread-map-item">
            {mapRow}
            <MapArchiveButton id={row.id} stop={stop} title={row.title} onPress={r.onArchive} />
          </div>
        );
      })}
    </>
  );
});

/** The labelled tree: head (title, count, list, hide/keep open), rows, Back. */
function MapList(p: ListProps) {
  const { rows } = p;
  const listRef = useRef<HTMLDivElement>(null);
  const onPath = useMemo(() => onPathIds(rows), [rows]);
  const currentId = rows.find((r) => r.current)?.id;
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  // A move to another page puts the tab stop back on the page you are on.
  useLayoutEffect(() => { setCursor(undefined); }, [currentId]);

  const showToggle = !p.overlay || p.roomy;
  // The status word needs room beside a title: below this width the glyph
  // stands alone and the word is its tooltip.
  const wide = p.overlay || p.panelWidth >= 220;
  const stops = useMemo(() => [
    STOP_LIST, ...(showToggle ? [STOP_TOGGLE] : []), ...rows.map((r) => rowDomId(r.id)), ...(p.canGoBack ? [STOP_BACK] : []),
  ], [showToggle, rows, p.canGoBack]);
  // The one tab stop: where focus last sat, else the current page, else the first
  // row. In the rail's list the rail itself is the map's tab stop (ArrowDown
  // enters the list on this row), so Tab never stops twice in one map.
  const tabStop = (cursor && stops.includes(cursor) ? cursor : undefined)
    ?? (currentId ? rowDomId(currentId) : undefined) ?? (rows[0] ? rowDomId(rows[0].id) : STOP_LIST);
  const tabIndexOf = (stop: string) => (stop === tabStop && !p.overlay ? 0 : -1);
  const entryOf = (stop: string) => (stop === tabStop ? { 'data-map-entry': '' } : {});

  // Keep the current row in view inside the map (never scrollIntoView: that
  // would also scroll the timeline and the home columns around it). A push or
  // pop re-lays the whole timeline out, so this reads layout only when the list
  // can overflow at all, and a frame after the commit rather than inside it,
  // where the read would force that layout early and the landing's own writes
  // would force it again. The box height is a dependency too: a page with a
  // stack header is shorter than the root, so a row in view can fall out of it.
  useEffect(() => {
    if (!currentId || rows.length * MAP_ROW_PX <= p.maxHeight - MAP_LIST_CHROME_PX) return undefined;
    const raf = requestAnimationFrame(() => {
      const box = listRef.current;
      const el = box?.querySelector<HTMLElement>(`[data-map-stop="${CSS.escape(rowDomId(currentId))}"]`);
      if (!box || !el) return;
      const r = el.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      if (r.top < b.top) box.scrollTop -= b.top - r.top;
      else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
    });
    return () => cancelAnimationFrame(raf);
  }, [currentId, p.maxHeight, rows.length]);

  const onKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    const root = e.currentTarget;
    const active = document.activeElement as HTMLElement | null;
    // ArrowRight on a question row reaches its ×, ArrowLeft goes back.
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const item = active?.closest('.thread-map-item');
      const to = item?.querySelector<HTMLElement>(e.key === 'ArrowRight' ? '.thread-map-archive' : '.thread-map-row');
      if (!to || to === active) return;
      e.preventDefault();
      e.stopPropagation();
      focusInPlace(to);
      return;
    }
    const els = Array.from(root.querySelectorAll<HTMLElement>('[data-map-stop]'));
    const at = active?.dataset?.mapStop ?? active?.dataset?.mapArchive;
    const rowEls = els.filter((el) => el.dataset.mapRow !== undefined);
    const pool = e.key === 'Home' || e.key === 'End' ? rowEls : els;
    const next = mapStep(pool.map((el) => el.dataset.mapStop ?? ''), at, e.key);
    if (next === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    setCursor(next);
    focusInPlace(pool.find((el) => el.dataset.mapStop === next));
  }, []);

  // Row handlers read the latest props through a ref, so the memoized rows keep
  // one stable pair of callbacks across renders.
  const live = useRef({ p, byId: new Map<string, TreeRow>() });
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  live.current = { p, byId };
  const onFocusStop = useCallback((stop: string) => setCursor(stop), []);
  const onClickRow = useCallback((id: string, byKey: boolean) => {
    const { p: props, byId: rowsById } = live.current;
    const row = rowsById.get(id);
    if (!row || (row.kind === 'done-group' && row.disclosureDisabled)) return;
    if (row.kind !== 'done-group') props.onDone?.(byKey);
    props.onActivate(row);
  }, []);
  // The row leaves the open list once archived: a keyboard user's focus moves to
  // the row after it (else the one before), never to <body>.
  const onArchive = useCallback((id: string, el: HTMLElement, byKey: boolean) => {
    const { p: props, byId: rowsById } = live.current;
    const row = rowsById.get(id);
    const item = el.closest<HTMLElement>('.thread-map-item');
    if (!row || !item || !props.onArchiveRow) return;
    if (byKey) {
      const near = (item.nextElementSibling ?? item.previousElementSibling) as HTMLElement | null;
      const to = near?.matches('[data-map-row]') ? near : near?.querySelector<HTMLElement>('[data-map-row]');
      if (to) { setCursor(to.dataset.mapStop); focusInPlace(to); }
    }
    props.onArchiveRow(row.key, item);
  }, []);

  const unreadTitle = (row: TreeRow): string | undefined => (
    row.kind === 'thread' && p.unreadKeys.has(row.key)
      ? answeredAgo(p.answeredAt.get(row.key), Date.now()) ?? 'New answer'
      : undefined
  );
  const unread = useSameStrings(rows.map(unreadTitle));

  return (
    <div className="thread-map-list" onKeyDown={onKeyDown}>
      <div className="thread-map-head" data-fit-header="">
        <span className="thread-map-title" data-fit-title="">Questions</span>
        <span className="thread-map-count" data-fit-sub=""
          data-all-done={p.counts.open === 0 ? 'true' : undefined}>{toggleLabel(p.counts)}</span>
        <span className="thread-map-head-actions" data-fit-actions="">
          <button type="button" className="btn btn-icon btn-sm thread-map-icon" title="Open the question list" aria-label="Open the question list"
            data-map-stop={STOP_LIST} {...entryOf(STOP_LIST)} tabIndex={tabIndexOf(STOP_LIST)} onFocus={() => setCursor(STOP_LIST)}
            onClick={(e) => { p.onDone?.(byKeyboard(e)); p.onOpenList(); }}>
            <ThreadListIcon size={13} />
          </button>
          {showToggle && (p.overlay ? (
            <button type="button" className="btn btn-icon btn-sm thread-map-icon thread-map-keep" title="Keep the map open" aria-label="Keep the map open"
              data-map-stop={STOP_TOGGLE} {...entryOf(STOP_TOGGLE)} tabIndex={tabIndexOf(STOP_TOGGLE)} onFocus={() => setCursor(STOP_TOGGLE)}
              onClick={(e) => p.onToggleShape(false, byKeyboard(e))}>
              {ICON_CHEVRON_RIGHT}
            </button>
          ) : (
            <button type="button" className="btn btn-icon btn-sm thread-map-icon thread-map-hide" title="Hide the map" aria-label="Hide the map"
              data-map-stop={STOP_TOGGLE} {...entryOf(STOP_TOGGLE)} tabIndex={tabIndexOf(STOP_TOGGLE)} onFocus={() => setCursor(STOP_TOGGLE)}
              onClick={(e) => p.onToggleShape(true, byKeyboard(e))}>
              {ICON_CHEVRON_LEFT}
            </button>
          ))}
        </span>
      </div>
      <div className="thread-map-rows" ref={listRef}>
        <MapRows
          rows={rows}
          onPath={onPath}
          tabStop={tabStop}
          overlay={p.overlay}
          wide={wide}
          unread={unread}
          archivable={!!p.onArchiveRow}
          onFocusStop={onFocusStop}
          onClickRow={onClickRow}
          onArchive={onArchive}
        />
      </div>
      {p.canGoBack && (
        <button type="button" className="jump-back-row thread-map-back" data-map-stop={STOP_BACK} {...entryOf(STOP_BACK)} tabIndex={tabIndexOf(STOP_BACK)}
          onFocus={() => setCursor(STOP_BACK)} onClick={(e) => { p.onDone?.(byKeyboard(e)); p.onBack(); }}>
          <span className="wn-dir-mark is-lead" aria-hidden="true">{ICON_CHEVRON_LEFT}</span>Back to where I was
        </button>
      )}
    </div>
  );
}

export const ThreadMap = memo(function ThreadMap(p: ThreadMapProps) {
  const { shape, rows } = p;
  const navRef = useRef<HTMLElement>(null);
  const maxHeight = useVisibleHeight(navRef);
  const overlay = mapOverlayWidth(p.boxWidth);
  const sliverRoom = useSliverRoomStyle();
  const style = {
    ...sliverRoom,
    ['--thread-map-overlay-min' as string]: `${overlay.min}px`,
    ['--thread-map-overlay-max' as string]: `${overlay.max}px`,
  } as CSSProperties;
  // On the boxes that read it, not on the map: it changes with every push and pop (C38).
  const tall = Number.isFinite(maxHeight) ? { ['--thread-map-maxh' as string]: `${maxHeight}px` } as CSSProperties : undefined;
  const [open, setOpen] = useState(false);
  // Read by the close-out timer, which is older than the confirm state it guards.
  const confirming = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const show = useCallback(() => { clearTimeout(closeTimer.current); setOpen(true); }, []);
  const hide = useCallback(() => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => { if (!confirming.current) setOpen(false); }, CLOSE_DELAY_MS);
  }, []);
  const closeNow = useCallback(() => { clearTimeout(closeTimer.current); setOpen(false); }, []);
  // A follow-ups confirm holds the rail's list open (its rows anchor it); once
  // answered, the list closes the usual way unless the pointer comes back.
  const arch = useMapArchive(p.archive, confirming, hide);
  const archiveRow = p.archive ? arch.request : undefined;
  const railRef = useRef<HTMLButtonElement>(null);
  const focusInside = () => !!navRef.current?.contains(document.activeElement);

  // Focus handed to the rail by a close, without scrolling the page (a focus
  // never opens the list: only a click does).
  const focusRailQuietly = useCallback(() => {
    const rail = railRef.current;
    if (!rail || document.activeElement === rail) return;
    focusInPlace(rail);
  }, []);

  // A shape change (resize, hide / keep open) starts closed; when the button
  // that caused it held focus, focus lands on the control that undoes it.
  const refocusAfterShape = useRef(false);
  const toggleShape = useCallback((collapsed: boolean, byKey: boolean) => {
    refocusAfterShape.current = byKey && focusInside();
    p.onCollapse(collapsed);
  }, [p]);
  useLayoutEffect(() => {
    closeNow();
    if (!refocusAfterShape.current) return;
    refocusAfterShape.current = false;
    if (shape === 'rail') focusRailQuietly();
    else focusInPlace(navRef.current?.querySelector<HTMLElement>('.thread-map-hide'));
  }, [shape, closeNow, focusRailQuietly]);

  // A row (or Back, or the list button) chosen in the rail's list closes it;
  // a keyboard user's focus goes back to the rail.
  const doneFromOverlay = useCallback((byKey: boolean) => {
    const refocus = byKey && focusInside();
    closeNow();
    if (refocus) focusRailQuietly();
  }, [closeNow, focusRailQuietly]);

  // A tap opened it (no pointer to leave with): a press anywhere else closes it.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (confirming.current) return;
      if (e.target instanceof Node && navRef.current?.contains(e.target)) return;
      closeNow();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open, closeNow]);

  if (shape === 'panel') {
    return (
      <nav ref={navRef} className="thread-map" data-shape="panel" aria-label="Questions map" style={style}>
        <div className="thread-map-body" style={tall}><MapList {...p} maxHeight={maxHeight} overlay={false} onToggleShape={toggleShape} onArchiveRow={archiveRow} /></div>
        {arch.confirm}
      </nav>
    );
  }

  // ArrowDown on the rail goes into its list, on the row that holds the tab stop.
  const enterList = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowDown') return;
    e.preventDefault();
    show();
    const nav = e.currentTarget.closest('.thread-map');
    requestAnimationFrame(() => focusInPlace(nav?.querySelector<HTMLElement>('.thread-map-overlay [data-map-entry]')));
  };
  const room = Math.max(0, maxHeight - 12);
  const { marks, more } = railMarks(rows, room);
  return (
    <nav
      ref={navRef}
      className={`thread-map${open ? ' is-open' : ''}`}
      data-shape="rail"
      aria-label="Questions map"
      style={style}
      // The list opens on a click only, so a pointer passing over the rail never
      // covers the text. Leaving it with the pointer or the focus closes it;
      // coming back before the close-out keeps an open list. Focus moving inside
      // it (rail to row, row to row) is not leaving: focusout bubbles.
      onMouseEnter={() => { if (open) clearTimeout(closeTimer.current); }}
      onMouseLeave={hide}
      onFocus={() => { if (open) clearTimeout(closeTimer.current); }}
      onBlur={(e) => { if (!navRef.current?.contains(e.relatedTarget as Node | null)) hide(); }}
      onKeyDown={(e) => {
        // Esc closes the list first; the page's own Esc (pop) waits for the next one.
        if (e.key !== 'Escape' || !open) return;
        e.preventDefault();
        e.stopPropagation();
        doneFromOverlay(true);
      }}
    >
      <div className="thread-map-body" style={tall}>
        <button
          ref={railRef}
          type="button"
          className="thread-map-rail"
          // Explicit: WebKit (the Mac app) leaves a bare <button> out of the Tab
          // order, and the rail is the map's one tab stop in this shape.
          tabIndex={0}
          aria-expanded={open}
          aria-label={`Questions map: ${pluralQuestions(p.counts.all)}`}
          // Opens only: the list covers the rail, so a toggle here could only
          // ever close it under the same press.
          onClick={show}
          onKeyDown={enterList}
        >
          {/* One thin line per row (the Claude-style minimap): the main conversation
              a longer one, a question a short one stepped in by depth, a pending
              question dashed, a pin a hairline. The current row's line is dark. The
              numbers live in the list, which is one hover away. */}
          {marks.map((row) => (
            <span
              key={row.id}
              className="thread-map-mark"
              data-kind={row.kind}
              data-status={row.status}
              data-current={row.current ? 'true' : undefined}
              data-unread={row.kind === 'thread' && p.unreadKeys.has(row.key) ? 'true' : undefined}
              style={rowStyle(row.depth)}
            >
              <span className="thread-map-tick" aria-hidden="true" />
            </span>
          ))}
          {more > 0 && <span className="thread-map-mark thread-map-mark--more">+{more}</span>}
        </button>
      </div>
      {open && (
        <div className="thread-map-overlay" style={tall}>
          <MapList {...p} maxHeight={maxHeight} overlay onDone={doneFromOverlay} onToggleShape={toggleShape} onArchiveRow={archiveRow} />
        </div>
      )}
      {arch.confirm}
    </nav>
  );
});
