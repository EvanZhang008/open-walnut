/**
 * The parts of a thread card's close that every surface's run shares (leave-motion.ts): his own
 * leaves, the scroll keeper's stand-down and the lists a copy is placed in (both counted, as two
 * closes can overlap on one box), the glide each row is on, and the small reads of the DOM.
 */
import { SCROLL_HELD_ATTR, SCROLL_RELEASED_EVENT } from '@/hooks/scroll-anchor';

/** A thread card on every surface: the node's own, a task below's, a merged record, a folded line. */
export const CARD_ROWS = '[data-testid="org-thread"][data-thread-id]';
/** Marks a card on its way out (and keeps it out of every query for a live card). */
export const LEAVING_ATTR = 'data-leaving';
/** How long his own action on a card counts as his (a write the server answers late, flag leave-at-once off). */
const OWN_LEAVE_MS = 30_000;

// ---------- his own leaves (useLeaveCard.ts) ----------

/** Each thread he just took away himself: when (performance.now()). */
const ownLeaves = new Map<string, number>();

/** He took this thread's card away himself (useLeaveCard): its close is his, never held for the pointer. */
export function noteOwnLeave(threadId: string): void {
  ownLeaves.set(threadId, performance.now());
}

/** When he took one of these threads' cards away himself, or null: none of them is his (lately). */
export function leftByHimAt(ids: readonly string[]): number | null {
  const now = performance.now();
  for (const [id, at] of ownLeaves) if (now - at > OWN_LEAVE_MS) ownLeaves.delete(id);
  const at = ids.map((id) => ownLeaves.get(id)).filter((x): x is number => x !== undefined);
  return at.length ? Math.max(...at) : null;
}

// ---------- what a close holds while it runs, shared by every root on the page ----------

/** The scroll keeper of a box stands down while any close in it moves rows (counted). */
const holds = new WeakMap<HTMLElement, { n: number; ours: boolean; pending: number }>();
export function holdBox(box: HTMLElement): void {
  let h = holds.get(box);
  if (!h) { h = { n: 0, ours: false, pending: 0 }; holds.set(box, h); }
  if (h.pending) { cancelAnimationFrame(h.pending); h.pending = 0; }
  else if (h.n === 0) { h.ours = !box.hasAttribute(SCROLL_HELD_ATTR); if (h.ours) box.setAttribute(SCROLL_HELD_ATTR, ''); }
  h.n += 1;
}
export function releaseBox(box: HTMLElement): void {
  const h = holds.get(box);
  if (!h || h.n === 0) return;
  h.n -= 1;
  if (h.n > 0) return;
  if (!h.ours) { holds.delete(box); return; }
  // Two frames on, after the ResizeObservers of the frame that took the last row out of the flow:
  // the keeper picks afresh and never reads that change as a move of the row he reads.
  h.pending = requestAnimationFrame(() => {
    h.pending = requestAnimationFrame(() => {
      h.pending = 0;
      holds.delete(box);
      box.removeAttribute(SCROLL_HELD_ATTR);
      box.dispatchEvent(new Event(SCROLL_RELEASED_EVENT));
    });
  });
}

/** A list a card left the flow of: the box its copy is placed in, and its own layer (counted). */
const lifts = new WeakMap<HTMLElement, { n: number; position: string; isolation: string }>();
export function liftParent(p: HTMLElement): void {
  let l = lifts.get(p);
  if (!l) {
    l = { n: 0, position: p.style.position, isolation: p.style.isolation };
    lifts.set(p, l);
    if (getComputedStyle(p).position === 'static') p.style.position = 'relative';
    p.style.isolation = 'isolate';
  }
  l.n += 1;
}
export function dropParent(p: HTMLElement): void {
  const l = lifts.get(p);
  if (!l) return;
  l.n -= 1;
  if (l.n > 0) return;
  lifts.delete(p);
  p.style.position = l.position;
  p.style.isolation = l.isolation;
}

/** The glide each row is on now: a later close starts it again from where it is drawn. */
export const slides = new WeakMap<Element, Animation>();
export function stopSlide(el: Element): void {
  const a = slides.get(el);
  if (!a) return;
  slides.delete(el);
  a.cancel();
}

// ---------- pure-ish helpers on the DOM ----------

export function cardsIn(node: HTMLElement): HTMLElement[] {
  return node.matches(CARD_ROWS) ? [node] : Array.from(node.querySelectorAll<HTMLElement>(CARD_ROWS));
}

/** The gap a flex or grid list keeps between its rows. */
export function gapOf(el: Element | null): number {
  if (!el) return 0;
  const cs = getComputedStyle(el);
  return /flex|grid/.test(cs.display) ? parseFloat(cs.rowGap) || 0 : 0;
}

/** Everything a card's leaving the flow moves: what follows it, at each level up to `scope`. */
export function followersOf(el: HTMLElement, scope: Element): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let node: HTMLElement | null = el; node && node !== scope && node !== document.body; node = node.parentElement) {
    for (let s = node.nextElementSibling; s; s = s.nextElementSibling) {
      if (!(s instanceof HTMLElement)) continue;
      const cs = getComputedStyle(s);
      if (cs.display === 'none' || cs.position === 'absolute' || cs.position === 'fixed' || cs.position === 'sticky') continue;
      out.push(s);
    }
  }
  return out;
}

/** The copy reads as no card to anything that looks for one (a test, the scroll keeper, a focus). */
export function markLeaving(el: HTMLElement): string[] {
  const ids = cardsIn(el).map((c) => c.dataset.threadId!).filter(Boolean);
  for (const n of [el, ...Array.from(el.querySelectorAll<HTMLElement>('[data-testid], [id], [data-thread-id], [data-peek-row]'))]) {
    n.removeAttribute('id');
    n.removeAttribute('data-testid');
    n.removeAttribute('data-peek-row');
    if (n.dataset.threadId) { n.dataset.leavingId = n.dataset.threadId; delete n.dataset.threadId; }
  }
  el.setAttribute(LEAVING_ATTR, '');
  el.setAttribute('aria-hidden', 'true');
  el.dataset.testid = 'thread-leaving';
  el.inert = true;
  el.style.pointerEvents = 'none';
  return ids;
}

/** What was put back around a card on its way out: out of every query and the pointer, the card's copy itself left as it is. */
export function hideAround(el: HTMLElement): void {
  for (const n of [el, ...Array.from(el.querySelectorAll<HTMLElement>('[data-testid], [id], [data-thread-id], [data-peek-row]'))]) {
    if (n.closest(`[${LEAVING_ATTR}][data-testid="thread-leaving"]`)) continue;
    n.removeAttribute('id');
    n.removeAttribute('data-testid');
    n.removeAttribute('data-peek-row');
    if (n.dataset.threadId) { n.dataset.leavingId = n.dataset.threadId; delete n.dataset.threadId; }
  }
  el.setAttribute(LEAVING_ATTR, '');
  el.setAttribute('aria-hidden', 'true');
  el.inert = true;
  el.style.pointerEvents = 'none';
}
