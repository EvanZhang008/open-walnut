/**
 * The two side edges of a full-screen session sheet, dragged to make it wider or narrower
 * (the user, 2026-11-23, by voice: in full screen "I want this page at its side to be
 * draggable ... default OK that width, but I can drag it a bit wider. But this margin stays
 * the same"). The default is the sheet's own width (fullscreen-tab.css); a drag on
 * either edge moves both, so the sheet stays centred; the chat inside keeps the margin it had
 * at the default width. The width is kept for the next full screen; a double-click on an edge,
 * or Home on a focused edge, forgets it. Arrow keys on a focused edge step it; Escape during a
 * drag puts back the width it had before the drag and keeps full screen.
 * tests/e2e/browser/sheet-width-edges.spec.ts drags it.
 */
import { insideAwayHome } from '@/utils/home-away';
import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useDragGesture } from '@/hooks/useDragGesture';
import { REVIEW_OPEN_ATTR, UNDER_SHEET_ATTR } from '@/hooks/useSheetMark';
import { useHeldState } from '@/hooks/held-state';
import '@/styles/sheet-width.css';

/**
 * The width kept for the next full screen, one per kind of sheet: the chat (alone or with a
 * view beside it), and an App open beside the chat (Drawing), whose default is the whole page area
 * (the user, 2026-11-30: "the drawing default 100% or 99% so drawing really need a lot of sc pae").
 */
const KEY = 'walnut:session-sheet-width';
const APP_KEY = 'walnut:session-sheet-width:app';
/** The narrowest a dragged sheet gets, and the room it leaves the window on each side. */
export const SHEET_MIN_WIDTH = 640;
export const SHEET_WINDOW_GAP = 12;
/** One arrow-key step on a focused edge. */
const KEY_STEP = 32;
/** Frames the sheet's box must hold still before its watch stops reading it. */
const STILL_FRAMES = 30;

/**
 * The panel's inline style without the heights its chat measures into it (--sp-*, useHeightVar):
 * they place nothing of the sheet, and reading the sheet for one computed its style again in the
 * middle of the frame that wrote it.
 */
export function sheetStyleOf(panel: HTMLElement): string {
  return panel.style.cssText.replace(/--sp-[\w-]+:[^;]*;?\s*/g, '');
}

function stored(key: string): number | null {
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) && n >= SHEET_MIN_WIDTH ? n : null;
  } catch { return null; }
}

function keep(key: string, width: number | null): void {
  try {
    if (width === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(Math.round(width)));
  } catch { /* private browsing: kept for this sheet only */ }
}

/**
 * A length custom property of the panel, in px (0 when unset). Registered as a length and not
 * inherited (fullscreen-tab.css), its computed value is already px: a style read, no layout. An
 * engine that keeps it a token list (no typed registration) resolves it by a probe box.
 */
function lengthVar(panel: HTMLElement, name: string): number {
  const own = getComputedStyle(panel).getPropertyValue(name).trim();
  const px = /^(-?[\d.]+)px$/.exec(own);
  if (px) return Number(px[1]);
  const probe = document.createElement('div');
  probe.style.cssText = `position:absolute;height:0;width:var(${name}, 0px)`;
  panel.appendChild(probe);
  const w = probe.getBoundingClientRect().width;
  probe.remove();
  return w;
}

/**
 * The page area the sheet sits in (the window beside the sidebar), and the room the review
 * column adds to the sheet while it is open (fullscreen-tab.css, --fullscreen-review-grow).
 * A width here is always the sheet's own, without that room: the review column grows it
 * outward on top, as it does at the default width.
 */
function areaOf(panel: HTMLElement): number { return lengthVar(panel, '--fullscreen-area'); }
function reviewGrow(panel: HTMLElement): number { return lengthVar(panel, '--fullscreen-review-grow'); }
function widthOf(panel: HTMLElement): number { return panel.getBoundingClientRect().width - reviewGrow(panel); }

/** The widest the sheet's own width can be here; in a window too small for the minimum, less. */
function maxOf(panel: HTMLElement): number { return areaOf(panel) - 2 * SHEET_WINDOW_GAP - reviewGrow(panel); }
function minOf(panel: HTMLElement): number { return Math.min(SHEET_MIN_WIDTH, maxOf(panel)); }

function clamp(panel: HTMLElement, width: number): number {
  return Math.round(Math.max(minOf(panel), Math.min(maxOf(panel), width)));
}

/**
 * The chat's margin at the default width: the history's own side padding,
 * clamp(24px, 4%, 40px) of the width it fills (globals.css, .session-history), at the
 * default sheet's width. Worked out from that width rather than read off the padding or the
 * sheet now, which a review column or a thread map open at that moment adds its room to.
 */
function defaultMargin(panel: HTMLElement): string {
  // The default sheet's width, by fullscreen-tab.css's own inset (a tenth of the page area
  // each side, never so much the sheet drops under 960px, never under the gutter); the
  // history fills it.
  const area = areaOf(panel);
  const side = Math.max(SHEET_WINDOW_GAP, Math.min(area * 0.1, (area - 960) / 2));
  return `${Math.min(40, Math.max(24, 0.04 * (area - 2 * side)))}px`;
}

/**
 * A width on the sheet. The sheet is placed by its side insets (fullscreen-tab.css,
 * --fullscreen-side); sheet-width.css turns --sheet-drag-side into that inset while the
 * panel carries data-sheet-width. The
 * inset leaves the sheet centred in the page area and never under the area's gutter.
 */
function apply(panel: HTMLElement, width: number | null): void {
  if (width === null) {
    panel.removeAttribute('data-sheet-width');
    panel.style.removeProperty('--sheet-drag-side');
    panel.style.removeProperty('--sheet-chat-margin');
    return;
  }
  if (!panel.hasAttribute('data-sheet-width')) panel.style.setProperty('--sheet-chat-margin', defaultMargin(panel));
  panel.style.setProperty('--sheet-drag-side',
    `max(var(--fullscreen-gutter), calc((var(--fullscreen-area) - ${Math.round(width)}px) / 2 - var(--fullscreen-review-grow, 0px) / 2))`);
  panel.setAttribute('data-sheet-width', String(Math.round(width)));
}

/**
 * What a screen reader hears (the width the sheet has now and the range a drag allows), and
 * where the edges go: the sheet's box on screen, and whether it is shown at all (a sheet whose
 * page is not on show, or one covered by a sheet opened over it, hides its edges too).
 */
interface Range { now: number; min: number; max: number; dragged: boolean; left: number; right: number; top: number; height: number; hidden: boolean }

function rangeOf(panel: HTMLElement): Range {
  const max = Math.max(0, Math.round(maxOf(panel)));
  const box = panel.getBoundingClientRect();
  return {
    left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), height: Math.round(box.height),
    hidden: panel.classList.contains('open-walnut-fullscreen-away') || insideAwayHome(panel) || getComputedStyle(panel).visibility === 'hidden' || box.width === 0,
    now: Math.min(max, Math.round(widthOf(panel))),
    min: Math.min(SHEET_MIN_WIDTH, max),
    max,
    dragged: panel.hasAttribute('data-sheet-width'),
  };
}

function Edge({ side, panelRef, range, widthKey }: {
  side: 'left' | 'right';
  panelRef: RefObject<HTMLElement | null>;
  range: Range | null;
  widthKey: string;
}) {
  const start = useRef(0);
  const before = useRef<number | null>(null);
  const now = useRef(0);
  const drag = useDragGesture({
    cursor: 'ew-resize',
    onStart: () => {
      const panel = panelRef.current;
      const had = panel?.getAttribute('data-sheet-width');
      before.current = had ? Number(had) : null;
      start.current = panel ? widthOf(panel) : 0;
      now.current = start.current;
    },
    onMove: ({ dx }) => {
      const panel = panelRef.current;
      if (!panel || !start.current) return;
      now.current = clamp(panel, start.current + (side === 'right' ? 2 * dx : -2 * dx));
      apply(panel, now.current);
    },
    onEnd: ({ canceled }) => {
      const panel = panelRef.current;
      if (!panel) return;
      // Escape, a lost pointer, or a drag that left the sheet as wide as it was (a still
      // press, a window with no room to give): the width it had before, nothing kept.
      if (canceled || Math.abs(widthOf(panel) - start.current) < 1) {
        apply(panel, before.current);
        return;
      }
      keep(widthKey, now.current);
    },
  });
  const reset = () => {
    keep(widthKey, null);
    if (panelRef.current) apply(panelRef.current, null);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const panel = panelRef.current;
    if (!panel) return;
    if (e.key === 'Home') { e.preventDefault(); reset(); return; }
    const outward = side === 'right' ? 'ArrowRight' : 'ArrowLeft';
    const inward = side === 'right' ? 'ArrowLeft' : 'ArrowRight';
    if (e.key !== outward && e.key !== inward) return;
    e.preventDefault();
    const to = clamp(panel, widthOf(panel) + (e.key === outward ? 2 * KEY_STEP : -2 * KEY_STEP));
    apply(panel, to);
    keep(widthKey, to);
  };
  // In the page body, never inside the sheet: a fixed-position child of the sheet made the Mac
  // app's WebKit drop the sheet's rounded clip (square corners, 2026-11-30). Placed from the
  // sheet's measured box, just outside its edge.
  return createPortal(
    <div
      className={`sheet-width-edge sheet-width-edge--${side}${drag.isDragging ? ' is-dragging' : ''}`}
      hidden={!range || range.hidden}
      style={range ? { left: side === 'left' ? range.left - 8 : range.right, top: range.top, height: range.height } : undefined}
      data-testid={`sheet-width-edge-${side}`}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Full-screen session width"
      aria-valuemin={range?.min ?? SHEET_MIN_WIDTH}
      aria-valuemax={range?.max}
      aria-valuenow={range?.now}
      aria-valuetext={range ? `${range.now} pixels wide${range.dragged ? '' : ' (default)'}` : undefined}
      title="Drag to make it wider or narrower; double click for the default width (keys: left and right arrows, Home)"
      onPointerDown={drag.onPointerDown}
      onKeyDown={onKey}
      onDoubleClick={reset}
    />,
    document.body,
  );
}

/**
 * Rendered inside every full-screen session panel on a desktop window, a split beside the chat
 * (Drawing, Files, Changed...) included (the user, 2026-11-29, on a full screen with Drawing open:
 * "I said there shoudl be adjsut drag for the full scnen but why not?"); it sets the panel's
 * width while it is shown. `holdMargin`: the chat alone fills the sheet, so its margin stays the
 * default one at any width (sheet-width.css, data-sheet-margin); a split or Tree Mode's panes
 * keep their own. `wide`: an App is open beside the chat (Drawing): its sheet takes the whole page
 * area (sheet-width.css, data-sheet-wide) until the user drags it, and keeps a width of its own.
 */
/** The range held when the one measured says the same. */
const sameRangeKept = (held: Range | null, next: Range | null): Range | null =>
  (held && next && (Object.keys(next) as Array<keyof Range>).every((k) => held[k] === next[k]) ? held : next);

export function SheetWidthEdges({ panelRef, holdMargin, wide }: { panelRef: RefObject<HTMLElement | null>; holdMargin: boolean; wide: boolean }) {
  const widthKey = wide ? APP_KEY : KEY;
  // Measured at every move of the sheet, and mostly to the range held: that is no set (held-state.ts).
  const [range, , setRange] = useHeldState<Range | null>(null, sameRangeKept);
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    panel.toggleAttribute('data-sheet-margin', holdMargin);
    return () => panel.removeAttribute('data-sheet-margin');
  }, [panelRef, holdMargin]);
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    panel.toggleAttribute('data-sheet-wide', wide);
    apply(panel, stored(widthKey));
    // The sheet's box is the one source. A drag, a key, a window resize, the review column and a
    // sheet opened over it resize the panel or change its own attributes (measured at once by the
    // observers, and watched after: the sidebar sliding it over writes --fullscreen-left in its
    // style, which moves it without resizing it), so after each thing that can move or cover it (its
    // own style or marks, an attribute on <html>, a press, a key, a transition starting) the box and
    // visibility are read each frame until they hold still for
    // STILL_FRAMES frames. Never every frame for as long as the sheet is open: that read forced a
    // full style and layout of the page at every frame while the page's animations ran (2026-12-10,
    // the Mac app's page on Org: a quarter of its main thread; tests/e2e/browser/idle-frame-loops.spec.ts).
    const measure = () => setRange(rangeOf(panel));
    measure();
    let seen = '';
    let frame = 0;
    let still = 0;
    const watch = () => {
      frame = 0;
      const b = panel.getBoundingClientRect();
      const now = `${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.width)},${Math.round(b.height)},${getComputedStyle(panel).visibility},${panel.className},${panel.getAttribute('data-sheet-width')}`;
      if (now !== seen) { seen = now; still = 0; measure(); } else still++;
      if (still < STILL_FRAMES) frame = requestAnimationFrame(watch);
    };
    const wake = () => { still = 0; if (!frame) frame = requestAnimationFrame(watch); };
    wake();
    const ro = new ResizeObserver(measure);
    ro.observe(panel);
    let style = sheetStyleOf(panel);
    const mo = new MutationObserver((changes) => {
      const was = style;
      style = sheetStyleOf(panel);
      if (style === was && changes.every((c) => c.attributeName === 'style')) return;
      measure();
      wake();
    });
    // The sheet's own marks among them (hooks/useSheetMark.ts): the open review column grows it, or
    // only changes the room a drag has where the window is too small to grow it (its grow counts
    // against the range); a sheet over it hides it, opened by a press or by none (a restore). The
    // marks stand on the panel, so nothing inside it is watched: a watch of everything under the
    // sheet ran on every row that entered the chat.
    mo.observe(panel, { attributes: true, attributeFilter: ['class', 'style', 'data-sheet-width', REVIEW_OPEN_ATTR, UNDER_SHEET_ATTR] });
    const root = new MutationObserver(wake);
    root.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    const nudges = ['pointerdown', 'pointerup', 'keydown', 'transitionrun'] as const;
    for (const t of nudges) document.addEventListener(t, wake, { capture: true, passive: true });
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      mo.disconnect();
      root.disconnect();
      for (const t of nudges) document.removeEventListener(t, wake, { capture: true });
      window.removeEventListener('resize', measure);
      apply(panel, null);
      panel.removeAttribute('data-sheet-wide');
    };
  }, [panelRef, wide, widthKey]);
  return (
    <>
      <Edge side="left" panelRef={panelRef} range={range} widthKey={widthKey} />
      <Edge side="right" panelRef={panelRef} range={range} widthKey={widthKey} />
    </>
  );
}
