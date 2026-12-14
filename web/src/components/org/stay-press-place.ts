/**
 * Where his last press on each old card of the new Threads screen was (request-view-old-cards.tsx), as an
 * offset from the card's top left: a greyed card's label that its usual place would draw out of his view
 * is drawn there instead (stay-label.tsx placeAtPress), so nothing scrolls the list for a stay (the task
 * owner, 2026-12-14: "no change just grey out overlay"; the key he pressed is in view by definition).
 * "In view" is the whole label: inside the list's view and every box that clips it, to the fractional pixel.
 */
import { CARD_ROWS } from './leave-motion-names';
import { clippingAncestors } from '@/utils/clip-ancestors';

const places = new Map<string, { dy: number; dx: number }>();

/** His press (a pointer down or a key) inside an old card: its control's place in that card, kept by card. */
export function notePress(target: EventTarget | null): void {
  if (!(target instanceof Element)) return;
  const card = target.closest<HTMLElement>(CARD_ROWS);
  const id = card?.dataset.threadId;
  if (!card || !id) return;
  const key = target.closest<HTMLElement>('button, a[href], input, textarea, select, [role="button"]') ?? (target as HTMLElement);
  const c = card.getBoundingClientRect();
  const k = key.getBoundingClientRect();
  places.set(id, { dy: k.top - c.top, dx: k.left - c.left });
}

/** His last press on the card `threadId`, as noted (none: no press of his noted there). */
export const pressPlaceOf = (threadId: string): { dy: number; dx: number } | undefined => places.get(threadId);

/** The part of the window `el` can be seen in: the window cut by every box around it that clips it (clip-ancestors.ts; the list's own box only sizes to its rows, the box that scrolls is further out). Each edge is the box's own fractional inner edge, never past it: clientHeight is rounded, so an edge read from it alone sat 0.25 px past the real one at 390 px (2026-12-14). */
export function viewOf(el: HTMLElement): { top: number; bottom: number; left: number; right: number } {
  let top = 0;
  let bottom = window.innerHeight;
  let left = 0;
  let right = window.innerWidth;
  for (const c of clippingAncestors(el)) {
    if (!(c.el instanceof HTMLElement) || (!c.x && !c.y)) continue;
    const r = c.el.getBoundingClientRect();
    const cs = getComputedStyle(c.el);
    if (c.y) {
      top = Math.max(top, r.top + c.el.clientTop);
      bottom = Math.min(bottom, r.top + c.el.clientTop + c.el.clientHeight, r.bottom - (parseFloat(cs.borderBottomWidth) || 0));
    }
    if (c.x) {
      left = Math.max(left, r.left + c.el.clientLeft);
      right = Math.min(right, r.left + c.el.clientLeft + c.el.clientWidth, r.right - (parseFloat(cs.borderRightWidth) || 0));
    }
  }
  return { top, bottom, left, right };
}

/** What of the label must be seen: its own box with every key in it (a key's margin may reach past the box). */
function extentOf(slot: HTMLElement): { top: number; bottom: number; left: number; right: number } {
  const s = slot.getBoundingClientRect();
  const e = { top: s.top, bottom: s.bottom, left: s.left, right: s.right };
  for (const k of Array.from(slot.children)) {
    const r = k.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    e.top = Math.min(e.top, r.top); e.bottom = Math.max(e.bottom, r.bottom); e.left = Math.min(e.left, r.left); e.right = Math.max(e.right, r.right);
  }
  return e;
}

/** Kept this far inside his view's edge once moved, so a layout's snap to a device pixel never cuts it. */
const EDGE = 2;

type Span = { top: number; bottom: number; left: number; right: number };
const meet = (a: Span, b: Span): Span => ({ top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom), left: Math.max(a.left, b.left), right: Math.min(a.right, b.right) });
const within = (e: Span, v: Span): boolean => e.top >= v.top && e.bottom <= v.bottom && e.left >= v.left && e.right <= v.right;
/** Where the label can be seen: the list's view of its card, cut by every box that clips the label as it is placed now (a box inside the card, the held field's, clips it too). */
const seenAt = (slot: HTMLElement, card: HTMLElement): Span => meet(viewOf(card), viewOf(slot));

/** Moves the label so its drawn extent stands at the press place, clamped into its view and its card; read back up to three times (out of the row's flow it may take another width, a layout may snap it to a pixel). */
function moveTo(slot: HTMLElement, card: HTMLElement, press: { dy: number; dx: number }): void {
  for (let pass = 0; pass < 3; pass++) {
    const view = seenAt(slot, card);
    const e = extentOf(slot);
    const c = card.getBoundingClientRect();
    // On its card, never over another: the card's own edges bound it too, across inside its padding (never on its border).
    const cs = getComputedStyle(card);
    const side = { left: c.left + (card.clientLeft || 0) + (parseFloat(cs.paddingLeft) || 0), right: c.right - (parseFloat(cs.borderRightWidth) || 0) - (parseFloat(cs.paddingRight) || 0) };
    const lo = { top: Math.max(c.top, view.top + EDGE), left: Math.max(side.left, view.left + EDGE) };
    const hi = { bottom: Math.min(c.bottom, view.bottom - EDGE), right: Math.min(side.right, view.right - EDGE) };
    const top = Math.max(Math.min(c.top + press.dy, hi.bottom - (e.bottom - e.top)), lo.top);
    const left = Math.max(Math.min(c.left + press.dx, hi.right - (e.right - e.left)), lo.left);
    const dy = top - e.top;
    const dx = left - e.left;
    if (Math.abs(dy) < 0.01 && Math.abs(dx) < 0.01) return;
    slot.style.top = `${(parseFloat(slot.style.top) || 0) + dy}px`;
    slot.style.left = `${(parseFloat(slot.style.left) || 0) + dx}px`;
  }
}

/** Out of the row's flow and of the label's own place rules, at its present place, positioned as `position` asks. */
function lift(slot: HTMLElement, position: 'absolute' | 'fixed'): void {
  const was = slot.getBoundingClientRect();
  const from = position === 'fixed' ? { top: 0, left: 0 } : (slot.offsetParent ?? slot.parentElement)!.getBoundingClientRect();
  Object.assign(slot.style, { position, top: `${was.top - from.top}px`, left: `${was.left - from.left}px`, right: 'auto', bottom: 'auto', transform: 'none', zIndex: '2', clipPath: '' });
  slot.dataset.atPress = position === 'fixed' ? 'fixed' : '';
}

/**
 * The label `slot` of a greyed card, once drawn: when any of it is outside his view, it is drawn where his
 * press on that card was (pressPlaceOf), inside the view and the card, never scrolled to. Left as the
 * layout put it when it is in view or no press of his was noted.
 * Placed by what is drawn, not by sums over its containing block: the style is set, the label read back
 * and moved by what it missed (2026-12-14 at 390 px: the key's margin drew it 4 px low in Chromium, and
 * WebKit placed it from the end of the held field's foot, past the card's edge). Its view is cut by every
 * box that clips it: a box inside the card that cannot hold it whole (the held field's box, cut 3 px by the
 * list's top at 390 px, is lower than the label) lets it go out of that box: it is drawn over the card,
 * fixed to the window where his press was, and kept with the card as he scrolls (followPress).
 */
export function placeAtPress(slot: HTMLElement): void {
  const card = slot.closest<HTMLElement>(CARD_ROWS);
  const press = card?.dataset.threadId ? pressPlaceOf(card.dataset.threadId) : undefined;
  // Drawn at all (a fixed label has no offsetParent, so that cannot tell).
  if (!card || !press || !slot.getClientRects().length) return;
  if (within(extentOf(slot), seenAt(slot, card))) return;
  if (slot.dataset.atPress === undefined) lift(slot, 'absolute');
  if (slot.dataset.atPress !== 'fixed') {
    moveTo(slot, card, press);
    if (within(extentOf(slot), seenAt(slot, card))) return;
    lift(slot, 'fixed');
  }
  moveTo(slot, card, press);
  keepWith(slot, card);
}

/** A label fixed to the window (placeAtPress): its place on the card, and the list's view it is cut to. */
const kept = new WeakMap<HTMLElement, { dy: number; dx: number }>();

function keepWith(slot: HTMLElement, card: HTMLElement): void {
  const s = slot.getBoundingClientRect();
  const c = card.getBoundingClientRect();
  kept.set(slot, { dy: s.top - c.top, dx: s.left - c.left });
  cutToView(slot, card);
}

/** A fixed label is cut by no box of the list: cut here where the list's view ends, as the list cuts its rows. */
function cutToView(slot: HTMLElement, card: HTMLElement): void {
  const v = viewOf(card);
  const n = slot.getBoundingClientRect();
  const cut = [v.top - n.top, n.right - v.right, n.bottom - v.bottom, v.left - n.left].map((x) => `${Math.max(0, x)}px`);
  slot.style.clipPath = cut.every((x) => x === '0px') ? '' : `inset(${cut.join(' ')})`;
}

/**
 * After a scroll of his (or a resize): a label fixed to the window moves with its card, as one in the
 * card's flow would, and is cut where the list's view ends, as the list cuts its rows. Nothing else moves.
 */
export function followPress(slot: HTMLElement): void {
  const card = slot.dataset.atPress === 'fixed' ? slot.closest<HTMLElement>(CARD_ROWS) : null;
  const at = kept.get(slot);
  if (!card || !at) return;
  const c = card.getBoundingClientRect();
  const s = slot.getBoundingClientRect();
  slot.style.top = `${(parseFloat(slot.style.top) || 0) + c.top + at.dy - s.top}px`;
  slot.style.left = `${(parseFloat(slot.style.left) || 0) + c.left + at.dx - s.left}px`;
  cutToView(slot, card);
}
