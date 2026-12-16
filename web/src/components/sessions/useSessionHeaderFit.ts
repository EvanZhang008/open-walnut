/**
 * Measures the tool row of a session panel's header and decides what it shows
 * (session-header-fit.ts has the rules). Hidden items stay mounted with
 * `data-hidden="true"` (CSS hides them), so the menus that stand in for them
 * can proxy a click to the real element and read its live text.
 *
 * Natural widths are remembered per item and per form (full / short), measured
 * whenever that form is on screen, so the decision never reads the current
 * state: the composer controls row's rule against flicker.
 *
 * A row drawn again (an Org page visited again) starts from the fit it was left in
 * (kept-fit.ts, the store the composer's controls row uses), so it is not measured inside
 * the commit that draws it: that read laid the whole new page out before the frame's own
 * layout (2026-12-12, WebKit, the Org page's three panels: about 80 ms of each repeat visit).
 */
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { fitToolRow, type ToolItemKind, type ToolRowItem } from './session-header-fit';
import { frameLater } from '@/utils/frame-later';
import { keptFitKey, useKeptFit, type KeptFitHandle } from '@/components/common/kept-fit';

/** Mirrors `.session-meta-row-2-chips { gap }`, `.session-panel-window-controls { gap }`, `.session-meta-row-2 { gap }`. */
const CHIP_GAP = 6;
const WINDOW_GAP = 3;
const GROUP_GAP = 6;
/** The "..." chip before it has rendered once. */
const ASSUMED_MORE_WIDTH = 22;
/** Kept free of every decision: a row that fits to the last fraction of a pixel
 *  can still wrap (its containment) on a sub-pixel rounding, the Mac app zoomed
 *  most of all. Same idea as the composer row's DETAIL_FIT_SLACK. */
const FIT_SLACK = 1;

export interface ToolRowState {
  hidden: Set<string>;
  /** Items shown in their short form (`data-header-form="short"`: their `[data-fit-label]` words hidden). */
  short: Set<string>;
  /** What the row's "..." menu lists: hidden chips, then hidden window buttons. */
  inMore: string[];
}

const NO_TOOL_FIT: ToolRowState = { hidden: new Set(), short: new Set(), inMore: [] };

/** Priority (1 leaves last) and kind of every tool row item, by its `data-header-id`. */
export const TOOL_ITEMS: Record<string, { kind: ToolItemKind; priority: number; name: string; lastResort?: number }> = {
  // Plan is known only once the session record (or its plan) has loaded, so it may join
  // the row after first paint: it leaves before every host chip, so arriving it only takes
  // room nobody uses or joins the "..." menu, and never pushes a chip out from under a
  // click on its way (2026-10-11). A fact the user pinned still leaves first.
  plan: { kind: 'chip', priority: 6.2, name: 'Plan' },
  fork: { kind: 'chip', priority: 2, name: 'Fork' },
  changed: { kind: 'chip', priority: 3, name: 'Changed' },
  files: { kind: 'chip', priority: 4, name: 'Files' },
  terminal: { kind: 'chip', priority: 6, name: 'Terminal' },
  // Board is a lead's chip only, and like Plan it may join after first paint (when the
  // task list or the owner read lands): it leaves just before Terminal, so arriving it
  // never pushes Terminal into "..." (2026-10-26).
  board: { kind: 'chip', priority: 6.1, name: 'Board' },
  // Threads (the user's own requests to this task) joins once the task keeps threads; it was
  // drawn without a line here, so the fit never priced it and a narrow column cut it under the
  // window buttons (2026-11-21). It leaves after Terminal and Board, before Files.
  threads: { kind: 'chip', priority: 5, name: 'Threads' },
  // The App this session opened beside its chat (Drawing): a tab once opened, like Files
  // (2026-11-20, the user: "I want the draw actually open an like file tab kind of thing").
  // It joins only after the person opened it, and leaves before the host's own chips.
  app: { kind: 'chip', priority: 6.3, name: 'App' },
  // Threads only's search key (threads_search, ThreadsOnlyView): the page is the Threads view, so
  // its search is a tool of the page; it leaves with Threads' priority.
  search: { kind: 'chip', priority: 5, name: 'Search threads' },
  time: { kind: 'info', priority: 7, name: 'Last activity' },
  // Open in new tab is the kebab's Window row only (2026-11-19, the user: "open in new tab can
  // be added into drop down").
  // Minimize puts the panel on the taskbar. It stays at every width like Lock (2026-12-16, the
  // user: "is minimuze working i tried it i stil nowring": at his 1312 px window with three
  // panels it had folded into "..." on two of them, the chips kept and the key gone). Only in a
  // column too narrow for the fixed buttons and "..." does it yield, after Locate and Watch.
  minimize: { kind: 'fixed', priority: 0, name: 'Minimize to taskbar', lastResort: 3 },
  // Lock, Expand and Close stay at every width: a cramped column is the moment to
  // go full screen (the user: "at the very least keep close and expand",
  // 2026-10-03), and Lock is the one that keeps the panel there (2026-10-04).
  // Watch and Locate stay at every width too (2026-11-19, the user: "why locate task is not at
  // top right?"; of the label row's Watching pill: "放到上面").
  // Where even the fixed buttons and "..." do not fit (a 180 px column), Locate and then Watch go into
  // "..." rather than push it off the row (2026-11-24): the menu stays reachable.
  watch: { kind: 'fixed', priority: 0, name: 'Watch', lastResort: 2 },
  locate: { kind: 'fixed', priority: 0, name: 'Locate task', lastResort: 1 },
  lock: { kind: 'fixed', priority: 0, name: 'Lock panel' },
  expand: { kind: 'fixed', priority: 0, name: 'Expand' },
  close: { kind: 'fixed', priority: 0, name: 'Close' },
};

/** The prefix of a pinned plugin fact's id on the row (PinnedSessionFacts in SessionMetaFacts.tsx). */
export const SLOT_ID_PREFIX = 'slot:';

/**
 * Kind, priority and name of a row item. A plugin fact the user pinned to the header
 * is a chip that leaves before every chip of the host's own (priority past Terminal),
 * and is named by the slot's title, which the row carries as `data-header-name`.
 */
export function toolItemSpec(id: string, el?: HTMLElement | null): { kind: ToolItemKind; priority: number; name: string; lastResort?: number } | undefined {
  const own = TOOL_ITEMS[id];
  // The App chip is named by its App (Drawing), which the row carries like a slot's title.
  if (own) return el?.dataset.headerName ? { ...own, name: el.dataset.headerName } : own;
  if (!id.startsWith(SLOT_ID_PREFIX)) return undefined;
  return { kind: 'chip', priority: 6.5, name: el?.dataset.headerName || 'Plugin' };
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/** A tool row's fit as kept for the next time the row is drawn (kept-fit.ts): copies. */
interface KeptToolRow {
  hidden: string[];
  short: string[];
  inMore: string[];
  widths: Array<[string, number]>;
  shortWidths: Array<[string, number]>;
}

/**
 * The row's items as its fit depends on them, read without layout: what each item is (its id, its
 * name, its class, how many children it has) and the words of the items the fit hid, whose widths
 * cannot be read again while they are hidden. A shown item is measured again in the row's first
 * delivery, where its width costs nothing to read. Not the markup: the fit's own attributes
 * (`data-hidden`, `data-header-form`) are no part of it, and an id React makes per mount would never match.
 */
function rowAsDrawn(row: HTMLElement, hidden: ReadonlySet<string>): string {
  let items = '';
  for (const el of row.querySelectorAll<HTMLElement>('[data-header-id]')) {
    const id = el.dataset.headerId ?? '';
    items += `${id}\u0001${el.dataset.headerName ?? ''}\u0001${el.className}\u0001${el.childElementCount}\u0001${hidden.has(id) ? el.textContent ?? '' : ''}\u0000`;
  }
  return items;
}
const keptStateOf = (fit: ToolRowState | KeptToolRow, width: number, drawnAs: string) =>
  `${drawnAs}|${width}|${[...fit.hidden].join(',')}|${[...fit.short].join(',')}|${fit.inMore.join(',')}`;

/** How a row is drawn again from a kept fit (useObserved): whether it starts from it, and the step
 *  that confirms it (kept-fit.ts). */
interface KeptStart {
  start(row: HTMLElement): boolean;
  handle: Pick<KeptFitHandle<unknown>, 'checkKept'>;
}

/**
 * The tool row (`.session-meta-row-2`): which `[data-header-id]` items stay and
 * which go to the row's "..." menu. Pass the row's ref; the hook
 * finds the items itself, so a chip the session does not offer (no Fork or Board
 * on a session known to have no task, no Terminal on a host without SSH)
 * simply is not there. One that waits for the session record is there from the
 * first frame, disabled; one kept as a spacer (`data-header-spacer`) is an item
 * like the control it stands in for, so the row folds exactly as before.
 *
 * `sessionId` and `place` (the panel's place: its route, a column, an inset) key the fit kept for
 * the next time this row is drawn on this page (kept-fit.ts); without a session, nothing is kept.
 */
export function useToolRowFit(rowRef: RefObject<HTMLElement | null>, sessionId?: string, place?: string): ToolRowState {
  const keeper: KeptFitHandle<KeptToolRow> = useKeptFit<KeptToolRow>(keptFitKey('header-tools', sessionId, place));
  const was = sessionId ? keeper.was : undefined;
  // Made once: a kept fit's maps are copied as the row mounts, never on a later draw.
  const [widths] = useState(() => ({ current: new Map<string, number>(was?.shape.widths) }));
  const [shortWidths] = useState(() => ({ current: new Map<string, number>(was?.shape.shortWidths) }));
  const [state, setState] = useState<ToolRowState>(() => (was
    ? { hidden: new Set(was.shape.hidden), short: new Set(was.shape.short), inMore: [...was.shape.inMore] }
    : NO_TOOL_FIT));
  const current = useRef(state);
  current.current = state;

  /** The fit the row's room asks for now, or null when that is what it shows. */
  const measure = useCallback((): ToolRowState | null => {
    const row = rowRef.current;
    if (!row) return null;
    const items: ToolRowItem[] = [];
    // A width the fit only guessed (an item hidden before it was ever read): the fit is not kept.
    let guessed = false;
    for (const el of row.querySelectorAll<HTMLElement>('[data-header-id]')) {
      const id = el.dataset.headerId!;
      // A wrapper whose component rendered nothing (Fork with no fork draft, or no task) is not an item.
      if (el.childElementCount === 0 && !el.textContent?.trim()) continue;
      const spec = toolItemSpec(id, el);
      if (!spec) continue;
      // An item with words in `[data-fit-label]` has a short form without them; each form's width is
      // remembered while that form is on screen, and the short one is first read off the full one.
      const labels = [...el.querySelectorAll<HTMLElement>('[data-fit-label]')];
      if (el.dataset.hidden !== 'true') {
        const w = el.getBoundingClientRect().width;
        if (w > 0 && el.dataset.headerForm === 'short') shortWidths.current.set(id, w);
        else if (w > 0) {
          widths.current.set(id, w);
          if (labels.length > 0 && !shortWidths.current.has(id)) {
            shortWidths.current.set(id, w - labels.reduce((sum, l) => sum + l.getBoundingClientRect().width, 0));
          }
        }
      }
      if (!widths.current.has(id) || (labels.length > 0 && !shortWidths.current.has(id))) guessed = true;
      items.push({
        id, kind: spec.kind, priority: spec.priority, width: widths.current.get(id),
        ...(spec.lastResort != null ? { lastResort: spec.lastResort } : {}),
        ...(labels.length > 0 ? { shortWidth: shortWidths.current.get(id) } : {}),
      });
    }
    const more = row.querySelector<HTMLElement>('[data-header-more]');
    const moreWidth = more?.getBoundingClientRect().width || ASSUMED_MORE_WIDTH;
    const rowWidth = row.getBoundingClientRect().width;
    // A row with no width is not laid out (a hidden column, a collapsed panel):
    // keep the last decision rather than reset to "show everything".
    if (rowWidth <= 0) return null;
    const fit = fitToolRow(items, rowWidth - FIT_SLACK, {
      chipGap: CHIP_GAP, windowGap: WINDOW_GAP, groupGap: GROUP_GAP, moreWidth,
    });
    const hidden = [...fit.inMore, ...fit.dropped];
    const prev = current.current;
    const held = sameList([...prev.hidden], hidden) && sameList(prev.inMore, fit.inMore) && sameList([...prev.short], fit.short);
    const next = held ? prev : { hidden: new Set(hidden), short: new Set(fit.short), inMore: fit.inMore };
    // Every fit a measure decides is applied (and painted), so it is what the row shows from here:
    // kept as it is decided, with copies of the widths it read.
    if (sessionId && !guessed) {
      const drawnAs = rowAsDrawn(row, next.hidden);
      keeper.keep(keptStateOf(next, rowWidth, drawnAs), () => ({
        // Array.from, not a spread: a spread into this field is the shape the Apps guard reads as a write
        // of an App's hidden list (tests/web/app-activity.test.ts), and this list is the row's own.
        shape: { hidden: Array.from(next.hidden), short: [...next.short], inMore: [...next.inMore], widths: [...widths.current], shortWidths: [...shortWidths.current] },
        drawnAs, width: rowWidth,
      }));
    }
    return held ? null : next;
  }, [rowRef, keeper, sessionId, widths, shortWidths]);

  const apply = useCallback((next: ToolRowState) => {
    current.current = next;
    setState(next);
  }, []);

  /** The decision on the row's own items, at once: CSS hides `data-hidden="true"`. */
  const paint = useCallback((next: ToolRowState) => {
    const row = rowRef.current;
    if (!row) return;
    for (const el of row.querySelectorAll<HTMLElement>('[data-header-id]')) {
      const hidden = next.hidden.has(el.dataset.headerId!) ? 'true' : 'false';
      if (el.dataset.hidden !== hidden) el.dataset.hidden = hidden;
      const form = next.short.has(el.dataset.headerId!) ? 'short' : 'full';
      if (el.dataset.headerForm !== form) el.dataset.headerForm = form;
    }
  }, [rowRef]);

  // Drawn again with the items its kept fit was decided for: it starts from that fit (its forms
  // painted on, the rest rendered from it), not measured in this commit. It is measured once the frame
  // has laid the page out (after-layout.ts), where the reads cost nothing: a count, a time or an icon
  // that moved while the row was away, or another width, is fitted before the frame paints. Drawn with
  // other items, it starts afresh as a first draw does: every item shown and measured. The kept start
  // is taken (or let go) at the first mount effect either way: a later run measures.
  const [kept] = useState<KeptStart>(() => ({
    handle: keeper,
    start: (row) => {
      if (!was) return false;
      const taken = keeper.takeKeptStart();
      if (taken && rowAsDrawn(row, new Set(was.shape.hidden)) === was.drawnAs) {
        // Kept again: the newest in the store, so a row drawn again and again is not the first to leave it.
        keeper.keep(keptStateOf(was.shape, was.width, was.drawnAs), () => was);
        paint(current.current);
        return true;
      }
      // Rendered from the kept fit already: drawn as a first draw is, and the measure decides from there.
      apply(NO_TOOL_FIT);
      widths.current.clear();
      shortWidths.current.clear();
      paint(NO_TOOL_FIT);
      return false;
    },
  }));

  useObserved(rowRef, measure, apply, paint, '[data-header-id]', undefined, kept);
  return state;
}

/**
 * Re-measures when the container, the elements `alsoWatch` names, or any item
 * changes size, and when the DOM under the outermost watched element changes
 * (a Trigger pill appearing, a chip the host stops offering, a title renamed).
 * Inside an observer callback a changed decision is painted onto the row's own
 * items at once (`paint`: only boxes inside the observed row change, so no frame
 * paints the old fit and the observers measure the new one in the next pass), and
 * React gets it as an ordinary update. Never flushSync there: it commits every
 * other update waiting then too (Home's column count after a divider drag, the
 * title row's, a neighbour's), and a box above the row changing inside the
 * observer's callback is WebKit's 'ResizeObserver loop completed with undelivered
 * notifications' (2026-11-07, again 2026-11-10 on a divider drag). An unchanged
 * decision changes nothing.
 */
function useObserved<T>(
  ref: RefObject<HTMLElement | null>,
  measure: () => T | null,
  apply: (next: T) => void,
  paint: (next: T) => void,
  itemSelector: string,
  alsoWatch?: (el: HTMLElement) => HTMLElement[],
  kept?: KeptStart,
) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // A row drawn again from its kept fit is not measured here, inside the commit: it is read once the
    // frame has laid the page out (kept-fit.ts checkKept), where its reads cost nothing, and a fit
    // that moved while it was away (a count, a time, another width) is painted in that delivery's
    // write step, before the paint: the items it changes sit deeper than <html> and are delivered in
    // the same frame.
    let keptPending = kept?.start(el) ?? false;
    /** That read: still due (null), made with the row drawn (true), or made with no box to measure. */
    let keptRead: boolean | null = null;
    let stopConfirm = () => {};
    if (keptPending && kept) {
      stopConfirm = kept.handle.checkKept(() => {
        const next = measure();
        keptRead = el.getBoundingClientRect().width > 0;
        return next ?? undefined;
      }, (next) => { paint(next); apply(next); });
    } else {
      // In a layout effect the update renders before paint by itself. Painted on as well: only a
      // paint draws an item's short form (React renders `data-hidden`, not `data-header-form`), so a
      // fit decided as the row mounts drew its short forms only once a resize changed the fit.
      const first = measure();
      if (first !== null) {
        paint(first);
        apply(first);
      }
    }
    if (typeof ResizeObserver === 'undefined') return;
    // The observers run after layout and before paint; the new fit is painted onto the items in
    // that same frame, so a column that narrows or widens (a draft opening or closing beside it)
    // never paints one frame with the old fit (2026-11-04: a neighbour's tools showed compact,
    // then expanded). React renders it as an ordinary update, never inside this callback.
    const fit = () => {
      const next = measure();
      if (next === null) return;
      paint(next);
      apply(next);
    };
    // Painted at once only when the row itself resized: its items sit deeper, so their change is
    // delivered in this same pass. An item that resized is as deep as the items the paint hides or
    // shortens, so that change would wait for the next frame, which WebKit reports as 'ResizeObserver
    // loop completed with undelivered notifications' (2026-12-01: session-meta-row-2 was in each of
    // the three loops' frames): then the fit waits a frame (frame-later.ts).
    const later = frameLater(fit);
    const ro = new ResizeObserver((entries) => {
      // A kept start's first delivery: the read above measured this layout already (its observer is
      // older, so it is delivered first in the same pass), or measures it once its frame comes (the
      // commit ran inside a frame callback or another observer). A row it found with no box (a hidden
      // column) is fitted here, as it is drawn.
      if (keptPending) {
        keptPending = false;
        if (keptRead !== false) return;
      }
      if (entries.every((e) => e.target === el)) fit();
      else later();
    });
    const watched = alsoWatch?.(el) ?? [];
    const observeItems = () => {
      for (const item of el.querySelectorAll<HTMLElement>(itemSelector)) ro.observe(item);
      for (const extra of alsoWatch?.(el) ?? []) ro.observe(extra);
    };
    ro.observe(el);
    observeItems();
    // Mutations are watched from the outermost element (the row when one is
    // named), so a new sibling or a changed title re-measures too.
    const root = watched.find((w) => w.contains(el)) ?? el;
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { observeItems(); fit(); });
    mo?.observe(root, { childList: true, subtree: true, characterData: true });
    return () => { stopConfirm(); ro.disconnect(); later.cancel(); mo?.disconnect(); };
  }, [ref, measure, apply, paint, itemSelector, alsoWatch, kept]);
}
