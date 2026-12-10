/**
 * Scroller census (diagnostic): which scroll boxes the reader scrolled by wheel and which of them
 * later stopped being scroll boxes, by kind, in the browser log.
 *
 * In the macOS app, WebKit keeps the scrolling-tree node of each such box after it goes, with the
 * box's layers and tiles, until the app quits (utils/wheel-scrolled.ts says why). The Mac app's
 * own count (`heap` of ScrollingTreeOverflowScrollingNodeRemoteMac and
 * ScrollingEffectsControllerTimer) says how many; this says which boxes, so a fix goes to the ones
 * that really leave nodes behind in real use.
 *
 * A box is lost when it is taken out of the page ('removed'), drawn by nothing (`display: none` on
 * it or above it: 'hidden'), `visibility` not visible ('invisible'), no longer an `overflow: auto`
 * or `scroll` box ('unscrollable'), or its content fits ('fits'). A box lost and scrolled again is
 * counted again: each is one more node and timer. (The layer release pass, which takes session rows
 * out for one frame, leaves a row holding such a box alone: release-offscreen-layers.ts.)
 *
 * One line, `[scroller-census] scrollers lost`, at most every REPORT_MS while something changed,
 * with the running totals since the page loaded: `lost` (kind@page:why=n), `wheeled` (kind@page=n),
 * `tracked` (boxes scrolled by wheel and still scroll boxes), and the same totals for the boxes a
 * wheel that looked like a mouse wheel's scrolled (`lostDiscrete`, `wheeledDiscrete`: only such a
 * wheel makes WebKit's timer, wheel-scrolled.ts). Read every CHECK_MS, so a box lost and back within
 * that time is not seen: `lost` is a lower bound.
 *
 * Off unless asked: the Mac app (Mac desktop WebKit, the one engine that keeps the nodes) with the
 * experiment stable_chat_scrollers on, or `walnut:scroller-census` = '1' in localStorage on any
 * engine ('0' turns it off everywhere). Off, nothing is installed. On, the tracked boxes (a few)
 * are read every CHECK_MS while the page shows.
 *
 * Tests: tests/web/scroller-census.test.ts.
 */
import { log } from '@/utils/log';
import { KEPT_ATTR } from '@/utils/kept-element';
import { isMacDesktopWebKit } from '@/utils/webkit-engine';
import { onWheelScrolled, watchWheelScrolls } from '@/utils/wheel-scrolled';

export const CENSUS_KEY = 'walnut:scroller-census';
export const CHECK_MS = 2_000;
export const REPORT_MS = 5 * 60_000;
const SCROLLS = new Set(['auto', 'scroll', 'overlay']);

export type LostWhy = 'removed' | 'hidden' | 'invisible' | 'unscrollable' | 'fits';

/** Whether the census runs: asked in localStorage, else the Mac app with the experiment on. */
export function censusWanted(experimentOn: boolean, ua?: string, touchPoints?: number): boolean {
  let asked: string | null = null;
  try { asked = localStorage.getItem(CENSUS_KEY); } catch { /* no storage: not asked */ }
  if (asked === '0') return false;
  if (asked === '1') return true;
  return experimentOn && isMacDesktopWebKit(ua, touchPoints);
}

/** The box's kind: a kept element's name, else its first class (as the page vitals name scrollers), else its tag. */
export function scrollerKind(el: Element): string {
  const kept = el.getAttribute(KEPT_ATTR);
  if (kept) return `kept:${kept}`;
  const first = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
  return first || el.tagName.toLowerCase();
}

/** Where the box lives: Home (mounted behind every page), else the page it was scrolled on. */
export function scrollerPlace(el: Element, pathname: string): string {
  if (el.closest('.main-page-wrapper')) return 'home';
  return pathname.split('/')[1] || 'home';
}

/** Why the box is no longer a scroll box, or null while it still is one. */
export function lostWhy(el: HTMLElement, win: Window = window): LostWhy | null {
  if (!el.isConnected) return 'removed';
  if (el.getClientRects().length === 0) return 'hidden';
  const s = win.getComputedStyle(el);
  if (s.visibility !== 'visible') return 'invisible';
  const x = SCROLLS.has(s.overflowX);
  const y = SCROLLS.has(s.overflowY);
  if (!x && !y) return 'unscrollable';
  const overflows = (x && el.scrollWidth > el.clientWidth) || (y && el.scrollHeight > el.clientHeight);
  return overflows ? null : 'fits';
}

const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
const line = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}=${n}`).join(',');
const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);

interface Census {
  /** Each box's label, and whether a mouse-wheel-like wheel scrolled it. */
  tracked: Map<HTMLElement, { label: string; discrete: boolean }>;
  wheeled: Map<string, number>;
  lost: Map<string, number>;
  wheeledDiscrete: number;
  lostDiscrete: number;
  changed: boolean;
}

let census: Census | null = null;

function lose(el: HTMLElement, why: LostWhy): void {
  const c = census;
  const t = c?.tracked.get(el);
  if (!c || !t) return;
  c.tracked.delete(el);
  bump(c.lost, `${t.label}:${why}`);
  if (t.discrete) c.lostDiscrete++;
  c.changed = true;
}

/** Read every tracked box now; the ones lost are counted and dropped (exported for tests). */
export function checkScrollers(win: Window = window): void {
  if (!census) return;
  for (const el of [...census.tracked.keys()]) {
    const why = lostWhy(el, win);
    if (why) lose(el, why);
  }
}

/** The line's data now (exported for tests). */
export function censusReport(): Record<string, unknown> | null {
  if (!census) return null;
  return {
    lost: line(census.lost),
    lostTotal: sum(census.lost),
    wheeled: line(census.wheeled),
    wheeledTotal: sum(census.wheeled),
    lostDiscrete: census.lostDiscrete,
    wheeledDiscrete: census.wheeledDiscrete,
    tracked: census.tracked.size,
    checkMs: CHECK_MS,
  };
}

function report(): void {
  if (!census?.changed) return;
  census.changed = false;
  log.info('scroller-census', 'scrollers lost', censusReport() ?? {});
}

/** Start the census (idempotent). Returns the stop. */
export function startScrollerCensus(win: Window = window): () => void {
  if (census) return () => {};
  const c: Census = { tracked: new Map(), wheeled: new Map(), lost: new Map(), wheeledDiscrete: 0, lostDiscrete: 0, changed: false };
  census = c;
  watchWheelScrolls(win);
  const track = (box: Element, discrete: boolean) => {
    if (census !== c || !(box instanceof HTMLElement)) return;
    const was = c.tracked.get(box);
    if (was) {
      if (discrete && !was.discrete) { was.discrete = true; c.wheeledDiscrete++; c.changed = true; }
      return;
    }
    const label = `${scrollerKind(box)}@${scrollerPlace(box, win.location.pathname)}`;
    c.tracked.set(box, { label, discrete });
    bump(c.wheeled, label);
    if (discrete) c.wheeledDiscrete++;
    c.changed = true;
  };
  // Every wheel scroll: a box lost and then scrolled again is a new node in WebKit, counted again.
  const unhear = onWheelScrolled(track);
  const check = win.setInterval(() => {
    if (win.document.visibilityState !== 'visible' || c.tracked.size === 0) return;
    checkScrollers(win);
  }, CHECK_MS);
  const flush = win.setInterval(report, REPORT_MS);
  log.info('scroller-census', 'on', { checkMs: CHECK_MS, reportMs: REPORT_MS });
  return () => {
    if (census !== c) return;
    report();
    unhear();
    win.clearInterval(check);
    win.clearInterval(flush);
    census = null;
  };
}
