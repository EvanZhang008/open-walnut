/**
 * Says when what the reader looks at in a scroll box moved with no input from the reader: a page being read must
 * not move by itself. One log line for a move that was PAINTED, with what a fix needs to find its cause: how far the line at the middle of the box went and for how
 * many frames, where the box stood, which rows changed height, came or went, and which code wrote the box's
 * scroll position. Never any text of the page: ids, tags, classes and numbers alone.
 *
 * And with `far`, one rule for every code that sets the box's `scrollTop`, in the one place all of it passes (the
 * property on this one element; `scrollTo` and `scrollIntoView`, which jumps he asked for use, do not pass here):
 * while he reads and has touched nothing, a write stands only when the line he looks at ends no farther from where it stood. What puts that line back passes (older rows drawn above, a card
 * that grew); a write that takes him somewhere else is undone at once, before a frame is painted. It needs
 * no list of the writers, so a new one is held to it too. What it cannot judge passes: his line drawn no more,
 * the box of another size.
 *
 * Costs next to nothing while nothing changes: it reads the page only for a few frames after a row changed size,
 * the box scrolled or its scroll position was written, once after it went quiet (the line it measures from), and four
 * lines at a press while the box is on screen.
 */
import { topLineIn } from '@/components/sessions/line-anchor';
import { READER_SCROLL_EVENT } from '@/components/sessions/phone-session-layer';
import { SCROLL_JUMP_EVENT } from '@/hooks/scroll-anchor';
import { HOME_AWAY_CLASS } from './home-away';
import { log } from './log';
import { whenPressServed } from './press-served';

/** Frames looked at after something changed; what is put back a frame late is seen, and so is what puts it back. */
const FRAMES = 20;
/** A move this soon after input of his is taken as his. */
const HIS_MS = 700;
/** A write this soon after a press or a key is not judged: what a press opens, or a word typed in the find bar, may bring its own scroll late. */
const ACT_MS = 3500;
/** The box is quiet, and the line is read again, once nothing changed for this long. */
const QUIET_MS = 180;
/** A move under this (px) is rounding. */
const MOVED_PX = 2;
/** A press that moved a line by less than this (px) is not said. */
const PRESS_PX = 40;
/** A line this far (px) from its place in a painted frame, and back within the press's time, flashed. */
const FLASH_PX = 120;
/** At most one line a box in this long; the moves between are counted. */
const EVERY_MS = 1000;
/** The parts of the row he reads that are looked at. */
const PARTS = 160;
/** What a press of his moved is read this long after it. */
const PRESS_MS = 1500;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', 'Enter', ' ', 'Escape', 'Tab']);

/** A finger's scroll coasts on with no event of its own: scrolling that goes on this soon after a touch, or after its own last step, is his. */
const COAST_MS = 1500;

let inputAt = -Infinity;
let actAt = -Infinity;
let touchAt = -Infinity;
/** What he scrolled by the wheel in all, and how often a finger moved: a move right after a press may be his own scroll. */
let wheeled = 0, dragged = 0;
/** A pointer is held down: a scrollbar drag tells of nothing but the scrolling, and often not of its end. */
let down = false;
let listening = false;
/** A letter typed in a field of several lines (the composer) scrolls nothing and asks for nothing: he reads on as he types. */
const types = (e: KeyboardEvent): boolean => !SCROLL_KEYS.has(e.key) && !e.metaKey && !e.ctrlKey;
const inProse = (t: EventTarget | null): boolean => t instanceof Element && !!t.closest('textarea, [contenteditable]:not([contenteditable="false"])');
/** His input, page wide. A letter typed scrolls nothing, so a page that moves as he types moved by itself. */
function listen(): void {
  if (listening) return;
  listening = true;
  const his = (e: Event) => {
    const now = performance.now();
    const letter = e.type === 'keydown' && types(e as KeyboardEvent);
    if (!letter || !inProse(e.target)) actAt = now;
    if (e.type.startsWith('touch')) touchAt = now;
    if (e.type === 'wheel') wheeled += (e as WheelEvent).deltaY;
    if (e.type === 'touchmove') dragged++;
    if (e.type === 'pointerdown') down = true;
    if (e.type === 'pointerup') down = false;
    if (!letter) inputAt = now;
  };
  const up = (e: Event) => { if (e.type === 'pointercancel' || !(e as PointerEvent).buttons) down = false; };
  for (const t of ['pointermove', 'pointercancel']) window.addEventListener(t, up, { capture: true, passive: true });
  for (const t of ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'pointerup', 'click', 'keydown']) window.addEventListener(t, his, { capture: true, passive: true });
}

/** Whether he holds a pointer down now: a divider he drags, a scrollbar. */
export const pointerHeld = (): boolean => { listen(); return down; };

interface Line { el: Element; top: number; tag: string; words: string; row: Element | null; id: string; box: number; w: number; h: number; scrollTop: number; scrollHeight: number; pad: number; holds: string }
export interface Moved { max: number; end: number | null; frames: number; gone: number; redrawn: boolean }

const ROW = '[data-message-id], [data-thread-id], [data-turn-fold-index]';
const idOf = (el: Element | null): string => el?.getAttribute('data-message-id') ?? el?.getAttribute('data-thread-id') ?? el?.getAttribute('data-turn-fold-index') ?? '';
/** The room at the box's top: what lies over it (a header, a strip) sets it, and every row stands under it. */
const padOf = (box: Element): number => Math.round(parseFloat(getComputedStyle(box).paddingTop) || 0);
const nameOf = (el: Element): string => `${el.tagName.toLowerCase()}.${(el.getAttribute('class') ?? '').split(' ').slice(0, 2).join('.')}`;

/** What held as he read the line in `row`: the line itself (`middle`), or the row he was `on`, that line's own or another one by its id. Pure. */
export const holdsWhat = (on: Element | null, row: Element | null): string => (!on ? 'middle' : on === row || (!!row && on.contains(row)) ? 'his row' : `another row ${idOf(on)}`);

type Parts = Map<Element, { name: string; height: number; y: number }>;
/** What came, went or grew between two reads of a row's named parts, each with where it stood in the box. Pure but for what is still drawn. */
export function changedParts(before: Parts, now: Parts): string[] {
  const out: string[] = [];
  for (const [el, p] of before) { const n = now.get(el); if (n ? n.height !== p.height : !el.isConnected) out.push(n ? `${p.name} ${p.height}>${n.height} @${p.y}` : `-${p.name} ${p.height} @${p.y}`); }
  for (const [el, n] of now) if (!before.has(el)) out.push(`+${n.name} ${n.height} @${n.y}`);
  return out.slice(0, 16);
}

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

/** Whether a write moves him: what he reads stood `before` px off its place, and stands `after` px off it, farther. Pure. */
export const takesHim = (before: number, after: number): boolean => Math.abs(after) > Math.abs(before) + MOVED_PX;

/** The frames of a stack that say which code wrote: asset file, line and column, never the host. Pure. */
export function writersOf(stack: string | undefined): string {
  return (stack ?? '').split('\n').slice(2, 8).map((l) => l.trim().replace(/^at /, '').replace(/https?:\/\/[^/]+\/(?:[^\s?()]*\/)?([^/\s?()]+)(\?[^:\s)]*)?/g, '$1')).join(' < ');
}

export interface StillWatchArgs {
  /** Whose box: `chat` or `threads`, and the session or list it draws. */
  name: string;
  of: string;
  /** The rows, as they are drawn now (default: the box's children). */
  rows?: () => Iterable<Element>;
  /** He follows the end, or something he asked for lands the box: what moves then is no fault. */
  follows?: () => boolean;
  /** How far what he reads stands from its place (px), null when he does not read or it cannot be said: the box's own hold answers
   *  (reader-anchor.ts `far`), so the rule and the hold keep one and the same line. Left out: nothing is undone. */
  far?: () => number | null;
  /** The row that holds because he is on it (his pointer, focus or last press), null when none: the line at the middle holds then. */
  on?: () => Element | null;
}

/** Watches `box` until the returned stop. */
export function watchStill(box: HTMLElement, { name, of, rows, follows, far, on }: StillWatchArgs): () => void {
  if (typeof ResizeObserver === 'undefined' || typeof requestAnimationFrame !== 'function') return () => {};
  listen();
  let line: Line | null = null, tops: (number | null)[] = [], writes: string[] = [], changed: string[] = [];
  let raf = 0, left = 0, quiet: ReturnType<typeof setTimeout> | undefined, saidAt = -Infinity, undidAt = -Infinity, unsaid = 0, wrote = NaN, seenTop = NaN, size = '', stopped = false, redrawn = false, idle = 0;
  const heights = new Map<Element, number>();
  const his = () => performance.now() - inputAt < HIS_MS;
  /** The named parts of the row he reads, as last read: those a screen above and below the box too, for a row may be many screens tall. */
  let parts: Parts = new Map();
  const partsOf = (row: Element | null): Parts => {
    const r = box.getBoundingClientRect(), out: Parts = new Map();
    for (const el of row?.querySelectorAll('[data-testid]') ?? []) {
      const b = el.getBoundingClientRect();
      if (b.height === 0 || b.bottom < r.top - r.height || b.top > r.bottom + r.height) continue;
      out.set(el, { name: el.getAttribute('data-testid')!, height: Math.round(b.height), y: Math.round(b.top - r.top) });
      if (out.size >= PARTS) break;
    }
    return out;
  };

  const sizeOf = () => `${box.clientWidth}x${box.clientHeight}`;
  const read = () => {
    quiet = undefined;
    line = null;
    size = sizeOf();
    seenTop = box.scrollTop;
    if (stopped || !box.isConnected || box.clientHeight === 0 || follows?.()) return;
    const r = box.getBoundingClientRect();
    const y = r.top + r.height * 0.45, hit = document.elementFromPoint(r.left + r.width * 0.4, y);
    if (!hit || hit === box || !box.contains(hit) || getComputedStyle(hit).position === 'sticky') return;
    // Between two lines the point is on what holds them, whose top stands far above it: what came or went between that top and
    // the point read as a move of his line (2026-12-29: 259 px of a card's boxes that left). The first line under the point.
    const at = topLineIn(hit, y, r.bottom)?.node, el = (at instanceof Element ? at : at?.parentElement) ?? hit;
    const row = el.closest(ROW);
    line = { el, top: el.getBoundingClientRect().top, tag: el.tagName, words: (el.textContent ?? '').slice(0, 200), row, id: idOf(row), box: r.top, w: box.clientWidth, h: box.clientHeight, scrollTop: box.scrollTop, scrollHeight: box.scrollHeight, holds: holdsWhat(on?.() ?? null, row), pad: padOf(box) };
    parts = partsOf(row);
    sync();
  };
  const readSoon = () => { clearTimeout(quiet); quiet = setTimeout(() => whenPressServed('still watch', box, read), QUIET_MS); };

  /** The line now: itself, or drawn again as another element with its tag and words, the nearest to where it stood. */
  const topNow = (): number | null => {
    const l = line!;
    if (l.el.isConnected && box.contains(l.el)) return l.el.getBoundingClientRect().top;
    if (!l.words) return null;
    let best: Element | null = null, off = Infinity;
    for (const el of (l.row?.isConnected ? l.row : box).getElementsByTagName(l.tag)) {
      if ((el.textContent ?? '').slice(0, 200) !== l.words) continue;
      const by = Math.abs(el.getBoundingClientRect().top - l.top);
      if (by < off) { best = el; off = by; }
    }
    if (!best) { l.words = ''; return null; } // looked for once
    redrawn = true;
    l.el = best;
    return best.getBoundingClientRect().top;
  };
  const end = () => {
    if (line) sync();
    const l = line, m = l && movedIn(l.top, tops, redrawn);
    if (l && m && !his() && !follows?.()) {
      if (performance.now() - saidAt < EVERY_MS) unsaid++;
      else {
        saidAt = performance.now();
        log.warn('still', `${name} moved by itself`, {
          of, by: m.max, end: m.end, frames: m.frames, gone: m.gone, redrawn: m.redrawn, idleMs: Math.round(idle), holds: l.holds, at: l.id, line: nameOf(l.el),
          top: Math.round(l.top - l.box), pad: [l.pad, padOf(box)], boxBy: Math.round(box.getBoundingClientRect().top - l.box), scroll: [Math.round(l.scrollTop), Math.round(box.scrollTop)], height: [l.scrollHeight, box.scrollHeight],
          rows: changed.slice(0, 8), inside: changedParts(parts, partsOf(l.row)), writes: writes.slice(0, 6), unsaid,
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
  let seen = new Set<Element>();
  /** The rows drawn now are the ones watched: read as the box goes quiet and as something in it came or went. */
  const sync = () => {
    const now = new Set<Element>(rows?.() ?? box.children);
    for (const n of seen) if (!now.has(n)) { ro.unobserve(n); if (changed.length < 8) changed.push(`-${nameOf(n)}#${idOf(n)} ${heights.get(n) ?? '?'}`); heights.delete(n); }
    for (const n of now) if (!seen.has(n)) { if (seen.size && changed.length < 8) changed.push(`+${nameOf(n)}#${idOf(n)}`); ro.observe(n); }
    seen = now;
  };
  // The rows' own box: the chat's rows come and go there. A list whose rows stand deeper tells of them by that box's size.
  const mo = new MutationObserver(() => { sync(); stir(); });
  mo.observe(box, { childList: true });
  ro.observe(box);
  for (const el of box.children) ro.observe(el);
  sync();
  const onScroll = () => {
    // No writer's: a scrollbar he drags, a finger's scroll that coasts on.
    const now = performance.now();
    if (box.scrollTop !== wrote && (down || now - touchAt < COAST_MS)) { inputAt = actAt = now; if (!down) touchAt = now; }
    seenTop = box.scrollTop;
    lookSoon();
    stir();
  };
  // A part of the page takes him somewhere on purpose, however late (a find, a jump whose rows came slowly): his doing.
  const onTaken = () => { actAt = performance.now(); };
  // A box inside this one that his line stands in scrolled (the Card view's own): heard here, or the line kept from before his scroll
  // read as a move of the page at the next change, however long after.
  const onInner = (e: Event) => {
    if (e.target === box || !(e.target instanceof Element)) return;
    // No line is kept while he scrolls: it is read once the scroll ends.
    if (!line?.el) { if (!raf) readSoon(); return; }
    if (!e.target.contains(line.el)) return;
    const now = performance.now();
    if (down || now - touchAt < COAST_MS) { inputAt = actAt = now; if (!down) touchAt = now; }
    stir();
  };
  box.addEventListener('scroll', onScroll, { passive: true });
  box.addEventListener('scroll', onInner, { capture: true, passive: true });
  box.addEventListener(READER_SCROLL_EVENT, onTaken);

  // What a press moved besides what was pressed is logged too: a press on one thread must not make the box jump to
  // another place. A fold that opens moves what is under it, so this only logs; a scroll or a key press ends it.
  // A press anywhere on the page: one on the mic, on another chat or in the list beside it must move nothing here,
  // and a jump away and back after such a press must be logged as well.
  let pressed: ReturnType<typeof setTimeout> | undefined, pressWrites: string[] = [];
  /** The line at the middle as he pressed, and the farthest off its place it was painted since. */
  let pressLine: { el: Element; top: number } | null = null, flash = 0, looks = 0;
  /** After the paint: what a frame callback reads may be put right before anything is painted. */
  const lookSoon = () => {
    if (!pressed || !pressLine || looks) return;
    looks = requestAnimationFrame(() => setTimeout(() => {
      looks = 0;
      const l = pressLine;
      if (!l || !pressed || !l.el.isConnected) return;
      const by = l.el.getBoundingClientRect().top - l.top;
      if (Math.abs(by) > Math.abs(flash)) flash = by;
    }, 0));
  };
  const onPress = (e: PointerEvent) => {
    clearTimeout(pressed);
    pressed = undefined;
    pressWrites = [];
    pressLine = null;
    flash = 0;
    if (!(e.target instanceof Element) || !box.isConnected || box.clientHeight === 0 || box.closest(`.${HOME_AWAY_CLASS}`)) return;
    const inside = box.contains(e.target), r = box.getBoundingClientRect(), at = performance.now(), from = box.scrollTop, tall = box.scrollHeight, wheel = wheeled, finger = dragged;
    // Beside the box a test id may hold a name he gave (a tag, a project): the element's own name alone.
    const key = (inside ? e.target.closest('[data-testid]')?.getAttribute('data-testid') : null) ?? nameOf(e.target);
    const lines = [inside ? e.clientY : r.top + r.height * 0.35, r.top + r.height * 0.2, r.top + r.height * 0.5, r.top + r.height * 0.8].map((y) => document.elementFromPoint(r.left + r.width * 0.4, y)).filter((el): el is Element => !!el && el !== box && box.contains(el))
      .map((el) => ({ el, row: el.closest(ROW), top: el.getBoundingClientRect().top }));
    const middle = r.top + r.height / 2;
    pressLine = lines.reduce<typeof lines[number] | null>((best, l) => (!best || Math.abs(l.top - middle) < Math.abs(best.top - middle) ? l : best), null);
    const had = key.endsWith('send') ? { row: lines.at(-2)?.row ?? null, parts: partsOf(lines.at(-2)?.row ?? null) } : null;
    pressed = setTimeout(() => whenPressServed('still watch', onPress, () => {
      pressed = undefined;
      if (stopped || inputAt > at + PRESS_MS / 3 || follows?.()) return;
      const by = lines.map(({ el, row, top }) => ({ row: idOf(row), y: Math.round(top - r.top), by: el.isConnected ? Math.round(el.getBoundingClientRect().top - top) : null }));
      const left = pressLine?.el.isConnected ? pressLine.el.getBoundingClientRect().top - pressLine.top : 0, flashed = Math.abs(flash - left) > FLASH_PX && Math.abs(left) < Math.abs(flash) ? Math.round(flash) : 0;
      if (flashed || by.some((l) => l.by === null || Math.abs(l.by) > PRESS_PX)) log.info('still', `${name}: what his press moved`, { of, key, ...(inside ? {} : { outside: true }), ...(flashed ? { flashed } : {}), by, scroll: [Math.round(from), Math.round(box.scrollTop)], his: [Math.round(wheeled - wheel), dragged - finger], height: [tall, box.scrollHeight], ...(had ? { inside: changedParts(had.parts, partsOf(had.row)) } : {}), writes: pressWrites });
    }), PRESS_MS);
  };
  window.addEventListener('pointerdown', onPress, { capture: true, passive: true });
  // A part of the page is brought into view (scroll-jump.ts jumpTo), mostly with no scrollTop written: named once this box scrolled for it.
  const onJump = (e: Event) => {
    const at = box.scrollTop, who = `to ${e.target instanceof Element ? nameOf(e.target) : '?'} by ${writersOf(new Error().stack)}`;
    queueMicrotask(() => {
      if (stopped || Math.abs(box.scrollTop - at) <= MOVED_PX) return;
      if (pressed && pressWrites.length < 6) pressWrites.push(who);
      if (line && writes.length < 6) writes.push(who);
    });
  };
  box.addEventListener(SCROLL_JUMP_EVENT, onJump);

  // Which code writes the box's scroll position: the property on this one element, the browser's own behind it.
  const native = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  if (native?.get && native.set) {
    const { get, set } = native;
    Object.defineProperty(box, 'scrollTop', {
      configurable: true, enumerable: true, get() { return get.call(box) as number; },
      set(v: number) {
        const was = get.call(box) as number, known = was === seenTop;
        const put = (top: number): number => { set.call(box, top); wrote = get.call(box) as number; if (known) seenTop = wrote; return wrote; };
        if (his()) {
          const now = put(v);
          if (pressed && pressWrites.length < 6 && Math.abs(now - was) > MOVED_PX) pressWrites.push(`${Math.round(was)}>${Math.round(now)} by ${writersOf(new Error().stack)}`);
          return;
        }
        // Judged only from where the last thing seen left the box (his scroll may not have been told yet), and at the size it had
        // when it was last quiet: another size lays his line out elsewhere, and which line stays then is useLineAnchor's.
        const judged = !!far && known && performance.now() - actAt > ACT_MS && size === sizeOf();
        const before = judged ? far!() : null;
        const now = put(v);
        if (Math.abs(now - was) <= MOVED_PX) return;
        const after = before === null ? null : far!();
        const undone = before !== null && after !== null && takesHim(before, after);
        // Back to where the box was, never to a place worked out: at worst a write is lost, he is thrown nowhere.
        if (undone) put(was);
        const who = writersOf(new Error().stack);
        if (pressed && pressWrites.length < 6) pressWrites.push(`${Math.round(was)}>${Math.round(now)} by ${who}`);
        if (line && writes.length < 6) writes.push(`${Math.round(was)}>${Math.round(now)}${undone ? ' undone' : ''} of ${box.scrollHeight} by ${who}`);
        if (undone && performance.now() - undidAt > EVERY_MS) {
          undidAt = performance.now();
          log.warn('still', `${name}: a scroll that would have moved him was undone`, { of, was: Math.round(before), by: Math.round(after), at: line?.id, scroll: [Math.round(was), Math.round(now)], height: box.scrollHeight, who });
        }
      },
    });
  }
  readSoon();
  return () => {
    stopped = true;
    clearTimeout(quiet);
    clearTimeout(pressed);
    cancelAnimationFrame(raf);
    cancelAnimationFrame(looks);
    window.removeEventListener('pointerdown', onPress, { capture: true });
    box.removeEventListener(SCROLL_JUMP_EVENT, onJump);
    ro.disconnect();
    mo.disconnect();
    box.removeEventListener('scroll', onScroll); box.removeEventListener('scroll', onInner, true);
    box.removeEventListener(READER_SCROLL_EVENT, onTaken);
    delete (box as { scrollTop?: number }).scrollTop;
  };
}
