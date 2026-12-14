/**
 * The elements a page holds that WebKit is likely to draw as layers of their own, for the page
 * vitals line (page-vitals.ts).
 *
 * The Mac app's WebKit keeps a surface for every composited layer, and a layer that leaves the view
 * keeps its last surface until it is torn down (release-offscreen-layers.ts, 2026-11-26). The Mac
 * app's watchdog logs how many layers the web view has (webviewLayers) and how much graphics
 * memory the page process owns, but not which elements they are; a test browser on Linux does not
 * build the same layers (2026-11-30: its LayerTree shows no layer for a scrolling code block). So
 * the page names the usual causes itself, by kind and by the first class name of each element:
 *   - scrollers: boxes with overflow auto or scroll whose content really overflows (WebKit on a
 *     Mac scrolls each one on its own layer, with a contents layer as large as what it holds);
 *   - layer hints: will-change, a transform, a filter or backdrop filter, position fixed or sticky.
 * Every computed style read here is one the page already resolved; one pass over the page.
 */

import { pressServed } from './press-served';

const SCROLLS = new Set(['auto', 'scroll', 'overlay']);
const TOP = 4;

export interface LayerCandidates {
  scrollers: number;
  /** The scrollers' content (scrollWidth x scrollHeight), in CSS megapixels. */
  scrollerMpx: number;
  /** Scrollers inside a session column's history, not counting the history itself. */
  chatScrollers: number;
  topScrollers: string;
  layerHints: number;
  topLayerHints: string;
  /** Time the pass held the page: in all, and its longest stretch without a yield. */
  layerCostMs: number;
  layerMaxChunkMs: number;
}

function firstClass(el: Element): string {
  const c = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
  return c || el.tagName.toLowerCase();
}

function top(counts: Map<string, number>): string {
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, TOP).map(([n, c]) => `${n}=${c}`).join(',');
}

function bump(counts: Map<string, number>, key: string) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

/** Elements read between two yields to the page (about 10 ms of WebKit's time each). */
const CHUNK = 1500;

interface Tally {
  scrollerKinds: Map<string, number>; hintKinds: Map<string, number>;
  scrollers: number; scrollerMpx: number; chatScrollers: number; layerHints: number;
  busyMs: number; maxChunkMs: number;
}

function tallyOne(el: Element, win: Window, t: Tally) {
  const s = win.getComputedStyle?.(el);
  if (!s) return;
  const h = el as HTMLElement;
  const overflows = (SCROLLS.has(s.overflowX) && h.scrollWidth > h.clientWidth + 1)
    || (SCROLLS.has(s.overflowY) && h.scrollHeight > h.clientHeight + 1);
  if (overflows) {
    t.scrollers++;
    t.scrollerMpx += (h.scrollWidth * h.scrollHeight) / 1e6;
    if (!h.classList.contains('session-history') && h.closest('.session-history')) t.chatScrollers++;
    bump(t.scrollerKinds, firstClass(el));
  }
  const backdrop = s.getPropertyValue('backdrop-filter') || s.getPropertyValue('-webkit-backdrop-filter');
  const hinted = (s.willChange && s.willChange !== 'auto')
    || (s.transform && s.transform !== 'none')
    || (s.filter && s.filter !== 'none')
    || (backdrop && backdrop !== 'none')
    || s.position === 'fixed' || s.position === 'sticky';
  if (hinted) {
    t.layerHints++;
    bump(t.hintKinds, firstClass(el));
  }
}

function newTally(): Tally {
  return { scrollerKinds: new Map(), hintKinds: new Map(), scrollers: 0, scrollerMpx: 0, chatScrollers: 0, layerHints: 0, busyMs: 0, maxChunkMs: 0 };
}

function result(t: Tally): LayerCandidates {
  return {
    scrollers: t.scrollers,
    scrollerMpx: Math.round(t.scrollerMpx * 10) / 10,
    chatScrollers: t.chatScrollers,
    topScrollers: top(t.scrollerKinds),
    layerHints: t.layerHints,
    topLayerHints: top(t.hintKinds),
    layerCostMs: Math.round(t.busyMs),
    layerMaxChunkMs: Math.round(t.maxChunkMs),
  };
}

const now = (win: Window) => win.performance?.now?.() ?? 0;

/** One pass in one go (tests, and pages too small to need yielding). */
export function readLayerCandidates(doc: Document = document, win: Window = window): LayerCandidates {
  const t = newTally();
  const started = now(win);
  for (const el of Array.from(doc.body?.querySelectorAll('*') ?? [])) tallyOne(el, win, t);
  t.busyMs = t.maxChunkMs = now(win) - started;
  return result(t);
}

/**
 * The same pass for the periodic sample, in chunks with a yield between them: a page of 14,500
 * elements took 128 ms of WebKit's time in one go (2026-11-30), long enough to hold a keystroke.
 * Each chunk waits for a press being served (press-served.ts): one run between a page switch's
 * commit and its first frame laid the whole new page out there. An element taken out meanwhile is
 * still read; its numbers are only a sample.
 */
export async function collectLayerCandidates(doc: Document = document, win: Window = window): Promise<LayerCandidates> {
  const t = newTally();
  const all = Array.from(doc.body?.querySelectorAll('*') ?? []);
  for (let i = 0; i < all.length; i += CHUNK) {
    await pressServed('layer census');
    const started = now(win);
    for (const el of all.slice(i, i + CHUNK)) tallyOne(el, win, t);
    const spent = now(win) - started;
    t.busyMs += spent;
    t.maxChunkMs = Math.max(t.maxChunkMs, spent);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return result(t);
}
