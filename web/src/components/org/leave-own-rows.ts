/**
 * What React draws, or takes away, because of his own leave while its copy still holds its room
 * (experiment threads_close_motion; leave-motion.ts). From his click until the copy leaves the flow,
 * nothing below it moves: a row his action adds waits unseen, a row it takes away stays as it stood
 * (inert, out of every query), and both change in the commit in which the copy leaves the flow,
 * where the glide of the rows below already covers the change (leave-motion-run.ts closeUp), or at
 * once when the close ends any other way (a cancel, an undo, a cut-short: finish). From that frame
 * to the glide's end no row is drawn over another: one that shows is one of the rows that glide, or
 * waits for their end (shownGlides); one taken away faded with the copy (keepTaken).
 *
 * Which rows, by where they are, not by what they are (tests/web/thread-ack-rows.ts lists every
 * row the cards and the list draw on a condition, and the guard fails on a new one):
 *  - one answer he acknowledged alone: any row added or taken away inside its own card, above or
 *    below it (the card's "Earlier" line and its count, "You asked", the other answers' own
 *    Acknowledge that gives way to the card's: 2026-12-05, a live recording, 21 to 51 px);
 *  - his card, or his answer: any row added or taken away after it in the list, in no other card (a
 *    group that did not exist before, its head and count: 30 px about 0.8 s into the hold; a row
 *    React draws anew in place of another, so the one waiting never leaves a gap behind the other).
 * A card drawn in the list (news, or a look of the thread: drawnAs), a row inside another card, and a
 * row above the copy are not his action's to hold: they change as they did before. Nor is a row
 * past where the close is seen (nearView, as its glide reads it): it moves nothing he sees, and
 * held it would keep the copy in the flow to the cover, the cards below then laid out in the glide's
 * first frame (65 to 100 ms in a list of 44 long cards at 4x CPU, density spec), not in the hold.
 */
import { CARD_ROWS, ENTRY_ROWS, LEAVING_ATTR, cardsIn, hideAround, nearView, reinsert, type Removed } from './leave-motion-parts';
import type { Ghost } from './leave-motion-run';
import type { Glide } from './leave-glide';
import { onCopyClock } from './leave-motion-settle';

/** Where `top` (a row's, or the row before a row taken away) is past what the close of `g` shows moving. */
const pastView = (g: Ghost, top: number): boolean => top >= nearView((g.wrap ?? g.el).getBoundingClientRect().height).bottom;

/** His own leave whose copy still holds its room (not yet out of the flow, not a swap over another card). */
const holdsForHim = (g: Ghost): boolean => g.own && !g.swap && (g.state === 'new' || g.state === 'fade');

/** The live card an answer's copy stands in; null for a card's copy. */
const cardOf = (g: Ghost): HTMLElement | null => (g.entry ? g.el.parentElement?.closest<HTMLElement>(CARD_ROWS) ?? null : null);

/** His own leave out of the flow whose rows still glide (closeUp's glidesEnd). */
const glidesForHim = (g: Ghost): boolean => g.own && !g.swap && g.state === 'out' && g.glidesEnd > performance.now();

/** `n` (no card in it) was drawn by his leave `g`: inside its answer's card, or after it in the list in no other card. */
export function drawnByHisLeave(g: Ghost, n: HTMLElement, root: HTMLElement, holds = holdsForHim): boolean {
  if (!holds(g) || !n.isConnected || !root.contains(n) || n.closest(`[${LEAVING_ATTR}]`)) return false;
  if (g.hid.some((h) => h.el === n || h.el.contains(n))) return false;
  const card = n.closest<HTMLElement>(CARD_ROWS);
  const his = card ? card === cardOf(g) : !!((g.wrap ?? g.el).compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
  return his && !pastView(g, n.getBoundingClientRect().top);
}

/**
 * A row his leave draws once its copy left the flow, while the rows it moved still glide (the copy
 * leaves the flow as its fade starts, so the server's answer lands after: the head of a group not drawn
 * before), waits unseen until every glide ended, as the rows that cannot glide do (shownGlides): at
 * its place it would stand under a row still gliding over it (2026-12-08, own-rows spec: a card's
 * title over the new group's head, 24 frames). Whether one did.
 */
export function waitForGlides(ghosts: Iterable<Ghost>, n: HTMLElement, root: HTMLElement): boolean {
  for (const g of ghosts) {
    if (!drawnByHisLeave(g, n, root, glidesForHim)) continue;
    g.slides.push(n.animate([{ opacity: 0 }, { opacity: 0 }], { duration: g.glidesEnd - performance.now() }));
    return true;
  }
  return false;
}

/** The holding leave of his a row React took away belongs to (drawnByHisLeave's rule, read from where it stood). */
function takenFrom(ghosts: Iterable<Ghost>, r: Removed, root: HTMLElement): Ghost | null {
  const { parent } = r;
  if (!(parent instanceof HTMLElement) || !(parent === root || root.contains(parent)) || parent.closest(`[${LEAVING_ATTR}]`)) return null;
  const card = parent.closest<HTMLElement>(CARD_ROWS);
  for (const g of ghosts) {
    if (!holdsForHim(g)) continue;
    // Where it stood: after the row before it, else at its box's top.
    const prev = r.prev && r.prev.parentNode === parent ? r.prev : null;
    const at = prev instanceof Element ? prev.getBoundingClientRect().bottom : parent.getBoundingClientRect().top;
    if (card) { if (card === cardOf(g) && !pastView(g, at)) return g; continue; }
    // After the copy: the row it followed is the copy, holds it or comes after it; else its box comes after it.
    const out = g.wrap ?? g.el;
    const after = prev
      ? prev === out || prev.contains(out) || !!(out.compareDocumentPosition(prev) & Node.DOCUMENT_POSITION_FOLLOWING)
      : !parent.contains(out) && !!(out.compareDocumentPosition(parent) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (after && !pastView(g, at)) return g;
  }
  return null;
}

/**
 * Rows React took away where his leave holds them (in the card of an answer he read alone, or after
 * his copy in no other card) stay as they stood until the copy leaves the flow: put back inert, out
 * of every query (hideAround), fading on the copy's clock (they go with it: as faint as it is when it
 * leaves the flow), taken out then (showAgain), so the rows that glide never pass over one drawn.
 * Never a card, an answer (its own close, or no leave of his) or what holds one, nor a node still in
 * the page (a move). The leaves it kept rows for, so the box's keeper hears of the put-back.
 */
export function keepTaken(ghosts: Iterable<Ghost>, removed: readonly Removed[], root: HTMLElement): Ghost[] {
  const kept = new Set<Ghost>();
  for (const r of removed) {
    const { node } = r;
    if (node.isConnected || cardsIn(node).length || node.matches(ENTRY_ROWS) || node.querySelector(ENTRY_ROWS)) continue;
    const g = takenFrom(ghosts, r, root);
    if (!g || !reinsert(r, root)) continue;
    hideAround(node);
    g.hid.push({ el: node, display: null });
    // It leaves with the copy: faded as the copy is by the frame it leaves the flow, never drawn under a row gliding over it.
    onCopyClock(g, node);
    kept.add(g);
  }
  // Put back in place: told to the box's scroll keeper with the rest of the commit (putBackTold).
  return [...kept];
}

/**
 * What React took away that a copy held unseen (a row or card his leave drew: holdBeside, keepsOwnLines)
 * leaves the copy's list and is gone with no copy of its own: nothing of it was ever seen (2026-12-05,
 * a live recording: the folded line his whole-card Acknowledge drew in Waiting, taken away by the
 * server's answer 680 ms later, was put back as a second copy and shown when the first copy left
 * the flow). Every other row taken away (or moved), in the order it came.
 */
export function takeUnseen(ghosts: Iterable<Ghost>, removed: readonly Removed[]): Removed[] {
  const all = [...ghosts];
  return removed.filter((r) => {
    // A row moved (still in the page) is still held, wherever it went.
    if (r.node.isConnected) return true;
    for (const g of all) {
      const i = g.hid.findIndex((h) => h.el === r.node);
      if (i >= 0) { g.hid.splice(i, 1); return false; }
    }
    return true;
  });
}

/** A row that moves as the copy leaves the flow, and its glide (leave-glide.ts); null: it stays at its place. */
export interface Move { el: HTMLElement; glide: Glide | null }

/** How far down its glide starts it (px; the translate of its first frame). */
const shiftOf = (glide: Glide | null): number => (glide ? parseFloat(String(glide.frames[0]?.translate ?? '').split(' ')[1] ?? '') || 0 : 0);
const sameGlide = (a: Glide | null, b: Glide | null): boolean => (!a && !b) || (!!a && !!b && a.ms === b.ms && Math.abs(shiftOf(a) - shiftOf(b)) < 0.5);
/** Every place it is drawn in on its way: from where its glide starts it to its place. */
function wayOf(el: HTMLElement, glide: Glide | null): { top: number; bottom: number; left: number; right: number } {
  const r = el.getBoundingClientRect();
  const shift = shiftOf(glide);
  return { top: r.top + Math.min(0, shift), bottom: r.bottom + Math.max(0, shift), left: r.left, right: r.right };
}
const crosses = (a: ReturnType<typeof wayOf>, b: ReturnType<typeof wayOf>): boolean =>
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1 && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1;

/**
 * The rows that waited unseen and showed as the copy left the flow (showAgain) are rows that glide:
 * each takes the glide of the row before it that moves (`moves`, in the order of the page), so it
 * starts where the layout before the leave would have put it beside that row and arrives with it; with
 * no row before it moving (it is above the copy) it stands at its place. One whose way crosses a row
 * moving otherwise (the row after it starts where it stood, so there is no room for it there) is
 * drawn only once every glide ended: never at rest over a row still moving (2026-12-05, a live
 * recording: a card's "Earlier" line at its place over the answer's text still gliding up from 115
 * px lower). A row inside one that moves goes with it. Returns the rows to glide and the ones that wait.
 */
export function shownGlides(shown: readonly HTMLElement[], moves: readonly Move[]): { glides: Move[]; waits: HTMLElement[] } {
  const all = [...moves];
  const glides: Move[] = [];
  const waits: HTMLElement[] = [];
  const precedes = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) && !a.contains(b);
  for (const el of shown) {
    if (all.some((m) => m.el.contains(el))) continue;
    const prev = all.filter((m) => precedes(m.el, el)).reduce<Move | null>((a, m) => (!a || precedes(a.el, m.el) ? m : a), null);
    const glide = prev?.glide ?? null;
    const way = wayOf(el, glide);
    if (all.some((m) => !sameGlide(m.glide, glide) && !el.contains(m.el) && crosses(way, wayOf(m.el, m.glide)))) { waits.push(el); continue; }
    const move = { el, glide };
    all.push(move);
    if (glide) glides.push(move);
  }
  return { glides, waits };
}
