import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { useSetOnChange } from '@/hooks/useSetOnChange';
import { useThreadMapCollapsed } from '@/hooks/useThreadMapCollapsed';
import {
  MAP_PANEL_MIN_BOX, mapHasContent, mapPanelWidth, mapRows, mapShapeFor, type MapRowsInput, type ThreadMapShape,
} from '@/utils/thread-map';
import { hadThreadMap, noteThreadMap } from '@/utils/thread-map-seen';
import type { TreeRow } from '@/utils/thread-tree-rows';

export interface ThreadMapLayout {
  rows: TreeRow[];
  /** The room the map has in the box. null: no map (no questions, or a timeline without a question store). */
  shape: ThreadMapShape | null;
  /** The map has something to show. False with a `shape`: its room is kept for the questions still to come. */
  drawn: boolean;
  /** The panel's width in px (the gutter pads by it). */
  panelWidth: number;
  /** The scroll box's width in px. */
  boxWidth: number;
  /** The box could hold the panel. */
  roomy: boolean;
  setCollapsed: (collapsed: boolean) => void;
  /**
   * Bring the gutter to the box's width NOW, before a landing measures the page.
   * The width is state, fed by a ResizeObserver one render late; a commit that
   * also resizes the box (the split's left half closing on a pop to the root)
   * would otherwise land the passage under the old gutter, and the gutter that
   * follows rewraps every row and moves it (C4: 22px in the full-screen sheet).
   */
  settle: () => void;
}

/** What the map's room is decided by while the map itself cannot be drawn. */
export interface MapChat {
  id: string;
  /** It had a map when it was loaded last, and its questions are not here yet. */
  toCome: boolean;
  /** The rows a load brings are here (not the older ones, which come when he asks). */
  rowsIn: boolean;
  /** One of its questions is among the rows the next load brings: loaded anew now, it draws a map. */
  inNextLoad: boolean;
}

const NO_ROWS: TreeRow[] = [];

/** The scroll box's gutter as the map sets it: the attribute + the panel width. */
function applyGutter(el: HTMLElement, shape: ThreadMapShape | null, width: number): void {
  if (shape) el.dataset.threadMap = shape; else delete el.dataset.threadMap;
  if (shape === 'panel') el.style.setProperty('--thread-map-w', `${width}px`);
  else el.style.removeProperty('--thread-map-w');
}

/** The first message row showing at the top of the box, and its offset there. */
function topRow(el: HTMLElement): { row: HTMLElement; top: number } | null {
  const viewTop = el.getBoundingClientRect().top + (parseFloat(getComputedStyle(el).paddingTop) || 0);
  for (const row of el.querySelectorAll<HTMLElement>('[data-message-id]')) {
    const r = row.getBoundingClientRect();
    if (r.bottom > viewTop) return { row, top: r.top };
  }
  return null;
}

/**
 * Rows and shape of the question map for one timeline. The box is measured in a
 * layout effect (before paint, so the first frame already has the right shape)
 * and on every resize. `offsetWidth` rather than clientWidth: the gutter this
 * map adds can bring a scrollbar in, and a scrollbar-sensitive width would flip
 * the shape back and forth across the threshold.
 *
 * A shape change moves the text column by the gutter's width, which reflows
 * every message; the scroll box has no native scroll anchoring, so the passage
 * you were reading is held in place here (C26), unless the timeline follows its
 * bottom, where it stays at the bottom.
 */
export function useThreadMapLayout(
  containerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  input: MapRowsInput,
  isFollowingBottom?: () => boolean,
  chat?: MapChat,
  /** Keeps the reader where he is as the gutter changes: runs `write`, which keeps the top row, unless it kept his line itself. */
  keep: (write: () => void) => void = (write) => write(),
): ThreadMapLayout {
  const [collapsed, setCollapsed] = useThreadMapCollapsed();
  const { tree, index, pins, live, pending, drafts, currentKey, doneGroupsOpen } = input;
  const rows = useMemo(
    () => (enabled ? mapRows({ tree, index, pins, live, pending, drafts, currentKey, doneGroupsOpen }) : NO_ROWS),
    [enabled, tree, index, pins, live, pending, drafts, currentKey, doneGroupsOpen],
  );
  const drawn = enabled && mapHasContent(rows);
  // The text is wrapped as it will be beside the map from the chat's first draw (utils/thread-map-seen.ts).
  // Kept until the chat is loaded, and no longer: what it shows then is what it shows until he asks for more of it.
  const loaded = !chat || (!chat.toCome && chat.rowsIn);
  const visible = drawn || (enabled && !!chat && !loaded && (chat.toCome || hadThreadMap(chat.id)));
  const noted = chat && enabled && loaded ? chat.id : undefined;
  const nextTime = drawn && !!chat?.inNextLoad;
  useEffect(() => { if (noted) noteThreadMap(noted, nextTime); }, [noted, nextTime]);

  // Width only: the height changes on every push and pop, and state here
  // re-renders the whole timeline (the map measures its own height).
  // Every observer starts by telling the size it finds, which the measure above it has just set.
  const [width, setWidth] = useSetOnChange(0);
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!visible || !el) return;
    const measure = () => setWidth(el.offsetWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef, visible]);

  // Unmeasured (width 0) reads as the rail: a rail never reserves a gutter, so
  // the first frame cannot flash a padding it then takes back.
  const shape = visible ? mapShapeFor(width, collapsed) : null;
  const panelWidth = mapPanelWidth(width);
  const now = useRef({ visible, collapsed, width });
  now.current = { visible, collapsed, width };

  // Hold the reading position across a gutter change. The new gutter is already
  // in the DOM here, so the old one is put back for one measure, then removed.
  const last = useRef<{ shape: ThreadMapShape | null; width: number; measured: boolean }>({ shape: null, width: 0, measured: false });
  const followRef = useRef(isFollowingBottom);
  followRef.current = isFollowingBottom;
  const keepRef = useRef(keep);
  keepRef.current = keep;
  useLayoutEffect(() => {
    const prev = last.current;
    last.current = { shape, width: panelWidth, measured: width > 0 };
    const el = containerRef.current;
    const gutterMoved = prev.shape !== shape || (shape === 'panel' && prev.width !== panelWidth);
    // The first map in a session (null to a shape) is the first Ask's own
    // landing, which places the page itself (C23); the first measure (the
    // unmeasured rail to the real shape) lands before the first paint, under
    // the timeline's own opening scroll.
    if (!el || !gutterMoved || prev.shape === null || shape === null || !prev.measured) return;
    // A hidden timeline (a team tab shows instead) has nothing to hold.
    if (el.clientHeight === 0) return;
    if (followRef.current?.()) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    applyGutter(el, prev.shape, prev.width);
    const before = topRow(el);
    applyGutter(el, shape, panelWidth);
    if (!before) return;
    keepRef.current(() => {
      const after = before.row.getBoundingClientRect().top;
      if (Math.abs(after - before.top) >= 1) el.scrollTop += after - before.top;
    });
  }, [containerRef, shape, panelWidth, width]);

  // The gutter the next render will set, put in the DOM at once and recorded as
  // what the DOM holds, so the hold above sees no move when that render comes.
  const settle = useCallback(() => {
    const el = containerRef.current;
    const cur = now.current;
    if (!el || !cur.visible) return;
    const w = el.offsetWidth;
    if (w === cur.width || w === 0) return;
    const nextShape = mapShapeFor(w, cur.collapsed);
    const nextWidth = mapPanelWidth(w);
    applyGutter(el, nextShape, nextWidth);
    last.current = { shape: nextShape, width: nextWidth, measured: true };
    now.current = { ...cur, width: w };
    setWidth(w);
  }, [containerRef]);

  return {
    rows,
    shape,
    drawn,
    panelWidth,
    boxWidth: width,
    roomy: width >= MAP_PANEL_MIN_BOX,
    setCollapsed,
    settle,
  };
}
