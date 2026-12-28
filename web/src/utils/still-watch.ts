/**
 * Says when what he looks at in a scroll box moved with no input of his (2026-12-28, the user: the page he
 * reads must not move by itself, said five times over). It moves nothing: one log line for a move that was
 * PAINTED, with what a fix needs to find its cause: how far the line at the middle of the box went and for how
 * many frames, where the box stood, which rows changed height, came or went, and which code wrote the box's
 * scroll position. No words of his ever: ids, tags, classes and numbers alone.
 *
 * Costs next to nothing while nothing changes: it reads the page only for a few frames after a row changed size,
 * the box scrolled or its scroll position was written, and once after it went quiet (the line it measures from).
 */
import { log } from './log';
import { whenPressServed } from './press-served';

/** Frames looked at after something changed; what is put back a frame late is seen, and so is what puts it back. */
const FRAMES = 20;
/** A move this soon after input of his is taken as his. */
const HIS_MS = 700;
/** The box is quiet, and the line is read again, once nothing changed for this long. */
const QUIET_MS = 180;
/** A move under this (px) is rounding. */
const MOVED_PX = 2;
/** At most one line a box in this long; the moves between are counted. */
const EVERY_MS = 1000;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', 'Enter', ' ', 'Escape', 'Tab']);

let inputAt = -Infinity;
let listening = false;
/** His input, page wide. A letter typed scrolls nothing, so a page that moves as he types moved by itself. */
function listen(): void {
  if (listening) return;
  listening = true;
  const his = (e: Event) => {
    if (e.type === 'keydown' && !SCROLL_KEYS.has((e as KeyboardEvent).key) && !(e as KeyboardEvent).metaKey && !(e as KeyboardEvent).ctrlKey) return;
    inputAt = performance.now();
  };
  for (const t of ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'pointerup', 'click', 'keydown']) window.addEventListener(t, his, { capture: true, passive: true });
}

interface Line { el: Element; top: number; tag: string; words: string; row: Element | null; id: string; box: number; scrollTop: number; scrollHeight: number }
export interface Moved { max: number; end: number | null; frames: number; gone: number; redrawn: boolean }

const ROW = '[data-message-id], [data-thread-id], [data-turn-fold-index]';
const idOf = (el: Element | null): string => el?.getAttribute('data-message-id') ?? el?.getAttribute('data-thread-id') ?? el?.getAttribute('data-turn-fold-index') ?? '';
const nameOf = (el: Element): string => `${el.tagName.toLowerCase()}.${(el.getAttribute('class') ?? '').split(' ').slice(0, 2).join('.')}`;

/** What the frames painted say of a line that stood at `from` (null: not drawn in that frame). Pure. */
export function movedIn(from: number, tops: readonly (number | null)[], redrawn: boolean): Moved | null {
  let max = 0, frames = 0, gone = 0;
  for (const y of tops) {
    if (y === null) { gone++; continue; }
    const by = y - from;
    if (Math.abs(by) > MOVED_PX) frames++;
    if (Math.abs(by) > Math.abs(max)) max = by;
  }
  if (!frames) return null;
  const last = tops[tops.length - 1];
  return { max: Math.round(max), end: last === null || last === undefined ? null : Math.round(last - from), frames, gone, redrawn };
}

/** The frames of a stack that say which code wrote: asset file, line and column, never the host. Pure. */
export function writersOf(stack: string | undefined): string {
  return (stack ?? '').split('\n').slice(2, 8).map((l) => l.trim().replace(/^at /, '').replace(/https?:\/\/[^/]+\/(?:[^\s?()]*\/)?([^/\s?()]+)(\?[^:\s)]*)?/g, '$1')).join(' < ');
}

export interface StillWatchArgs {
  /** Whose box: `chat` or `threads`, and the session or list it draws. */
  name: string;
  of: string;
  /** The element whose children are the rows (default: the box itself). */
  rows?: () => Element | null;
  /** He follows the end, or something he asked for lands the box: what moves then is no fault. */
  follows?: () => boolean;
}

/** Watches `box` until the returned stop. */
export function watchStill(box: HTMLElement, { name, of, rows, follows }: StillWatchArgs): () => void {
  if (typeof ResizeObserver === 'undefined' || typeof requestAnimationFrame !== 'function') return () => {};
  listen();
  let line: Line | null = null, tops: (number | null)[] = [], writes: string[] = [], changed: string[] = [];
  let raf = 0, left = 0, quiet: ReturnType<typeof setTimeout> | undefined, saidAt = -Infinity, unsaid = 0, stopped = false, redrawn = false, idle = 0;
  const heights = new Map<Element, number>();
  const his = () => performance.now() - inputAt < HIS_MS;

  const read = () => {
    quiet = undefined;
    line = null;
    if (stopped || !box.isConnected || box.clientHeight === 0 || follows?.()) return;
    const r = box.getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width * 0.4, r.top + r.height * 0.45);
    if (!el || el === box || !box.contains(el) || getComputedStyle(el).position === 'sticky') return;
    const row = el.closest(ROW);
    line = { el, top: el.getBoundingClientRect().top, tag: el.tagName, words: (el.textContent ?? '').slice(0, 200), row, id: idOf(row), box: r.top, scrollTop: box.scrollTop, scrollHeight: box.scrollHeight };
  };
  const readSoon = () => { clearTimeout(quiet); quiet = setTimeout(() => whenPressServed('still watch', box, read), QUIET_MS); };

  /** The line now: itself, or drawn again as another element with its tag and words, the nearest to where it stood. */
  const topNow = (): number | null => {
    const l = line!;
    if (l.el.isConnected && box.contains(l.el)) return l.el.getBoundingClientRect().top;
    if (!l.words) return null;
    let best: Element | null = null, off = Infinity;
    for (const el of box.getElementsByTagName(l.tag)) {
      if ((el.textContent ?? '').slice(0, 200) !== l.words) continue;
      const by = Math.abs(el.getBoundingClientRect().top - l.top);
      if (by < off) { best = el; off = by; }
    }
    if (!best) return null;
    redrawn = true;
    l.el = best;
    return best.getBoundingClientRect().top;
  };
  const end = () => {
    const l = line, m = l && movedIn(l.top, tops, redrawn);
    if (l && m && !his() && !follows?.()) {
      if (performance.now() - saidAt < EVERY_MS) unsaid++;
      else {
        saidAt = performance.now();
        log.warn('still', `${name} moved by itself`, {
          of, by: m.max, end: m.end, frames: m.frames, gone: m.gone, redrawn: m.redrawn, idleMs: Math.round(idle), at: l.id, line: nameOf(l.el),
          top: Math.round(l.top - l.box), boxBy: Math.round(box.getBoundingClientRect().top - l.box), scroll: [Math.round(l.scrollTop), Math.round(box.scrollTop)], height: [l.scrollHeight, box.scrollHeight],
          rows: changed.slice(0, 8), writes: writes.slice(0, 6), unsaid,
        });
        unsaid = 0;
      }
    }
    tops = []; writes = []; changed = []; redrawn = false;
    readSoon();
  };
  // As a frame is painted: read in its frame callback, and again in the observer below, which runs after the
  // box's own holds put the line back.
  const tick = () => {
    raf = 0;
    if (his() || !line) { left = 0; tops = []; writes = []; changed = []; line = null; readSoon(); return; }
    tops.push(topNow());
    if (--left > 0) raf = requestAnimationFrame(tick); else end();
  };
  const stir = () => {
    if (!line || his() || follows?.()) { if (!raf) { line = null; writes = []; changed = []; } readSoon(); return; }
    if (!raf) { left = FRAMES; idle = performance.now() - inputAt; raf = requestAnimationFrame(tick); }
  };

  const ro = new ResizeObserver((entries) => {
    for (const e of entries) {
      const now = Math.round(e.contentRect.height), was = heights.get(e.target);
      heights.set(e.target, now);
      if (was !== undefined && was !== now && changed.length < 8) changed.push(`${nameOf(e.target)}#${idOf(e.target)} ${was}>${now}`);
    }
    if (raf && line && tops.length) tops[tops.length - 1] = topNow();
    stir();
  });
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      for (const n of r.removedNodes) if (n instanceof Element && !n.isConnected) { ro.unobserve(n); if (changed.length < 8) changed.push(`-${nameOf(n)}#${idOf(n)} ${heights.get(n) ?? '?'}`); heights.delete(n); }
      for (const n of r.addedNodes) if (n instanceof Element && n.isConnected) { if (!heights.has(n) && changed.length < 8) changed.push(`+${nameOf(n)}#${idOf(n)}`); ro.observe(n); }
    }
    stir();
  });
  const list = rows?.() ?? box;
  for (const el of list.children) ro.observe(el);
  mo.observe(list, { childList: true });
  box.addEventListener('scroll', stir, { passive: true });

  // Which code writes the box's scroll position: the property on this one element, the browser's own behind it.
  const native = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  if (native?.get && native.set) {
    const { get, set } = native;
    Object.defineProperty(box, 'scrollTop', {
      configurable: true, enumerable: true, get() { return get.call(box) as number; },
      set(v: number) {
        if (!line || his()) { set.call(box, v); return; }
        const was = get.call(box) as number;
        set.call(box, v);
        const now = get.call(box) as number;
        if (Math.abs(now - was) > MOVED_PX && writes.length < 6) writes.push(`${Math.round(was)}>${Math.round(now)} of ${box.scrollHeight} by ${writersOf(new Error().stack)}`);
      },
    });
  }
  readSoon();
  return () => {
    stopped = true;
    clearTimeout(quiet);
    cancelAnimationFrame(raf);
    ro.disconnect();
    mo.disconnect();
    box.removeEventListener('scroll', stir);
    delete (box as { scrollTop?: number }).scrollTop;
  };
}
