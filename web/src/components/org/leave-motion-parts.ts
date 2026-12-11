/**
 * The parts of a thread card's close that every surface's run shares (leave-motion.ts): his own
 * leaves, the scroll keeper's stand-down and the lists a copy is placed in (both counted, as two
 * closes can overlap on one box), the glide each row is on, and the small reads of the DOM.
 */
import { inputPressedAt } from '@/utils/input-time';
import { SCROLL_HELD_ATTR, SCROLL_RELEASED_EVENT } from '@/hooks/scroll-anchor';
import { focusReads } from './useThreadsHold';

/** A thread card on every surface: the node's own, a task below's, a merged record, a folded line. */
export const CARD_ROWS = '[data-testid="org-thread"][data-thread-id]';
/**
 * Every way a list draws a thread, by its id (escaped): its card (never its Watching copy), its
 * move's line, or its title before its card draws. A card gone while its thread is drawn in one of these did not leave, it changed its
 * look (a move to another group's line): no close motion, no room kept.
 * tests/web/thread-close-motion-guard.test.ts reads this list.
 */
export const drawnAs = (q: string): string => [
  `${CARD_ROWS}[data-thread-id="${q}"]:not([data-copy])`,
  `[data-testid="org-thread-move-note"][data-moved-id="${q}"]`,
  // A card not drawn yet (cards-soon.tsx): its title, until the card draws.
  `[data-testid="org-thread-soon"][data-thread-id="${q}"]`,
].join(', ');
/**
 * One answer of a card he can acknowledge alone (thread-reply-entries.tsx), by the id its Acknowledge
 * sends (`data-ack-id`, the thread's ack_answers): when he acknowledges it and the card stays, the
 * entry leaves the card with the same close as a card (leave-motion.ts). Any row that carries its own
 * Acknowledge of one part of a thread carries these two attributes
 * (tests/web/thread-close-motion-guard.test.ts reads every such button from the source).
 */
export const ENTRY_ROWS = '[data-entry][data-ack-id]';
/** The entry `ack` of thread `t` (both escaped) drawn live in a card, its copies too. */
export const entryDrawnAs = (t: string, ack: string): string => `${CARD_ROWS}[data-thread-id="${t}"] [data-ack-id="${ack}"]`;
/** A copy that holds over the card that took its place (a swap): what follows it takes no click while it covers it (thread-close-motion.css). */
export const COVERS_ATTR = 'data-covers';
/** Marks a card on its way out (and keeps it out of every query for a live card). */
export const LEAVING_ATTR = 'data-leaving';
/** Tells the page a card's copy (or the surface around it) no longer holds its room: it is out of the flow, or gone. */
export const LEFT_FLOW_EVENT = 'walnut:leave-left-flow';
/** More cards than this gone in one batch is a redraw, not a close. */
export const MAX_AT_ONCE = 3;
/** A removal this soon after a click outside every card is his own change of the view. */
export const VIEW_CHANGE_MS = 400;
/** How long his own action on a card counts as his (a write the server answers late, flag leave-at-once off). */
const OWN_LEAVE_MS = 30_000;

// ---------- his own leaves (useLeaveCard.ts) ----------

/** Each thread he just took away himself: when (performance.now()). */
const ownLeaves = new Map<string, number>();

/**
 * He took this thread's card away himself (useLeaveCard): its close is his, never held for the
 * pointer. With the switch off (`on` false) nothing is written: nothing would read it. Returns the
 * undo his write's refusal calls: only an accepted write makes a leave his (2026-12-07: a press the
 * server refused was still his when the node moved the card a few seconds later, so its leave was
 * logged and drawn as his Acknowledge).
 */
export function noteOwnLeave(threadId: string, on: boolean): () => void {
  if (!on) return NO_UNDO;
  const now = performance.now();
  pruneOwnLeaves(now);
  // Timed from the press itself when this runs in its handler (the event reached the page a moment before).
  const at = input && now - input.at < INPUT_MS ? input.at : now;
  const was = ownLeaves.get(threadId);
  ownLeaves.set(threadId, at);
  return () => { if (ownLeaves.get(threadId) !== at) return; if (was === undefined) ownLeaves.delete(threadId); else ownLeaves.set(threadId, was); };
}

const NO_UNDO = (): void => {};

function pruneOwnLeaves(now: number): void {
  for (const [id, at] of ownLeaves) if (now - at > OWN_LEAVE_MS) ownLeaves.delete(id);
}

/** How many of his own leaves are kept now (tests/web/leave-motion-costs.test.ts). */
export const ownLeaveCount = (): number => ownLeaves.size + ownEntries.size;

/** Each answer of a card he acknowledged alone, by thread and the id its Acknowledge sent: when. */
const ownEntries = new Map<string, number>();
const entryKey = (threadId: string, ackId: string) => `${threadId}\n${ackId}`;

/** He acknowledged these answers of the card alone (the card stays): each leaves with the close motion. Off: nothing is written. Returns the undo of a refused write (noteOwnLeave). */
export function noteOwnEntryAcks(threadId: string, ackIds: readonly string[], on: boolean): () => void {
  if (!on) return NO_UNDO;
  const now = performance.now();
  for (const [k, at] of ownEntries) if (now - at > OWN_LEAVE_MS) ownEntries.delete(k);
  const at = input && now - input.at < INPUT_MS ? input.at : now;
  const was = new Map(ackIds.map((id) => [entryKey(threadId, id), ownEntries.get(entryKey(threadId, id))] as const));
  for (const k of was.keys()) ownEntries.set(k, at);
  return () => {
    for (const [k, before] of was) {
      if (ownEntries.get(k) !== at) continue;
      if (before === undefined) ownEntries.delete(k); else ownEntries.set(k, before);
    }
  };
}

/**
 * The read his accepted Acknowledge of answers starts lands this soon after the server took it (ms):
 * a card that leaves later is the node's doing, not his (2026-12-07: the node moved a card to Needs you
 * seconds after his press on one of its boxes, and its leave was his, so it never stayed to say so).
 */
export const ANSWERED_MS = 3_000;
/** When the server took his Acknowledge of answers of each thread (performance.now()). */
const answered = new Map<string, number>();

/** The server took his Acknowledge of answers of this thread (useLeaveCard.ts patchCard). */
export function entryAcksAnswered(threadId: string, now: number = performance.now()): void {
  for (const [id, at] of answered) if (now - at > OWN_LEAVE_MS) answered.delete(id);
  answered.set(threadId, now);
}

/**
 * When he last acknowledged answers of one of these threads (one alone, or all of a card), or null:
 * a card his Acknowledge of its answers takes away (a Working card drawn for him for an unread
 * answer, back in Working once it is read) is his own leave of it too, until ANSWERED_MS after the
 * server took it.
 */
export function answersLeftByHimAt(ids: readonly string[]): number | null {
  const now = performance.now();
  let at: number | null = null;
  for (const [k, t] of ownEntries) {
    const id = k.slice(0, k.indexOf('\n'));
    if (now - t > OWN_LEAVE_MS || !ids.includes(id)) continue;
    const took = answered.get(id);
    if (took !== undefined && took >= t && now - took > ANSWERED_MS) continue;
    at = Math.max(at ?? 0, t);
  }
  return at;
}

/** A look of a thread in a list that is no card of it: its move's line ("Moved to"), its folded line. */
export const LINE_LOOKS = '[data-testid="org-thread-move-note"], [data-user-folded]';

/** When he acknowledged this answer of the thread alone, or null. */
export function entryLeftByHimAt(threadId: string, ackId: string): number | null {
  const at = ownEntries.get(entryKey(threadId, ackId));
  return at !== undefined && performance.now() - at <= OWN_LEAVE_MS ? at : null;
}

/** His last press (a click, a key): when, and whether it was a click outside every card (his own change of the view). */
let input: { at: number; outside: boolean } | null = null;
/** A press this recent is the one a handler running now answers. */
const INPUT_MS = 100;
let watching = false;

/** Listens for his presses on the page (once, with the first surface's run). */
export function watchInput(): void {
  if (watching) return;
  watching = true;
  // Only a click changes the view: a key typed in the chat's box while a card leaves is no change of it.
  // On the page's own clock (inputPressedAt): a stamp on another clock (macOS WebKit under automation
  // gave about 8.2e11 ms) would start every close's fade in the far future, a copy left for good.
  document.addEventListener('click', (e) => { input = { at: inputPressedAt(e), outside: !(e.target instanceof Element) || !e.target.closest(CARD_ROWS) }; }, true);
  document.addEventListener('keydown', (e) => { input = { at: inputPressedAt(e), outside: false }; }, true);
  // Where the pointer rests, for every list: a close held for the card under it (leave-motion.ts).
  const onPointer = (e: PointerEvent) => { pointer = { x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch' }; };
  document.addEventListener('pointermove', onPointer, { capture: true, passive: true });
  document.addEventListener('pointerover', onPointer, { capture: true, passive: true });
  document.documentElement.addEventListener('pointerleave', () => { pointer = null; }, { passive: true });
  document.addEventListener('visibilitychange', () => { for (const fn of [...onVisibility]) fn(); });
}

/**
 * Each run's end of what it plays, at a change of the page's visibility: a hidden page draws no frame,
 * so a close it was playing would stall as a grey shell until he comes back.
 */
const onVisibility = new Set<() => void>();
export function whenVisibilityChanges(fn: () => void): () => void {
  onVisibility.add(fn);
  return () => { onVisibility.delete(fn); };
}

let pointer: { x: number; y: number; touch: boolean } | null = null;
/** Where the pointer rests on the page, or null: off it, or not seen yet. `touch`: a finger, which rests nowhere once lifted. */
export const pointerNow = (): { x: number; y: number; touch: boolean } | null => pointer;

/** The card is under the pointer as the browser sees it (`:hover`; a page that cannot tell says yes). */
export function hovered(card: Element): boolean {
  try { return card.matches(':hover'); } catch { return true; }
}
/** The window is his to read: it holds the focus (a page that cannot tell says yes). */
export const windowHis = (): boolean => typeof document.hasFocus !== 'function' || document.hasFocus();

/** When he last clicked outside every card (performance.now() time), or -Infinity. */
export function viewChangedAt(): number {
  return input?.outside ? input.at : -Infinity;
}

/** When he took one of these threads' cards away himself, or null: none of them is his (lately). */
export function leftByHimAt(ids: readonly string[]): number | null {
  pruneOwnLeaves(performance.now());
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
    if (hit && root.contains(hit) && hovered(hit)) return hit;
  }
  const a = document.activeElement;
  return a && a !== document.body && root.contains(a) && focusReads(a) ? a : null;
}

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

const FOCUS_TARGETS = 'button:not([disabled]), a[href]';
/** A card's head: what opens it, the first control a focus that moves on to it takes. */
const CARD_HEAD = '.org-thread-head';
/** A card's x (it folds the card): the last control a moving focus takes. */
const CARD_FOLD = '.org-thread-close';

/**
 * The focus a card held as it left goes to the nearest control of another card that is in view now
 * and once the cards below moved up by `shift`, else to a group's head in view.
 */
export function focusNearest(root: HTMLElement, el: HTMLElement, live: readonly HTMLElement[], br: DOMRect | null, shift: number): void {
  const top = Math.max(br?.top ?? 0, 0);
  const bottom = Math.min(br?.bottom ?? window.innerHeight, window.innerHeight);
  const inView = (r: DOMRect, dy: number) => r.height > 0 && r.top >= top && r.bottom <= bottom && r.top - dy >= top && r.bottom - dy <= bottom;
  const cards = live.filter((c) => c.getClientRects().length > 0);
  const below = cards.filter((c) => el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING);
  const above = cards.filter((c) => el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING).reverse();
  for (let k = 0; k < Math.max(below.length, above.length); k++) {
    for (const [card, dy] of [[below[k], shift], [above[k], 0]] as const) {
      if (!card) continue;
      // Never a control of what is on its way out inside it (an answer leaving its card): it takes no focus.
      const ctrls = Array.from(card.querySelectorAll<HTMLElement>(FOCUS_TARGETS)).filter((c) => c.getClientRects().length > 0 && !c.closest(`[${LEAVING_ATTR}]`));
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
