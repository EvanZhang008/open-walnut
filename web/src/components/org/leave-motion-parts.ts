/**
 * The parts of a thread card's close that every surface's run shares (leave-motion.ts): the scroll
 * keeper's stand-down and the lists a copy is placed in (both counted, as two
 * closes can overlap on one box), the glide each row is on, and the small reads of the DOM. His own
 * leaves and his input: leave-input.ts; the names a close shares: leave-motion-names.ts.
 */
import { SCROLL_HELD_ATTR, SCROLL_RELEASED_EVENT } from '@/hooks/scroll-anchor';
import { focusReads } from './useThreadsHold';
import { LIST_BAR } from './thread-focus';
import { CARD_ROWS, LEAVING_ATTR, LEFT_FLOW_EVENT, VIEW_CHANGE_MS } from './leave-motion-names';
import { hovered, pointerNow, viewChangedAt, windowHis } from './leave-input';
import { STAY_LIVE_SELECTOR } from '@/utils/stay-live';
// The names and his input, each in its own file now; still given from here for every reader of the parts.
export { CARD_ROWS, drawnAs, ENTRY_ROWS, entryDrawnAs, COVERS_ATTR, COVER_LIST_ATTR, COVER_LIST_PROPS, LEAVING_ATTR, LEFT_FLOW_EVENT, MAX_AT_ONCE, VIEW_CHANGE_MS } from './leave-motion-names';
export { noteOwnLeave, heldNoLeave, ownLeaveCount, noteOwnEntryAcks, ANSWERED_MS, entryAcksAnswered, answersLeftByHimAt, LINE_LOOKS, entryLeftByHimAt, watchInput, whenVisibilityChanges, pointerNow, hovered, windowHis, viewChangedAt, leftByHimAt } from './leave-input';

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

/** A copy of a card or of an answer on its way out (markLeaving). */
export const COPY_ROWS = '[data-testid="thread-leaving"], [data-testid="thread-entry-leaving"]';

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

/** The glide each row is on now (or its still wait for it: holdStill): a later close starts it again from where it is drawn. */
export const slides = new WeakMap<Element, Animation>();
export function stopSlide(el: Element): void {
  const a = slides.get(el);
  if (!a) return;
  slides.delete(el);
  a.cancel();
  letGo(el as HTMLElement, a);
}

/**
 * A row held where it stood, until its glide's time, by a translate of whole pixels in its own style
 * (and its clip, for a row whose edges glide apart: leave-glide.ts). Painted as it was: an animation
 * of its translate, even a paused one, and a will-change put it on a layer of its own, which in
 * Chromium draws its icons and round corners a few levels apart (about 120 pixels of a card,
 * 2026-12-05). One hold a row at a time (the clock that holds it, `by`): a later close lets it go
 * first, and a close that ends never lets go of a row another one holds now (2026-12-05 review: two
 * closes saving and restoring each other's value left a row's style set for good).
 */
const stills = new WeakMap<HTMLElement, { by: Animation; translate: string; clipPath: string }>();
export function holdStill(el: HTMLElement, from: Keyframe, by: Animation): void {
  const was = stills.get(el) ?? { translate: el.style.translate, clipPath: el.style.clipPath };
  stills.set(el, { by, translate: was.translate, clipPath: was.clipPath });
  el.style.translate = String(from.translate ?? '');
  if (from.clipPath !== undefined) el.style.clipPath = String(from.clipPath);
}
/** The hold of `by` (when it still holds the row) ends: the row has what it had before. */
export function letGo(el: HTMLElement, by: Animation): void {
  const s = stills.get(el);
  if (!s || s.by !== by) return;
  stills.delete(el);
  el.style.translate = s.translate;
  el.style.clipPath = s.clipPath;
}

// ---------- pure-ish helpers on the DOM ----------

/**
 * The pointer rests on a card of `root` below `el`. `still`: at the end of a hold, the pointer really is
 * there yet: a mouse (a lifted finger rests nowhere), the card under it hovered, the window his.
 */
export function pointerBelow(root: HTMLElement, el: HTMLElement, still = false): boolean {
  const pointer = pointerNow();
  if (!pointer || (still && (pointer.touch || !windowHis()))) return false;
  const hit = document.elementFromPoint(pointer.x, pointer.y);
  const card = hit && root.contains(hit) ? hit.closest(CARD_ROWS) : null;
  return !!card && !!(el.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING) && (!still || hovered(card));
}

/** What a commit took out of a root and drew in it (a run's MutationObserver records): the rows removed, the rows with a card that came, and the rest that came. */
export function recordsOf(records: readonly MutationRecord[]): { taken: Removed[]; arrivals: Set<Node>; others: HTMLElement[] } {
  const taken: Removed[] = [];
  const arrivals = new Set<Node>();
  const others: HTMLElement[] = [];
  for (const rec of records) {
    if (rec.type !== 'childList') continue;
    rec.addedNodes.forEach((n) => {
      if (!(n instanceof HTMLElement) || n.hasAttribute(LEAVING_ATTR) || !n.isConnected) return;
      if (cardsIn(n).length) arrivals.add(n); else others.push(n);
    });
    rec.removedNodes.forEach((n) => { if (n instanceof HTMLElement && !n.hasAttribute(LEAVING_ATTR)) taken.push({ node: n, parent: rec.target, prev: rec.previousSibling, next: rec.nextSibling }); });
  }
  return { taken, arrivals, others };
}

/** A node React removed, and where it stood. */
export interface Removed { node: HTMLElement; parent: Node; prev: Node | null; next: Node | null }

/**
 * Put a removed node back where it stood, inside `root`: after the node before it, or first; else
 * before the node after it, or last (none of them where they were: no place, false).
 */
export function reinsert(r: Removed, root: HTMLElement): boolean {
  const { node, parent } = r;
  if (!(parent instanceof HTMLElement) || !parent.isConnected || !(parent === root || root.contains(parent))) return false;
  let at: Node | null;
  if (!r.prev) at = parent.firstChild;
  else if (r.prev.parentNode === parent) at = r.prev.nextSibling;
  else if (!r.next) at = null;
  else if (r.next.parentNode === parent) at = r.next;
  else return false;
  parent.insertBefore(node, at);
  return true;
}

export function cardsIn(node: HTMLElement): HTMLElement[] {
  return node.matches(CARD_ROWS) ? [node] : Array.from(node.querySelectorAll<HTMLElement>(CARD_ROWS));
}

/** A removal now follows his click outside every card: his own change of the view (a fold, a filter, another view). */
export const hisViewChange = (): boolean => performance.now() - viewChangedAt() < VIEW_CHANGE_MS;

/**
 * What React removed around a copy is a change of the view, never the shell of a card on its way out:
 * it still holds a live card (a copy reads as none: markLeaving), so cards went with it that play no
 * close (a group folded, the list of another view, a filter), or it follows his click outside every
 * card. The one test for every such removal: nothing of it is put back, the copies in it go with it.
 */
export const viewChange = (r: Removed): boolean => cardsIn(r.node).length > 0 || hisViewChange();

/** The gap a flex or grid list keeps between its rows. */
export function gapOf(el: Element | null): number {
  if (!el) return 0;
  const cs = getComputedStyle(el);
  return /flex|grid/.test(cs.display) ? parseFloat(cs.rowGap) || 0 : 0;
}

/** `n` is drawn right beside `el`, in the same box. */
export function besideOf(el: Element, n: Element): boolean {
  return el.parentNode === n.parentNode && (el.previousElementSibling === n || el.nextElementSibling === n);
}
/**
 * What was held unseen beside a card on its way out shows again, as it was; a row kept as it stood
 * (`display` null: leave-own-rows.ts keepTaken) goes. One that is part of a copy now, or out of the
 * page with what React took away (its card leaving meanwhile, about to be its copy), stays as it
 * stands: the copy draws it as it was on screen. Returns the rows it showed.
 */
export function showAgain(hid: Array<{ el: HTMLElement; display: string | null }>): HTMLElement[] {
  const shown: HTMLElement[] = [];
  for (const h of hid.splice(0)) {
    if (!h.el.isConnected || h.el.parentElement?.closest(`[${LEAVING_ATTR}]`)) continue;
    if (h.display === null) h.el.remove(); else { h.el.style.display = h.display; shown.push(h.el); }
  }
  return shown;
}

/**
 * Where a close's glide is seen: the window, then the room the closing card gives up (`closing`, its
 * height: a card taller than the window pulls up what sat past it), then one screen more.
 */
export interface Near { top: number; bottom: number }
export const nearView = (closing = 0): Near => ({ top: 0, bottom: window.innerHeight + closing + window.innerHeight });

/**
 * Everything a card's leaving the flow moves that is seen moving: what follows it, at each level up
 * to `scope`, within `near`. Below it, so is all that follows in the flow: that takes its new place
 * as it is, with no glide (a close in a list of 200 cards glides the few on screen). `before`: what
 * stands before it instead, when the scroll takes the gap and that comes down into its place
 * (readsBelow); above the first one that ends past `near.top`, so does all before it.
 */
export function followersOf(el: HTMLElement, scope: Element, near: Near, before = false): HTMLElement[] {
  const out: HTMLElement[] = [];
  let past = false;
  const add = (s: Element) => {
    if (past || !(s instanceof HTMLElement)) return;
    const cs = getComputedStyle(s);
    // A box drawn as its children (the chat's stack around its timeline): they are what moves.
    if (cs.display === 'contents') { for (const c of before ? Array.from(s.children).reverse() : Array.from(s.children)) add(c); return; }
    // A sticky row is in the flow: it moves with the rows beside it, and its glide starts where it is
    // drawn (stuck at an edge that holds it, it does not move and has none). Left out, it jumped to its
    // place while the rows above it still glided up over it (2026-12-09: a boxed card's actions row,
    // sticky while it holds "Acknowledge n replies", under the box below the one he acknowledged, 14 px).
    if (cs.display === 'none' || cs.position === 'fixed') return;
    // Placed apart from the flow, it stays where it is, unless it is a box that scrolls by itself: its
    // content moves when the room it pads its top by goes (the chat's timeline under a floating top).
    const apart = cs.position === 'absolute';
    if (apart && cs.overflowY !== 'auto' && cs.overflowY !== 'scroll') return;
    // Above it, a row still gliding from a close before this one is drawn short of where it goes: it
    // moves with the rest, from where it is drawn (2026-12-06: left out, it came down over the row below).
    if (before && slides.has(s)) { out.push(s); return; }
    const r = s.getBoundingClientRect();
    if (before ? r.bottom <= near.top : r.top >= near.bottom) { if (!apart) past = true; return; }
    if (before ? r.top >= near.bottom : r.bottom <= near.top) return;
    out.push(s);
  };
  for (let node: HTMLElement | null = el; node && !past && node !== scope && node !== document.body; node = node.parentElement) {
    if (before) for (let s = node.previousElementSibling; s && !past; s = s.previousElementSibling) add(s);
    else for (let s = node.nextElementSibling; s && !past; s = s.nextElementSibling) add(s);
  }
  return out;
}

/**
 * What he reads in `root` as a card leaves its flow: the element under his resting pointer (a mouse,
 * the window his, the element hovered), else the one holding a focus he reads by (focusReads); null
 * for neither.
 */
export function readAt(root: HTMLElement): Element | null {
  const p = pointerNow();
  if (p && !p.touch && windowHis()) {
    const hit = document.elementFromPoint(p.x, p.y);
    if (hit && root.contains(hit) && hovered(hit)) return overList(hit) ? null : hit;
  }
  const a = document.activeElement;
  return a && a !== document.body && root.contains(a) && focusReads(a) && !overList(a) ? a : null;
}

/**
 * In the list's bar kept at the top of its view (thread-focus.ts LIST_BAR): it stands over the cards he
 * reads, first in the page though it is no row of theirs, so it names no place among them. Read as a
 * place, every card that left under it let the cards in his view glide up (2026-12-20, with made-up
 * cards: his Clear all in that bar, his pointer resting on it, took a card out above his view and the
 * card in it glided 337 px up; by the keyboard, or his pointer moved off, the scroll took the gap).
 */
const overList = (el: Element): boolean => !!el.closest(`[${LIST_BAR}]`);

/**
 * The scroll takes the gap `el` leaves, so what he reads keeps its place (2026-12-05, a recording:
 * his Acknowledge of a card 880 px tall, its top 521 px above the view, glided the card under his
 * pointer 885 px up and out of the view after the hold): he reads a row after it (readAt), or no row
 * at all while its top is above the view of `box` (the next card would start out of view). A row he
 * reads before it, or `el` whole in view with no row read: the rows below glide up into its place.
 */
export function readsBelow(el: HTMLElement, root: HTMLElement, box: HTMLElement): boolean {
  const at = readAt(root);
  if (at && !el.contains(at) && !at.contains(el)) return !!(el.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING);
  return el.getBoundingClientRect().top < box.getBoundingClientRect().top - 0.5;
}

/** The copy reads as no card to anything that looks for one (a test, the scroll keeper, a focus); an answer's copy reads as `testid`. */
export function markLeaving(el: HTMLElement, testid = 'thread-leaving'): string[] {
  const ids = cardsIn(el).map((c) => c.dataset.threadId!).filter(Boolean);
  for (const n of [el, ...Array.from(el.querySelectorAll<HTMLElement>('[data-testid], [id], [data-thread-id], [data-peek-row]'))]) {
    n.removeAttribute('id');
    n.removeAttribute('data-testid');
    n.removeAttribute('data-peek-row');
    if (n.dataset.threadId) { n.dataset.leavingId = n.dataset.threadId; delete n.dataset.threadId; }
  }
  el.setAttribute(LEAVING_ATTR, '');
  el.setAttribute('aria-hidden', 'true');
  el.dataset.testid = testid;
  el.inert = true;
  // The keys of a greyed card or box in it stay off as the copy goes: its label's quiet (stay-label.tsx
  // quietControls) was put back as the card unmounted, and a decision's choices are drawn under the grey
  // (2026-12-12 UI review r2), so they keep the family's off look, never turn white or blue on the way out.
  const greyed = el.matches('[data-ack-stay], [data-ack-stay-box]') ? [el] : [];
  for (const g of [...greyed, ...Array.from(el.querySelectorAll<HTMLElement>('[data-ack-stay], [data-ack-stay-box]'))]) {
    // The stay's own keys and a key marked live are left as they are (a copy's "Moved to" link still opens).
    for (const k of Array.from(g.querySelectorAll<HTMLElement>('.btn'))) if (!k.closest('.thread-ack-stay-label, [data-stay-live]')) k.setAttribute('aria-disabled', 'true');
  }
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

/** A card closed above the one under his pointer keeps its room at most this long (leave-motion.ts). */
export const HELD_MS = 4_000;
/** Past HELD_MS with the pointer still on the card he reads: how often it looks again whether he left. */
export const HELD_AGAIN_MS = 1_000;

/** A focus that went to nothing this long before its card left still counts as the card's. */
const FOCUS_LOST_MS = 1_000;

/**
 * The control of a root that holds the focus, or held it a moment ago: the focus went to nothing
 * (Chromium blurs a focused button right before React removes its card), it counts for a moment
 * still; gone elsewhere, it is no longer the root's (`away` hears it). Off (`listen` false): nothing is followed.
 */
export function focusKeeper(root: HTMLElement, listen: boolean, away?: () => void): { lost(): Element | null; stop(): void } {
  let last: Element | null = null;
  let blurredAt: number | null = null;
  const onIn = (e: FocusEvent) => { last = e.target instanceof Element ? e.target : null; blurredAt = null; };
  const onOut = (e: FocusEvent) => {
    if (e.relatedTarget instanceof Node) {
      if (!root.contains(e.relatedTarget)) { last = null; away?.(); }
      return;
    }
    blurredAt = performance.now();
  };
  if (listen) { root.addEventListener('focusin', onIn); root.addEventListener('focusout', onOut); }
  return {
    lost: () => {
      const active = document.activeElement;
      if (active && active !== document.body) return root.contains(active) ? active : null;
      const recent = blurredAt === null || performance.now() - blurredAt < FOCUS_LOST_MS;
      // Out of the page: it went with what React just removed from the root (a focus that left the root clears it).
      return recent && last && (root.contains(last) || !last.isConnected) ? last : null;
    },
    stop: () => { root.removeEventListener('focusin', onIn); root.removeEventListener('focusout', onOut); },
  };
}

/**
 * What a focus that moves on may take in another card. Its head is a pressable row, no `button`
 * (OrgThreads.tsx pressProps), so it is named here: left out, the first key of the card took the focus
 * instead, and since every card has a "+ Task" key that was a picker's key (2026-12-23).
 */
const FOCUS_TARGETS = 'button:not([disabled]), a[href], .org-thread-head[tabindex]:not([tabindex="-1"])';
/**
 * A key that only goes somewhere or opens a picker (utils/stay-live.ts STAY_LIVE on the key itself: a task
 * chip, "+ Task", the owner link, a thread id) is never the focus's way on: a second Enter would open what
 * he did not ask for. He reaches it with Tab.
 */
const takesFocusOn = (c: HTMLElement): boolean => !c.matches(STAY_LIVE_SELECTOR);
/** A card's head: what opens it, the first control a focus that moves on to it takes. */
const CARD_HEAD = '.org-thread-head';
/** A card's x (it folds the card): the last control a moving focus takes. */
const CARD_FOLD = '.org-thread-close';

/** `r` drawn, and wholly inside `v` from top to bottom, also once moved up by `dy`: in his view for the focus. */
export const wholeIn = (r: DOMRect, v: { top: number; bottom: number }, dy = 0): boolean => r.height > 0 && r.top >= v.top && r.bottom <= v.bottom && r.top - dy >= v.top && r.bottom - dy <= v.bottom;

/**
 * The focus a card held as it left goes to the nearest control of another card that is in view now
 * and once the cards below moved up by `shift`, else to a group's head in view.
 */
export function focusNearest(root: HTMLElement, el: HTMLElement, live: readonly HTMLElement[], br: DOMRect | null, shift: number): void {
  const v = { top: Math.max(br?.top ?? 0, 0), bottom: Math.min(br?.bottom ?? window.innerHeight, window.innerHeight) };
  const inView = (r: DOMRect, dy: number) => wholeIn(r, v, dy);
  const cards = live.filter((c) => c.getClientRects().length > 0);
  const below = cards.filter((c) => el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING);
  const above = cards.filter((c) => el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING).reverse();
  for (let k = 0; k < Math.max(below.length, above.length); k++) {
    for (const [card, dy] of [[below[k], shift], [above[k], 0]] as const) {
      if (!card) continue;
      // Never a control of what is on its way out inside it (an answer leaving its card): it takes no focus.
      const ctrls = Array.from(card.querySelectorAll<HTMLElement>(FOCUS_TARGETS)).filter((c) => c.getClientRects().length > 0 && !c.closest(`[${LEAVING_ATTR}]`) && takesFocusOn(c));
      // A card below from its top: its head first, never its x, which a second Enter would press to fold it.
      const rank = (c: Element) => (c.matches(CARD_HEAD) ? 0 : c.matches(CARD_FOLD) ? 2 : 1);
      if (dy) ctrls.sort((a, b) => rank(a) - rank(b));
      else ctrls.reverse().sort((a, b) => Number(a.matches(CARD_FOLD)) - Number(b.matches(CARD_FOLD)));
      const hit = ctrls.find((c) => inView(c.getBoundingClientRect(), dy));
      if (hit) { hit.focus({ preventScroll: true }); return; }
    }
  }
  const head = Array.from(root.querySelectorAll<HTMLElement>('[data-testid="org-thread-group-head"]')).find((h) => inView(h.getBoundingClientRect(), 0));
  head?.focus({ preventScroll: true });
}
