/**
 * FilterBar: the filter row right above the home task list (`.fb-row`, spec 6.4),
 * under the toolbar, the tier heading and the tab bar. One chip per non-default
 * dimension (body opens the chip menu, x removes), `Clear`, and the right-aligned
 * count. Rendered only while there is something to say: a chip, a view name with
 * the tab bar hidden, or search mode. Opening the Display menu adds nothing: the
 * menu hangs from its button, and the bars above the list stay where they are
 * (2026-10-04: a two-line placeholder row floated over the Focus heading and the
 * tab bar while the menu was open).
 *
 * Layout promises: at most three chip lines (four in a narrow panel), the rest
 * behind a `+N` chip (FilterOverflowMenu); the first visible list row keeps its
 * screen position when the row mounts or unmounts (scrollTop compensation, C41);
 * removing the last chip with the pointer keeps the row's height until the
 * pointer leaves it (G30), so a quick second click never lands on a list row
 * that moved up.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RouteShownContext } from '@/contexts/RouteShownContext';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import '@/styles/filter-bar-row.css';
import type { FilterBarController, FilterChip, FilterDim } from './filter-bar-types';
import { FilterChipMenu } from './FilterChipMenu';
import { filterCountText } from './FilterMenu';
import { FilterChipView, FilterOverflowMenu, type RemoveHow } from './FilterOverflowMenu';
import { useFilterWriter } from './FilterValueList';
import { foundThreadsLabel, foundThreadsWords } from './thread-search-hits';

export const ROW_COLLAPSE_MS = 120;

export interface FilterBarProps {
  controller: FilterBarController;
}

/** Number of wrapped lines among a flex-wrap box's children (centers clustered). */
export function countLines(box: HTMLElement): number {
  const centers = Array.from(box.children)
    .map((el) => (el as HTMLElement).offsetTop + (el as HTMLElement).offsetHeight / 2)
    .sort((a, b) => a - b);
  let lines = 0;
  let last = -Infinity;
  for (const y of centers) {
    if (y - last > 10) { lines += 1; last = y; }
  }
  return lines;
}

/** Two children of the flex-wrap box sit on one wrapped line (their centers within 10 px, as countLines). */
function sameLine(a: HTMLElement, b: HTMLElement): boolean {
  return Math.abs(a.offsetTop + a.offsetHeight / 2 - (b.offsetTop + b.offsetHeight / 2)) <= 10;
}

/** Where focus goes after a removal (6.4): next chip's x, previous chip's x, the Display button. */
function focusAfterRemoval(c: FilterBarController, order: (FilterDim | undefined)[]): void {
  for (const dim of order) {
    if (!dim) continue;
    const x = document.querySelector<HTMLElement>(
      `.fb-row .fb-chip[data-chip-dim="${dim}"] .fb-chip-x, .fb-overflow-menu .fb-chip[data-chip-dim="${dim}"] .fb-chip-x`,
    );
    if (x) { x.focus({ preventScroll: true }); return; }
  }
  c.buttonRef.current?.focus({ preventScroll: true });
}

/** The element that actually scrolls the list: the controller's box, or the list inside it. */
export function listScroller(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null;
  if (root.scrollHeight > root.clientHeight + 1) return root;
  const inner = root.querySelector<HTMLElement>('.todo-panel-list');
  return inner && inner.scrollHeight > inner.clientHeight + 1 ? inner : root;
}

interface ChipMenuState {
  dim: FilterDim;
  anchor: HTMLElement;
}

export function FilterBar({ controller: c }: FilterBarProps) {
  const routeShown = useContext(RouteShownContext) !== false;
  const chips = c.chips;
  const w = useFilterWriter(c);
  const [chipMenu, setChipMenu] = useState<ChipMenuState | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [linger, setLinger] = useState(false);
  // A pointer removal holds the row's height until the pointer leaves it, so the
  // next x never moves up under the cursor (F03, G30).
  const [holdHeight, setHoldHeight] = useState<number | null>(null);
  const [collapsing, setCollapsing] = useState(false);
  const [fit, setFit] = useState(Infinity);
  const [width, setWidth] = useState(0);
  const chipsRef = useRef<HTMLDivElement>(null);
  const plusRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<(FilterDim | undefined)[] | null>(null);
  const collapseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const visible = chips.length > 0 || c.viewItem !== null || c.search.active || linger;

  // Any chip (from anywhere) ends a pending pointer-removal hold of an empty row.
  useEffect(() => {
    if (chips.length > 0 && linger) { setLinger(false); setCollapsing(false); }
  }, [chips.length, linger]);
  // A write from outside the row (popover, footer, search) releases a held height.
  const chipKey = chips.map((ch) => ch.dim).join('|');
  const heldKey = useRef<string | null>(null);
  useEffect(() => {
    if (holdHeight !== null && heldKey.current !== null && heldKey.current !== chipKey && !linger) setHoldHeight(null);
  }, [chipKey, holdHeight, linger]);
  useEffect(() => () => { if (collapseTimer.current) clearTimeout(collapseTimer.current); }, []);

  const setChipMenuOpen = c.setChipMenuOpen;
  useEffect(() => { setChipMenuOpen?.(chipMenu !== null); }, [chipMenu, setChipMenuOpen]);
  useEffect(() => () => setChipMenuOpen?.(false), [setChipMenuOpen]);

  // Close a chip menu whose chip went away.
  useEffect(() => {
    if (chipMenu && !chips.some((ch) => ch.dim === chipMenu.dim)) setChipMenu(null);
  }, [chips, chipMenu]);

  // Track the CHIP BOX's width (not the row's): the count beside it changes
  // width too ("Loading completed tasks" -> "37 tasks"), and the fit must follow.
  useEffect(() => {
    const el = chipsRef.current;
    if (!routeShown || !visible || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => setWidth(Math.round(entries[0]?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [visible, routeShown]);

  // Shrink `fit` until the box wraps into at most `maxLines` lines (F02: the row
  // wraps the whole set and overflows only when space is really gone). The menu
  // hangs from the Display button, not from this row, so the row growing under an
  // open menu moves no menu row (C47).
  // Once the fit settles: close an overflow that has nothing left to hold, and
  // move focus after a removal (never on a refit frame, which draws every chip).
  const maxLines = width > 0 && width < 360 ? 4 : 3;
  const sig = `${maxLines}#${chips.map((ch) => `${ch.dim}=${ch.value}`).join('|')}#${width}#${c.search.active}#${c.viewItem?.label ?? ''}#${c.archiveLoading}#${c.count}`;
  const lastSig = useRef('');
  useLayoutEffect(() => {
    if (!routeShown) return;
    if (lastSig.current !== sig) {
      lastSig.current = sig;
      if (fit !== Infinity) { setFit(Infinity); return; }
    }
    const box = chipsRef.current;
    const shownNow = Math.min(fit, chips.length);
    if (box && shownNow > 0 && countLines(box) > maxLines) { setFit(shownNow - 1); return; }
    if (box && overflowOpen && shownNow >= chips.length) setOverflowOpen(false);
    const order = pendingFocus.current;
    pendingFocus.current = null;
    if (order) focusAfterRemoval(c, order);
  });
  const shown = Math.min(fit, chips.length);
  const visibleChips = chips.slice(0, shown);
  const hiddenChips = chips.slice(shown);
  // An open overflow keeps its anchor and its rows through a refit frame.
  const lastHidden = useRef<readonly FilterChip[]>([]);
  if (hiddenChips.length > 0) lastHidden.current = hiddenChips;
  const overflowChips = hiddenChips.length > 0 ? hiddenChips
    : overflowOpen ? chips.filter((ch) => lastHidden.current.some((h) => h.dim === ch.dim)) : [];
  const showPlus = hiddenChips.length > 0 || (overflowOpen && chips.length > 0);
  useEffect(() => {
    // Close only when nothing is left: a refit renders every chip for one frame.
    if (overflowOpen && chips.length === 0) setOverflowOpen(false);
  }, [overflowOpen, chips.length]);

  // The search's lead sentence gives way to the keys (Include completed, Threads): drawn only when
  // it shares their one line, else dropped whole and left to a screen reader (`is-dropped`), so the
  // keys never wrap under a lead alone on its row. Measured like the fit above: each new width or
  // set of words draws the lead once, then drops it before paint when it would not share the line.
  const threads = c.search.active ? c.search.threads ?? null : null;
  // Threads on: the list holds threads, so Include completed (a task filter) is not offered.
  const inc = c.search.active && !threads?.on ? c.search.includeComplete : null;
  // Where the search looks (every task, whatever the view), said the same while it runs and
  // after it ends: completed tasks join only through Include completed.
  const searchLead = threads?.on ? 'In all threads'
    : chips.length > 0 ? 'Search uses these filters'
    : c.search.lead ?? (inc?.on ? 'In all tasks' : 'In all open tasks');
  // "20+" when the search found more threads than the list shows (the toggle and the tail say it alike).
  const threadsCount = threads && threads.count !== null ? foundThreadsLabel(threads.count, !!threads.more) : null;
  const leadRef = useRef<HTMLSpanElement>(null);
  const [leadDropped, setLeadDropped] = useState(false);
  const leadSig = `${width}#${searchLead}#${inc ? inc.count : '-'}#${threads ? threadsCount ?? '' : '-'}`;
  const lastLeadSig = useRef('');
  useLayoutEffect(() => {
    if (!routeShown) return;
    if (lastLeadSig.current !== leadSig) {
      lastLeadSig.current = leadSig;
      if (leadDropped) { setLeadDropped(false); return; }
    }
    const lead = leadRef.current;
    if (!lead || leadDropped) return;
    const keys = Array.from(chipsRef.current?.querySelectorAll<HTMLElement>(':scope > [data-row-key]') ?? []);
    if (keys.some((k) => !sameLine(k, lead))) setLeadDropped(true);
  });

  // The row's in-flow height at the last commit shown (none before its first), and how much it
  // changed since (read in the effect below only).
  const inFlowHeight = useRef<number | null>(null);

  // C41: the list's first visible row keeps its screen place whenever the row's
  // in-flow height changes (the scroll box sits below it). The box that scrolls the list
  // is looked up only then, in this commit: the read of the row's height has laid the page
  // out already (or, as the row goes, the correction's own scroll read would), so it costs
  // nothing more. It used to be read in the render, where it made
  // the browser lay the page out mid-render on every draw of the bar (2026-11-16, task
  // 9bceb9f2: 150 ms of a boot task on a 4x slower CPU), then in an effect after every
  // commit, where it laid the whole page out before the frame did, once for every
  // task:updated push on Home (2026-12-14, the user's page weight:
  // tests/e2e/browser/home-task-push-reads.ts). The list's ref is a stable callback
  // (TodoPanel's setListScrollEl), so it is set here on every commit but the first, which
  // has no height to change from. Hidden, nothing is measured: a change made meanwhile is
  // corrected in the commit that shows it.
  // A list at its top stays at its top: there the first row IS the top, and
  // scrolling it by the row's height slid it under the stuck headings (2026-10-04:
  // "N Waiting hidden" revealed a pinned card that the Pinned heading covered).
  const rowShift = () => {
    const h = !visible ? 0 : c.rowRef.current?.offsetHeight ?? 0;
    const delta = inFlowHeight.current === null ? 0 : h - inFlowHeight.current;
    inFlowHeight.current = h;
    return delta;
  };
  useLayoutEffect(() => {
    const delta = routeShown ? rowShift() : 0;
    const el = Math.abs(delta) >= 1 ? listScroller(c.listScrollRef.current) : null;
    if (el && el.scrollTop > 0) { markProgrammaticScroll(el); el.scrollTop += delta; }
  });

  // Only a pointer removal from the row itself holds the row (the pointer is on
  // it and will leave it); removals from a portalled menu collapse at once.
  const remove = (chip: FilterChip, how: RemoveHow) => {
    const i = chips.findIndex((ch) => ch.dim === chip.dim);
    pendingFocus.current = [chips[i + 1]?.dim, chips[i - 1]?.dim];
    const fromRow = how === 'pointer' && !!c.rowRef.current?.matches(':hover');
    if (fromRow) {
      heldKey.current = chips.filter((ch) => ch.dim !== chip.dim).map((ch) => ch.dim).join('|');
      setHoldHeight(c.rowRef.current?.offsetHeight ?? null);
    } else setHoldHeight(null);
    setLinger(fromRow && chips.length === 1);
    w.write(chip.reset, 'chip-menu');
  };
  const clear = () => {
    setLinger(false);
    setHoldHeight(null);
    setCollapsing(false);
    c.clearAll();
    c.buttonRef.current?.focus({ preventScroll: true });
  };
  // The held row stays while the pointer is anywhere on the panel: it goes once the pointer
  // leaves the panel, so the list never slides up under a pointer resting on it, or once the
  // user moves on (a click elsewhere, done; a scroll, which moves the list anyway).
  const holdArea = () => c.rowRef.current?.closest('.todo-panel') ?? c.rowRef.current;
  const outsideHoldArea = (x: number, y: number) => {
    const r = holdArea()?.getBoundingClientRect();
    return !!r && (x < r.left || x > r.right || y < r.top || y > r.bottom);
  };
  const onRowPointerLeave = (e: { clientX: number; clientY: number }) => {
    if (outsideHoldArea(e.clientX, e.clientY)) onPointerLeave();
  };
  const onPointerLeave = () => {
    if (holdHeight !== null && !linger) { setHoldHeight(null); return; }
    if (!linger || collapsing) return;
    setCollapsing(true);
    collapseTimer.current = setTimeout(() => {
      collapseTimer.current = null;
      setLinger(false);
      setCollapsing(false);
      setHoldHeight(null);
    }, ROW_COLLAPSE_MS);
  };
  // WebKit can drop the row's pointerleave when the hovered x is removed under
  // the pointer, so a held row also watches where the pointer goes next (out of the panel).
  const leaveRef = useRef(onPointerLeave);
  leaveRef.current = onPointerLeave;
  const outsideRef = useRef(outsideHoldArea);
  outsideRef.current = outsideHoldArea;
  useEffect(() => {
    if (!routeShown || (!linger && holdHeight === null) || collapsing) return;
    const onMove = (e: PointerEvent) => {
      if (outsideRef.current(e.clientX, e.clientY)) leaveRef.current();
    };
    // After the click has landed, never between its press and release.
    const onClick = (e: MouseEvent) => {
      if (!(e.target instanceof Node && c.rowRef.current?.contains(e.target))) setTimeout(() => leaveRef.current(), 0);
    };
    const onWheel = () => leaveRef.current();
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('click', onClick, true);
    window.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('wheel', onWheel);
    };
  }, [linger, holdHeight, collapsing, c.rowRef, routeShown]);
  const openChipMenu = (dim: FilterDim, anchor: HTMLElement) =>
    setChipMenu((cur) => (cur?.dim === dim ? null : { dim, anchor }));
  const chipMenuAnchor = useMemo(() => ({ current: chipMenu?.anchor ?? null }), [chipMenu]);
  const menuChip = chipMenu ? chips.find((ch) => ch.dim === chipMenu.dim) : undefined;

  if (!visible) return null;
  const countText = c.archiveLoading ? 'Loading completed tasks' : c.count === null ? '' : filterCountText(c.count); // empty-state-ok: the row tail's count word
  const threadsCountText = threads?.on && threads.count !== null ? foundThreadsWords(threads.count, !!threads.more) : '';
  const rowStyle = holdHeight !== null ? { minHeight: holdHeight } : undefined;
  return (
    <div
      ref={c.rowRef}
      className={`fb-row${collapsing ? ' is-collapsing' : ''}${c.search.active ? ' is-search' : ''}`}
      role="toolbar"
      aria-label="Active filters"
      style={rowStyle}
      onPointerLeave={onRowPointerLeave}
    >
      <div ref={chipsRef} className="fb-row-chips">
        {c.search.active && (
          <span ref={leadRef} className={`fb-row-lead${leadDropped ? ' is-dropped' : ''}`}>{searchLead}</span>
        )}
        {inc && (
          // Include completed and Threads are one kind of key, the family's small on/off key.
          <button type="button" className="btn btn-round" data-row-key="" tabIndex={0} aria-pressed={inc.on} data-testid="fb-include-completed" onClick={inc.toggle}>
            <span>{`Include completed (${inc.count})`}</span>
          </button>
        )}
        {threads && (
          <button type="button" className="btn btn-round" data-row-key="" tabIndex={0} aria-pressed={threads.on} data-testid="fb-threads-toggle" onClick={threads.toggle}>
            <span>{threadsCount === null ? 'Threads' : `Threads (${threadsCount})`}</span>
          </button>
        )}
        {c.viewItem && (
          <button
            type="button"
            className="fb-view-item"
            tabIndex={0}
            aria-label={`View: ${c.viewItem.label}, change in Display`}
            title="Change the view in Display"
            onClick={c.openDisplay}
          >
            <span className="fb-chip-dim">{'View: '}</span>
            <span className="fb-chip-val">{c.viewItem.label}</span>
          </button>
        )}
        {visibleChips.map((chip) => (
          <FilterChipView
            key={chip.dim}
            chip={chip}
            menuOpen={chipMenu?.dim === chip.dim}
            onOpenMenu={(anchor) => openChipMenu(chip.dim, anchor)}
            onRemove={(how) => remove(chip, how)}
          />
        ))}
        {showPlus && (
          <button
            ref={plusRef}
            type="button"
            className="fb-chip fb-chip-plus"
            tabIndex={0}
            aria-label={`${hiddenChips.length} more filters`}
            aria-haspopup="dialog"
            aria-expanded={overflowOpen}
            onClick={() => setOverflowOpen((o) => !o)}
          >
            {`+${hiddenChips.length}`}
          </button>
        )}
        {chips.length === 0 && !c.search.active && !c.viewItem && (
          <span className="fb-row-empty">No filters{/* empty-state-ok: the chip box's placeholder, like an input's */}</span>
        )}
      </div>
      {/* The tail sits outside the chip box at the top right: the count, then Clear. Its
          width ("Loading completed tasks" to "6 tasks", Clear coming and going) never re-wraps
          the chips (C47), and Clear never sits alone on a line of its own. */}
      <span className="fb-row-tail">
        <span
          className="fb-count"
          data-testid="filter-count"
          aria-live="polite"
          aria-label={threads?.on ? threadsCountText || undefined : c.count !== null && !c.archiveLoading ? countText : undefined}
        >
          {/* The Threads filter on: the list holds threads, so the tail counts them. */}
          {threads?.on ? (threadsCount === null ? '' : (
            <>
              <span className="fb-count-num">{threadsCount}</span>
              <span className="fb-count-word">{threads.count === 1 && !threads.more ? ' thread' : ' threads'}</span>
            </>
          )) : c.archiveLoading || c.count === null ? countText : (
            <>
              <span className="fb-count-num">{c.count}</span>
              <span className="fb-count-word">{c.count === 1 ? ' task' : ' tasks'}</span>
            </>
          )}
        </span>
        {chips.length > 0 && (
          <button type="button" className="btn btn-link btn-sm fb-clear" tabIndex={0} aria-label="Clear all filters" onClick={clear}>
            Clear
          </button>
        )}
      </span>
      {overflowOpen && showPlus && (
        <FilterOverflowMenu
          anchorRef={plusRef}
          chips={overflowChips}
          chipMenuDim={chipMenu?.dim ?? null}
          onOpenChipMenu={openChipMenu}
          onRemove={(chip) => remove(chip, 'keyboard')}
          onClose={() => setOverflowOpen(false)}
        />
      )}
      {chipMenu && menuChip && (
        <FilterChipMenu
          controller={c}
          dim={chipMenu.dim}
          anchorRef={chipMenuAnchor}
          onClose={() => setChipMenu(null)}
          onRemove={() => remove(menuChip, 'keyboard')}
        />
      )}
    </div>
  );
}
