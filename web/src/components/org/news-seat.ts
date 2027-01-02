/**
 * Where "1 new" stands in the head of a card (thread-light-news.tsx): one rule for every head it is drawn in, at every width. It takes the
 * first place in the name's row that nothing else has: the free room nearest the end of a line of the name, beside the status or under
 * it, else (a head that is not pinned) of a line under the name. Read from what is drawn, never from a number per head: before,
 * each head had an offset of its own, and what stood at that offset (the eye, a word of the name) was under the key or took its press.
 *
 * It lies over the head, in no row's flow, so nothing moves as it comes or goes. Where no line has room for it, it says its number alone;
 * where that has none either, one line ends sooner, with an ellipsis, and all beside that line stays where it is: the card's latest
 * line, which is cut anyway, else a name of one line. A name of more lines has the room under the status, so the last way, the key on
 * its own ground over the end of the name's last line, is for a head with nothing at its right.
 */
import { clippingAncestors, type ClipFactsCache } from '@/utils/clip-ancestors';

/** A box on the page. */
export interface Box { left: number; right: number; top: number; bottom: number }
/** Between the key and what stands beside it: as between the head's own parts, else, where no line has that, the least. */
const GAPS = [12, 4], GAP = 4;
/** Two boxes that share less than this do not touch. */
const HAIR = 1;

/** The left edge for a key `wide` across, as far right as it goes in `area` from `top` to `bottom` clear of every box of `taken`; null: no room. */
export function freeLeft(area: Pick<Box, 'left' | 'right'>, top: number, bottom: number, taken: readonly Box[], wide: number, gap = GAP): number | null {
  let end = area.right;
  for (const t of taken.filter((x) => Math.min(x.bottom, bottom) - Math.max(x.top, top) > HAIR && x.right > area.left).sort((a, b) => b.right - a.right)) {
    if (end - (t.right + gap) >= wide) return end - wide;
    end = Math.min(end, t.left - gap);
  }
  return end - area.left >= wide ? end - wide : null;
}

/** The middles of the lines `boxes` stand on, from the top. */
export function linesOf(boxes: readonly Box[]): number[] {
  const out: Array<{ top: number; bottom: number }> = [];
  for (const b of [...boxes].sort((a, c) => a.top + a.bottom - c.top - c.bottom)) {
    const at = out.at(-1), mid = (b.top + b.bottom) / 2;
    if (at && mid < at.bottom) { at.top = Math.min(at.top, b.top); at.bottom = Math.max(at.bottom, b.bottom); } else out.push({ top: b.top, bottom: b.bottom });
  }
  return out.map((x) => (x.top + x.bottom) / 2);
}

/** The first of `lines` with good room for the key, else with just enough, and where in it. */
export function seatIn(area: Pick<Box, 'left' | 'right'>, lines: readonly number[], taken: readonly Box[], size: { wide: number; tall: number }): { left: number; top: number } | null {
  for (const gap of GAPS) for (const mid of lines) {
    const top = mid - size.tall / 2, left = freeLeft(area, top, top + size.tall, taken, size.wide, gap);
    if (left !== null) return { left, top };
  }
  return null;
}

/** The heads it is drawn in; a card of a task below has its name and its status in two parts. */
const HEAD = '.thread-light-head, .light-from, .thread-time-head, .org-thread-head, .ask-card';
const PARTS = ':scope > :is(.ask-card-question, .ask-card-title)';
const NAME = '.org-thread-title-words, .org-thread-title:not(.has-title-key), .thread-time-name, .light-from-name';
/** A line that is cut anyway. */
const CUT_LINE = '.thread-light-latest, .light-from-latest';
const CLOSE = ':scope > :is(.org-thread-close, .ask-card-close), :scope > .ask-card > .ask-card-close';
const KEYS = 'button, a[href], input, textarea, select, svg, img, i, [role="button"]';
/** On the seat while it says its number alone, and while it lies on the name's last words (thread-light-foot.css); on the line that ends sooner for it. */
const SHORT = 'data-short', OVER = 'data-over', ENDS = 'data-ends-sooner';

const boxOf = (r: DOMRect): Box => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });

/** What one reading of a head keeps: how each element clips what is in it, and where it stands. */
interface Read { facts: ClipFactsCache; boxes: Map<Element, Box> }

/** What shows of `r`, a box of `from`, in `of`: each of them that clips it shows no more than itself (clip-ancestors.ts). */
function shownOf(r: Box, from: Element, of: Element, read: Read): Box | null {
  let box = r;
  for (const { el, x, y } of clippingAncestors(from, { self: true, stop: of.parentElement, cache: read.facts })) {
    let by = read.boxes.get(el);
    if (!by) read.boxes.set(el, by = boxOf(el.getBoundingClientRect()));
    if (x) box = { ...box, left: Math.max(box.left, by.left), right: Math.min(box.right, by.right) };
    if (y) box = { ...box, top: Math.max(box.top, by.top), bottom: Math.min(box.bottom, by.bottom) };
  }
  return box.right - box.left > HAIR && box.bottom - box.top > HAIR ? box : null;
}

/** Every word and key drawn in `part`, `seat` left out; `name`'s words apart, too. A name he can press is its words, not its box. */
function readPart(part: Element, seat: Element, name: Element | null, taken: Box[], words: Box[]): void {
  const kept: Read = { facts: new Map(), boxes: new Map() }, range = document.createRange();
  const walk = document.createTreeWalker(part, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) => (n === seat ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n instanceof Element ? n : null, inName = !!name?.contains(n);
    if (el ? inName || !el.matches(KEYS) : !n.textContent?.trim()) continue;
    if (!el) range.selectNodeContents(n);
    for (const r of (el ?? range).getClientRects()) {
      const box = shownOf(boxOf(r), el ?? n.parentElement ?? part, part, kept);
      if (!box) continue;
      taken.push(box);
      if (inName) words.push(box);
    }
  }
}

/** `line` ends `by` px sooner, and the room it had stays beside it: as wide with that room as it was, so nothing next to it moves. */
function endSooner(line: HTMLElement, by: number): void {
  const wide = line.getBoundingClientRect().width, css = getComputedStyle(line), less = Math.min(wide, by);
  const set = {
    ...(css.display === 'inline' ? { display: 'inline-block', 'vertical-align': 'bottom' } : /box/.test(css.display) ? { display: 'block' } : {}),
    'box-sizing': 'border-box', flex: 'none', width: `${wide - less}px`, 'max-width': 'none', 'margin-inline-end': `${(parseFloat(css.marginInlineEnd) || 0) + less}px`,
    overflow: 'clip', 'white-space': 'nowrap', 'text-overflow': 'ellipsis',
  };
  for (const [name, value] of Object.entries(set)) line.style.setProperty(name, value);
  line.setAttribute(ENDS, Object.keys(set).join(' '));
}

/** All it did to the head taken back. */
export function unseat(head: Element | null): void {
  for (const x of head?.querySelectorAll<HTMLElement>(`[${ENDS}]`) ?? []) {
    for (const name of x.getAttribute(ENDS)!.split(' ')) x.style.removeProperty(name);
    x.removeAttribute(ENDS);
  }
}

/** The head `seat` is drawn in. */
export const headOf = (seat: Element): HTMLElement | null => seat.closest<HTMLElement>(HEAD);

/** Puts `seat`, the key in it as wide as it is, where it stands in `head`. */
export function seatNews(seat: HTMLElement, head: HTMLElement): void {
  unseat(head);
  seat.removeAttribute(SHORT);
  seat.removeAttribute(OVER);
  const face = seat.firstElementChild, on = seat.offsetParent;
  if (!face || !on) return;
  const split = [...head.querySelectorAll<HTMLElement>(PARTS)], parts = split.length ? split : [head], main = parts.find((x) => x.querySelector(NAME)) ?? head;
  const found = main.querySelector<HTMLElement>(NAME), name = found?.querySelector('input, textarea') ? null : found, pinned = getComputedStyle(main).position === 'sticky';
  const css = getComputedStyle(main), edge = main.getBoundingClientRect(), area = { left: edge.left + parseFloat(css.paddingLeft), right: edge.right - parseFloat(css.paddingRight) };
  const read = () => {
    const taken: Box[] = [], words: Box[] = [];
    for (const part of parts) readPart(part, seat, name, taken, words);
    for (const x of head.closest('.org-thread')?.querySelectorAll(CLOSE) ?? []) taken.push(boxOf(x.getBoundingClientRect()));
    const own = linesOf(words), last = own.at(-1) ?? edge.top;
    // The lines under a pinned name go as he scrolls, and the key would go with them.
    const under = pinned ? [] : linesOf(taken).filter((mid) => mid > last + HAIR && mid < edge.bottom);
    return { taken, own, under, words };
  };
  const sized = () => { const r = face.getBoundingClientRect(); return { wide: Math.ceil(r.width), tall: r.height }; };
  const place = () => { const { taken, own, under } = read(); return seatIn(area, [...own, ...under], taken, sized()); };
  let at = place();
  if (!at) { seat.setAttribute(SHORT, ''); at = place(); }
  if (!at) {
    // A low room above a chat leaves the latest line out (top-thread-light.css): one that is not drawn has no room to give.
    const cut = pinned ? null : main.querySelector<HTMLElement>(CUT_LINE), { taken, own, words } = read(), line = cut?.getClientRects().length ? cut : own.length === 1 ? name : null;
    if (line) { endSooner(line, sized().wide + 2 * GAP); at = place(); }
    if (!at && words.length) { unseat(head); seat.setAttribute(OVER, ''); at = seatIn(area, own.slice(-1), taken.filter((x) => !words.includes(x)), sized()); }
  }
  const from = on.getBoundingClientRect();
  seat.style.visibility = at ? '' : 'hidden';
  if (at) { seat.style.left = `${at.left - from.left - on.clientLeft + on.scrollLeft}px`; seat.style.top = `${at.top - from.top - on.clientTop + on.scrollTop}px`; }
}
