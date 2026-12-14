/**
 * Where his last press on each old card of the new Threads screen was (request-view-old-cards.tsx), as an
 * offset from the card's top left: a greyed card's label that its usual place would draw out of his view
 * is drawn there instead (stay-label.tsx placeAtPress), so nothing scrolls the list for a stay (the task
 * owner, 2026-12-14: "no change just grey out overlay"; the key he pressed is in view by definition).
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

/** The part of the window `el` can be seen in: the window cut by every box around it that clips it on its height (clip-ancestors.ts; the list's own box only sizes to its rows, the box that scrolls is further out). */
export function viewOf(el: HTMLElement): { top: number; bottom: number } {
  let top = 0;
  let bottom = window.innerHeight;
  for (const c of clippingAncestors(el)) {
    if (!c.y || !(c.el instanceof HTMLElement)) continue;
    const r = c.el.getBoundingClientRect();
    top = Math.max(top, r.top + c.el.clientTop);
    bottom = Math.min(bottom, r.top + c.el.clientTop + c.el.clientHeight);
  }
  return { top, bottom };
}

/**
 * The label `slot` of a greyed card, once drawn: when any of it is outside his view, it is drawn where his
 * press on that card was (pressPlaceOf), inside the view and the card, never scrolled to. Left as the
 * layout put it when it is in view or no press of his was noted.
 */
export function placeAtPress(slot: HTMLElement): void {
  const card = slot.closest<HTMLElement>(CARD_ROWS);
  const press = card?.dataset.threadId ? pressPlaceOf(card.dataset.threadId) : undefined;
  const parent = slot.offsetParent instanceof HTMLElement ? slot.offsetParent : null;
  if (!card || !press || !parent) return;
  const view = viewOf(card);
  const s = slot.getBoundingClientRect();
  if (s.top >= view.top && s.bottom <= view.bottom) return;
  const c = card.getBoundingClientRect();
  const p = parent.getBoundingClientRect();
  const top = Math.min(Math.max(c.top + press.dy, view.top), view.bottom - s.height);
  const left = Math.min(Math.max(c.left + press.dx, c.left), c.right - s.width);
  Object.assign(slot.style, { position: 'absolute', top: `${Math.round(top - p.top - parent.clientTop)}px`, left: `${Math.round(left - p.left - parent.clientLeft)}px`, right: 'auto', bottom: 'auto', transform: 'none', zIndex: '2' });
  slot.dataset.atPress = '';
}
